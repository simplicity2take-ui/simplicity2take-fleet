// Real Auth and PostgREST on a disposable Supabase CLI stack, never a remote URL.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {execFileSync,spawnSync}=require('node:child_process');
const {randomUUID,createHash}=require('node:crypto');
const os=require('node:os');
const path=require('node:path');
const manifest=require('../tools/internal-release-sql.cjs');
const root=path.resolve(__dirname,'..');
const statusFile=process.env.FLEET_LOCAL_SUPABASE_STATUS;
assert.ok(statusFile,'No explicit local status file');
const config=JSON.parse(fs.readFileSync(statusFile,'utf8'));
const api=new URL(config.API_URL),db=new URL(config.DB_URL);
assert.ok(['127.0.0.1','localhost'].includes(api.hostname)&&api.protocol==='http:'&&api.port==='54321','Not a local API');
assert.ok(['127.0.0.1','localhost'].includes(db.hostname)&&db.protocol==='postgresql:'&&db.port==='54322'&&db.pathname==='/postgres','Not a local database');
assert.ok(config.ANON_KEY&&config.SERVICE_ROLE_KEY,'Missing synthetic stack keys');
const safeEnv=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('PG')));
function psql(args,connection=db.href){
  const result=execFileSync('psql',['-X','-q','-A','-t','-F','\t','-v','ON_ERROR_STOP=1',connection,...args],{env:safeEnv,encoding:'utf8',timeout:60000,stdio:['ignore','pipe','pipe']});
  return result.trim();
}
const file=p=>psql(['-f',path.join(root,p)]);
const sql=q=>psql(['-c',q]);
const uuid=v=>{assert.match(v,/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);return "'"+v+"'";};
async function request(endpoint,{token,key=config.ANON_KEY,body,method=body?'POST':'GET'}={}){
  const url=new URL(endpoint,api);
  assert.equal(url.origin,api.origin);
  const response=await fetch(url,{method,headers:{apikey:key,Authorization:'Bearer '+(token||key),'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(20000)});
  const data=await response.json().catch(()=>null);
  return {status:response.status,data};
}
function ok(r,label){assert.ok(r.status>=200&&r.status<300,label+' HTTP '+r.status);return r.data;}
function denied(r,label){assert.ok(r.status===401||r.status===403||r.status===404,label+' unexpected HTTP '+r.status);}
const rpc=(name,token,body={})=>request('/rest/v1/rpc/'+name,{token,body});
const list=async token=>ok(await rpc('s2t_list_internal_documents',token),'document snapshot');
async function newUser(role,status,email=randomUUID()+'@fixture.invalid'){
  const password=randomUUID()+'!aA9';
  const user=ok(await request('/auth/v1/admin/users',{key:config.SERVICE_ROLE_KEY,body:{email,password,email_confirm:true}}),'create synthetic user');
  const id=user.id;uuid(id);
  const auth=ok(await request('/auth/v1/token?grant_type=password',{body:{email,password}}),'synthetic sign in');
  assert.equal(auth.user.id,id);assert.ok(auth.access_token,'missing local access token');
  sql(`insert into public.profiles(id,role,status) values(${uuid(id)},'${role}','${status}')`);
  return {id,token:auth.access_token};
}
function checks(p,n){const rows=file(p).split('\n').map(line=>line.split('\t'));assert.equal(rows.length,n,p);assert.ok(rows.every(row=>row[1]==='t'),'Catalogue check failed: '+rows.filter(row=>row[1]!=='t').map(row=>row[0]).join(','));}
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
async function exerciseRecovery(actors,companyId,doc){
  // The target is a separate, empty database in the already-disposable local
  // cluster. No hosted database, Auth password or provider credentials are copied.
  const targetName='fleet_restore_'+randomUUID().replaceAll('-','');
  const target=new URL(db);target.pathname='/'+targetName;
  const targetSql=q=>psql(['-c',q],target.href);
  const targetFile=p=>psql(['-f',path.join(root,p)],target.href);
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'fleet-recovery-'));
  const container='supabase_db_s2t-local-stack';
  const docker=(args,input)=>{
    const password=decodeURIComponent(db.password);
    const r=spawnSync('docker',['exec','-i','-e','PGPASSWORD',container,...args],{
      env:{...safeEnv,PGPASSWORD:password},input,timeout:120000,maxBuffer:16*1024*1024,stdio:['pipe','pipe','pipe']
    });
    if(r.error||r.status!==0)throw new Error(args[0]+' failed: '+String(r.stderr||r.error).replaceAll(password,'[redacted]'));
    return r.stdout;
  };
  const tables=['public.profiles','public.drivers','public.vehicles','public.vehicle_assignments',
    'public.documents','public.document_viewers','public.driver_shift_sessions','public.platform_trip_records',
    'public.platform_activity_events','public.vehicle_shift_events','public.fleet_vehicle_acquisitions',
    'public.fleet_vehicle_sales','public.fleet_vehicle_maintenance_rules','public.fleet_maintenance_services',
    'public.fleet_manual_odometer','public.s2t_internal_bolt_operations','public.s2t_internal_bolt_apply_receipts',
    'public.s2t_internal_bolt_operation_recovery_audit','fleet_private.shift_access','fleet_private.document_upload_reservations','fleet_private.drive_folder_reservations'];
  const snapshot=(q,table)=>q(`select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]'::jsonb)::text from ${table} t`);
  let created=false;
  try{
    // Use the PostgreSQL tools inside the exact local DB container, matching
    // the source server version and avoiding an external database connection.
    const names=execFileSync('docker',['ps','--format','{{.Names}}'],{encoding:'utf8'}).trim().split('\n');
    assert.ok(names.includes(container),'expected disposable database container missing');
    const original=Object.fromEntries(tables.map(t=>[t,snapshot(sql,t)]));
    const dump=docker(['pg_dump','-h','127.0.0.1','-U','postgres','-d','postgres','-Fc','--schema=public','--schema=fleet_private','--schema=s2t_bolt_internal']);
    assert.ok(dump.length>0,'empty logical backup');
    const backup=path.join(tmp,'fleet.dump');fs.writeFileSync(backup,dump,{mode:0o600});
    const digest=sha256(dump);
    assert.equal(sha256(fs.readFileSync(backup)),digest);
    sql('create database '+targetName+' template template0');created=true;
    // Only the synthetic IDs are recreated, not provider Auth internals or tokens.
    targetSql("drop schema public; create schema auth; create table auth.users(id uuid primary key); grant usage on schema auth to authenticated; create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;");
    targetSql('insert into auth.users(id) values '+actors.map(a=>'('+uuid(a.id)+')').join(','));
    // Keep existing object ACLs; managed platform default ACL ownership
    // cannot be recreated by postgres. These are not object permissions.
    const toc=docker(['pg_restore','--list'],fs.readFileSync(backup)).toString('utf8');
    const filtered=toc.split('\n').filter(line=>!/^\d+;.*DEFAULT ACL /.test(line)).join('\n');
    const listPath='/tmp/'+targetName+'.list';
    docker(['sh','-c','umask 077; cat > "$1"','sh',listPath],Buffer.from(filtered));
    try{docker(['pg_restore','--use-list='+listPath,'-h','127.0.0.1','-U','postgres','-d',targetName,'--exit-on-error','--no-owner'],fs.readFileSync(backup));}finally{docker(['rm','-f',listPath]);}
    for(const table of tables)assert.equal(snapshot(targetSql,table),original[table],'restore mismatch '+table);
    const post=targetFile('docs/internal-v1-postflight.sql').split('\n').map(line=>line.split('\t'));
    assert.equal(post.length,24);assert.ok(post.every(r=>r[1]==='t'),'restored catalogue check failed');
    const visible=(actor)=>JSON.parse(targetSql("set role authenticated; select set_config('request.jwt.claim.sub',"+uuid(actor.id)+"::text,false); select coalesce(jsonb_agg(doc order by doc->>'id'),'[]'::jsonb) from public.s2t_list_internal_documents() as d(doc)").split('\n').at(-1));
    assert.deepEqual(visible(actors[0]).map(r=>r.id).sort(),[companyId,doc].sort());
    assert.deepEqual(visible(actors[1]),[]);
    assert.deepEqual(visible(actors[2]),[]);
    assert.deepEqual(visible(actors[3]).map(r=>r.id),[companyId]);
    assert.equal(visible(actors[3])[0].edit_revision,5);

    // Independent file-byte recovery from local synthetic files. This is not
    // a Google Drive backup; it validates the checksum/reconciliation contract.
    const source=path.join(tmp,'source'),archive=path.join(tmp,'archive'),restored=path.join(tmp,'restored');
    for(const dir of [source,archive,restored])fs.mkdirSync(dir,{mode:0o700});
    const files=[{id:doc,name:'fixture-car-file',bytes:Buffer.from('%PDF-1.4\n% synthetic vehicle document\n%%EOF\n')},
      {id:companyId,name:'fixture-company-file',bytes:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64')}];
    const index=files.map(f=>{
      fs.writeFileSync(path.join(source,f.name),f.bytes,{mode:0o600});
      fs.copyFileSync(path.join(source,f.name),path.join(archive,f.name));
      return {id:f.id,name:f.name,sha256:sha256(f.bytes)};
    });
    fs.writeFileSync(path.join(archive,'manifest.json'),JSON.stringify(index),{mode:0o600});
    fs.rmSync(source,{recursive:true});
    const restoreOne=entry=>{
      const bytes=fs.readFileSync(path.join(archive,entry.name));
      assert.equal(sha256(bytes),entry.sha256,'file checksum mismatch');
      assert.equal(targetSql(`select count(*) from public.documents where id=${uuid(entry.id)} and drive_file_id='${entry.name}'`),'1','document metadata mismatch');
      fs.writeFileSync(path.join(restored,entry.name),bytes,{mode:0o600});
    };
    for(const entry of JSON.parse(fs.readFileSync(path.join(archive,'manifest.json'),'utf8')))restoreOne(entry);
    for(const entry of index)assert.equal(sha256(fs.readFileSync(path.join(restored,entry.name))),entry.sha256);
    fs.appendFileSync(path.join(archive,index[0].name),'corrupted');
    assert.throws(()=>restoreOne(index[0]),/file checksum mismatch/);
    console.log('PASS disposable PostgreSQL logical backup: 21 application tables, 24 catalogue checks, restored permissions/revisions, synthetic file SHA-256 integrity and corruption rejection.');
  }finally{
    try{if(created)sql('drop database '+targetName);}
    finally{fs.rmSync(tmp,{recursive:true,force:true});}
  }
}
async function main(){
  // Fresh, empty local stack only. Never run against a persisted project.
  assert.equal(sql("select to_regclass('public.profiles') is null"),'t','not an empty synthetic baseline');
  file('tests/fixtures/internal-v1-local-baseline.sql');
  assert.equal(sql("select to_regtype('public.app_role') is not null"),'t');
  assert.equal(sql("select count(*) from pg_attribute where attrelid='public.vehicle_assignments'::regclass and attname='active' and not attisdropped"),'0');
  for(const name of manifest.compatibilitySql)file(name);
  for(const name of manifest.baseMigrations)file('supabase/migrations/'+name);
  sql('grant select,insert,update on public.platform_trip_records,public.platform_activity_events to service_role');
  const admin=await newUser('admin','Ativo'),inactive=await newUser('admin','Inativo'),driver=await newUser('driver','Ativo'),other=await newUser('driver','Ativo');
  const d=randomUUID(),o=randomUUID(),car=randomUUID(),doc=randomUUID(),qr='7'.repeat(32);
  sql(`insert into public.drivers(id,profile_id,full_name,status) values(${uuid(d)},${uuid(driver.id)},'Driver fixture','Ativo'),(${uuid(o)},${uuid(other.id)},'Other fixture','Ativo');
    insert into public.vehicles(id,qr_token,plate,brand,model,status) values(${uuid(car)},'${qr}','AA-00-AA','Fixture','Fixture','Ativo');
    insert into public.vehicle_assignments(vehicle_id,driver_id,active,active_from) values(${uuid(car)},${uuid(d)},true,current_date-1);
    insert into public.documents(id,vehicle_id,drive_file_id,name,document_type) values(${uuid(doc)},${uuid(car)},'fixture-car-file','Vehicle fixture','Outros');`);
  checks('docs/internal-v1-preflight.sql',55);
  const dataRows=file('docs/internal-v1-data-preflight.sql').split('\n').map(line=>line.split('\t'));
  assert.equal(dataRows.length,19);assert.ok(dataRows.every(row=>row[1]!=='block'||row[2]==='0'),'baseline data blocked');
  for(const name of manifest.reviewedSql)file(name);
  for(const name of manifest.candidateMigrations)file('supabase/migrations/'+name);
  checks('docs/internal-v1-postflight.sql',24);
  sql("notify pgrst, 'reload schema'");
  // PostgREST's cache reload is asynchronous.
  let ready=false;
  for(let i=0;i<30;i++){
    const r=await rpc('s2t_list_internal_documents',admin.token);
    if(r.status===200){ready=true;break;}
    await new Promise(resolve=>setTimeout(resolve,1000));
  }
  assert.ok(ready,'PostgREST did not expose the reviewed RPC');
  const ids=rows=>rows.map(row=>row.id).sort();
  assert.deepEqual(ids(await list(admin.token)),[doc]);
  assert.deepEqual(ids(await list(driver.token)),[doc]);
  assert.deepEqual(await list(other.token),[]);
  assert.deepEqual(await list(inactive.token),[]);
  denied(await rpc('s2t_list_internal_documents',undefined),'anonymous RPC');
  assert.deepEqual(ok(await request('/rest/v1/documents?id=eq.'+doc,{token:other.token}),'direct document read'),[]);
  const companyId=randomUUID(),payload={id:companyId,name:'Company fixture',document_type:'Outros',drive_file_id:'fixture-company-file'};
  const create={p_document_id:null,p_payload:payload,p_viewer_ids:[d]};
  denied(await rpc('s2t_save_internal_document',driver.token,create),'driver save');
  denied(await rpc('s2t_save_internal_document',inactive.token,create),'inactive-admin save');
  assert.equal(ok(await rpc('s2t_save_internal_document',admin.token,create),'admin save'),companyId);
  let rows=await list(driver.token);
  assert.deepEqual(ids(rows),[companyId,doc].sort());
  assert.equal(rows.find(row=>row.id===companyId).edit_revision,2);
  assert.deepEqual(rows.find(row=>row.id===companyId).viewer_driver_ids,[d]);
  assert.deepEqual(await list(other.token),[]);
  const change={p_document_id:companyId,p_payload:{...payload,edit_revision:2},p_viewer_ids:[o]};
  assert.equal(ok(await rpc('s2t_save_internal_document',admin.token,change),'grant reassignment'),companyId);
  assert.deepEqual(ids(await list(driver.token)),[doc]);
  rows=await list(other.token);assert.deepEqual(ids(rows),[companyId]);assert.equal(rows[0].edit_revision,5);
  assert.deepEqual(rows[0].viewer_driver_ids,[o]);
  assert.ok((await rpc('s2t_save_internal_document',admin.token,change)).status>=400,'stale save was accepted');
  assert.deepEqual(ids(await list(other.token)),[companyId]);
  const reservationId=randomUUID(),reservationArgs={p_upload_id:reservationId,p_fingerprint:'a'.repeat(64),p_recover_only:false};
  const reserveUpload=(token,body=reservationArgs)=>rpc('s2t_reserve_internal_document_upload',token,body);
  for(const token of [undefined,driver.token,other.token,inactive.token])
    denied(await reserveUpload(token),'document reservation requires active admin');
  denied(await request('/rest/v1/rpc/s2t_reserve_internal_document_upload',{key:config.SERVICE_ROLE_KEY,body:reservationArgs}),'service role not eligible');
  for(const invalid of [
    {...reservationArgs,p_fingerprint:'not-sha256'},
    {...reservationArgs,p_recover_only:null},
    {...reservationArgs,p_upload_id:'00000000-0000-0000-0000-000000000000'}
  ])assert.equal((await reserveUpload(admin.token,invalid)).status,400,'invalid reservation rejected');
  const parallel=await Promise.all(Array.from({length:8},()=>reserveUpload(admin.token)));
  const states=parallel.map(r=>ok(r,'concurrent document reservation'));
  assert.equal(states.filter(x=>x==='reserved').length,1);
  assert.equal(states.filter(x=>x==='pending').length,7);
  assert.equal(sql("select count(*) from fleet_private.document_upload_reservations where upload_id="+uuid(reservationId)),'1');
  assert.equal(ok(await reserveUpload(admin.token,{...reservationArgs,p_recover_only:true}),'matching recovery'),'recover');
  assert.equal(ok(await reserveUpload(admin.token,{...reservationArgs,p_fingerprint:'b'.repeat(64),p_recover_only:true}),'conflict recovery'),'conflict');
  sql("update public.profiles set status='Ativo' where id="+uuid(inactive.id));
  try{
    assert.equal(ok(await reserveUpload(inactive.token,{...reservationArgs,p_recover_only:true}),'different actor recovery'),'conflict');
  }finally{sql("update public.profiles set status='Inativo' where id="+uuid(inactive.id));}
  const legacyArgs={...reservationArgs,p_upload_id:randomUUID(),p_recover_only:true};
  assert.equal(ok(await reserveUpload(admin.token,legacyArgs),'legacy recovery'),'recover_legacy');
  assert.equal(sql("select count(*) from fleet_private.document_upload_reservations where upload_id="+uuid(legacyArgs.p_upload_id)),'0');
  // No implicit expiry or takeover: a possibly committed upload is never retried as a new write.
  assert.equal(ok(await reserveUpload(admin.token),'same operation still reserved'),'pending');
  console.log('PASS real Data API: eight concurrent document reservations, exactly one winner, actor/payload binding, read-only legacy recovery and denied non-admin.');
  const folderKey='c'.repeat(64),folderArgs={p_folder_key:folderKey,p_candidate_id:'SyntheticCandidateFolder1'};
  const resolveFolder=(token,body=folderArgs)=>rpc('s2t_resolve_internal_drive_folder',token,body);
  for(const token of [undefined,driver.token,other.token,inactive.token])
    denied(await resolveFolder(token),'folder reservation requires active admin');
  denied(await request('/rest/v1/rpc/s2t_resolve_internal_drive_folder',{key:config.SERVICE_ROLE_KEY,body:folderArgs}),'service role not eligible');
  const folderCandidates=Array.from({length:8},(_,i)=>'SyntheticCandidateFolder'+(i+1));
  const elected=await Promise.all(folderCandidates.map(p_candidate_id=>resolveFolder(admin.token,{...folderArgs,p_candidate_id})));
  const sharedFolderIds=elected.map(r=>ok(r,'concurrent folder reservation'));
  assert.equal(new Set(sharedFolderIds).size,1);
  assert.ok(folderCandidates.includes(sharedFolderIds[0]));
  assert.equal(ok(await resolveFolder(admin.token,{...folderArgs,p_candidate_id:null}),'folder readonly lookup'),sharedFolderIds[0]);
  // A later candidate must not replace the winner. An identical provider ID
  // cannot be associated with a different key.
  assert.equal(ok(await resolveFolder(admin.token,{...folderArgs,p_candidate_id:'LaterSyntheticFolder123'}),'no replacement'),sharedFolderIds[0]);
  assert.equal((await resolveFolder(admin.token,{p_folder_key:'d'.repeat(64),p_candidate_id:sharedFolderIds[0]})).status,409);
  assert.equal(ok(await resolveFolder(admin.token,{p_folder_key:'d'.repeat(64),p_candidate_id:null}),'unknown read-only folder'),null);
  assert.equal(sql("select count(*) from fleet_private.drive_folder_reservations where folder_key='"+folderKey+"'"),'1');
  assert.equal(sql("select count(*) from fleet_private.drive_folder_reservations where folder_key='"+'d'.repeat(64)+"'"),'0');
  for(const bad of [{...folderArgs,p_folder_key:'invalid'},{...folderArgs,p_candidate_id:'short'}])
    assert.equal((await resolveFolder(admin.token,bad)).status,400);
  console.log('PASS real Data API: eight distinct folder candidates elect one immutable provider ID, unknown read-only lookup, unique ID and admin boundary.');
  await require('./internal-drive-roundtrip.cjs')({request,rpc,admin,inactive,driver,other,d,o,api,anonKey:config.ANON_KEY});
  await require('./internal-drive-deno.cjs')({request,rpc,admin,inactive,driver,other,d,o,api,anonKey:config.ANON_KEY});
  // The actual Data API must enforce the same lifecycle and shift rules as SQL.
  function rejected(r,label,reason){
    assert.ok(r.status>=400&&r.status<500,label+' unexpected HTTP '+r.status);
    if(reason)assert.match(r.data?.message||'',reason,label);
  }
  const serviceRpc=(name,body)=>request('/rest/v1/rpc/'+name,{key:config.SERVICE_ROLE_KEY,body});
  // PostgREST must expose catalogue counts only to the server role.
  const gapBody={p_driver_ids:['fixture-provider-driver'],p_vehicle_ids:[]};
  const emptyGap={missingIdentifiers:0,presentInCatalogue:0,absentFromCatalogue:0,tripsWithPresentIdentifier:0,tripsWithAbsentIdentifier:0};
  for(const token of [undefined,admin.token,driver.token,inactive.token])
    denied(await rpc('s2t_preview_bolt_catalogue_gap',token,gapBody),'Bolt catalogue diagnostic not server role');
  assert.deepEqual(ok(await serviceRpc('s2t_preview_bolt_catalogue_gap',gapBody),'Bolt catalogue read only'),{driver:emptyGap,vehicle:emptyGap});
  console.log('PASS real Data API: Bolt catalogue gap is service-only and aggregate.');
  // Uber: exact identities, repeated import, conflict preflight and full rollback.
  const trip={source_trip_id:'fixture-uber-1',driver_id:d,vehicle_id:car,vehicle_plate:'AA-00-AA',observed_at:new Date().toISOString()};
  const importBody={p_trips:[trip]};
  for(const token of [undefined,admin.token,driver.token,inactive.token]){
    denied(await rpc('s2t_import_uber_trips',token,importBody),'Uber write not server role');
    denied(await rpc('s2t_preflight_uber_trips',token,importBody),'Uber preflight not server role');
  }
  assert.deepEqual(ok(await serviceRpc('s2t_preflight_uber_trips',importBody),'Uber first preflight'),{alreadyImported:0,historicalConflicts:0});
  assert.equal(ok(await serviceRpc('s2t_import_uber_trips',importBody),'Uber import'),1);
  assert.equal(ok(await serviceRpc('s2t_import_uber_trips',importBody),'Uber retry'),1);
  const conflict={...trip,driver_id:o};
  assert.deepEqual(ok(await serviceRpc('s2t_preflight_uber_trips',{p_trips:[conflict]}),'Uber conflict preflight'),{alreadyImported:1,historicalConflicts:1});
  rejected(await serviceRpc('s2t_import_uber_trips',{p_trips:[{...trip,source_trip_id:'fixture-uber-rollback'},conflict]}),'Uber atomic conflict',/UBER_TRIP_IDENTITY_CONFLICT/);
  const incomplete={...trip,driver_id:null,vehicle_id:null,vehicle_plate:null};
  assert.equal(ok(await serviceRpc('s2t_import_uber_trips',{p_trips:[incomplete]}),'Uber incomplete retry'),1);
  const readTrips=token=>request('/rest/v1/platform_trip_records?platform=eq.uber&select=source_trip_id,driver_id,vehicle_id',{token});
  const expectedTrip=[{source_trip_id:trip.source_trip_id,driver_id:d,vehicle_id:car}];
  assert.deepEqual(ok(await readTrips(admin.token),'admin Uber history'),expectedTrip);
  assert.deepEqual(ok(await readTrips(driver.token),'driver Uber history'),expectedTrip);
  assert.deepEqual(ok(await readTrips(other.token),'other Uber history'),[]);
  assert.deepEqual(ok(await readTrips(inactive.token),'inactive admin Uber history'),[]);
  console.log('PASS real Data API: Uber service-only import/preflight, repeated identity, atomic conflict rollback and history isolation.');
  const access=token=>rpc('fleet_shift_access',token);
  assert.equal(ok(await access(driver.token),'driver shift access before enable').can_start,false);
  rejected(await rpc('fleet_shift_start',driver.token,{p_token:qr,p_request_id:randomUUID()}),'allowlist gate',/SHIFT_ACCESS_REQUIRED/);
  sql(`insert into fleet_private.shift_access(driver_id) values(${uuid(d)}),(${uuid(o)})`);
  assert.equal(ok(await access(driver.token),'enabled shift access').can_start,true);
  assert.equal(ok(await rpc('fleet_shift_vehicle',driver.token,{p_token:qr}),'QR recognition').id,car);
  const startRequest={p_token:qr,p_request_id:randomUUID()};
  const shift=ok(await rpc('fleet_shift_start',driver.token,startRequest),'start shift');
  assert.equal(shift.driver_id,d);assert.equal(shift.vehicle_id,car);assert.equal(shift.is_test,true);assert.equal(shift.ended_at,null);
  assert.equal(ok(await rpc('fleet_shift_start',driver.token,startRequest),'retry start').id,shift.id);
  rejected(await rpc('fleet_shift_start',other.token,{p_token:qr,p_request_id:randomUUID()}),'exclusive vehicle',/viatura.*turno aberto/i);
  const directShifts=token=>request('/rest/v1/driver_shift_sessions?id=eq.'+shift.id,{token});
  assert.equal(ok(await directShifts(driver.token),'own shift').length,1);
  assert.equal(ok(await directShifts(admin.token),'admin shift').length,1);
  assert.deepEqual(ok(await directShifts(other.token),'other shift'),[]);
  assert.deepEqual(ok(await directShifts(inactive.token),'inactive admin shift'),[]);
  const archive={p_vehicle_id:car},deactivate={p_driver_id:d};
  denied(await rpc('s2t_archive_internal_vehicle',driver.token,archive),'driver cannot archive');
  denied(await rpc('s2t_deactivate_internal_driver',inactive.token,deactivate),'inactive admin cannot deactivate');
  rejected(await rpc('s2t_archive_internal_vehicle',admin.token,archive),'open shift blocks archive',/turno aberto/i);
  rejected(await rpc('s2t_deactivate_internal_driver',admin.token,deactivate),'open shift blocks driver deactivation',/turno aberto/i);
  const edit={p_vehicle_id:car,p_plate:'AA-00-AA',p_brand:'Fixture',p_model:'Updated fixture',p_vehicle_year:2024,p_vin:null,p_status:'Ativo',p_driver_ids:[d]};
  assert.equal(ok(await rpc('s2t_save_internal_vehicle',admin.token,edit),'edit active vehicle').vehicle_id,car);
  rejected(await rpc('s2t_save_internal_vehicle',admin.token,{...edit,p_status:'Manutenção'}),'open shift blocks maintenance',/turno aberto/i);
  const driverEdit={p_driver_id:d,p_full_name:'Updated driver fixture',p_email:'',p_phone:'',p_status:'Ativo'};
  assert.equal(ok(await rpc('s2t_update_internal_driver',admin.token,driverEdit),'edit driver').driver_id,d);
  rejected(await rpc('s2t_update_internal_driver',admin.token,{...driverEdit,p_status:'Inativo'}),'open shift blocks edit to inactive',/turno aberto/i);
  rejected(await rpc('fleet_shift_end',other.token,{p_shift_id:shift.id,p_request_id:randomUUID()}),'foreign end',/Turno não encontrado/);
  const closeRequest={p_shift_id:shift.id,p_request_id:randomUUID(),p_note:'Encerramento sintético de ensaio'};
  rejected(await rpc('fleet_shift_admin_close',driver.token,closeRequest),'driver cannot admin-close',/Administrador ativo/);
  rejected(await rpc('fleet_shift_admin_close',inactive.token,closeRequest),'inactive admin cannot close',/Administrador ativo/);
  const closed=ok(await rpc('fleet_shift_admin_close',admin.token,closeRequest),'admin close');
  assert.equal(closed.closure_kind,'admin');assert.equal(closed.closed_by,admin.id);assert.equal(closed.closure_note,closeRequest.p_note);
  assert.equal(ok(await rpc('fleet_shift_admin_close',admin.token,closeRequest),'retry admin close').ended_at,closed.ended_at);
  const second=ok(await rpc('fleet_shift_start',driver.token,{p_token:qr,p_request_id:randomUUID()}),'second shift');
  const endRequest={p_shift_id:second.id,p_request_id:randomUUID()};
  const ended=ok(await rpc('fleet_shift_end',driver.token,endRequest),'driver end');
  assert.equal(ended.closed_by,driver.id);assert.equal(ended.closure_kind,'driver');
  assert.equal(ok(await rpc('fleet_shift_end',driver.token,endRequest),'retry driver end').ended_at,ended.ended_at);
  assert.equal(ok(await rpc('s2t_archive_internal_vehicle',admin.token,archive),'archive after close').status,'Inativo');
  assert.equal(ok(await rpc('s2t_deactivate_internal_driver',admin.token,deactivate),'deactivate after close').status,'Inativo');
  assert.equal(ok(await access(driver.token),'deactivated shift access').can_start,false);
  assert.deepEqual(await list(driver.token),[]);
  assert.equal(sql(`select count(*) from public.vehicle_assignments where vehicle_id=${uuid(car)} and active_until is not null`),'1');
  assert.equal(sql(`select count(*) from public.driver_shift_sessions where vehicle_id=${uuid(car)} and ended_at is not null`),'2');
  const newVehicle=ok(await rpc('s2t_save_internal_vehicle',admin.token,{...edit,p_vehicle_id:null,p_plate:'BB-11-BB',p_driver_ids:[]}), 'create vehicle');
  assert.equal(newVehicle.created,true);uuid(newVehicle.vehicle_id);
  // Bolt: reserve before apply, busy rejection, recover committed receipt,
  // cancel a failed import without partial rows, and never reactivate a driver.
  const syncId=randomUUID(),busyId=randomUUID(),failedId=randomUUID(),beforeId=randomUUID();
  const reserve=id=>serviceRpc('s2t_begin_internal_bolt_operation',{p_sync_id:id});
  const apply=(id,snapshot)=>serviceRpc('s2t_apply_reserved_internal_bolt_snapshot',{p_sync_id:id,p_snapshot:snapshot});
  const cancel=id=>serviceRpc('s2t_cancel_pending_internal_bolt_operation',{p_sync_id:id,p_actor_id:admin.id,p_reason:'confirmed_rollback'});
  const snapshot={version:1,vehicles:[{bolt_vehicle_uuid:'fixture-bolt-car',plate:'CC-22-CC',status:'Ativo'}],
    drivers:[{bolt_driver_uuid:'fixture-bolt-driver',full_name:'Bolt fixture',status:'Ativo',vehicle_bolt_id:'fixture-bolt-car'}]};
  for(const token of [undefined,admin.token,driver.token,inactive.token]){
    denied(await rpc('s2t_begin_internal_bolt_operation',token,{p_sync_id:syncId}),'Bolt reserve not server role');
    denied(await rpc('s2t_apply_reserved_internal_bolt_snapshot',token,{p_sync_id:syncId,p_snapshot:snapshot}),'Bolt apply not server role');
    denied(await rpc('s2t_cancel_pending_internal_bolt_operation',token,{p_sync_id:syncId,p_actor_id:admin.id,p_reason:'confirmed_rollback'}),'Bolt cancel not server role');
  }
  denied(await serviceRpc('s2t_apply_internal_bolt_snapshot',{p_sync_id:syncId,p_snapshot:snapshot}),'legacy public Bolt apply removed');
  rejected(await apply(syncId,snapshot),'Bolt unreserved write',/No pending Bolt operation/);
  assert.equal(ok(await reserve(syncId),'Bolt reserve').state,'reserved');
  assert.equal(ok(await reserve(busyId),'Bolt concurrent reserve').state,'busy');
  const outcome=ok(await apply(syncId,snapshot),'Bolt apply');
  assert.equal(outcome.vehicles.created,1);assert.equal(outcome.drivers.created,1);assert.equal(outcome.assignments.created,1);
  assert.deepEqual(ok(await reserve(syncId),'Bolt recover committed receipt'),{state:'committed',outcome});
  assert.equal(ok(await cancel(syncId),'Bolt late cancellation').state,'committed');
  rejected(await apply(syncId,snapshot),'Bolt repeated apply blocked',/No pending Bolt operation/);
  assert.equal(ok(await reserve(busyId),'Bolt rejected second operation').state,'rejected');
  assert.equal(ok(await reserve(failedId),'Bolt reserve failure case').state,'reserved');
  const invalid={version:1,vehicles:[{bolt_vehicle_uuid:'fixture-rollback-car',plate:'DD-33-DD',status:'Ativo'}],drivers:[{status:'Ativo'}]};
  rejected(await apply(failedId,invalid),'Bolt rollback',/Invalid driver identity/);
  assert.equal(sql("select count(*) from public.vehicles where bolt_vehicle_uuid='fixture-rollback-car'"),'0');
  assert.equal(ok(await cancel(failedId),'Bolt failed operation recovery').state,'rejected');
  assert.equal(ok(await cancel(beforeId),'Bolt cancel before reservation').state,'rejected');
  assert.equal(ok(await reserve(beforeId),'Bolt delayed reserve after cancel').state,'rejected');
  sql(`update public.drivers set bolt_driver_uuid='fixture-inactive-driver' where id=${uuid(d)}`);
  const inactiveSync=randomUUID();
  assert.equal(ok(await reserve(inactiveSync),'Bolt inactive reserve').state,'reserved');
  ok(await apply(inactiveSync,{version:1,vehicles:[],drivers:[{bolt_driver_uuid:'fixture-inactive-driver',status:'Ativo'}]}),'Bolt inactive sync');
  assert.equal(sql(`select status from public.drivers where id=${uuid(d)}`),'Inativo');
  assert.equal(sql("select count(*) from public.vehicles where bolt_vehicle_uuid='fixture-bolt-car'"),'1');
  await exerciseRecovery([admin,inactive,driver,other],companyId,doc);
  await require('./internal-driver-auth.cjs')({api,anonKey:config.ANON_KEY,serviceKey:config.SERVICE_ROLE_KEY,sql,newUser,admin,inactive,driver});
  await require('./internal-driver-deno.cjs')({api,anonKey:config.ANON_KEY,serviceKey:config.SERVICE_ROLE_KEY,sql,newUser,admin,inactive,driver,request});
  console.log('PASS real Data API: Bolt service-only reservation/apply, busy state, receipt recovery, rollback, cancellation and inactive driver preservation.');
  console.log('PASS real Data API: shift allowlist, QR recognition, idempotent start/end, exclusivity, isolation, administrative closure, lifecycle restrictions, archive/history and new vehicle.');
  console.log('PASS disposable local Supabase: 55 catalogue, 19 data and 24 postflight checks; real Auth tokens, RLS, direct ID isolation, grant reassignment and stale-save rejection.');
}
main().catch(error=>{console.error('Local Supabase validation failed:',error.message);process.exitCode=1;});

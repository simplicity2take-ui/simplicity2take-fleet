// Real Auth and PostgREST on a disposable Supabase CLI stack, never a remote URL.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {execFileSync}=require('node:child_process');
const {randomUUID}=require('node:crypto');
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
function psql(args){
  const result=execFileSync('psql',['-X','-q','-A','-t','-F','\t','-v','ON_ERROR_STOP=1',db.href,...args],{env:safeEnv,encoding:'utf8',timeout:60000,stdio:['ignore','pipe','pipe']});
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
async function newUser(role,status){
  const email=randomUUID()+'@fixture.invalid', password=randomUUID()+'!aA9';
  const user=ok(await request('/auth/v1/admin/users',{key:config.SERVICE_ROLE_KEY,body:{email,password,email_confirm:true}}),'create synthetic user');
  const id=user.id;uuid(id);
  const auth=ok(await request('/auth/v1/token?grant_type=password',{body:{email,password}}),'synthetic sign in');
  assert.equal(auth.user.id,id);assert.ok(auth.access_token,'missing local access token');
  sql(`insert into public.profiles values(${uuid(id)},'${role}','${status}')`);
  return {id,token:auth.access_token};
}
function checks(p,n){const rows=file(p).split('\n').map(line=>line.split('\t'));assert.equal(rows.length,n,p);assert.ok(rows.every(row=>row[1]==='t'),'Catalogue check failed: '+rows.filter(row=>row[1]!=='t').map(row=>row[0]).join(','));}
async function main(){
  // Fresh, empty local stack only. Never run against a persisted project.
  assert.equal(sql("select to_regclass('public.profiles') is null"),'t','not an empty synthetic baseline');
  file('tests/fixtures/internal-v1-local-baseline.sql');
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
  checks('docs/internal-v1-postflight.sql',18);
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
  // The actual Data API must enforce the same lifecycle and shift rules as SQL.
  function rejected(r,label,reason){
    assert.ok(r.status>=400&&r.status<500,label+' unexpected HTTP '+r.status);
    if(reason)assert.match(r.data?.message||'',reason,label);
  }
  const serviceRpc=(name,body)=>request('/rest/v1/rpc/'+name,{key:config.SERVICE_ROLE_KEY,body});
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
  console.log('PASS real Data API: Bolt service-only reservation/apply, busy state, receipt recovery, rollback, cancellation and inactive driver preservation.');
  console.log('PASS real Data API: shift allowlist, QR recognition, idempotent start/end, exclusivity, isolation, administrative closure, lifecycle restrictions, archive/history and new vehicle.');
  console.log('PASS disposable local Supabase: 55 catalogue, 19 data and 18 postflight checks; real Auth tokens, RLS, direct ID isolation, grant reassignment and stale-save rejection.');
}
main().catch(error=>{console.error('Local Supabase validation failed:',error.message);process.exitCode=1;});

// Real PostgreSQL, private disposable cluster. Never accepts a connection URL.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const candidates = existsSync('/usr/lib/postgresql')
  ? readdirSync('/usr/lib/postgresql').sort((a,b)=>Number(b)-Number(a)).map(v=>join('/usr/lib/postgresql',v,'bin')) : [];
const bin = candidates.find(dir=>['initdb','pg_ctl','psql'].every(name=>existsSync(join(dir,name))));
assert.ok(bin,'A local PostgreSQL installation is required; no external database is used.');
const root = mkdtempSync(join(tmpdir(),'fleet-bolt-pg-'));
const data = join(root,'data'), socket = join(root,'socket');
mkdirSync(socket);
const env = Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('PG')));
const port='55439';
const args=['-X','-q','-A','-t','-v','ON_ERROR_STOP=1','-h',socket,'-p',port,'-U','fleet_fixture','-d','postgres'];
const exec = (name, flags, options={})=>execFileSync(join(bin,name),flags,{env,encoding:'utf8',timeout:30000,...options});
const query = sql=>exec('psql',[...args,'-c',sql]).trim();
const sessions = new Set();

function session(label) {
  const child=spawn(join(bin,'psql'),args,{env:{...env,PGAPPNAME:label},stdio:['pipe','pipe','pipe']});
  sessions.add(child);
  let output='',errors='';
  child.stdout.on('data',chunk=>{output+=chunk;});
  child.stderr.on('data',chunk=>{errors+=chunk;});
  child.stdin.on('error',()=>{});
  const done=new Promise(resolve=>{
    child.on('error',error=>resolve({code:-1,output,errors:String(error)}));
    child.on('close',code=>{sessions.delete(child);resolve({code,output:output.trim(),errors});});
  });
  return {child,done,output:()=>output,errors:()=>errors};
}
async function until(predicate, description) {
  const deadline=Date.now()+10000;
  while(Date.now()<deadline) {
    if(predicate()) return;
    await sleep(50);
  }
  throw new Error('Timed out: '+description);
}
const id=n=>'90000000-0000-4000-8000-'+String(n).padStart(12,'0');
const [d1,d2,v1,v2]=[1,2,3,4].map(id);
const call=(d,v)=>`select public.s2t_review_internal_bolt_assignment('${d}','${v}');`;
const count=()=>Number(query('select count(*) from vehicle_assignments'));

async function race(name, first, second, expectedFirst='created') {
  query('delete from vehicle_assignments; update drivers set status=\'Ativo\'; update vehicles set status=\'Ativo\'');
  const a=session('fleet-a-'+name);
  // Keep the transaction open after the first decision until B is demonstrably blocked.
  a.child.stdin.write('begin; set local statement_timeout=15000; set local role service_role; '+first+'\n');
  await until(()=>a.output().split(/\r?\n/).includes(expectedFirst),name+' first result: '+a.errors());
  const b=session('fleet-b-'+name);
  b.child.stdin.end('begin; set local statement_timeout=15000; set local role service_role; '+second+' commit;\n');
  await until(()=>query(`select exists(select 1 from pg_stat_activity b
    join pg_stat_activity a on a.application_name='fleet-a-${name}'
    where b.application_name='fleet-b-${name}' and a.pid=any(pg_blocking_pids(b.pid)))`)==='t',name+' blocked session');
  a.child.stdin.end('commit;\n');
  const [ar,br]=await Promise.all([a.done,b.done]);
  assert.equal(ar.code,0,ar.errors);
  assert.equal(br.code,0,br.errors);
  assert.equal(br.output,'conflict',name);
  assert.equal(count(),expectedFirst==='created'?1:0,name);
  console.log('PASS concurrent PostgreSQL: '+name);
}

try {
  exec('initdb',['-D',data,'-U','fleet_fixture','--auth=trust','--no-locale']);
  exec('pg_ctl',['-D',data,'-l',join(root,'postgres.log'),'-o',`-k ${socket} -h '' -p ${port}`,'-w','start']);
  query(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create table drivers(id uuid primary key,status text);
    create table vehicles(id uuid primary key,status text);
    create table vehicle_assignments(id uuid primary key default gen_random_uuid(),
      driver_id uuid references drivers(id),vehicle_id uuid references vehicles(id),
      active boolean,active_from date,active_until date,source text);
    grant select,insert,update,delete on all tables in schema public to service_role;
    insert into drivers values ('${d1}','Ativo'),('${d2}','Ativo');
    insert into vehicles values ('${v1}','Ativo'),('${v2}','Ativo');
  `);
  query(readFileSync(new URL('../supabase/migrations/20261209110000_internal_bolt_assignment_rpc.sql',import.meta.url),'utf8'));
  await race('same-vehicle',call(d1,v1),call(d2,v1));
  assert.equal(query('select driver_id from vehicle_assignments'),d1);
  await race('same-driver',call(d1,v1),call(d1,v2));
  assert.equal(query('select vehicle_id from vehicle_assignments'),v1);
  await race('driver-deactivation',`update drivers set status='Inativo' where id='${d1}'; select 'disabled';`,call(d1,v1),'disabled');
  assert.equal(query(`select status from drivers where id='${d1}'`),'Inativo');
  // The gate uses a durable singleton, not browser-local state.
  query(`alter table drivers add column full_name text, add column email text, add column phone text,
    add column bolt_driver_uuid text, add column bolt_partner_uuid text, add column bolt_last_synced_at timestamptz;
    alter table vehicles add column plate text, add column model text, add column vehicle_year integer,
    add column vin text, add column bolt_vehicle_uuid text, add column bolt_last_synced_at timestamptz;`);
  for(const name of ['20261209120000_internal_bolt_atomic_apply.sql','20261209130000_internal_bolt_operation_gate.sql'])
    query(readFileSync(new URL('../supabase/migrations/'+name,import.meta.url),'utf8'));
  const a=session('fleet-gate-a'), b=session('fleet-gate-b');
  a.child.stdin.write(`begin; set local statement_timeout=15000; set local role service_role;
    select public.s2t_begin_internal_bolt_operation('${id(10)}')->>'state';\n`);
  await until(()=>a.output().includes('reserved'),'first reservation');
  b.child.stdin.end(`begin; set local statement_timeout=15000; set local role service_role;
    select public.s2t_begin_internal_bolt_operation('${id(11)}')->>'state'; commit;\n`);
  await until(()=>query("select exists(select 1 from pg_stat_activity b join pg_stat_activity a on a.application_name='fleet-gate-a' where b.application_name='fleet-gate-b' and a.pid=any(pg_blocking_pids(b.pid)))")==='t','second reservation blocked');
  a.child.stdin.end('commit;\n');
  const [ar,br]=await Promise.all([a.done,b.done]);
  assert.equal(ar.code,0,ar.errors);assert.equal(br.code,0,br.errors);assert.equal(br.output,'busy');
  assert.equal(query("select count(*) from s2t_internal_bolt_operations where state='pending'"),'1');
  console.log('PASS concurrent PostgreSQL: cross-device Bolt operation reservation');

  query(readFileSync(new URL('../supabase/migrations/20261209140000_internal_bolt_operation_recovery.sql',import.meta.url),'utf8'));
  const cancelCall=n=>`select public.s2t_cancel_pending_internal_bolt_operation('${id(n)}','${id(99)}','administrative_review')->>'state';`;
  const applyCall=n=>`select public.s2t_apply_reserved_internal_bolt_snapshot('${id(n)}','{"version":1,"vehicles":[],"drivers":[]}')->>'syncedAt';`;
  async function recoveryRace(name,first,second,expectedFirst,expectedSecond,secondFails=false){
    const firstSession=session('fleet-recovery-a-'+name),secondSession=session('fleet-recovery-b-'+name);
    firstSession.child.stdin.write('begin; set local statement_timeout=15000; set local role service_role; '+first+'\n');
    await until(()=>expectedFirst.test(firstSession.output()),name+' first response');
    secondSession.child.stdin.end('begin; set local statement_timeout=15000; set local role service_role; '+second+' commit;\n');
    await until(()=>query(`select exists(select 1 from pg_stat_activity b join pg_stat_activity a on a.application_name='fleet-recovery-a-${name}' where b.application_name='fleet-recovery-b-${name}' and a.pid=any(pg_blocking_pids(b.pid)))`)==='t',name+' blocked');
    firstSession.child.stdin.end('commit;\n');
    const [x,y]=await Promise.all([firstSession.done,secondSession.done]);
    assert.equal(x.code,0,x.errors);
    if(secondFails){assert.notEqual(y.code,0);assert.match(y.errors,expectedSecond);}
    else {assert.equal(y.code,0,y.errors);assert.match(y.output,expectedSecond);}
    console.log('PASS concurrent PostgreSQL: '+name);
  }
  await recoveryRace('cancel-before-apply',cancelCall(10),applyCall(10),/rejected/,/No pending Bolt operation/,true);
  assert.equal(query(`select count(*) from s2t_internal_bolt_apply_receipts where sync_id='${id(10)}'`),'0');
  assert.equal(query(`set role service_role; select public.s2t_begin_internal_bolt_operation('${id(12)}')->>'state'`),'reserved');
  await recoveryRace('apply-before-cancel',applyCall(12),cancelCall(12),/\d{4}-\d{2}-\d{2}/,/committed/);
  assert.equal(query(`select count(*) from s2t_internal_bolt_operation_recovery_audit where sync_id='${id(12)}'`),'0');
  assert.equal(query(`select count(*) from s2t_internal_bolt_apply_receipts where sync_id='${id(12)}'`),'1');

  query(readFileSync(new URL('../supabase/migrations/20261209150000_internal_bolt_unreserved_recovery.sql',import.meta.url),'utf8'));
  query(readFileSync(new URL('../supabase/migrations/20261209160000_internal_bolt_private_apply.sql',import.meta.url),'utf8'));
  assert.equal(query("select to_regprocedure('public.s2t_apply_internal_bolt_snapshot(uuid,jsonb)') is null"),'t');
  const beginCall=n=>`select public.s2t_begin_internal_bolt_operation('${id(n)}')->>'state';`;
  await recoveryRace('cancel-before-reservation',cancelCall(20),beginCall(20),/rejected/,/rejected/);
  assert.equal(query(`select count(*) from s2t_internal_bolt_apply_receipts where sync_id='${id(20)}'`),'0');
  await recoveryRace('reservation-before-cancel',beginCall(21),cancelCall(21),/reserved/,/rejected/);
  assert.equal(query("select count(*) from s2t_internal_bolt_operations where state='pending'"),'0');
  assert.equal(query(`select count(*) from s2t_internal_bolt_operation_recovery_audit where sync_id in ('${id(20)}','${id(21)}')`),'2');


  // Uber imports share a unique trip key but must never choose the last writer.
  const schema=readFileSync(new URL('../supabase/migrations/20261007193000_add_platform_activity.sql',import.meta.url),'utf8');
  query('create table public.platform_trip_records ('+schema.split('create table if not exists public.platform_trip_records (')[1].split('create index')[0]);
  query('grant select,insert,update on platform_trip_records to service_role');
  query(readFileSync(new URL('../supabase/migrations/20261210143000_internal_uber_trip_identity_guard.sql',import.meta.url),'utf8'));
  const uberRow=(ref,driver,vehicle)=>({source_trip_id:ref,driver_id:driver,vehicle_id:vehicle,observed_at:'2026-12-01T10:00:00Z'});
  const uberCall=rows=>"select public.s2t_import_uber_trips('"+JSON.stringify(rows)+"'::jsonb);";
  for(const [name,first,second] of [
    ['uber-new-driver',uberRow('new',d1,v1),uberRow('new',d2,v1)],
    ['uber-existing-vehicle',uberRow('existing',d1,v1),uberRow('existing',d1,v2)]
  ]){
    query('delete from platform_trip_records');
    if(name.includes('existing'))query("set role service_role; "+uberCall([uberRow(first.source_trip_id,null,null)]));
    await recoveryRace(name,uberCall([first]),uberCall([uberRow('unrelated',d2,v2),second]),/^1$/m,/UBER_TRIP_IDENTITY_CONFLICT/,true);
    assert.equal(query('select count(*) from platform_trip_records'),'1');
    assert.equal(query('select driver_id from platform_trip_records'),d1);
    assert.equal(query('select vehicle_id from platform_trip_records'),v1);
  }
  // An incomplete concurrent report may succeed, but cannot erase identities.
  query('delete from platform_trip_records');
  await recoveryRace('uber-incomplete',uberCall([uberRow('same',d1,v1)]),uberCall([uberRow('same',null,null)]),/^1$/m,/^1$/m);
  assert.equal(query('select driver_id from platform_trip_records'),d1);
  assert.equal(query('select vehicle_id from platform_trip_records'),v1);

  // Both ingestion paths compete for the same provider identity. The winner's owner is preserved.
  query('create table documents(id uuid primary key default gen_random_uuid(),drive_file_id text,vehicle_id uuid); grant select,insert,update on documents to service_role;');
  query(readFileSync(new URL('../supabase/sql/document-drive-id-uniqueness.sql',import.meta.url),'utf8'));
  await recoveryRace('drive-document-identity',
    `insert into documents(drive_file_id,vehicle_id) values('synthetic-file','${v1}'); select 'created';`,
    `insert into documents(drive_file_id,vehicle_id) values('synthetic-file','${v2}');`,
    /^created$/m,/duplicate key value violates unique constraint/,true);
  assert.equal(query('select count(*) from documents'),'1');
  assert.equal(query('select vehicle_id from documents'),v1);

  // A direct legacy grant must serialize against a versioned portal save.
  query(`
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select '${id(80)}'::uuid $$;
    grant usage on schema auth to authenticated;
    create table profiles(id uuid primary key,role text,status text);
    insert into profiles values ('${id(80)}','admin','Ativo');
    alter table documents add column driver_id uuid, add column name text, add column document_type text,
      add column document_number text,add column policy_number text,add column issue_date date,add column expiry_date date,
      add column observations text,add column original_file_name text,add column mime_type text,
      add column drive_web_view_link text,add column uploaded_by uuid;
    create table document_viewers(document_id uuid references documents(id),driver_id uuid references drivers(id),can_view boolean,primary key(document_id,driver_id));
    grant select on profiles,drivers,vehicles to authenticated;
    grant select,insert,update,delete on documents,document_viewers to authenticated;
  `);
  query(readFileSync(new URL('../supabase/sql/document-atomic-save.sql',import.meta.url),'utf8'));
  const documentId=query('select id from documents');
  const stalePayload={name:'Stale overwrite',document_type:'Outros',drive_file_id:'synthetic-file',vehicle_id:v1,edit_revision:1};
  await recoveryRace('legacy-document-grant-versus-stale-editor',
    `set local role authenticated; insert into document_viewers values('${documentId}','${d1}',true); select 'granted';`,
    `set local role authenticated; select public.s2t_save_internal_document('${documentId}','${JSON.stringify(stalePayload)}'::jsonb,array[]::uuid[]);`,
    /^granted$/m,/alterado entretanto/,true);
  assert.equal(query('select edit_revision from documents'),'2');
  assert.equal(query('select driver_id from document_viewers'),d1);
  assert.equal(query('select name is null from documents'),'t');

} finally {
  for(const child of sessions) child.kill();
  if(existsSync(join(data,'postmaster.pid'))) {
    exec('pg_ctl',['-D',data,'-m','immediate','-w','stop']);
  }
  rmSync(root,{recursive:true,force:true});
}


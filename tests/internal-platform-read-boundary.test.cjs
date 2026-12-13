const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {PGlite}=require('../tools/driver-lifecycle-tests/node_modules/@electric-sql/pglite');
test('platform records require active role and own driver identity even with permissive legacy policy, including after restore',async t=>{
 const db=new PGlite();t.after(()=>db.close());
 const ids=Array.from({length:6},(_,i)=>'71000000-0000-4000-8000-'+String(i+1).padStart(12,'0'));
 const [admin,driver,other,d1,d2,v]=ids;
 await db.exec(`
 create role anon;create role authenticated;create role service_role bypassrls;
 create schema auth;create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
 grant usage on schema auth to authenticated;
 create table profiles(id uuid primary key,role text,status text);
 create table drivers(id uuid primary key,profile_id uuid,status text,bolt_driver_uuid text);
 create table vehicles(id uuid primary key,plate text,bolt_vehicle_uuid text);
 create table vehicle_assignments(vehicle_id uuid,driver_id uuid,active boolean);
 create table documents(id uuid,driver_id uuid,vehicle_id uuid);
 create table document_viewers(document_id uuid,driver_id uuid);
 grant select on all tables in schema public to authenticated;
 insert into profiles values('${admin}','admin','Ativo'),('${driver}','driver','Ativo'),('${other}','driver','Ativo');
 insert into drivers values('${d1}','${driver}','Ativo','driver-1'),('${d2}','${other}','Ativo','driver-2');
 insert into vehicles values('${v}','AA-00-AA','vehicle-1');
 `);
 const install=f=>db.exec(fs.readFileSync('supabase/migrations/'+f,'utf8'));
 await install('20260928174000_s2t_access_control.sql');
 await install('20261007193000_add_platform_activity.sql');
 await install('20261210143000_internal_uber_trip_identity_guard.sql');
 await install('20261210150000_internal_uber_trip_preflight.sql');
 await db.exec(`
 grant select,insert,update on platform_trip_records,platform_activity_events to service_role;
 create policy legacy_all_trips on platform_trip_records for select to authenticated using(true);
 create policy legacy_all_activity on platform_activity_events for select to authenticated using(true);
 insert into platform_trip_records(platform,source_trip_id,driver_id,vehicle_id) values
 ('uber','own-trip','${d1}','${v}'),('bolt','other-trip','${d2}','${v}'),('uber','unassigned',null,'${v}');
 insert into platform_activity_events(platform,event_key,driver_id,vehicle_id,status,observed_at) values
 ('bolt','own-event','${d1}','${v}','ONLINE',now()),('bolt','other-event','${d2}','${v}','ONLINE',now()),('bolt','unassigned',null,'${v}','ONLINE',now());
 `);
 const read=async(database,user)=>{
  await database.exec('set role authenticated');
  await database.query("select set_config('request.jwt.claim.sub',$1,false)",[user]);
  const trips=(await database.query('select source_trip_id from platform_trip_records order by source_trip_id')).rows.map(r=>r.source_trip_id);
  const events=(await database.query('select event_key from platform_activity_events order by event_key')).rows.map(r=>r.event_key);
  await database.exec('reset role');
  return {trips,events};
 };
 // Reproduce legacy visibility even for an inactive profile.
 await db.exec(`update profiles set status='Inativo' where id='${driver}'`);
 assert.equal((await read(db,driver)).trips.length,3);
 await install('20261210160000_internal_platform_read_boundary.sql');
 const empty={trips:[],events:[]};
 assert.deepEqual(await read(db,driver),empty);
 await db.exec(`update profiles set status='Ativo' where id='${driver}'`);
 assert.deepEqual(await read(db,driver),{trips:['own-trip'],events:['own-event']});
 assert.deepEqual(await read(db,other),{trips:['other-trip'],events:['other-event']});
 assert.equal((await read(db,admin)).trips.length,3);
 for(const role of ['mechanic','accountant']) {
  await db.exec(`update profiles set role='${role}',status='Ativo' where id='${driver}'`);
  assert.deepEqual(await read(db,driver),empty);
 }
 for(const role of ['driver','admin']) {
  await db.exec(`update profiles set role='${role}',status=null where id='${driver}'`);
  assert.deepEqual(await read(db,driver),empty);
 }
 await db.exec(`update profiles set role='driver',status='Ativo' where id='${driver}';update drivers set status='Inativo' where id='${d1}'`);
 assert.deepEqual(await read(db,driver),empty);
 await db.exec(`update drivers set status='Ativo' where id='${d1}';update profiles set status='Inativo' where id='${admin}'`);
 assert.deepEqual(await read(db,admin),empty);
 await db.exec(`update profiles set status='Ativo' where id='${admin}'`);
 const restored=new PGlite({loadDataDir:await db.dumpDataDir()});t.after(()=>restored.close());
 assert.deepEqual(await read(restored,driver),{trips:['own-trip'],events:['own-event']});
 assert.deepEqual(await read(restored,other),{trips:['other-trip'],events:['other-event']});
 assert.deepEqual(await read(restored,admin),await read(db,admin));
 await restored.exec('set role anon');
 await assert.rejects(()=>restored.query('select * from platform_trip_records'),/permission denied/);
 await assert.rejects(()=>restored.query('select * from platform_activity_events'),/permission denied/);
 await restored.exec('reset role;set role service_role');
 const row={source_trip_id:'new-trip',driver_id:d1,vehicle_id:v,observed_at:'2026-12-01T10:00:00Z'};
 assert.equal((await restored.query('select public.s2t_import_uber_trips($1::jsonb) n',[JSON.stringify([row])])).rows[0].n,1);
 assert.deepEqual((await restored.query('select public.s2t_preflight_uber_trips($1::jsonb) n',[JSON.stringify([row])])).rows[0].n,{alreadyImported:1,historicalConflicts:0});
 await restored.exec('reset role;set role authenticated');
 await restored.query("select set_config('request.jwt.claim.sub',$1,false)",[driver]);
 await assert.rejects(()=>restored.query("delete from platform_trip_records"),/permission denied/);
 await assert.rejects(()=>restored.query("select public.s2t_import_uber_trips('[]'::jsonb)"),/permission denied/);
});

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {PGlite}=require('../tools/driver-lifecycle-tests/node_modules/@electric-sql/pglite');
test('Uber atomic identity guard preserves known associations and rejects contradictory batches',async()=>{
 const db=new PGlite();
 const d='10000000-0000-4000-8000-000000000001',v='20000000-0000-4000-8000-000000000001';
 const d2='10000000-0000-4000-8000-000000000002',v2='20000000-0000-4000-8000-000000000002';
 const full={source_trip_id:'trip-1',driver_id:d,vehicle_id:v,platform_driver_uuid:'driver-a',platform_vehicle_uuid:'vehicle-a',vehicle_plate:'AA-00-AA',observed_at:'2026-12-01T10:00:00Z'};
 try {
  await db.exec(`create role anon;create role authenticated;create role service_role;
   create table drivers(id uuid primary key);create table vehicles(id uuid primary key);
   insert into drivers values('${d}'),('${d2}');insert into vehicles values('${v}'),('${v2}');
   `+fs.readFileSync('supabase/migrations/20261007193000_add_platform_activity.sql','utf8').split('create table if not exists public.platform_trip_records (')[1].split('create index')[0].replace(/^/,'create table public.platform_trip_records (')+`
   grant select,insert,update on platform_trip_records to service_role;`);
  await db.exec(fs.readFileSync('supabase/migrations/20261210143000_internal_uber_trip_identity_guard.sql','utf8'));
  await db.exec(fs.readFileSync('supabase/migrations/20261210150000_internal_uber_trip_preflight.sql','utf8'));
  const preview=async rows=>(await db.query('select public.s2t_preflight_uber_trips($1::jsonb) result',[JSON.stringify(rows)])).rows[0].result;
  const save=async rows=>(await db.query('select public.s2t_import_uber_trips($1::jsonb) n',[JSON.stringify(rows)])).rows[0].n;
  const read=async()=> (await db.query("select * from platform_trip_records where platform='uber' and source_trip_id='trip-1'")).rows[0];
  await db.exec('set role authenticated');await assert.rejects(()=>save([full]),/permission denied/);await assert.rejects(()=>preview([full]),/permission denied/);
  await db.exec('reset role;set role service_role');
  assert.equal(await save([full]),1);
  const original=await read();
  assert.deepEqual(await preview([full]),{alreadyImported:1,historicalConflicts:0});
  assert.deepEqual(await preview([{...full,source_trip_id:'new.(reference,with\"quote)'}]),{alreadyImported:0,historicalConflicts:0});
  assert.deepEqual(await preview([{source_trip_id:'trip-1'},{...full,source_trip_id:'unknown'}]),{alreadyImported:1,historicalConflicts:0});
  assert.equal(await save([{source_trip_id:'trip-1',observed_at:full.observed_at}]),1);
  assert.deepEqual(await read(),original);
  assert.equal(await save([{...full,vehicle_plate:'aa00aa'}]),1);
  assert.deepEqual(await read(),original);
  for(const conflict of [{driver_id:d2},{vehicle_id:v2},{platform_driver_uuid:'driver-b'},{platform_vehicle_uuid:'vehicle-b'},{vehicle_plate:'BB-11-BB'}]){
   assert.deepEqual(await preview([{...full,source_trip_id:'new-trip'},{...full,...conflict}]),{alreadyImported:1,historicalConflicts:1});
   assert.deepEqual(await read(),original);
   await assert.rejects(()=>save([{...full,source_trip_id:'new-trip'},{...full,...conflict}]),/UBER_TRIP_IDENTITY_CONFLICT/);
   assert.deepEqual(await read(),original);
   assert.equal((await db.query("select count(*)::int n from platform_trip_records")).rows[0].n,1);
  }
  await db.exec("reset role;insert into platform_trip_records(platform,source_trip_id) values('bolt','trip-1');set role service_role");
  assert.deepEqual(await preview([full]),{alreadyImported:1,historicalConflicts:0});
  await save([{source_trip_id:'new-trip',observed_at:full.observed_at}]);
  await save([{...full,source_trip_id:'new-trip'}]);
  assert.equal((await db.query("select driver_id from platform_trip_records where source_trip_id='new-trip'")).rows[0].driver_id,d);
  assert.equal((await db.query("select driver_id from platform_trip_records where platform='bolt'")).rows[0].driver_id,null);
  await db.exec(`reset role;delete from drivers where id='${d}'`);
  assert.equal((await read()).driver_id,null);
 } finally {await db.close()}
});

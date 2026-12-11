const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {PGlite}=require('../tools/driver-lifecycle-tests/node_modules/@electric-sql/pglite');

test('catalogue gap is read-only, aggregates exact v2 presence, and is service-only',async t=>{
  const db=new PGlite();t.after(()=>db.close());
  await db.exec(`create role anon;create role authenticated;create role service_role;
    create table public.drivers(id int,bolt_driver_uuid text);
    create table public.vehicles(id int,bolt_vehicle_uuid text);
    create table public.platform_trip_records(id int,platform text,driver_id int,vehicle_id int,
      platform_driver_uuid text,platform_vehicle_uuid text);
    insert into drivers values(1,'known-driver');insert into vehicles values(1,'known-vehicle');
    insert into platform_trip_records values
      (1,'bolt',null,1,'provider-driver','known-vehicle'),
      (2,'bolt',null,1,'provider-driver','known-vehicle'),
      (3,'bolt',null,1,'absent-driver','known-vehicle'),
      (4,'bolt',1,null,'known-driver','provider-vehicle'),
      (5,'bolt',1,null,'known-driver','absent-vehicle'),
      (6,'bolt',null,1,'known-driver','known-vehicle'),
      (7,'uber',null,null,'provider-driver','provider-vehicle'),
      (8,'bolt',null,1,null,'known-vehicle');
    grant select on public.drivers,public.vehicles,public.platform_trip_records to service_role;`);
  await db.exec(await fs.readFile(path.join(__dirname,'../supabase/sql/internal-bolt-catalogue-gap.sql'),'utf8'));
  const invoke=(d,v)=>db.query('select public.s2t_preview_bolt_catalogue_gap($1::text[],$2::text[]) as result',[d,v]);
  const before=(await db.query('select * from public.platform_trip_records order by id')).rows;
  for(const role of ['anon','authenticated']){
    await db.exec('set role '+role);
    await assert.rejects(invoke(['provider-driver'],['provider-vehicle']),/permission denied/);
    await db.exec('reset role');
  }
  await db.exec('begin read only;set local role service_role');
  const r=(await invoke(['provider-driver'],['provider-vehicle'])).rows[0].result;
  assert.deepEqual(r,{driver:{missingIdentifiers:2,presentInCatalogue:1,absentFromCatalogue:1,tripsWithPresentIdentifier:2,tripsWithAbsentIdentifier:1},
    vehicle:{missingIdentifiers:2,presentInCatalogue:1,absentFromCatalogue:1,tripsWithPresentIdentifier:1,tripsWithAbsentIdentifier:1}});
  assert.equal((await invoke(['PROVIDER-DRIVER'],['provider-vehicle'])).rows[0].result.driver.presentInCatalogue,0);
  await db.exec('rollback;set role service_role');
  for(const [d,v] of [[[],[]],[['x','X'],['v']],[[' x'],['v']],[[''],['v']],[null,['v']]])
    await assert.rejects(invoke(d,v),/Invalid Bolt catalogue identifiers/);
  await db.exec('reset role');
  assert.deepEqual((await db.query('select * from platform_trip_records order by id')).rows,before);
});

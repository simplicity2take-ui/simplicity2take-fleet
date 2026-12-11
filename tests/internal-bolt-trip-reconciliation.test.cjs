const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {PGlite}=require('../tools/driver-lifecycle-tests/node_modules/@electric-sql/pglite');
const read=f=>fs.readFile(path.join(__dirname,'..','docs',f),'utf8');

test('Bolt v2 reconciliation only marks complete exact identity pairs for review',async t=>{
  const db=new PGlite(); t.after(()=>db.close());
  await db.exec(`
    create table public.drivers(id int primary key,bolt_driver_uuid text);
    create table public.vehicles(id int primary key,bolt_vehicle_uuid text,plate text);
    create table public.platform_trip_records(id int primary key,platform text,driver_id int,vehicle_id int,
      platform_driver_uuid text,platform_vehicle_uuid text,vehicle_plate text,created_at timestamptz);
    insert into drivers values(1,'d1'),(2,'d2'),(3,'dup'),(4,'dup'),(5,null);
    insert into vehicles values(1,'v1','AA-00-AA'),(2,'v2','BB-00-BB'),(3,'dup','CC-00-CC'),(4,'dup','DD-00-DD'),(5,null,'EE-00-EE');
    insert into platform_trip_records values
      (1,'bolt',null,1,'d1','v1','AA00AA',now()),
      (2,'bolt',1,null,'d1','v1','AA-00-AA',now()),
      (3,'bolt',null,null,'d2','v2','BB00BB',now()),
      (4,'bolt',null,1,'unknown-driver','v1','AA00AA',now()),
      (5,'bolt',1,null,'d1','unknown-vehicle','EE00EE',now()),
      (6,'bolt',null,1,'dup','v1','AA00AA',now()),
      (7,'bolt',1,null,'d1','dup','CC00CC',now()),
      (8,'bolt',null,2,'d1','v1','AA00AA',now()),
      (9,'bolt',1,null,'d1','v1','CONFLICT',now()),
      (10,'bolt',null,1,null,'v1','AA00AA',now()),
      (11,'bolt',null,1,' d1','v1','AA00AA',now()),
      (12,'uber',null,null,'d1','v1','AA00AA',now()),
      (13,'bolt',1,1,'d1','v1','AA00AA',now()),
      (14,'bolt',1,null,'d1','v1','AA00AA',now()-interval '2 days'),
      (15,'bolt',1,null,'d1','v1','!',now()),
      (16,'bolt',null,1,'historical-driver','v1','AA00AA',now()),
      (17,'bolt',5,1,'historical-driver','v1','AA00AA',now());
  `);
  const query=await read('internal-bolt-trip-reconciliation-preview.sql');
  const gaps=await read('internal-bolt-identity-gap-preview.sql');
  const before=(await db.query('select * from platform_trip_records order by id')).rows;
  await db.exec('begin read only');
  const rows=(await db.query(query)).rows;
  const count=(r,s,v)=>Number(rows.find(x=>x.resolution===r&&x.driver_state===s&&x.vehicle_state===v)?.trips||0);
  assert.equal(count('exact_pair_for_review','exact_candidate','confirmed_existing'),1);
  assert.equal(count('exact_pair_for_review','confirmed_existing','exact_candidate'),2);
  assert.equal(count('exact_pair_for_review','exact_candidate','exact_candidate'),1);
  assert.equal(count('manual_review','unknown_external_id','confirmed_existing'),2);
  assert.equal(count('manual_review','confirmed_existing','unknown_external_id'),1);
  assert.equal(count('manual_review','ambiguous_external_id','confirmed_existing'),1);
  assert.equal(count('manual_review','confirmed_existing','ambiguous_external_id'),1);
  assert.equal(count('manual_review','exact_candidate','conflicting_existing_id'),1);
  assert.equal(count('manual_review','confirmed_existing','conflicting_plate'),2);
  assert.equal(count('manual_review','missing_external_id','confirmed_existing'),1);
  assert.equal(count('manual_review','invalid_external_id','confirmed_existing'),1);
  assert.equal(rows.reduce((n,r)=>n+Number(r.trips),0),14);
  assert.equal(rows.reduce((n,r)=>n+Number(r.recent_24h),0),13);
  const evidence=(await db.query(gaps)).rows;
  assert.equal(Number(evidence.find(x=>x.check_type==='historical_witness'&&x.kind==='driver'&&x.evidence==='unique').trips),1);
  assert.equal(Number(evidence.find(x=>x.check_type==='plate_comparison'&&x.evidence==='unique_plate_without_bolt_id').trips),1);
  await db.exec('rollback');
  assert.deepEqual((await db.query('select * from platform_trip_records order by id')).rows,before);
  assert.ok(rows.every(r=>Object.keys(r).sort().join(',')==='driver_state,recent_24h,resolution,trips,vehicle_state'));
  assert.ok(evidence.every(r=>Object.keys(r).sort().join(',')==='check_type,evidence,identifier_groups,kind,trips'));
});

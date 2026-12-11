const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {PGlite}=require('../tools/driver-lifecycle-tests/node_modules/@electric-sql/pglite');
test('identity review compares two unique fields, rejects conflicts, and cannot write',async t=>{
  const db=new PGlite(); t.after(()=>db.close());
  await db.exec(`create role anon;create role authenticated;create role service_role;
    create table drivers(id int,bolt_driver_uuid text,full_name text,email text,phone text);
    create table vehicles(id int,bolt_vehicle_uuid text,plate text,vin text);
    create table platform_trip_records(id int,platform text,driver_id int,vehicle_id int,platform_driver_uuid text,platform_vehicle_uuid text);
    insert into drivers values(1,null,'Local','a@example.test','+351 123'),(2,'other','Linked','b@example.test','234'),(3,null,'Split','c@example.test','345');
    insert into vehicles values(1,null,'AA-00-AA','VIN1');
    insert into platform_trip_records values (1,'bolt',null,null,'d1','v1'),(2,'bolt',null,null,'d1','v1'),
      (3,'bolt',null,1,'d2',null),(4,'bolt',null,1,'d3',null),(5,'bolt',null,1,'d4',null),(6,'bolt',null,1,'d5',null),(7,'uber',null,null,'ignore','ignore');
    grant select on drivers,vehicles,platform_trip_records to service_role;`);
  await db.exec(await fs.readFile('supabase/sql/internal-bolt-identity-review.sql','utf8'));
  const d=[{external_id:'d1',label:'Provider',email:' A@example.test ',phone:'+351123'},
    {external_id:'d2',email:'b@example.test',phone:'234'},
    {external_id:'d3',email:'c@example.test',phone:'999'},
    {external_id:'d4',email:'none@example.test',phone:'888'}];
  const v=[{external_id:'v1',label:'AA00AA',plate:'aa00aa',vin:'vin1'}];
  const call=async(dr=d,ve=v)=>(await db.query('select public.s2t_preview_bolt_identity_review($1::jsonb,$2::jsonb) result',[JSON.stringify(dr),JSON.stringify(ve)])).rows[0].result;
  await db.exec('set role authenticated');await assert.rejects(call(),/permission denied/);await db.exec('reset role;begin read only;set local role service_role');
  const r=await call();assert.deepEqual(r.map(x=>x.status),['two_fields_review','already_linked','one_field_only','no_match','absent','two_fields_review']);
  assert.equal(r[0].candidateLabel,'Local');assert.equal(r[0].trips,2);assert.equal(r[1].candidateLabel,null);assert.equal(r[5].candidateLabel,'AA-00-AA');
  assert.equal(JSON.stringify(r).includes('example.test'),false);assert.equal(JSON.stringify(r).includes('VIN1'),false);
  assert.equal((await call([...d,{external_id:'extra',email:'a@example.test'}]))[0].status,'ambiguous');
  await db.exec('rollback;set role service_role');await assert.rejects(call([...d,{external_id:'D1'}]),/Invalid catalogue/);
  await db.exec('reset role');assert.equal((await db.query('select count(*)::int n from platform_trip_records where driver_id is null')).rows[0].n,7);
});

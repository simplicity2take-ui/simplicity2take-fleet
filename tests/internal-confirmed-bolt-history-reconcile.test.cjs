const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {PGlite}=require('../tools/driver-lifecycle-tests/node_modules/@electric-sql/pglite');
test('history reconciliation requires identical explicit preview, never overwrites, preserves trips and other platforms',async t=>{
 const db=new PGlite(); t.after(()=>db.close());
 const a='00000000-0000-4000-8000-000000000001',b='00000000-0000-4000-8000-000000000002',v='00000000-0000-4000-8000-000000000003';
 await db.exec(`create role anon;create role authenticated;create role service_role;
 create schema auth;create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid',true),'')::uuid $$;
 grant usage on schema auth to authenticated;
 create table profiles(id uuid primary key,role text,status text);
 create table drivers(id uuid primary key,bolt_driver_uuid text);
 create table driver_identity_reviews(platform text,external_id text,decision text,driver_id uuid,decided_at timestamptz,decided_by uuid,check(decision<>'confirmed' or (driver_id is not null and decided_at is not null and decided_by is not null)));
 create table vehicles(id uuid primary key,bolt_vehicle_uuid text,plate text);
 create table platform_trip_records(id int primary key,platform text,source_trip_id text,driver_id uuid,vehicle_id uuid,platform_driver_uuid text,platform_vehicle_uuid text,vehicle_plate text,order_status text,ride_distance_km numeric);
 insert into profiles values('${a}','admin','Ativo'),('${b}','driver','Ativo');
 insert into drivers values('${a}','original'),('${b}','other');
 insert into driver_identity_reviews values('bolt','alias','confirmed','${a}',now(),'${a}');
 insert into vehicles values('${v}','v1','AA-00-AA');
 insert into platform_trip_records values
 (1,'bolt','one',null,'${v}','alias','v1','AA00AA','completed',5),
 (2,'bolt','two',null,'${v}','ALIAS','v1','AA-00-AA','cancelled',0),
 (3,'uber','three',null,'${v}','alias','v1','AA00AA','completed',6);
 grant select,update on drivers,vehicles,platform_trip_records to service_role;
 grant select on profiles to service_role; grant select(platform,external_id,decision,driver_id) on driver_identity_reviews to service_role;`);
 for(const f of ['internal-confirmed-bolt-driver-resolver.sql','internal-confirmed-bolt-history-reconcile.sql'])await db.exec(await fs.readFile('supabase/sql/'+f,'utf8'));
 const preview=async()=>(await db.query('select public.s2t_preview_confirmed_bolt_history($1,$2) r',[a,'alias'])).rows[0].r;
 const apply=async(p,actor=a)=>db.query('select public.s2t_apply_confirmed_bolt_history($1,$2,$3,$4,$5)',[a,'alias',p.candidateCount,p.digest,actor]);
 await db.exec('set role authenticated');await assert.rejects(preview(),/permission denied/);
 await db.exec('reset role;set role service_role');const p=await preview();assert.equal(p.candidateCount,2);assert.equal(p.completedCount,1);assert.equal(p.blockedCount,0);
 await assert.rejects(apply(p,b),/Active administrator required/);
 await db.exec("reset role;update platform_trip_records set vehicle_plate='WRONG' where id=2;set role service_role");
 assert.equal((await preview()).blockedCount,1);await assert.rejects(apply(p),/History changed/);
 await db.exec("reset role;update platform_trip_records set vehicle_plate='AA-00-AA' where id=2;update platform_trip_records set order_status='completed' where id=2;set role service_role");
 await assert.rejects(apply(p),/History changed/);
 const revised=await preview();assert.equal(revised.completedCount,2);
 await apply(revised);assert.equal((await preview()).candidateCount,0);await assert.rejects(apply(revised),/History changed/);
 await db.exec('reset role');assert.equal((await db.query('select records_updated from bolt_driver_history_reconciliation_receipts')).rows[0].records_updated,2);
 assert.deepEqual((await db.query('select id,driver_id,ride_distance_km::int km from platform_trip_records order by id')).rows,[{id:1,driver_id:a,km:5},{id:2,driver_id:a,km:0},{id:3,driver_id:null,km:6}]);
});

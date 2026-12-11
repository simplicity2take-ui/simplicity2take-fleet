const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {PGlite}=require('../tools/driver-lifecycle-tests/node_modules/@electric-sql/pglite');
const read=f=>fs.readFile(path.join(__dirname,'..',f),'utf8');

test('date-only compatibility adds a non-revoked flag without altering periods or shared assignments',async t=>{
  const db=new PGlite(); t.after(()=>db.close());
  const bridge=await read('supabase/sql/internal-assignment-compatibility.sql');
  await db.exec(`create table public.vehicle_assignments(id int primary key,driver_id int,vehicle_id int,active_from date,active_until date);
    insert into public.vehicle_assignments values
      (1,1,1,'2026-01-01','2026-01-31'),
      (2,1,2,'2026-02-01',null),
      (3,2,2,'2026-02-01',null),
      (4,3,3,'2027-01-01',null);`);
  const snapshot=async()=> (await db.query('select id,driver_id,vehicle_id,active_from::text,active_until::text from public.vehicle_assignments order by id')).rows;
  const before=await snapshot();
  await db.exec(bridge);
  assert.deepEqual(await snapshot(),before);
  assert.deepEqual((await db.query("select id from public.vehicle_assignments where active and active_from<='2026-12-11' and (active_until is null or active_until>='2026-12-11') order by id")).rows,[{id:2},{id:3}]);
  await db.exec('update public.vehicle_assignments set active=false where id=2');
  await db.exec(bridge);
  assert.deepEqual((await db.query('select active from public.vehicle_assignments where id=2')).rows,[{active:false}]);
  assert.deepEqual(await snapshot(),before);
  await db.exec("insert into public.vehicle_assignments(id,driver_id,vehicle_id,active_from) values(5,4,4,'2026-12-11')");
  assert.deepEqual((await db.query('select active from public.vehicle_assignments where id=5')).rows,[{active:true}]);
});

test('bridge rejects unresolved date anomalies and incompatible flag types without creating or changing columns',async t=>{
  const db=new PGlite();t.after(()=>db.close());
  const bridge=await read('supabase/sql/internal-assignment-compatibility.sql');
  await db.exec("create table public.vehicle_assignments(active_from date,active_until date); insert into public.vehicle_assignments values('2026-02-01','2026-01-01')");
  await assert.rejects(db.exec(bridge),/Unresolved assignment date anomalies/);
  assert.equal((await db.query("select count(*)::int as n from pg_attribute where attrelid='public.vehicle_assignments'::regclass and attname='active' and not attisdropped")).rows[0].n,0);
  await db.exec("delete from public.vehicle_assignments; alter table public.vehicle_assignments add column active text; insert into public.vehicle_assignments values('2026-01-01',null,'legacy')");
  await assert.rejects(db.exec(bridge),/Incompatible assignment active column/);
  assert.deepEqual((await db.query('select active from public.vehicle_assignments')).rows,[{active:'legacy'}]);
});

test('catalogue gate accepts only text or the explicitly recognized two-role enum',async t=>{
  const db=new PGlite();t.after(()=>db.close());
  const preflight=await read('docs/internal-v1-preflight.sql');
  // Other catalogue dependencies may be absent here; inspect only this gate.
  await db.exec("create schema auth; create type public.app_role as enum('admin','driver'); create table public.profiles(role public.app_role)");
  const roleOk=async()=> (await db.query(preflight)).rows.find(row=>row.check_name==='column:profiles.role').ok;
  assert.equal(await roleOk(),true);
  await db.exec("alter type public.app_role add value 'other'");
  assert.equal(await roleOk(),false);
  await db.exec('alter table public.profiles alter column role type text using role::text');
  assert.equal(await roleOk(),true);
});

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {PGlite}=require('../tools/driver-lifecycle-tests/node_modules/@electric-sql/pglite');
test('discovery gate is off by default, only server reads and database owner enables',async t=>{
  const db=new PGlite(); t.after(()=>db.close());
  await db.exec('create role anon;create role authenticated;create role service_role bypassrls;');
  await db.exec(await fs.readFile('supabase/sql/internal-driver-review-discovery-gate.sql','utf8'));
  const check=async()=>(await db.query('select public.s2t_driver_review_discovery_enabled() enabled')).rows[0].enabled;
  await db.exec('set role authenticated');await assert.rejects(check(),/permission denied/);
  await db.exec('reset role;set role service_role');assert.equal(await check(),false);
  await assert.rejects(db.exec('update public.driver_review_discovery_control set enabled=true'),/permission denied/);
  await db.exec('reset role;update public.driver_review_discovery_control set enabled=true;set role service_role');
  assert.equal(await check(),true);
});

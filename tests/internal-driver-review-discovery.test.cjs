const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {PGlite}=require('../tools/driver-lifecycle-tests/node_modules/@electric-sql/pglite');
test('verified roster creates pending proposals only, suggests unique contacts and preserves rejections',async t=>{
  const db=new PGlite(); t.after(()=>db.close());
  const a='00000000-0000-4000-8000-000000000001', b='00000000-0000-4000-8000-000000000002', inactive='00000000-0000-4000-8000-000000000003';
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid',true),'')::uuid $$;
    grant usage on schema auth to authenticated;
    create table profiles(id uuid primary key, role text,status text);
    create table drivers(id uuid primary key,full_name text,email text,phone text,bolt_driver_uuid text,uber_driver_uuid text);
    insert into profiles values('${a}','admin','Ativo'),('${b}','driver','Ativo'),('${inactive}','admin','Inativo');
    insert into drivers values('${a}','A','primary@example.test','+351 912000001','known','uber-known'),('${b}','B','other@example.test','+351 912000002',null,null);
    grant select on profiles,drivers to authenticated,service_role;
  `);
  for(const path of ['internal-driver-contact-review.sql','internal-driver-review-discovery.sql'])await db.exec(await fs.readFile('supabase/sql/'+path,'utf8'));
  const call=async (rows,platform='bolt',actor=a)=>(await db.query('select public.s2t_queue_driver_identity_reviews($1,$2,$3::jsonb) result',[platform,actor,JSON.stringify(rows)])).rows[0].result;
  const roster=[
    {external_id:'known',name:'Existing'},
    {external_id:'new',name:'New',email:'PRIMARY@example.test',phone:'912000001'},
    {external_id:'split',name:'Split',email:'primary@example.test',phone:'912000002'},
    {external_id:'unknown',name:'Unknown',email:'unknown@example.test',phone:'not a phone'},
    {external_id:'unique',name:'Unique',email:'other@example.test'},
    {external_id:'unidentified'}
  ];
  await db.exec('set role authenticated');await assert.rejects(call(roster),/permission denied/);
  await db.exec('reset role;set role service_role');await assert.rejects(call(roster,'bolt',b),/Active administrator required/);
  await assert.rejects(call(roster,'bolt',inactive),/Active administrator required/);
  await assert.rejects(call([{external_id:'x'},{external_id:'X'}]),/duplicate roster/);
  assert.deepEqual(await call(roster),{rosterCount:6,queuedCount:5,unchangedCount:1});
  assert.deepEqual(await call(roster),{rosterCount:6,queuedCount:0,unchangedCount:6});
  await db.exec('reset role');
  const rows=(await db.query('select external_id,suggested_driver_id,decision,phone from driver_identity_reviews order by external_id')).rows;
  assert.equal(rows.find(r=>r.external_id==='unique').suggested_driver_id,b);
  assert.equal(rows.find(r=>r.external_id==='split').suggested_driver_id,null);
  assert.equal(rows.find(r=>r.external_id==='new').suggested_driver_id,null); // duplicated email in source
  assert.equal(rows.find(r=>r.external_id==='unknown').phone,null);
  assert(rows.every(r=>r.decision==='pending'));
  await db.exec(`set test.uid='${a}';set role authenticated;update driver_identity_reviews set decision='rejected' where external_id='unknown';reset role;set role service_role`);
  assert.equal((await call(roster)).queuedCount,0);
  assert.equal((await call([{external_id:'uber-known'},{external_id:'new-uber',email:'primary@example.test',phone:'912000001'}],'uber')).queuedCount,1);
  await db.exec('reset role');
  assert.equal((await db.query("select suggested_driver_id from driver_identity_reviews where external_id='new-uber'")).rows[0].suggested_driver_id,a);
  assert.equal((await db.query('select count(*)::int n from drivers')).rows[0].n,2);
});

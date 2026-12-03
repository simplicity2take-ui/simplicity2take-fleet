const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {PGlite} = require('../tools/driver-lifecycle-tests/node_modules/@electric-sql/pglite');

test('vehicle acquisition revisions preserve exact amounts, authors, access and prior versions', async () => {
  const db = new PGlite();
  const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
  const login = n => db.query("select set_config('fixture.uid',$1,false)",[id(n)]);
  const write = (car, revision, cents, km, date=null, author=null) => db.query(
    'insert into fleet_vehicle_acquisitions(vehicle_id, revision, price_cents, purchase_km, purchased_on, recorded_by) values ($1,$2,$3,$4,$5,coalesce($6,auth.uid()))',
    [id(car),revision,cents,km,date,author]);
  const read = () => db.query('select * from fleet_vehicle_acquisitions order by revision');
  try {
    await db.exec(`create role anon; create role authenticated; create schema auth;
      create function auth.uid() returns uuid language sql stable as $$select current_setting('fixture.uid',true)::uuid$$;
      grant usage on schema auth to authenticated;
      create table profiles(id uuid primary key, role text, status text);
      create table vehicles(id uuid primary key, visible boolean);
      alter table vehicles enable row level security;
      create policy fixture_visibility on vehicles for select using (visible);
      grant select on profiles, vehicles to authenticated;`);
    for (const [n,role,status] of [[1,'admin','Ativo'],[2,'admin','Ativo'],[3,'admin','Inativo'],[4,'driver','Ativo'],[5,'mechanic','Ativo'],[6,'accountant','Ativo']])
      await db.query('insert into profiles values($1,$2,$3)',[id(n),role,status]);
    await db.query('insert into vehicles values($1,true),($2,false)',[id(7),id(8)]);
    await db.exec(fs.readFileSync(require.resolve('../supabase/sql/vehicle-acquisitions.sql'),'utf8'));
    await db.exec('set role authenticated');
    await login(1);
    await write(7,1,null,0);
    await assert.rejects(write(8,1,100,0));
    await assert.rejects(write(7,2,100,0,null,id(2)));
    for (const params of [[7,2,null,null],[7,2,-1,0],[7,2,100,-1],[7,2,100,0,'2026-02-30'],[7,3,200,0]]) {
      await assert.rejects(write(...params));
    }
    await login(2);
    await write(7,2,1234567,0,'2026-02-28');
    await login(1);
    await assert.rejects(write(7,2,1234500,10));
    const {rows} = await read();
    assert.equal(rows.length,2);
    assert.equal(rows[0].price_cents,null);
    assert.equal(Number(rows[0].purchase_km),0);
    assert.equal(rows[0].recorded_by,id(1));
    assert.equal(Number(rows[1].price_cents),1234567);
    assert.equal(rows[1].recorded_by,id(2));
    assert.ok(rows[1].recorded_at);
    await assert.rejects(db.exec('update fleet_vehicle_acquisitions set price_cents=0'));
    await assert.rejects(db.exec('delete from fleet_vehicle_acquisitions'));
    for (const n of [3,4,5,6]) {
      await login(n);
      assert.equal((await read()).rows.length,0);
      await assert.rejects(write(7,1,99,1));
    }
    await db.exec('reset role; set role anon');
    await assert.rejects(read());
    await assert.rejects(write(7,1,99,1));
  } finally {await db.close();}
});

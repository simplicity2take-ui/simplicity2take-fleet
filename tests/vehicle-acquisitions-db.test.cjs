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
    await db.exec(fs.readFileSync(require.resolve('../supabase/sql/vehicle-sales.sql'),'utf8'));
    await db.exec(fs.readFileSync(require.resolve('../supabase/sql/vehicle-transaction-check.sql'),'utf8'));
    const check = async (car=7) => (await db.query('select * from fleet_check_vehicle_transactions($1)',[id(car)])).rows;
    const sell = (car, revision, date, cents) => db.query(
      'insert into fleet_vehicle_sales(vehicle_id, revision, sold_on, price_cents) values($1,$2,$3,$4)',
      [id(car),revision,date,cents]);
    await db.exec('set role authenticated');
    await login(1);
    await write(7,1,null,0);
    assert.deepEqual(await check(),[]);
    await assert.rejects(sell(7,1,null,100));
    await assert.rejects(sell(7,1,'2099-12-31',100));
    await assert.rejects(sell(8,1,'2026-03-01',100));
    const voidSale = (revision, reason) => db.query(
      'insert into fleet_vehicle_sales(vehicle_id, revision, void_reason) values($1,$2,$3)',[id(7),revision,reason]);
    await assert.rejects(voidSale(1,'Viatura incorreta'));
    await sell(7,1,'2026-03-01',null);
    assert.equal((await check())[0].dates_reversed,null);
    assert.equal((await check())[0].km_reversed,null);
    await assert.rejects(sell(7,1,'2026-03-01',9900));
    await sell(7,2,'2026-03-01',9900);
    const saleHistory = await db.query('select price_cents,recorded_by from fleet_vehicle_sales order by revision');
    assert.deepEqual(saleHistory.rows.map(row=>row.price_cents==null?null:Number(row.price_cents)),[null,9900]);
    assert.ok(saleHistory.rows.every(row=>row.recorded_by===id(1)));
    await assert.rejects(voidSale(2,'Versão desatualizada'));
    await assert.rejects(voidSale(3,'   '));
    await login(4);
    await assert.rejects(voidSale(3,'Viatura incorreta'));
    await login(2);
    await voidSale(3,'Viatura incorreta');
    assert.deepEqual(await check(),[]);
    await assert.rejects(voidSale(4,'Segunda anulação'));
    const cancelled = await db.query('select * from fleet_vehicle_sales where revision=3');
    assert.equal(cancelled.rows[0].void_reason,'Viatura incorreta');
    assert.equal(cancelled.rows[0].recorded_by,id(2));
    assert.equal(cancelled.rows[0].sold_on,null);
    await sell(7,4,'2026-04-02',15000);
    assert.equal((await db.query('select count(*)::int as n from fleet_vehicle_sales')).rows[0].n,4);
    await login(1);
    await assert.rejects(db.exec('delete from fleet_vehicle_sales'));
    await assert.rejects(db.exec('update fleet_vehicle_sales set sale_km=0'));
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
    await db.query("insert into fleet_vehicle_sales(vehicle_id, revision, sold_on, sale_km) values ($1,5,'2026-02-20',0)",[id(7)]);
    await write(7,3,null,100,'2026-02-21');
    const [conflict] = await check();
    assert.deepEqual([conflict.purchase_revision, conflict.sale_revision, conflict.dates_reversed, conflict.km_reversed],[3,5,true,true]);
    await write(7,4,null,0,'2026-02-20');
    const [equal] = await check();
    assert.deepEqual([equal.dates_reversed,equal.km_reversed],[false,false]);
    assert.deepEqual(await check(8),[]);
    const historyQueries = ['fleet_vehicle_acquisitions','fleet_vehicle_sales']
      .map(table => 'select * from ' + table + ' order by vehicle_id,revision');
    const restored = new PGlite({loadDataDir:await db.dumpDataDir()});
    try {
      await restored.exec('set role authenticated');
      const setUser = n => restored.query("select set_config('fixture.uid',$1,false)",[id(n)]);
      await setUser(1);
      for (const sql of historyQueries) {
        assert.deepEqual((await restored.query(sql)).rows,(await db.query(sql)).rows);
      }
      assert.deepEqual((await restored.query('select * from fleet_check_vehicle_transactions($1)',[id(7)])).rows,[equal]);
      await setUser(4);
      for (const sql of historyQueries) assert.deepEqual((await restored.query(sql)).rows,[]);
      await assert.rejects(restored.query('insert into fleet_vehicle_sales(vehicle_id, revision, sold_on) values ($1,1,$2)',[id(7),'2026-03-01']),{code:'42501'});
    } finally {await restored.close();}
    for (const n of [3,4,5,6]) {
      await login(n);
      assert.deepEqual(await check(),[]);
      assert.equal((await read()).rows.length,0);
      assert.equal((await db.query('select * from fleet_vehicle_sales')).rows.length,0);
      await assert.rejects(sell(7,1,'2026-03-01',0));
      await assert.rejects(write(7,1,99,1));
    }
    await db.exec('reset role; set role anon');
    await assert.rejects(check());
    await assert.rejects(read());
    await assert.rejects(write(7,1,99,1));
  } finally {await db.close();}
});

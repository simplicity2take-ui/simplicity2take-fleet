const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {PGlite} = require('../tools/driver-lifecycle-tests/node_modules/@electric-sql/pglite');

test('internal fleet lifecycle preserves assignments and blocks hard deletion', async () => {
  const db = new PGlite();
  const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
  const login = n => db.query("select set_config('fixture.uid',$1,false)", [id(n)]);
  const sql = fs.readFileSync(path.join(__dirname, '../supabase/migrations/20261204170000_internal_fleet_lifecycle.sql'), 'utf8');
  try {
    await db.exec(`
      create role anon; create role authenticated; create schema auth;
      create function auth.uid() returns uuid language sql stable
        as $$select nullif(current_setting('fixture.uid',true),'')::uuid$$;
      grant usage on schema auth to authenticated;
      create table profiles(id uuid primary key, role text, status text);
      create table drivers(id uuid primary key, full_name text, email text, phone text, status text);
      create table vehicles(
        id uuid primary key default gen_random_uuid(), plate text, brand text, model text,
        vehicle_year integer, vin text, status text
      );
      create table vehicle_assignments(
        id uuid primary key default gen_random_uuid(), vehicle_id uuid references vehicles(id),
        driver_id uuid references drivers(id), active_from date, active_until date
      );
      grant select,insert,update,delete on profiles,drivers,vehicles,vehicle_assignments to authenticated;
    `);
    // Deliberately use a database session whose calendar day differs from Lisbon.
    for (const zone of ['Pacific/Kiritimati','Pacific/Pago_Pago']) {
      await db.query("select set_config('TimeZone',$1,false)",[zone]);
      if ((await db.query("select current_date <> (now() AT TIME ZONE 'Europe/Lisbon')::date as differs")).rows[0].differs) break;
    }
    assert.equal((await db.query("select current_date <> (now() AT TIME ZONE 'Europe/Lisbon')::date as differs")).rows[0].differs,true);

    await db.query('insert into profiles values($1,$2,$3),($4,$5,$6)',
      [id(1),'admin','Ativo',id(2),'driver','Ativo']);
    await db.query('insert into drivers values($1,$2,$3,$4,$5),($6,$7,$8,$9,$10)',
      [id(10),'Motorista A','a@example.test','910000001','Ativo',
       id(11),'Motorista B','b@example.test','910000002','Ativo']);
    await db.query('insert into vehicles values($1,$2,$3,$4,$5,$6,$7)',
      [id(20),'AA-00-AA','Marca','Modelo',2024,'VIN-TESTE','Ativo']);
    await db.query(`insert into vehicle_assignments(vehicle_id,driver_id,active_from)
      values($1,$2,(now() AT TIME ZONE 'Europe/Lisbon')::date-10)`, [id(20),id(10)]);
    await db.exec(sql);
    await db.exec('set role authenticated');
    await login(1);

    const save = drivers => db.query(`select public.s2t_save_internal_vehicle(
      $1,$2,$3,$4,$5,$6,$7,$8::uuid[]) as result`,
      [id(20),'AA-00-AA','Marca','Modelo revisto',2024,'VIN-TESTE','Ativo',drivers]);
    // A future interval must not be silently overlapped by today's open-ended assignment.
    await db.exec('reset role');
    await db.query("insert into vehicle_assignments(vehicle_id,driver_id,active_from) values($1,$2,(now() AT TIME ZONE 'Europe/Lisbon')::date+1)",[id(20),id(11)]);
    await db.exec('set role authenticated');
    const beforeFuture = (await db.query('select * from vehicle_assignments order by id')).rows;
    await assert.rejects(save([id(11)]), /associação futura/);
    assert.deepEqual((await db.query('select * from vehicle_assignments order by id')).rows, beforeFuture);
    assert.equal((await db.query('select model from vehicles where id=$1',[id(20)])).rows[0].model, 'Modelo');
    await db.exec('reset role');
    await db.exec("delete from vehicle_assignments where active_from > (now() AT TIME ZONE 'Europe/Lisbon')::date");
    await db.exec('set role authenticated');

    // Explicit null must not bypass the allowed-status validation.
    await assert.rejects(db.query(`select s2t_save_internal_vehicle($1,'AA-00-AA','Marca','Alterado',2024,'VIN-TESTE',null,$2::uuid[])`,
      [id(20),[id(10)]]), /Estado da viatura inválido/);
    await assert.rejects(db.query(`select s2t_update_internal_driver($1,'Alterado','','',null)`,
      [id(10)]), /Estado do motorista inválido/);
    assert.equal((await db.query('select status from vehicles where id=$1',[id(20)])).rows[0].status,'Ativo');
    assert.deepEqual((await db.query('select full_name,status from drivers where id=$1',[id(10)])).rows[0],
      {full_name:'Motorista A',status:'Ativo'});

    await save([id(11)]);
    let rows = (await db.query(`select driver_id,active_from,active_until
      from vehicle_assignments order by active_from,driver_id`)).rows;
    assert.equal(rows.length, 2);
    assert.equal(rows[0].driver_id, id(10));
    assert.ok(rows[0].active_until, 'the previous assignment must be closed, not deleted');
    assert.equal(rows[1].driver_id, id(11));
    assert.equal(rows[1].active_until, null);
    assert.equal((await db.query("select active_from = (now() AT TIME ZONE 'Europe/Lisbon')::date as correct from vehicle_assignments where driver_id=$1",[id(11)])).rows[0].correct,true);
    assert.equal((await db.query("select active_until = (now() AT TIME ZONE 'Europe/Lisbon')::date-1 as correct from vehicle_assignments where driver_id=$1",[id(10)])).rows[0].correct,true);
    assert.equal((await db.query('select model from vehicles where id=$1',[id(20)])).rows[0].model, 'Modelo revisto');

    await save([id(11)]);
    assert.equal((await db.query('select count(*)::int as n from vehicle_assignments')).rows[0].n, 2,
      'repeating the same save must not duplicate assignments');
    await assert.rejects(save([]), /iniciada hoje/);
    assert.equal((await db.query('select model from vehicles where id=$1',[id(20)])).rows[0].model, 'Modelo revisto',
      'the failed assignment change must roll back vehicle details');

    await assert.rejects(db.exec('delete from vehicles'));
    await assert.rejects(db.exec('delete from drivers'));
    await assert.rejects(db.exec('delete from vehicle_assignments'));
    await assert.rejects(db.exec("update vehicle_assignments set active_until=(now() AT TIME ZONE 'Europe/Lisbon')::date"));

    await db.exec('reset role');
    await db.query("update vehicle_assignments set active_from=(now() AT TIME ZONE 'Europe/Lisbon')::date-1 where driver_id=$1",[id(11)]);
    await db.query("insert into vehicle_assignments(vehicle_id,driver_id,active_from) values($1,$2,(now() AT TIME ZONE 'Europe/Lisbon')::date+1)",[id(20),id(11)]);
    await db.exec('set role authenticated');
    await login(1);
    const snapshot = async () => (await db.query('select * from vehicle_assignments order by id')).rows;
    const before = await snapshot();
    for (const [query,args] of [
      ['select s2t_archive_internal_vehicle($1)',[id(20)]],
      ['select s2t_deactivate_internal_driver($1)',[id(11)]],
      ["select s2t_update_internal_driver($1,'Alterado','','','Inativo')",[id(11)]]
    ]) {
      await assert.rejects(db.query(query,args), /associação futura/);
      assert.deepEqual(await snapshot(), before);
      assert.equal((await db.query('select status from vehicles where id=$1',[id(20)])).rows[0].status,'Ativo');
      assert.deepEqual((await db.query('select full_name,status from drivers where id=$1',[id(11)])).rows[0],
        {full_name:'Motorista B',status:'Ativo'});
    }
    await db.exec('reset role');
    await db.exec("delete from vehicle_assignments where active_from > (now() AT TIME ZONE 'Europe/Lisbon')::date");
    await db.exec('set role authenticated');
    const archived = (await db.query('select public.s2t_archive_internal_vehicle($1) as result',[id(20)])).rows[0].result;
    assert.equal(archived.status, 'Inativo');
    assert.equal(Number(archived.closed_assignments), 1);
    assert.equal((await db.query("select active_until = (now() AT TIME ZONE 'Europe/Lisbon')::date-1 as correct from vehicle_assignments where driver_id=$1",[id(11)])).rows[0].correct,true);
    assert.equal((await db.query('select status from vehicles where id=$1',[id(20)])).rows[0].status, 'Inativo');

    await db.exec('reset role');
    await db.query("update vehicles set status='Ativo' where id=$1",[id(20)]);
    await db.query(`insert into vehicle_assignments(vehicle_id,driver_id,active_from)
      values($1,$2,(now() AT TIME ZONE 'Europe/Lisbon')::date-2)`,[id(20),id(10)]);
    await db.exec('set role authenticated');
    const deactivated = (await db.query(`select public.s2t_update_internal_driver(
      $1,$2,$3,$4,$5) as result`,[id(10),'Motorista A Revisto','novo@example.test','910000009','Inativo'])).rows[0].result;
    assert.equal(deactivated.status, 'Inativo');
    const savedDriver = (await db.query('select full_name,email,phone,status from drivers where id=$1',[id(10)])).rows[0];
    assert.deepEqual(savedDriver, {full_name:'Motorista A Revisto',email:'novo@example.test',phone:'910000009',status:'Inativo'});
    assert.equal((await db.query("select active_until = (now() AT TIME ZONE 'Europe/Lisbon')::date-1 as correct from vehicle_assignments where driver_id=$1 order by active_from desc limit 1",[id(10)])).rows[0].correct,true);
    await db.exec('reset role');
    await db.query("insert into drivers(id,full_name,status) values($1,'Motorista C','Ativo')",[id(12)]);
    await db.query("insert into vehicle_assignments(vehicle_id,driver_id,active_from) values($1,$2,(now() AT TIME ZONE 'Europe/Lisbon')::date-1)",[id(20),id(12)]);
    await db.exec('set role authenticated');
    const disabled = (await db.query('select s2t_deactivate_internal_driver($1) as result',[id(12)])).rows[0].result;
    assert.equal(Number(disabled.closed_assignments),1);
    assert.equal((await db.query("select active_until = (now() AT TIME ZONE 'Europe/Lisbon')::date-1 as correct from vehicle_assignments where driver_id=$1",[id(12)])).rows[0].correct,true);

    await login(2);
    await assert.rejects(db.query('select public.s2t_archive_internal_vehicle($1)',[id(20)]), /permissão/);
  } finally {
    await db.close();
  }
});

test('both portals use the reviewed lifecycle RPCs instead of deleting fleet history', () => {
  for (const relative of ['app.js','teste/app.js']) {
    const source = fs.readFileSync(path.join(__dirname, '..', relative), 'utf8');
    assert.match(source, /rpc\("s2t_save_internal_vehicle"/);
    assert.match(source, /rpc\("s2t_update_internal_driver"/);
    assert.match(source, /rpc\("s2t_archive_internal_vehicle"/);
    assert.match(source, /rpc\("s2t_deactivate_internal_driver"/);
    assert.doesNotMatch(source, /from\("vehicle_assignments"\)\s*\.delete\(\)/);
    assert.doesNotMatch(source, /from\("vehicles"\)\s*\.delete\(\)/);
    assert.doesNotMatch(source, /from\("drivers"\)\s*\.delete\(\)/);
  }
});

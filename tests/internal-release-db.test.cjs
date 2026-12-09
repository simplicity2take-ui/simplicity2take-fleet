const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {PGlite} = require('../tools/driver-lifecycle-tests/node_modules/@electric-sql/pglite');

test('internal release recovers a single vehicle, its documents, shift and restricted administrative history together', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const uuid = n => '70000000-0000-4000-8000-' + String(n).padStart(12,'0');
  const [admin, driver, outsider, driverId, otherDriverId, car, documentId] = [1,2,3,4,5,6,7].map(uuid);
  const qr = '7'.repeat(32);
  const identity = (database, id) => database.query("select set_config('request.jwt.claim.sub',$1,false)",[id]);
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema auth to authenticated;
    create table profiles(id uuid primary key, role text, status text);
    create table drivers(id uuid primary key, profile_id uuid unique, full_name text, status text);
    create table vehicles(id uuid primary key, qr_token text unique, plate text, brand text, model text, status text);
    create table vehicle_assignments(vehicle_id uuid, driver_id uuid, active boolean, active_from date, active_until date);
    create table documents(id uuid primary key, driver_id uuid, vehicle_id uuid, expiry_date date);
    create table document_viewers(document_id uuid, driver_id uuid, can_view boolean);
    grant select on all tables in schema public to authenticated;
    insert into profiles values ('${admin}','admin','Ativo'),('${driver}','driver','Ativo'),('${outsider}','driver','Ativo');
    insert into drivers values ('${driverId}','${driver}','Motorista de ensaio','Ativo'),
      ('${otherDriverId}','${outsider}','Outro motorista','Ativo');
    insert into vehicles values ('${car}','${qr}','AA-00-AA','Marca','Modelo','Ativo');
    insert into vehicle_assignments values ('${car}','${driverId}',true,(now() AT TIME ZONE 'Europe/Lisbon')::date - 1,null);
    insert into documents values ('${documentId}',null,'${car}',null);
  `);
  const install = async file => db.exec(await fs.readFile(path.join(__dirname,'..',file),'utf8'));
  await install('supabase/migrations/20260928174000_s2t_access_control.sql');
  // Existing dependency of the shift SQL in the Fleet schema.
  await db.exec('create function public.is_admin() returns boolean language sql stable as $$ select public.s2t_is_admin() $$');
  await install('docs/review-proposals/documents-driver-read-policy.sql');
  for (const module of ['native-driver-shifts','native-shift-access','vehicle-acquisitions','vehicle-sales',
    'vehicle-transaction-check','vehicle-maintenance-rules','vehicle-manual-odometer']) await install('supabase/sql/'+module+'.sql');
  await db.exec('alter table drivers add column email text, add column phone text; alter table vehicles add column vehicle_year integer, add column vin text');
  await install('supabase/migrations/20261204170000_internal_fleet_lifecycle.sql');
  await install('supabase/migrations/20261209100000_internal_vehicle_read_boundary.sql');
  await db.query('insert into fleet_private.shift_access(driver_id) values($1)',[driverId]);
  await db.exec('set role authenticated');
  await identity(db, driver);
  const {rows:[{shift}]} = await db.query('select fleet_shift_start($1,$2) as shift',[qr,uuid(8)]);
  await identity(db, admin);
  const lifecycleRequests = [
    ['select s2t_archive_internal_vehicle($1)', [car]],
    ["select s2t_save_internal_vehicle($1,'AA-00-AA','Marca','Alterado',2024,null,'Manutenção',$2::uuid[])", [car,[driverId]]],
    ['select s2t_deactivate_internal_driver($1)', [driverId]],
    ["select s2t_update_internal_driver($1,'Alterado','','','Inativo')", [driverId]]
  ];
  const lifecycleSnapshot = async () => {
    const result = {};
    for (const table of ['drivers','vehicles','vehicle_assignments','driver_shift_sessions'])
      result[table] = (await db.query('select * from '+table)).rows;
    return result;
  };
  // Routine edits that keep both entities active are still possible.
  await db.query("select s2t_save_internal_vehicle($1,'AA-00-AA','Marca','Modelo',2024,null,'Ativo',$2::uuid[])",[car,[driverId]]);
  await db.query("select s2t_update_internal_driver($1,'Motorista de ensaio','','','Ativo')",[driverId]);
  await assert.rejects(db.query('select s2t_require_no_open_internal_shift($1,null)',[driverId]), /permission denied/);
  const openSnapshot = await lifecycleSnapshot();
  await assert.rejects(db.query("select s2t_save_internal_vehicle($1,'AA-00-AA','Marca','Modelo',2024,null,'Inativo',$2::uuid[])",[car,[driverId]]), /Use a ação Arquivar/);
  assert.deepEqual(await lifecycleSnapshot(),openSnapshot);
  for (const [query,args] of lifecycleRequests) {
    await assert.rejects(db.query(query,args), /turno aberto/);
    assert.deepEqual(await lifecycleSnapshot(),openSnapshot);
  }
  await identity(db, driver);
  await db.query('select fleet_shift_end($1,$2)',[shift.id,uuid(9)]);
  await identity(db, admin);
  await db.query('insert into fleet_vehicle_acquisitions(vehicle_id, revision, purchase_km) values ($1,1,1000)',[car]);
  await db.query("insert into fleet_vehicle_sales(vehicle_id, revision, sold_on) values ($1,1,current_date - 1)",[car]);
  await db.query("insert into fleet_vehicle_maintenance_rules(vehicle_id,component,revision,interval_km) values($1,'Filtro de ensaio',1,2000)",[car]);
  await db.query('select fleet_record_manual_odometer($1,$2,1100)',[car,uuid(10)]);

  const protectedTables = ['fleet_vehicle_acquisitions','fleet_vehicle_sales','fleet_vehicle_maintenance_rules','fleet_manual_odometer'];
  const tables = ['vehicles','documents','driver_shift_sessions',...protectedTables];
  async function snapshot(database, user) {
    await identity(database,user);
    const result = {};
    for (const table of tables) result[table] = (await database.query('select * from '+table)).rows;
    return result;
  }
  const original = await snapshot(db,admin);
  for (const table of tables) assert.equal(original[table].length,1,table);
  assert.equal(original.driver_shift_sessions[0].closed_by,driver);
  assert.equal(original.documents[0].vehicle_id,car);
  const restored = new PGlite({loadDataDir:await db.dumpDataDir()});
  t.after(() => restored.close());
  await restored.exec('set role authenticated');
  assert.deepEqual(await snapshot(restored,admin),original);
  const own = await snapshot(restored,driver);
  for (const table of ['vehicles','documents','driver_shift_sessions']) assert.deepEqual(own[table],original[table],table);
  for (const table of protectedTables) assert.deepEqual(own[table],[],table);
  const other = await snapshot(restored,outsider);
  for (const table of tables) assert.deepEqual(other[table],[],table);

  // The same actions are allowed once the shift is explicitly closed.
  await identity(db,admin);
  await db.query(...lifecycleRequests[1]);
  assert.equal((await db.query('select status from vehicles where id=$1',[car])).rows[0].status,'Manutenção');
  await db.query(...lifecycleRequests[0]);
  assert.equal((await db.query('select status from vehicles where id=$1',[car])).rows[0].status,'Inativo');
  await identity(db,driver);
  assert.deepEqual((await db.query('select * from vehicles')).rows,[]);
  assert.deepEqual((await db.query('select * from documents')).rows,[]);
  assert.equal((await db.query('select * from driver_shift_sessions')).rows.length,1);
  await identity(db,admin);
  await db.query(...lifecycleRequests[3]);
  assert.equal((await db.query('select status from drivers where id=$1',[driverId])).rows[0].status,'Inativo');
  await db.query("select s2t_update_internal_driver($1,'Motorista de ensaio','','','Ativo')",[driverId]);
  await db.query(...lifecycleRequests[2]);
  assert.equal((await db.query('select status from drivers where id=$1',[driverId])).rows[0].status,'Inativo');
  assert.deepEqual((await db.query('select * from driver_shift_sessions')).rows,original.driver_shift_sessions);
});

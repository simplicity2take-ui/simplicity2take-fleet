const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const manifest = require('../tools/internal-release-sql.cjs');
const {PGlite} = require('../tools/driver-lifecycle-tests/node_modules/@electric-sql/pglite');

test('internal release recovers a single vehicle, its documents, shift and restricted administrative history together', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const uuid = n => '70000000-0000-4000-8000-' + String(n).padStart(12,'0');
  const [admin, driver, outsider, driverId, otherDriverId, car, documentId] = [1,2,3,4,5,6,7].map(uuid);
  const qr = '7'.repeat(32);
  const identity = (database, id) => database.query("select set_config('request.jwt.claim.sub',$1,false)",[id]);
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema auth to authenticated;
    create type public.app_role as enum ('admin','driver');
    create table profiles(id uuid primary key, role public.app_role, status text);
    create table drivers(id uuid primary key, profile_id uuid unique, full_name text, status text);
    create table vehicles(id uuid primary key, qr_token text unique, plate text, brand text, model text, status text);
    create table vehicle_assignments(vehicle_id uuid, driver_id uuid, active_from date, active_until date);
    create table documents(id uuid primary key, driver_id uuid, vehicle_id uuid, expiry_date date, drive_file_id text,
      name text,document_type text,document_number text,policy_number text,issue_date date,observations text,original_file_name text,mime_type text,drive_web_view_link text,uploaded_by uuid);
    create table document_viewers(document_id uuid, driver_id uuid, can_view boolean, primary key(document_id,driver_id));
    grant select on all tables in schema public to authenticated;
    grant insert,update,delete on documents,document_viewers to authenticated;
    grant select,insert,update,delete on all tables in schema public to service_role;
    insert into profiles values ('${admin}','admin','Ativo'),('${driver}','driver','Ativo'),('${outsider}','driver','Ativo');
    insert into drivers values ('${driverId}','${driver}','Motorista de ensaio','Ativo'),
      ('${otherDriverId}','${outsider}','Outro motorista','Ativo');
    insert into vehicles values ('${car}','${qr}','AA-00-AA','Marca','Modelo','Ativo');
    insert into vehicle_assignments values ('${car}','${driverId}',(now() AT TIME ZONE 'Europe/Lisbon')::date - 1,null);
    insert into documents(id,driver_id,vehicle_id,expiry_date,drive_file_id) values ('${documentId}',null,'${car}',null,'synthetic-drive-file');
  `);
  const install = async file => db.exec(await fs.readFile(path.join(__dirname,'..',file),'utf8'));
  const available=(await fs.readdir(path.join(__dirname,'../supabase/migrations'))).filter(name=>/^\d{14}_internal_.*\.sql$/.test(name)).sort();
  assert.deepEqual([...manifest.candidateMigrations],available,'every internal migration must be reviewed in the manifest');
  for(const file of manifest.compatibilitySql) await install(file);
  for(const name of manifest.baseMigrations) await install('supabase/migrations/'+name);
  // Deliberately model a permissive legacy helper; the candidate must not rely
  // on its unknown deployed definition for native shift authorization.
  await db.exec('create function public.is_admin() returns boolean language sql stable as $$ select true $$');
  await db.exec('alter table drivers add column email text, add column phone text; alter table vehicles add column vehicle_year integer, add column vin text; alter table vehicle_assignments add column source text');
  await db.exec('grant select,insert,update on platform_trip_records,platform_activity_events to service_role');
  const preflightSql=await fs.readFile(path.join(__dirname,'../docs/internal-v1-preflight.sql'),'utf8');
  const dataPreflightSql=await fs.readFile(path.join(__dirname,'../docs/internal-v1-data-preflight.sql'),'utf8');
  const preflight=async()=> (await db.query(preflightSql)).rows;
  const dataPreflight=async()=> (await db.query(dataPreflightSql)).rows;
  await db.exec('begin read only');
  const baselinePreflight=await preflight();
  assert.ok(baselinePreflight.every(row=>row.ok===true),JSON.stringify(baselinePreflight));
  assert.equal(baselinePreflight.length,55);
  const baselineData=await dataPreflight();
  const blocked=rows=>rows.filter(row=>row.severity==='block'&&Number(row.affected_count)>0).map(row=>row.check_name);
  assert.deepEqual(blocked(baselineData),[]);
  assert.equal(baselineData.length,19);
  await db.exec('rollback');
  // Detect missing dependencies and conflicting historical records without changing them.
  await db.exec('begin; alter table documents rename column expiry_date to incompatible_expiry_date');
  assert.deepEqual((await preflight()).filter(row=>!row.ok).map(row=>row.check_name),['column:documents.expiry_date']);
  await db.exec('rollback');
  await db.query('begin');
  await db.query('insert into documents(id,driver_id,vehicle_id,drive_file_id) values($1,$2,$3,$4)',[uuid(90),driverId,car,'synthetic-drive-file']);
  await db.query('insert into document_viewers values($1,$2,true)',[uuid(90),otherDriverId]);
  assert.deepEqual(blocked(await dataPreflight()),['documents_dual_owner','drive_duplicate_id_groups','personal_document_explicit_grant']);
  await db.exec('rollback');
  assert.deepEqual(await preflight(),baselinePreflight);
  assert.deepEqual(await dataPreflight(),baselineData);
  for(const file of manifest.reviewedSql) await install(file);
  for(const name of manifest.candidateMigrations) {
    if(name==='20261210170000_internal_active_admin_boundary.sql'){
      // Reproduce the legacy NULL-as-active authorization before applying the fix.
      await db.query('update profiles set status=null where id=$1',[admin]);
      await identity(db,admin);
      assert.equal((await db.query('select public.s2t_is_admin() as allowed')).rows[0].allowed,true);
      assert.equal((await db.query('select public.s2t_is_active_internal_admin() as allowed')).rows[0].allowed,true);
      await db.query("update profiles set status='Ativo' where id=$1",[admin]);
    }
    await install('supabase/migrations/'+name);
  }
  assert.equal((await db.query("select to_regprocedure('public.s2t_apply_internal_bolt_snapshot(uuid,jsonb)') is null as removed")).rows[0].removed,true);
  const postflightSql=await fs.readFile(path.join(__dirname,'../docs/internal-v1-postflight.sql'),'utf8');
  const postflight=async()=> (await db.query(postflightSql)).rows;
  const baselineChecks=await postflight();
  assert.equal(baselineChecks.length,24);
  assert.ok(baselineChecks.every(row=>row.ok===true),JSON.stringify(baselineChecks));
  await db.exec('begin; grant execute on function public.s2t_import_uber_trips(jsonb) to authenticated; drop policy "s2t internal vehicle read boundary" on public.vehicles');
  const failedChecks=(await postflight()).filter(row=>!row.ok).map(row=>row.check_name);
  assert.deepEqual(failedChecks,['restrictive_read:vehicles','service_only:public.s2t_import_uber_trips(jsonb)']);
  await db.exec('rollback');
  assert.deepEqual(await postflight(),baselineChecks);
  await db.exec('begin; grant select on fleet_private.document_upload_reservations to authenticated; grant execute on function public.s2t_reserve_internal_document_upload(uuid,text,boolean) to service_role');
  assert.deepEqual((await postflight()).filter(row=>!row.ok).map(row=>row.check_name),['document_upload_reservation_rpc','private_document_upload_reservations']);
  await db.exec('rollback');
  assert.deepEqual(await postflight(),baselineChecks);
  await db.exec('begin; grant select on fleet_private.drive_folder_reservations to authenticated; grant execute on function public.s2t_resolve_internal_drive_folder(text,text) to service_role');
  assert.deepEqual((await postflight()).filter(row=>!row.ok).map(row=>row.check_name),['drive_folder_reservation_rpc','private_drive_folder_reservations']);
  await db.exec('rollback');
  assert.deepEqual(await postflight(),baselineChecks);

  await assert.rejects(db.query('insert into documents(id,drive_file_id) values($1,$2)',[uuid(88),'synthetic-drive-file']), /unique constraint/);
  assert.equal((await db.query('select count(*)::int n from documents')).rows[0].n,1);

  await db.exec('begin; set local role authenticated');
  await identity(db,admin);
  const createdId=uuid(89);
  const createdPayload={id:createdId,name:'Documento fictício',document_type:'Outros',drive_file_id:'atomic-drive-fixture'};
  const created=(await db.query('select public.s2t_save_internal_document(null,$1::jsonb,$2::uuid[]) as id',[JSON.stringify(createdPayload),[driverId]])).rows[0].id;
  assert.equal(created,createdId);
  assert.equal((await db.query('select count(*)::int n from document_viewers where document_id=$1',[createdId])).rows[0].n,1);
  const listDocuments=async()=> (await db.query('select public.s2t_list_internal_documents() as doc')).rows.map(row=>row.doc);
  const adminDocs=await listDocuments();
  assert.equal(adminDocs.length,2);
  assert.deepEqual(adminDocs.find(doc=>doc.id===createdId).viewer_driver_ids,[driverId]);
  assert.equal(adminDocs.find(doc=>doc.id===createdId).edit_revision,2);
  await identity(db,driver);
  assert.equal((await listDocuments()).length,2);
  assert.deepEqual((await listDocuments()).find(doc=>doc.id===createdId).viewer_driver_ids,[driverId]);
  await identity(db,outsider);
  assert.deepEqual(await listDocuments(),[]);
  await identity(db,admin);
  await db.query('select public.s2t_save_internal_document($1,$2::jsonb,$3::uuid[])',[createdId,JSON.stringify({...createdPayload,edit_revision:2}),[otherDriverId]]);
  const updated=(await listDocuments()).find(doc=>doc.id===createdId);
  assert.equal(updated.edit_revision,5);
  assert.deepEqual(updated.viewer_driver_ids,[otherDriverId]);
  await identity(db,driver);
  assert.ok(!(await listDocuments()).some(doc=>doc.id===createdId));
  await identity(db,outsider);
  assert.deepEqual((await listDocuments()).map(doc=>doc.id),[createdId]);
  await db.exec('rollback');
  for(const role of ['anon','service_role']){
    await db.exec('set role '+role);
    await assert.rejects(listDocuments(),/permission denied/);
    await db.exec('reset role');
  }

  // All candidate migrations coexist in the same fixture.
  await db.exec('set role service_role');
  const trip={source_trip_id:'synthetic-uber-trip',driver_id:driverId,vehicle_id:car,observed_at:'2026-12-01T10:00:00Z'};
  const importTrip=async database=>(await database.query('select public.s2t_import_uber_trips($1::jsonb) n',[JSON.stringify([trip])])).rows[0].n;
  assert.equal(await importTrip(db),1);
  const syncId=uuid(99);
  const reserve=async database=>(await database.query('select public.s2t_begin_internal_bolt_operation($1)->>\'state\' state',[syncId])).rows[0].state;
  assert.equal(await reserve(db),'reserved');
  await db.query('select public.s2t_apply_reserved_internal_bolt_snapshot($1,$2::jsonb)',[syncId,JSON.stringify({version:1,vehicles:[],drivers:[]})]);
  assert.equal(await reserve(db),'committed');
  await db.exec('reset role');
  await db.query('insert into fleet_private.shift_access(driver_id) values($1)',[driverId]);
  await db.exec('set role authenticated');
  await identity(db, driver);
  const {rows:[{shift}]} = await db.query('select fleet_shift_start($1,$2) as shift',[qr,uuid(8)]);
  // Neither another active driver nor a permissive legacy SELECT policy
  // may expose or close this shift.
  await db.exec('reset role; create policy legacy_native_shift_all on driver_shift_sessions for select to authenticated using(true); set role authenticated');
  await identity(db,outsider);
  assert.deepEqual((await db.query('select * from driver_shift_sessions')).rows,[]);
  await assert.rejects(db.query('select fleet_shift_admin_close($1,$2,$3)',[shift.id,uuid(91),'Motivo sintético']),/Administrador ativo/);
  await identity(db,driver);
  assert.equal((await db.query('select * from driver_shift_sessions')).rows.length,1);
  await assert.rejects(db.query('select fleet_shift_admin_close($1,$2,$3)',[shift.id,uuid(92),'Motivo sintético']),/Administrador ativo/);
  await identity(db, admin);
  await db.exec('reset role');
  await db.query('update profiles set status=null where id=$1',[admin]);
  await db.exec('set role authenticated');
  assert.equal((await db.query('select public.s2t_is_admin() as allowed')).rows[0].allowed,false);
  assert.deepEqual((await db.query('select * from driver_shift_sessions')).rows,[]);
  await assert.rejects(db.query('select fleet_shift_admin_close($1,$2,$3)',[shift.id,uuid(93),'Motivo sintético']),/Administrador ativo/);
  await assert.rejects(db.query("select s2t_update_internal_driver($1,'Alterado','','','Ativo')",[driverId]),/Sem permissão/);
  await db.exec('reset role');
  await db.query("update profiles set status='Ativo' where id=$1",[admin]);
  await db.exec('set role authenticated');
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
  const tables = ['vehicles','documents','driver_shift_sessions','platform_trip_records',...protectedTables];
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
  for (const table of ['vehicles','documents','driver_shift_sessions','platform_trip_records']) assert.deepEqual(own[table],original[table],table);
  for (const table of protectedTables) assert.deepEqual(own[table],[],table);
  const other = await snapshot(restored,outsider);
  for (const table of tables) assert.deepEqual(other[table],[],table);

  await restored.exec('reset role; set role service_role');
  assert.equal(await reserve(restored),'committed');
  assert.equal(await importTrip(restored),1);
  await restored.exec('reset role');

  // Confirm valid administrative closure on a separate turn in the restored fixture.
  await restored.exec('set role authenticated');
  await identity(restored,driver);
  const reopened=(await restored.query('select fleet_shift_start($1,$2) shift',[qr,uuid(94)])).rows[0].shift;
  await identity(restored,admin);
  const closed=(await restored.query('select fleet_shift_admin_close($1,$2,$3) shift',[reopened.id,uuid(95),'Motivo sintético'])).rows[0].shift;
  assert.equal(closed.closure_kind,'admin');
  assert.equal(closed.closed_by,admin);
  assert.equal(closed.closure_note,'Motivo sintético');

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

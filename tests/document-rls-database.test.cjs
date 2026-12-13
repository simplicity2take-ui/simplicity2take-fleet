const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { PGlite } = require('../tools/driver-lifecycle-tests/node_modules/@electric-sql/pglite');

const read = file => fs.readFile(path.join(__dirname, '..', file), 'utf8');
const uuid = n => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');

test('document SELECT policy with repository helpers and overlapping RLS policies', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated;
    CREATE TABLE profiles(id uuid PRIMARY KEY, role text, status text);
    CREATE TABLE drivers(id uuid PRIMARY KEY, profile_id uuid UNIQUE, status text);
    CREATE TABLE vehicles(id int PRIMARY KEY);
    CREATE TABLE vehicle_assignments(vehicle_id int, driver_id uuid, active boolean, active_from date, active_until date);
    CREATE TABLE documents(id text PRIMARY KEY, driver_id uuid, vehicle_id int, expiry_date date);
    CREATE TABLE document_viewers(document_id text, driver_id uuid, can_view boolean);
    GRANT SELECT ON ALL TABLES IN SCHEMA public TO anon, authenticated;
  `);
  await db.exec(await read('supabase/migrations/20260928174000_s2t_access_control.sql'));
  // A dated record can have either legacy policy name. Keep an independent permissive
  // SELECT policy in the fixture to verify that the document boundary always applies.
  await db.exec(`
    CREATE POLICY "s2t documents select" ON documents FOR SELECT TO authenticated USING (true);
    CREATE POLICY "fixture independent grant" ON documents FOR SELECT TO authenticated USING (true);
    CREATE POLICY "fixture independent vehicles" ON vehicles FOR SELECT TO authenticated USING (true);
    CREATE POLICY "fixture independent viewers" ON document_viewers FOR SELECT TO authenticated USING (true);
  `);
  const candidate = await read('docs/review-proposals/documents-driver-read-policy.sql');
  await db.exec(candidate);
  await db.exec(candidate);
  const vehicleBoundary = await read('supabase/migrations/20261209100000_internal_vehicle_read_boundary.sql');
  await db.exec(vehicleBoundary);
  await db.exec(vehicleBoundary);
  await db.exec(await read('supabase/migrations/20261213020847_internal_document_viewer_read_boundary.sql'));
  const admin = uuid(1), alice = uuid(2), bob = uuid(3), orphan = uuid(4);
  const driverA = uuid(11), driverB = uuid(12);
  await db.exec(`
    INSERT INTO profiles VALUES
      ('${admin}', 'admin', 'Ativo'), ('${alice}', 'driver', 'Ativo'),
      ('${bob}', 'driver', 'Ativo'), ('${orphan}', 'driver', 'Ativo');
    INSERT INTO drivers VALUES ('${driverA}', '${alice}', 'Ativo'), ('${driverB}', '${bob}', 'Ativo');
    SET TIME ZONE 'Pacific/Honolulu';
    BEGIN;
  `);
  const today = "(now() AT TIME ZONE 'Europe/Lisbon')::date";
  await db.exec(`
    INSERT INTO vehicles VALUES (1),(2),(3),(4),(5),(6),(7);
    INSERT INTO vehicle_assignments VALUES
      (1, '${driverA}', true, ${today}, ${today}), (2, '${driverB}', true, ${today}, null),
      (3, '${driverA}', true, ${today}-4, ${today}-1), (4, '${driverA}', true, ${today}+1, null),
      (5, '${driverA}', false, ${today}, null), (6, '${driverA}', true, null, null), (7, '${driverA}', null, ${today}, null);
    INSERT INTO documents VALUES
      ('alice', '${driverA}', null, null), ('bob', '${driverB}', null, null),
      ('expired', '${driverA}', null, ${today}-1), ('shared', null, null, ${today}),
      ('revoked', null, null, null), ('private', null, null, null),
      ('car-1', null, 1, null), ('car-2', null, 2, null), ('car-3', null, 3, null), ('car-4', null, 4, null),
      ('car-5', null, 5, null), ('car-7', null, 7, null), ('invalid', '${driverA}', 1, null);
    INSERT INTO document_viewers VALUES
      ('shared', '${driverA}', true), ('revoked', '${driverA}', false),
      ('car-2', '${driverA}', true), ('bob', '${driverA}', true),
      ('bob', '${driverB}', true);
  `);

  async function visible(role, subject, table = 'documents') {
    await db.exec(role === 'anon' ? 'SET LOCAL ROLE anon' : 'SET LOCAL ROLE authenticated');
    try {
      await db.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [subject]);
      const result = await db.query('SELECT id FROM '+table+' ORDER BY id');
      return result.rows.map(row => row.id);
    } finally {
      await db.exec('RESET ROLE');
    }
  }
  async function visibleViewer(role, subject) {
    await db.exec(role === 'anon' ? 'SET LOCAL ROLE anon' : 'SET LOCAL ROLE authenticated');
    try {
      await db.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [subject]);
      const result = await db.query('SELECT document_id, driver_id, can_view FROM document_viewers ORDER BY document_id, driver_id');
      return result.rows.map(row => [row.document_id, row.driver_id, row.can_view]);
    } finally { await db.exec('RESET ROLE'); }
  }
  const all = ['alice', 'bob', 'car-1', 'car-2', 'car-3', 'car-4', 'car-5', 'car-7', 'expired', 'invalid', 'private', 'revoked', 'shared'];
  assert.deepEqual(await visible('authenticated', admin), all);
  const vehicles = (role, user) => visible(role,user,'vehicles');
  assert.deepEqual(await vehicles('authenticated',admin),[1,2,3,4,5,6,7]);
  assert.deepEqual(await vehicles('authenticated',alice),[1,7]);
  assert.deepEqual(await vehicles('authenticated',bob),[2]);
  assert.deepEqual(await vehicles('authenticated',orphan),[]);
  assert.deepEqual(await vehicles('authenticated',''),[]);
  assert.deepEqual(await vehicles('anon',''),[]);
  await db.exec('DROP POLICY "fixture independent vehicles" ON vehicles');
  assert.deepEqual(await vehicles('authenticated',alice),[1,7]);
  assert.deepEqual(await vehicles('authenticated',bob),[2]);
  await db.exec('CREATE POLICY "fixture independent vehicles" ON vehicles FOR SELECT TO authenticated USING (true)');
  assert.deepEqual(await visible('authenticated', alice), ['alice', 'car-1', 'car-7', 'shared']);
  assert.deepEqual(await visible('authenticated', bob), ['bob', 'car-2']);
  assert.deepEqual(await visible('authenticated', orphan), []);
  assert.deepEqual(await visible('authenticated', ''), []);
  assert.deepEqual(await visible('anon', ''), []);
  assert.equal((await visibleViewer('authenticated',admin)).length,5);
  assert.deepEqual(await visibleViewer('authenticated',alice),[['bob',driverA,true],['car-2',driverA,true],['shared',driverA,true]]);
  assert.deepEqual(await visibleViewer('authenticated',bob),[['bob',driverB,true]]);
  assert.deepEqual(await visibleViewer('authenticated',orphan),[]);
  assert.deepEqual(await visibleViewer('authenticated',''),[]);
  assert.deepEqual(await visibleViewer('anon',''),[]);

  await db.query("UPDATE drivers SET status = 'Inativo' WHERE id = $1", [driverA]);
  assert.deepEqual(await visible('authenticated', alice), []);
  assert.deepEqual(await vehicles('authenticated',alice),[]);
  assert.deepEqual(await visibleViewer('authenticated',alice),[]);
  await db.query("UPDATE profiles SET status = 'Inativo' WHERE id = $1", [bob]);
  assert.deepEqual(await visible('authenticated', bob), []);
  assert.deepEqual(await vehicles('authenticated',bob),[]);
  assert.deepEqual(await visibleViewer('authenticated',bob),[]);
  await db.query("UPDATE profiles SET role = 'candidate', status = 'Ativo' WHERE id = $1", [bob]);
  assert.deepEqual(await visible('authenticated', bob), []);
  assert.deepEqual(await vehicles('authenticated',bob),[]);
  assert.deepEqual(await visibleViewer('authenticated',bob),[]);
  await db.query('UPDATE profiles SET status = null WHERE id = $1', [admin]);
  assert.deepEqual(await visible('authenticated', admin), []);
  assert.deepEqual(await vehicles('authenticated',admin),[]);
  assert.deepEqual(await visibleViewer('authenticated',admin),[]);
  await db.exec('ROLLBACK');
});

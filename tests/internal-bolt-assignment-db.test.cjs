const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {PGlite} = require('../tools/driver-lifecycle-tests/node_modules/@electric-sql/pglite');

test('internal Bolt assignment RPC validates and writes in a single locked transaction', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const id = n => '80000000-0000-4000-8000-' + String(n).padStart(12,'0');
  const [driver,other,vehicle,otherVehicle,failingVehicle] = [1,2,3,4,5].map(id);
  const today = "(now() at time zone 'Europe/Lisbon')::date";
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table drivers(id uuid primary key,status text);
    create table vehicles(id uuid primary key,status text);
    create table vehicle_assignments(
      id uuid primary key default gen_random_uuid(),
      driver_id uuid references drivers(id),vehicle_id uuid references vehicles(id),
      active boolean,active_from date,active_until date,source text,
      check (source is distinct from 'bolt' or vehicle_id <> '${failingVehicle}')
    );
    grant select,insert,update,delete on all tables in schema public to service_role;
    insert into drivers values ('${driver}','Ativo'),('${other}','Ativo');
    insert into vehicles values ('${vehicle}','Ativo'),('${otherVehicle}','Ativo'),('${failingVehicle}','Ativo');
  `);
  for (const zone of ['Pacific/Kiritimati','Pacific/Pago_Pago']) {
    await db.query("select set_config('TimeZone',$1,false)",[zone]);
    if ((await db.query(`select current_date <> ${today} as differs`)).rows[0].differs) break;
  }
  assert.equal((await db.query(`select current_date <> ${today} as differs`)).rows[0].differs,true);
  const sql = fs.readFileSync(path.join(__dirname,'../supabase/migrations/20261209110000_internal_bolt_assignment_rpc.sql'),'utf8');
  await db.exec(sql);
  // A repeated candidate installation is safe.
  await db.exec(sql);
  const call = async (d=driver,v=vehicle) => (await db.query('select s2t_review_internal_bolt_assignment($1,$2) as result',[d,v])).rows[0].result;
  for (const role of ['anon','authenticated']) {
    await db.exec('set role '+role);
    await assert.rejects(call(),/permission denied/);
    await db.exec('reset role');
  }
  await assert.rejects(call(),/Server role required/);
  const snapshot = async () => (await db.query('select * from vehicle_assignments order by id')).rows;
  const cases = [
    {label:'new', rows:[], expected:'created'},
    {label:'history',rows:[[driver,vehicle,true,'-4','-1']],expected:'created'},
    {label:'current matching',rows:[[driver,vehicle,true,'-1',null]],expected:'unchanged'},
    {label:'legacy null flag',rows:[[driver,vehicle,null,'-1',null]],expected:'unchanged'},
    {label:'ends today',rows:[[driver,vehicle,true,'-1','+0']],expected:'unchanged'},
    {label:'other vehicle',rows:[[driver,otherVehicle,true,'-1',null]],expected:'conflict'},
    {label:'other driver',rows:[[other,vehicle,true,'-1',null]],expected:'conflict'},
    {label:'duplicate',rows:[[driver,vehicle,true,'-1',null],[driver,vehicle,true,'-1',null]],expected:'conflict'},
    {label:'future driver',rows:[[driver,vehicle,true,'+1',null]],expected:'conflict'},
    {label:'future vehicle',rows:[[other,vehicle,true,'+1',null]],expected:'conflict'},
    {label:'revoked',rows:[[driver,vehicle,false,'-1',null]],expected:'conflict'},
    {label:'missing start',rows:[[driver,vehicle,true,null,null]],expected:'conflict'},
    {label:'inactive driver',rows:[],driverStatus:'Inativo',expected:'conflict'},
    {label:'maintenance vehicle',rows:[],vehicleStatus:'Manutenção',expected:'conflict'}
  ];
  for (const scenario of cases) {
    await db.exec('reset role; delete from vehicle_assignments');
    await db.query('update drivers set status=$1 where id=$2',[scenario.driverStatus||'Ativo',driver]);
    await db.query('update vehicles set status=$1 where id=$2',[scenario.vehicleStatus||'Ativo',vehicle]);
    for (const [d,v,active,start,end] of scenario.rows) {
      const date = offset => offset===null?'null':today+offset;
      await db.query(`insert into vehicle_assignments(driver_id,vehicle_id,active,active_from,active_until,source)
        values($1,$2,$3,${date(start)},${date(end)},'manual')`,[d,v,active]);
    }
    const before = await snapshot();
    await db.exec('set role service_role; begin');
    assert.equal(await call(),scenario.expected,scenario.label);
    const lock = await db.query("select mode from pg_locks where relation='public.vehicle_assignments'::regclass and pid=pg_backend_pid()");
    assert.ok(lock.rows.some(row=>row.mode==='ShareRowExclusiveLock'),scenario.label);
    await db.exec('commit');
    const after = await snapshot();
    if(scenario.expected==='created') {
      assert.equal(after.length,before.length+1,scenario.label);
      assert.deepEqual(after.filter(row=>row.source!=='bolt'),before,scenario.label);
      assert.equal((await db.query(`select active_from=${today} and active and active_until is null as valid from vehicle_assignments where source='bolt'`)).rows[0].valid,true);
      assert.equal(await call(),'unchanged',scenario.label);
      assert.deepEqual(await snapshot(),after,scenario.label);
    } else assert.deepEqual(after,before,scenario.label);
  }
  await db.exec("reset role; delete from vehicle_assignments; update drivers set status='Ativo'; set role service_role");
  await assert.rejects(call(driver,failingVehicle),/check constraint/);
  assert.deepEqual(await snapshot(),[]);
  assert.equal(await call(id(99),otherVehicle),'conflict');
  assert.equal(await call(driver,id(99)),'conflict');
  assert.deepEqual(await snapshot(),[]);
});

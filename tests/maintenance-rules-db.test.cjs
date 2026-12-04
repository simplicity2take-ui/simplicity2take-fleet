const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {PGlite} = require('../tools/driver-lifecycle-tests/node_modules/@electric-sql/pglite');

test('maintenance rules use the visible vehicle, component and latest revision for both limits', async t => {
  const db = new PGlite();
  const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
  const login = n => db.query("select set_config('fixture.uid',$1,false)",[id(n)]);
  const rule = (car, name, rev, km, days, warnKm=null, warnDays=null, inspection=false, enabled=true) => db.query(
    'insert into fleet_vehicle_maintenance_rules(vehicle_id,component,revision,interval_km,interval_days,warn_km,warn_days,inspection_only,enabled) values($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [id(car),name,rev,km,days,warnKm,warnDays,inspection,enabled]);
  const assess = async (car, component, km, date, serviceKm=100, serviceDate='2024-02-28') => (await db.query(
    'select * from fleet_assess_maintenance($1,$2,$3,$4,$5,$6)',[id(car),component,serviceKm,km,serviceDate,date])).rows;
  try {
    await db.exec(`create role anon; create role authenticated; create schema auth;
      create function auth.uid() returns uuid language sql stable as $$select current_setting('fixture.uid',true)::uuid$$;
      grant usage on schema auth to authenticated;
      create table profiles(id uuid primary key, role text, status text);
      create table vehicles(id uuid primary key, visible boolean);
      alter table vehicles enable row level security;
      create policy fixture_visible on vehicles for select using (visible);
      grant select on profiles,vehicles to authenticated;`);
    for (const [n,role,status] of [[1,'admin','Ativo'],[2,'driver','Ativo'],[3,'mechanic','Ativo'],[4,'admin','Inativo'],[5,'accountant','Ativo']])
      await db.query('insert into profiles values($1,$2,$3)',[id(n),role,status]);
    await db.query('insert into vehicles values($1,true),($2,true),($3,false)',[id(7),id(8),id(9)]);
    await db.exec(fs.readFileSync(require.resolve('../supabase/sql/vehicle-maintenance-rules.sql'),'utf8'));
    await db.exec('set role authenticated');
    await login(1);
    await t.test('fleet dashboard returns the last page for 43 vehicles with 17 components each', async () => {
      await db.exec('begin; reset role');
      try {
        await db.exec(`insert into vehicles select md5('car-'||n)::uuid,true from generate_series(1,43) n;
          set role authenticated;
          insert into fleet_vehicle_maintenance_rules(vehicle_id,component,revision,interval_km)
          select md5('car-'||v)::uuid,'Componente '||c,1,1000+c
          from generate_series(1,43) v cross join generate_series(1,17) c;
          insert into fleet_maintenance_services(vehicle_id,component_key,rule_revision,performed_on,odometer_km)
          select vehicle_id,component_key,revision,(now() at time zone 'Europe/Lisbon')::date - 1,100
          from fleet_current_maintenance_rules;`);
        const query = `select fleet_maintenance_calendar_alerts($1,
          (select jsonb_object_agg(md5('car-'||v)::uuid,2000) from generate_series(1,43) v), $2) as page`;
        const {page} = (await db.query(query,[74,null])).rows[0];
        assert.deepEqual([page.total,page.page,page.items.length],[731,74,1]);
        assert.deepEqual([page.items[0].component,page.items[0].km_remaining],['Componente 17',-883]);
        const vehicleId = page.items[0].vehicle_id;
        const filtered = (await db.query(query,[74,vehicleId])).rows[0].page;
        assert.deepEqual([filtered.total,filtered.page,filtered.items.length],[17,2,7]);
        assert.ok(filtered.items.every(item => item.vehicle_id === vehicleId));
        await login(2);
        assert.deepEqual((await db.query(query,[1,vehicleId])).rows[0].page,{total:0,page:1,items:[]});
      } finally {await db.exec('rollback');}
    });
    await assert.rejects(db.query('insert into fleet_vehicle_maintenance_rules(vehicle_id,component,revision,inspection_only,recorded_by) values($1,$2,1,true,$3)',[id(7),'Travões',id(2)]));
    await rule(7,'Filtro',1,2000,3,200,1);
    await rule(8,'Filtro',1,1000,null);
    await rule(7,'Travões',1,null,null,null,null,true);
    for (const [km,date,kmStatus,timeStatus] of [
      [1899,'2024-02-29','ok','ok'],[1900,'2024-03-01','approaching','approaching'],
      [2100,'2024-03-02','due','due'],[2101,'2024-03-03','overdue','overdue'],
      [null,'2024-03-03','unknown','overdue'],[99,'2024-02-27','unknown','unknown'],
      [2100,null,'due','unknown']
    ]) {
      const [row] = await assess(7,' filtro ',km,date);
      assert.deepEqual([row.km_status,row.time_status],[kmStatus,timeStatus]);
    }
    const [other] = await assess(8,'Filtro',1100,null);
    assert.deepEqual([Number(other.km_remaining),other.time_status],[0,'not_applicable']);
    const [inspection] = await assess(7,'Travões',null,null);
    assert.deepEqual([inspection.inspection_only,inspection.km_status,inspection.time_status],[true,'not_applicable','not_applicable']);
    for (const args of [[7,'filtro',1,100,null],[7,'Filtro',3,100,null],[7,'Filtro',2,0,null],
      [7,'Filtro',2,null,null],[7,'Filtro',2,100,null,101],[7,'Filtro',2,null,10,1],[9,'Filtro',1,100,null]]) {
      await assert.rejects(rule(...args));
    }
    const service = (daysAgo, km, rev=1, car=7, author=1) => db.query(
      `insert into fleet_maintenance_services(vehicle_id,component_key,rule_revision,performed_on,odometer_km,recorded_by)
       values ($1,'filtro',$2,(now() at time zone 'Europe/Lisbon')::date - $3::integer,$4,$5)`,
      [id(car),rev,daysAgo,km,id(author)]);
    const status = async (car, km=null) => (await db.query(
      "select * from fleet_maintenance_status($1,'filtro',$2)",[id(car),km])).rows[0];
    assert.equal((await status(7,1500)).time_status,'unknown');
    const alerts = async () => (await db.query('select fleet_maintenance_calendar_alerts() as result')).rows[0].result;
    await rule(7,'Vencida',1,null,1);
    await db.query("insert into fleet_maintenance_services(vehicle_id,component_key,rule_revision,performed_on) values ($1,'vencida',1,(now() at time zone 'Europe/Lisbon')::date - 5)",[id(7)]);
    for (let i=0;i<11;i++) await rule(8,'Pendente '+i,1,null,3);
    await service(3,1000);
    const overview = await alerts();
    assert.equal(overview.items[0].component_key,'vencida');
    const alias = await db.query("select * from fleet_maintenance_status($1,' Filtro ',3000)",[id(7)]);
    assert.deepEqual(alias.rows[0],await status(7,3000));
    assert.equal(overview.total,13);
    assert.equal(overview.items.length,10);
    const alertPage = async page => (await db.query('select fleet_maintenance_calendar_alerts($1) as result',[page])).rows[0].result;
    const secondPage = await alertPage(2);
    assert.deepEqual([secondPage.page,secondPage.total,secondPage.items.length],[2,13,3]);
    const keys = [...overview.items,...secondPage.items].map(r=>r.vehicle_id + '/' + r.component_key);
    assert.equal(new Set(keys).size,13);
    assert.deepEqual(await alertPage(2147483647),secondPage);
    assert.deepEqual(await alertPage(-1),overview);
    assert.deepEqual(overview.items.slice(0,3).map(r=>r.time_status),['overdue','due','unknown']);
    assert.equal(overview.items[0].days_remaining,-4);
    await rule(7,'Vencida',2,null,1,null,null,false,false);
    assert.equal((await alerts()).total,12);
    await service(10,900); // late entry of older work must not move the reference
    await service(1,100,1,8);
    const combinedAlerts = async readings => (await db.query('select fleet_maintenance_calendar_alerts(1,$1::jsonb) as result',[JSON.stringify(readings)])).rows[0].result;
    // A lower-priority calendar date must not move a smaller km overrun onto page one.
    await db.exec('begin');
    await rule(7,'Filtro',2,2000,100);
    for (let n=1;n<=10;n++) {
      const component='Distância '+n;
      await rule(7,component,1,2000-n,null);
      await db.query(`insert into fleet_maintenance_services(vehicle_id,component_key,rule_revision,performed_on,odometer_km)
        values ($1,lower($2),1,(now() at time zone 'Europe/Lisbon')::date,1000)`,[id(7),component]);
    }
    const odometers = {[id(7)]:3001};
    const distancePage = await combinedAlerts(odometers);
    assert.deepEqual(distancePage.items.map(r=>r.km_remaining),[-11,-10,-9,-8,-7,-6,-5,-4,-3,-2]);
    const following = (await db.query('select fleet_maintenance_calendar_alerts(2,$1::jsonb) as result',
      [JSON.stringify(odometers)])).rows[0].result;
    assert.deepEqual([following.items[0].component_key,following.items[0].km_remaining],['filtro',-1]);
    await db.exec('rollback');
    const mixed = await combinedAlerts({[id(7)]:3000.25,[id(8)]:1100});
    assert.equal(mixed.total,13);
    const filter7 = mixed.items.find(r=>r.vehicle_id===id(7) && r.component_key==='filtro');
    const filter8 = mixed.items.find(r=>r.vehicle_id===id(8) && r.component_key==='filtro');
    assert.deepEqual([filter7.time_status,filter7.km_status,filter7.km_remaining],['due','overdue',-0.25]);
    assert.deepEqual([filter8.time_status,filter8.km_status,filter8.km_remaining],['not_applicable','due',0]);
    assert.equal((await combinedAlerts({[id(8)]:1050})).total,12);
    for (const readings of [{},{[id(7)]:'3000'},{[id(7)]:900}]) {
      assert.equal((await combinedAlerts(readings)).items.find(r=>r.vehicle_id===id(7)).km_status,'unknown');
    }
    const brakeReading = (daysAgo,km) => db.query(
      `insert into fleet_maintenance_services(vehicle_id,component_key,rule_revision,performed_on,odometer_km)
       values ($1,'travões',1,(now() at time zone 'Europe/Lisbon')::date - $2::integer,$3)`,[id(7),daysAgo,km]);
    for (const [daysAgo,km] of [[4,1001],[2,999]]) {
      await db.exec('begin');
      await brakeReading(daysAgo,km);
      const disputed = await status(7,3000);
      assert.deepEqual([disputed.service_km,disputed.km_status,disputed.time_status],[null,'unknown','due']);
      const alert = (await combinedAlerts({[id(7)]:3000})).items.find(r=>r.vehicle_id===id(7) && r.component_key==='filtro');
      assert.deepEqual([alert.km_status,alert.km_remaining],['unknown',null]);
      assert.equal((await status(8,1100)).km_status,'due');
      await db.exec('rollback');
    }
    await db.exec('begin');
    await brakeReading(3,1050); // different components may be serviced at different times on one day
    await brakeReading(1,3001);
    const staleReading = await status(7,3000);
    assert.deepEqual([staleReading.service_km,staleReading.km_status,staleReading.time_status],[1000,'unknown','due']);
    assert.equal((await status(7,3001)).km_status,'overdue');
    await db.exec('rollback');
    let assessment = await status(7,3000);
    assert.deepEqual([assessment.service_km,assessment.km_status,assessment.time_status],[1000,'due','due']);
    const fractional = await status(7,3000.1);
    assert.deepEqual([fractional.km_status,Number(fractional.km_remaining)],['overdue',-0.1]);
    for (const invalid of ['NaN','Infinity','-Infinity']) assert.equal((await status(7,invalid)).km_status,'unknown');
    assert.equal((await status(7)).km_status,'unknown');
    await db.exec('begin');
    await service(20,1500); // earlier work entered later, with a higher odometer
    const rollback = await status(7,3000);
    assert.deepEqual([rollback.service_km,rollback.km_status,rollback.km_remaining,rollback.time_status],
      [null,'unknown',null,'due']);
    const disputed = (await combinedAlerts({[id(7)]:3000})).items.find(r=>r.vehicle_id===id(7));
    assert.deepEqual([disputed.km_status,disputed.km_remaining,disputed.time_status],['unknown',null,'due']);
    assert.equal((await status(8,1100)).km_status,'due');
    await service(1,1500); // equality with the earlier maximum is consistent
    const recovered = await status(7,3000);
    assert.deepEqual([recovered.service_km,recovered.km_status,Number(recovered.km_remaining)],[1500,'ok',500]);
    await db.exec('rollback');
    await assert.rejects(service(3,1000)); // replay after a lost response
    await assert.rejects(service(-1,1100));
    await assert.rejects(service(1,-1));
    await assert.rejects(service(1,1100,1,7,2));
    await service(3,1010);
    assert.equal((await status(7,3000)).service_km,null);
    await service(1,null);
    await assert.rejects(service(1,null));
    assessment = await status(7,3000);
    assert.deepEqual([assessment.service_km,assessment.km_status,Number(assessment.days_remaining)],[null,'unknown',2]);
    await assert.rejects(db.exec('update fleet_maintenance_services set odometer_km=0'));
    await assert.rejects(db.exec('delete from fleet_maintenance_services'));
    const history = async (car, before=null) => (await db.query(
      "select * from fleet_maintenance_service_history($1,' Filtro ',$2,$3)",
      [id(car),before?.performed_on ?? null,before?.odometer_km ?? null])).rows;
    for (let km=0; km<11; km++) await service(1,km);
    await rule(7,'Filtro',2,2000,3,200,1,false,false);
    const first = await history(7);
    assert.deepEqual(first.map(row=>row.odometer_km),[10,9,8,7,6,5,4,3,2,1,0]);
    const second = await history(7,first[9]);
    assert.deepEqual(second.map(row=>row.odometer_km),[0,null,1010,1000,900]);
    assert.deepEqual((await history(7,second[1])).map(row=>row.odometer_km),[1010,1000,900]);
    assert.ok(second.every(row=>row.recorded_by===id(1) && row.rule_revision===1));
    assert.deepEqual((await history(8)).map(row=>row.odometer_km),[100]);
    await assert.rejects(service(0,2000,1));
    await assert.rejects(service(0,2000,2));
    assert.equal(await status(7,2000),undefined);
    assert.equal((await db.query('select 1 from fleet_maintenance_services where vehicle_id=$1',[id(7)])).rows.length,16);
    assert.deepEqual(await assess(7,'Filtro',2101,'2024-03-03'),[]);
    const current = await db.query("select revision,enabled from fleet_current_maintenance_rules where vehicle_id=$1 and component_key='filtro'",[id(7)]);
    assert.deepEqual(current.rows,[{revision:2,enabled:false}]);
    const rows = await db.query("select recorded_by from fleet_vehicle_maintenance_rules where vehicle_id=$1 and component_key='filtro'",[id(7)]);
    assert.deepEqual(rows.rows.map(row=>row.recorded_by),[id(1),id(1)]);
    await assert.rejects(db.exec('delete from fleet_vehicle_maintenance_rules'));
    await assert.rejects(db.exec('update fleet_vehicle_maintenance_rules set enabled=false'));
    for (const n of [2,3,4,5]) {
      await login(n);
      assert.deepEqual((await db.query('select * from fleet_vehicle_maintenance_rules')).rows,[]);
      assert.deepEqual((await db.query('select * from fleet_current_maintenance_rules')).rows,[]);
      assert.deepEqual(await assess(8,'Filtro',1100,null),[]);
      assert.deepEqual((await db.query('select * from fleet_maintenance_services')).rows,[]);
      assert.deepEqual(await history(7),[]);
      assert.equal(await status(8),undefined);
      assert.deepEqual(await alerts(),{total:0,page:1,items:[]});
      assert.deepEqual((await combinedAlerts({[id(7)]:9000})).items,[]);
      await assert.rejects(service(0,2000,1,8,n));
      await assert.rejects(rule(8,'Outro',1,500,null));
    }
    await db.exec('reset role; set role anon');
    await assert.rejects(assess(8,'Filtro',1100,null));
    await assert.rejects(status(8));
    await assert.rejects(alerts());
    await assert.rejects(history(7));

    await t.test('recover maintenance revisions, interventions, calculations and access from a database copy', async () => {
      await db.exec('reset role');
      const rulesSql = `select to_jsonb(r) as record from fleet_vehicle_maintenance_rules r
        order by vehicle_id,component_key,revision`;
      const servicesSql = `select to_jsonb(s) as record from fleet_maintenance_services s
        order by vehicle_id,component_key,performed_on,odometer_km nulls last`;
      const originalRules = (await db.query(rulesSql)).rows;
      const originalServices = (await db.query(servicesSql)).rows;
      assert.ok(originalRules.length > 0 && originalServices.length > 0);
      const restored = new PGlite({loadDataDir:await db.dumpDataDir()});
      try {
        await restored.exec('set role authenticated');
        const restoredLogin = n => restored.query("select set_config('fixture.uid',$1,false)",[id(n)]);
        await restoredLogin(1);
        assert.deepEqual((await restored.query(rulesSql)).rows,originalRules);
        assert.deepEqual((await restored.query(servicesSql)).rows,originalServices);
        const statusSql = "select revision,km_status from fleet_maintenance_status($1,'filtro',1100)";
        assert.deepEqual((await restored.query(statusSql,[id(7)])).rows,[]);
        assert.deepEqual((await restored.query(statusSql,[id(8)])).rows,[{revision:1,km_status:'due'}]);
        const insert = `insert into fleet_maintenance_services(vehicle_id,component_key,rule_revision,performed_on,odometer_km)
          values ($1,'filtro',1,(now() at time zone 'Europe/Lisbon')::date,1100)`;
        await restoredLogin(2);
        assert.deepEqual((await restored.query(rulesSql)).rows,[]);
        assert.deepEqual((await restored.query(servicesSql)).rows,[]);
        assert.deepEqual((await restored.query(statusSql,[id(8)])).rows,[]);
        await assert.rejects(restored.query(insert,[id(8)]),{code:'42501'});
        await restoredLogin(1);
        await restored.query(insert,[id(8)]);
        await assert.rejects(restored.query(insert,[id(8)]),{code:'23505'});
        assert.deepEqual((await restored.query(statusSql,[id(8)])).rows,[{revision:1,km_status:'ok'}]);
        assert.deepEqual((await db.query(servicesSql)).rows,originalServices);
      } finally {await restored.close();}
    });
  } finally {await db.close();}
});

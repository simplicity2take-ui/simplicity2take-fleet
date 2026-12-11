const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const {test} = require('node:test');
const {parseRows} = require('../scripts/shift-register.cjs');
const {sessions,mileage} = require('../shift-mileage.js');

test('reimporting a corrected form keeps the change pending until reviewed', async () => {
  const {PGlite} = await import('../tools/driver-lifecycle-tests/node_modules/@electric-sql/pglite/dist/index.js');
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role;
      create function public.s2t_is_admin() returns boolean language sql as $$select false$$;
      create table drivers(id uuid primary key); create table vehicles(id uuid primary key);`);
    await db.exec(await fs.readFile('supabase/sql/vehicle-shift-register.sql','utf8'));
    const proposal = await fs.readFile('supabase/sql/vehicle-shift-declared-odometer.sql','utf8');
    await db.exec(proposal);
    await db.exec(proposal);
    const drivers = ['Um','Dois'].map((full_name,i)=>({full_name,id:'10000000-0000-4000-8000-00000000000'+(i+1)}));
    const vehicles = [{id:'20000000-0000-4000-8000-000000000001',plate:'AA-00-AA'}];
    for (const driver of drivers) await db.query('insert into drivers values ($1)',[driver.id]);
    await db.query('insert into vehicles values ($1)',[vehicles[0].id]);
    const source = {fileId:'fixture',sheetId:'sheet',url:'https://example.test',timezone:'Europe/Lisbon'};
    const rows = [
      ['2026/10/01 08:00:00','Entrada turno','Um','AA00AA','100'],
      ['2026/10/01 12:00:00','Saída turno','Um','AA00AA','140']
    ];
    const persist = async () => {
      for (const event of parseRows(rows,drivers,vehicles,2,source)) {
        const keys=Object.keys(event);
        await db.query(`insert into vehicle_shift_events (${keys.join(',')})
          values (${keys.map((_,i)=>'$'+(i+1)).join(',')})
          on conflict (source_file_id,source_sheet_id,source_row) do update set
          ${keys.map(key=>key+'=excluded.'+key).join(',')}`, Object.values(event));
      }
      return (await db.query('select * from vehicle_shift_events order by source_row')).rows.map(row=>({
        ...row, registered_at:row.registered_at.toISOString(), declared_odometer_km:Number(row.declared_odometer_km)
      }));
    };
    const manualDistance = events => mileage(sessions(events)[0],[],false,[]).distance;
    const trackedDistance = events => mileage(sessions(events)[0],[{
      registration:'AA00AA',start:events[0].registered_at,end:events[1].registered_at,
      startOdometerKm:1000,endOdometerKm:1085
    }],false,['AA00AA']).distance;
    const original = await persist();
    rows[1][4]='150';
    const kmOnly = await persist();
    assert.deepEqual(kmOnly.map(e=>e.id),original.map(e=>e.id));
    assert.deepEqual(kmOnly[1].review_flags,[]);
    assert.equal(manualDistance(kmOnly),50);
    assert.equal(trackedDistance(kmOnly),85);
    rows.forEach(row=>{row[2]='Dois';});
    for (let attempt=0;attempt<2;attempt++) {
      const changed = await persist();
      assert.deepEqual(changed.map(e=>e.id),original.map(e=>e.id));
      for (const event of changed) {
        assert.equal(event.driver_id,drivers[1].id);
        assert.deepEqual(event.review_flags,['source_changed_pending_review']);
      }
      assert.equal(manualDistance(changed),null);
      assert.equal(trackedDistance(changed),null);
    }
    await db.exec('set role authenticated');
    await assert.rejects(db.query("update vehicle_shift_events set review_flags='{}'"),/permission denied/);
    await db.exec('reset role');
    await db.query("update vehicle_shift_events set review_flags='{}'");
    const reviewed = await persist();
    assert.equal(manualDistance(reviewed),50);
    assert.equal(trackedDistance(reviewed),85);
    // A changed directory mapping can change the driver while the four form cells stay identical.
    drivers[0].full_name='Dois'; drivers[1].full_name='Outro';
    assert.equal(manualDistance(await persist()),null);
  } finally {
    await db.close();
  }
});

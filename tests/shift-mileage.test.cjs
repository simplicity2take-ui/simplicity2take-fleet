const assert=require('node:assert/strict');
for(const file of ['../shift-mileage.js','../teste/shift-mileage.js']){
 const {sessions,reading,mileage}=require(file);
 const event=(kind,time,vehicle='v',plate='AA-00-AA')=>({event_kind:kind,registered_at:time,driver_id:'d',vehicle_id:vehicle,vehicle_plate:plate,driver_name:'Test driver'});
 const entry=event('entry','2026-11-09T22:00:00Z'),exit=event('exit','2026-11-10T06:00:00Z');
 const trips=[{registration:'AA00AA',start:'2026-11-09 22:02:00+00:00',end:'2026-11-10T05:59:00Z',startOdometerKm:1000,endOdometerKm:1120}];
 const [shift]=sessions([exit,entry]);assert.equal(shift.flags.length,0);assert.equal(mileage(shift,trips).distance,120);
 assert.equal(mileage(shift,trips).start.gapSeconds,120);
 assert.equal(mileage(shift,trips,true).distance,null);
 assert.equal(mileage(sessions([entry])[0],trips).distance,null);
 assert.equal(mileage(sessions([exit])[0],trips).distance,null);
 assert.equal(reading(trips,'OTHER',entry.registered_at),null);
 assert.equal(reading(trips,'AA-00-AA','2026-11-09T21:00:00Z'),null);
 assert.equal(reading([{...trips[0],startOdometerKm:null,endOdometerKm:null}],'AA-00-AA',entry.registered_at),null);
 assert.equal(mileage(shift,[{...trips[0],endOdometerKm:900}]).distance,null);
 assert.equal(mileage(shift,[{...trips[0],end:trips[0].start}]).distance,null);
 const ties=[{...trips[0],start:'2026-11-09T21:59:00Z',startOdometerKm:999},{...trips[0],start:'2026-11-09T22:01:00Z',startOdometerKm:1001}];
 assert.equal(reading(ties,'AA00AA',entry.registered_at),null);
 const repeated=sessions([entry,event('entry','2026-11-09T23:00:00Z'),exit]);
 assert.ok(repeated.some(s=>s.flags.includes('repeated_entry')));
 const overlapping=sessions([entry,event('entry','2026-11-09T23:00:00Z','v2','BB-00-BB'),exit,event('exit','2026-11-10T07:00:00Z','v2','BB-00-BB')]);
 assert.ok(overlapping.every(s=>s.flags.includes('overlapping_shift')));
 assert.equal(mileage(overlapping[0],trips).distance,null);
 // An intervening entry must block mileage even when its own exit is absent.
 const switchEntry=event('entry','2026-11-09T23:00:00Z','v2','BB-00-BB');
 const switched=sessions([entry,switchEntry,exit]).find(s=>s.entry===entry);
 assert.ok(switched.flags.includes('conflicting_entry'));
 assert.equal(mileage(switched,trips).distance,null);
 const handover={...event('entry','2026-11-09T23:00:00Z'),driver_id:'other'};
 const shared=sessions([entry,handover,exit]).find(s=>s.entry===entry);
 assert.ok(shared.flags.includes('conflicting_entry'));
 assert.equal(mileage(shared,trips).distance,null);
 const unknownHandover={...handover,driver_id:null};
 assert.ok(sessions([entry,unknownHandover,exit]).find(s=>s.entry===entry).flags.includes('conflicting_entry'));
 const simultaneous={...switchEntry,registered_at:entry.registered_at};
 assert.ok(sessions([entry,simultaneous,exit]).find(s=>s.entry===entry).flags.includes('conflicting_entry'));
 const legitimate=sessions([entry,exit,event('entry',exit.registered_at,'v2','BB-00-BB'),event('exit','2026-11-10T08:00:00Z','v2','BB-00-BB')]);
 assert.ok(legitimate.every(s=>s.flags.length===0));
 const unrelated={...switchEntry,driver_id:'other'};
 assert.equal(sessions([entry,unrelated,exit]).find(s=>s.entry===entry).flags.length,0);
 assert.ok(sessions([{...entry,driver_id:null},exit])[0].flags.length);
 assert.ok(sessions([entry,event('exit','2026-11-12T06:00:00Z')])[0].flags.includes('invalid_or_long_shift'));
 console.log(file+': PASS midnight pairing, missing/duplicate/overlapping entries, nearest readings, ambiguity, odometer reversal and incomplete-history protection');
}

for (const file of ['../shift-mileage.js', '../teste/shift-mileage.js', '../supabase/functions/shift-review/shift-mileage.js']) {
  const { sessions, mileage } = require(file);
  const at = hour => '2026-11-10T' + String(hour).padStart(2, '0') + ':00:00Z';
  function pair(driver, vehicle, plate, startHour, endHour) {
    const row = { driver_id: driver, vehicle_id: vehicle, vehicle_plate: plate };
    return [
      { ...row, event_kind: 'entry', registered_at: at(startHour) },
      { ...row, event_kind: 'exit', registered_at: at(endHour) },
    ];
  }
  const first = pair('one', 'car', 'AA-00-AA', 8, 12);
  const readings = [
    { registration: 'AA00AA', start: at(8), end: at(12), startOdometerKm: 100, endOdometerKm: 180 },
    { registration: 'AA00AA', start: at(10), end: at(14), startOdometerKm: 140, endOdometerKm: 220 },
  ];
  for (const flagged of [0, 1]) {
    const events = first.map((row, index) => ({...row, review_flags: index === flagged ? ['source_changed_pending_review'] : []}));
    const [shift] = sessions(events);
    assert.equal(mileage(shift, readings).distance, null, file + ' must withhold mileage pending source review');
    assert.ok(shift.flags.includes('source_review_pending'));
    assert.equal(events[flagged].review_flags.length, 1);
  }
  const trip = readings[0];
  for (const plate of [null, '---']) {
    const [shift] = sessions(pair('one', 'car', plate, 8, 12));
    assert.equal(mileage(shift, [{ ...trip, registration: '' }]).distance, null);
  }
  const [contradictory] = sessions([first[0], { ...first[1], vehicle_plate: 'BB-11-BB' }]);
  assert.equal(mileage(contradictory, [trip, { ...trip, registration: 'BB11BB', endOdometerKm: 8000 }]).distance, null);
  const [consistent] = sessions([first[0], { ...first[1], vehicle_plate: ' aa00aa ' }]);
  assert.equal(mileage(consistent, readings).distance, 80);

  for (const second of [
    pair('two', 'car', 'AA00AA', 10, 14),
    pair('two', 'other-id', ' aa00aa ', 10, 14),
    pair('two', 'car', 'AA00AA', 10, 11),
  ]) {
    const shifts = sessions([...second, ...first]);
    assert.equal(shifts.length, 2);
    for (const shift of shifts) {
      assert.ok(shift.flags.includes('overlapping_shift'), file + ' must flag both drivers');
      assert.equal(mileage(shift, readings).distance, null);
    }
  }
  for (const second of [
    pair('two', 'car', 'AA00AA', 12, 14),
    pair('two', 'another-car', 'BB11BB', 10, 14),
    pair('two', 'another-car', '', 10, 14),
  ]) {
    assert.ok(sessions([...first, ...second]).every(s => s.flags.length === 0));
  }
}

const {test} = require('node:test');
test('checks the odometer history between the selected shift readings', () => {
  const {mileage, sessions} = require('../shift-mileage.js');
  const at = hour => '2026-11-10T' + String(hour).padStart(2, '0') + ':00:00Z';
  const row = {driver_id:'d', vehicle_id:'v', vehicle_plate:'AA-00-AA'};
  const [shift] = sessions([
    {...row, event_kind:'entry', registered_at:at(8)},
    {...row, event_kind:'exit', registered_at:at(16)}
  ]);
  const trip = (start, end, first, last) => ({
    registration:'AA00AA', start:at(start), end:at(end), startOdometerKm:first, endOdometerKm:last
  });
  const edges = trip(8,16,1000,1120);
  for (const middle of [
    [trip(10,11,1080,1060)],
    [trip(10,11,1040,1060),trip(12,13,1050,1100)],
    [trip(10,12,1040,1050),trip(12,14,1060,1100)]
  ]) {
    for (const history of [[edges,...middle],[...middle,edges]]) {
      const result = mileage(shift, history);
      assert.equal(result.distance, null);
      assert.equal(result.reason, 'inconsistent_readings');
      assert.equal(result.start.km, 1000);
      assert.equal(result.end.km, 1120);
    }
  }
  const shared = trip(10,12,1050,1070);
  const history = [
    trip(12,14,1070,1090), shared, edges, shared,
    trip(17,18,10,5), {...trip(10,12,500,0), registration:'BB11BB'}
  ];
  assert.equal(mileage(shift, history).distance, 120);
  assert.equal(mileage(shift, [trip(8,16,1000,1000),trip(10,12,1000,1000)]).distance, 0);
});

{
  const {sessions,mileage}=require('../shift-mileage.js');
  const event={driver_id:'d',vehicle_id:'v',vehicle_plate:'AA-00-AA',review_flags:[]};
  const [shift]=sessions([{...event,registered_at:'2026-10-01T08:00:00Z',event_kind:'entry',declared_odometer_km:0},
    {...event,registered_at:'2026-10-01T10:00:00Z',event_kind:'exit',declared_odometer_km:125}]);
  const trip={registration:'AA00AA',start:shift.entry.registered_at,end:shift.exit.registered_at,startOdometerKm:1000,endOdometerKm:1120};
  assert.equal(mileage(shift,[trip],false,['AA00AA']).distance,120);
  assert.equal(mileage(shift,[trip],false,[]).distance,120);
  for (const [trips,partial,roster] of [[[],false,null],[[],false,['AA00AA']],[[],true,[]],
    [[{...trip,startOdometerKm:null}],false,[]],[[{registration:''}],false,[]]]) {
    assert.equal(mileage(shift,trips,partial,roster).distance,null);
  }
  const manual=mileage(shift,[],false,['BB11BB']);
  assert.deepEqual([manual.source,manual.start.km,manual.distance],['form',0,125]);
  assert.equal(mileage({...shift,entry:{...shift.entry,declared_odometer_km:130}},[],false,[]).distance,null);
  assert.equal(mileage({...shift,exit:{...shift.exit,declared_odometer_km:null}},[],false,[]).distance,null);
}

require('node:test').test('a disputed handover affects only declared mileage, including after a form correction', () => {
  const {parseRows} = require('../scripts/shift-register.cjs');
  const {sessions,mileage} = require('../shift-mileage.js');
  const drivers = [{id:'d1',full_name:'Teste Um'},{id:'d2',full_name:'Teste Dois'}];
  const vehicles = [{id:'v1',plate:'AA-00-AA'},{id:'v2',plate:'BB-11-BB'}];
  const source = {fileId:'fixture',sheetId:'sheet',url:'https://example.test',timezone:'Europe/Lisbon'};
  const rows = [
    ['2026/10/01 08:00:00','Entrada turno','Teste Um','AA00AA','1000'],
    ['2026/10/01 10:00:00','Saída turno','Teste Um','AA00AA','1100'],
    ['2026/10/01 10:01:00','Entrada turno','Teste Dois','AA-00-AA','1090'],
    ['2026/10/01 12:00:00','Saída turno','Teste Dois','AA-00-AA','1200'],
    ['2026/10/01 14:00:00','Entrada turno','Teste Um','BB11BB','10'],
    ['2026/10/01 15:00:00','Saída turno','Teste Um','BB11BB','15']
  ];
  const events = parseRows(rows,drivers,vehicles,2,source);
  const automatic = {registration:'AA00AA',start:events[0].registered_at,end:events[1].registered_at,
    startOdometerKm:8100,endOdometerKm:8225};
  const distances = list => sessions(list).map(shift=>mileage(shift,[],false,[]).distance);
  assert.deepEqual(distances(events),[null,null,5]);
  assert.deepEqual(distances([...events].reverse()),[null,null,5]);
  assert.equal(mileage(sessions(events)[0],[automatic],false,['AA00AA']).distance,125);
  assert.ok(sessions(events).every(shift=>!shift.flags.length));
  rows[2][4]='1100';
  const corrected = parseRows(rows,drivers,vehicles,2,source);
  assert.equal(corrected[2].source_hash,events[2].source_hash);
  assert.deepEqual(distances(corrected),[100,100,5]);
  assert.equal(mileage(sessions(corrected)[0],[automatic],false,['AA00AA']).distance,125);
  rows[2][4]='1101';
  assert.deepEqual(distances(parseRows(rows,drivers,vehicles,2,source)),[100,99,5]);
  rows[2][4]='1100';
  rows[2][0]=rows[1][0];
  assert.deepEqual(distances(parseRows(rows,drivers,vehicles,2,source)),[100,100,5]);
  rows[2][4]='1101';
  assert.deepEqual(distances(parseRows(rows,drivers,vehicles,2,source)),[null,null,5]);
});

test('repeated entries block both ambiguous declarations without affecting subsequent complete shifts', () => {
  for (const file of ['../shift-mileage.js','../teste/shift-mileage.js','../supabase/functions/shift-review/shift-mileage.js']) {
    const {sessions,mileage}=require(file);
    const row={driver_id:'d',vehicle_id:'v',vehicle_plate:'AA-00-AA',review_flags:[]};
    const event=(kind,hour,km,source_row)=>({...row,event_kind:kind,registered_at:'2026-11-10T'+hour+':00:00Z',declared_odometer_km:km,source_row});
    const first=event('entry','08',100,2), repeated=event('entry','09',120,3), end=event('exit','12',180,4);
    const next=event('entry','13',180,5), nextEnd=event('exit','15',220,6);
    const history=[{registration:'AA00AA',start:repeated.registered_at,end:end.registered_at,startOdometerKm:1020,endOdometerKm:1080},
      {registration:'AA00AA',start:next.registered_at,end:nextEnd.registered_at,startOdometerKm:1080,endOdometerKm:1120}];
    for(const input of [[first,repeated,end,next,nextEnd],[nextEnd,next,end,repeated,first]]){
      const shifts=sessions(input);
      assert.equal(shifts.length,3);
      assert.ok(shifts[0].flags.includes('repeated_entry'));
      assert.ok(shifts[1].flags.includes('repeated_entry'),file);
      assert.equal(mileage(shifts[1],[],false,[]).distance,null);
      assert.equal(mileage(shifts[1],history,false,['AA00AA']).distance,null);
      assert.equal(mileage(shifts[2],[],false,[]).distance,40);
      assert.equal(mileage(shifts[2],history,false,['AA00AA']).distance,40);
    }
    const simultaneous={...repeated,registered_at:first.registered_at};
    for(const input of [[first,simultaneous,end],[end,simultaneous,first]])
      assert.ok(sessions(input).every(s=>s.flags.includes('repeated_entry')));
    assert.ok(sessions([first,repeated]).every(s=>s.flags.includes('repeated_entry')));
  }
});

test('manual fallback requires a usable Cartrack roster and unambiguous registration strings',()=>{
  for(const file of ['../shift-mileage.js','../teste/shift-mileage.js','../supabase/functions/shift-review/shift-mileage.js']){
    const {mileage}=require(file);
    const shift={flags:[],entry:{vehicle_plate:'AA-00-AA',registered_at:'2026-11-10T08:00:00Z',declared_odometer_km:10},
      exit:{vehicle_plate:'AA-00-AA',registered_at:'2026-11-10T10:00:00Z',declared_odometer_km:35}};
    for(const roster of [['aa-00-aa'],[' AA 00 AA '],[null],['---'],[{}],[123],['BB11BB',null]]){
      const result=mileage(shift,[],false,roster);
      assert.equal(result.distance,null,file+' '+JSON.stringify(roster));
      assert.notEqual(result.source,'form');
    }
    for(const registration of [null,{},[],123,'---']){
      assert.equal(mileage(shift,[{registration}],false,[]).distance,null,file);
    }
    for(const roster of [[],['bb-11-bb']])assert.equal(mileage(shift,[],false,roster).distance,25);
    const readings=[{registration:'AA00AA',start:shift.entry.registered_at,end:shift.exit.registered_at,startOdometerKm:1000,endOdometerKm:1120}];
    assert.equal(mileage(shift,readings,false,[null]).distance,120);
  }
});

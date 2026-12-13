const assert=require('node:assert/strict'),test=require('node:test');
const {build,dayOf}=require('../fleet-mileage-report.js');
const t=s=>Date.parse(s);
const period={start:t('2026-12-07T00:00:00Z'),end:t('2026-12-14T00:00:00Z')};
const vehicles=[{id:'a',plate:'FIX-01',boltVehicleUuid:'b-car',uberVehicleUuid:'u-car'}];
const reading=(at,km,extra={})=>({registration:'FIX-01',vehicleId:'ct-1',observedAt:at,eventTs:at,odometerKm:km,...extra});
const onDay=(hour,km,extra={})=>reading('2026-12-08T'+hour+':00Z',km,extra);
const trip=(extra={})=>({platform:'bolt',sourceTripId:'b1',vehicleId:'a',plate:'FIX01',vehicleUuid:'b-car',status:'completed',acceptedAt:'2026-12-08T10:00:00Z',pickupAt:'2026-12-08T10:10:00Z',dropoffAt:'2026-12-08T10:30:00Z',distance:12,...extra});
const run=(snapshots,trips=[],more={})=>build({range:period,snapshots,trips,vehicles,...more});
test('whole service intervals: pickup, customer, outside, and no reported distance added to Cartrack',()=>{
  const r=run([onDay('09:50',100),onDay('10:00',103),onDay('10:10',108),onDay('10:30',120),onDay('10:40',124)],[trip()]);
  assert.equal(r.total.observedKm,24); assert.equal(r.total.serviceKm,17); assert.equal(r.total.pickupKm,5); assert.equal(r.total.passengerKm,12); assert.equal(r.total.unknownKm,7); assert.equal(r.total.boltReportedKm,12);
  assert.equal(r.total.boltServiceKm,17); assert.equal(r.days[0].observedKm,24);
});
test('interval crossing pickup is service without invented phase',()=>{
  const r=run([onDay('10:00',100),onDay('10:30',120)],[trip()]);
  assert.equal(r.total.serviceKm,20);assert.equal(r.total.unsplitServiceKm,20);assert.equal(r.total.pickupKm,0);assert.equal(r.total.passengerKm,0);
});
test('partially overlapping service remains unclassified',()=>{
  const r=run([onDay('09:50',100),onDay('10:20',120)],[trip()]);
  assert.equal(r.total.unknownKm,20);assert.equal(r.total.serviceKm,0);
});
test('both platforms overlapping: never double count mileage',()=>{
  const r=run([onDay('10:00',100),onDay('10:30',120)],[trip(),trip({platform:'uber',vehicleUuid:'u-car',sourceTripId:'u1'})]);
  assert.equal(r.total.observedKm,20);assert.equal(r.total.unknownKm,20);assert.equal(r.total.serviceKm,0);
  assert.equal(r.total.uberReportedKm,12);assert.equal(r.total.boltReportedKm,12);
});
test('Uber arrival-only report records source distance but never invents start or offline kilometres',()=>{
  const r=run([onDay('10:00',100),onDay('10:30',120)],[trip({platform:'uber',vehicleUuid:'u-car',sourceTripId:'u1',acceptedAt:null,pickupAt:null,distance:13})]);
  assert.equal(r.total.unknownKm,20);assert.equal(r.total.uberReportedKm,13);assert.equal(r.total.uberDistanceCount,1);assert.equal(r.total.serviceKm,0);
});
test('valid Uber pickup and dropoff can classify passenger mileage without accepted event',()=>{
  const r=run([onDay('10:10',100),onDay('10:30',120)],[trip({platform:'uber',vehicleUuid:'u-car',acceptedAt:null})]);
  assert.equal(r.total.uberServiceKm,20);assert.equal(r.total.passengerKm,20);
});
test('cross-day distance belongs to period but not fabricated daily total',()=>{
  const r=run([reading('2026-12-08T23:55:00Z',100),reading('2026-12-09T00:05:00Z',105),reading('2026-12-09T00:10:00Z',108)]);
  assert.equal(r.total.observedKm,8);assert.equal(r.total.crossDayKm,5);assert.equal(r.days.reduce((sum,x)=>sum+(x.observedKm??0),0),3);
});
test('exact midnight reading closes day; exact period end closes Sunday',()=>{
  const r=run([reading('2026-12-13T23:55:00Z',100),reading('2026-12-14T00:00:00Z',105)]);
  assert.equal(r.days.length,1);assert.equal(r.days[0].day,'2026-12-13');assert.equal(r.days[0].observedKm,5);assert.equal(r.total.crossDayKm,0);
});
test('summer midnight and daylight saving fallback use Europe/Lisbon',()=>{
  assert.equal(dayOf(t('2026-07-05T23:00:00Z')),'2026-07-06');
  assert.equal(dayOf(t('2026-10-25T00:30:00Z')),'2026-10-25');
  assert.equal(dayOf(t('2026-10-25T01:30:00Z')),'2026-10-25');
  const r=run([reading('2026-07-05T22:55:00Z',100),reading('2026-07-05T23:00:00Z',104),reading('2026-07-05T23:10:00Z',109)],[],{range:{start:t('2026-06-28T23:00:00Z'),end:t('2026-07-05T23:00:00Z')}});
  assert.equal(r.total.observedKm,4);assert.equal(r.days[0].day,'2026-07-05');
});
test('outside period readings excluded; one reading cannot prove distance',()=>{
  const r=run([reading('2026-12-06T23:00:00Z',100),onDay('10:00',120),reading('2026-12-14T00:01:00Z',130)]);
  assert.equal(r.total.observedKm,null);assert.equal(r.vehicles[0].readings,1);
});
test('exact duplicate telemetry ignored; conflict and regression block observed total',()=>{
  const a=onDay('10:00',100),b=onDay('10:30',120);
  assert.equal(run([a,a,b]).total.observedKm,20);
  assert.equal(run([a,{...a,odometerKm:101},b]).total.observedKm,null);
  assert.equal(run([a,{...b,odometerKm:99}]).total.observedKm,null);
});
test('missing or contradictory source timestamp and invalid odometer fail closed',()=>{
  const a=onDay('10:00',100),b=onDay('10:30',120);
  for(const invalid of [{eventTs:null},{eventTs:'2026-12-08T10:29:00Z'},{odometerKm:null},{odometerKm:-1},{odometerKm:Infinity}])
    assert.equal(run([a,{...b,...invalid}]).total.observedKm,null);
});
test('duplicate Cartrack identity across plates and multiple provider IDs on one plate are withheld',()=>{
  const a=onDay('10:00',100),b=onDay('10:30',120);
  assert.equal(run([a,{...b,vehicleId:'other'}]).total.observedKm,null);
  assert.equal(run([a,b,{...a,registration:'FIX-02'},{...b,registration:'FIX-02'}]).total.observedKm,null);
});
test('unconfirmed or contradictory trip identities do not classify',()=>{
  const snapshots=[onDay('10:00',100),onDay('10:30',120)];
  for(const invalid of [{vehicleId:null},{vehicleId:'missing'},{plate:'FIX-02'},{vehicleUuid:'wrong'},{sourceTripId:null}]) {
    const r=run(snapshots,[trip(invalid)]);assert.equal(r.total.serviceKm,0);assert.equal(r.unmatchedTrips,1);
  }
  const r=run(snapshots,[trip()],{vehicles:[...vehicles,{id:'duplicate',plate:'FIX01'}]});assert.equal(r.total.observedKm,null);
});
test('deduplicates source trip and withholds contradictory duplicate regardless of order',()=>{
  const s=[onDay('10:00',100),onDay('10:30',120)],a=trip(),b=trip({distance:50});
  assert.equal(run(s,[a,a]).total.boltReportedKm,12);
  for(const rows of [[a,b],[b,a]]){const r=run(s,rows);assert.equal(r.total.serviceKm,0);assert.equal(r.total.boltReportedKm,null);assert.equal(r.conflictingTrips,1);}
});
test('reported distance is independent and partial when source has missing km',()=>{
  const r=run([],[trip(),trip({sourceTripId:'b2',distance:null})]);
  assert.equal(r.total.observedKm,null);assert.equal(r.total.boltReportedKm,12);assert.equal(r.total.boltTrips,2);assert.equal(r.total.boltDistanceCount,1);
});
test('noncompleted services, missing data, and invalid range never claim mileage',()=>{
  const r=run([onDay('10:00',100),onDay('10:30',120)],[trip({status:'cancelled'})]);assert.equal(r.total.serviceKm,0);assert.equal(r.total.unknownKm,20);
  assert.equal(run([]).total.observedKm,null);
  assert.equal(run([],[],{range:{start:period.end,end:period.start}}).total.observedKm,null);
});
test('conservation of observed distance across categories and daily allocation',()=>{
  const r=run([onDay('09:40',100),onDay('10:00',105),onDay('10:10',110),onDay('10:25',120),reading('2026-12-09T00:00:00Z',130),reading('2026-12-10T12:00:00Z',140)],[trip()]);
  const a=r.total;assert.equal(a.observedKm,a.serviceKm+a.unknownKm);assert.equal(a.serviceKm,a.pickupKm+a.passengerKm+a.unsplitServiceKm);assert.equal(a.serviceKm,a.uberServiceKm+a.boltServiceKm);assert.equal(a.observedKm,a.crossDayKm+r.days.reduce((sum,x)=>sum+(x.observedKm??0),0));
});
test('both portals load the same module and display unavailable status honestly',()=>{
  const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
  const root=path.join(__dirname,'..');
  const sample=run([onDay('10:00',100,{registration:'<FIX-01>'}),onDay('10:30',120,{registration:'<FIX-01>'})],[trip()]);
  for(const folder of ['','teste']){
    const html=fs.readFileSync(path.join(root,folder,'index.html'),'utf8');
    assert.ok(html.indexOf('fleet-mileage-report.js?v=1')>0&&html.indexOf('fleet-mileage-report.js?v=1')<html.indexOf('app.js?v=fleet-v1-mileage-report'));
    const source=fs.readFileSync(path.join(root,folder,'app.js'),'utf8');
    assert.ok(source.includes('FleetMileageReport.build({range:summary.range'));
    const render=source.slice(source.indexOf('function renderFleetMileageReport('),source.indexOf('function renderActivity()'));
    const scope={state:{tripHistoryTruncated:true},metric:(a,b)=>a+': '+b,escapeHtml:v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')};
    vm.createContext(scope);vm.runInContext(render,scope);
    const result=scope.renderFleetMileageReport(sample,'Semana anterior');
    assert.match(result,/Conferência de quilómetros/);
    assert.match(result,/Online sem serviço: Indisponível/);
    assert.match(result,/Offline: Indisponível/);
    assert.match(result,/Amostra limitada/);
    assert.match(result,/&lt;FIX-01&gt;/);assert.doesNotMatch(result,/<FIX-01>/);
    assert.match(result,/Detalhe diário/);
  }
});
test('conflicting duplicate with one unmatched vehicle is not used for classification',()=>{
  const s=[onDay('10:00',100),onDay('10:30',120)],a=trip(),b=trip({vehicleId:null});
  for(const rows of [[a,b],[b,a]]){const r=run(s,rows);assert.equal(r.total.serviceKm,0);assert.equal(r.total.boltReportedKm,null);assert.equal(r.conflictingTrips,1);}
});

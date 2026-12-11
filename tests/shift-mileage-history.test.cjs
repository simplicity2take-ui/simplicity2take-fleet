const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { test } = require('node:test');

for (const dir of ['.', './teste']) {
  test(dir + ' withholds shift mileage when CarTrack pages contradict each other', async () => {
    const source = fs.readFileSync(dir + '/app.js', 'utf8');
    const load = source.slice(source.indexOf('async function loadShiftMileage()'), source.indexOf('function renderShiftRegister()'));
    const day = '2026-11-10';
    const state = { profile: { role: 'admin' }, sessionUserId: 'admin' };
    const events = { data: [], count: 0 };
    const query = { select(){return this}, gte(){return this}, lt(){return this}, order(){return this}, range(){return events} };
    let pages;
    const context = vm.createContext({
      state, document: { querySelector: key => ({value: key === '#shiftRegisterDay' ? day : ''}) },
      localDay: () => day, reportDayShift: () => day, reportMidnight: value => Date.parse(value),
      renderActivity(){}, ShiftMileage: require('../' + dir + '/shift-mileage.js'),
      supabaseClient: { from: () => query, functions: { invoke: async (_, {body}) => ({
        data: {success:true, trips:[{id:body.page}], meta:pages[body.page - 1]}
      }) } }
    });
    vm.runInContext(load, context);
    for (const [metadata, partial] of [
      [[{last_page:3,total:3},{last_page:2,total:2}], true],
      [[{last_page:2,total:2},{last_page:2,total:2}], false],
      [[null], false],
      [[{last_page:1,next_page_url:"https://fixture.invalid/page2"}],true],
    ]) {
      pages = metadata;
      await context.loadShiftMileage();
      assert.equal(state.shiftMileage.partial, partial);
      assert.equal(state.shiftMileage.trips.length, metadata.length);
    }
  });
}

for (const dir of ['.', './teste']) {
  test(dir + ' checks form event pages before confirming mileage or a complete register', async () => {
    const source = fs.readFileSync(dir + '/app.js', 'utf8');
    const day = '2026-11-10';
    const entry = { id:'in', driver_id:'driver', vehicle_id:'car', vehicle_plate:'AA00AA',
      registered_at:day+'T08:00:00Z', event_kind:'entry' };
    const exit = { ...entry, id:'out', registered_at:day+'T16:00:00Z', event_kind:'exit' };
    const trip = { id:1, registration:'AA00AA', start:entry.registered_at, end:exit.registered_at,
      startOdometerKm:1000, endOdometerKm:1120 };
    const state = { profile:{role:'admin'}, sessionUserId:'admin' };
    let fetchPage;
    const query = { select(){return this}, gte(){return this}, lt(){return this}, order(){return this}, range(from){return fetchPage(from)} };
    const model = require('../' + dir + '/shift-mileage.js');
    const context = vm.createContext({
      state, document:{querySelector:key=>({value:key==='#shiftRegisterDay'?day:''})},
      localDay:()=>day, reportDayShift:()=>day, reportMidnight:Date.parse, renderActivity(){},
      ShiftMileage:model, supabaseClient:{from:()=>query,functions:{invoke:async()=>({data:{success:true,trips:[trip],meta:{last_page:1}}})}}
    });
    vm.runInContext(source.slice(source.indexOf('async function loadShiftMileage()'), source.indexOf('function renderBoltRideHistory()')),context);
    for (const [label, first, second, secondEvent, partial] of [
      ['stable',2,2,exit,false], ['shrinking',3,2,exit,true], ['no final count',2,null,exit,true],
      ['duplicate ID',2,2,{...exit,id:entry.id},true], ['short read',3,3,null,true],
      ['no counts',null,null,exit,true],
    ]) {
      fetchPage = offset => offset===0 ? {count:first,data:[entry]} :
        {count:second,data:offset===1&&secondEvent?[secondEvent]:[]};
      await context.loadShiftMileage();
      assert.equal(state.shiftMileage.partial,partial,label);
      const {events,trips} = state.shiftMileage;
      assert.equal(model.mileage(model.sessions(events)[0],trips,state.shiftMileage.partial).distance,partial?null:120,label);
      await context.loadShiftRegister();
      assert.equal(state.shiftRegister.partial,partial,label);
    }
  });
}

for (const dir of ['.', './teste']) {
  test(dir + ' shows complete shifts across Lisbon midnights and includes readings beyond the following day', async () => {
    const source = fs.readFileSync(dir + '/app.js', 'utf8');
    // 25 October 2020 lasted 25 hours in Lisbon.
    const day = '2020-10-25';
    const events = [], trips = [];
    function pair(driver, plate, start, end, readingEnd = end) {
      const row = {driver_id:driver,driver_name:driver,vehicle_id:plate,vehicle_plate:plate};
      events.push({...row,id:driver+'-in',event_kind:'entry',registered_at:start,declared_odometer_km:10},
        {...row,id:driver+'-out',event_kind:'exit',registered_at:end,declared_odometer_km:20});
      trips.push({id:driver,registration:plate,start,end:readingEnd,startOdometerKm:1000,endOdometerKm:1085});
    }
    pair('Turno central','AA00AA','2020-10-24T22:00:00Z','2020-10-26T01:00:00Z');
    pair('Turno tardio','BB11BB','2020-10-25T23:59:00Z','2020-10-27T11:59:00Z','2020-10-27T12:14:00Z');
    pair('Anterior','CC22CC','2020-10-24T16:00:00Z','2020-10-24T22:59:00Z');
    pair('Seguinte','DD33DD','2020-10-26T00:00:00Z','2020-10-26T03:00:00Z');
    pair('Intervalo excessivo','EE44EE','2020-10-24T04:00:00Z','2020-10-26T10:00:00Z');
    const state = {profile:{role:'admin'},sessionUserId:'admin'};
    let filter = '';
    const context = vm.createContext({state, escapeHtml:String, renderActivity(){},
      ShiftMileage:require('../' + dir + '/shift-mileage.js'),
      document:{querySelector:key=>({value:key==='#shiftRegisterDay'?day:filter})},
      supabaseClient:{
        from:()=>({
          select(){return this}, order(){return this}, gte(_,start){this.start=start;return this}, lt(_,end){this.end=end;return this},
          range(from,to){
            const rows=events.filter(row=>Date.parse(row.registered_at)>=Date.parse(this.start) && Date.parse(row.registered_at)<Date.parse(this.end));
            return {data:rows.slice(from,to+1),count:rows.length};
          }
        }),
        functions:{invoke:async (_, {body})=>({data:{success:true,registeredPlates:trips.map(t=>t.registration),
          trips:trips.filter(t=>Date.parse(t.start)>=Date.parse(body.start) && Date.parse(t.end)<Date.parse(body.end)),
          meta:{last_page:1}}})}
      }
    });
    vm.runInContext(source.slice(source.indexOf('function localDay('),source.indexOf('function activityReportRange(')),context);
    vm.runInContext(source.slice(source.indexOf('function renderShiftMileage('),source.indexOf('function renderShiftRegister(')),context);
    await context.loadShiftMileage();
    const html = context.renderShiftMileage();
    assert.match(html,/Turno central/);
    assert.match(html,/Turno tardio/);
    assert.doesNotMatch(html,/Anterior|Seguinte|Intervalo excessivo/);
    assert.equal(html.split('85.00 km · CarTrack').length-1,2);
    filter='bb-11-bb';
    await context.loadShiftMileage();
    const filtered=context.renderShiftMileage();
    assert.match(filtered,/Turno tardio/);
    assert.doesNotMatch(filtered,/Turno central/);
  });
}

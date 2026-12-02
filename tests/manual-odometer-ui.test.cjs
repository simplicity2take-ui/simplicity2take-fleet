const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

test('admin manual reading retries retain the request id and a previous dialog cannot show late data', async () => {
  const retry = {}, field = {}, submit = {}, status = {}, heading = {}, auto = {}, close = {};
  const list = {replaceChildren(...items){this.items=items;}};
  const form = {elements:{km:field},reportValidity:()=>true,querySelector:()=>submit,reset(){field.valueAsNumber=NaN;}};
  const dialog = {
    querySelector(selector){return {form, '[data-status]':status,'[data-retry-history]':retry,ol:list,'[data-older]':{},'[data-history-status]':{},h2:heading,'[data-cartrack]':auto,'[data-close]':close}[selector];},
    querySelectorAll(){return [status,heading,auto,list];}, showModal(){this.open=true;},close(){this.open=false;}
  };
  const store = new Map(), calls = [];
  const c={window:{},ShiftMileage:require('../shift-mileage.js'),Date:class extends Date {static now(){return Date.parse('2026-11-26T18:00:00Z');}},document:{getElementById:()=>dialog,createElement:()=>({})},crypto:{randomUUID:()=>String(calls.length+1)},
    sessionStorage:{getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../vehicle-manual-odometer.js'),'utf8'),c);
  const controller=c.window.FleetManualOdometer;
  const user={id:'admin',role:'driver',status:'Ativo'};
  let data=[], read=async()=>({data}), reads=0, exact=null, lookupError=null;
  const client={from(){reads++;return {select(){return this;},eq(){return this;},maybeSingle:async()=>({data:exact,error:lookupError}),order(){return this;},limit:()=>read()};},
    async rpc(name,args){
      assert.equal(name,'fleet_record_manual_odometer');
      calls.push(args);
      if(calls.length===1)throw Error('transport');
      data=[{km:0,recorded_by:user.id,recorded_at:'2026-11-26T12:00:00Z'}];
      return {data:data[0].recorded_at};
    }};
  const options={client,vehicle:{id:'v',plate:'AA-00-AA'},getUser:()=>user,cartrack:{label:'Sem leitura CarTrack'}};
  await controller.open(options);
  assert.equal(reads,0);
  user.role='admin';
  user.status='Inativo';
  await controller.open(options);
  assert.equal(reads,0);
  user.status='Ativo';
  await controller.open(options);
  assert.equal(submit.disabled,false);
  field.valueAsNumber=0;
  const send=()=>form.onsubmit({preventDefault(){}});
  user.status='Inativo';
  await send();
  assert.equal(calls.length,0);
  user.status='Ativo';
  await send();
  assert.match(status.textContent,/por confirmar/);
  await send();
  assert.deepEqual(calls[0],calls[1]);
  assert.match(status.textContent,/Leitura registada/);
  assert.match(list.items[0].textContent,/0 km.*Registada por si/);
  // The write is confirmed even if the following history read fails.
  read=async()=>({error:{message:'offline'}});
  field.valueAsNumber=101;
  await send();
  const confirmedWrites=calls.length;
  assert.match(status.textContent,/Leitura registada.*indisponível/);
  assert.equal(submit.disabled,true);
  assert.equal(retry.hidden,false);
  await send();
  await retry.onclick();
  assert.equal(calls.length,confirmedWrites);
  assert.equal(retry.hidden,false);
  let finishRefresh;
  read=()=>new Promise(resolve=>{finishRefresh=resolve;});
  const restoring=retry.onclick();
  assert.equal(field.disabled,true);
  const readsAtStart=reads;
  await retry.onclick();
  assert.equal(reads,readsAtStart);
  finishRefresh({data});
  await restoring;
  assert.equal(field.disabled,false);
  assert.equal(retry.hidden,true);
  assert.equal(submit.disabled,false);
  assert.match(status.textContent,/Leitura registada/);
  assert.equal(calls.length,confirmedWrites);
  read=async()=>({data});
  // Reload after the server committed but its response was lost. Later
  // readings can push the confirmed request outside the displayed page.
  const storageKey = 'fleet.manual-odometer.admin.v';
  store.set(storageKey, JSON.stringify({id:'lost-response', km:0}));
  data = [];
  exact = {request_id:'lost-response', recorded_by:user.id, km:'0', recorded_at:'2026-07-01T00:00:00Z'};
  await controller.open(options);
  assert.match(status.textContent,/anterior.*confirmad/i);
  assert.equal(store.has(storageKey),false);
  field.valueAsNumber=0;
  await send();
  assert.notEqual(calls.at(-1).p_request_id,'lost-response');
  store.set(storageKey, JSON.stringify({id:'not-yet-saved', km:1}));
  exact = null;
  let finishInitialRead;
  read=()=>new Promise(resolve=>{finishInitialRead=resolve;});
  const reopening=controller.open(options);
  assert.equal(field.disabled,true,'a delayed pending request must not overwrite an editable field');
  finishInitialRead({data:[]});
  await reopening;
  read=async()=>({data});
  assert.equal(field.disabled,false);
  assert.match(status.textContent,/por confirmar/);
  assert.equal(field.valueAsNumber,1);
  await send();
  assert.equal(calls.at(-1).p_request_id,'not-yet-saved');
  // A corrected value must not allocate a second request while the original is uncertain.
  store.set(storageKey, JSON.stringify({id:'correction', km:110}));
  exact=null;
  await controller.open(options);
  field.valueAsNumber=120;
  await send();
  assert.equal(calls.at(-1).p_request_id,'correction');
  assert.equal(calls.at(-1).p_km,120);
  // The earlier value can win a race against the correction. Show what was
  // actually recorded and require another submit for a distinct observation.
  store.set(storageKey, JSON.stringify({id:'correction', km:120}));
  exact={request_id:'correction', recorded_by:user.id, km:110};
  await controller.open(options);
  assert.match(status.textContent,/110 km/);
  assert.equal(store.has(storageKey),false);
  assert.equal(field.valueAsNumber,120);
  const oldCount=calls.length;
  await send();
  assert.equal(calls.length,oldCount+1);
  assert.notEqual(calls.at(-1).p_request_id,'correction');
  // If the original is already committed when the administrator edits in
  // the open form, confirm it first without automatically writing a second row.
  store.set(storageKey, JSON.stringify({id:'in-flight', km:130}));
  exact=null;
  await controller.open(options);
  exact={request_id:'in-flight',recorded_by:user.id,km:130};
  field.valueAsNumber=140;
  const beforeConfirm=calls.length;
  read=async()=>({error:{message:'offline'}});
  await send();
  assert.match(status.textContent,/130 km.*Histórico indisponível/);
  assert.equal(submit.disabled,true);
  read=async()=>({data});
  await retry.onclick();
  assert.equal(calls.length,beforeConfirm);
  assert.match(status.textContent,/130 km/);
  assert.equal(field.valueAsNumber,140);
  await send();
  assert.equal(calls.length,beforeConfirm+1);
  assert.notEqual(calls.at(-1).p_request_id,'in-flight');
  store.set(storageKey, JSON.stringify({id:'uncertain', km:150}));
  exact=null;
  await controller.open(options);
  field.valueAsNumber=155;
  lookupError={message:'offline'};
  const beforeFailure=calls.length;
  await send();
  assert.equal(calls.length,beforeFailure);
  assert.deepEqual(JSON.parse(store.get(storageKey)),{id:'uncertain',km:150});
  lookupError=null;
  await send();
  assert.equal(calls.at(-1).p_request_id,'uncertain');
  assert.equal(calls.at(-1).p_km,155);
  const before = Date.parse('2026-07-01T10:00:00Z');
  const after = before + 3600000;
  options.cartrack = {label:'CarTrack', reading:{at:before, km:100.5}};
  const manual = (km, at) => ({km, recorded_at:new Date(at).toISOString(), recorded_by:user.id});
  data = [manual(0, after), manual(10, before), manual(101, before - 1000), manual('100.0', after), manual(102, after)];
  await controller.open(options);
  assert.match(list.items[0].textContent,/inferior ao CarTrack anterior/);
  assert.match(list.items[1].textContent,/mesmo instante/);
  assert.doesNotMatch(list.items[2].textContent,/Confirmar: (?:valores diferentes|inferior ao CarTrack|superior ao CarTrack)/);
  assert.doesNotMatch(list.items[3].textContent,/Confirmar: (?:valores diferentes|inferior ao CarTrack|superior ao CarTrack)/);
  assert.doesNotMatch(list.items[4].textContent,/Confirmar: (?:valores diferentes|inferior ao CarTrack|superior ao CarTrack)/);
  options.cartrack.reading = {at:after, km:97};
  await controller.open(options);
  assert.match(list.items[2].textContent,/superior ao CarTrack posterior/);
  // The regional offset and the sub-millisecond part of recorded_at survive the comparison.
  const instant = '2026-07-01T10:00:00.123400Z';
  options.cartrack.reading = {at:Date.parse(instant), eventTs:instant, km:100};
  for (const [timestamp, km, expected] of [
    ['2026-07-01T11:00:00.123399+01:00', 99, ''],
    ['2026-07-01T11:00:00.123401+01:00', 101, ''],
    ['2026-07-01T11:00:00.123399+01:00', 101, 'superior ao CarTrack posterior'],
    ['2026-07-01T11:00:00.123401+01:00', 99, 'inferior ao CarTrack anterior'],
    ['2026-07-01T11:00:00.1234+01:00', 101, 'valores diferentes no mesmo instante'],
    ['2026-07-01T11:00:00.1234+01', 101, 'valores diferentes no mesmo instante']
  ]) {
    data = [{km, recorded_by:user.id, recorded_at:timestamp}];
    await controller.open(options);
    if (expected) assert.ok(list.items[0].textContent.includes(expected),timestamp);
    else assert.doesNotMatch(list.items[0].textContent,/Confirmar/,timestamp);
  }
  data = [{km:200, recorded_by:user.id, recorded_at:'2026-07-01T10:00:00.123399'}];
  await controller.open(options);
  assert.match(list.items[0].textContent,/Hora por confirmar/);
  assert.doesNotMatch(list.items[0].textContent,/Confirmar:|Lisboa/);
  options.cartrack = {label:'Correspondência por confirmar'};
  await controller.open(options);
  assert.ok(list.items.every(item=>!/Confirmar: (?:valores diferentes|inferior ao CarTrack|superior ao CarTrack)/.test(item.textContent)));
  // The database returns the latest manual readings first, even without CarTrack.
  data = [manual(120, after), manual(112, before), manual('115', before-1000),
    manual(115,before-2000), manual(100,before-3000)];
  await controller.open(options);
  assert.match(list.items[1].textContent,/inferior à leitura manual anterior/);
  for (const index of [0,2,3,4]) assert.doesNotMatch(list.items[index].textContent,/Confirmar/);
  for (const values of [[100,101],[101,100]]) {
    data = values.map(km=>manual(km,before));
    await controller.open(options);
    assert.ok(list.items.every(item=>item.textContent.includes('leituras manuais diferentes no mesmo instante')));
  }
  data = [manual(50,after),manual(140,before),manual(140,before),manual(120,before)];
  await controller.open(options);
  assert.doesNotMatch(list.items[0].textContent,/Confirmar/);
  assert.ok(list.items.slice(1).every(item=>item.textContent.includes('leituras manuais diferentes no mesmo instante')));
  data = ['.000002Z','.000001Z'].map((fraction,index)=>({
    km:100+index, recorded_at:'2026-07-01T10:00:00'+fraction, recorded_by:user.id
  }));
  await controller.open(options);
  assert.match(list.items[0].textContent,/inferior à leitura manual anterior/);
  let finish;
  read=()=>new Promise(resolve=>{finish=resolve;});
  const opening=controller.open(options);
  controller.clear();
  finish({data:[{km:9000,recorded_by:'other',recorded_at:'2026-11-26T12:00:00Z'}]});
  await opening;
  assert.equal(dialog.open,false);
  assert.doesNotMatch(list.items[0].textContent,/9000/);
});

test('older readings are loaded per vehicle without skipping ties or repeating newly inserted readings', async () => {
  const pageButton = {}, submit = {}, status = {}, historyStatus = {}, km = {};
  const list = {replaceChildren(...items) {this.items = items;}};
  const form = {elements:{km}, reset(){}, querySelector:()=>submit};
  const nodes = {form, ol:list, '[data-older]':pageButton, '[data-retry-history]':{}, '[data-status]':status,
    '[data-history-status]':historyStatus, h2:{}, '[data-cartrack]':{}, '[data-close]':{}};
  const dialog = {querySelector:s=>nodes[s], querySelectorAll:()=>[], showModal(){this.open=true;}, close(){this.open=false;}};
  const ctx = {window:{}, ShiftMileage:require('../shift-mileage.js'), document:{getElementById:()=>dialog, createElement:()=>({})},
    sessionStorage:{getItem:()=>null}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../vehicle-manual-odometer.js'),'utf8'),ctx);
  const admin = '00000000-0000-4000-8000-000000000001';
  const other = '00000000-0000-4000-8000-000000000002';
  const timestamp = '2026-07-01T10:00:00.000001+00:00';
  const rows = Array.from({length:12},(_,i)=>({km:i<10?100:101,recorded_at:timestamp,
    recorded_by:i<11?admin:other,request_id:'00000000-0000-4000-8001-'+String(i+1).padStart(12,'0')}));
  let stored = rows.slice(), fail = false, delayOlder = false, finish;
  const queries = [];
  const client = {from(table){
    assert.equal(table,'fleet_manual_odometer');
    const q={order:[],filter:null}; queries.push(q);
    return {select(){return this;}, eq(key,value){assert.equal(key,'vehicle_id');q.vehicle=value;return this;},
      order(key){q.order.push(key);return this;},or(filter){q.filter=filter;return this;},
      async limit(n){
        assert.equal(n,11);
        assert.deepEqual(q.order,['recorded_at','recorded_by','request_id']);
        if (fail) return {error:{message:'offline'}};
        if (q.filter) {
          const last=rows[9];
          assert.equal(q.filter,'recorded_at.lt."'+timestamp+'",and(recorded_at.eq."'+timestamp+'",recorded_by.gt.'+admin+'),and(recorded_at.eq."'+timestamp+'",recorded_by.eq.'+admin+',request_id.gt.'+last.request_id+')');
          if (delayOlder) return new Promise(resolve=>{finish=resolve;});
          return {data:rows.slice(10)};
        }
        if(q.vehicle==='slow') return new Promise(resolve=>{finish=resolve;});
        return {data:stored.slice(0,n)};
      }};
  }};
  const open=id=>ctx.window.FleetManualOdometer.open({vehicle:{id,plate:id},client,getUser:()=>({id:admin,role:'admin',status:'Ativo'}),cartrack:{label:'Sem CarTrack'}});
  await open('A');
  assert.equal(list.items.length,10);
  assert.equal(pageButton.hidden,false);
  stored.unshift({...rows[0],recorded_at:'2026-07-02T10:00:00Z'});
  fail=true;
  await pageButton.onclick();
  assert.equal(list.items.length,10);
  assert.match(historyStatus.textContent,/tenta novamente/i);
  assert.equal(submit.disabled,false);
  fail=false;
  await pageButton.onclick();
  assert.equal(list.items.length,12);
  assert.equal(pageButton.hidden,true);
  assert.ok(list.items.every(item=>item.textContent.includes('diferentes no mesmo instante')));
  assert.deepEqual(queries.map(q=>q.vehicle),['A','A','A']);
  stored=rows.slice();
  await open('A');
  delayOlder=true;
  const delayedPage=pageButton.onclick();
  await pageButton.onclick();
  assert.equal(queries.length,5,'double click must not start another page request');
  stored=[];
  await open('B');
  finish({data:rows.slice(10)});
  await delayedPage;
  assert.equal(list.items.length,0);
  assert.equal(pageButton.hidden,true);
  const slow=open('slow');
  stored=[];
  await open('B');
  finish({data:rows});
  await slow;
  assert.equal(list.items.length,0);
  assert.equal(pageButton.hidden,true);
});

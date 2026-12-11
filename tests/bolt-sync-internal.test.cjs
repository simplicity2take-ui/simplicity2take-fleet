const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {webcrypto:crypto} = require('node:crypto');
const sync_id='12345678-1234-4123-8123-123456789abc';
const snapshot_digest='a'.repeat(64);
const storage=()=>{const m=new Map();return {getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)};};
const navigator={locks:{request:async (_name,_options,fn)=>fn({})}};
const {stripTypeScriptTypes} = require('node:module');
const base = '../supabase/functions/bolt-sync/';
const handlerCode = stripTypeScriptTypes(fs.readFileSync(require.resolve(base+'handler.ts'),'utf8').replace(/^import .*;$/gm,'').replace('export async function','async function'));

test('Bolt sync checks the active profile and internal company before reading drivers or vehicles',async () => {
  for (const [status, companies, expected] of [['Inativo',[9360],403],['Ativo',[42],409],['Ativo',[9360,42],409],['Ativo',[9360],200]]) {
    let handler;
    const calls = [];
    const query = {select(){return this;},eq(){return this;},maybeSingle:async()=>({data:{role:'admin',status}})};
    const createClient = () => ({
      auth:{getUser:async()=>({data:{user:{id:'fixture-user'}}})},
      from(table){assert.equal(table,'profiles');return query;}
    });
    const fetch = async url => {
      const endpoint = new URL(url).pathname.split('/').pop();
      calls.push(endpoint);
      const responses = {token:{access_token:'fixture'},getCompanies:{code:0,data:{companies:companies.map(company_id=>({company_id}))}},
        getDrivers:{code:0,data:{drivers:[{uuid:'synthetic-driver'}]}},getVehicles:{code:0,data:{vehicles:[]}}};
      assert.ok(Object.hasOwn(responses,endpoint));
      return Response.json(responses[endpoint]);
    };
    const handle = vm.runInNewContext(handlerCode+'\nhandleFleetSync',{...require(base+'bolt-v2.ts'),...require(base+'catalogue-gap.ts'),...require(base+'cross-platform.ts'),...require(base+'normalization.ts'),
      Deno:{env:{get:key=>key==='BOLT_SYNC_ALLOW_WRITES'?'true':'fixture'}},createClient,fetch,Response,URLSearchParams,setTimeout,console,crypto,TextEncoder});
    const previewEntry = fs.readFileSync(require.resolve('../supabase/functions/bolt-fleet-preview/index.ts'),'utf8');
    vm.runInNewContext(stripTypeScriptTypes(previewEntry.replace(/^import .*;$/gm,'')), {
      handleFleetSync:handle, Deno:{serve:fn=>{handler=fn;}}
    });
    const result = await handler(new Request('https://fleet.invalid/bolt-sync',{method:'POST',
      headers:{Authorization:'Bearer synthetic'},body:JSON.stringify({confirm_write:true})}));
    assert.equal(result.status,expected);
    assert.deepEqual(calls,expected===403?[]:expected===409?['token','getCompanies']:['token','getCompanies','getDrivers','getVehicles']);
    if(expected===200) assert.equal((await result.json()).writesPerformed,false);
  }
});

for (const portal of ['app.js','teste/app.js']) {
  test(portal+' opens Bolt in preview and gates writes on two explicit confirmations',async () => {
    const source = fs.readFileSync(require.resolve('../'+portal),'utf8');
    const sync = source.slice(source.indexOf('async function syncBolt()'),source.indexOf('async function syncUber()'));
    for (const [enabled,accepted] of [[false,false],[false,true],[true,false],[true,true]]) {
      const requests = [], notices = [];
      const context = {navigator,localStorage:storage(),state:{sessionGeneration:1},document:{querySelector:()=>null},window:{confirm:()=>accepted},
        showToast:text=>notices.push(text),loadBackendData:async()=>{},renderApp(){},console,
        supabaseClient:{functions:{async invoke(name,options){
          requests.push([name,JSON.stringify(options.body)]);
          return {data:name==='bolt-fleet-preview'?{ok:true,mode:'dry_run',writesPerformed:false,
            writeConfirmationAvailable:enabled,driversReceived:2,vehiclesReceived:3,sync_id,snapshot_digest}:{ok:true,sync_id}};
        }}}};
      await vm.runInNewContext(sync+'\nsyncBolt()',context);
      const expected = [['bolt-fleet-preview','{}']];
      if(enabled && accepted) expected.push(['bolt-sync',JSON.stringify({confirm_write:true,sync_id,snapshot_digest})]);
      assert.deepEqual(requests,expected);
      if(expected.length===1) assert.match(notices[0],/2 motoristas e 3 viaturas.*sem gravações/);
    }
  });
}


test('normalized snapshot maps only expected fields and is independent of page order', async () => {
  const normalize=vm.runInNewContext(handlerCode+'\nnormalizeSnapshot',{...require(base+'normalization.ts')});
  const vehicles=[{uuid:'v2',plate:'BB-00-BB',year:2024,status:'active',ignored:'private'},{uuid:'v1'}];
  const drivers=[{uuid:'d',first_name:'Teste',last_name:'Fictício',email:'test@example.test',active_vehicle:{uuid:'v2'},status:'active'}];
  const snapshot=JSON.parse(JSON.stringify(normalize(vehicles,drivers)));
  assert.deepEqual(snapshot,JSON.parse(JSON.stringify(normalize([...vehicles].reverse(),drivers))));
  assert.deepEqual(snapshot.vehicles[1],{bolt_vehicle_uuid:'v2',plate:'BB-00-BB',model:null,vehicle_year:2024,vin:null,status:'Ativo'});
  assert.deepEqual(snapshot.drivers[0],{bolt_driver_uuid:'d',full_name:'Teste Fictício',email:'test@example.test',phone:null,status:'Ativo',bolt_partner_uuid:null,vehicle_bolt_id:'v2',vehicle_plate:null});
});

test('confirmation applies exactly one atomic RPC, rejects changed snapshot and recovers receipt without provider',async () => {
  let enabled=true, changed=false, outcome=null, reserved='reserved';
  const calls=[], rpcs=[];
  const createClient=()=>({
    auth:{getUser:async()=>({data:{user:{id:'fixture'}}})},
    from(table){
      assert.ok(['profiles','s2t_internal_bolt_apply_receipts','s2t_internal_bolt_operations'].includes(table));
      return {select(){return this;},eq(){return this;},async maybeSingle(){return {data:table==='profiles'?{role:'admin',status:'Ativo'}:table==='s2t_internal_bolt_operations'?null:outcome?{outcome}:null};}};
    },
    async rpc(name,args){rpcs.push([name,args]);if(name==='s2t_begin_internal_bolt_operation')return {data:{state:reserved}};outcome={drivers:{received:1,created:1,updated:0},vehicles:{received:1,created:1,updated:0},assignments:{created:1,conflictsRequiringReview:0}};return {data:outcome};}
  });
  const fetch=async url=>{
    const endpoint=new URL(url).pathname.split('/').pop();calls.push(endpoint);
    return Response.json({token:{access_token:'fixture'},getCompanies:{code:0,data:{companies:[{company_id:9360}]}},
      getDrivers:{code:0,data:{drivers:[{uuid:'d',active_vehicle:{uuid:'v'}}]}},getVehicles:{code:0,data:{vehicles:[{uuid:'v',model:changed?'new':'old'}]}}}[endpoint]);
  };
  const handle=vm.runInNewContext(handlerCode+'\nhandleFleetSync',{...require(base+'bolt-v2.ts'),...require(base+'catalogue-gap.ts'),...require(base+'cross-platform.ts'),...require(base+'normalization.ts'),Deno:{env:{get:k=>k==='BOLT_SYNC_ALLOW_WRITES'?String(enabled):'fixture'}},createClient,fetch,Response,URLSearchParams,setTimeout:fn=>fn(),console,crypto,TextEncoder});
  const request=async (body)=>{const res=await handle(new Request('https://fleet.invalid',{method:'POST',headers:{Authorization:'Bearer fixture'},body:JSON.stringify(body)}));return [res.status,await res.json()];};
  const [status,preview]=await request({dry_run:true});
  assert.equal(status,200);assert.equal(rpcs.length,0);
  const confirm={confirm_write:true,sync_id:preview.sync_id,snapshot_digest:preview.snapshot_digest};
  enabled=false; assert.equal((await request(confirm))[0],409);
  enabled=true; assert.equal((await request({confirm_write:true}))[0],400);
  changed=true; assert.equal((await request(confirm))[1].code,'BOLT_SNAPSHOT_CHANGED');assert.equal(rpcs.length,0);
  changed=false; reserved='busy'; assert.equal((await request(confirm))[1].code,'BOLT_OPERATION_BUSY');assert.equal(rpcs.length,1);
  reserved='reserved'; assert.equal((await request(confirm))[0],200);
  assert.equal(rpcs.length,3);assert.equal(rpcs[2][0],'s2t_apply_reserved_internal_bolt_snapshot');
  assert.equal(rpcs[2][1].p_sync_id,preview.sync_id);assert.equal(rpcs[2][1].p_snapshot.vehicles[0].model,'old');
  const count=calls.length;
  assert.equal((await request({status_only:true,sync_id:preview.sync_id}))[1].state,'committed');
  assert.equal(calls.length,count);assert.equal(rpcs.length,3);
  outcome=null;
  assert.equal((await request({status_only:true,sync_id:preview.sync_id}))[1].state,'unknown');
});

for (const portal of ['app.js','teste/app.js']) {
  test(portal+' recovers a committed receipt without repeating a failed confirmation',async () => {
    const source=fs.readFileSync(require.resolve('../'+portal),'utf8');
    const sync=source.slice(source.indexOf('async function syncBolt()'),source.indexOf('async function syncUber()'));
    for (const committed of [true,false]) {
      const requests=[],notices=[];
      let loads=0;
      const context={navigator,localStorage:storage(),state:{sessionGeneration:1},document:{querySelector:()=>null},window:{confirm:()=>true},
        showToast:text=>notices.push(text),loadBackendData:async()=>{loads++;},renderApp(){},console:{error(){}},
        supabaseClient:{functions:{async invoke(name,{body}){
          requests.push([name,JSON.parse(JSON.stringify(body))]);
          if(name==='bolt-fleet-preview')return {data:{ok:true,mode:'dry_run',writesPerformed:false,writeConfirmationAvailable:true,driversReceived:1,vehiclesReceived:1,sync_id,snapshot_digest}};
          if(body.confirm_write)return {error:new Error('fixture connection lost')};
          return {data:{ok:true,sync_id,state:committed?'committed':'unknown',drivers:{received:1},vehicles:{received:1},assignments:{created:1}}};
        }}}};
      await vm.runInNewContext(sync+'\nsyncBolt()',context);
      assert.deepEqual(requests,[['bolt-fleet-preview',{}],['bolt-sync',{confirm_write:true,sync_id,snapshot_digest}],['bolt-sync',{status_only:true,sync_id}]]);
      assert.equal(loads,committed?1:0);
      assert.match(notices[0],committed?/Bolt sincronizada/:/Resultado Bolt não confirmado.*12345678/);
    }
  });
}

for (const portal of ['app.js','teste/app.js']) {
  test(portal+' keeps only an opaque pending UUID across reload, and blocks new writes until receipt is confirmed',async()=>{
    const source=fs.readFileSync(require.resolve('../'+portal),'utf8');
    const sync=source.slice(source.indexOf('async function syncBolt()'),source.indexOf('async function syncUber()'));
    const key='s2t-fleet-bolt-pending-v1', persistent=storage();
    let phase='initial',requests=[],notices=[];
    const launch=async(overrides={})=>{
      const context={navigator,localStorage:persistent,state:{sessionGeneration:1},document:{querySelector:()=>null},window:{confirm:()=>true},
        showToast:text=>notices.push(text),loadBackendData:async()=>{},renderApp(){},console:{error(){}},
        supabaseClient:{functions:{async invoke(name,{body}){
          requests.push([name,JSON.parse(JSON.stringify(body))]);
          if(name==='bolt-fleet-preview')return {data:{ok:true,mode:'dry_run',writesPerformed:false,writeConfirmationAvailable:true,driversReceived:1,vehiclesReceived:1,sync_id,snapshot_digest}};
          if(body.confirm_write){
            assert.equal(persistent.getItem(key),sync_id);
            return {error:new Error('fixture connection lost')};
          }
          return {data:{ok:true,sync_id:phase==='wrong'?'other':sync_id,state:phase==='committed'||phase==='wrong'?'committed':'unknown'}};
        }}},...overrides};
      await vm.runInNewContext(sync+'\nsyncBolt()',context);
    };
    await launch();
    assert.equal(persistent.getItem(key),sync_id);
    for(const next of ['unknown','wrong','committed']){
      phase=next; requests=[];
      await launch();
      assert.deepEqual(requests,[['bolt-sync',{status_only:true,sync_id}]]);
      assert.equal(persistent.getItem(key),next==='committed'?null:sync_id);
    }
    requests=[];await launch({navigator:{}});
    assert.deepEqual(requests,[['bolt-fleet-preview',{}]]);
    requests=[];await launch({navigator:{locks:{request:async(_a,_b,fn)=>fn(null)}}});
    assert.deepEqual(requests,[]);
    requests=[];await launch({localStorage:{...persistent,setItem(){throw Error('fixture storage disabled');}}});
    assert.deepEqual(requests,[['bolt-fleet-preview',{}]]);
    assert.equal(persistent.getItem(key),null);
  });
  test(portal+' clears pending UUID only for a matching explicit no-write refusal',async()=>{
    const source=fs.readFileSync(require.resolve('../'+portal),'utf8');
    const sync=source.slice(source.indexOf('async function syncBolt()'),source.indexOf('async function syncUber()'));
    for(const matching of [true,false]){
      const localStorage=storage(),requests=[];
      const context={navigator,localStorage,state:{sessionGeneration:1},document:{querySelector:()=>null},window:{confirm:()=>true},
        showToast(){},loadBackendData:async()=>{},renderApp(){},console:{error(){}},
        supabaseClient:{functions:{async invoke(name,{body}){
          requests.push(body);
          if(name==='bolt-fleet-preview')return {data:{ok:true,mode:'dry_run',writesPerformed:false,writeConfirmationAvailable:true,driversReceived:1,vehiclesReceived:1,sync_id,snapshot_digest}};
          if(body.confirm_write)return {error:{context:{json:async()=>({ok:false,code:'BOLT_SNAPSHOT_CHANGED',writesPerformed:false,sync_id:matching?sync_id:'other'})}}};
          return {data:{ok:true,sync_id,state:'unknown'}};
        }}}};
      await vm.runInNewContext(sync+'\nsyncBolt()',context);
      assert.equal(localStorage.getItem('s2t-fleet-bolt-pending-v1'),matching?null:sync_id);
      assert.equal(requests.length,matching?2:3);
    }
  });
}

test('administrative Bolt recovery is separately gated, authenticated and does not call provider',async()=>{
  let role='admin',status='Ativo',enabled=false;
  const calls=[];
  const actor='12345678-1234-4123-8123-123456789def';
  const createClient=()=>({
    auth:{getUser:async()=>({data:{user:{id:actor}}})},
    from(table){
      assert.ok(['profiles','s2t_internal_bolt_operations'].includes(table));
      return {select(){return this;},eq(){return this;},async maybeSingle(){return {data:table==='profiles'?{role,status}:{sync_id,created_at:'2026-12-09T12:00:00Z'}};}};
    },
    async rpc(name,args){calls.push([name,JSON.parse(JSON.stringify(args))]);return {data:{state:'rejected',cancelled:true}};}
  });
  const handle=vm.runInNewContext(handlerCode+'\nhandleFleetSync',{...require(base+'bolt-v2.ts'),...require(base+'catalogue-gap.ts'),...require(base+'cross-platform.ts'),...require(base+'normalization.ts'),
    Deno:{env:{get:k=>k==='BOLT_SYNC_ALLOW_RECOVERY'?String(enabled):'fixture'}},createClient,fetch:()=>{throw Error('provider forbidden');},
    Response,URLSearchParams,setTimeout,console,crypto,TextEncoder});
  const request=async(body)=>{const res=await handle(new Request('https://fleet.invalid',{method:'POST',headers:{Authorization:'Bearer fixture'},body:JSON.stringify(body)}));return [res.status,await res.json()];};
  const cancel={cancel_pending:true,confirm_recovery:true,sync_id,reason:'administrative_review',actor_id:'untrusted'};
  assert.equal((await request(cancel))[0],409);
  assert.equal((await request({pending_only:true}))[1].recoveryAvailable,false);
  enabled=true;assert.equal((await request({...cancel,confirm_recovery:false}))[0],409);
  assert.equal((await request({...cancel,reason:'invalid'}))[0],400);
  role='driver';assert.equal((await request(cancel))[0],403);assert.equal((await request({pending_only:true}))[0],403);
  role='admin';status='Inativo';assert.equal((await request(cancel))[0],403);
  status='Ativo';assert.equal((await request({pending_only:true}))[1].sync_id,sync_id);
  assert.equal((await request({pending_only:true}))[1].recoveryAvailable,true);
  assert.equal(calls.length,0);
  assert.equal((await request(cancel))[1].cancelled,true);
  assert.deepEqual(calls,[['s2t_cancel_pending_internal_bolt_operation',{p_sync_id:sync_id,p_actor_id:actor,p_reason:'administrative_review'}]]);
});

for (const portal of ['app.js','teste/app.js']) {
  test(portal+' administrative recovery enables only a validated pending operation and never retries cancellation',async()=>{
    const source=fs.readFileSync(require.resolve('../'+portal),'utf8');
    assert.match(source,/data-bolt-recovery-cancel disabled/);
    const code=source.slice(source.indexOf('async function reviewBoltRecovery('),source.indexOf('async function syncUber()'));
    for(const mode of ['disabled','no_pending','invalid','driver','inactive','decline','rejected','committed','lost_rejected','lost_unknown','session_changed']){
      const calls=[],localStorage=storage(),key='s2t-fleet-bolt-pending-v1';
      if(mode!=='no_pending')localStorage.setItem(key,sync_id);
      const state={sessionGeneration:1,profile:{role:mode==='driver'?'driver':'admin',status:mode==='inactive'?'Inativo':'Ativo'}};
      const status={},lookup={disabled:false},action={disabled:true,dataset:{}},reason={value:'administrative_review'};
      const panel={querySelector:q=>({'[data-bolt-recovery-status]':status,'[data-bolt-recovery-lookup]':lookup,'[data-bolt-recovery-cancel]':action,'[data-bolt-recovery-reason]':reason}[q])};
      const context={state,localStorage,document:{querySelector:()=>panel},window:{confirm:()=>mode!=='decline'},
        supabaseClient:{functions:{async invoke(name,{body}){
          assert.equal(name,'bolt-sync');calls.push(JSON.parse(JSON.stringify(body)));
          if(body.pending_only)return {data:{ok:true,state:mode==='no_pending'?'none':'pending',sync_id:mode==='invalid'?'bad':sync_id,created_at:'2026-12-09T12:00:00Z',recoveryAvailable:mode!=='disabled'}};
          if(body.cancel_pending){
            if(mode==='session_changed'){state.sessionGeneration++;return {data:{ok:true,sync_id,state:'rejected'}};}
            if(mode.startsWith('lost'))throw new Error('fixture lost response');
            return {data:{ok:true,sync_id,state:mode==='committed'?'committed':'rejected'}};
          }
          return {data:{ok:true,sync_id,state:mode==='lost_rejected'?'rejected':'unknown'}};
        }}}};
      const run=vm.runInNewContext(code+'\nreviewBoltRecovery',context);
      await run();
      const blocked=['disabled','no_pending','invalid','driver','inactive'];
      assert.equal(action.disabled,blocked.includes(mode),mode);
      await run(true);
      assert.equal(calls.filter(x=>x.cancel_pending).length,blocked.includes(mode)||mode==='decline'?0:1,mode);
      if(mode==='driver'||mode==='inactive')assert.equal(calls.length,0);
      if(mode==='lost_rejected'||mode==='lost_unknown')assert.equal(calls.filter(x=>x.status_only).length,1);
      if(['rejected','committed','lost_rejected','no_pending'].includes(mode))assert.equal(localStorage.getItem(key),null);
      else assert.equal(localStorage.getItem(key),sync_id);
      if(mode==='lost_unknown')assert.match(status.textContent,/Resultado não confirmado/);
      if(mode==='committed')assert.match(status.textContent,/já estava concluída/);
      if(mode==='session_changed')assert.equal(lookup.disabled,true);
      if(calls.some(x=>x.cancel_pending))assert.deepEqual(calls.find(x=>x.cancel_pending),{cancel_pending:true,confirm_recovery:true,sync_id,reason:'administrative_review'});
    }
  });
}

test('reconciliation ignores fallback contact collisions but never writes or omits missing UUIDs',async()=>{
  for(const [scenario,expectedStatus,expectedStage] of [['valid',200,null],['missing-id',500,'catalogue_driver_ids'],['provider-denied',500,'provider_drivers']]){
    const calls=[], RPC=[];
    const query={select(){return this;},eq(){return this;},maybeSingle:async()=>({data:{role:'admin',status:'Ativo'}})};
    const createClient=()=>({auth:{getUser:async()=>({data:{user:{id:'fixture-user'}}})},from(name){assert.equal(name,'profiles');return query;},rpc:async(name,body)=>{RPC.push([name,JSON.parse(JSON.stringify(body))]);return {data:{driver:{missingIdentifiers:2},vehicle:{missingIdentifiers:2}}}}});
    const fetch=async url=>{
      const endpoint=new URL(url).pathname.split('/').pop();calls.push(endpoint);
      const drivers=[{uuid:'driver-a',email:'same@example.invalid'},{uuid:scenario==='missing-id'?'':'driver-b',email:'same@example.invalid'}];
      const responses={token:{access_token:'fixture'},getCompanies:{code:0,data:{companies:[{company_id:9360}]}},getDrivers:scenario==='provider-denied'?{code:498813,private:'never expose'}:{code:0,data:{drivers}},getVehicles:{code:0,data:{vehicles:[{uuid:'vehicle-a',registration_number:'ZZ-00-ZZ'},{uuid:'vehicle-b',registration_number:'ZZ-00-ZZ'}]}}};
      return Response.json(responses[endpoint]);
    };
    const logged=[];
    const handle=vm.runInNewContext(handlerCode+'\nhandleFleetSync',{...require(base+'bolt-v2.ts'),...require(base+'catalogue-gap.ts'),...require(base+'cross-platform.ts'),...require(base+'normalization.ts'),Deno:{env:{get:()=> 'fixture'}},createClient,fetch,Response,URLSearchParams,setTimeout:fn=>fn(),console:{error:(_m,details)=>logged.push(details)},crypto,TextEncoder});
    const result=await handle(new Request('https://fleet.invalid/bolt-fleet-preview',{method:'POST',headers:{Authorization:'Bearer synthetic'},body:JSON.stringify({reconciliation_preview:true})}),true);
    assert.equal(result.status,expectedStatus);const body=await result.json();assert.equal(body.writesPerformed,false);
    if(expectedStatus===200){assert.deepEqual(RPC,[['s2t_preview_bolt_catalogue_gap',{p_driver_ids:['driver-a','driver-b'],p_vehicle_ids:['vehicle-a','vehicle-b']}]]);assert.equal(body.mode,'reconciliation_preview');assert.equal('sync_id' in body,false);}
    else {assert.deepEqual(RPC,[]);assert.equal(body.stage,expectedStage);assert.equal(logged[0].stage,expectedStage);assert.ok(!JSON.stringify(body).includes('never expose'));if(scenario==='provider-denied')assert.equal(body.providerCode,498813);}
  }
});

test('identity review uses only the read-only RPC, rechecks admin and cannot run on write endpoint',async()=>{
  for(const scenario of ['valid','revoked','write-endpoint','confirm-write']){
    const RPC=[];let checks=0;
    const query={select(){return this;},eq(){return this;},maybeSingle:async()=>({data:{role:'admin',status:scenario==='revoked'&&++checks>=3?'Inativo':'Ativo'}})};
    const createClient=()=>({auth:{getUser:async()=>({data:{user:{id:'fixture-user'}}})},from(name){assert.equal(name,'profiles');return query;},rpc:async(name,body)=>{RPC.push([name,JSON.parse(JSON.stringify(body))]);return {data:[{kind:'driver',providerLabel:'Synthetic Driver',trips:2,status:'two_fields_review',candidateLabel:'Synthetic Driver'}]}}});
    const fetch=async url=>Response.json(({token:{access_token:'fixture'},getCompanies:{code:0,data:{companies:[{company_id:9360}]}},getDrivers:{code:0,data:{drivers:[{uuid:'d1',first_name:'Synthetic',last_name:'Driver',email:'synthetic@example.test',phone:'123',unnecessary:'private'}]}},getVehicles:{code:0,data:{vehicles:[{uuid:'v1',registration_number:'ZZ-00-ZZ',vin:'VIN1'}]}}})[new URL(url).pathname.split('/').pop()]);
    const handle=vm.runInNewContext(handlerCode+'\nhandleFleetSync',{...require(base+'bolt-v2.ts'),...require(base+'catalogue-gap.ts'),...require(base+'cross-platform.ts'),...require(base+'normalization.ts'),Deno:{env:{get:()=> 'fixture'}},createClient,fetch,Response,URLSearchParams,setTimeout:fn=>fn(),console,crypto,TextEncoder});
    const res=await handle(new Request('https://fleet.invalid/bolt-fleet-preview',{method:'POST',headers:{Authorization:'Bearer synthetic'},body:JSON.stringify({identity_review:true,confirm_write:scenario==='confirm-write'})}),scenario!=='write-endpoint');
    const body=await res.json();assert.equal(body.writesPerformed,false);
    assert.equal(res.status,scenario==='valid'?200:scenario==='revoked'?403:400);
    if(scenario==='valid'||scenario==='revoked'){
      assert.equal(RPC.length,1);assert.equal(RPC[0][0],'s2t_preview_bolt_identity_review');
      assert.deepEqual(RPC[0][1].p_drivers,[{external_id:'d1',label:'Synthetic Driver',email:'synthetic@example.test',phone:'123'}]);
      assert.equal('sync_id' in body,false);assert.equal('snapshot_digest' in body,false);
      assert.equal('identities' in body,scenario==='valid');
      assert.equal(JSON.stringify(body).includes('example.test'),false);
    }else assert.equal(RPC.length,0);
  }
});

test('cross-platform catalogue comparison is bounded, exact, and detects duplicate or split evidence',()=>{
  const {parseCrossReference,compareCrossReference}=require(base+'cross-platform.ts');
  const r=parseCrossReference({kind:'driver',a:' TEST@example.test ',b:'912 345 678'});
  assert.deepEqual(r,{kind:'driver',a:'test@example.test',b:'351912345678'});
  const d={uuid:'d1',email:'test@example.test',phone:'+351 912345678'};
  assert.equal(compareCrossReference(r,[d],[]).status,'unique_pair');
  assert.equal(compareCrossReference(r,[d,{...d,uuid:'d2'}],[]).status,'ambiguous');
  assert.equal(compareCrossReference(r,[{...d,phone:'999999999'},{uuid:'d2',email:'other@example.test',phone:d.phone}],[]).status,'ambiguous');
  assert.equal(compareCrossReference(r,[{...d,phone:'999999999'}],[]).status,'one_field_only');
  assert.equal(parseCrossReference({kind:'vehicle',a:'ZZ-00-ZZ',b:'bad'}),null);
  const v=parseCrossReference({kind:'vehicle',a:'ZZ-00-ZZ',b:'WVWZZZ12345678901'});
  assert.equal(compareCrossReference(v,[],[{uuid:'v1',registration_number:'ZZ00ZZ',vin:'wvwzzz12345678901'}]).status,'unique_pair');
});

test('cross-platform endpoint checks authorization, returns counts only, and does not permit writes',async()=>{
  for(const scenario of ['valid','revoked','invalid','write-endpoint','confirm-write']){
    const RPC=[];let checks=0,providerCalls=0;
    const query={select(){return this;},eq(){return this;},maybeSingle:async()=>({data:{role:'admin',status:scenario==='revoked'&&++checks>=3?'Inativo':'Ativo'}})};
    const createClient=()=>({auth:{getUser:async()=>({data:{user:{id:'fixture-user'}}})},from(name){assert.equal(name,'profiles');return query;},rpc:async(name,body)=>{RPC.push([name,JSON.parse(JSON.stringify(body))]);return {data:{vehicle:{presentInCatalogue:1,tripsWithPresentIdentifier:8}}}}});
    const fetch=async url=>{providerCalls++;return Response.json(({token:{access_token:'fixture'},getCompanies:{code:0,data:{companies:[{company_id:9360}]}},getDrivers:{code:0,data:{drivers:[{uuid:'d1'}]}},getVehicles:{code:0,data:{vehicles:[{uuid:'v1',registration_number:'ZZ-00-ZZ',vin:'WVWZZZ12345678901'}]}}})[new URL(url).pathname.split('/').pop()])};
    const handle=vm.runInNewContext(handlerCode+'\nhandleFleetSync',{...require(base+'bolt-v2.ts'),...require(base+'catalogue-gap.ts'),...require(base+'cross-platform.ts'),...require(base+'normalization.ts'),Deno:{env:{get:()=> 'fixture'}},createClient,fetch,Response,URLSearchParams,setTimeout:fn=>fn(),console,crypto,TextEncoder});
    const res=await handle(new Request('https://fleet.invalid/bolt-fleet-preview',{method:'POST',headers:{Authorization:'Bearer synthetic'},body:JSON.stringify({cross_platform_reference:{kind:'vehicle',a:'ZZ-00-ZZ',b:scenario==='invalid'?'bad':'WVWZZZ12345678901'},confirm_write:scenario==='confirm-write'})}),scenario!=='write-endpoint');
    const body=await res.json();assert.equal(body.writesPerformed,false);
    assert.equal(res.status,scenario==='valid'?200:scenario==='revoked'?403:400);
    if(scenario==='valid'||scenario==='revoked'){
      assert.deepEqual(RPC,[['s2t_preview_bolt_catalogue_gap',{p_driver_ids:[],p_vehicle_ids:['v1']}]]);
      assert.equal('comparison' in body,scenario==='valid');
      if(scenario==='valid')assert.deepEqual(body.comparison,{kind:'vehicle',firstMatches:1,secondMatches:1,bothMatches:1,status:'unique_pair',historicalReferences:1,historicalTrips:8});
      assert.equal('sync_id' in body,false);assert.equal('snapshot_digest' in body,false);assert.ok(!JSON.stringify(body).includes('WVWZZZ'));assert.ok(!JSON.stringify(body).includes('ZZ-00-ZZ'));
    }else{assert.equal(RPC.length,0);assert.equal(providerCalls,0);}
  }
});

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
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
    const handle = vm.runInNewContext(handlerCode+'\nhandleFleetSync',{...require(base+'bolt-v2.ts'),...require(base+'normalization.ts'),
      Deno:{env:{get:key=>key==='BOLT_SYNC_ALLOW_WRITES'?'true':'fixture'}},createClient,fetch,Response,URLSearchParams,setTimeout,console});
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
      const context = {state:{sessionGeneration:1},document:{querySelector:()=>null},window:{confirm:()=>accepted},
        showToast:text=>notices.push(text),loadBackendData:async()=>{},renderApp(){},console,
        supabaseClient:{functions:{async invoke(name,options){
          requests.push([name,JSON.stringify(options.body)]);
          return {data:name==='bolt-fleet-preview'?{ok:true,mode:'dry_run',writesPerformed:false,
            writeConfirmationAvailable:enabled,driversReceived:2,vehiclesReceived:3}:{ok:true}};
        }}}};
      await vm.runInNewContext(sync+'\nsyncBolt()',context);
      const expected = [['bolt-fleet-preview','{}']];
      if(enabled && accepted) expected.push(['bolt-sync','{"confirm_write":true}']);
      assert.deepEqual(requests,expected);
      if(expected.length===1) assert.match(notices[0],/2 motoristas e 3 viaturas.*sem gravações/);
    }
  });
}

test('Bolt assignment decisions are delegated to the database RPC without a direct insert fallback',async () => {
  for (const outcome of ['created','unchanged','conflict','unexpected','error']) {
    const calls=[];
    const existing={id:'d',status:'Ativo',bolt_driver_uuid:'bolt-d'};
    const admin={
      from(table){
        assert.equal(table,'drivers');
        const chain={select(){return chain;},eq(){return chain;},update(){return chain;},
          async maybeSingle(){return {data:existing};},async single(){return {data:existing};}};
        return chain;
      },
      async rpc(name,args){
        calls.push([name,JSON.stringify(args)]);
        return outcome==='error'?{error:new Error('fixture RPC failure')}:{data:outcome};
      }
    };
    const handle=vm.runInNewContext(handlerCode+'\nupsertDriver',{...require(base+'normalization.ts')});
    const result=handle(admin,{driver_uuid:'bolt-d',status:'active',active_vehicle:{uuid:'bolt-v'}},
      new Map([['bolt-v',{id:'v',status:'Ativo'}]]),new Map(),'2026-07-10T23:30:00Z');
    if(outcome==='error'||outcome==='unexpected') await assert.rejects(result);
    else assert.equal((await result).assignmentAction,outcome);
    assert.deepEqual(calls,[['s2t_review_internal_bolt_assignment','{"p_driver_id":"d","p_vehicle_id":"v"}']]);
  }
});

test('Bolt updates cannot restore an administrative status or a stale missing-source value',async () => {
  for (const table of ['drivers','vehicles']) {
    const initial=table==='drivers'
      ? {id:'d',status:'Ativo',bolt_driver_uuid:'bolt-d',full_name:'Antes',email:'old@example.test',phone:'910000001'}
      : {id:'v',status:'Ativo',bolt_vehicle_uuid:'bolt-v',plate:'AA-00-AA',model:'Antes',vehicle_year:2024,vin:'VIN-ANTIGO'};
    const actual={...initial};
    let sent;
    const admin={from(name){
      assert.equal(name,table);
      const chain={select(){return chain;},eq(){return chain;},ilike(){return chain;},
        async maybeSingle(){return {data:{...initial}};},
        update(payload){
          // Simulate the manager's committed edit after the provider lookup.
          Object.assign(actual,table==='drivers'
            ? {status:'Inativo',full_name:'Revisto',email:'new@example.test',phone:'910000002'}
            : {status:'Manutenção',plate:'BB-00-BB',model:'Revisto',vehicle_year:2025,vin:'VIN-NOVO'});
          sent={...payload};
          Object.assign(actual,payload);
          return chain;
        },async single(){return {data:actual};}};
      return chain;
    }};
    const handle=vm.runInNewContext(handlerCode+'\n'+(table==='drivers'?'upsertDriver':'upsertVehicle'),{...require(base+'normalization.ts')});
    if(table==='drivers') {
      await handle(admin,{driver_uuid:'bolt-d',status:'active'},new Map(),new Map(),'2026-07-10T23:30:00Z');
      assert.deepEqual(actual,{...initial,status:'Inativo',full_name:'Revisto',email:'new@example.test',phone:'910000002',bolt_last_synced_at:'2026-07-10T23:30:00Z'});
    } else {
      await handle(admin,{uuid:'bolt-v',status:'active'},'2026-07-10T23:30:00Z');
      assert.deepEqual(actual,{...initial,status:'Manutenção',plate:'BB-00-BB',model:'Revisto',vehicle_year:2025,vin:'VIN-NOVO',bolt_last_synced_at:'2026-07-10T23:30:00Z'});
    }
    assert.equal(Object.hasOwn(sent,'status'),false);
  }
});

test('Bolt retains initial status mapping only for new records and updates explicit provider values',async () => {
  for(const table of ['drivers','vehicles']) {
    for(const existing of [false,true]) {
      let sent,method;
      const row={id:'fixture',status:null};
      const admin={from(name){
        assert.equal(name,table);
        const chain={select(){return chain;},eq(){return chain;},ilike(){return chain;},
          async maybeSingle(){return {data:existing?row:null};},
          update(payload){method='update';sent=payload;return chain;},
          insert(payload){method='insert';sent=payload;return chain;},
          async single(){return {data:{...row,...sent}};}};
        return chain;
      }};
      const isDriver=table==='drivers';
      const handle=vm.runInNewContext(handlerCode+'\n'+(isDriver?'upsertDriver':'upsertVehicle'),{...require(base+'normalization.ts')});
      const result=isDriver
        ? await handle(admin,{driver_uuid:'bolt-d',status:'active',first_name:'Nome',email:'new@example.test'},new Map(),new Map(),'2026-07-10T23:30:00Z')
        : await handle(admin,{uuid:'bolt-v',status:'active',model:'Modelo',plate:'AA-00-AA'},'2026-07-10T23:30:00Z');
      assert.equal(method,existing?'update':'insert');
      assert.equal(result.row.status,existing?null:'Ativo');
      assert.equal(Object.hasOwn(sent,'status'),!existing);
      assert.equal(isDriver?sent.full_name:sent.model,isDriver?'Nome':'Modelo');
      assert.equal(isDriver?sent.email:sent.plate,isDriver?'new@example.test':'AA-00-AA');
    }
  }
});

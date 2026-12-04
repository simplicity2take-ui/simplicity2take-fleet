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

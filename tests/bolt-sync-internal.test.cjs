const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {stripTypeScriptTypes} = require('node:module');
const base = '../supabase/functions/bolt-sync/';
const handlerCode = stripTypeScriptTypes(fs.readFileSync(require.resolve(base+'index.ts'),'utf8').replace(/^import .*;$/gm,''));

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
    vm.runInNewContext(handlerCode,{...require(base+'bolt-v2.ts'),...require(base+'normalization.ts'),
      Deno:{serve:fn=>{handler=fn;},env:{get:()=> 'fixture'}},createClient,fetch,Response,URLSearchParams,setTimeout,console});
    const result = await handler(new Request('https://fleet.invalid/bolt-sync',{method:'POST',
      headers:{Authorization:'Bearer synthetic'},body:JSON.stringify({dry_run:true})}));
    assert.equal(result.status,expected);
    assert.deepEqual(calls,expected===403?[]:expected===409?['token','getCompanies']:['token','getCompanies','getDrivers','getVehicles']);
    if(expected===200) assert.equal((await result.json()).writesPerformed,false);
  }
});

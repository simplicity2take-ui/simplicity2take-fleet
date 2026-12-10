const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { stripTypeScriptTypes } = require('node:module');

const source = stripTypeScriptTypes(fs.readFileSync(require('node:path').join(__dirname, '../supabase/functions/cartrack-sync/index.ts'), 'utf8').replace(/^import .*;$/mg, ''));

function fixture(mutate = () => {}) {
  let handler;
  const state = { role:'admin', active:true, userId:'user', cronAllowed:true, requests:0, writes:0 };
  const client = {
    auth: { getUser: async token => ({data:{ user:token === 'valid' && state.userId ? {id:state.userId} : null }}) },
    from: () => ({select: () => ({eq: () => ({maybeSingle: async () => ({data:{role:state.role,status:state.active?'Ativo':'Inativo'}})})})}),
    rpc: async (name,args) => {
      if (name === 'verify_cartrack_sync_key') return {data:state.cronAllowed && args.candidate==='synthetic-job-key'};
      assert.equal(name,'sync_cartrack_data');
      state.writes++;
      return {data:{}};
    }
  };
  vm.runInNewContext(source, {
    Request, Response, Map, Date, JSON, Number, String, btoa, console,
    Deno:{serve:fn=>handler=fn,env:{get:()=> 'configured'}}, createClient:()=>client,
    fetch:async()=>{state.requests++;mutate(state);return Response.json({data:[]});}
  });
  return {state, call:headers=>handler(new Request('https://example.test',{method:'POST',headers})), handler};
}

test('admin and scheduler accepted; driver/inactive/invalid/missing auth denied before upstream calls', async () => {
  const {state,call,handler}=fixture();
  assert.equal((await call({})).status,401);assert.equal(state.requests,0);
  state.role='driver';assert.equal((await call({Authorization:'Bearer valid'})).status,403);assert.equal(state.requests,0);
  state.role='admin';state.active=false;assert.equal((await call({Authorization:'Bearer valid'})).status,403);assert.equal(state.requests,0);
  state.active=true;assert.equal((await call({Authorization:'Bearer invalid'})).status,401);assert.equal(state.requests,0);
  assert.equal((await call({'x-cartrack-sync-key':'wrong'})).status,403);assert.equal(state.requests,0);
  assert.equal((await call({'x-cartrack-sync-key':'synthetic-job-key'})).status,200);assert.equal(state.requests,2);
  assert.equal((await call({Authorization:'Bearer valid'})).status,200);assert.equal(state.requests,4);
  assert.equal(state.writes,2);
  assert.equal((await handler(new Request('https://example.test'))).status,405);
});

test('authorization lost during provider reads prevents the synchronization write', async () => {
  for (const [headers, change, expected] of [
    [{Authorization:'Bearer valid'},s=>{s.active=false;},403],
    [{Authorization:'Bearer valid'},s=>{s.role='driver';},403],
    [{Authorization:'Bearer valid'},s=>{s.userId=null;},401],
    [{Authorization:'Bearer valid'},s=>{s.userId='different-user';},401],
    [{'x-cartrack-sync-key':'synthetic-job-key'},s=>{s.cronAllowed=false;},403],
  ]) {
    for (const at of [1,2]) {
      const {state,call}=fixture(s=>{if(s.requests===at)change(s);});
      const response=await call(headers);
      assert.equal(response.status,expected);
      assert.equal((await response.json()).success,false);
      assert.equal(state.writes,0);
      assert.ok(state.requests<=2);
    }
  }
});

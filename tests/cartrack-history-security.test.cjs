const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const {test}=require('node:test');
const {stripTypeScriptTypes}=require('node:module');
const source=stripTypeScriptTypes(fs.readFileSync('supabase/functions/cartrack-history/index.ts','utf8').replace(/^import .*;\n/gm,''));
function fixture(mutate=()=>{}) {
  let handler;
  const state={fetchCount:0,role:'admin',active:true,userId:'admin',keyAllowed:true,upstreamStatus:200,lastUrl:null};
  const client={auth:{getUser:async()=>({data:{user:state.userId ? {id:state.userId}:null},error:null})},
    from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:{role:state.role,status:state.active?'Ativo':'Inativo'}})})})}),
    rpc:async(name,args)=>({data:name==='verify_cartrack_sync_key'&&args.candidate==='fixture-key'&&state.keyAllowed})};
  vm.runInNewContext(source,{Deno:{env:{get:key=>key==='CARTRACK_USERNAME'?'test-user':key==='CARTRACK_PASSWORD'?'test-password':'fixture'},serve:fn=>handler=fn},createClient:()=>client,Request,Response,URLSearchParams,AbortSignal,Date,Number,JSON,btoa,fetch:async url=>{
    state.fetchCount++;state.lastUrl=url; mutate(state);
    const roster=url.includes('/vehicles?');
    return Response.json({data:roster?[{registration:'AA-00-AA'}]:[{trip_id:'synthetic-trip',registration:'AA-00-AA'}],meta:{last_page:1,current_page:1,total:1},links:state.links},{status:state.upstreamStatus});
  }});
  return {state, call:(body={},headers={Authorization:'Bearer fixture'})=>handler(new Request('https://example.test',{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)}))};
}
test('anonymous/driver rejection, date validation, UTC format, privacy and upstream failure',async()=>{
 const {state,call}=fixture();
 assert.equal((await call({},{})).status,401);assert.equal(state.fetchCount,0);
 state.role='driver';assert.equal((await call()).status,403);assert.equal(state.fetchCount,0);
 state.role='admin';assert.equal((await call({start:'invalid'})).status,400);assert.equal(state.fetchCount,0);
 assert.equal((await call({start:'2026-01-01T00:00:00Z',end:'2026-03-01T00:00:00Z'})).status,400);
 const result=await call({start:'2026-11-09T00:00:00Z',end:'2026-11-10T00:00:00Z',page:2});assert.equal(result.status,200);const url=new URL(state.lastUrl);assert.equal(url.searchParams.get('page'),'2');assert.equal(url.searchParams.get('start_timestamp'),'2026-11-09 00:00:00');assert.equal(url.searchParams.get('incl_private'),'false');assert.equal((await result.json()).success,true);
 state.upstreamStatus=403;assert.equal((await call()).status,502);
});
test('revocation during trips or roster lookup prevents disclosure',async()=>{
 for(const [headers,change,status] of [
   [{Authorization:'Bearer fixture'},s=>s.active=false,403],
   [{Authorization:'Bearer fixture'},s=>s.role='driver',403],
   [{Authorization:'Bearer fixture'},s=>s.userId=null,401],
   [{Authorization:'Bearer fixture'},s=>s.userId='other',401],
   [{'x-cartrack-sync-key':'fixture-key'},s=>s.keyAllowed=false,403]
 ]) for(const at of [1,2]){
   const {state,call}=fixture(s=>{if(s.fetchCount===at)change(s)});
   const response=await call({includeVehicleRoster:true},headers);
   assert.equal(response.status,status);
   const body=await response.json();
   assert.equal(body.success,false);assert.equal(body.trips,undefined);assert.equal(body.registeredPlates,undefined);
   assert.equal(state.fetchCount,at);
 }
});
test('authorized history and roster still return results',async()=>{
 for(const headers of [{Authorization:'Bearer fixture'},{'x-cartrack-sync-key':'fixture-key'}]){
   const {call}=fixture();
   const result=await call({includeVehicleRoster:true},headers);
   assert.equal(result.status,200);
   assert.equal(result.headers.get("cache-control"),"private, no-store");
   const body=await result.json();
   assert.equal(body.trips[0].id,'synthetic-trip');
   assert.deepEqual(body.registeredPlates,['AA00AA']);
 }
});

test('continuation indication is propagated without exposing the upstream link', async()=>{
 const {state,call}=fixture();
 state.links={next:'https://fixture.invalid/private-path'};
 const result=await call();
 const body=await result.json();
 assert.equal(body.hasNextPage,true);
 assert.doesNotMatch(JSON.stringify(body),/private-path/);
});

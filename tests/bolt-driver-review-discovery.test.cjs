const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {stripTypeScriptTypes}=require('node:module');
const base='../supabase/functions/bolt-sync/';
const code=stripTypeScriptTypes(fs.readFileSync(require.resolve(base+'handler.ts'),'utf8').replace(/^import .*;$/gm,'').replace('export async function','async function'));
function fixture({enabled=true,dbEnabled=true,company=9360,status='Ativo',revoke=false,rows=[{uuid:'synthetic',first_name:'Test',email:'synthetic@example.test',phone:'912000003'}]}={}){
 const calls=[];let checks=0;
 const admin={
  auth:{getUser:async()=>({data:{user:{id:'fixture-admin'}}})},
  from(table){assert.equal(table,'profiles');return {select(){return this},eq(){return this},maybeSingle:async()=>({data:{role:'admin',status:revoke&&++checks>1?'Inativo':status}})}},
  rpc:async(name,args)=>{if(name==='s2t_driver_review_discovery_enabled')return {data:dbEnabled};calls.push(['rpc',name,JSON.parse(JSON.stringify(args))]);return {data:{rosterCount:rows.length,queuedCount:rows.length,unchangedCount:0,unexpected:'never returned'}}}
 };
 const handle=vm.runInNewContext(code+'\nhandleFleetSync',{...require(base+'bolt-v2.ts'),...require(base+'catalogue-gap.ts'),...require(base+'cross-platform.ts'),...require(base+'normalization.ts'),Deno:{env:{get:k=>k==='BOLT_REVIEW_DISCOVERY_ENABLED'?String(enabled):'fixture'}},createClient:()=>admin,fetch:async url=>{
   const name=new URL(url).pathname.split('/').pop();calls.push(name);
   return Response.json({token:{access_token:'fixture'},getCompanies:{code:0,data:{companies:[{company_id:company}]}},getDrivers:{code:0,data:{drivers:rows}}}[name]);
 },Response,URLSearchParams,setTimeout:fn=>fn(),console,TextEncoder});
 const request=(body,preview=false,discover=true)=>handle(new Request('https://fleet.invalid',{method:'POST',headers:{Authorization:'Bearer fixture'},body:JSON.stringify(body)}),preview,discover);
 return {calls,request};
}
test('queue endpoint is gated, separate, verifies company and fresh admin, returns counts only',async()=>{
 for(const [opts,body,preview,discovery,status,expect] of [
  [{enabled:false},{discover:true},false,true,409,[]],
  [{dbEnabled:false},{discover:true},false,true,409,[]],
  [{status:'Inativo'},{discover:true},false,true,403,[]],
  [{},{discover:true,other:true},false,true,400,[]],
  [{},{discover:true},true,false,400,[]],
  [{},{discover:true},false,false,400,[]],
  [{company:12},{discover:true},false,true,409,['token','getCompanies']],
  [{revoke:true},{discover:true},false,true,403,['token','getCompanies','getDrivers']],
  [{rows:[]},{discover:true},false,true,502,['token','getCompanies','getDrivers']]
 ]){
  const x=fixture(opts);const r=await x.request(body,preview,discovery);assert.equal(r.status,status);assert.deepEqual(x.calls,expect);
 }
 const x=fixture();const r=await x.request({discover:true});
 assert.equal(r.status,200);assert.deepEqual(await r.json(),{ok:true,mode:'driver_review_discovery',source:'bolt',rosterCount:1,queuedCount:1,unchangedCount:0,canonicalWritesPerformed:false});
 assert.deepEqual(x.calls.slice(0,3),['token','getCompanies','getDrivers']);
 assert.equal(x.calls[3][1],'s2t_queue_driver_identity_reviews');
 assert.equal(x.calls[3][2].p_actor_id,'fixture-admin');
 assert.equal(x.calls[3][2].p_roster[0].external_id,'synthetic');
});

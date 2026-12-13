const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),{stripTypeScriptTypes}=require('node:module');
const source=stripTypeScriptTypes(fs.readFileSync('supabase/functions/bolt-online-read/index.ts','utf8').replace(/^import .*;\n/gm,''));
let handler,role='admin',status='Ativo',code=0,tokenFailure=false,tokenHttp=200,calls=[],revokeAt='',identity='fixture',authError=false,profileError=false;
const client={auth:{getUser:async()=>({data:{user:{id:identity}},error:authError?{message:'revoked'}:null})},from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:{role,status},error:profileError?{message:'failed'}:null})})})})};
vm.runInNewContext(source,{Deno:{env:{get:()=> 'fixture-server-secret'},serve:fn=>handler=fn},createClient:()=>client,Request,Response,URLSearchParams,AbortSignal,Date,Number,JSON,fetch:async(url,options)=>{calls.push({url,options});if(revokeAt && ((revokeAt.startsWith('token')&&url.includes('oidc'))||(revokeAt.startsWith('data')&&!url.includes('oidc')))){if(revokeAt.endsWith('identity'))identity='other';else if(revokeAt.endsWith('auth'))authError=true;else if(revokeAt.endsWith('profile'))profileError=true;else if(revokeAt.endsWith('role'))role='driver';else status='Inativo';}return new Response(JSON.stringify(url.includes('oidc')?(tokenFailure?(tokenFailure==='unexpected'?{}:{error:'invalid_client',error_description:'fixture-server-secret'}):{access_token:'fixture-bolt-token'}):{code,data:{drivers:[{uuid:'driver',first_name:'Example',last_name:'Driver',email:'private@example.test',phone:'private',current_location:{lat:1,lng:2},vehicle:{uuid:'vehicle',registration_number:'AA-00-AA'},current_state:{code:'waiting',changed_at:'2026-11-10T08:00:00Z'},current_order:{private:'not returned'}}]}}),{status:url.includes('oidc')?tokenHttp:200});}});
const req=(auth=true,body={company_id:999})=>new Request('https://example.test',{method:'POST',headers:auth?{Authorization:'Bearer fixture'}:{},body:JSON.stringify(body)});
(async()=>{
 assert.equal((await handler(req(false))).status,401);assert.equal(calls.length,0);
 role='driver';assert.equal((await handler(req())).status,403);assert.equal(calls.length,0);
 role='admin';status='Inativo';assert.equal((await handler(req())).status,403);assert.equal(calls.length,0);
 status='Ativo';let check=await (await handler(req(true,{mode:'configuration',expectedClientIdSuffix:'secret'}))).json();assert.equal(check.configuration.clientIdSuffixMatches,true);assert.equal(calls.length,0);assert(!JSON.stringify(check).includes('fixture-server-secret'));check=await (await handler(req(true,{mode:'configuration',expectedClientIdSuffix:'zzzzzz'}))).json();assert.equal(check.configuration.clientIdSuffixMatches,false);assert.equal(calls.length,0);assert.equal((await handler(req(true,{mode:'configuration',expectedClientIdSuffix:'bad'}))).status,400);
 let response=await handler(req()),data=await response.json();assert.equal(data.ok,true);assert.equal(data.drivers[0].plate,'AA-00-AA');assert.equal(data.drivers[0].stateChangedAt,'2026-11-10T08:00:00.000Z');assert.equal(JSON.parse(calls[1].options.body).company_id,9360);assert(calls[1].url.endsWith('/fleet-integration-gateway-v2/fleetIntegration/v2/getOnlineDrivers'));assert(!JSON.stringify(data).includes('private'));assert(!JSON.stringify(data).includes('fixture-server-secret'));assert(!JSON.stringify(data).includes('fixture-bolt-token'));assert(!('usageStartedAt' in data.drivers[0]));
 tokenFailure=true;data=await (await handler(req())).json();assert.equal(data.code,'invalid_client');assert(!JSON.stringify(data).includes('fixture-server-secret'));tokenFailure='unexpected';tokenHttp=500;data=await (await handler(req())).json();assert.equal(data.code,'BOLT_TOKEN_FAILED_HTTP_500');assert(!('drivers' in data));tokenFailure=false;tokenHttp=200;
 code=498813;data=await (await handler(req())).json();assert.equal(data.ok,false);assert.equal(data.code,498813);assert(!('drivers' in data));
 code=0;
 for(const mode of ['online','rides']) for(const phase of ['token','data']) for(const reason of ['inactive','identity','auth','profile','role']){
  revokeAt=phase+'-'+reason; status='Ativo'; role='admin'; identity='fixture'; authError=false; profileError=false; calls=[];
  const denied=await handler(req(true,mode==='rides'?{mode:'rides',start:'2026-11-10T00:00:00Z',end:'2026-11-11T00:00:00Z'}:{}));const result=await denied.json();
  assert.ok([401,403].includes(denied.status),revokeAt);
  assert.equal(result.ok,false);assert.ok(!('drivers' in result));assert.ok(!('rides' in result));
  assert.equal(calls.length,phase==='token'?1:2);
  assert.equal(denied.headers.get('Cache-Control'),'private, no-store');
 }
 revokeAt='';status='Ativo';role='admin';identity='fixture';authError=false;profileError=false;
 console.log('PASS anonymous/driver/inactive-admin rejection, fixed company/v2 endpoint, whitelisted data only, no inferred vehicle-change time and HTTP-200 API errors.');
})().catch(e=>{console.error(e);process.exitCode=1});

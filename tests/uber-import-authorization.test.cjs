const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const {stripTypeScriptTypes}=require('node:module'),{webcrypto}=require('node:crypto');
const code=stripTypeScriptTypes(fs.readFileSync('supabase/functions/uber-report-import/index.ts','utf8').replace(/^import .*;\n/gm,''));
let handler,calls,logs,bodyReads,profile,authValid,profileFailure,writeFailure,lateFailure,authChecks,profileChecks,existingTrips,preflightOverride;
const fixtureUser='00000000-0000-4000-8000-000000000001';
const sourceCsv='UUID do motorista,Nome do motorista,Estado,E-mail do motorista\ndriver-uuid,Private Person,ACTIVE,private@example.test';
function reset(){calls=[];logs=[];bodyReads=0;profile={role:'admin',status:'Ativo'};authValid=true;profileFailure=false;writeFailure=false;lateFailure=null;authChecks=0;profileChecks=0;existingTrips=[];preflightOverride=undefined;}
const fetch=async(url,options={})=>{
 calls.push({url,method:options.method||'GET',body:options.body});
 if(url.endsWith('/auth/v1/user')){
  authChecks++;
  assert.equal(options.headers.Authorization,'Bearer test-user');
  const late=authChecks>1;
  return new Response(JSON.stringify({id:late&&lateFailure==='identity'?'other-user':fixtureUser,user_metadata:{role:'admin'}}),{status:authValid&&!(late&&lateFailure==='session')?200:401});
 }
 if(url.includes('/profiles?')){
  profileChecks++;
  const late=profileChecks>1;
  const current=late&&lateFailure==='inactive'?{role:'admin',status:'Inativo'}:late&&lateFailure==='role'?{role:'driver',status:'Ativo'}:profile;
  return new Response(JSON.stringify(current?[current]:[]),{status:profileFailure||late&&lateFailure==='profile-error'?500:200});
 }
 if(url.includes('/drivers?')||url.includes('/vehicles?'))return new Response('[]');
 if(url.endsWith('/rpc/s2t_preflight_uber_trips')){
  if(preflightOverride!==undefined)return new Response(JSON.stringify(preflightOverride));
  const trips=JSON.parse(options.body).p_trips;
  const normalizePlate=x=>String(x||'').toUpperCase().replace(/[^A-Z0-9]/g,'');
  const matches=trips.flatMap(t=>existingTrips.filter(e=>e.source_trip_id===t.source_trip_id).map(e=>[t,e]));
  const conflicts=matches.filter(([t,e])=>['platform_driver_uuid','platform_vehicle_uuid','driver_id','vehicle_id'].some(k=>t[k]&&e[k]&&t[k]!==e[k])||(normalizePlate(t.vehicle_plate)&&normalizePlate(e.vehicle_plate)&&normalizePlate(t.vehicle_plate)!==normalizePlate(e.vehicle_plate)));
  return new Response(JSON.stringify({alreadyImported:matches.length,historicalConflicts:conflicts.length}));
 }
 if(url.endsWith('/rpc/s2t_import_uber_trips'))return new Response(writeFailure?'UBER_TRIP_IDENTITY_CONFLICT':String(JSON.parse(options.body).p_trips.length),{status:writeFailure?400:200});
 if(url.includes('/rpc/'))return new Response(writeFailure?'failure':'{}',{status:writeFailure?500:200});
 throw Error('Unexpected network access: '+url);
};
const statusHelpers = require('../supabase/functions/uber-report-import/status-import-helpers.ts');
vm.runInNewContext(code,{...statusHelpers,Deno:{env:{get:()=> 'test-only'},serve:fn=>handler=fn},fetch,Request,Response,Headers,URL,Date,TextEncoder,Uint8Array,crypto:webcrypto,console:{info:s=>logs.push(JSON.parse(s)),error(){}},Number,Array,JSON,Map,Set});
const request=(query='type=status',method='POST',bearer=true,csv=sourceCsv)=>({method,url:'https://fixture.test/?'+query,headers:new Headers(bearer?{Authorization:'Bearer test-user'}:{}),text:async()=>{bodyReads++;return csv}});
const writes=()=>calls.filter(c=>c.method==='POST'&&!c.url.endsWith('/rpc/s2t_preflight_uber_trips'));
(async()=>{
 reset();assert.equal((await handler(request('', 'OPTIONS',false))).status,204);assert.equal(calls.length,0);
 reset();assert.equal((await handler(request('', 'GET'))).status,405);assert.equal(calls.length,0);
 reset();assert.equal((await handler(request('type=status','POST',false))).status,401);assert.equal(calls.length,0);
 reset();authValid=false;assert.equal((await handler(request())).status,401);assert.equal(bodyReads,0);
 for(const rejected of [{role:'driver',status:'Ativo'},{role:'admin',status:'Inativo'},null]){
  reset();profile=rejected;const response=await handler(request());assert.equal(response.status,403);assert.equal(bodyReads,0);assert.equal(writes().length,0);assert.equal(logs.length,0);
 }
 reset();profileFailure=true;assert.equal((await handler(request())).status,400);assert.equal(bodyReads,0);assert.equal(writes().length,0);
 for(const query of ['type=activity','type=activity&period_start=2026-02-30&period_end=2026-03-01','type=activity&period_start=2026-11-10&period_end=2026-11-09','type=activity&dry_run=true','type=status&dry_run=maybe']){
  reset();assert.equal((await handler(request(query))).status,400);assert.equal(writes().length,0);assert.equal(bodyReads,0);
 }
 reset();const preview=await (await handler(request('type=status&dry_run=true'))).json();assert.equal(preview.dry_run,true);assert.equal(writes().length,0);assert.equal(logs.length,0);
 reset();const success=await (await handler(request())).json();assert.equal(success.ok,true);assert.equal(writes().length,1);assert.equal(logs.length,2);
 assert.equal(logs[0].event,'platform_report_import_started');assert.equal(logs[1].event,'platform_report_import_succeeded');assert.equal(logs[1].received_rows,1);assert.equal(logs[1].coverage_verified,false);assert.equal(logs[1].actor_id,fixtureUser);assert.match(logs[1].source_sha256,/^[a-f0-9]{64}$/);
 assert.equal(logs[0].request_id,logs[1].request_id);for(const privateValue of ['Private Person','private@example.test','Bearer','test-only'])assert.ok(!JSON.stringify(logs).includes(privateValue));
 reset();writeFailure=true;assert.equal((await handler(request())).status,400);assert.equal(logs.at(-1).event,'platform_report_import_failed');assert.equal(logs.at(-1).coverage_verified,false);
 reset();assert.equal((await handler(request('type=status','POST',true,'"unclosed'))).status,400);assert.equal(writes().length,0);assert.equal(logs.at(-1).event,'platform_report_import_failed');
 const types=['status','activity','driver_time_distance','driver_quality','driver_payments','trip_activity','vehicle_performance','vehicle_time_distance'];
 const csvFor=type=>type==='trip_activity'?'UUID da viagem,UUID do motorista,Estado da viagem\n11111111-1111-4111-8111-111111111111,driver-uuid,completed':type.startsWith('vehicle_')?'UUID do veículo,Matrícula do veículo\nfixture-car,AA-00-AA':sourceCsv;
 const queryFor=type=>'type='+type+'&period_start=2026-11-09&period_end=2026-11-15';
 for(const type of types){
  reset();
  const valid=await handler(request(queryFor(type),'POST',true,csvFor(type)));
  assert.equal(valid.status,200,type);
  assert.equal(writes().length,1,type);
  assert.equal(authChecks,2,type);
  assert.equal(profileChecks,2,type);
  for(const [failure,status] of [['session',401],['identity',401],['inactive',403],['role',403],['profile-error',400]]){
   reset();lateFailure=failure;
   const denied=await handler(request(queryFor(type),'POST',true,csvFor(type)));
   assert.equal(denied.status,status,type+' '+failure);
   assert.equal(writes().length,0,type+' '+failure);
   assert.equal(logs.at(-1).event,'platform_report_import_failed');
  }
 }
 for(const type of ['status','trip_activity']){
  reset();
  const preview=await handler(request(queryFor(type)+'&dry_run=true','POST',true,csvFor(type)));
  assert.equal(preview.status,200);assert.equal(authChecks,2);assert.equal(writes().length,0);
  reset();lateFailure='inactive';
  const denied=await handler(request(queryFor(type)+'&dry_run=true','POST',true,csvFor(type)));
  assert.equal(denied.status,403);assert.equal(writes().length,0);
  assert.equal((await denied.json()).result,undefined);
 }
 const tripHeader='UUID da viagem,UUID do motorista,Nome próprio do motorista,Apelido do motorista,UUID do veículo,Matrícula,Estado da viagem,Hora do pedido de viagem,Hora de chegada da viagem,Distância da viagem';
 const tripId='11111111-1111-4111-8111-111111111111';
 const baseTrip=[tripId,'driver-a','Teste','Motorista','vehicle-a','AA-00-AA','completed','2026-11-10 09:00:00','2026-11-10 09:15:00','5.5'];
 const anotherTrip=['22222222-2222-4222-8222-222222222222',...baseTrip.slice(1)];
 const csvTrips=rows=>[tripHeader,...rows.map(row=>row.join(','))].join('\n');
 const queryTrip='type=trip_activity';
 for(const malformed of [null,{}, {alreadyImported:2,historicalConflicts:0},{alreadyImported:1,historicalConflicts:2},{alreadyImported:'1',historicalConflicts:0}]){
  reset();preflightOverride=malformed;
  const response=await handler(request(queryTrip,'POST',true,csvTrips([baseTrip])));
  assert.equal(response.status,400);assert.equal(writes().length,0);
  assert.match((await response.json()).error,/Resposta inválida/);
 }

 for(const dry of [true,false]){
  const row=baseTrip.slice();row[0]='legacy.ref(2026)';
  reset();existingTrips=[{source_trip_id:row[0],platform_driver_uuid:'different-driver'}];
  const response=await handler(request(queryTrip+(dry?'&dry_run=true':''),'POST',true,csvTrips([row])));
  assert.equal(response.status,400);assert.match((await response.json()).error,/atribuição histórica contraditória/);
  assert.equal(writes().length,0);
  const read=calls.find(c=>c.url.endsWith('/rpc/s2t_preflight_uber_trips'));
  assert.equal(JSON.parse(read.body).p_trips[0].source_trip_id,row[0]);
 }

 for(const dry of [true,false]){
  for(const conflict of [{platform_driver_uuid:'different-driver'},{platform_vehicle_uuid:'different-vehicle'},{vehicle_plate:'BB-11-BB'}]){
   reset();existingTrips=[{source_trip_id:tripId,...conflict}];
   const response=await handler(request(queryTrip+(dry?'&dry_run=true':''),'POST',true,csvTrips([baseTrip,anotherTrip])));
   assert.equal(response.status,400);
   const payload=await response.json();assert.match(payload.error,/1 referência.*atribuição histórica contraditória/);
   assert.ok(!payload.error.includes(tripId));assert.equal(writes().length,0);
  }
  reset();existingTrips=[{source_trip_id:tripId,platform_driver_uuid:'driver-a',vehicle_plate:'aa00aa'}];
  const response=await handler(request(queryTrip+(dry?'&dry_run=true':''),'POST',true,csvTrips([baseTrip])));
  assert.equal(response.status,200);assert.equal(writes().length,dry?0:1);
  assert.equal((await response.json()).result.alreadyImported,1);
 }

 reset();writeFailure=true;
 const historicalConflict=await handler(request(queryTrip,'POST',true,csvTrips([baseTrip,anotherTrip])));
 assert.equal(historicalConflict.status,400);
 assert.match((await historicalConflict.json()).error,/atribuição histórica contraditória/);
 assert.equal(logs.at(-1).event,'platform_report_import_failed');
 for(const noDates of [false,true]){
  const row=baseTrip.slice();if(noDates){row[7]='';row[8]='';}
  for(const dry of [false,true]){
   reset();const reply=await handler(request(queryTrip+(dry?'&dry_run=true':''),'POST',true,csvTrips([row,row,anotherTrip])));
   assert.equal(reply.status,200);const payload=await reply.json();
   assert.equal(payload.result.duplicateRowsInCsv,1);
   if(dry){assert.equal(payload.result.uniqueTrips,2);assert.equal(writes().length,0);}
   else{assert.ok(writes()[0].url.endsWith("/rpc/s2t_import_uber_trips"));assert.equal(payload.result.saved,2);assert.equal(JSON.parse(writes()[0].body).p_trips.length,2);}
  }
 }
 for(const [index,value] of [[1,'driver-b'],[2,'Diferente'],[4,'vehicle-b'],[5,'BB-11-BB'],[6,'cancelled'],[7,'2026-11-10 09:01:00'],[8,'2026-11-10 09:16:00'],[9,'6.0']]){
  const conflicting=baseTrip.slice();conflicting[index]=value;
  for(const rows of [[baseTrip,conflicting,anotherTrip],[conflicting,baseTrip,anotherTrip]]){
   for(const dry of [false,true]){
    reset();const reply=await handler(request(queryTrip+(dry?'&dry_run=true':''),'POST',true,csvTrips(rows)));
    assert.equal(reply.status,400,`field ${index}, preview ${dry}`);
    const payload=await reply.json();
    assert.match(payload.error,/1 referência.*dados contraditórios/);
    assert.ok(!payload.error.includes(tripId));assert.equal(writes().length,0);
    if(!dry)assert.equal(logs.at(-1).event,'platform_report_import_failed');
   }
  }
 }
 console.log('PASS Uber trip duplicates: equivalent rows deduplicated; conflicting driver, name, vehicle, plate, status, times and distance rejected in either order, preview and write');
 console.log('PASS reauthorization: eight report types and two previews, late session/identity/role/profile revocation, no writes');
 console.log('PASS Uber import: active-admin authorization before body/write, method/period guards, safe previews, trace hashes, failures and no asserted coverage or private CSV logs');
})().catch(e=>{console.error(e);process.exitCode=1});

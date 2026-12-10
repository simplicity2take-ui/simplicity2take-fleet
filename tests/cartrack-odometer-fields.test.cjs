const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const {stripTypeScriptTypes}=require('node:module');
const source=stripTypeScriptTypes(fs.readFileSync('supabase/functions/cartrack-history/index.ts','utf8').replace(/^import .*;\n/gm,''));
let handler, rosterPages, requestedPages = [];
const client={auth:{getUser:async()=>({data:{user:{id:'test'}}})},from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:{role:'admin',status:'Ativo'}})})})})};
vm.runInNewContext(source,{Deno:{env:{get:()=> 'fixture'},serve:fn=>handler=fn},createClient:()=>client,Request,Response,URLSearchParams,AbortSignal,Date,Number,JSON,btoa,fetch:async url=>{
  if (url.includes('/vehicles?')) {
    const page=Number(new URL(url).searchParams.get('page'));
    requestedPages.push(page);
    const payload=rosterPages?.[page-1];
    return payload ? new Response(JSON.stringify(payload)) : new Response(null,{status:503});
  }
  return new Response(JSON.stringify({data:[{trip_id:1,registration:'AA-00-AA',start_odometer:123456000,end_odometer:123789500,start_coordinates:{latitude:1,longitude:2},start_location:'PRIVATE ADDRESS'},{trip_id:2,registration:'BB-00-BB',start_odometer:null,end_odometer:-1},{trip_id:3,registration:'CC-00-CC',start_odometer:'123',end_odometer:false},{trip_id:4,registration:{invalid:true}},{trip_id:5,registration:123}],meta:{last_page:1}}));}});
(async()=>{
 const response=await handler(new Request('https://example.test',{method:'POST',headers:{Authorization:'Bearer fixture','Content-Type':'application/json'},body:JSON.stringify({start:'2026-11-09T00:00:00Z',end:'2026-11-10T00:00:00Z'})}));
 const result=await response.json();assert.equal(result.trips[0].startOdometerKm,123456);assert.equal(result.trips[0].endOdometerKm,123789.5);
 for(const trip of result.trips.slice(1)){assert.equal(trip.startOdometerKm,null);assert.equal(trip.endOdometerKm,null);}
 assert.ok(!JSON.stringify(result).includes('PRIVATE ADDRESS'));assert.ok(!JSON.stringify(result).includes('latitude'));
 assert.deepEqual(result.trips.slice(3).map(trip=>trip.registration),['','']);
 assert.deepEqual(requestedPages,[]);
 const mileage = require('../shift-mileage.js').mileage;
 const missingTelemetry = (plate,roster) => {
   const event={vehicle_plate:plate};
   const shift={flags:[],entry:{...event,registered_at:'2026-11-09T08:00:00Z',declared_odometer_km:10},
     exit:{...event,registered_at:'2026-11-09T10:00:00Z',declared_odometer_km:35}};
   return mileage(shift,[],false,roster).distance;
 };
 const page = (current,last,total,registrations) => ({
   meta:{current_page:current,last_page:last,total},data:registrations.map(registration=>({registration}))
 });
 const first=page(1,2,2,['AA-00-AA']), second=page(2,2,2,['BB 11 BB']);
 for (const [pages,expected,requests] of [
   [[page(1,1,1,['AA-00-AA'])],['AA00AA'],[1]],
   [[first,second],['AA00AA','BB11BB'],[1,2]],
   [[page('1','1','0',[])],[],[1]],
   [[first],null,[1,2]],
   [[first,page(2,2,2,['aa00aa'])],null,[1,2]],
   [[first,page(2,2,2,['---'])],null,[1,2]],
   [[first,page(1,2,2,['BB11BB'])],null,[1,2]],
   [[first,page(2,2,3,['BB11BB'])],null,[1,2]],
   [[first,page(2,3,2,['BB11BB'])],null,[1,2]],
   [[page(1,2,2,[])],null,[1]],
   [[page(1,1,2,['AA00AA'])],null,[1]],
   [[page(1,11,11,['AA00AA'])],null,[1]],
   [[{...page(1,1,1,['AA00AA']),links:{next:'https://fixture.invalid/page2'}}],null,[1]],
   [[{...page(1,1,1,['AA00AA']),meta:{current_page:1,last_page:1,total:1,next_page_url:'https://fixture.invalid/page2'}}],null,[1]],
   [[{...first,data:[{registration:'AA00AA',vehicle_id:7}]},{...second,data:[{registration:'BB11BB',vehicle_id:'7'}]}],null,[1,2]],
   [[{...page(1,1,1,['AA00AA']),data:[{registration:'AA00AA',vehicle_id:{}}]}],null,[1]],
   [[{...first,data:[{registration:'AA00AA',vehicle_id:7}]},{...second,data:[{registration:'BB11BB',vehicle_id:'8'}]}],['AA00AA','BB11BB'],[1,2]],
   [[{data:[],meta:{}}],null,[1]]
 ]) {
   rosterPages=pages;
   requestedPages=[];
   const check=await handler(new Request('https://example.test',{method:'POST',headers:{Authorization:'Bearer fixture'},
     body:JSON.stringify({includeVehicleRoster:true})}));
   const payload=await check.json();
   assert.deepEqual(payload.registeredPlates,expected);
   assert.deepEqual(requestedPages,requests);
   assert.equal(missingTelemetry('CC-22-CC',payload.registeredPlates),expected ? 25 : null);
   if (expected?.includes('BB11BB')) assert.equal(missingTelemetry('BB-11-BB',payload.registeredPlates),null);
   assert.equal(payload.trips[0].startOdometerKm,123456);
 }
 console.log('PASS confirmed meter-to-km conversion, invalid/missing-value handling and response allowlist without positions or addresses');
})().catch(error=>{console.error(error);process.exitCode=1});

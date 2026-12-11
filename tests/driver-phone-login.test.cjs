const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const {stripTypeScriptTypes}=require('node:module');
(async()=>{
 const baseline={id:'driver-id',profile_id:'profile-id',phone:'+351912345678',email:'driver@example.test',status:'Ativo'};
 let handler,emails=[],rows=[{...baseline}],profile={role:'driver',status:'Ativo'},authUser='profile-id',mutateAfterAuth=null,profileError=false,driverError=false;
 const context={Request,Response,console,Deno:{serve:fn=>handler=fn,env:{get:()=> 'test'}},createClient:()=>({from:table=>({select:()=>({eq:()=>table==='drivers'?Promise.resolve({data:rows.filter(r=>r.status==='Ativo').map(r=>({...r})),error:driverError?{}:null}):{maybeSingle:async()=>({data:profile,error:profileError?{}:null})}})})}),fetch:async(url,options)=>{emails.push(JSON.parse(options.body).email);if(mutateAfterAuth)mutateAfterAuth();return new Response(JSON.stringify({access_token:'test-token',refresh_token:'test-refresh',user:{id:authUser}}));}};
 vm.createContext(context);
 const s=fs.readFileSync(require('node:path').join(__dirname,'../supabase/functions/driver-login/index.ts'),'utf8').replace(/^import .*;\n/,'');
 vm.runInContext(stripTypeScriptTypes(s),context);
 const request=phone=>handler(new Request('https://example.test',{method:'POST',body:JSON.stringify({phone,password:'synthetic'})}));
 for(const phone of ['912345678','+351912345678','00351912345678','351912345678','912 345 678']){
  const r=await request(phone);assert.equal(r.status,200);assert.equal((await r.json()).access_token,'test-token');
 }
 assert.deepEqual(emails,Array(5).fill('driver@example.test'));
 rows=[{...baseline},{...baseline,id:'other',profile_id:'other-profile',email:'two@example.test'}];emails=[];
 let r=await request('912345678');assert.equal(r.status,401);assert.equal(emails.length,0);
 assert.equal(context.normalizePhone('+447123456789'),'+447123456789');
 assert.equal(context.normalizePhone('00447123456789'),'+447123456789');
 const reset=()=>{rows=[{...baseline}];profile={role:'driver',status:'Ativo'};authUser='profile-id';mutateAfterAuth=null;profileError=false;driverError=false;emails=[];};
 const denied=async()=>{const r=await request('912345678');const body=await r.json();assert.equal(r.status,401);assert.equal(body.ok,false);assert.ok(!('access_token' in body));assert.ok(!('refresh_token' in body));assert.equal(r.headers.get('Cache-Control'),'private, no-store');};
 for(const scenario of [
  ()=>profile.status='Inativo',
  ()=>profile.role='admin',
  ()=>profile.status=null,
  ()=>profile=null,
  ()=>profileError=true,
  ()=>rows[0].profile_id=null,
 ]){reset();scenario();await denied();assert.equal(emails.length,0);}
 for(const scenario of [
  ()=>profile.status='Inativo',
  ()=>profile.role='admin',
  ()=>profileError=true,
  ()=>driverError=true,
  ()=>rows[0].status='Inativo',
  ()=>rows[0].phone='+351900000000',
  ()=>rows[0].email='changed@example.test',
  ()=>rows[0].profile_id='changed',
  ()=>rows.push({...baseline,id:'duplicate'}),
 ]){reset();mutateAfterAuth=scenario;await denied();assert.equal(emails.length,1);}
 reset();authUser='other-profile';await denied();assert.equal(emails.length,1);
 reset();r=await request('912345678');assert.equal(r.status,200);assert.equal(r.headers.get('Cache-Control'),'private, no-store');
 console.log('PASS: phone normalization, duplicate denial, active driver identity, and revocation during password authentication.');
})().catch(e=>{console.error(e);process.exitCode=1});

const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const {stripTypeScriptTypes}=require('node:module');
const code=stripTypeScriptTypes(fs.readFileSync('supabase/functions/admin-create-driver/index.ts','utf8').replace(/^import .*;\r?\n/gm,''));
function fixture(overrides={}){
 const s={caller:{id:'admin-fixture'},profile:{role:'admin',status:'Ativo'},duplicate:null,lookupError:false,authCreated:false,createdProfile:null,createdDriver:null,events:[],...overrides};let handler;
 function query(table){
  const filters={};let op='select',payload;
  const q={select(){return q},eq(k,v){filters[k]=v;return q},limit(){return q},insert(v){op='insert';payload=v;return q},delete(){op='delete';return q},async single(){return result()},async maybeSingle(){return result()},then(a,b){return Promise.resolve(result()).then(a,b)}};
  function result(){
   if(table==='profiles'){
    if(op==='insert'){s.events.push('profile-create');s.createdProfile=payload;s.afterProfile?.(s);return {error:null};}
    if(op==='delete'){s.events.push('profile-delete');s.createdProfile=null;return {error:null};}
    return {data:s.profile,error:null};
   }
   if(table==='drivers'){
    if(op==='insert'){s.events.push('driver-create');s.createdDriver={...payload,id:'new-driver'};return s.loseDriverResponse?{error:{message:'PRIVATE ERROR'},data:null}:{data:s.createdDriver,error:null};}
    if('profile_id' in filters)return {data:s.createdDriver?[{id:s.createdDriver.id}]:[],error:null};
    s.afterLookup?.(s);
    return {data:s.duplicate,error:s.lookupError?{message:'PRIVATE ERROR'}:null};
   }
   throw Error('Unexpected table');
  }
  return q;
 }
 const client={auth:{getUser:async()=>({data:{user:s.caller},error:null}),admin:{
  createUser:async()=>{s.events.push('auth-create');s.authCreated=true;s.afterCreate?.(s);return {data:{user:{id:'new-profile'}},error:null}},
  deleteUser:async id=>{assert.equal(id,'new-profile');s.events.push('auth-delete');s.authCreated=false;return {error:null}}
 }},from:query};
 vm.runInNewContext(code,{createClient:()=>client,isActiveInternalAdmin:p=>p?.role==='admin'&&p.status==='Ativo',Deno:{serve:fn=>handler=fn,env:{get:()=> 'fixture'}},Request,Response,Headers,console:{error(){}}});
 const request=body=>handler(new Request('https://fixture.invalid/create',{method:'POST',headers:{Authorization:'Bearer synthetic-token'},body:JSON.stringify({fullName:'Motorista de ensaio',email:'new@example.test',phone:'',password:'synthetic-password',status:'Ativo',...body})}));
 return {s,request};
}
test('duplicate lookup failures and invalid driver statuses prevent account creation',async()=>{
 let f=fixture({lookupError:true});let r=await f.request();assert.equal(r.status,500);assert.deepEqual(f.s.events,[]);assert.doesNotMatch(await r.text(),/PRIVATE ERROR/);
 f=fixture();r=await f.request({status:'admin'});assert.equal(r.status,400);assert.deepEqual(f.s.events,[]);
 f=fixture({duplicate:{id:'already-existing'}});r=await f.request();assert.equal(r.status,409);assert.deepEqual(f.s.events,[]);
});
test('revocation during a lookup cannot initiate account creation',async()=>{
 for(const mutate of [s=>{s.caller=null},s=>{s.caller={id:'other'}},s=>{s.profile.status='Inativo'},s=>{s.profile.role='driver'}]){
  const f=fixture({afterLookup:mutate});const r=await f.request();assert.ok([401,403].includes(r.status));assert.deepEqual(f.s.events,[]);
 }
});
test('revocation after Auth or profile creation prevents creation of driver and cleans up only the new access',async()=>{
 for(const phase of ['afterCreate','afterProfile']){
  const f=fixture({[phase]:s=>{s.profile.status='Inativo'}});const r=await f.request();assert.equal(r.status,403);assert.equal(f.s.authCreated,false);assert.equal(f.s.createdProfile,null);assert.equal(f.s.createdDriver,null);assert.ok(!f.s.events.includes('driver-create'));
 }
});
test('an uncertain driver insert must not delete previously created credentials',async()=>{
 const f=fixture({loseDriverResponse:true});const r=await f.request();assert.equal(r.status,409);assert.ok(f.s.authCreated);assert.equal(f.s.createdDriver.profile_id,'new-profile');assert.equal(f.s.createdProfile.role,'driver');assert.ok(!f.s.events.includes('auth-delete'));assert.doesNotMatch(await r.text(),/PRIVATE ERROR/);
});
test('authorized creation preserves requested administrative status and safe response',async()=>{
 const f=fixture();const r=await f.request({status:'Inativo'});assert.equal(r.status,200);assert.equal(f.s.createdProfile.status,'Inativo');assert.equal(f.s.createdDriver.status,'Inativo');assert.equal(r.headers.get('cache-control'),'private, no-store');assert.deepEqual(f.s.events,['auth-create','profile-create','driver-create']);
});

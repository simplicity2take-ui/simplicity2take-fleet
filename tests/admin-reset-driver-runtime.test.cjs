const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {stripTypeScriptTypes}=require('node:module');

const source=fs.readFileSync('supabase/functions/admin-reset-driver-password/index.ts','utf8');
const allowedEmail=source.match(/const adminEmails = new Set\(\["([^"]+)"\]\)/)?.[1];
assert.ok(allowedEmail,'Read configured account allowlist without duplicating it in fixtures');
const code=stripTypeScriptTypes(source.replace(/^import .*;\r?\n/gm,''));
const initialDriver={id:'driver-1',profile_id:'driver-profile',email:'driver@example.test',phone:'',full_name:'Motorista de ensaio',status:'Ativo'};
function fixture(overrides={}){
 const state={caller:{id:'admin-1',email:allowedEmail},callerProfile:{role:'admin',status:'Ativo'},driver:{...initialDriver},targetProfile:{role:'driver',status:'Ativo'},links:null,createdProfile:null,createdUser:false,events:[],reads:0,authReads:0,...overrides};
 let handler;
 function query(table){
  const filters={};let kind='select',payload;
  const q={
   select(){return q;},eq(k,v){filters[k]=v;return q;},is(k,v){filters[k]=v;return q;},limit(){return q;},
   upsert(v){kind='upsert';payload=v;return q;},
   update(v){kind='update';payload=v;return q;},
   delete(){kind='delete';return q;},
   async single(){return result();},async maybeSingle(){return result();},
   then(resolve,reject){return Promise.resolve(result()).then(resolve,reject);}
  };
  function result(){
   if(table==='profiles'){
    if(kind==='upsert'){state.events.push('profile-upsert');state.createdProfile=payload;state.afterProfile?.(state);return {data:null,error:null};}
    if(kind==='delete'){state.events.push('profile-delete');state.createdProfile=null;return {data:null,error:null};}
    if(filters.id==='admin-1')return {data:state.callerProfile,error:null};
    if(filters.id==='new-profile')return {data:state.createdProfile,error:null};
    return {data:state.targetProfile,error:null};
   }
   if(table==='drivers'){
    if(kind==='update'){
     state.events.push('driver-update');
     if(Object.entries(filters).some(([k,v])=>state.driver?.[k]!==v))return {data:null,error:null};
     state.driver={...state.driver,...payload};
     if(state.loseLinkResponse)return {data:null,error:{message:'private details'}};
     return {data:{id:state.driver.id,profile_id:state.driver.profile_id},error:null};
    }
    if('profile_id' in filters){
     const links=state.links??(state.driver?.profile_id===filters.profile_id?[{id:state.driver.id}]:[]);
     return {data:links,error:null};
    }
    const snapshot=state.driver?{...state.driver}:null;
    state.reads++;state.afterDriverRead?.(state);
    return {data:snapshot,error:null};
   }
   throw Error('Unexpected table');
  }
  return q;
 }
 const client={auth:{
  getUser:async token=>{assert.equal(token,'synthetic-token');state.authReads++;state.beforeAuthRead?.(state);return {data:{user:state.caller},error:null};},
  admin:{
   createUser:async ()=>{state.events.push('auth-create');state.createdUser=true;state.afterAuthCreate?.(state);return {data:{user:{id:'new-profile'}},error:null};},
   updateUserById:async(id,value)=>{state.events.push('password-update:'+id);assert.equal(value.password,'synthetic-password');return {error:null};},
   deleteUser:async id=>{assert.equal(id,'new-profile');state.events.push('auth-delete');state.createdUser=false;return {error:null};}
  }
 },from:query};
 vm.runInNewContext(code,{createClient:()=>client,isActiveInternalAdmin:p=>p?.role==='admin'&&p.status==='Ativo',Deno:{serve:fn=>handler=fn,env:{get:()=> 'fixture'}},Request,Response,Headers,console:{error(){}}});
 const request=()=>handler(new Request('https://fixture.invalid/reset',{method:'POST',headers:{Authorization:'Bearer synthetic-token'},body:JSON.stringify({driverId:'driver-1',password:'synthetic-password'})}));
 return {state,request};
}
test('password reset denies a role other than driver before changing any password',async()=>{
 for(const profile of [{role:'admin',status:'Ativo'},{role:'unknown',status:'Ativo'},null]){
  const f=fixture({targetProfile:profile});const r=await f.request();assert.equal(r.status,409);
  assert.deepEqual(f.state.events,[]);assert.equal(r.headers.get('cache-control'),'private, no-store');
 }
});
test('duplicate driver bindings are not eligible for password reset',async()=>{
 const f=fixture({links:[{id:'driver-1'},{id:'driver-2'}]});const r=await f.request();assert.equal(r.status,409);assert.deepEqual(f.state.events,[]);
});
test('revocation after reading the driver prevents privileged password update',async()=>{
 for(const mutate of [s=>{s.caller=null},s=>{s.caller={...s.caller,id:'different-actor'}},s=>{s.callerProfile.status='Inativo'},s=>{s.callerProfile.role='driver'},s=>{s.caller={...s.caller,email:'other@example.test'}}]){
  const f=fixture({afterDriverRead:mutate});const r=await f.request();assert.ok([401,403].includes(r.status));assert.deepEqual(f.state.events,[]);
 }
});
test('an existing confirmed driver account can reset without changing profile or driver state',async()=>{
 const f=fixture({driver:{...initialDriver,status:'Inativo'},targetProfile:{role:'driver',status:'Inativo'}});
 const r=await f.request();assert.equal(r.status,200);assert.deepEqual(f.state.events,['password-update:driver-profile']);assert.equal(f.state.driver.status,'Inativo');
});
test('revocation after creating Auth or profile prevents linking and compensates only the new account',async()=>{
 for(const phase of ['afterAuthCreate','afterProfile']){
  const f=fixture({driver:{...initialDriver,profile_id:null},[phase]:s=>{s.callerProfile.status='Inativo'}});
  const r=await f.request();assert.equal(r.status,403);assert.equal(f.state.driver.profile_id,null);assert.equal(f.state.createdUser,false);assert.equal(f.state.createdProfile,null);
  assert.equal(f.state.events.includes('driver-update'),false);assert.ok(f.state.events.includes('auth-delete'));
 }
});
test('creation of access preserves an inactive driver and does not overwrite a concurrent link',async()=>{
 let f=fixture({driver:{...initialDriver,profile_id:null,status:'Inativo'}});let r=await f.request();assert.equal(r.status,200);assert.equal(f.state.driver.status,'Inativo');assert.equal(f.state.createdProfile.status,'Inativo');
 f=fixture({driver:{...initialDriver,profile_id:null},afterProfile:s=>{s.driver.profile_id='concurrent-profile'}});r=await f.request();assert.equal(r.status,409);assert.equal(f.state.driver.profile_id,'concurrent-profile');assert.equal(f.state.createdUser,false);
});
test('lost link response must not delete a successfully linked account',async()=>{
 const f=fixture({driver:{...initialDriver,profile_id:null},loseLinkResponse:true});const r=await f.request();assert.equal(r.status,409);assert.equal(f.state.driver.profile_id,'new-profile');assert.equal(f.state.createdUser,true);assert.equal(f.state.createdProfile.role,'driver');assert.equal(f.state.events.includes('auth-delete'),false);
});


test('a target role changed during the last driver read cannot be reset',async()=>{
 const f=fixture({afterDriverRead:s=>{if(s.reads===2)s.targetProfile={role:'admin',status:'Ativo'};}});
 const r=await f.request();assert.equal(r.status,409);assert.deepEqual(f.state.events,[]);
});
test('conditional linking rejects a concurrent identity change after the last driver read',async()=>{
 const f=fixture({driver:{...initialDriver,profile_id:null},beforeAuthRead:s=>{if(s.authReads===4)s.driver.profile_id='late-concurrent-profile';}});
 const r=await f.request();assert.equal(r.status,409);assert.equal(f.state.driver.profile_id,'late-concurrent-profile');assert.equal(f.state.createdUser,false);assert.equal(f.state.createdProfile,null);
});

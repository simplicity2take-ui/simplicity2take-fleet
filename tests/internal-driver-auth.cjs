// Exercise the actual access handlers against real local Auth/PostgREST.
// Only the HTTP client and Deno entry point are adapted, with one fixture-only
// substitution of the primary-account email. No hosted network is reachable.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { stripTypeScriptTypes } = require('node:module');
const { randomUUID } = require('node:crypto');
const root = path.resolve(__dirname, '..', 'supabase', 'functions');

module.exports = async function driverAuth({api, anonKey, serviceKey, sql, newUser, admin, inactive, driver}) {
  assert.ok(api.protocol === 'http:' && ['localhost','127.0.0.1'].includes(api.hostname) && api.port === '54321');
  const fixturePrimary = 'primary-' + randomUUID() + '@fixture.invalid';
  const primary = await newUser('admin', 'Ativo', fixturePrimary);
  const password = () => randomUUID() + '!aA9';
  const email = () => randomUUID() + '@fixture.invalid';
  const id = value => { assert.match(value, /^[0-9a-f-]{36}$/); return "'" + value + "'"; };
  const row = (table, rowId) => JSON.parse(sql('select to_jsonb(t) from public.' + table + ' t where id=' + id(rowId)));
  const count = table => Number(sql('select count(*) from ' + table));
  const totals = () => ['auth.users','public.profiles','public.drivers'].map(count);
  const result = (data, error = null) => ({data,error});
  let loseAfterInsert = false, editBeforeLink = null;

  async function localFetch(input, init = {}) {
    const url = new URL(input, api);
    assert.equal(url.origin, api.origin, 'external URL forbidden');
    assert.ok(url.pathname.startsWith('/rest/v1/') || url.pathname.startsWith('/auth/v1/'));
    return fetch(url, {...init, redirect:'error', signal:AbortSignal.timeout(20000)});
  }
  async function http(endpoint, {key, token = key, method='GET', body, prefer} = {}) {
    const headers = {apikey:key, Authorization:'Bearer '+token, 'Content-Type':'application/json'};
    if (prefer) headers.Prefer = prefer;
    const response = await localFetch(endpoint, {method,headers,body:body===undefined?undefined:JSON.stringify(body)});
    const data = await response.json().catch(()=>null);
    return response.ok ? result(data) : result(null,{message:'Local HTTP '+response.status});
  }
  function createClient(url, key, opts) {
    assert.equal(url, api.origin);
    assert.ok([anonKey,serviceKey].includes(key));
    const auth = opts?.global?.headers?.Authorization;
    const token = auth ? auth.replace(/^Bearer /,'') : key;
    const call = (endpoint, options) => http(endpoint,{key,token,...options});
    return {
      auth: {
        async getUser(jwt=token) {
          const r=await call('/auth/v1/user',{token:jwt});
          return result({user:r.data},r.error);
        },
        admin: {
          async createUser(body) { assert.equal(key,serviceKey);const r=await call('/auth/v1/admin/users',{method:'POST',body});return result({user:r.data},r.error); },
          async updateUserById(userId,body) { assert.equal(key,serviceKey);return call('/auth/v1/admin/users/'+userId,{method:'PUT',body}); },
          async deleteUser(userId) { assert.equal(key,serviceKey);return call('/auth/v1/admin/users/'+userId,{method:'DELETE'}); }
        }
      },
      from(table) {
        assert.ok(['profiles','drivers'].includes(table));
        const params=new URLSearchParams();
        let method='GET',body,upsert=false,selected=false;
        const chain={
          select(fields){params.set('select',fields);selected=true;return chain;},
          eq(column,value){params.set(column,'eq.'+value);return chain;},
          is(column,value){params.set(column,'is.'+value);return chain;},
          limit(n){params.set('limit',String(n));return chain;},
          insert(value){method='POST';body=value;return chain;},
          upsert(value,{onConflict}){method='POST';body=value;upsert=true;params.set('on_conflict',onConflict);return chain;},
          update(value){method='PATCH';body=value;return chain;},
          delete(){method='DELETE';return chain;},
          async single(){return single(await execute(),true);},
          async maybeSingle(){return single(await execute(),false);},
          then(resolve,reject){return execute().then(resolve,reject);}
        };
        function single(r,required){
          if(r.error)return r;
          assert.ok(Array.isArray(r.data));
          return r.data.length===1?result(r.data[0]):result(null,r.data.length>1||required?{message:'Unexpected row count'}:null);
        }
        async function execute(){
          if(method!=='GET')assert.equal(key,serviceKey);
          if(table==='drivers'&&method==='PATCH'&&editBeforeLink){
            const edit=editBeforeLink;editBeforeLink=null;edit();
          }
          let prefer=method==='GET'?undefined:'return='+(selected?'representation':'minimal');
          if(upsert)prefer+=',resolution=merge-duplicates';
          const r=await call('/rest/v1/'+table+'?'+params,{method,body,prefer});
          // Simulate a lost response only AFTER a successful, real driver insert.
          if(table==='drivers'&&method==='POST'&&loseAfterInsert&&!r.error){
            loseAfterInsert=false;return result(null,{message:'Synthetic lost response'});
          }
          return r;
        }
        return chain;
      }
    };
  }

  const helper=stripTypeScriptTypes(fs.readFileSync(path.join(root,'internal-admin-auth.ts'),'utf8')).replace(/^export /gm,'');
  function handler(name, useFixturePrimary = false){
    let callback;
    let source=fs.readFileSync(path.join(root,name,'index.ts'),'utf8').replace(/^import .*;\r?\n/gm,'');
    if(useFixturePrimary){
      assert.equal(name,'admin-reset-driver-password');
      // Replace exactly the single configured allowlist, never its checks.
      const declaration=/const adminEmails = new Set\(\["[^"]+"\]\);/g;
      assert.equal([...source.matchAll(declaration)].length,1);
      source=source.replace(declaration,'const adminEmails = new Set(['+JSON.stringify(fixturePrimary)+']);');
    }
    vm.runInNewContext(helper+'\n'+stripTypeScriptTypes(source),{
      createClient,Request,Response,Headers,URLSearchParams,fetch:localFetch,
      console:{error(){}},Deno:{serve(fn){callback=fn;},env:{get:k=>({SUPABASE_URL:api.origin,SUPABASE_ANON_KEY:anonKey,SUPABASE_SERVICE_ROLE_KEY:serviceKey})[k]}}
    });
    assert.equal(typeof callback,'function');return callback;
  }
  const create=handler('admin-create-driver'),resetOriginal=handler('admin-reset-driver-password'),
    reset=handler('admin-reset-driver-password',true),login=handler('driver-login');
  async function invoke(fn,actor,body,expected,label){
    const r=await fn(new Request('https://fixture.invalid/function',{method:'POST',
      headers:actor?{Authorization:'Bearer '+actor.token}:{},body:JSON.stringify(body)}));
    assert.equal(r.status,expected,label);assert.equal(r.headers.get('cache-control'),'private, no-store',label);
    const data=await r.json();assert.equal(data.ok,expected===200,label);return data;
  }
  const signIn=(loginEmail,pw)=>http('/auth/v1/token?grant_type=password',{key:anonKey,method:'POST',body:{email:loginEmail,password:pw}});
  const first={fullName:'Synthetic access',email:email(),phone:'+351 900 000 001',password:password(),status:'Ativo'};
  const before=totals();
  for(const actor of [driver,inactive,null])await invoke(create,actor,first,actor?403:401,'unauthorized creation');
  assert.deepEqual(totals(),before,'unauthorized request wrote data');
  const created=await invoke(create,admin,first,200,'create active account');
  assert.equal(row('drivers',created.driverId).profile_id,created.userId);
  assert.equal(row('profiles',created.userId).role,'driver');
  assert.equal(row('profiles',created.userId).status,'Ativo');
  assert.equal(row('profiles',created.userId).email,first.email);
  assert.equal((await signIn(first.email,first.password)).data?.user.id,created.userId);
  const phoneLogin=await invoke(login,null,{phone:'900000001',password:first.password},200,'normalized phone login');
  assert.equal(phoneLogin.user.id,created.userId);
  assert.ok(phoneLogin.access_token&&phoneLogin.refresh_token);
  assert.equal((await http('/auth/v1/user',{key:anonKey,token:phoneLogin.access_token})).data?.id,created.userId);
  await invoke(create,admin,first,409,'duplicate driver rejected');
  assert.deepEqual(totals(),before.map(n=>n+1),'duplicate wrote data');

  const replacement=password(),resetBody={driverId:created.driverId,password:replacement};
  await invoke(resetOriginal,primary,resetBody,403,'production allowlist does not admit synthetic primary');
  for(const actor of [admin,inactive,driver,null])await invoke(reset,actor,resetBody,actor?403:401,'unauthorized reset');
  assert.equal((await signIn(first.email,first.password)).data?.user.id,created.userId);
  assert.equal((await invoke(reset,primary,resetBody,200,'reset existing account')).created,false);
  assert.ok((await signIn(first.email,first.password)).error,'old password still accepted');
  assert.equal((await signIn(first.email,replacement)).data?.user.id,created.userId);
  await invoke(login,null,{phone:first.phone,password:first.password},401,'old phone password rejected');
  await invoke(login,null,{phone:first.phone,password:replacement},200,'new phone password accepted');

  const inactiveId=randomUUID(),inactiveEmail=email(),inactivePw=password();
  sql("insert into public.drivers(id,full_name,status,email,phone) values("+id(inactiveId)+",'Synthetic inactive','Inativo','"+inactiveEmail+"','+351900000002')");
  assert.equal((await invoke(reset,primary,{driverId:inactiveId,password:inactivePw},200,'create access for inactive driver')).created,true);
  const linked=row('drivers',inactiveId);
  assert.equal(linked.status,'Inativo');
  assert.equal(row('profiles',linked.profile_id).status,'Inativo');
  const inactiveSession=(await signIn(inactiveEmail,inactivePw)).data;
  assert.equal(inactiveSession?.user.id,linked.profile_id);
  // GoTrue itself admits email credentials independently of Fleet status.
  // Check the real application's authorization gates with that very JWT.
  const inactiveDocuments=await http('/rest/v1/rpc/s2t_list_internal_documents',{key:anonKey,token:inactiveSession.access_token,method:'POST',body:{}});
  assert.equal(inactiveDocuments.error,null);
  assert.deepEqual(inactiveDocuments.data,[]);
  const inactiveShift=await http('/rest/v1/rpc/fleet_shift_access',{key:anonKey,token:inactiveSession.access_token,method:'POST',body:{}});
  assert.equal(inactiveShift.error,null);
  assert.equal(inactiveShift.data.can_start,false);
  await invoke(login,null,{phone:linked.phone,password:inactivePw},401,'inactive phone login blocked');
  const inactiveNew=password();
  await invoke(reset,primary,{driverId:inactiveId,password:inactiveNew},200,'reset inactive account');
  assert.equal(row('drivers',inactiveId).status,'Inativo');
  assert.equal(row('profiles',linked.profile_id).status,'Inativo');
  await invoke(login,null,{phone:linked.phone,password:inactiveNew},401,'reset did not reactivate driver');

  const corruptId=randomUUID();
  sql("insert into public.drivers(id,profile_id,full_name,status) values("+id(corruptId)+","+id(primary.id)+",'Corrupt fixture','Ativo')");
  await invoke(reset,primary,{driverId:corruptId,password:password()},409,'administrator target refused');
  assert.equal(row('profiles',primary.id).role,'admin');
  sql("delete from public.drivers where id="+id(corruptId));

  // Real account creation followed by a response loss: the committed link and
  // access survive, and the retry is refused as a duplicate rather than deleted.
  const lost={...first,email:email(),phone:'+351900000003',password:password()};
  loseAfterInsert=true;
  await invoke(create,admin,lost,409,'lost insert response');
  assert.equal(loseAfterInsert,false);
  const survived=JSON.parse(sql("select to_jsonb(d) from public.drivers d where email='"+lost.email+"'"));
  assert.equal((await signIn(lost.email,lost.password)).data?.user.id,survived.profile_id);
  await invoke(create,admin,lost,409,'do not duplicate after lost response');

  // A real concurrent edit after the last read must win over the stale link.
  const raceId=randomUUID(),raceEmail=email();
  sql("insert into public.drivers(id,full_name,status,email) values("+id(raceId)+",'Original fixture','Ativo','"+raceEmail+"')");
  const beforeRace=totals();
  editBeforeLink=()=>sql("update public.drivers set full_name='Concurrent fixture' where id="+id(raceId));
  await invoke(reset,primary,{driverId:raceId,password:password()},409,'concurrent edit blocked stale link');
  assert.equal(editBeforeLink,null);
  assert.equal(row('drivers',raceId).full_name,'Concurrent fixture');
  assert.equal(row('drivers',raceId).profile_id,null);
  assert.deepEqual(totals(),beforeRace,'compensation left an unlinked account');
  console.log('PASS real local Auth/PostgREST + actual driver access handlers: creation, denial, duplicate rejection, phone login, password replacement, inactive preservation, committed response loss and concurrent-link compensation.');
};

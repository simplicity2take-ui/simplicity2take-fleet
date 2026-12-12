// Real Deno + actual Supabase JS SDK + disposable GoTrue/PostgREST.
// No HTTP mock; no hosted credentials or network access during execution.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {spawn}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const root=path.resolve(__dirname,'..');
const functions=path.join(root,'supabase','functions');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

module.exports=async function runtime({api,anonKey,serviceKey,sql,newUser,admin,inactive,driver,request}){
  assert.ok(api.protocol==='http:'&&['127.0.0.1','localhost'].includes(api.hostname)&&api.port==='54321');
  assert.ok(process.env.DENO_DIR,'Explicit disposable Deno cache required');
  const localApi='http://127.0.0.1:54321';
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fleet-deno-fixture-'));
  const servers=[];
  // Only known local test credentials; no inherited provider secrets.
  const env={PATH:process.env.PATH,HOME:process.env.HOME,DENO_DIR:process.env.DENO_DIR,
    SUPABASE_URL:localApi,SUPABASE_ANON_KEY:anonKey,SUPABASE_SERVICE_ROLE_KEY:serviceKey,NO_COLOR:'1',DENO_NO_PROMPT:'1'};
  async function start(name,port,source=path.join(functions,name,'index.ts')){
    const listener='127.0.0.1:'+port;
    const child=spawn('deno',['run','--no-lock','--cached-only','--no-prompt',
      '--allow-net=127.0.0.1:54321,'+listener,
      '--allow-import=esm.sh',
      '--allow-env',
      '--allow-read='+functions+','+dir+','+path.join(root,'tests'),
      path.join(root,'tests','internal-driver-deno-entry.ts'),pathToFileURL(source).href,String(port)],
      {cwd:dir,env,stdio:['ignore','ignore','pipe']});
    const instance={child,stderr:'',spawnError:null,base:'http://'+listener};
    servers.push(instance);
    child.stderr.on('data',b=>{instance.stderr=(instance.stderr+b.toString()).slice(-4000);});
    child.on('error',e=>{instance.spawnError=e;});
    for(let n=0;n<100;n++){
      if(instance.spawnError)throw instance.spawnError;
      if(child.exitCode!==null||child.signalCode!==null){
        // Do not print credential values, even though these are synthetic.
        const msg=instance.stderr.replaceAll(anonKey,'[anon]').replaceAll(serviceKey,'[service]');
        throw new Error(name+' Deno exited before readiness: '+msg.slice(-1600));
      }
      try{
        const response=await fetch(instance.base,{method:'OPTIONS',redirect:'error',signal:AbortSignal.timeout(500)});
        if(response.status===200&&response.headers.get('cache-control')==='private, no-store')return instance;
      }catch{}
      await sleep(100);
    }
    throw new Error(name+' local Deno readiness timeout');
  }
  async function invoke(server,actor,body,expected,label){
    const response=await fetch(server.base,{method:'POST',headers:{'Content-Type':'application/json',
      ...(actor?{Authorization:'Bearer '+actor.token}:{})},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(20000)});
    assert.equal(response.status,expected,label);
    assert.equal(response.headers.get('cache-control'),'private, no-store',label);
    const data=await response.json();
    assert.equal(data.ok,expected===200,label);return data;
  }
  const pw=()=>randomUUID()+'!aA9', email=()=>randomUUID()+'@fixture.invalid';
  const counts=()=>['auth.users','public.profiles','public.drivers'].map(t=>sql('select count(*) from '+t));
  const signIn=(address,password)=>request('/auth/v1/token?grant_type=password',{body:{email:address,password}});
  const uuid=v=>{assert.match(v,/^[a-f0-9-]{36}$/);return "'"+v+"'";};
  try{
    const fixtureEmail='deno-primary-'+email(),primary=await newUser('admin','Ativo',fixtureEmail);
    // Only the fixture copy changes a single allowlist literal. All original
    // guards run unaltered; the original reset handler is tested separately.
    const resetDir=path.join(dir,'admin-reset-driver-password');fs.mkdirSync(resetDir);
    fs.copyFileSync(path.join(functions,'internal-admin-auth.ts'),path.join(dir,'internal-admin-auth.ts'));
    const original=fs.readFileSync(path.join(functions,'admin-reset-driver-password','index.ts'),'utf8');
    const declaration=/const adminEmails = new Set\(\["[^"]+"\]\);/g;
    assert.equal([...original.matchAll(declaration)].length,1);
    const fixtureSource=path.join(resetDir,'index.ts');
    fs.writeFileSync(fixtureSource,original.replace(declaration,'const adminEmails = new Set(['+JSON.stringify(fixtureEmail)+']);'),{mode:0o600});
    const [create,login,resetOriginal,reset]=await Promise.all([
      start('admin-create-driver',18321),start('driver-login',18322),
      start('admin-reset-driver-password',18323),start('admin-reset-driver-password',18324,fixtureSource)
    ]);
    const data={fullName:'Deno synthetic driver',email:email(),phone:'+351 900 000 004',password:pw(),status:'Ativo'};
    const before=counts();
    for(const actor of [driver,inactive,null])await invoke(create,actor,data,actor?403:401,'Deno denied create');
    assert.deepEqual(counts(),before);
    const created=await invoke(create,admin,data,200,'Deno SDK create');
    assert.equal(sql('select profile_id from public.drivers where id='+uuid(created.driverId)),created.userId);
    assert.equal(sql('select role from public.profiles where id='+uuid(created.userId)),'driver');
    const session=await invoke(login,null,{phone:'900000004',password:data.password},200,'Deno SDK phone login');
    assert.equal(session.user.id,created.userId);
    assert.equal((await request('/auth/v1/user',{token:session.access_token})).data?.id,created.userId);
    await invoke(create,admin,data,409,'Deno SDK duplicate');
    const replacement=pw(),resetBody={driverId:created.driverId,password:replacement};
    await invoke(resetOriginal,primary,resetBody,403,'Deno original allowlist rejects fictitious identity');
    await invoke(reset,admin,resetBody,403,'Deno fixture rejects other admin');
    assert.equal((await signIn(data.email,data.password)).data?.user.id,created.userId);
    assert.equal((await invoke(reset,primary,resetBody,200,'Deno SDK authorized reset')).created,false);
    assert.ok((await signIn(data.email,data.password)).status>=400);
    assert.equal((await signIn(data.email,replacement)).data?.user.id,created.userId);
    await invoke(login,null,{phone:data.phone,password:data.password},401,'Deno old phone password');
    await invoke(login,null,{phone:data.phone,password:replacement},200,'Deno new phone password');
    const existing=randomUUID(),address=email(),temp=pw();
    sql("insert into public.drivers(id,full_name,status,email,phone) values("+uuid(existing)+",'Deno inactive','Inativo','"+address+"','+351900000005')");
    assert.equal((await invoke(reset,primary,{driverId:existing,password:temp},200,'Deno SDK link inactive')).created,true);
    const profile=sql('select profile_id from public.drivers where id='+uuid(existing));
    assert.equal(sql('select status from public.profiles where id='+uuid(profile)),'Inativo');
    assert.equal(sql('select status from public.drivers where id='+uuid(existing)),'Inativo');
    await invoke(login,null,{phone:'900000005',password:temp},401,'Deno inactive phone denied');
    console.log('PASS real Deno HTTP runtime + Supabase SDK + disposable Auth/PostgREST: create, duplicate, phone login, allowlist denial, password reset and conditional inactive association.');
  }finally{
    // Never retain the local credentials or fixture copies.
    await Promise.all(servers.map(({child})=>new Promise(resolve=>{
      if(child.exitCode!==null||child.signalCode!==null||!child.pid)return resolve();
      child.once('exit',resolve);child.kill('SIGTERM');
      const timer=setTimeout(()=>{child.kill('SIGKILL');resolve();},3000);timer.unref();
    })));
    fs.rmSync(dir,{recursive:true,force:true});
  }
};

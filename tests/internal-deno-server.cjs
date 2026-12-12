// Start repository Deno handlers on isolated loopback ports with the real SDK.
// Child processes receive only disposable credentials, never the runner's secrets.
const assert=require('node:assert/strict');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {spawn}=require('node:child_process');
const root=path.resolve(__dirname,'..');
const functions=path.join(root,'supabase','functions');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

module.exports=function denoServers({api,anonKey,serviceKey,dir,google}){
  assert.ok(api.protocol==='http:'&&['127.0.0.1','localhost'].includes(api.hostname)&&api.port==='54321');
  assert.ok(process.env.DENO_DIR,'Explicit disposable Deno cache required');
  const servers=[];
  const env={PATH:process.env.PATH,HOME:process.env.HOME,DENO_DIR:process.env.DENO_DIR,
    SUPABASE_URL:'http://127.0.0.1:54321',SUPABASE_ANON_KEY:anonKey,NO_COLOR:'1',DENO_NO_PROMPT:'1'};
  if(serviceKey)env.SUPABASE_SERVICE_ROLE_KEY=serviceKey;
  if(google){
    assert.equal(google.mockPort,18327);
    assert.equal(serviceKey,undefined,'Document fixture does not need the service role');
    env.GOOGLE_SERVICE_ACCOUNT_JSON=google.credential;
    env.GOOGLE_DRIVE_ROOT_FOLDER_ID=google.rootId;
    env.FLEET_TEST_GOOGLE_MOCK='http://127.0.0.1:18327';
  }
  async function start(name,port,source=path.join(functions,name,'index.ts')){
    assert.ok(google?[18325,18326,18328].includes(port):[18321,18322,18323,18324].includes(port));
    const listener='127.0.0.1:'+port;
    const allowed='127.0.0.1:54321,'+listener+(google?',127.0.0.1:18327':'');
    const child=spawn('deno',['run','--no-lock','--cached-only','--no-prompt',
      '--allow-net='+allowed,'--allow-import=esm.sh','--allow-env',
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
        // No raw stderr from the Drive process, which holds a synthetic key.
        let msg=google?'(document fixture startup failed)':instance.stderr.replaceAll(anonKey,'[anon]').replaceAll(serviceKey,'[service]');
        throw new Error(name+' Deno exited before readiness: '+msg.slice(-1600));
      }
      try{
        const response=await fetch(instance.base,{method:'OPTIONS',redirect:'error',signal:AbortSignal.timeout(500)});
        if(response.status===200&&response.headers.get('access-control-allow-methods')==='POST, OPTIONS'){
          await response.text();return instance;
        }
      }catch{}
      await sleep(100);
    }
    throw new Error(name+' local Deno readiness timeout');
  }
  async function stop(){
    await Promise.all(servers.map(({child})=>new Promise(resolve=>{
      if(child.exitCode!==null||child.signalCode!==null||!child.pid)return resolve();
      const timer=setTimeout(()=>{child.kill('SIGKILL');resolve();},3000);timer.unref();
      child.once('exit',()=>{clearTimeout(timer);resolve();});child.kill('SIGTERM');
    })));
  }
  return {start,stop};
};

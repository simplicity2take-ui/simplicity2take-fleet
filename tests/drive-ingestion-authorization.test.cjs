const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const {stripTypeScriptTypes}=require('node:module');
const {resolveDriveDocumentOwner}=require('../supabase/functions/drive-document-owner.ts');

function fixture(kind,{phase,reason,duplicate=false,dbError=false,insertOutcome='',recoveryFails=false}={}){
 let handler,role='admin',status='Ativo',identity='admin-fixture',authError=false,profileError=false,key='fixture-key';
 let outerCalls=[],writes=[],authChecks=0,duplicates=0,committed=new Map();
 const files=[{id:'one',name:'IPO AA11BB.pdf',mimeType:'application/pdf'},{id:'two',name:'DUA AA11BB.pdf',mimeType:'application/pdf'}];
 function change(at){
  if(phase!==at)return;
  if(kind==='drive-sync')key=reason==='removed'?'':'rotated';
  else if(reason==='role')role='driver';else if(reason==='identity')identity='other';
  else if(reason==='session')authError=true;else if(reason==='profile')profileError=true;else status='Inativo';
 }
 const client={auth:{getUser:async()=>{authChecks++;return {data:{user:{id:identity}},error:authError?{message:'hidden'}:null};}},
 from:table=>({select:()=>table==='profiles'?{eq:()=>({single:async()=>({data:{role,status},error:profileError?{message:'hidden'}:null})})}:
 table==='documents'?{eq:(_column,id)=>({maybeSingle:async()=>{duplicates++;change('duplicate');return {data:duplicate?{id:'existing'}:committed.get(id)||null,error:dbError||(recoveryFails&&committed.has(id))?{message:'SENSITIVE'}:null};}})}:
 Promise.resolve().then(()=>{change('catalogue');return table==='vehicles'?{data:[{id:'v1',plate:'AA11BB'}],count:1}:{data:[],count:0};}),
 insert:row=>({select:()=>({single:async()=>{writes.push(row);change('insert');const saved={id:'saved'+writes.length};if(insertOutcome!=='uncommitted')committed.set(row.drive_file_id,saved);if(insertOutcome==='throw')throw new Error('lost response');if(insertOutcome==='conflict'||insertOutcome==='uncommitted')return {data:null,error:{code:'23505'}};return {data:saved,error:null};}})})})};
 const ctx={Request,Response,URLSearchParams,TextEncoder,Uint8Array,Date,JSON,btoa,atob,console:{error:()=>{}},
  Deno:{serve:fn=>handler=fn,env:{get:k=>k==='DRIVE_SYNC_SECRET'?key:k==='GOOGLE_SERVICE_ACCOUNT_JSON'?JSON.stringify({client_email:'example.test',private_key:'AA=='}):'fixture'}},
  crypto:{subtle:{importKey:async()=>({}),sign:async()=>new Uint8Array([0]).buffer}},
  createClient:()=>client,resolveDriveDocumentOwner,
  fetch:async url=>{outerCalls.push(url);if(url.includes('oauth2')){change('token');return new Response(JSON.stringify({access_token:'fixture-token'}));}
   change('metadata');return new Response(JSON.stringify(kind==='drive-sync'?{files}:files[0]));}};
 const source=fs.readFileSync('supabase/functions/'+kind+'/index.ts','utf8').replace(/^import .*;\n/gm,'');
 vm.runInNewContext(stripTypeScriptTypes(source),ctx);
 const invoke=async(method='POST',authorized=true)=>{
  const headers=authorized?(kind==='drive-sync'?{'x-s2t-sync-secret':'fixture-key'}:{Authorization:'Bearer fixture'}):{};
  return handler(new Request('https://example.test',{method,headers,...(method==='POST'?{body:JSON.stringify({fileId:'one'})}:{})}));
 };
 return {invoke,writes,outerCalls,get authChecks(){return authChecks},get duplicates(){return duplicates}};
}
test('manual document import revalidates the same active administrator before and after each sensitive operation',async()=>{
 for(const phase of ['token','metadata','catalogue','duplicate','insert']){
  for(const reason of ['inactive','role','identity','session','profile']){
   const f=fixture('drive-import',{phase,reason});const r=await f.invoke(),body=await r.json();
   assert.equal(r.status,403,phase+' '+reason);assert.equal(body.ok,false);assert.ok(!('documentId' in body));
   assert.equal(f.writes.length,phase==='insert'?1:0);assert.equal(r.headers.get('Cache-Control'),'private, no-store');
   if(phase==='token')assert.equal(f.outerCalls.length,1);
  }
 }
 const f=fixture('drive-import');assert.equal((await f.invoke('GET')).status,405);assert.equal((await f.invoke('POST',false)).status,401);assert.equal(f.outerCalls.length,0);
 const ok=await f.invoke();assert.equal(ok.status,200);assert.equal(f.writes.length,1);assert.equal(f.writes[0].uploaded_by,'admin-fixture');
 const dup=fixture('drive-import',{duplicate:true});assert.equal((await (await dup.invoke()).json()).duplicate,true);assert.equal(dup.writes.length,0);
 const error=fixture('drive-import',{dbError:true});const failure=await error.invoke();assert.equal(failure.status,500);assert.ok(!(await failure.text()).includes('SENSITIVE'));assert.equal(error.writes.length,0);
});
test('scheduled Drive sync stops on a revoked or rotated key without returning private batch results',async()=>{
 for(const phase of ['token','metadata','catalogue','duplicate','insert']){
  for(const reason of ['removed','rotated']){
   const f=fixture('drive-sync',{phase,reason});const r=await f.invoke(),body=await r.json();
   assert.equal(r.status,401,phase+' '+reason);assert.equal(body.ok,false);assert.ok(!('results' in body));assert.equal(f.writes.length,phase==='insert'?1:0);assert.equal(r.headers.get('Cache-Control'),'private, no-store');
   if(phase==='token')assert.equal(f.outerCalls.length,1);
  }
 }
 const f=fixture('drive-sync');assert.equal((await f.invoke('GET')).status,405);assert.equal((await f.invoke('POST',false)).status,401);assert.equal(f.outerCalls.length,0);
 const ok=await f.invoke();assert.equal(ok.status,200);assert.equal(f.writes.length,2);
 const dup=fixture('drive-sync',{duplicate:true});const duplicate=await (await dup.invoke()).json();assert.equal(duplicate.duplicates,2);assert.equal(dup.writes.length,0);
 const error=fixture('drive-sync',{dbError:true});const fail=await (await error.invoke()).json();assert.equal(fail.failed,2);assert.ok(!JSON.stringify(fail).includes('SENSITIVE'));assert.equal(error.writes.length,0);
});

test('uncertain or conflicting document inserts recover the exact committed identity without a second write',async()=>{
 for(const kind of ['drive-import','drive-sync']){
  for(const outcome of ['throw','conflict']){
   const f=fixture(kind,{insertOutcome:outcome});const r=await f.invoke(),body=await r.json();
   assert.equal(r.status,200);assert.equal(body.ok,true);
   if(kind==='drive-import'){assert.equal(body.duplicate,true);assert.equal(body.documentId,'saved1');assert.equal(f.writes.length,1);}
   else{assert.equal(body.duplicates,2);assert.equal(body.imported,0);assert.equal(f.writes.length,2);}
  }
  for(const config of [{insertOutcome:'uncommitted'},{insertOutcome:'throw',recoveryFails:true}]){
   const f=fixture(kind,config);const r=await f.invoke(),body=await r.json();
   if(kind==='drive-import'){assert.equal(r.status,500);assert.equal(f.writes.length,1);assert.ok(!('documentId' in body));}
   else{assert.equal(body.failed,2);assert.equal(body.imported,0);assert.equal(f.writes.length,2);}
  }
 }
});

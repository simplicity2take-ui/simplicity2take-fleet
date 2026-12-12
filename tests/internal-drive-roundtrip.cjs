// Exercise the repository's actual handlers with real local Auth/PostgREST
// and an in-memory Google API double. Nothing can call Google or hosted Fleet.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {stripTypeScriptTypes}=require('node:module');
const {randomUUID,createHash,generateKeyPairSync,verify,webcrypto}=require('node:crypto');
const root=path.resolve(__dirname,'..');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const json=value=>Response.json(value);
module.exports=async function roundtrip({request,rpc,admin,inactive,driver,other,d,o,api,anonKey}){
  const pair=generateKeyPairSync('rsa',{modulusLength:2048});
  const email='local-fixture@example.invalid';
  const credential=JSON.stringify({client_email:email,private_key:pair.privateKey.export({type:'pkcs8',format:'pem'})});
  const rootId='FixtureRoot123456789',folderId='FixtureCompany123456789',fileId='FixtureFile123456789';
  const uploadId=randomUUID(),bytes=Buffer.from('%PDF-1.4\n% synthetic roundtrip\n%%EOF\n');
  const body={fileName:'fixture.pdf',mimeType:'application/pdf',base64:bytes.toString('base64'),folderType:'documents',uploadId};
  let stored=null,uploads=0,mediaReads=0,oauthCalls=0,afterRead;
  function createClient(url,key,options){
    assert.equal(url,api.origin);assert.equal(key,anonKey);
    const token=options.global.headers.Authorization.replace(/^Bearer /,'');
    return {auth:{async getUser(){
      const r=await request('/auth/v1/user',{token});
      return {data:{user:r.status===200?r.data:null},error:r.status===200?null:r.data};
    }},async rpc(name,body){
      const r=await rpc(name,token,body);return {data:r.status===200?r.data:null,error:r.status===200?null:r.data};
    },from(table){
      assert.ok(['profiles','documents','drivers','vehicle_assignments','document_viewers'].includes(table));
      const params=new URLSearchParams();
      const chain={select(fields){params.set('select',fields);return chain;},
        eq(column,value){params.set(column,'eq.'+value);return chain;},
        async maybeSingle(){const r=await read();return r.error?r:{data:r.data.length===1?r.data[0]:null,error:r.data.length>1?{message:'Ambiguous'}:null};},
        then(resolve,reject){return read().then(resolve,reject);}};
      async function read(){const r=await request('/rest/v1/'+table+'?'+params,{token});return {data:r.status===200?r.data:null,error:r.status===200?null:r.data};}
      return chain;
    }};
  }
  async function fakeGoogle(raw,init={}){
    const url=new URL(raw);
    if(url.href==='https://oauth2.googleapis.com/token'){
      oauthCalls++;
      assert.equal(init.method,'POST');
      const [h,c,s]=init.body.get('assertion').split('.');
      const claim=JSON.parse(Buffer.from(c,'base64url'));
      assert.equal(claim.iss,email);assert.equal(claim.aud,url.href);
      assert.ok(['https://www.googleapis.com/auth/drive','https://www.googleapis.com/auth/drive.readonly'].includes(claim.scope));
      assert.ok(verify('RSA-SHA256',Buffer.from(h+'.'+c),pair.publicKey,Buffer.from(s,'base64url')));
      return json({access_token:'synthetic-google-token'});
    }
    assert.equal(url.origin,'https://www.googleapis.com');
    assert.equal(init.headers.Authorization,'Bearer synthetic-google-token');
    if(url.pathname==='/drive/v3/files/generateIds'){
      assert.equal(url.searchParams.get('count'),'1');
      return json({kind:'drive#generatedIds',space:'drive',ids:[fileId]});
    }
    if(url.pathname==='/drive/v3/files'){
      const q=url.searchParams.get('q');
      if(q.includes('appProperties'))return json({files:stored?[stored.meta]:[]});
      assert.ok(q.includes("name='Empresa'")&&q.includes(rootId));
      return json({files:[{id:folderId,name:'Empresa',mimeType:'application/vnd.google-apps.folder',parents:[rootId]}]});
    }
    if(url.pathname==='/upload/drive/v3/files'){
      assert.equal(init.method,'POST');assert.equal(url.searchParams.get('ignoreDefaultVisibility'),'true');
      const data=Buffer.from(init.body),boundary=init.headers['Content-Type'].split('boundary=')[1];
      const first=data.indexOf(Buffer.from('\r\n\r\n'))+4;
      const second=data.indexOf(Buffer.from('\r\n--'+boundary),first);
      const meta=JSON.parse(data.subarray(first,second));
      const start=data.indexOf(Buffer.from('\r\n\r\n'),second)+4;
      const end=data.indexOf(Buffer.from('\r\n--'+boundary+'--'),start);
      const file=data.subarray(start,end);
      assert.equal(meta.id,fileId);assert.deepEqual(meta.parents,[folderId]);assert.equal(meta.appProperties.s2tUploadId,uploadId);
      assert.deepEqual(file,bytes);uploads++;
      stored={meta:{...meta,id:fileId,size:String(file.length),sha256Checksum:sha(file)},bytes:Buffer.from(file)};
      // Simulate a committed upload whose response is lost.
      throw new Error('synthetic response lost');
    }
    if(url.pathname==='/drive/v3/files/'+fileId&&url.searchParams.get('alt')==='media'){
      mediaReads++;assert.ok(stored);
      if(afterRead){const action=afterRead;afterRead=null;await action();}
      return new Response(stored.bytes,{headers:{'content-type':'application/pdf','content-length':String(stored.bytes.length)}});
    }
    throw new Error('Unexpected Google API route');
  }
  const bounded=await import('../supabase/functions/drive-upload/read-bounded-upload.mjs');
  function handler(name){
    let callback;
    const source=fs.readFileSync(path.join(root,'supabase/functions',name,'index.ts'),'utf8').replace(/^import .*;\r?\n/gm,'');
    vm.runInNewContext(stripTypeScriptTypes(source),{...bounded,createClient,Request,Response,Headers,TextEncoder,TextDecoder,URLSearchParams,Uint8Array,ArrayBuffer,AbortSignal,Intl,Date,atob,btoa,crypto:webcrypto,fetch:fakeGoogle,console:{error(){}},Deno:{
      serve(fn){callback=fn;},env:{get:k=>({SUPABASE_URL:api.origin,SUPABASE_ANON_KEY:anonKey,GOOGLE_SERVICE_ACCOUNT_JSON:credential,GOOGLE_DRIVE_ROOT_FOLDER_ID:rootId})[k]}
    }});
    return callback;
  }
  const upload=handler('drive-upload'),access=handler('document-access');
  const call=(fn,actor,body)=>fn(new Request('https://fixture.invalid',{method:'POST',headers:{Authorization:'Bearer '+actor.token},body:JSON.stringify(body)}));
  for(const user of [driver,inactive])assert.equal((await call(upload,user,body)).status,403);
  assert.equal(oauthCalls,0);
  assert.equal((await call(upload,admin,body)).status,500);
  assert.equal(uploads,1);
  const retry=await call(upload,admin,{...body,recoverOnly:true});
  assert.equal(retry.status,200);assert.equal((await retry.json()).fileId,fileId);assert.equal(uploads,1);
  const wrong=await call(upload,admin,{...body,base64:Buffer.from('%PDF-1.4\nchanged').toString('base64'),recoverOnly:true});
  assert.ok(wrong.status>=400);assert.equal(uploads,1);
  const payload={id:uploadId,name:'Synthetic roundtrip',document_type:'Outros',original_file_name:body.fileName,mime_type:body.mimeType,drive_file_id:fileId};
  const save=(viewers,revision)=>rpc('s2t_save_internal_document',admin.token,{p_document_id:revision?uploadId:null,p_payload:{...payload,...(revision?{edit_revision:revision}:{})},p_viewer_ids:viewers});
  assert.equal((await save([d])).status,200);
  const read=actor=>call(access,actor,{document_id:uploadId});
  for(const user of [other,inactive]){
    const before=mediaReads;assert.ok([403,404].includes((await read(user)).status));assert.equal(mediaReads,before);
  }
  for(const user of [admin,driver]){
    const r=await read(user);assert.equal(r.status,200);assert.equal(sha(Buffer.from(await r.arrayBuffer())),sha(bytes));assert.equal(r.headers.get('cache-control'),'private, no-store');
  }
  // Revoke the grant after bytes have been requested but before delivery.
  afterRead=async()=>{assert.equal((await save([o],2)).status,200);};
  const revoked=await read(driver);assert.ok([403,404].includes(revoked.status));assert.ok(!((await revoked.text()).includes('%PDF')));
  const allowed=await read(other);assert.equal(allowed.status,200);assert.equal(sha(Buffer.from(await allowed.arrayBuffer())),sha(bytes));
  // Clean only the synthetic row to preserve the independent recovery fixture.
  const deleted=await request('/rest/v1/documents?id=eq.'+uploadId,{token:admin.token,method:'DELETE'});
  assert.equal(deleted.status,204);
  console.log('PASS real local Auth/PostgREST + actual Drive handlers: signed synthetic OAuth, lost upload recovery, byte SHA-256, private delivery and grant revocation during read.');
};

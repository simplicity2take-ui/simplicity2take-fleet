// Real Deno HTTP/SDK + real local Auth/Data API. Google calls are routed only
// to a loopback HTTP double, which verifies the actual OAuth/multipart bytes.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const {randomUUID,createHash,generateKeyPairSync,verify}=require('node:crypto');
const denoServers=require('./internal-deno-server.cjs');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const pdf=Buffer.from('%PDF-1.4\n% synthetic runtime PDF\n%%EOF\n');
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64');

module.exports=async function documents({request,rpc,admin,inactive,driver,other,d,o,api,anonKey}){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fleet-deno-documents-'));
  const pair=generateKeyPairSync('rsa',{modulusLength:2048});
  const email='deno-drive@fixture.invalid',rootId='DenoFixtureRoot123456789',folderId='DenoFixtureCompany123456789';
  const credential=JSON.stringify({client_email:email,private_key:pair.privateKey.export({type:'pkcs8',format:'pem'})});
  const {start,stop}=denoServers({api,anonKey,dir,google:{mockPort:18327,credential,rootId}});
  const reservations=new Set();
  const files=new Map(),byUpload=new Map(),expected=new Map(),providerErrors=[];
  const docIds=new Set();
  const concurrentName='Pasta concorrente fictícia';
  let createdSharedFolder=null,folderAttempts=0,folderConflicts=0,emptyLookups=0;
  // The first two lookups for the new nested folder must both observe
  // absence. This deliberately reproduces the race before either creates it.
  let releaseFolderLookups;
  const bothLookups=new Promise(resolve=>{releaseFolderLookups=resolve;});
  let uploads=0,attempts=0,replayedConflicts=0,mediaReads=0,oauthCalls=0,afterOAuth=null,afterChunk=null,mediaMode=null;
  const tokenByScope={'https://www.googleapis.com/auth/drive':'synthetic-write','https://www.googleapis.com/auth/drive.readonly':'synthetic-read'};
  const json=(res,data,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data));};
  async function readBody(req){
    const chunks=[];let total=0;
    for await(const chunk of req){total+=chunk.length;assert.ok(total<100000,'unexpected fixture body length');chunks.push(chunk);}
    return Buffer.concat(chunks);
  }
  async function google(req,res){
    const url=new URL(req.url,'http://127.0.0.1:18327');
    if(url.pathname==='/oauth2.googleapis.com/token'){
      oauthCalls++;assert.equal(req.method,'POST');
      assert.match(req.headers['content-type'],/^application\/x-www-form-urlencoded/);
      const form=new URLSearchParams((await readBody(req)).toString());
      assert.equal(form.get('grant_type'),'urn:ietf:params:oauth:grant-type:jwt-bearer');
      const [h,c,s]=form.get('assertion').split('.');
      const claim=JSON.parse(Buffer.from(c,'base64url'));
      assert.equal(JSON.parse(Buffer.from(h,'base64url')).alg,'RS256');
      assert.equal(claim.iss,email);assert.equal(claim.aud,'https://oauth2.googleapis.com/token');
      assert.equal(claim.exp-claim.iat,3600);assert.ok(tokenByScope[claim.scope]);
      assert.ok(verify('RSA-SHA256',Buffer.from(h+'.'+c),pair.publicKey,Buffer.from(s,'base64url')));
      if(afterOAuth){const f=afterOAuth;afterOAuth=null;await f();}
      return json(res,{access_token:tokenByScope[claim.scope]});
    }
    const auth=req.headers.authorization;
    if(url.pathname==='/www.googleapis.com/drive/v3/files/generateIds'){
      assert.equal(req.method,'GET');assert.equal(auth,'Bearer synthetic-write');
      assert.equal(url.searchParams.get('count'),'1');assert.equal(url.searchParams.get('space'),'drive');assert.equal(url.searchParams.get('type'),'files');
      const id='DenoFixtureReserved'+(reservations.size+1);
      reservations.add(id);
      return json(res,{kind:'drive#generatedIds',space:'drive',ids:[id]});
    }
    if(url.pathname==='/www.googleapis.com/drive/v3/files'){
      assert.equal(auth,'Bearer synthetic-write');
      if(req.method==='POST'){
        assert.equal(url.searchParams.get('ignoreDefaultVisibility'),'true');
        const meta=JSON.parse((await readBody(req)).toString());
        assert.equal(meta.name,concurrentName);
        assert.deepEqual(meta.parents,[folderId]);
        assert.equal(meta.mimeType,'application/vnd.google-apps.folder');
        assert.ok(reservations.has(meta.id),'folder create needs generated provider ID');
        folderAttempts++;
        if(createdSharedFolder){
          // Exactly the same provider ID is permitted to collide; a second
          // different ID would reproduce the duplicate folder defect.
          assert.equal(meta.id,createdSharedFolder.id,'second folder ID would create a duplicate');
          folderConflicts++;return json(res,{error:{code:409}},409);
        }
        createdSharedFolder=meta;return json(res,meta);
      }
      assert.equal(req.method,'GET');
      const q=url.searchParams.get('q');
      if(q.includes('appProperties')){
        const uploadId=q.match(/value='([a-f0-9-]+)'/)?.[1];assert.ok(expected.has(uploadId));
        const fixture=expected.get(uploadId);
        const parent=fixture.body.folderName?createdSharedFolder?.id:folderId;
        assert.ok(parent&&q.includes("'"+parent+"' in parents"));
        const file=byUpload.get(uploadId);return json(res,{files:file?[file.meta]:[]});
      }
      if(q.includes("name='"+concurrentName+"'")){
        assert.ok(q.includes("'"+folderId+"' in parents"));
        if(!createdSharedFolder&&emptyLookups<2){
          emptyLookups++;if(emptyLookups===2)releaseFolderLookups();
          await bothLookups;
          // Capture the empty list before releasing either caller.
          return json(res,{files:[]});
        }
        return json(res,{files:createdSharedFolder?[createdSharedFolder]:[]});
      }
      assert.ok(q.includes("name='Empresa'")&&q.includes(rootId));
      return json(res,{files:[{id:folderId,name:'Empresa',mimeType:'application/vnd.google-apps.folder',parents:[rootId]}]});
    }
    if(url.pathname==='/www.googleapis.com/upload/drive/v3/files'){
      assert.equal(req.method,'POST');assert.equal(auth,'Bearer synthetic-write');
      assert.equal(url.searchParams.get('ignoreDefaultVisibility'),'true');
      assert.equal(url.searchParams.get('uploadType'),'multipart');
      const boundary=req.headers['content-type'].match(/^multipart\/related; boundary=(s2t_[a-f0-9-]+)$/)?.[1];assert.ok(boundary);
      const data=await readBody(req);
      const sep=Buffer.from('\r\n--'+boundary);
      const first=data.indexOf(Buffer.from('\r\n\r\n'))+4;
      const second=data.indexOf(sep,first);
      assert.ok(first>3&&second>first);
      const meta=JSON.parse(data.subarray(first,second));
      const start=data.indexOf(Buffer.from('\r\n\r\n'),second)+4;
      const end=data.indexOf(Buffer.from('\r\n--'+boundary+'--'),start);
      assert.ok(start>second&&end>=start&&end+sep.length+2===data.length);
      const bytes=data.subarray(start,end),uploadId=meta.appProperties.s2tUploadId;
      const fixture=expected.get(uploadId);assert.ok(fixture);
      assert.equal(meta.name,fixture.body.fileName);assert.equal(meta.mimeType,fixture.body.mimeType);
      const parent=fixture.body.folderName?createdSharedFolder?.id:folderId;
      assert.ok(parent);assert.deepEqual(meta.parents,[parent]);assert.deepEqual(bytes,fixture.bytes);
      attempts++;
      // Google documents 409 for a create replay with the same reserved ID.
      // Keep the duplicate-by-upload assertion: a DIFFERENT reserved ID
      // for a replay would still create a second file.
      assert.ok(reservations.has(meta.id),'POST requires a reserved provider ID');
      if(files.has(meta.id)){
        assert.equal(byUpload.get(uploadId),files.get(meta.id));replayedConflicts++;
        return json(res,{error:{code:409,message:'already exists'}},409);
      }
      assert.equal(byUpload.has(uploadId),false,'duplicate provider write with different ID');
      const id=meta.id,file={bytes:Buffer.from(bytes),meta:{...meta,id,size:String(bytes.length)}};
      if(!fixture.omitHash)file.meta.sha256Checksum=sha(bytes);
      files.set(id,file);byUpload.set(uploadId,file);uploads++;
      if(fixture.loseResponse){res.destroy();return;}
      return json(res,file.meta);
    }
    if(url.pathname.startsWith('/www.googleapis.com/drive/v3/files/')&&url.searchParams.get('alt')==='media'){
      assert.equal(req.method,'GET');
      const id=url.pathname.split('/').at(-1),file=files.get(id);assert.ok(file);
      assert.ok(['Bearer synthetic-read','Bearer synthetic-write'].includes(auth));
      mediaReads++;
      const mode=mediaMode;mediaMode=null;
      if(mode==='partial'){
        res.writeHead(206,{'Content-Type':file.meta.mimeType,'Content-Range':'bytes 0-2/'+file.bytes.length});res.end(file.bytes.subarray(0,3));return;
      }
      const bytes=mode==='wrong-type'?Buffer.from('not a binary document'):file.bytes;
      res.writeHead(200,{'Content-Type':file.meta.mimeType,'Content-Length':String(bytes.length)});
      const split=Math.min(8,bytes.length);res.write(bytes.subarray(0,split));
      if(afterChunk){const f=afterChunk;afterChunk=null;await f();}
      res.end(bytes.subarray(split));return;
    }
    throw Error('Unexpected Google fixture route');
  }
  const server=http.createServer((req,res)=>google(req,res).catch(err=>{
    providerErrors.push(err.message);if(res.headersSent)res.destroy();else json(res,{error:'provider fixture failure'},500);
  }));
  const body=(name,mimeType,bytes,options={})=>{
    const uploadId=randomUUID(),payload={fileName:name,mimeType,base64:bytes.toString('base64'),folderType:'documents',uploadId,...(options.folderName?{folderName:options.folderName}:{})};
    expected.set(uploadId,{body:payload,bytes,...options});return payload;
  };
  async function call(endpoint,actor,payload){
    const response=await fetch(endpoint.base,{method:'POST',headers:{'Content-Type':'application/json',...(actor?{Authorization:'Bearer '+actor.token}:{})},
      body:JSON.stringify(payload),redirect:'error',signal:AbortSignal.timeout(20000)});
    assert.equal(response.headers.get('cache-control'),'private, no-store');
    assert.equal(response.headers.get('x-content-type-options'),'nosniff');
    assert.equal(providerErrors.length,0,'Google fixture validation: '+providerErrors.join('; '));
    return response;
  }
  const denied=async(response,label)=>{assert.ok([403,404].includes(response.status),label+' HTTP '+response.status);assert.ok(!(await response.text()).includes('%PDF'),label+' leaked bytes');};
  async function save(payload,viewers,existing=false){
    let revision;
    if(existing){
      const list=await rpc('s2t_list_internal_documents',admin.token);
      assert.equal(list.status,200);
      revision=list.data.find(x=>x.id===payload.id)?.edit_revision;assert.ok(Number.isInteger(revision));
    }
    const response=await rpc('s2t_save_internal_document',admin.token,{p_document_id:existing?payload.id:null,
      p_payload:{...payload,...(existing?{edit_revision:revision}:{})},p_viewer_ids:viewers});
    assert.equal(response.status,200,'save metadata');docIds.add(payload.id);
  }
  async function uploaded(upload,actor,payload,expectedStatus){
    const response=await call(upload,actor,payload);assert.equal(response.status,expectedStatus,'upload '+expectedStatus);
    return response.json();
  }
  async function binary(response,bytes,mimeType,filename){
    assert.equal(response.status,200);assert.equal(response.headers.get('content-type'),mimeType);
    assert.ok(response.headers.get('content-disposition').includes("filename*=UTF-8''"+encodeURIComponent(filename)));
    assert.equal(sha(Buffer.from(await response.arrayBuffer())),sha(bytes));
  }
  try{
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(18327,'127.0.0.1',resolve);});
    const [upload,access,parallelUpload]=await Promise.all([start('drive-upload',18325),start('document-access',18326),start('drive-upload',18328)]);
    const p=body('Carta Verde – verão 🚗.pdf','application/pdf',pdf,{loseResponse:true,omitHash:true});
    for(const actor of [driver,inactive])await uploaded(upload,actor,p,403);
    await uploaded(upload,null,p,401);assert.equal(oauthCalls,0);
    await uploaded(upload,admin,{...p,mimeType:'image/png'},400);assert.equal(oauthCalls,0);
    // Keep the first independent process waiting for OAuth AFTER its DB
    // reservation, then send a second request to a different Deno runtime.
    let observedOAuth,releaseOAuth;
    const entered=new Promise(resolve=>{observedOAuth=resolve;});
    const release=new Promise(resolve=>{releaseOAuth=resolve;});
    afterOAuth=async()=>{observedOAuth();await release;};
    const first=uploaded(upload,admin,p,500);
    try{
      await Promise.race([entered,first.then(()=>{throw Error('first upload ended before OAuth gate');}),new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error('OAuth gate timeout')),5000);timer.unref();})]);
      const before=oauthCalls;
      await uploaded(parallelUpload,admin,p,409);
      await uploaded(parallelUpload,admin,{...p,fileName:'Conflicting fixture.pdf'},409);
      assert.equal(oauthCalls,before,'concurrent request must not contact provider');
      assert.equal(uploads,0);
    }finally{releaseOAuth();}
    await first;assert.equal(uploads,1);
    await uploaded(parallelUpload,admin,p,409);assert.equal(uploads,1);
    assert.equal(reservations.size,1);assert.equal(attempts,1+replayedConflicts);
    console.log('Drive transport replay: '+attempts+' POST attempt(s), '+replayedConflicts+' same-ID conflict(s), one stored file.');
    const recovered=await uploaded(upload,admin,{...p,recoverOnly:true},200);
    assert.equal(recovered.fileId,byUpload.get(p.uploadId).meta.id);
    assert.equal(uploads,1);assert.equal(reservations.size,1);assert.equal(mediaReads,1,'missing checksum required verified media read');
    const changed=Buffer.from(pdf);changed[10]^=1;
    const beforeConflict=oauthCalls;
    await uploaded(upload,admin,{...p,recoverOnly:true,base64:changed.toString('base64')},409);
    assert.equal(oauthCalls,beforeConflict);
    assert.equal(uploads,1);
    const payload={id:p.uploadId,name:'Synthetic runtime PDF',document_type:'Outros',original_file_name:p.fileName,mime_type:p.mimeType,drive_file_id:recovered.fileId};
    await save(payload,[d]);
    const read=(id,actor)=>call(access,actor,{document_id:id});
    for(const actor of [other,inactive]){
      const before=mediaReads,oauth=oauthCalls;await denied(await read(p.uploadId,actor),'no grant');assert.equal(mediaReads,before);assert.equal(oauthCalls,oauth);
    }
    await binary(await read(p.uploadId,admin),pdf,p.mimeType,p.fileName);
    await binary(await read(p.uploadId,driver),pdf,p.mimeType,p.fileName);

    // Authorization can change while OAuth or the binary stream is in flight.
    const beforeOAuthRead=mediaReads;
    afterOAuth=()=>save(payload,[o],true);
    await denied(await read(p.uploadId,driver),'revoked during OAuth');
    assert.equal(afterOAuth,null);assert.equal(mediaReads,beforeOAuthRead,'revocation must stop media request');
    await binary(await read(p.uploadId,other),pdf,p.mimeType,p.fileName);
    await save(payload,[d],true);
    afterChunk=()=>save(payload,[o],true);
    await denied(await read(p.uploadId,driver),'revoked while streaming');
    assert.equal(afterChunk,null);
    await binary(await read(p.uploadId,other),pdf,p.mimeType,p.fileName);

    mediaMode='partial';assert.equal((await read(p.uploadId,admin)).status,502);
    mediaMode='wrong-type';assert.equal((await read(p.uploadId,admin)).status,415);
    const image=body('Imagem fictícia.png','image/png',png);
    const imageResult=await uploaded(upload,admin,image,200);assert.equal(uploads,2);assert.equal(reservations.size,2);
    const imagePayload={id:image.uploadId,name:'Synthetic runtime PNG',document_type:'Outros',original_file_name:image.fileName,
      mime_type:image.mimeType,drive_file_id:imageResult.fileId};
    await save(imagePayload,[d]);
    await binary(await read(image.uploadId,driver),png,image.mimeType,image.fileName);
    await save({...imagePayload,expiry_date:'2000-01-01'},[d],true);
    const beforeExpired=mediaReads,oauthExpired=oauthCalls;
    await denied(await read(image.uploadId,driver),'expired document');
    assert.equal(mediaReads,beforeExpired);assert.equal(oauthCalls,oauthExpired);
    await binary(await read(image.uploadId,admin),png,image.mimeType,image.fileName);
    // Distinct operation IDs, two runtimes, one previously absent target folder.
    const a=body('Independent fixture A.pdf','application/pdf',pdf,{folderName:concurrentName});
    const b=body('Independent fixture B.png','image/png',png,{folderName:concurrentName});
    const [aResult,bResult]=await Promise.all([uploaded(upload,admin,a,200),uploaded(parallelUpload,admin,b,200)]);
    assert.equal(emptyLookups,2);assert.equal(folderAttempts,2);assert.equal(folderConflicts,1);
    assert.ok(createdSharedFolder);assert.notEqual(aResult.fileId,bResult.fileId);
    assert.deepEqual(byUpload.get(a.uploadId).meta.parents,[createdSharedFolder.id]);
    assert.deepEqual(byUpload.get(b.uploadId).meta.parents,[createdSharedFolder.id]);
    assert.equal(uploads,4);
    const key=sha(Buffer.from(JSON.stringify(['fleet-drive-folder-v1',folderId,concurrentName])));
    const mapping=await rpc('s2t_resolve_internal_drive_folder',admin.token,{p_folder_key:key,p_candidate_id:null});
    assert.equal(mapping.status,200);assert.equal(mapping.data,createdSharedFolder.id);
    const recoverA=await uploaded(parallelUpload,admin,{...a,recoverOnly:true},200);
    assert.equal(recoverA.fileId,aResult.fileId);assert.equal(uploads,4);assert.equal(folderAttempts,2);
    console.log('PASS two independent Deno uploads to the same initially absent folder: two folder create attempts, one same-ID conflict, one folder and two different verified files.');
    console.log('PASS real Deno HTTP runtime + Supabase SDK + local Drive HTTP fixture: signed OAuth, multipart PDF/PNG, parallel runtime reservation, lost upload and checksum fallback, private Unicode delivery, expiry, revocation during OAuth/stream and partial/type rejection.');
  }finally{
    try{
      releaseFolderLookups();
      await stop();
      if(server.listening){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
      for(const docId of docIds){
        const deleted=await request('/rest/v1/documents?id=eq.'+docId,{token:admin.token,method:'DELETE'});
        assert.equal(deleted.status,204,'clean synthetic document fixture');
      }
    }finally{fs.rmSync(dir,{recursive:true,force:true});}
  }
};

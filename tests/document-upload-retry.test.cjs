const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const recovery = require('../document-upload-recovery.js');

function harness(portalPath, failurePoint) {
  const code = fs.readFileSync(path.join(__dirname, '..', portalPath), 'utf8');
  const start = code.indexOf('function matchesPendingDocumentUpload(');
  const end = code.indexOf('function fileToBase64(', start);
  assert(start >= 0 && end > start, 'Retry logic must remain available in the portal');
  const file = { name: 'insurance.pdf', type: 'application/pdf', size: 6, bytes: 'file-A' };
  let selectedFile = file;
  const events = { uploads: 0, driveWrites: 0, uploadCalls: [], inserts: 0, updates: 0, viewerInserts: 0, recoveries: 0, insertedPayload: null, updatedPayload: null };
  let committed = false;
  let committedRevision = 1;
  const state = {
    documentContext: 'company', documents: [], vehicles: [], drivers: [],
    sessionUserId: 'admin', activeView: 'documents'
  };
  const db = {
    from(table) {
      if (table !== 'documents') throw new Error('Legacy split write attempted: '+table);
      return {select() { return { eq: (field,value) => {
        assert.equal(field,'drive_file_id');
        assert.equal(value,'validdriveid1234');
        return {maybeSingle:async()=>{
          events.recoveries++;
          if(failurePoint==='lookup')return {data:null,error:new Error('database recovery unavailable')};
          if(failurePoint==='foreign-row')return {data:{id:'unrelated-document'},error:null};
          return {data:committed?{id:committed}:null,error:null};
        }};
      }};}};
    },
    async rpc(name,{p_document_id,p_payload,p_viewer_ids}) {
      assert.equal(name,'s2t_save_internal_document');
      if(p_document_id){assert.equal(p_payload.edit_revision,committedRevision);events.updates++;events.updatedPayload=p_payload;}
      else {events.inserts++;events.insertedPayload=p_payload;assert.match(p_payload.id,/^[0-9a-f-]{36}$/i);}
      if(p_viewer_ids.length)events.viewerInserts++;
      const seen=events.inserts+events.updates;
      if(seen===1 && ['viewer','viewer-then-lost'].includes(failurePoint)){
        if(failurePoint==='viewer-then-lost'){committed=p_payload.id;committedRevision=1+new Set(p_viewer_ids).size;}
        return {data:null,error:new Error('viewer insert failed')};
      }
      if(seen===1 && ['response-lost','foreign-row'].includes(failurePoint)){
        if(failurePoint==='response-lost'){committed=p_payload.id;committedRevision=1+new Set(p_viewer_ids).size;}
        return {data:null,error:new Error('database response lost')};
      }
      if(seen===1 && ['document','lookup'].includes(failurePoint))return {data:null,error:new Error('database unavailable')};
      committed=p_document_id||p_payload.id;
      if(!p_document_id)committedRevision=1+new Set(p_viewer_ids).size;
      return {data:committed,error:null};
    },
    functions: {
      async invoke(_functionName, { body }) {
        events.uploads++;
        events.uploadCalls.push(body);
        assert.match(body.uploadId, /^[0-9a-f]{8}-[0-9a-f-]{27}$/i);
        if (!body.recoverOnly) events.driveWrites++;
        if ((failurePoint === 'upload-response-lost' && events.uploads === 1) ||
            (failurePoint === 'viewer-then-lost' && events.uploads === 2)) {
          return { data: null, error: new Error('upload response lost') };
        }
        if (failurePoint === 'upload-recovery-missing' && events.uploads === 1) {
          return { data: null, error: new Error('upload response lost') };
        }
        if (failurePoint === 'upload-recovery-missing' && body.recoverOnly) {
          return { data: { ok: false, error: 'Carregamento anterior não localizado.' }, error: null };
        }
        return { data: {
          ok: true, fileId: events.driveWrites === 1
            ? 'validdriveid1234' : 'validdriveid5678',
          fileName: body.fileName, mimeType: body.mimeType
        }, error: null };
      }
    }
  };
  const storage = new Map();
  const locks = {async request(_key, _opts, body) { return body({}); }};
  const journalApi = recovery.create({
    storage: () => ({
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key)
    }),
    locks, crypto: require('node:crypto').webcrypto
  });
  const sandbox = {
    window: {FleetDocumentRecovery: journalApi},
    state, supabaseClient: db, documentBlobCache: new Map(), showToast() {},
    validateDocumentFile() {}, fileToBase64: async file => Buffer.from(file.bytes || 'file-A').toString('base64'),
    TextEncoder, crypto: { subtle: require('node:crypto').webcrypto.subtle, randomUUID: require('node:crypto').randomUUID },
    selectors: { modalFields: { querySelector() { return { files: [selectedFile] }; } } }
  };
  vm.createContext(sandbox);
  vm.runInContext(code.slice(start, end) + `
    globalThis.testApi = {
      saveDocument, matchesPendingDocumentUpload,
      pending: () => state.pendingDocumentUpload
    };
  `, sandbox, { timeout: 1000 });
  const values = { name: 'Seguro', type: 'Carta Verde', expiryDate: '2027-01-01' };
  return { ...sandbox.testApi, sandbox, values, file, events, state, storage, setFile: nextFile => { selectedFile = nextFile; } };
}

for (const portalPath of ['app.js', 'teste/app.js']) {
  test(portalPath + ': ending a session discards the form and stops a late upload response', async () => {
    const h = harness(portalPath);
    const c = h.sandbox;
    const source = fs.readFileSync(path.join(__dirname, '..', portalPath), 'utf8');
    c.document = {querySelector: () => null};
    c.closeDocumentPreview = null;
    const picker = c.selectors.modalFields;
    let cleared = false, closed = false, finishUpload, started;
    picker.replaceChildren = () => { cleared = true; };
    c.selectors.modal = {close() {closed = true;}};
    c.state.editing = {type: 'document', id: ''};
    c.state.smartPreview = {name: 'Seguro de teste'};
    const ready = new Promise(resolve => {started = resolve;});
    c.supabaseClient.functions.invoke = () => new Promise(resolve => {finishUpload = resolve; started();});
    vm.runInContext(source.slice(source.indexOf('function resetDocumentSession('),
      source.indexOf('async function fetchDocumentBlob(')), c);
    const saving = h.saveDocument(h.values, [], '');
    await ready;
    assert.ok(c.state.pendingDriveUploadRequest);
    c.resetDocumentSession();
    assert.equal(c.state.pendingDriveUploadRequest, null);
    assert.equal(c.state.smartPreview, null);
    assert.ok(cleared && closed);
    // The same administrator can open another form in a fresh session.
    const nextReceipt = {editingId: 'other-document'};
    c.state.pendingDocumentUpload = nextReceipt;
    finishUpload({data: {ok: true, fileId: 'synthetic-drive-file'}, error: null});
    await assert.rejects(saving, /sessão/i);
    assert.strictEqual(c.state.pendingDocumentUpload, nextReceipt);
    assert.equal(h.events.inserts, 0);
    assert.equal(h.events.viewerInserts, 0);
  });

  test(portalPath + ': a late atomic save response cannot modify a new session', async () => {
    const h=harness(portalPath);let finish,started;
    const ready=new Promise(resolve=>{started=resolve;});
    h.sandbox.supabaseClient.rpc=(_name,args)=>new Promise(resolve=>{finish=()=>resolve({data:args.p_payload.id,error:null});started();});
    const saving=h.saveDocument(h.values,['driver-1'],'');
    await ready;h.state.sessionGeneration=1;const next={editingId:'new-session'};h.state.pendingDocumentUpload=next;
    finish();await assert.rejects(saving,/sessão/i);assert.strictEqual(h.state.pendingDocumentUpload,next);
  });

  test(portalPath + ': lost Drive response is reconciled without second upload', async () => {
    const h = harness(portalPath, 'upload-response-lost');
    await assert.rejects(h.saveDocument(h.values, [], ''), /Prima Guardar novamente/);
    assert.equal(h.events.uploads, 1);
    assert.equal(h.events.driveWrites, 1);
    assert.equal(h.events.inserts, 0);
    await h.saveDocument(h.values, [], '');
    assert.equal(h.events.uploads, 2);
    assert.equal(h.events.driveWrites, 1, 'Recovery must not create another Drive file');
    assert.equal(h.events.uploadCalls[0].uploadId, h.events.uploadCalls[1].uploadId);
    assert.equal(h.events.uploadCalls[0].recoverOnly, false);
    assert.equal(h.events.uploadCalls[1].recoverOnly, true);
    assert.equal(h.events.inserts, 1);
    assert.equal(h.pending(), null);
  });

  for (const failure of ['upload-response-lost', 'viewer']) {
    test(portalPath + ': reselecting identical bytes resumes a pending ' + failure, async () => {
      const h = harness(portalPath, failure);
      await assert.rejects(h.saveDocument(h.values, ['driver-1'], ''),
        failure === 'viewer' ? /viewer insert failed/ : /Prima Guardar novamente/);
      h.setFile({...h.file});
      await h.saveDocument(h.values, ['driver-1'], '');
      assert.equal(h.events.driveWrites, 1);
      assert.equal(h.events.inserts, failure === 'viewer' ? 2 : 1);
      assert.equal(h.pending(), null);
      if (failure === 'upload-response-lost') {
        assert.equal(h.events.uploadCalls[1].recoverOnly, true);
        assert.equal(h.events.uploadCalls[1].uploadId, h.events.uploadCalls[0].uploadId);
      }
    });
  }

  test(portalPath + ': a pending recovery distinguishes different bytes with identical file metadata', async () => {
    const h = harness(portalPath, 'upload-response-lost');
    await assert.rejects(h.saveDocument(h.values, [], ''), /Prima Guardar novamente/);
    h.setFile({...h.file, bytes: 'file-B'});
    await assert.rejects(h.saveDocument(h.values, [], ''), /Confirme primeiro/);
    assert.equal(h.events.uploads, 1);
    assert.equal(h.events.inserts, 0);
    h.setFile({...h.file});
    await h.saveDocument(h.values, [], '');
    assert.equal(h.events.driveWrites, 1);
  });

  test(portalPath + ': a newer unconfirmed upload takes precedence over an earlier confirmed file', async () => {
    const h = harness(portalPath, 'viewer-then-lost');
    await assert.rejects(h.saveDocument(h.values, ['driver-1'], ''), /viewer insert failed/);
    const replacement = {...h.file, bytes: 'file-B'};
    h.setFile(replacement);
    await assert.rejects(h.saveDocument(h.values, ['driver-1'], ''), /Prima Guardar novamente/);
    h.setFile(h.file);
    await assert.rejects(h.saveDocument(h.values, ['driver-1'], ''), /Confirme primeiro/);
    assert.equal(h.events.uploads, 2);
    assert.equal(h.events.updates, 0);
    h.setFile({...replacement});
    await h.saveDocument(h.values, ['driver-1'], '');
    assert.equal(h.events.driveWrites, 2);
    assert.equal(h.events.inserts, 1);
    assert.equal(h.events.updates, 1);
    assert.equal(h.events.updatedPayload.drive_file_id, 'validdriveid5678');
    assert.equal(h.events.uploadCalls[2].recoverOnly, true);
    assert.equal(h.events.uploadCalls[2].uploadId, h.events.uploadCalls[1].uploadId);
    assert.notEqual(h.events.uploadCalls[2].uploadId, h.events.uploadCalls[0].uploadId);
  });

  test(portalPath + ': failed Drive recovery must never reupload', async () => {
    const h = harness(portalPath, 'upload-recovery-missing');
    await assert.rejects(h.saveDocument(h.values, [], ''), /Prima Guardar novamente/);
    await assert.rejects(h.saveDocument(h.values, [], ''), /Carregamento anterior não localizado/);
    assert.equal(h.events.uploads, 2);
    assert.equal(h.events.driveWrites, 1);
    assert.equal(h.events.inserts, 0);
    assert.equal(h.state.pendingDriveUploadRequest?.uploadAttempted, true);
  });

  test(portalPath + ': changing file after an ambiguous Drive reply is blocked', async () => {
    const h = harness(portalPath, 'upload-response-lost');
    await assert.rejects(h.saveDocument(h.values, [], ''), /Prima Guardar novamente/);
    h.setFile({ name: 'replacement.pdf', type: 'application/pdf', size: 140 });
    await assert.rejects(h.saveDocument(h.values, [], ''), /Confirme primeiro o carregamento anterior/);
    assert.equal(h.events.driveWrites, 1);
    assert.equal(h.events.uploads, 1);
    assert.equal(h.events.inserts, 0);
  });

  test(portalPath + ': new Drive uploads do not store a direct view URL', async () => {
    const h = harness(portalPath);
    await h.saveDocument(h.values, [], '');
    assert.equal(h.events.inserts, 1);
    assert.equal(h.events.insertedPayload.drive_web_view_link, null);
    assert.equal(h.events.insertedPayload.drive_file_id, 'validdriveid1234');
  });

  test(portalPath + ': replacing a document clears the legacy direct URL', async () => {
    const h = harness(portalPath);
    h.state.documents.push({
      id: 'existing-document-1', editRevision: 1, name: 'Seguro', driveFileId: 'existingDriveFile12345',
      driveUrl: 'https://drive.google.com/file/d/legacy/view',
      fileName: 'legacy.pdf', fileType: 'application/pdf'
    });
    h.state.editing = {id:'existing-document-1',documentRevision:1};
    h.setFile({ name: 'replacement.pdf', type: 'application/pdf', size: 140 });
    // A replacement must never persist the previous external view link.
    await h.saveDocument(h.values, [], 'existing-document-1');
    assert.equal(h.events.updates, 1);
    assert.equal(h.events.updatedPayload.drive_web_view_link, null);
  });

  for (const failure of ['upload-response-lost', 'viewer']) {
    test(portalPath + ': clearing a pending replacement after ' + failure + ' cannot write the old Drive reference', async () => {
      const h = harness(portalPath, failure);
      const id = 'existing-document';
      h.state.editing = {id,documentRevision:1};
      h.state.documents.push({ id, editRevision:1, driveFileId: 'originalDriveFile' });
      await assert.rejects(h.saveDocument(h.values, ['driver-1'], id),
        failure === 'viewer' ? /viewer insert failed/ : /Prima Guardar novamente/);
      const updates = h.events.updates;
      const receipt = h.state.pendingDriveUploadRequest || h.pending();
      h.setFile(null);
      await assert.rejects(h.saveDocument(h.values, [], id), /carregamento anterior/);
      assert.equal(h.events.updates, updates);
      assert.strictEqual(h.state.pendingDriveUploadRequest || h.pending(), receipt);
      assert.equal(h.events.driveWrites, 1);
    });
  }

  test(portalPath + ': metadata-only edit retains legacy URL without creating a new Drive file', async () => {
    const h = harness(portalPath);
    const existing = {
      id: 'existing-document-1', editRevision: 1, name: 'Seguro', driveFileId: 'existingDriveFile12345',
      driveUrl: 'https://drive.google.com/file/d/legacy/view',
      fileName: 'legacy.pdf', fileType: 'application/pdf'
    };
    h.state.documents.push(existing);
    h.state.editing = {id:existing.id,documentRevision:1};
    h.setFile(null);
    await h.saveDocument(h.values, [], existing.id);
    assert.equal(h.events.uploads, 0);
    assert.equal(h.events.updates, 1);
    assert.equal(h.events.updatedPayload.drive_web_view_link, existing.driveUrl);
    assert.equal(h.events.updatedPayload.drive_file_id, existing.driveFileId);
  });

  test(portalPath + ': retry after database insert error reuses Drive file', async () => {
    const h = harness(portalPath, 'document');
    await assert.rejects(h.saveDocument(h.values, [], ''), /database unavailable/);
    await h.saveDocument(h.values, [], '');
    assert.equal(h.events.uploads, 1);
    assert.equal(h.events.inserts, 2);
    assert.equal(h.events.updates, 0);
    assert.equal(h.pending(), null);
  });

  test(portalPath + ': recovers committed document when insert response was lost', async () => {
    const h = harness(portalPath, 'response-lost');
    await assert.rejects(h.saveDocument(h.values, [], ''), /database response lost/);
    await h.saveDocument(h.values, [], '');
    assert.equal(h.events.uploads, 1);
    assert.equal(h.events.recoveries, 1);
    assert.equal(h.events.inserts, 1);
    assert.equal(h.events.updates, 1);
    assert.equal(h.pending(), null);
  });

  test(portalPath + ': failed recovery lookup stops before duplicate insert', async () => {
    const h = harness(portalPath, 'lookup');
    await assert.rejects(h.saveDocument(h.values, [], ''), /database unavailable/);
    await assert.rejects(h.saveDocument(h.values, [], ''), /Não foi possível confirmar/);
    assert.equal(h.events.uploads, 1);
    assert.equal(h.events.recoveries, 1);
    assert.equal(h.events.inserts, 1);
    assert.equal(h.events.updates, 0);
    assert.notEqual(h.pending(), null);
  });

  test(portalPath + ': switching file after lost SQL response reuses committed document', async () => {
    const h = harness(portalPath, 'response-lost');
    await assert.rejects(h.saveDocument(h.values, [], ''), /database response lost/);
    h.setFile({ name: 'replacement.pdf', type: 'application/pdf', size: 140 });
    await h.saveDocument(h.values, [], '');
    assert.equal(h.events.recoveries, 1, 'Original Drive reference must be reconciled first');
    assert.equal(h.events.uploads, 2, 'The replacement file must be uploaded once');
    assert.equal(h.events.inserts, 1, 'A second database row must not be inserted');
    assert.equal(h.events.updates, 1, 'Update the recovered document');
    assert.equal(h.pending(), null);
  });

  test(portalPath + ': changing file cannot bypass failed recovery lookup', async () => {
    const h = harness(portalPath, 'lookup');
    await assert.rejects(h.saveDocument(h.values, [], ''), /database unavailable/);
    h.setFile({ name: 'replacement.pdf', type: 'application/pdf', size: 140 });
    await assert.rejects(h.saveDocument(h.values, [], ''), /Não foi possível confirmar/);
    assert.equal(h.events.recoveries, 1);
    assert.equal(h.events.uploads, 1, 'Do not send the second file while first write is unknown');
    assert.equal(h.events.inserts, 1);
    assert.equal(h.events.updates, 0);
  });

  test(portalPath + ': switching file after rejected insert can safely create fresh row', async () => {
    const h = harness(portalPath, 'document');
    await assert.rejects(h.saveDocument(h.values, [], ''), /database unavailable/);
    h.setFile({ name: 'replacement.pdf', type: 'application/pdf', size: 140 });
    await h.saveDocument(h.values, [], '');
    assert.equal(h.events.recoveries, 1);
    assert.equal(h.events.uploads, 2);
    assert.equal(h.events.inserts, 2);
    assert.equal(h.events.updates, 0);
  });

  test(portalPath + ': retry after atomic viewer failure creates one committed row', async () => {
    const h = harness(portalPath, 'viewer');
    await assert.rejects(h.saveDocument(h.values, ['driver-1'], ''), /viewer insert failed/);
    await h.saveDocument(h.values, ['driver-1'], '');
    assert.equal(h.events.uploads, 1);
    assert.equal(h.events.inserts, 2);
    assert.equal(h.events.updates, 0);
    assert.equal(h.events.viewerInserts, 2);
    assert.equal(h.pending(), null);
  });

  test(portalPath + ': recovery never overwrites a different document with the same Drive ID',async()=>{
    const h=harness(portalPath,'foreign-row');
    await assert.rejects(h.saveDocument(h.values,[],''),/database response lost/);
    await assert.rejects(h.saveDocument(h.values,[],''),/outro documento/);
    assert.equal(h.events.inserts,1);assert.equal(h.events.updates,0);assert.equal(h.events.driveWrites,1);
  });

  test(portalPath + ': changed file or destination cannot reuse an upload receipt', () => {
    const h = harness(portalPath);
    const pending = {
      editingId: '', file: h.file, context: 'company',
      vehicleId: null, driverId: null, folderName: '', driveData: { fileId: 'a' }
    };
    assert.equal(h.matchesPendingDocumentUpload(pending, h.file, 'company', null, null, '', ''), true);
    assert.equal(h.matchesPendingDocumentUpload(pending, { ...h.file }, 'company', null, null, '', ''), false);
    assert.equal(h.matchesPendingDocumentUpload(pending, h.file, 'vehicle', null, null, '', ''), false);
    assert.equal(h.matchesPendingDocumentUpload(pending, h.file, 'company', null, null, 'other', ''), false);
    assert.equal(h.matchesPendingDocumentUpload(pending, h.file, 'company', null, null, '', 'renamed'), false);
  });
}

for (const portalPath of ['app.js', 'teste/app.js']) {
  test(portalPath + ': refreshed state cannot silently upgrade an open editing form', async () => {
    const h = harness(portalPath);
    const id = 'existing-document';
    h.state.editing = {id,documentRevision:1};
    h.state.documents.push({id,editRevision:2,driveFileId:'originalDriveFile'});
    await assert.rejects(h.saveDocument(h.values, [], id), /alterado entretanto/);
    assert.equal(h.events.uploads,0);
    assert.equal(h.events.updates,0);
  });
}

for (const portalPath of ['app.js', 'teste/app.js']) {
  test(portalPath + ': recovery retains the revision of the original grant set',async()=>{
    const h=harness(portalPath,'response-lost');
    await assert.rejects(h.saveDocument(h.values,['driver-1','driver-1','driver-2'],''),/database response lost/);
    assert.equal(h.pending().creationRevision,3);
    await h.saveDocument(h.values,[],'');
    assert.equal(h.events.updatedPayload.edit_revision,3);
    assert.equal(h.events.inserts,1);
  });
}

for (const portalPath of ['app.js', 'teste/app.js']) {
  const reload = h => {
    h.state.pendingDriveUploadRequest = null;
    h.state.pendingDocumentUpload = null;
    h.state.sessionGeneration = (h.state.sessionGeneration || 0) + 1;
    h.setFile({...h.file});
  };
  test(portalPath + ': a page reload resumes the original Drive reservation, not a second upload', async () => {
    const h = harness(portalPath, 'upload-response-lost');
    await assert.rejects(h.saveDocument(h.values, [], ''), /Prima Guardar novamente/);
    const receipt = JSON.parse([...h.storage.values()][0]);
    assert.equal(receipt.phase, 'drive');
    assert.equal(receipt.uploadId, h.events.uploadCalls[0].uploadId);
    assert.deepEqual(Object.keys(receipt).sort(), ['v','uploadId','creationId','scopeHash','editRevision','phase','intentHash','sqlRevision'].sort());
    assert.doesNotMatch(JSON.stringify(receipt), /insurance|file-A|Seguro|Carta Verde/);
    reload(h);
    await h.saveDocument(h.values, [], '');
    assert.equal(h.events.uploadCalls[1].uploadId, receipt.uploadId);
    assert.equal(h.events.uploadCalls[1].recoverOnly, true);
    assert.equal(h.events.driveWrites, 1);
    assert.equal(h.events.inserts, 1);
    assert.equal(h.storage.size, 0);
  });

  test(portalPath + ': a different file after reload cannot initiate another upload', async () => {
    const h = harness(portalPath, 'upload-response-lost');
    await assert.rejects(h.saveDocument(h.values, [], ''));
    reload(h);
    h.setFile({...h.file, bytes:'file-B'});
    await assert.rejects(h.saveDocument(h.values, [], ''), /mesmo ficheiro/);
    assert.equal(h.events.uploads, 1);
    assert.equal(h.storage.size, 1);
  });

  test(portalPath + ': a committed SQL save after reload is acknowledged without rewriting it', async () => {
    const h = harness(portalPath, 'response-lost');
    await assert.rejects(h.saveDocument(h.values, ['driver-1'], ''));
    reload(h);
    await h.saveDocument({...h.values, name:'changed'}, ['different-viewer'], '');
    assert.equal(h.events.driveWrites, 1);
    assert.equal(h.events.inserts, 1);
    assert.equal(h.events.updates, 0);
    assert.equal(h.storage.size, 0);
  });

  test(portalPath + ': an uncommitted SQL save resumes only with identical metadata and recipients', async () => {
    const h = harness(portalPath, 'document');
    await assert.rejects(h.saveDocument(h.values, ['driver-1','driver-2'], ''));
    reload(h);
    await assert.rejects(h.saveDocument({...h.values, name:'different'}, ['driver-1'], ''), /mesmos dados e destinatários/);
    assert.equal(h.events.inserts, 1);
    assert.equal(h.events.driveWrites, 1);
    await h.saveDocument(h.values, ['driver-2','driver-1'], '');
    assert.equal(h.events.inserts, 2);
    assert.equal(h.events.driveWrites, 1);
    assert.equal(h.storage.size, 0);
  });

  test(portalPath + ': failure to persist a receipt prevents the first Drive upload', async () => {
    const h = harness(portalPath);
    h.sandbox.window.FleetDocumentRecovery = recovery.create({
      storage: () => ({getItem:()=>null,setItem:()=>{throw new Error('quota');}}),
      locks:{async request(_key,_opts,body){return body({});}},
      crypto:require('node:crypto').webcrypto
    });
    await assert.rejects(h.saveDocument(h.values, [], ''), /registo de recuperação/);
    assert.equal(h.events.uploads, 0);
    assert.equal(h.events.inserts, 0);
  });
}

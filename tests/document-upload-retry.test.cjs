const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function harness(portalPath, failurePoint) {
  const code = fs.readFileSync(path.join(__dirname, '..', portalPath), 'utf8');
  const start = code.indexOf('function matchesPendingDocumentUpload(');
  const end = code.indexOf('function fileToBase64(', start);
  assert(start >= 0 && end > start, 'Retry logic must remain available in the portal');
  const file = { name: 'insurance.pdf', type: 'application/pdf', size: 6, bytes: 'file-A' };
  let selectedFile = file;
  const events = { uploads: 0, driveWrites: 0, uploadCalls: [], inserts: 0, updates: 0, viewerInserts: 0, recoveries: 0, insertedPayload: null, updatedPayload: null };
  let committed = false;
  const state = {
    documentContext: 'company', documents: [], vehicles: [], drivers: [],
    sessionUserId: 'admin', activeView: 'documents'
  };
  const db = {
    from(table) {
      if (table === 'documents') return {
        insert(payload) {
          events.insertedPayload = payload;
          events.inserts++;
          return { select: () => ({ single: async () => {
            if (events.inserts === 1 && failurePoint === 'response-lost') {
              committed = true;
              return { data: null, error: new Error('database response lost') };
            }
            if (events.inserts === 1 && ['document', 'lookup'].includes(failurePoint)) {
              return { data: null, error: new Error('database unavailable') };
            }
            committed = true;
            return { data: { id: 'doc-created-1' }, error: null };
          } }) };
        },
        select() {
          return { eq: (field, value) => {
            assert.equal(field, 'drive_file_id');
            assert.equal(value, 'validdriveid1234');
            return { maybeSingle: async () => {
              events.recoveries++;
              if (failurePoint === 'lookup') {
                return { data: null, error: new Error('database recovery unavailable') };
              }
              return { data: committed ? { id: 'doc-created-1' } : null, error: null };
            } };
          } };
        },
        update(payload) {
          events.updatedPayload = payload;
          events.updates++;
          return { eq: () => ({ select: () => ({ single: async () => ({
            data: { id: 'doc-created-1' }, error: null
          }) }) }) };
        }
      };
      if (table === 'document_viewers') return {
        select() { return { eq: async () => ({ data: [], error: null }) }; },
        delete() { return { eq: () => ({ in: async () => ({ error: null }) }) }; },
        upsert() {
          events.viewerInserts++;
          return Promise.resolve({
            error: ['viewer', 'viewer-then-lost'].includes(failurePoint) && events.viewerInserts === 1
              ? new Error('viewer insert failed') : null
          });
        }
      };
      throw new Error('Unexpected table: ' + table);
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
  const sandbox = {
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
  return { ...sandbox.testApi, sandbox, values, file, events, state, setFile: nextFile => { selectedFile = nextFile; } };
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

  test(portalPath + ': a pending viewer read cannot start a permissions change in another session', async () => {
    const h = harness(portalPath);
    const db = h.sandbox.supabaseClient;
    const from = db.from.bind(db);
    let finishRead, started;
    const ready = new Promise(resolve => {started = resolve;});
    db.from = table => {
      const query = from(table);
      if (table === 'document_viewers') query.select = () => ({
        eq: () => new Promise(resolve => {finishRead = resolve; started();})
      });
      return query;
    };
    const saving = h.saveDocument(h.values, ['driver-1'], '');
    await ready;
    h.state.sessionGeneration = 1;
    finishRead({data: [], error: null});
    await assert.rejects(saving, /sessão/i);
    assert.equal(h.events.viewerInserts, 0);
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
      assert.equal(h.events.inserts, 1);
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
      id: 'existing-document-1', name: 'Seguro', driveFileId: 'existingDriveFile12345',
      driveUrl: 'https://drive.google.com/file/d/legacy/view',
      fileName: 'legacy.pdf', fileType: 'application/pdf'
    });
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
      h.state.documents.push({ id, driveFileId: 'originalDriveFile' });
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
      id: 'existing-document-1', name: 'Seguro', driveFileId: 'existingDriveFile12345',
      driveUrl: 'https://drive.google.com/file/d/legacy/view',
      fileName: 'legacy.pdf', fileType: 'application/pdf'
    };
    h.state.documents.push(existing);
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

  test(portalPath + ': retry after viewer failure updates existing row', async () => {
    const h = harness(portalPath, 'viewer');
    await assert.rejects(h.saveDocument(h.values, ['driver-1'], ''), /viewer insert failed/);
    await h.saveDocument(h.values, ['driver-1'], '');
    assert.equal(h.events.uploads, 1);
    assert.equal(h.events.inserts, 1);
    assert.equal(h.events.updates, 1);
    assert.equal(h.events.viewerInserts, 2);
    assert.equal(h.pending(), null);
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

const {documentRecoveryWindow} = require('./fixtures/document-recovery.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function makeHarness(portal, initialViewers, options = {}) {
  const code = fs.readFileSync(path.join(__dirname, '..', portal), 'utf8');
  const start = code.indexOf('function matchesPendingDocumentUpload(');
  const end = code.indexOf('function fileToBase64(', start);
  assert(start >= 0 && end > start, 'Document editing and permissions code must be available');
  const saved = new Map(initialViewers.map(item => [item.driver_id, item.can_view]));
  const events = { reads: 0, revoked: [], granted: [], documentUpdates: 0 };
  const doc = {
    id: 'document-1', editRevision: 1, name: 'Seguro', type: 'Carta Verde',
    driveFileId: 'drivefile12345', fileName: 'seguro.pdf', fileType: 'application/pdf'
  };
  const state = {
    editing: {id:doc.id,documentRevision:1}, documents: [doc], documentContext: options.context || 'company',
    vehicles: [], drivers: options.context === 'driver' ? [{ id: 'driver-owner' }] : [], sessionUserId: 'administrator', activeView: 'documents'
  };
  const db = {
    from(table) {throw Error('Legacy split write attempted: '+table);},
    async rpc(name,{p_document_id,p_payload,p_viewer_ids}) {
      assert.equal(name,'s2t_save_internal_document');
      assert.equal(p_document_id,doc.id);
      if(options.readFailure)return {data:null,error:Error('viewer read unavailable')};
      events.reads++;
      const requested=new Set(p_viewer_ids);
      const revoke=[...saved.keys()].filter(id=>!requested.has(id));
      const grant=[...requested].filter(id=>saved.get(id)!==true);
      if(options.grantFailure)return {data:null,error:Error('viewer grant unavailable')};
      events.documentUpdates++;events.revoked.push(...revoke);events.granted.push(...grant);
      for(const id of revoke)saved.delete(id);
      for(const id of grant)saved.set(id,true);
      return {data:doc.id,error:null};
    }
  };
  const sandbox = {
    state, supabaseClient: db, documentBlobCache: new Map(),
    selectors: { modalFields: { querySelector: () => ({ files: [] }) } },
    validateDocumentFile() {}, showToast() {}
  };
  sandbox.window = documentRecoveryWindow();
  vm.createContext(sandbox);
  vm.runInContext(code.slice(start, end), sandbox);
  const save = selected => sandbox.saveDocument({ name: 'Seguro', type: 'Carta Verde', driverId: options.context === 'driver' ? 'driver-owner' : undefined }, selected, doc.id);
  return { save, saved, events };
}

for (const portal of ['app.js', 'teste/app.js']) {
  test(portal + ': unchanged authorizations stay intact', async () => {
    const h = makeHarness(portal, [{ driver_id: 'a', can_view: true }]);
    await h.save(['a']);
    assert.equal(h.events.reads, 1);
    assert.deepEqual(h.events.revoked, []);
    assert.deepEqual(h.events.granted, []);
    assert.equal(h.saved.get('a'), true);
  });

  test(portal + ': grant and revoke only changed permissions', async () => {
    const h = makeHarness(portal, [
      { driver_id: 'a', can_view: true }, { driver_id: 'b', can_view: true },
      { driver_id: 'c', can_view: false }
    ]);
    await h.save(['a', 'c', 'd']);
    assert.deepEqual(h.events.revoked, ['b']);
    assert.deepEqual(h.events.granted, ['c', 'd']);
    assert.deepEqual([...h.saved].sort(), [['a', true], ['c', true], ['d', true]]);
  });

  test(portal + ': failed grant preserves unchanged existing permissions', async () => {
    const h = makeHarness(portal, [{ driver_id: 'a', can_view: true }], { grantFailure: true });
    await assert.rejects(h.save(['a', 'b']), /viewer grant unavailable/);
    assert.deepEqual(h.events.revoked, []);
    assert.deepEqual(h.events.granted, []);
    assert.equal(h.events.documentUpdates,0);
    assert.equal(h.saved.get('a'), true);
    assert.equal(h.saved.has('b'), false);
  });

  test(portal + ': failed permission read cannot delete authorizations', async () => {
    const h = makeHarness(portal, [{ driver_id: 'a', can_view: true }], { readFailure: true });
    await assert.rejects(h.save([]), /viewer read unavailable/);
    assert.deepEqual(h.events.revoked, []);
    assert.deepEqual(h.events.granted, []);
    assert.equal(h.saved.get('a'), true);
  });

  test(portal + ': personal documents do not inherit explicit grants', async () => {
    const h = makeHarness(portal, [{ driver_id: 'a', can_view: true }], { context: 'driver' });
    await h.save(['a']);
    assert.equal(h.saved.has('a'), false);
    assert.deepEqual(h.events.revoked, ['a']);
    assert.deepEqual(h.events.granted, []);
  });
}

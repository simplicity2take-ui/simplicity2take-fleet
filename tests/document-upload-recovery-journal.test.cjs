const test = require('node:test');
const assert = require('node:assert/strict');
const {webcrypto, randomUUID} = require('node:crypto');
const {create} = require('../document-upload-recovery.js');

function fixture() {
  const values = new Map(), held = new Set();
  const locks = {async request(key, options, body) {
    assert.deepEqual(options, {mode:'exclusive', ifAvailable:true});
    if (held.has(key)) return body(null);
    held.add(key);
    try { return await body({}); } finally { held.delete(key); }
  }};
  const storage = () => ({
    getItem: key => values.get(key) ?? null,
    setItem: (key,value) => values.set(key,value),
    removeItem: key => values.delete(key)
  });
  return {values, api:create({storage,locks,crypto:webcrypto}),
    another:create({storage,locks,crypto:webcrypto})};
}
const receipt = () => ({
  v:1, uploadId:randomUUID(), creationId:randomUUID(), scopeHash:'a'.repeat(64),
  editRevision:null, phase:'drive', intentHash:null, sqlRevision:null
});
test('browser journal survives replacement of a portal instance and isolates administrators',async()=>{
  const {api,another,values} = fixture();
  const r = receipt();
  await api.run('administrator-A',j=>j.write({...r,name:'must not be retained'}));
  assert.equal(values.size,1);
  assert.doesNotMatch([...values.keys()][0],/administrator-A/);
  await another.run('administrator-B',j=>assert.equal(j.read(),null));
  await another.run('administrator-A',j=>{
    assert.deepEqual(j.read(),r);
    assert.throws(()=>j.clear(randomUUID()),/registo de recuperação/);
    j.clear(r.uploadId);
  });
  assert.equal(values.size,0);
});
test('simultaneous tabs cannot both start an upload for the same account',async()=>{
  const {api,another} = fixture();
  let release,ready;
  const locked = new Promise(resolve=>ready=resolve);
  const gate = new Promise(resolve=>release=resolve);
  const run = api.run('administrator-A',async()=>{ready();await gate;});
  await locked;
  await assert.rejects(another.run('administrator-A',()=>assert.fail('second tab started')),/gravação de documento em curso/);
  await another.run('administrator-B',()=>{});
  release();await run;
});
test('malformed browser receipt fails closed and is not silently discarded',async()=>{
  const {api,values}=fixture();
  await api.run('administrator-A',j=>j.write(receipt()));
  const key=[...values.keys()][0];
  for(const malformed of ['bad JSON','{}',JSON.stringify({...receipt(),phase:'unknown'})]){
    values.set(key,malformed);
    await assert.rejects(api.run('administrator-A',j=>j.read()),/registo de recuperação/);
    assert.equal(values.get(key),malformed);
  }
});
test('missing cross-tab lock capability blocks an unsafe write',async()=>{
  const api=create({storage:()=>assert.fail('storage accessed'),locks:null,crypto:webcrypto});
  await assert.rejects(api.run('administrator-A',()=>assert.fail('started')),/navegador/);
});

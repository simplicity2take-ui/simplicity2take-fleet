const test = require('node:test');
const assert = require('node:assert/strict');
const { createPdfLoader } = require('../smartdocs-reader.js');
const valid = () => ({ version: '4.10.38', getDocument() {}, GlobalWorkerOptions: {} });

test('PDF loader retries a failed import and shares an in-flight load', async () => {
  const target = {};
  let calls = 0, finish;
  const loader = createPdfLoader(target, url => {
    assert.match(url, /4\.10\.38\/legacy\/build\/pdf\.min\.mjs$/);
    if (++calls === 1) return Promise.reject(Error('offline'));
    return new Promise(resolve => { finish = resolve; });
  });
  await assert.rejects(loader(), /offline/);
  const first = loader(), second = loader();
  assert.equal(first, second);
  await Promise.resolve();
  const reader = valid();
  finish(reader);
  assert.equal(await first, reader);
  assert.equal(await second, reader);
  assert.equal(target.pdfjsLib, reader);
  assert.match(reader.GlobalWorkerOptions.workerSrc, /4\.10\.38\/legacy\/build\/pdf\.worker\.min\.mjs$/);
  assert.equal(await loader(), reader);
  assert.equal(calls, 2);
});

test('PDF loader refuses an incompatible preloaded or imported version', async () => {
  const target = {pdfjsLib: {...valid(),version:'3.11.174'}};
  let calls = 0;
  const loader = createPdfLoader(target, async () => ++calls === 1 ? {...valid(),version:'4.1.392'} : valid());
  await assert.rejects(loader(), /incompatível/);
  assert.equal(target.pdfjsLib.version, '3.11.174');
  assert.equal((await loader()).version, '4.10.38');
  assert.equal(calls, 2);
});

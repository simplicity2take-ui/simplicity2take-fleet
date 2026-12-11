const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');

for (const name of ['app.js', 'teste/app.js', 'smartdocs-reader.js']) {
  test(name + ': every PDF.js document load disables dynamic evaluation', () => {
    const calls = [...source(name).matchAll(/\.getDocument\(\{([^}]+)\}\)/g)];
    assert.equal(calls.length, 1);
    assert.match(calls[0][1], /\bisEvalSupported:\s*false\b/);
  });
}

test('SmartDocs passes the mitigation while extracting text from a fictitious PDF', async () => {
  const bytes = new ArrayBuffer(8);
  let options, destroyed = false;
  const reader = {
    version: "4.10.38",
    GlobalWorkerOptions: {},
    getDocument(value) {
      options = value;
      return { promise: Promise.resolve({
        numPages: 1,
        getPage: async () => ({
          getTextContent: async () => ({ items: [{ str: 'Carta Verde documento fictício para verificar a leitura automática de PDF' }] }),
          cleanup() {}
        }),
        destroy: async () => { destroyed = true; }
      })};
    }
  };
  const window = { pdfjsLib: reader };
  vm.runInNewContext(source('smartdocs-reader.js'), { window });
  const result = await window.FleetDocumentReader.read({ name: 'fixture.pdf', type: 'application/pdf', arrayBuffer: async () => bytes }, 'vehicle', () => {});
  assert.equal(options.data, bytes);
  assert.equal(options.isEvalSupported, false);
  assert.equal(result.contentRead, true);
  assert.equal(result.pagesRead, 1);
  assert.equal(destroyed, true);
});

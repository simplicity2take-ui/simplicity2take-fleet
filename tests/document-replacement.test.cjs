const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

for (const portal of ['app.js', 'teste/app.js']) {
  test(portal + ': clearing a replacement restores the metadata of the current file', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', portal), 'utf8');
    const original = { name: 'Título editado antes da escolha', type: 'Contrato', expiryDate: '2025-02-01' };
    const fields = Object.fromEntries(Object.entries(original).map(([name, value]) =>
      ['[name="' + name + '"]', { value, addEventListener() {} }]));
    let change, finishReading;
    const file = { name: 'Outro.pdf', type: 'application/pdf', size: 10 };
    const picker = { isConnected: true, files: [], addEventListener(name, fn) { change = fn; } };
    const button = {};
    const panel = {};
    const state = { documentContext: 'company', vehicles: [], drivers: [] };
    const ctx = vm.createContext({
      state, selectors: { modal: {open: true}, form: {querySelector: () => button},
        modalFields: {querySelector: s => s === 'input[name="file"]' ? picker : fields[s]} },
      $: () => panel, updateSmartValidityStatus() {}, escapeHtml: String,
      analyseFileName: () => ({name: 'Outro', type: 'Outros'}),
      window: {FleetDocumentReader: {read: () => new Promise(resolve => { finishReading = resolve; })}}
    });
    for (const name of ['applySmartPreview', 'validateDocumentFile', 'wireSmartDocsUpload']) {
      const start = source.indexOf('function ' + name + '(');
      vm.runInContext(source.slice(start, source.indexOf('\n}', start) + 2), ctx);
    }
    vm.runInContext('let documentAnalysisRun = 0', ctx);
    ctx.wireSmartDocsUpload();
    const read = { type: 'Documento Fiscal', expiryDate: '2030-07-01' };
    for (const stage of ['finished', 'reading', 'invalid']) {
      picker.files = [file];
      const analysis = change();
      if (stage !== 'reading') {
        finishReading(read);
        await analysis;
        assert.equal(fields['[name="expiryDate"]'].value, read.expiryDate);
      }
      if (stage === 'invalid') {
        picker.files = [{...file, size: 0}];
        await change();
        assert.equal(button.disabled, true);
      }
      picker.files = [];
      await change();
      if (stage === 'reading') { finishReading(read); await analysis; }
      for (const [name, value] of Object.entries(original)) {
        assert.equal(fields['[name="' + name + '"]'].value, value, stage + ' ' + name);
      }
      assert.equal(state.smartPreview, null);
      assert.match(panel.textContent, /sem ficheiro/);
      assert.equal(button.disabled, false);
    }
  });
}

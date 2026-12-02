const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

for (const file of ['app.js','teste/app.js']) {
  for (const scope of ['vehicle','driver']) {
    test(file+' keeps ambiguous '+scope+' uploads unassigned and respects a chosen destination', async () => {
      const source = fs.readFileSync(path.join(__dirname,'..',file),'utf8');
      const vehicles = [{id:'a',plate:'AA-00-AA'},{id:'b',plate:'BB-11-BB'}];
      const drivers = [{id:'a',name:'João Silva'},{id:'b',name:'Ana Costa'}];
      const state = {vehicles,drivers,documents:[],documentContext:scope};
      const events = {};
      const owner = {value:'',addEventListener:(name,fn)=>events['owner-'+name]=fn};
      const input = {isConnected:true,addEventListener:(name,fn)=>events[name]=fn};
      const ownerField = scope+'Id';
      const ctx = vm.createContext({state, selectors:{modal:{open:true},
        modalFields:{querySelector:s=>s==='input[name="file"]'?input:s==='[name="'+ownerField+'"]'?owner:null},
        form:{querySelector:()=>({})}},window:{FleetDocumentReader:{read:async()=>({})}},
        $:()=>({}), updateSmartValidityStatus(){}, checkList:()=>'', field:()=>'', escapeHtml:String,
        applySmartPreview(p){if(p[ownerField]) owner.value=p[ownerField];}});
      for(const name of ['normalizeText','normalizePlate','documentWords','findVehicleFromFilename','findDriverFromFilename','smartDocumentScope','smartDateFromFilename','analyseFileName','wireSmartDocsUpload','validateDocumentFile','modalFields','selectField']) {
        const start=source.indexOf('function '+name+'(');
        vm.runInContext(source.slice(start,source.indexOf('\n}',start)+2),ctx);
      }
      vm.runInContext(source.slice(source.indexOf('const documentTypes ='),source.indexOf('const navByRole')),ctx);
      ctx.vehicleDocumentCategory=value=>value;
      vm.runInContext('let documentAnalysisRun = 0',ctx);
      ctx.wireSmartDocsUpload();
      const names=scope==='vehicle'?['DUA AA00AA','DUA BB11BB']:['Contrato Joao Silva','Contrato Ana Costa'];
      async function choose(filename) {
        input.files=[{name:filename+'.pdf',type:'application/pdf',size:10}];
        await events.change();
      }
      await choose(names.join(' '));
      assert.equal(owner.value,'');
      await choose(names[0]);
      assert.equal(owner.value,'a');
      await choose(names[1]);
      assert.equal(owner.value,'b');
      await choose(names.join(' '));
      assert.equal(owner.value,'');
      if (scope === 'vehicle') {
        await choose('Licença_TVDE_AA-00-AA');
        assert.equal(state.smartPreview.type, 'Licença TVDE');
        assert.equal(owner.value, 'a');
        state.documentContext = 'company';
        const companyLicence = ctx.analyseFileName('Licença_TVDE_AA-00-AA.pdf');
        assert.equal(companyLicence.type, 'Licença / Alvará');
        assert.equal(companyLicence.vehicleId, '');
        state.documentContext = scope;
      }
      const partialNames = scope==='vehicle'
        ? ['DUA XAA00AA9','DUA XAA-00-AA','DUA AA00AA9']
        : ['Contrato Joao Silvano','Contrato XJoao Silva','Contrato Joao Silva2'];
      for (const filename of partialNames) {
        await choose(filename);
        assert.equal(owner.value,'',filename);
      }
      const separatedNames = scope==='vehicle'
        ? ['DUA_aa-00-aa_2026','DUA (AA 00 AA)']
        : ['Contrato_João-Silva_2026','Contrato (JOÃO.SILVA)'];
      for (const filename of separatedNames) {
        await choose(filename);
        assert.equal(owner.value,'a',filename);
      }
      const roster=scope==='vehicle'?vehicles:drivers;
      roster.reverse();
      await choose(names.join(' '));
      assert.equal(owner.value,'');
      roster.push(scope==='vehicle'?{id:'duplicate',plate:'aa00aa'}:{id:'duplicate',name:'Joao Silva'});
      await choose(names[0]);
      assert.equal(owner.value,'');
      owner.value='b';
      events['owner-change']?.();
      await choose(names[0]);
      assert.equal(owner.value,'b');
      const form=ctx.modalFields('document','');
      assert.match(form,new RegExp('<select name="'+ownerField+'" required><option value="" selected>'));
    });
  }
}

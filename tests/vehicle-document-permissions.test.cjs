const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function portal(file) {
  const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  let now = Date.parse('2026-07-10T22:59:59Z');
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  const records = {
    drivers: [{ id: 'a', profile_id: 'p', status: 'Ativo' }],
    vehicles: [{ id: 'old' }, { id: 'new' }, { id: 'no-start' }, { id: 'revoked-car' }],
    vehicle_assignments: [
      { vehicle_id: 'old', driver_id: 'a', active_from: '2026-07-01', active_until: '2026-07-10' },
      { vehicle_id: 'new', driver_id: 'a', active_from: '2026-07-11', active_until: null },
      { vehicle_id: 'no-start', driver_id: 'a', active_from: null, active_until: null },
      { vehicle_id: 'revoked-car', driver_id: 'a', active: false, active_from: '2026-07-01', active_until: null },
    ],
    documents: [
      { id: 'own', driver_id: 'a' }, { id: 'foreign', driver_id: 'b' },
      { id: 'expired', driver_id: 'a', expiry_date: '2026-07-09' },
      { id: 'last-day', driver_id: 'a', expiry_date: '2026-07-10' },
      { id: 'old-car', vehicle_id: 'old' }, { id: 'new-car', vehicle_id: 'new' },
      { id: 'unknown-start', vehicle_id: 'no-start' },
      { id: 'revoked-car-doc', vehicle_id: 'revoked-car' },
      { id: 'mixed', driver_id: 'a', vehicle_id: 'old' },
      { id: 'company' }, { id: 'revoked' },
    ],
    document_viewers: ['foreign', 'company', 'new-car', 'mixed', 'revoked'].map(id => ({
      driver_id: 'a', document_id: id, can_view: id !== 'revoked',
    })),
  };
  const state = { profile: { id: 'p', role: 'driver', status: 'Ativo' } };
  const ctx = vm.createContext({
    Date: Clock, Intl, state, vehicleOdometer: () => "Sem leitura",
    loadPlatformTripRecords: async () => ({ data: [] }),
    supabaseClient: {
    async rpc(name) {
      assert.equal(name,'s2t_list_internal_documents');
      return {data: records.documents.map(doc=>({...doc,edit_revision:1,
        viewer_driver_ids:records.document_viewers.filter(grant=>grant.document_id===doc.id&&grant.can_view===true).map(grant=>grant.driver_id)})),error:null};
    },
    from(table) {
      assert.ok(!['documents','document_viewers'].includes(table),'split document read');
      const query = {
        select: () => query, eq: () => query, order: () => query, limit: () => query,
        then(resolve) { resolve({ data: records[table] || [], error: null }); },
      };
      return query;
    } },
  });
  for (const [start, end] of [
    ['function currentUser(', 'async function loadPlatformTripRecords('],
    ['async function loadBackendData(', 'function escapeHtml('],
    ['function driverDocuments(', 'function showToast('],
    ['function localDay(', 'function reportDayShift('],
  ]) vm.runInContext(source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start))), ctx);
  for (const name of ['escapeHtml','vehicleDocumentCategory','vehicleDocumentSlot','vehicleDocumentsPanel','vehicleRow','driverName']) {
    const start = source.indexOf('function '+name+'(');
    vm.runInContext(source.slice(start,source.indexOf('\n}',start)+2),ctx);
  }
  vm.runInContext(source.match(/const vehicleDocumentTypes = [^;]+;/)[0],ctx);
  return { ctx, state, ids: () => Array.from(ctx.visibleDocuments(), d => d.id).sort(),
    advance: () => { now += 1000; } };
}

for (const file of ['app.js', 'teste/app.js']) {
  test(file + ' discards a pending list refresh when the session changes', async () => {
    const {ctx, state} = portal(file);
    const refresh = ctx.loadBackendData();
    state.sessionGeneration = 1;
    const nextDocuments = [];
    state.documents = nextDocuments;
    await assert.rejects(refresh, /sessão/i);
    assert.strictEqual(state.documents, nextDocuments);
  });
  test(file + ' rejects incomplete document snapshots before replacing cached data', async () => {
    const {ctx,state} = portal(file);
    await ctx.loadBackendData();
    const previous=state.documents;
    for(const invalid of [{id:'unsafe',edit_revision:1},{id:'unsafe',viewer_driver_ids:[]}]){
      ctx.supabaseClient.rpc=async()=>({data:[invalid],error:null});
      await assert.rejects(ctx.loadBackendData(),/permissões na mesma versão/);
      assert.strictEqual(state.documents,previous);
    }
  });
  test(file + ' filters document ownership and rechecks cached assignments at Lisbon midnight', async () => {
    const { ctx, state, ids, advance } = portal(file);
    await ctx.loadBackendData();
    assert.deepEqual(ids(), ['company', 'last-day', 'old-car', 'own']);
    advance();
    assert.deepEqual(ids(), ['company', 'new-car', 'own']);
    state.profile.role = 'admin';
    assert.equal(ids().length, 11);
    assert.deepEqual(Array.from(state.vehicles.find(vehicle => vehicle.id === 'no-start').driverIds), ['a']);
  });
  test(file + ' shows the vehicle TVDE licence only within the assigned vehicle and validity period', async () => {
    const {ctx,state,advance} = portal(file);
    await ctx.loadBackendData();
    const vehicle = state.vehicles.find(item => item.id === 'old');
    const licence = {id:'licence',type:'Licença TVDE',vehicleId:'old',name:'Licença de teste',expiryDate:'2026-07-10'};
    state.documents = [licence,{...licence,id:'other-car',vehicleId:'new'},
      {...licence,id:'expired-licence',expiryDate:'2026-07-09'}];
    const panel = () => ctx.vehicleDocumentsPanel(vehicle);
    assert.match(panel(),/data-open-doc="licence"/);
    assert.doesNotMatch(panel(),/data-open-doc="(?:other-car|expired-licence)"/);
    advance();
    assert.doesNotMatch(panel(),/data-open-doc=/);
    state.profile.role = 'admin';
    assert.match(panel(),/data-open-doc="expired-licence"/);
    assert.match(ctx.vehicleRow(vehicle,true),/data-open-doc="licence"/);
    assert.match(panel(),/data-doc-type="Licença TVDE"/);
    assert.ok(vm.runInContext('vehicleDocumentTypes.includes("Licença TVDE")',ctx));
  });
  test(file + ' uses selectable vehicle categories for legacy records, uploads and SmartDocs', async () => {
    const {ctx,state} = portal(file);
    await ctx.loadBackendData();
    state.profile.role = 'admin';
    state.documentContext = 'vehicle';
    const vehicle = state.vehicles.find(item => item.id === 'old');
    const source = fs.readFileSync(path.join(__dirname,'..',file),'utf8');
    for (const name of ['openVehicleDocumentModal','applySmartPreview']) {
      const start = source.indexOf('function '+name+'(');
      vm.runInContext(source.slice(start,source.indexOf('\n}',start)+2),ctx);
    }
    const options = vm.runInContext('vehicleDocumentTypes.map(value=>({value}))',ctx);
    const select = {tagName:'SELECT',options,
      set value(value){this.selected=options.some(option=>option.value===value)?value:'';},
      get value(){return this.selected;}};
    ctx.selectors={modalFields:{querySelector:selector=>selector==='[name="type"]'?select:null}};
    ctx.openModal=()=>true;
    ctx.$=()=>({});
    for (const [legacy,category] of [['Seguro','Condições Particulares'],['IPO','Inspeção (INSP)']]) {
      state.documents=[{id:'current',type:category,vehicleId:vehicle.id}];
      const panel=ctx.vehicleDocumentsPanel(vehicle);
      const slot=panel.match(/<div class="vehicle-document-slot">[\s\S]*?data-doc-type="([^"]+)"/);
      assert.ok(slot);
      ctx.openVehicleDocumentModal(vehicle.id,slot[1]);
      assert.equal(select.value,category);
      assert.ok(!panel.includes('data-doc-type="'+legacy+'"'));
      state.documents.push({id:'historic',type:legacy,vehicleId:vehicle.id});
      const both=ctx.vehicleDocumentsPanel(vehicle);
      for(const id of ['current','historic']) assert.equal(both.split('data-open-doc="'+id+'"').length,2);
      select.value='DUA';
      ctx.applySmartPreview({type:legacy,scope:'vehicle'});
      assert.equal(select.value,category);
    }
  });
  test(file + ' requires an active driver linked to the signed-in driver profile', async () => {
    const { ctx, state, ids } = portal(file);
    await ctx.loadBackendData();
    state.profile.status = 'Inativo';
    assert.deepEqual(ids(), []);
    state.profile.status = 'Ativo';
    state.profile.role = 'candidate';
    assert.deepEqual(ids(), []);
    state.profile.role = 'driver';
    state.drivers[0].raw.status = null;
    assert.deepEqual(ids(), []);
    state.drivers[0].raw.status = 'Ativo';
    state.profile.driver_id = 'a';
    state.profile.id = 'other-profile';
    assert.deepEqual(ids(), []);
  });
}

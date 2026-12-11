// Isolated end-to-end contract: actual portal functions + actual Edge handler +
// actual migrated PostgreSQL (PGlite). Only auth, transport and provider are fixtures.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {stripTypeScriptTypes}=require('node:module');
const {webcrypto:crypto}=require('node:crypto');
const {PGlite}=require('../tools/driver-lifecycle-tests/node_modules/@electric-sql/pglite');
const base='../supabase/functions/bolt-sync/';
const handlerCode=stripTypeScriptTypes(fs.readFileSync(require.resolve(base+'handler.ts'),'utf8').replace(/^import .*;$/gm,'').replace('export async function','async function'));

for(const portal of ['app.js','teste/app.js']) test(portal+' reconciles real transactional receipts and recovery with fictitious provider',async t=>{
  const db=new PGlite(); t.after(()=>db.close());
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE TABLE drivers(id uuid primary key default gen_random_uuid(),full_name text,email text,phone text,status text,
      bolt_driver_uuid text,bolt_partner_uuid text,bolt_last_synced_at timestamptz,check(full_name <> 'FAIL'));
    CREATE TABLE vehicles(id uuid primary key default gen_random_uuid(),plate text unique,model text,vehicle_year integer,
      vin text,status text,bolt_vehicle_uuid text,bolt_last_synced_at timestamptz);
    CREATE TABLE vehicle_assignments(id uuid primary key default gen_random_uuid(),driver_id uuid references drivers(id),
      vehicle_id uuid references vehicles(id),active boolean,active_from date,active_until date,source text);
    GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO service_role;
  `);
  for(const name of ['20261209110000_internal_bolt_assignment_rpc.sql','20261209120000_internal_bolt_atomic_apply.sql',
    '20261209130000_internal_bolt_operation_gate.sql','20261209140000_internal_bolt_operation_recovery.sql','20261209150000_internal_bolt_unreserved_recovery.sql','20261209160000_internal_bolt_private_apply.sql'])
    await db.exec(fs.readFileSync(require.resolve('../supabase/migrations/'+name),'utf8'));
  const actor='12345678-1234-4123-8123-123456789def';
  let role='admin',status='Ativo',writes=false,recovery=false,failDriver=false,loseApply=false,loseCancel=false,dropBeforeReservation=false;
  const calls=[],provider=[],notices=[];
  const storage=new Map(),localStorage={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
  const sql=(q,args=[])=>db.query(q,args);
  const createClient=()=>({
    auth:{getUser:async()=>({data:{user:{id:actor}}})},
    from(table){
      assert.ok(['profiles','s2t_internal_bolt_apply_receipts','s2t_internal_bolt_operations'].includes(table));
      let cols,field,value;
      return {select(c){cols=c;return this;},eq(f,v){field=f;value=v;return this;},async maybeSingle(){
        if(table==='profiles')return {data:{role,status}};
        assert.ok(['outcome','state','sync_id,created_at'].includes(cols));assert.ok(['sync_id','state'].includes(field));
        try{return {data:(await sql('select '+cols+' from '+table+' where '+field+'=$1',[value])).rows[0]??null};}
        catch(error){return {error};}
      }};
    },
    async rpc(name,args){
      const params={
        s2t_begin_internal_bolt_operation:[args.p_sync_id],
        s2t_apply_reserved_internal_bolt_snapshot:[args.p_sync_id,JSON.stringify(args.p_snapshot)],
        s2t_cancel_pending_internal_bolt_operation:[args.p_sync_id,args.p_actor_id,args.p_reason]
      }[name];
      assert.ok(params,name);
      const placeholders=params.map((_,i)=>'$'+(i+1)+(name.includes('snapshot')&&i===1?'::jsonb':'')).join(',');
      try{return {data:(await sql('select '+name+'('+placeholders+') as result',params)).rows[0].result};}
      catch(error){return {error};}
    }
  });
  const fetch=async url=>{
    const endpoint=new URL(url).pathname.split('/').pop();provider.push(endpoint);
    const responses={token:{access_token:'fixture'},getCompanies:{code:0,data:{companies:[{company_id:9360}]}},
      getVehicles:{code:0,data:{vehicles:[{uuid:'vehicle-fixture',plate:'ZZ-00-ZZ',status:'active',model:'Fixture'}]}},
      getDrivers:{code:0,data:{drivers:[{uuid:'driver-fixture',first_name:failDriver?'FAIL':'Synthetic',status:'active',active_vehicle:{uuid:'vehicle-fixture'}}]}}};
    assert.ok(Object.hasOwn(responses,endpoint));return Response.json(responses[endpoint]);
  };
  const handle=vm.runInNewContext(handlerCode+'\nhandleFleetSync',{...require(base+'bolt-v2.ts'),...require(base+'catalogue-gap.ts'),...require(base+'cross-platform.ts'),...require(base+'normalization.ts'),
    Deno:{env:{get:k=>k==='BOLT_SYNC_ALLOW_WRITES'?String(writes):k==='BOLT_SYNC_ALLOW_RECOVERY'?String(recovery):'fixture'}},
    createClient,fetch,Response,URLSearchParams,setTimeout:f=>f(),console:{error(){}},crypto,TextEncoder});
  async function invoke(name,{body}){
    calls.push(JSON.parse(JSON.stringify(body)));
    if(body.confirm_write&&dropBeforeReservation){dropBeforeReservation=false;throw Error('fixture request not sent');}
    const res=await handle(new Request('https://fleet.invalid/'+name,{method:'POST',headers:{Authorization:'Bearer fixture'},body:JSON.stringify(body)}),name==='bolt-fleet-preview');
    if(body.confirm_write&&loseApply){loseApply=false;throw Error('fixture response lost');}
    if(body.cancel_pending&&loseCancel){loseCancel=false;throw Error('fixture response lost');}
    if(!res.ok)return {error:{context:res}};
    return {data:await res.json()};
  }
  const state={sessionGeneration:1,profile:{role:'admin',status:'Ativo'}};
  const statusEl={},lookup={disabled:false},action={disabled:true,dataset:{}},reason={value:'administrative_review'};
  const panel={querySelector:q=>({'[data-bolt-recovery-status]':statusEl,'[data-bolt-recovery-lookup]':lookup,'[data-bolt-recovery-cancel]':action,'[data-bolt-recovery-reason]':reason}[q])};
  let loads=0;
  const source=fs.readFileSync(require.resolve('../'+portal),'utf8');
  const code=source.slice(source.indexOf('async function syncBolt()'),source.indexOf('async function syncUber()'));
  const launch=()=>vm.runInNewContext(code+'\n({syncBolt,reviewBoltRecovery})',{
    state,localStorage,navigator:{locks:{request:async(_a,_b,fn)=>fn({})}},
    document:{querySelector:q=>q==='[data-bolt-recovery-panel]'?panel:null},window:{confirm:()=>true},
    showToast:m=>notices.push(m),loadBackendData:async()=>{loads++;},renderApp(){},console:{error(){}},
    supabaseClient:{functions:{invoke}}
  });
  const key='s2t-fleet-bolt-pending-v1';
  const count=async table=>Number((await sql('select count(*) from '+table)).rows[0].count);
  await db.exec('set role service_role');
  let ui=launch();
  // Default read-only preview.
  await ui.syncBolt();
  assert.equal(await count('drivers'),0);assert.equal(await count('vehicles'),0);
  assert.equal(await count('s2t_internal_bolt_operations'),0);
  writes=true;loseApply=true;
  await ui.syncBolt();
  assert.equal(loads,1);assert.equal(localStorage.getItem(key),null);
  assert.equal(await count('drivers'),1);assert.equal(await count('vehicles'),1);
  assert.equal(await count('vehicle_assignments'),1);assert.equal(await count('s2t_internal_bolt_apply_receipts'),1);
  assert.match(notices.at(-1),/Bolt sincronizada/);
  const applied=calls.filter(x=>x.confirm_write).at(-1).sync_id;
  assert.equal(calls.filter(x=>x.status_only&&x.sync_id===applied).length,1);
  // Failure injected inside the SQL transaction leaves a durable pending gate
  // and preserves the successful prior fleet rows and receipt.
  failDriver=true;
  await ui.syncBolt();
  const pending=localStorage.getItem(key);
  assert.ok(pending);assert.notEqual(pending,applied);
  assert.equal(await count('s2t_internal_bolt_apply_receipts'),1);
  assert.equal((await sql('select full_name from drivers')).rows[0].full_name,'Synthetic');
  assert.match(notices.at(-1),/Resultado Bolt não confirmado/);
  const providerCount=provider.length;
  ui=launch();await ui.syncBolt(); // reload reads only the receipt
  assert.equal(provider.length,providerCount);
  await ui.reviewBoltRecovery();assert.equal(action.disabled,true);
  recovery=true;await ui.reviewBoltRecovery();assert.equal(action.disabled,false);
  role='driver';
  const denied=await invoke('bolt-sync',{body:{cancel_pending:true,confirm_recovery:true,sync_id:pending,reason:'administrative_review'}});
  assert.ok(denied.error);role='admin';
  loseCancel=true;await ui.reviewBoltRecovery(true);
  assert.equal(localStorage.getItem(key),null);assert.match(statusEl.textContent,/encerrada sem gravação/);
  assert.equal(provider.length,providerCount);
  assert.equal(await count('s2t_internal_bolt_operation_recovery_audit'),1);
  assert.equal((await sql('select actor_id from s2t_internal_bolt_operation_recovery_audit')).rows[0].actor_id,actor);
  assert.equal((await sql('select state from s2t_internal_bolt_operations where sync_id=$1',[pending])).rows[0].state,'rejected');
  assert.equal(await count('s2t_internal_bolt_apply_receipts'),1);
  failDriver=false;await ui.syncBolt();
  assert.equal(await count('drivers'),1);assert.equal(await count('vehicles'),1);
  assert.equal(await count('vehicle_assignments'),1);assert.equal(await count('s2t_internal_bolt_apply_receipts'),2);
  assert.equal(localStorage.getItem(key),null);
  dropBeforeReservation=true;
  await ui.syncBolt();
  const unreserved=localStorage.getItem(key);
  assert.ok(unreserved);
  assert.equal((await sql('select count(*) from s2t_internal_bolt_operations where sync_id=$1',[unreserved])).rows[0].count,0);
  ui=launch();await ui.reviewBoltRecovery();
  assert.match(statusEl.textContent,/Referência local sem resultado confirmado/);
  assert.equal(action.disabled,false);
  await ui.reviewBoltRecovery(true);
  assert.equal(localStorage.getItem(key),null);
  assert.equal((await sql('select state from s2t_internal_bolt_operations where sync_id=$1',[unreserved])).rows[0].state,'rejected');
  const delayed=calls.find(x=>x.confirm_write&&x.sync_id===unreserved);
  const late=await invoke('bolt-sync',{body:delayed});
  assert.ok(late.error);
  assert.equal(await count('s2t_internal_bolt_apply_receipts'),2);
  assert.equal(await count('s2t_internal_bolt_operation_recovery_audit'),2);

});

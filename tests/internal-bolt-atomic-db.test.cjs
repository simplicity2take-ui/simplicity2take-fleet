const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { PGlite } = require('../tools/driver-lifecycle-tests/node_modules/@electric-sql/pglite');

test('normalized Bolt snapshot is atomic, idempotent and restricted to the service role',async t=>{
  const db=new PGlite(); t.after(()=>db.close());
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE TABLE drivers(id uuid primary key default gen_random_uuid(),full_name text,email text,phone text,status text,
      bolt_driver_uuid text,bolt_partner_uuid text,bolt_last_synced_at timestamptz,check(full_name <> 'FAIL'));
    CREATE TABLE vehicles(id uuid primary key default gen_random_uuid(),plate text unique,model text,vehicle_year integer,
      vin text,status text,bolt_vehicle_uuid text,bolt_last_synced_at timestamptz,check(model <> 'FAIL'));
    CREATE TABLE vehicle_assignments(id uuid primary key default gen_random_uuid(),driver_id uuid references drivers(id),
      vehicle_id uuid references vehicles(id),active boolean,active_from date,active_until date,source text check(source <> 'bolt'));
    GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO service_role;
  `);
  const read=name=>fs.readFile(new URL('../supabase/migrations/'+name,'file://'+__filename),'utf8');
  await db.exec(await read('20261209110000_internal_bolt_assignment_rpc.sql'));
  const sql=await read('20261209120000_internal_bolt_atomic_apply.sql');
  await db.exec(sql); await db.exec(sql);
  const id=n=>'90000000-0000-4000-8000-'+String(n).padStart(12,'0');
  const vehicle={bolt_vehicle_uuid:'v1',plate:'AA-00-AA',model:'Modelo A',status:'Ativo'};
  const driver={bolt_driver_uuid:'d1',full_name:'Motorista A',status:'Ativo',vehicle_bolt_id:'v1'};
  const payload={version:1,vehicles:[vehicle],drivers:[driver]};
  const apply=async(n,p=payload)=>(await db.query('select s2t_apply_internal_bolt_snapshot($1,$2::jsonb) as result',[id(n),JSON.stringify(p)])).rows[0].result;
  const snapshot=async()=>Object.fromEntries(await Promise.all(['drivers','vehicles','vehicle_assignments','s2t_internal_bolt_apply_receipts'].map(async table=>[table,(await db.query('select * from '+table)).rows])));
  for(const role of ['anon','authenticated']){
    await db.exec('set role '+role);
    await assert.rejects(apply(1),/permission denied/);
    await db.exec('reset role');
  }
  await db.exec('set role service_role');
  const empty=await snapshot();
  for(const invalid of [
    {...payload,version:2},
    {...payload,vehicles:[vehicle,{...vehicle,model:'FAIL',plate:'BB-00-BB',bolt_vehicle_uuid:'v2'}]},
    {...payload,drivers:[driver,{...driver,full_name:'FAIL',bolt_driver_uuid:'d2'}]},
    {...payload,drivers:[driver,driver]},
    payload
  ]) {
    await assert.rejects(apply(1,invalid));
    assert.deepEqual(await snapshot(),empty);
  }
  await db.exec('reset role; alter table vehicle_assignments drop constraint vehicle_assignments_source_check; set role service_role');
  const result=await apply(1);
  assert.deepEqual(result.vehicles,{received:1,created:1,updated:0});
  assert.deepEqual(result.drivers,{received:1,created:1,updated:0});
  assert.deepEqual(result.assignments,{created:1,conflictsRequiringReview:0});
  const committed=await snapshot();
  assert.deepEqual(await apply(1),result);
  assert.deepEqual(await snapshot(),committed);
  await assert.rejects(apply(1,{...payload,drivers:[]}),/different snapshot/);
  assert.deepEqual(await snapshot(),committed);
  await db.exec("update drivers set status='Inativo',full_name='Revisto'; update vehicles set status='Manutenção',model='Revisto'");
  const updated=await apply(2,{version:1,vehicles:[{bolt_vehicle_uuid:'v1',status:'Ativo'}],drivers:[{bolt_driver_uuid:'d1',status:'Ativo',vehicle_bolt_id:'v1'}]});
  assert.deepEqual(updated.assignments,{created:0,conflictsRequiringReview:1});
  assert.equal((await db.query('select status,full_name from drivers')).rows[0].status,'Inativo');
  assert.equal((await db.query('select status,model from vehicles')).rows[0].model,'Revisto');
  assert.equal((await db.query('select full_name from drivers')).rows[0].full_name,'Revisto');
  assert.equal((await db.query('select status from vehicles')).rows[0].status,'Manutenção');
  assert.deepEqual((await snapshot()).vehicle_assignments,committed.vehicle_assignments);
  await db.exec("insert into drivers(full_name,email,status,bolt_driver_uuid) values('Outro','other@example.test','Ativo','d2')");
  const beforeAmbiguity=await snapshot();
  await assert.rejects(apply(3,{version:1,
    vehicles:[{...vehicle,model:'Não deve ser gravado'}],
    drivers:[{...driver,email:'other@example.test'}]}),/Ambiguous driver identity/);
  assert.deepEqual(await snapshot(),beforeAmbiguity);
  await assert.rejects(apply(3,{version:1,vehicles:[{...vehicle,bolt_vehicle_uuid:'wrong'}],drivers:[]}),/Conflicting vehicle identity/);
  assert.deepEqual(await snapshot(),beforeAmbiguity);
  await assert.rejects(db.exec('delete from s2t_internal_bolt_apply_receipts'),/permission denied/);
  const receipts=(await snapshot()).s2t_internal_bolt_apply_receipts;
  assert.equal(receipts.length,2);
  assert.ok(receipts.every(r=>/^[0-9a-f]{64}$/.test(r.payload_digest) && !JSON.stringify(r).includes('Motorista')));

  await db.exec('reset role');
  const gate=await read('20261209130000_internal_bolt_operation_gate.sql');
  await db.exec(gate);await db.exec(gate);
  const begin=async(n)=>(await db.query('select s2t_begin_internal_bolt_operation($1) as result',[id(n)])).rows[0].result;
  const reservedApply=async(n,p=payload)=>(await db.query('select s2t_apply_reserved_internal_bolt_snapshot($1,$2::jsonb) as result',[id(n),JSON.stringify(p)])).rows[0].result;
  for(const role of ['anon','authenticated']){
    await db.exec('set role '+role);
    await assert.rejects(begin(10),/permission denied/);
    await assert.rejects(reservedApply(10),/permission denied/);
    await db.exec('reset role');
  }
  await db.exec('set role service_role');
  assert.equal((await begin(1)).state,'committed');
  assert.equal((await begin(10)).state,'reserved');
  assert.equal((await begin(10)).state,'pending');
  assert.deepEqual(await begin(11),{state:'busy',pending_sync_id:id(10)});
  assert.equal((await begin(11)).state,'rejected');
  await assert.rejects(reservedApply(11),/No pending/);
  const beforeFailedApply=await snapshot();
  await assert.rejects(reservedApply(10,{...payload,version:2}));
  assert.deepEqual(await snapshot(),beforeFailedApply);
  assert.equal((await begin(10)).state,'pending');
  assert.equal((await begin(12)).state,'busy');
  await reservedApply(10,{version:1,vehicles:[],drivers:[]});
  assert.equal((await begin(10)).state,'committed');
  assert.equal((await begin(13)).state,'reserved');
  await assert.rejects(reservedApply(11),/No pending/);
  await assert.rejects(db.exec('delete from s2t_internal_bolt_operations'),/permission denied/);

  await db.exec('reset role');
  const recovery=await read('20261209140000_internal_bolt_operation_recovery.sql');
  await db.exec(recovery);await db.exec(recovery);
  const cancel=async(n,reason='administrative_review')=>(await db.query('select s2t_cancel_pending_internal_bolt_operation($1,$2,$3) as result',[id(n),id(99),reason])).rows[0].result;
  for(const role of ['anon','authenticated']){
    await db.exec('set role '+role);
    await assert.rejects(cancel(13),/permission denied/);
    await db.exec('reset role');
  }
  await db.exec('set role service_role');
  assert.equal((await cancel(10)).state,'committed');
  assert.equal((await cancel(999)).state,'unknown');
  await assert.rejects(cancel(13,'invalid'),/valid recovery metadata/);
  const beforeCancellation=await snapshot();
  assert.deepEqual(await cancel(13),{state:'rejected',cancelled:true});
  assert.deepEqual(await cancel(13),{state:'rejected'});
  assert.deepEqual(await snapshot(),beforeCancellation);
  await assert.rejects(reservedApply(13),/No pending/);
  assert.equal((await begin(14)).state,'reserved');
  const audit=(await db.query('select sync_id,actor_id,reason from s2t_internal_bolt_operation_recovery_audit')).rows;
  assert.deepEqual(audit,[{sync_id:id(13),actor_id:id(99),reason:'administrative_review'}]);
  await assert.rejects(db.exec('delete from s2t_internal_bolt_operation_recovery_audit'),/permission denied/);
  await assert.rejects(db.exec("update s2t_internal_bolt_operation_recovery_audit set reason='confirmed_rollback'"),/permission denied/);

  await db.exec('reset role');
  const unreserved=await read('20261209150000_internal_bolt_unreserved_recovery.sql');
  await db.exec(unreserved);await db.exec(unreserved);
  await db.exec('set role service_role');
  const beforeUnreserved=await snapshot();
  assert.deepEqual(await cancel(15),{state:'rejected',cancelled:true});
  assert.equal((await begin(15)).state,'rejected');
  await assert.rejects(reservedApply(15),/No pending/);
  assert.deepEqual(await snapshot(),beforeUnreserved);
  assert.equal((await begin(14)).state,'pending');
  assert.equal((await cancel(15)).state,'rejected');
  assert.equal((await db.query('select count(*) from s2t_internal_bolt_operation_recovery_audit where sync_id=$1',[id(15)])).rows[0].count,1);

  await db.exec('reset role');
  const privateApply=await read('20261209160000_internal_bolt_private_apply.sql');
  await db.exec(privateApply);await db.exec(privateApply);
  const oldEntry=await db.query("select to_regprocedure('public.s2t_apply_internal_bolt_snapshot(uuid,jsonb)') as fn");
  assert.equal(oldEntry.rows[0].fn,null);
  for(const role of ['anon','authenticated']){
    await db.exec('set role '+role);
    await assert.rejects(db.query('select s2t_bolt_internal.s2t_apply_internal_bolt_snapshot($1,$2::jsonb)',[id(14),JSON.stringify(payload)]),/permission denied/);
    await db.exec('reset role');
  }
  await db.exec('set role service_role');
  const beforeLegacy=await snapshot();
  await assert.rejects(apply(14),/does not exist/);
  assert.deepEqual(await snapshot(),beforeLegacy);
  await assert.rejects(reservedApply(50),/No pending/);
  await reservedApply(14,{version:1,vehicles:[],drivers:[]});
  assert.equal((await begin(14)).state,'committed');

});

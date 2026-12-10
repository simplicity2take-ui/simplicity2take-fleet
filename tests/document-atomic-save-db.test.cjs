const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {PGlite}=require('../tools/driver-lifecycle-tests/node_modules/@electric-sql/pglite');
test('atomic document save preserves metadata and grants on failure and rejects unauthorized callers',async t=>{
 const db=new PGlite(); t.after(()=>db.close());
 const u=n=>'80000000-0000-4000-8000-'+String(n).padStart(12,'0');
 const [admin,driver,inactive,a,b,car]=[1,2,3,4,5,6].map(u);
 const setIdentity=id=>db.query("select set_config('request.jwt.claim.sub',$1,false)",[id]);
 await db.exec(`
 create role anon; create role authenticated; create role service_role;
 create schema auth; grant usage on schema auth to authenticated;
 create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
 create table profiles(id uuid primary key,role text,status text);
 create table drivers(id uuid primary key);
 create table vehicles(id uuid primary key);
 create table documents(id uuid primary key default gen_random_uuid(),name text,document_type text,document_number text,policy_number text,
 issue_date date,expiry_date date,observations text,original_file_name text,mime_type text,drive_file_id text unique,drive_web_view_link text,
 vehicle_id uuid references vehicles(id),driver_id uuid references drivers(id),uploaded_by uuid);
 create table document_viewers(document_id uuid references documents(id),driver_id uuid references drivers(id),can_view boolean,primary key(document_id,driver_id));
 grant select on profiles,drivers,vehicles to authenticated;
 grant select,insert,update,delete on documents,document_viewers to authenticated;
 alter table documents enable row level security; alter table document_viewers enable row level security;
 create policy doc_admin on documents for all to authenticated using(exists(select 1 from profiles where id=auth.uid() and role='admin' and status='Ativo')) with check(exists(select 1 from profiles where id=auth.uid() and role='admin' and status='Ativo'));
 create policy viewer_admin on document_viewers for all to authenticated using(exists(select 1 from profiles where id=auth.uid() and role='admin' and status='Ativo')) with check(exists(select 1 from profiles where id=auth.uid() and role='admin' and status='Ativo'));
 insert into profiles values ('${admin}','admin','Ativo'),('${driver}','driver','Ativo'),('${inactive}','admin','Inativo');
 insert into drivers values ('${a}'),('${b}'); insert into vehicles values ('${car}');
 `);
 await db.exec(await fs.readFile('supabase/sql/document-atomic-save.sql','utf8'));
 const base={edit_revision:2,name:'Documento fictício',document_type:'Outros',drive_file_id:'drive-fixture',original_file_name:'a.pdf',mime_type:'application/pdf',uploaded_by:driver};
 const save=async(id,payload,grants)=>(await db.query('select public.s2t_save_internal_document($1,$2::jsonb,$3::uuid[]) as id',[id,JSON.stringify(payload),grants])).rows[0].id;
 for(const role of ['anon','service_role']){
  await db.exec('set role '+role);
  await assert.rejects(save(null,base,[]),/permission denied/);
  await db.exec('reset role');
 }
 await db.exec('set role authenticated');
 for(const actor of [driver,inactive]){await setIdentity(actor);await assert.rejects(save(null,base,[]),/Administrador ativo/);}
 await setIdentity(admin);
 const id=await save(null,base,[a,a]);
 const snapshot=async()=>({doc:(await db.query('select * from documents order by id')).rows,grants:(await db.query('select * from document_viewers order by driver_id')).rows});
 const initial=await snapshot();assert.equal(initial.doc.length,1);assert.equal(Number(initial.doc[0].edit_revision),2);assert.equal(initial.doc[0].uploaded_by,admin);assert.equal(initial.grants.length,1);assert.equal(initial.grants[0].driver_id,a);
 await assert.rejects(save(id,{...base,name:'Incorreto',driver_id:a,vehicle_id:car},[b]),/titular inválido/);
 await assert.rejects(save(id,{...base,driver_id:a},[b]),/titular inválido/);
 await assert.rejects(save(id,base,[u(99)]),/Visualizador inexistente/);
 assert.deepEqual(await snapshot(),initial);
 await db.exec('reset role; create function reject_grant() returns trigger language plpgsql as $$ begin raise exception \'injected grant failure\'; end $$; create trigger fail_grant before insert on document_viewers for each row execute function reject_grant(); set role authenticated');
 // Metadata update and revocation occur before failing grant; transaction must undo both.
 await assert.rejects(save(id,{...base,name:'Novo',drive_file_id:'replacement'},[b]),/injected grant failure/);
 assert.deepEqual(await snapshot(),initial);
 await assert.rejects(save(null,{...base,drive_file_id:'another'},[b]),/injected grant failure/);
 assert.deepEqual(await snapshot(),initial);
 await db.exec('reset role; drop trigger fail_grant on document_viewers; set role authenticated');
 assert.equal(await save(id,{...base,name:'Novo',drive_file_id:'replacement'},[b]),id);
 const changed=await snapshot();assert.equal(changed.doc[0].name,'Novo');assert.equal(changed.doc[0].drive_file_id,'replacement');assert.deepEqual(changed.grants.map(x=>x.driver_id),[b]);
 assert.equal(Number(changed.doc[0].edit_revision),5);
 await assert.rejects(save(id,{...base,name:'Antigo',drive_file_id:'replacement'},[a]),/alterado entretanto/);
 await assert.rejects(save(id,{...base,edit_revision:null,drive_file_id:'replacement'},[a]),/alterado entretanto/);
 assert.deepEqual(await snapshot(),changed);
 assert.equal(await save(id,{...base,edit_revision:5,drive_file_id:'replacement',driver_id:a},[]),id);
 assert.equal((await snapshot()).grants.length,0);
 // A legacy direct authorization write invalidates an already-open form.
 const companyId=await save(null,{...base,drive_file_id:'legacy-fixture'},[]);
 await db.query('insert into document_viewers values ($1,$2,true)',[companyId,a]);
 const afterLegacy=await snapshot();
 assert.equal(Number(afterLegacy.doc.find(d=>d.id===companyId).edit_revision),2);
 await assert.rejects(save(companyId,{...base,edit_revision:1,drive_file_id:'legacy-fixture'},[]),/alterado entretanto/);
 assert.deepEqual(await snapshot(),afterLegacy);
 await db.query('update document_viewers set can_view=false where document_id=$1',[companyId]);
 assert.equal(Number((await snapshot()).doc.find(d=>d.id===companyId).edit_revision),3);
 await db.query('delete from document_viewers where document_id=$1',[companyId]);
 assert.equal(Number((await snapshot()).doc.find(d=>d.id===companyId).edit_revision),4);
});

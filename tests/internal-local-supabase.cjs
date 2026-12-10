// Real Auth and PostgREST on a disposable Supabase CLI stack, never a remote URL.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {execFileSync}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const path=require('node:path');
const manifest=require('../tools/internal-release-sql.cjs');
const root=path.resolve(__dirname,'..');
const statusFile=process.env.FLEET_LOCAL_SUPABASE_STATUS;
assert.ok(statusFile,'No explicit local status file');
const config=JSON.parse(fs.readFileSync(statusFile,'utf8'));
const api=new URL(config.API_URL),db=new URL(config.DB_URL);
assert.ok(['127.0.0.1','localhost'].includes(api.hostname)&&api.protocol==='http:'&&api.port==='54321','Not a local API');
assert.ok(['127.0.0.1','localhost'].includes(db.hostname)&&db.protocol==='postgresql:'&&db.port==='54322'&&db.pathname==='/postgres','Not a local database');
assert.ok(config.ANON_KEY&&config.SERVICE_ROLE_KEY,'Missing synthetic stack keys');
const safeEnv=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('PG')));
function psql(args){
  const result=execFileSync('psql',['-X','-q','-A','-t','-F','\t','-v','ON_ERROR_STOP=1',db.href,...args],{env:safeEnv,encoding:'utf8',timeout:60000,stdio:['ignore','pipe','pipe']});
  return result.trim();
}
const file=p=>psql(['-f',path.join(root,p)]);
const sql=q=>psql(['-c',q]);
const uuid=v=>{assert.match(v,/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);return "'"+v+"'";};
async function request(endpoint,{token,key=config.ANON_KEY,body,method=body?'POST':'GET'}={}){
  const url=new URL(endpoint,api);
  assert.equal(url.origin,api.origin);
  const response=await fetch(url,{method,headers:{apikey:key,Authorization:'Bearer '+(token||key),'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(20000)});
  const data=await response.json().catch(()=>null);
  return {status:response.status,data};
}
function ok(r,label){assert.ok(r.status>=200&&r.status<300,label+' HTTP '+r.status);return r.data;}
function denied(r,label){assert.ok(r.status===401||r.status===403||r.status===404,label+' unexpected HTTP '+r.status);}
const rpc=(name,token,body={})=>request('/rest/v1/rpc/'+name,{token,body});
const list=async token=>ok(await rpc('s2t_list_internal_documents',token),'document snapshot');
async function newUser(role,status){
  const email=randomUUID()+'@fixture.invalid', password=randomUUID()+'!aA9';
  const user=ok(await request('/auth/v1/admin/users',{key:config.SERVICE_ROLE_KEY,body:{email,password,email_confirm:true}}),'create synthetic user');
  const id=user.id;uuid(id);
  const auth=ok(await request('/auth/v1/token?grant_type=password',{body:{email,password}}),'synthetic sign in');
  assert.equal(auth.user.id,id);assert.ok(auth.access_token,'missing local access token');
  sql(`insert into public.profiles values(${uuid(id)},'${role}','${status}')`);
  return {id,token:auth.access_token};
}
function checks(p,n){const rows=file(p).split('\n').map(line=>line.split('\t'));assert.equal(rows.length,n,p);assert.ok(rows.every(row=>row[1]==='t'),'Catalogue check failed: '+rows.filter(row=>row[1]!=='t').map(row=>row[0]).join(','));}
async function main(){
  // Fresh, empty local stack only. Never run against a persisted project.
  assert.equal(sql("select to_regclass('public.profiles') is null"),'t','not an empty synthetic baseline');
  file('tests/fixtures/internal-v1-local-baseline.sql');
  for(const name of manifest.baseMigrations)file('supabase/migrations/'+name);
  sql('grant select,insert,update on public.platform_trip_records,public.platform_activity_events to service_role');
  const admin=await newUser('admin','Ativo'),inactive=await newUser('admin','Inativo'),driver=await newUser('driver','Ativo'),other=await newUser('driver','Ativo');
  const d=randomUUID(),o=randomUUID(),car=randomUUID(),doc=randomUUID(),qr='7'.repeat(32);
  sql(`insert into public.drivers(id,profile_id,full_name,status) values(${uuid(d)},${uuid(driver.id)},'Driver fixture','Ativo'),(${uuid(o)},${uuid(other.id)},'Other fixture','Ativo');
    insert into public.vehicles(id,qr_token,plate,brand,model,status) values(${uuid(car)},'${qr}','AA-00-AA','Fixture','Fixture','Ativo');
    insert into public.vehicle_assignments(vehicle_id,driver_id,active,active_from) values(${uuid(car)},${uuid(d)},true,current_date-1);
    insert into public.documents(id,vehicle_id,drive_file_id,name,document_type) values(${uuid(doc)},${uuid(car)},'fixture-car-file','Vehicle fixture','Outros');`);
  checks('docs/internal-v1-preflight.sql',55);
  const dataRows=file('docs/internal-v1-data-preflight.sql').split('\n').map(line=>line.split('\t'));
  assert.equal(dataRows.length,19);assert.ok(dataRows.every(row=>row[1]!=='block'||row[2]==='0'),'baseline data blocked');
  for(const name of manifest.reviewedSql)file(name);
  for(const name of manifest.candidateMigrations)file('supabase/migrations/'+name);
  checks('docs/internal-v1-postflight.sql',18);
  sql("notify pgrst, 'reload schema'");
  // PostgREST's cache reload is asynchronous.
  let ready=false;
  for(let i=0;i<30;i++){
    const r=await rpc('s2t_list_internal_documents',admin.token);
    if(r.status===200){ready=true;break;}
    await new Promise(resolve=>setTimeout(resolve,1000));
  }
  assert.ok(ready,'PostgREST did not expose the reviewed RPC');
  const ids=rows=>rows.map(row=>row.id).sort();
  assert.deepEqual(ids(await list(admin.token)),[doc]);
  assert.deepEqual(ids(await list(driver.token)),[doc]);
  assert.deepEqual(await list(other.token),[]);
  assert.deepEqual(await list(inactive.token),[]);
  denied(await rpc('s2t_list_internal_documents',undefined),'anonymous RPC');
  assert.deepEqual(ok(await request('/rest/v1/documents?id=eq.'+doc,{token:other.token}),'direct document read'),[]);
  const companyId=randomUUID(),payload={id:companyId,name:'Company fixture',document_type:'Outros',drive_file_id:'fixture-company-file'};
  const create={p_document_id:null,p_payload:payload,p_viewer_ids:[d]};
  denied(await rpc('s2t_save_internal_document',driver.token,create),'driver save');
  denied(await rpc('s2t_save_internal_document',inactive.token,create),'inactive-admin save');
  assert.equal(ok(await rpc('s2t_save_internal_document',admin.token,create),'admin save'),companyId);
  let rows=await list(driver.token);
  assert.deepEqual(ids(rows),[companyId,doc].sort());
  assert.equal(rows.find(row=>row.id===companyId).edit_revision,2);
  assert.deepEqual(rows.find(row=>row.id===companyId).viewer_driver_ids,[d]);
  assert.deepEqual(await list(other.token),[]);
  const change={p_document_id:companyId,p_payload:{...payload,edit_revision:2},p_viewer_ids:[o]};
  assert.equal(ok(await rpc('s2t_save_internal_document',admin.token,change),'grant reassignment'),companyId);
  assert.deepEqual(ids(await list(driver.token)),[doc]);
  rows=await list(other.token);assert.deepEqual(ids(rows),[companyId]);assert.equal(rows[0].edit_revision,5);
  assert.deepEqual(rows[0].viewer_driver_ids,[o]);
  assert.ok((await rpc('s2t_save_internal_document',admin.token,change)).status>=400,'stale save was accepted');
  assert.deepEqual(ids(await list(other.token)),[companyId]);
  console.log('PASS disposable local Supabase: 55 catalogue, 19 data and 18 postflight checks; real Auth tokens, RLS, direct ID isolation, grant reassignment and stale-save rejection.');
}
main().catch(error=>{console.error('Local Supabase validation failed:',error.message);process.exitCode=1;});

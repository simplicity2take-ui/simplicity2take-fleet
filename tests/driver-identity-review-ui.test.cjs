const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const src=fs.readFileSync('driver-identity-review.js','utf8');
const flush=()=>new Promise(r=>setImmediate(r));
function setup(role='admin',status='Ativo'){
  let actor='admin',authChange,confirm=true;
  const calls=[],nodes={};
  const node=()=>({children:[],hidden:true,disabled:false,textContent:'',value:'',append(...children){this.children.push(...children)},replaceChildren(){this.children=[]},addEventListener(e,fn){this[e]=fn},querySelectorAll(){return []},reset(){}});
  for(const key of ['status','workspace','pending','proposal','refresh','discover','count','platform','external','name','email','phone'])nodes[key]=node();
  const data={driver_identity_reviews:[{id:'review',platform:'bolt',provider_name:'Synthetic',email:'alternate@example.test',phone:'912000003',suggested_driver_id:'d1'}],drivers:[{id:'d1',full_name:'Local',email:'primary@example.test',phone:'912000002'}]};
  const client={functions:{invoke:async(name,body)=>{calls.push(['discover',name,JSON.parse(JSON.stringify(body))]);return {data:{ok:true,mode:'driver_review_discovery',source:'bolt',rosterCount:5,queuedCount:2,unchangedCount:3,canonicalWritesPerformed:false}}}},auth:{getSession:async()=>({data:{session:actor?{access_token:'token',user:{id:actor}}:null}}),getUser:async()=>({data:{user:actor?{id:actor}:null}}),onAuthStateChange(fn){authChange=fn}},from(table){
    const chain={select(){return chain},eq(){return chain},order(){return chain},limit(){calls.push(['list',table]);return Promise.resolve({data:data[table]});},maybeSingle(){return Promise.resolve({data:table==='profiles'?{role,status}:{id:'review',decision:'confirmed'}})},update(payload){calls.push(['update',JSON.parse(JSON.stringify(payload))]);return chain},insert(payload){calls.push(['insert',JSON.parse(JSON.stringify(payload))]);return Promise.resolve({error:null})}};
    return chain;
  }};
  const document={getElementById:k=>nodes[k],createElement:node};
  const window={supabase:{createClient:()=>client},confirm:()=>confirm,addEventListener(){}};
  vm.runInNewContext(src,{window,document,Option:function(text,value){this.textContent=text;this.value=value}});
  return {nodes,calls,cancel(){confirm=false},allow(){confirm=true},logout(){actor=null;authChange('SIGNED_OUT',null)}};
}
test('review UI masks contacts, requires explicit confirmation, clears on logout and blocks non-admin',async()=>{
  for(const [role,status] of [['driver','Ativo'],['admin','Inativo'],['admin',null]]){
    const denied=setup(role,status);await flush();assert.equal(denied.nodes.workspace.hidden,true);assert.equal(denied.calls.length,0);
  }
  const x=setup();await flush();
  assert.equal(x.nodes.workspace.hidden,false);
  const c=x.nodes.pending.children[0].children;
  assert.match(c[1].textContent,/a\*\*\*@example.test/);assert.doesNotMatch(c[1].textContent,/alternate@example.test|912000003/);
  assert.equal(c[3].value,'d1');x.cancel();c[4].click();await flush();assert.equal(x.calls.filter(y=>y[0]==='update').length,0);
  x.allow();c[4].click();await flush();
  assert.deepEqual(x.calls.filter(y=>y[0]==='update'),[['update',{decision:'confirmed',driver_id:'d1'}]]);
  x.cancel();x.nodes.discover.click();await flush();assert.equal(x.calls.filter(y=>y[0]==='discover').length,0);
  x.allow();x.nodes.discover.click();await flush();assert.deepEqual(x.calls.filter(y=>y[0]==='discover'),[['discover','bolt-driver-review',{body:{discover:true}}]]);
  assert.match(x.nodes.status.textContent,/2 nova/);
  x.logout();assert.equal(x.nodes.workspace.hidden,true);assert.equal(x.nodes.pending.children.length,0);
});

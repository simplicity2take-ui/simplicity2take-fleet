const assert=require('node:assert/strict'), vm=require('node:vm'), fs=require('node:fs');
const src=fs.readFileSync(require('node:path').join(__dirname,'../bolt-diagnostic.js'),'utf8');
const flush=()=>new Promise(r=>setImmediate(r));
function setup({role='admin',status='Ativo',loggedIn=true,response,late=false}={}){
 const nodes={},calls=[],handlers={};let actor=loggedIn?'fixture-admin':null,authChange;
 const node=()=>({hidden:true,disabled:true,textContent:'',children:[],append(...x){this.children.push(...x)},replaceChildren(){this.children=[]},addEventListener(e,fn){this[e]=fn}});
 for(const key of ['status','run','verify','results','metrics','time','identity','identity-results','identity-metrics','aggregate-results','cross','cross-kind','cross-a','cross-b','cross-a-label','cross-b-label','cross-results','cross-metrics']) nodes[key]=node();
 let finish;
 const client={auth:{getUser:async()=>({data:{user:actor?{id:actor}:null}}),getSession:async()=>({data:{session:actor?{user:{id:actor},access_token:'fixture-token'}:null}}),onAuthStateChange:fn=>{authChange=fn;if(actor)fn("SIGNED_IN",{user:{id:actor}})}},from(n){assert.equal(n,'profiles');return {select(s){assert.equal(s,'role,status');return {eq(){return {maybeSingle:async()=>({data:{role,status}})}}}}}},functions:{invoke:async(n,p)=>{calls.push(JSON.parse(JSON.stringify({n,p})));if(late)await new Promise(r=>finish=r);return {data:response}}}};
 const document={getElementById:k=>nodes[k],createElement:node};
 vm.runInNewContext(src,{document,window:{supabase:{createClient:()=>client},addEventListener:(e,f)=>handlers[e]=f},Intl,Date});
 return {nodes,calls,loggedOut(){actor=null;authChange('SIGNED_OUT',null)},loggedIn(){actor='fixture-admin';authChange('SIGNED_IN',{user:{id:actor}})},finish:()=>finish?.()};
}
const good={ok:true,mode:'reconciliation_preview',source:'bolt',writesPerformed:false,catalogueGap:{driver:{missingIdentifiers:2,presentInCatalogue:1,absentFromCatalogue:1,tripsWithPresentIdentifier:6,tripsWithAbsentIdentifier:4},vehicle:{missingIdentifiers:1,presentInCatalogue:0,absentFromCatalogue:1,tripsWithPresentIdentifier:0,tripsWithAbsentIdentifier:3}}};
(async()=>{
 for(const a of [{role:'driver'},{status:'Inativo'},{loggedIn:false}]){
 const x=setup(a);await flush();assert(x.nodes.run.disabled);await x.nodes.run.click();assert.equal(x.calls.length,0);
 }
 const x=setup({response:good});await flush();assert.equal(x.nodes.run.disabled,false);assert.equal(x.calls.length,0);await x.nodes.run.click();assert.deepEqual(x.calls,[{n:'bolt-fleet-preview',p:{body:{reconciliation_preview:true},headers:{Authorization:'Bearer fixture-token'}}}]);assert.equal(x.nodes.results.hidden,false);assert.equal(x.nodes.metrics.children.length,5);x.loggedOut();assert(x.nodes.results.hidden);assert(x.nodes.run.disabled);
 const retry=setup({loggedIn:false,response:good});await flush();assert(retry.nodes.run.disabled);retry.loggedIn();await retry.nodes.verify.click();assert.equal(retry.nodes.run.disabled,false);assert.equal(retry.calls.length,0);await retry.nodes.run.click();assert.equal(retry.nodes.results.hidden,false);
 const review=setup({response:{ok:true,mode:'identity_review',source:'bolt',writesPerformed:false,identities:[{kind:'driver',providerLabel:'Synthetic',candidateLabel:'Local',status:'two_fields_review',trips:2}]}});
 await flush();await review.nodes.identity.click();assert.deepEqual(review.calls[0].p.body,{identity_review:true});assert.equal(review.nodes['identity-results'].hidden,false);assert.equal(review.nodes['identity-metrics'].children.length,1);review.loggedOut();assert(review.nodes['identity-results'].hidden);assert(review.nodes.identity.disabled);
 const cross=setup({response:{ok:true,mode:'cross_platform_reference',source:'bolt',writesPerformed:false,comparison:{kind:'vehicle',status:'unique_pair',firstMatches:1,secondMatches:1,bothMatches:1,historicalReferences:1,historicalTrips:8}}});
 await flush();cross.nodes['cross-kind'].value='vehicle';cross.nodes['cross-a'].value='ZZ-00-ZZ';cross.nodes['cross-b'].value='TEST1234567890123';await cross.nodes.cross.click();await flush();assert.equal(cross.calls[0].p.body.cross_platform_reference.a,'ZZ-00-ZZ');assert.equal(cross.nodes['cross-a'].value,'');assert.equal(cross.nodes['cross-results'].hidden,false);cross.loggedOut();assert(cross.nodes['cross-results'].hidden);
 const wrong=setup({response:{...good,writesPerformed:true}});await flush();await wrong.nodes.run.click();assert(wrong.nodes.results.hidden);
 const stale=setup({response:good,late:true});await flush();const p=stale.nodes.run.click();await flush();stale.loggedOut();stale.finish();await p;assert(stale.nodes.results.hidden);assert(stale.nodes.run.disabled);
 console.log('PASS: anonymous/driver/inactive blocked, explicit read-only request, validated counts, write response rejected and logout invalidates in-flight results.');
})().catch(e=>{console.error(e);process.exitCode=1});

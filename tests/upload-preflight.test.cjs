const {documentRecoveryWindow} = require('./fixtures/document-recovery.cjs');
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),path=require('node:path');
(async()=>{for(const file of ['app.js','teste/app.js']){
 const s=fs.readFileSync(path.join(__dirname,'..',file),'utf8');let chosen,reads=0;
 const c={state:{documents:[],vehicles:[{id:'vehicle',plate:'AA-00-AA'}],drivers:[],documentContext:'vehicle',smartPreview:{vehicleId:'stale',driverId:'stale'}},selectors:{modalFields:{querySelector:()=>({files:chosen?[chosen]:[]})}},fileToBase64:async()=>{reads++;throw Error('Reached file read')}};
 c.state.sessionUserId="preflight-admin";
 c.window=documentRecoveryWindow();
 vm.createContext(c);
 vm.runInContext(s.slice(s.indexOf('function validateDocumentFile('),s.indexOf('\nlet documentAnalysisRun')),c);
 vm.runInContext(s.slice(s.indexOf('function matchesPendingDocumentUpload('),s.indexOf('\nfunction fileToBase64(')),c);
 for(const type of ['application/pdf','image/jpeg','image/png'])c.validateDocumentFile({type,size:10_000_000});
 for(const bad of [{type:'image/jpeg',size:0},{type:'image/jpeg',size:10_000_001},{type:'image/heic',size:100}]){
  chosen=bad;await assert.rejects(c.saveDocument({vehicleId:'vehicle'},[],''));assert.equal(reads,0);
 }
 chosen={type:'image/jpeg',size:100};await assert.rejects(c.saveDocument({},[],''),/Selecione a viatura/);assert.equal(reads,0);
 c.state.documentContext='driver';await assert.rejects(c.saveDocument({},[],''),/Selecione o motorista/);assert.equal(reads,0);
 c.state.documentContext='vehicle';
 await assert.rejects(c.saveDocument({vehicleId:'missing'},[],''),/não existe na lista atual/);assert.equal(reads,0);
 c.state.documentContext='driver';
 await assert.rejects(c.saveDocument({driverId:'missing'},[],''),/não existe na lista atual/);assert.equal(reads,0);
 c.state.documentContext='vehicle';await assert.rejects(c.saveDocument({vehicleId:'vehicle'},[],''),/Reached file read/);assert.equal(reads,1);
 console.log(file+': PASS file format/size/empty checks and required association before file read or upload; stale suggestions ignored.');
}})().catch(e=>{console.error(e);process.exitCode=1});

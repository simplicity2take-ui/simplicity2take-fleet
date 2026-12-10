const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {resolveDriveDocumentOwner:resolve}=require('../supabase/functions/drive-document-owner.ts');
const vehicles=[{id:'empty',plate:''},{id:'v1',plate:'AA-11-BB'},{id:'v2',plate:'CC22DD'}];
const drivers=[{id:'d1',full_name:'João Silva'},{id:'d2',full_name:'João Silva Júnior'},{id:'short',name:'João'}];
test('Drive ownership requires the complete filename identity and expected document family',()=>{
 const examples=[
  ['IPO-AA11BB-2027-05-31.pdf','v1',null,'IPO','2027-05-31'],
  ['Condições Particulares CC-22-DD 31-12-2027.pdf','v2',null,'Seguro','2027-12-31'],
  ['Carta-Verde-aa 11 bb.pdf','v1',null,'Carta Verde',null],
  ['Contrato-João Silva.pdf',null,'d1','Contrato',null],
  ['Carta-Conducao-Joao Silva Junior-2030-01-10.pdf',null,'d2','Carta de Condução','2030-01-10'],
  ['Cartao-Cidadao-Joao Silva-2031-02-20.pdf',null,'d1','Cartão de Cidadão','2031-02-20'],
  ['Contrato-AA11BB.pdf',null,null,'Contrato',null],
  ['Contrato-Joao Silva Neto.pdf',null,null,'Contrato',null],
  ['Contrato-Joao.pdf',null,null,'Contrato',null],
  ['Seguro AA11BB CC22DD.pdf',null,null,'Seguro',null],
  ['Seguro XAA11BB.pdf',null,null,'Seguro',null],
  ['Seguro AA11BBX.pdf',null,null,'Seguro',null],
  ['Seguro AA11BB Contrato.pdf',null,null,'Seguro',null],
  ['Seguro-AA11BB-2027-02-30.pdf',null,null,'Seguro',null],
  ['Seguro-AA11BB-2027-02-29.pdf',null,null,'Seguro',null],
  ['Seguro-AA11BB-2028-02-29.pdf','v1',null,'Seguro','2028-02-29'],
  ['Outros AA11BB.pdf',null,null,'Outros',null],
  ['Documento.pdf',null,null,'Outros',null],
 ];
 for(const [name,vehicleId,driverId,type,expiryDate] of examples){
  assert.deepEqual(resolve(name,vehicles,drivers),{vehicleId,driverId,type,expiryDate},name);
 }
 assert.equal(resolve('Seguro AA11BB.pdf',[...vehicles,{id:'dup',plate:'aa11bb'}],drivers).vehicleId,null);
 assert.equal(resolve('Contrato João Silva.pdf',vehicles,[...drivers,{id:'dup',name:'JOAO SILVA'}]).driverId,null);
 assert.equal(resolve('IPO AA11BB.pdf',[...vehicles].reverse(),drivers).vehicleId,'v1');
 assert.equal(resolve('Contrato João Silva.pdf',vehicles,[...drivers].reverse()).driverId,'d1');
});
test('both ingestion endpoints use the same fail-closed classifier and reject incomplete catalogues',()=>{
 for(const handler of ['drive-import','drive-sync']){
  const source=fs.readFileSync('supabase/functions/'+handler+'/index.ts','utf8');
  assert.match(source,/import \{ resolveDriveDocumentOwner \} from "\.\.\/drive-document-owner\.ts"/);
  assert.match(source,/resolveDriveDocumentOwner\((?:metadata|file)\.name, vehicles \|\| \[\], drivers \|\| \[\]\)/);
  assert.match(source,/vehicleCount !== vehicles.length \|\| driverCount !== drivers.length/);
  assert.ok(source.indexOf('vehicleCount !== vehicles.length')<source.indexOf('resolveDriveDocumentOwner(',source.indexOf('Deno.serve')));
  assert.doesNotMatch(source,/normalizedName\.includes|normalizedText\.includes/);
 }
});

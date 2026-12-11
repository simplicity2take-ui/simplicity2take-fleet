module.exports = function installDocumentFixture() {
  const profile = {id:'doc-user',role:'driver',status:'Ativo',full_name:'Motorista de ensaio',email:'documentos@example.test'};
  const driver = {id:'doc-driver',profile_id:profile.id,full_name:profile.full_name,status:'Ativo'};
  const car = {id:'doc-car',plate:'AA-00-AA',brand:'Marca',model:'Modelo',status:'Ativo'};
  const otherCar = {...car,id:'other-car',plate:'BB-11-BB'};
  const doc = {id:'current',name:'Carta Verde fictícia',document_type:'Carta Verde',vehicle_id:car.id,
    original_file_name:'Carta Verde fictícia.png',mime_type:'image/png',drive_file_id:'fixture-current',expiry_date:'2099-12-31'};
  // Deliberately stale metadata includes unauthorised and expired items.
  const tables = {
    profiles:profile,drivers:[driver],vehicles:[car,otherCar],
    vehicle_assignments:[{driver_id:driver.id,vehicle_id:car.id,active:true,active_from:'2020-01-01'}],
    documents:[doc,
      {...doc,id:'expired',name:'Inspeção expirada fictícia',document_type:'IPO',expiry_date:'2000-01-01'},
      {...doc,id:'other',name:'Documento de outra viatura',vehicle_id:otherCar.id}]
  };
  window.documentFixture = {requests:0,revoked:false};
  window.supabase = {createClient:()=>({
    auth:{getSession:async()=>({data:{session:{user:profile,access_token:'fixture-token'}}}),onAuthStateChange(){}},
    rpc:async name=>({data:name==='s2t_list_internal_documents' ? tables.documents.map(doc=>({...doc,edit_revision:1,viewer_driver_ids:[]})) : null}),
    from(table){
      const data = tables[table] || [];
      return {
        select(){return this;},eq(){return this;},in(){return this;},order(){return this;},
        range(){return this;},limit(){return this;},single(){return this;},
        then(resolve){return resolve({data,error:null,count:Array.isArray(data)?data.length:0});}
      };
    }
  })};
  window.fetch = async (url,options) => {
    if(String(url)!=='https://fleet.invalid/functions/v1/document-access'||options?.method!=='POST') throw Error('Pedido externo bloqueado');
    window.documentFixture.requests++;
    if(window.documentFixture.revoked || options.headers.Authorization!=='Bearer fixture-token' ||
      JSON.parse(options.body).document_id!=='current') {
      return new Response(JSON.stringify({error:'Documento sem autorização (ensaio).'}),{status:403,headers:{'content-type':'application/json'}});
    }
    const canvas=document.createElement('canvas');canvas.width=700;canvas.height=420;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='#fff';ctx.fillRect(0,0,700,420);
    ctx.fillStyle='#123b25';ctx.fillRect(0,0,700,100);
    ctx.fillStyle='#fff';ctx.font='bold 30px sans-serif';ctx.fillText('DOCUMENTO FICTÍCIO · ENSAIO',20,60);
    ctx.fillStyle='#222';ctx.font='26px sans-serif';
    ctx.fillText('Carta Verde — AA-00-AA',25,160);
    ctx.fillText('Validade fictícia: 31/12/2099',25,220);
    ctx.fillText('Sem validade legal. Não é uma apólice.',25,300);
    const image=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    return new Response(image,{headers:{'content-type':'image/png'}});
  };
};

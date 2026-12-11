module.exports = function installLifecycleFixture() {
  const profile={id:'admin-test',role:'admin',status:'Ativo',full_name:'Administrador de ensaio'};
  const car={id:'car-test',plate:'AA-00-AA',brand:'Marca',model:'Modelo',vehicle_year:2024,status:'Ativo'};
  const driver={id:'driver-test',full_name:'Motorista de ensaio',email:'driver@example.test',phone:'900000000',status:'Ativo'};
  const assignment={vehicle_id:car.id,driver_id:driver.id,active:true,active_from:'2020-01-01',active_until:null};
  const tables={profiles:profile,vehicles:[car],drivers:[driver],vehicle_assignments:[assignment]};
  window.lifecycleFixture={car,driver,assignment,openShift:true,requests:[]};
  const previousDay=()=>new Date(Date.now()-86400000).toLocaleDateString('sv-SE',{timeZone:'Europe/Lisbon'});
  const error=message=>({error:{message}});
  window.supabase={createClient:()=>({
    auth:{getSession:async()=>({data:{session:{user:profile}}}),onAuthStateChange(){}},
    from(table){
      const data=tables[table]||[];
      return {select(){return this;},eq(){return this;},in(){return this;},order(){return this;},
        range(){return this;},limit(){return this;},single(){return this;},
        then(resolve){return resolve({data,count:Array.isArray(data)?data.length:0});}};
    },
    rpc:async(name,args)=>{
      if(name==='s2t_list_internal_documents')return {data:[]};
      window.lifecycleFixture.requests.push({name,args});
      if(name==='s2t_save_internal_vehicle' && args.p_vehicle_id===car.id){
        if(args.p_status!=='Ativo' && window.lifecycleFixture.openShift) return error('Existe um turno aberto. Termine ou encerre o turno antes de continuar.');
        if(args.p_status==='Inativo')return error('Use a ação Arquivar para preservar o histórico');
        if(args.p_driver_ids.length!==1||args.p_driver_ids[0]!==driver.id)return error('Associação fora do cenário de ensaio');
        Object.assign(car,{plate:args.p_plate,brand:args.p_brand,model:args.p_model,vehicle_year:args.p_vehicle_year,status:args.p_status});
        return {data:{vehicle_id:car.id}};
      }
      if(name==='s2t_archive_internal_vehicle' && args.p_vehicle_id===car.id){
        if(window.lifecycleFixture.openShift)return error('Existe um turno aberto. Termine ou encerre o turno antes de continuar.');
        car.status='Inativo';assignment.active_until??=previousDay();return {data:{vehicle_id:car.id}};
      }
      if(name==='s2t_deactivate_internal_driver' && args.p_driver_id===driver.id){
        if(window.lifecycleFixture.openShift)return error('Existe um turno aberto. Termine ou encerre o turno antes de continuar.');
        driver.status='Inativo';assignment.active_until??=previousDay();return {data:{driver_id:driver.id}};
      }
      return error('Operação fora do cenário de ensaio');
    }
  })};
};

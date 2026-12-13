module.exports = function installFixture() {
  const user = {id:'admin-test',email:'admin@example.test'};
  const profile = {...user,role:'admin',status:'Ativo',full_name:'Administrador de teste'};
  const vehicle = {id:'car-test',plate:'AA-00-AA',brand:'Marca',model:'Modelo',status:'Ativo'};
  window.acquisitions = [];
  window.sales = [];
  window.supabase = {createClient:() => ({
    auth:{getSession:async()=>({data:{session:{user}}}),onAuthStateChange:fn=>{
      window.authListeners ??= new Set();
      window.authListeners.add(fn);
      return {data:{subscription:{unsubscribe:()=>window.authListeners.delete(fn)}}};
    }},
    rpc:async(name,args)=>{
      if (name!=='fleet_check_vehicle_transactions') return {data:[]};
      if (args.p_vehicle_id!==vehicle.id) throw Error('Wrong vehicle');
      return window.comparisonReply;
    },
    from(table) {
      const records = table==='fleet_vehicle_acquisitions' ? window.acquisitions : table==='fleet_vehicle_sales' ? window.sales : null;
      let before, count, car;
      const query = {select(){return this;}, order(){return this;}, limit(n){count=n;return this;}, single(){return this;},
        lt(key,n){if (key!=='revision') throw Error('Wrong cursor'); before=n; return this;},
        range(){return this;}, in(){return this;}, eq(key,value){
          if (records && (key!=='vehicle_id' || value!==vehicle.id)) throw Error('Wrong vehicle');
          if (key==='vehicle_id') car=value;
          return this;
        },
        async maybeSingle(){
          if (window.failRead) {window.failRead=false;return {error:{message:'offline'}};}
          return {data:records.at(-1) ?? null};
        },
        async insert(row){
          if (!records || row.vehicle_id!==vehicle.id || row.recorded_by!==user.id) throw Error('Unexpected write');
          if (window.dropWrite) {window.dropWrite=false;throw Error('offline');}
          if (row.revision!==records.length+1) return {error:{code:'40001'}};
          records.push({...row,recorded_at:'2026-07-01T10:00:00Z'});
          if (window.loseResponse) {window.loseResponse=false; throw Error('offline');}
          return {error:null};
        },
        then(resolve){
          if (records) {
            if (window.failHistory) {window.failHistory=false;return resolve({error:{message:'offline'}});}
            if (!car || count!==10) throw Error('Missing filter or limit');
            return resolve({data:records.filter(row=>row.vehicle_id===car && row.revision<before).reverse().slice(0,count)});
          }
          return resolve({data:table==='profiles'?profile:table==='vehicles'?[vehicle]:[],count:0});}
      };
      return query;
    }
  })};
};

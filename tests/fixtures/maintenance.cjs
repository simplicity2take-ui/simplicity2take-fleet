module.exports = function installFixture(withCartrack) {
  const user = {id:'admin-test',email:'admin@example.test'};
  const profile = {...user,role:'admin',status:'Ativo',full_name:'Administrador de teste'};
  const vehicle = {id:'car-test',plate:'AA-00-AA',brand:'Marca',model:'Modelo',status:'Ativo'};
  function assertFixture(ok) { if (!ok) throw Error('Unexpected maintenance request'); }
  window.rules = [];
  window.services = [];
  window.supabase = {createClient:() => ({
    auth:{getSession:async()=>({data:{session:{user}}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})},
    rpc:async(name,args)=>{
      if (name==='fleet_maintenance_service_history') {
        assertFixture(args.p_vehicle_id===vehicle.id && args.p_component_key==='filtro sintético');
        if (window.historyUnavailable) return {error:{message:'Offline'}};
        const rows = [...Array(10)].map((_,i)=>({performed_on:'2024-02-28',odometer_km:9-i}));
        rows.push({performed_on:'2024-02-28',odometer_km:null});
        const start = args.p_before_date ? rows.findIndex(row=>
          row.performed_on===args.p_before_date && row.odometer_km===args.p_before_km)+1 : 0;
        return {data:rows.slice(start,start+11).map(row=>({...row,recorded_at:'2024-02-29T10:00:00Z',
          recorded_by:user.id,rule_revision:1}))};
      }
      if (name==='fleet_maintenance_calendar_alerts') {
        window.dashboardReads = (window.dashboardReads || 0) + 1;
        window.dashboardKm = args.p_odometer_km;
        if (window.calendarUnavailable) return {error:{message:'Offline'}};
        const latest=window.rules.at(-1);
        const items=!window.hideRules && latest?.enabled && latest.interval_days && !window.services.some(s=>s.rule_revision===latest.revision)
          ? [{vehicle_id:vehicle.id,component:latest.component,component_key:latest.component_key,time_status:'overdue',days_remaining:-3}] : [];
        const alerts = (window.calendarFixture || items).filter(item => !args.p_vehicle_id || item.vehicle_id === args.p_vehicle_id);
        const page = Math.min(args.p_page,Math.max(1,Math.ceil(alerts.length / 10)));
        const result = {data:{total:alerts.length,page,items:alerts.slice((page-1)*10,page*10)}};
        if (window.delayNextCalendar) {
          window.delayNextCalendar = false;
          await new Promise(resolve => {window.releaseCalendar = resolve;});
        }
        return result;
      }
      if (name!=='fleet_maintenance_status') return {data:[]};
      assertFixture(args.p_vehicle_id===vehicle.id && window.rules.some(r=>r.component_key===args.p_component_key));
      window.assessedKm=args.p_current_km;
      if (window.delayNextAssessment) {
        window.delayNextAssessment=false;
        await new Promise(resolve=>{window.releaseAssessment=resolve;});
      }
      const last=window.services.at(-1);
      return {data:[{revision:window.rules.at(-1).revision,performed_on:last?.performed_on,
        service_km:last?.odometer_km,km_status:args.p_current_km===3000?'due':args.p_current_km===3000.25?'overdue':'unknown',
        km_remaining:args.p_current_km===3000?0:null,time_status:'not_applicable',days_remaining:null}]};
    },
    from(table) {
      let after, car, componentKey, performedDate, odometer, beforeRevision=Infinity, descending, pageLimit;
      const query = {select(){return this;}, order(key,options){descending=key==='revision' && options?.ascending===false;return this;}, limit(n){pageLimit=n;return this;}, single(){return this;},
        range(){return this;}, gt(key,value){if(key!=='component_key')throw Error('Wrong cursor');after=value;return this;}, in(){return this;}, eq(key,value){if(key==='vehicle_id') car=value; if(key==='component_key') componentKey=value;if(key==='performed_on') performedDate=value;if(key==='odometer_km') odometer=value;return this;},
        is(key,value){assertFixture(key==='odometer_km' && value===null);odometer=null;return this;},
        lt(key,n){assertFixture(key==='revision');beforeRevision=n;return this;},
        async insert(row){
          if (table==='fleet_maintenance_services') {
            assertFixture(row.vehicle_id===vehicle.id && row.recorded_by===user.id &&
              row.component_key==='filtro sintético' && row.rule_revision===window.rules.at(-1).revision);
            window.serviceWrites=(window.serviceWrites || 0)+1;
            if (window.serviceFailure==='before') throw Error('Offline');
            if (window.services.some(s=>s.performed_on===row.performed_on && s.odometer_km===row.odometer_km)) return {error:{code:'23505'}};
            if (window.delayService) await new Promise(resolve=>{window.finishService=resolve;});
            window.services.push(row);
            if (window.serviceFailure==='after') throw Error('Offline');
            return {error:null};
          }
          if (table!=='fleet_vehicle_maintenance_rules' || row.vehicle_id!==vehicle.id || row.recorded_by!==user.id) throw Error('Wrong write');
          const key=row.component.toLowerCase();
          const previous=window.rules.filter(r=>r.component_key===key).at(-1);
          if (row.revision!==(previous?.revision ?? 0)+1) return {error:{code:'40001'}};
          if (window.ruleFailure==='before') throw Error('Offline');
          window.rules.push({...row,component_key:key,recorded_at:new Date().toISOString()});
          if (window.ruleFailure==='after') throw Error('Offline');
          return {error:null};
        },
        then(resolve){
          if (withCartrack && table==='cartrack_vehicles') {
            const at = new Date().toISOString();
            const row = {registration:vehicle.plate,vehicle_id:'gps-test',odometer_km:3000.25,event_ts:at};
            return resolve({data:[{...row,raw:{status:{...row,odometer:3000.25}}}],count:1});
          }
          if (table==='fleet_maintenance_services') {
            assertFixture(car===vehicle.id && componentKey && performedDate && odometer!==undefined && pageLimit===1);
            if (window.serviceReadOffline) return resolve({error:{message:'Offline'}});
            return resolve({data:window.services.filter(s=>s.vehicle_id===car && s.component_key===componentKey &&
              s.performed_on===performedDate && s.odometer_km===odometer).slice(0,1)});
          }
          if (table==='fleet_vehicle_maintenance_rules') {
            assertFixture(car===vehicle.id && componentKey && descending && pageLimit===11);
            if (window.versionsOffline) return resolve({error:{message:'Offline'}});
            return resolve({data:window.rules.filter(r=>r.vehicle_id===car && r.component_key===componentKey &&
              r.revision<beforeRevision).sort((a,b)=>b.revision-a.revision).slice(0,pageLimit)});
          }
          if(table==='fleet_current_maintenance_rules'){
            if (car!==vehicle.id) throw Error('Wrong vehicle');
            if (window.rulesOffline) return resolve({error:{message:'Offline'}});
            if (window.hideRules) return resolve({data:[]});
            const latest=new Map(window.rules.map(r=>[r.component_key,r]));
            return resolve({data:[...latest.values()].filter(r=>!after || r.component_key>after).slice(0,100)});
          }
          return resolve({data:table==='profiles'?profile:table==='vehicles'?[vehicle]:[],count:0});
        }
      };
      return query;
    }
  })};
};

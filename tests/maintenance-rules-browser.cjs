const {chromium} = require(process.env.FLEET_PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const root = path.resolve(__dirname,'..');

(async () => {
  const browser = await chromium.launch({executablePath:process.env.FLEET_CHROMIUM_PATH});
  try {
    const page = await browser.newPage({viewport:{width:390,height:844}});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const integrated = process.env.FLEET_TEST_CARTRACK_MAINTENANCE === '1';
    await page.addInitScript(withCartrack => {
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
                return resolve({data:[{...row,raw:{status:{...row,odometer:3000.25}}}]});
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
    },integrated);
    await page.route('**/*',async route=>{
      const url = new URL(route.request().url());
      if (url.origin!=='http://fleet.test') return route.abort();
      const file = url.pathname==='/' ? 'index.html' : url.pathname.slice(1);
      const contentType = {'.html':'text/html','.js':'application/javascript','.css':'text/css'}[path.extname(file)];
      if (!contentType || path.basename(file)!==file) return route.abort();
      return route.fulfill({contentType,body:await fs.readFile(path.join(root,file))});
    });
    page.setDefaultTimeout(10000);
    await page.clock.install({time:new Date('2026-07-14T22:55:00Z')});
    await page.goto('http://fleet.test');
    await page.getByText('Sem avisos de manutenção.').waitFor();
    await page.locator('[data-view="vehicles"]').first().click();
    await page.locator('[data-edit-vehicle="car-test"]').click();
    await page.getByRole('button',{name:'Manutenção preventiva'}).click();
    const modal=page.getByRole('dialog',{name:'Manutenção preventiva · AA-00-AA'});
    const save=modal.getByRole('button',{name:'Guardar regra'});
    await modal.getByLabel('Componente ou intervenção').fill('Filtro sintético');
    await save.click();
    assert.match(await modal.getByRole('status').textContent(),/Indica um intervalo/);
    await modal.getByLabel('Intervalo (km)',{exact:true}).fill('2000');
    await modal.getByLabel('Avisar com quantos km de antecedência').fill('2001');
    await save.click();
    assert.match(await modal.getByRole('status').textContent(),/antecedência/);
    await modal.getByLabel('Avisar com quantos km de antecedência').fill('200');
    await save.click();
    assert.match(await modal.getByRole('status').textContent(),/Versão 1/);
    const assessment=modal.locator('[data-assessment]');
    await assessment.filter({hasText:'Sem intervenção registada'}).waitFor();
    for (let attempt=0;attempt<2;attempt++) {
      await modal.getByLabel('Data da intervenção').fill('2024-02-28');
      await modal.getByLabel('Odómetro na intervenção').fill('1000');
      await modal.getByRole('button',{name:'Registar intervenção concluída'}).click();
      await modal.locator('[data-service-message]').filter({hasText:attempt?'já estava registada':'Intervenção registada'}).waitFor();
    }
    await assessment.filter({hasText:'28/02/2024 (1000 km)'}).waitFor();
    if (integrated) {
      assert.equal(await page.evaluate(()=>window.assessedKm),3000.25);
      assert.match(await assessment.textContent(),/vencida.*Leitura utilizada:.*CarTrack.*Lisboa/);
      const consult=modal.getByRole('button',{name:'Consultar estado da manutenção'});
      await page.evaluate(()=>{
        state.cartrackVehicles[0].eventTs=new Date(Date.now()-29*60000).toISOString();
        window.delayNextAssessment=true;
      });
      await consult.click();
      await page.clock.fastForward(61000);
      await page.evaluate(()=>window.releaseAssessment());
      await assessment.filter({hasText:'Quilometragem: por confirmar'}).waitFor({timeout:2000});
      assert.doesNotMatch(await assessment.textContent(),/Leitura utilizada|km de atraso/);
      await page.evaluate(()=>{state.cartrackVehicles[0].eventTs=new Date().toISOString();});
      await page.evaluate(()=>{window.delayNextAssessment=true;});
      await consult.click();
      await page.evaluate(()=>{
        state.cartrackVehicles.push({...state.cartrackVehicles[0]});
        window.releaseAssessment();
      });
      await assessment.filter({hasText:'Quilometragem: por confirmar'}).waitFor();
      assert.match(await assessment.textContent(),/28.02.2024 \(1000 km\)/);
      await consult.click();
      assert.equal(await page.evaluate(()=>window.assessedKm),null);
      await page.evaluate(()=>{
        state.cartrackVehicles.pop();
        state.cartrackVehicles[0].eventTs=new Date(Date.now()-31*60000).toISOString();
      });
      await consult.click();
      assert.equal(await page.evaluate(()=>window.assessedKm),null);
      await page.evaluate(()=>{state.cartrackVehicles[0].eventTs=new Date().toISOString();});
    } else {
      assert.match(await assessment.textContent(),/Quilometragem: por confirmar/);
    }
    if (integrated) {
      assert.equal(await modal.getByLabel('Odómetro de hoje').isDisabled(),true);
      await page.evaluate(()=>{document.querySelector('[name=current_km]').value='3000';});
    } else await modal.getByLabel('Odómetro de hoje').fill('3000');
    await modal.getByRole('button',{name:'Consultar estado da manutenção'}).click();
    await assessment.filter({hasText:integrated?'Leitura utilizada:':'Leitura introduzida: 3000 km'}).waitFor();
    assert.equal(await page.evaluate(()=>window.assessedKm),integrated?3000.25:3000);
    await page.evaluate(()=>{window.delayNextAssessment=true;});
    await modal.getByRole('button',{name:'Consultar estado da manutenção'}).click();
    await page.clock.setSystemTime(new Date('2026-07-14T23:01:00Z'));
    await page.evaluate(()=>window.releaseAssessment());
    await assessment.filter({hasText:'O dia mudou em Lisboa'}).waitFor({timeout:2000});
    assert.doesNotMatch(await assessment.textContent(),/Leitura introduzida|no limite/);
    await modal.getByRole('button',{name:'Consultar estado da manutenção'}).click();
    await assessment.filter({hasText:'Quilometragem:'}).waitFor();
    assert.equal(await page.evaluate(()=>window.assessedKm),null,'Yesterday’s manual reading cannot assess today’s maintenance');
    if (!integrated) {
      const currentKm = modal.getByLabel('Odómetro de hoje');
      assert.equal(await currentKm.inputValue(),'');
      await currentKm.fill('3012');
      await modal.getByRole('button',{name:'Consultar estado da manutenção'}).click();
      await assessment.filter({hasText:'Leitura introduzida: 3012 km'}).waitFor();
      assert.equal(await page.evaluate(()=>window.assessedKm),3012);
    }
    const performedOn=modal.getByLabel('Data da intervenção');
    await performedOn.fill('2026-07-15');
    assert.equal(await performedOn.evaluate(input=>input.validity.rangeOverflow),false);
    await performedOn.fill('2026-07-16');
    assert.equal(await performedOn.evaluate(input=>input.validity.rangeOverflow),true);
    await performedOn.fill('');
    assert.equal(await page.evaluate(()=>window.services.length),1);
    const serviceDate=modal.getByLabel('Data da intervenção');
    const serviceKm=modal.getByLabel('Odómetro na intervenção');
    const registerService=modal.getByRole('button',{name:'Registar intervenção concluída'});
    const verifyService=modal.getByRole('button',{name:'Verificar intervenção guardada'});
    const serviceMessage=modal.locator('[data-service-message]');
    await serviceDate.fill('2024-02-28');
    await serviceKm.fill('');
    await page.evaluate(()=>{window.serviceFailure='before';});
    await registerService.click();
    await verifyService.waitFor({timeout:2000});
    const failedWrites=await page.evaluate(()=>window.serviceWrites);
    await page.evaluate(()=>{window.rulesOffline=true;});
    await modal.getByRole('button',{name:'Consultar regras guardadas'}).click();
    await modal.getByText('Não foi possível consultar as regras.').waitFor();
    await page.evaluate(()=>{window.rulesOffline=false;});
    await modal.getByRole('button',{name:'Consultar regras guardadas'}).click();
    await verifyService.waitFor({timeout:2000});

    await page.evaluate(()=>{window.serviceReadOffline=true;});
    await verifyService.click();
    await serviceMessage.filter({hasText:'Não foi possível verificar'}).waitFor();
    await page.evaluate(()=>{window.serviceReadOffline=false;});
    await verifyService.click();
    await serviceMessage.filter({hasText:'ainda não mostra'}).waitFor();
    assert.equal(await serviceDate.inputValue(),'2024-02-28');
    assert.equal(await serviceKm.inputValue(),'');
    assert.equal(await page.evaluate(()=>window.serviceWrites),failedWrites);
    await page.evaluate(()=>{window.serviceFailure='after';});
    await registerService.click();
    await verifyService.click();
    await serviceMessage.filter({hasText:'Intervenção confirmada no histórico.'}).waitFor();
    assert.equal(await serviceDate.inputValue(),'');
    assert.equal(await verifyService.count(),0);
    assert.equal(await page.evaluate(()=>window.serviceWrites),failedWrites+1);
    assert.equal(await page.evaluate(()=>window.services.filter(s=>s.odometer_km===null).length),1);
    await serviceDate.fill('2024-02-28');
    await serviceKm.fill('0');
    await page.evaluate(()=>{window.serviceFailure='before';});
    await registerService.click();
    await verifyService.click();
    await serviceMessage.filter({hasText:'ainda não mostra'}).waitFor();
    assert.equal(await serviceKm.inputValue(),'0');
    await serviceKm.fill('');
    assert.equal(await verifyService.count(),0);
    await page.evaluate(()=>{window.serviceFailure=null;});
    await modal.getByLabel('Apenas por inspeção').check();
    await save.click();
    assert.deepEqual(await page.evaluate(()=>window.rules.map(r=>[r.revision,r.interval_km,r.warn_km,r.inspection_only])),[[1,2000,200,false],[2,null,null,true]]);
    await page.evaluate(()=>window.rules.push({...window.rules.at(-1),revision:3}));
    await serviceDate.fill('2024-03-01');
    await serviceKm.fill('0');
    await modal.getByRole('button',{name:'Consultar estado da manutenção'}).click();
    await assessment.filter({hasText:'A regra mudou'}).waitFor();
    assert.equal(await registerService.isEnabled(),false);
    const writesBeforeReload = await page.evaluate(()=>window.serviceWrites);
    await modal.getByLabel('Regra ativa').uncheck();
    await save.click();
    assert.match(await modal.getByRole('status').textContent(),/outra versão/);
    await modal.getByRole('button',{name:'Consultar regras guardadas'}).click();
    assert.match(await modal.getByRole('status').textContent(),/Versão 3/);
    assert.equal(await serviceDate.inputValue(),'2024-03-01');
    assert.equal(await serviceKm.inputValue(),'0');
    assert.equal(await registerService.isEnabled(),true);
    assert.equal(await page.evaluate(()=>window.serviceWrites),writesBeforeReload);
    await registerService.click();
    await serviceMessage.filter({hasText:'Intervenção registada.'}).waitFor();
    assert.deepEqual(await page.evaluate(()=>{
      const {performed_on,odometer_km,rule_revision}=window.services.at(-1);
      return [performed_on,odometer_km,rule_revision,window.serviceWrites];
    }),['2024-03-01',0,3,writesBeforeReload+1]);
    await serviceDate.fill('2024-04-01');

    assert.equal(await modal.getByLabel('Regra ativa').isChecked(),true);
    await modal.getByLabel('Regra ativa').uncheck();
    await save.click();
    assert.equal(await page.evaluate(()=>window.rules.at(-1).enabled),false);
    assert.equal(await serviceDate.inputValue(),'');
    assert.equal(await verifyService.count(),0);
    const versions=modal.locator('[data-rule-history]');
    await versions.getByRole('button',{name:'Consultar versões'}).click();
    assert.match(await versions.locator('li').first().textContent(),/Versão 4 · Inativa · Apenas por inspeção.*admin-test/);
    assert.match(await versions.locator('li').last().textContent(),/Versão 1 · Ativa · 2000 km .*200 km de antecedência/);
    const history=modal.locator('[data-service-history]');
    await history.getByRole('button',{name:'Consultar histórico'}).click();
    assert.equal(await history.locator('li').count(),10);
    assert.match(await history.locator('li').last().textContent(),/0 km · Regra v1/);
    await page.evaluate(()=>{window.historyUnavailable=true;});
    const older=history.getByRole('button',{name:'Ver intervenções anteriores'});
    await older.click();
    await history.getByText('Não foi possível consultar o histórico. Tenta novamente.').waitFor();
    assert.equal(await history.locator('li').count(),10);
    await page.evaluate(()=>{window.historyUnavailable=false;});
    await older.click();
    assert.equal(await history.locator('li').count(),11);
    assert.match(await history.locator('li').last().textContent(),/km por confirmar.*admin-test/);
    assert.equal(await older.isVisible(),false);
    await modal.getByRole('button',{name:'Fechar',exact:true}).click();
    await page.locator('#closeModal').click();
    await page.evaluate(()=>window.rules.push({...window.rules.at(-1),revision:5,enabled:true,
      inspection_only:false,interval_days:5}));
    await page.locator('[data-view="dashboard"]').first().click();
    const alert=page.getByRole('button',{name:'AA-00-AA · Filtro sintético · Prazo: vencida'});
    await alert.waitFor();
    const noticePlate = page.getByLabel('Filtrar avisos por matrícula');
    await noticePlate.selectOption('car-test');
    for (const change of [{enabled:false},{inspection_only:true,interval_days:null}]) {
      await alert.waitFor();
      await page.evaluate(change => {
        const previous = window.rules.at(-1);
        window.rules.push({...previous,...change,revision:previous.revision+1});
      },change);
      await alert.click();
      await modal.getByLabel('Regra da viatura').waitFor();
      assert.equal(await modal.getByLabel('Regra da viatura').inputValue(),'filtro sintético');
      assert.match(await modal.getByRole('status').textContent(),change.enabled === false ? /desativada/ : /apenas por inspeção/);
      if (change.enabled === false) assert.equal(await modal.locator('[data-services]').isVisible(),false);
      await versions.getByRole('button',{name:'Consultar versões'}).click();
      assert.match(await versions.locator('li').first().textContent(),change.enabled === false ? /Inativa/ : /Apenas por inspeção/);
      await modal.getByRole('button',{name:'Fechar',exact:true}).click();
      await page.getByText('Sem avisos de manutenção.').waitFor({timeout:2000});
      assert.equal(await noticePlate.inputValue(),'car-test');
      await page.evaluate(()=>{
        const previous = window.rules.at(-1);
        window.rules.push({...previous,revision:previous.revision+1,enabled:true,inspection_only:false,interval_days:5});
      });
      await page.locator('[data-view="dashboard"]').first().click();
      await noticePlate.selectOption('car-test');
    }
    await page.evaluate(()=>window.rules.push({...window.rules.at(-1),revision:10,component:'FILTRO sintético'}));
    await alert.click();
    assert.equal(await modal.getByLabel('Regra da viatura').inputValue(),'filtro sintético');
    assert.match(await modal.getByRole('status').textContent(),/Versão 10/);
    await modal.getByRole('button',{name:'Fechar',exact:true}).click();
    await page.evaluate(()=>{window.hideRules=true;});
    await alert.click();
    await modal.getByText('A regra deste aviso já não está disponível.').waitFor();
    assert.equal(await save.isEnabled(),false);
    await page.locator('#maintenanceCalendarAlerts p').filter({hasText:'Sem avisos de manutenção.'}).waitFor();
    await page.evaluate(()=>{window.hideRules=false;});
    await modal.getByRole('button',{name:'Consultar regras guardadas'}).click();
    assert.equal(await modal.getByLabel('Regra da viatura').inputValue(),'filtro sintético');
    await page.evaluate(()=>{window.delayService=true;});
    await modal.getByLabel('Data da intervenção').fill('2025-02-28');
    await modal.getByRole('button',{name:'Registar intervenção concluída'}).click();
    await page.waitForFunction(()=>typeof window.finishService==='function');
    await modal.getByRole('button',{name:'Fechar',exact:true}).click();
    await page.evaluate(()=>window.finishService());
    await page.getByText('Sem avisos de manutenção.').waitFor({timeout:3000});
    assert.equal(await alert.count(),0);
    await page.evaluate(()=>{window.calendarUnavailable=true;});
    await page.locator('[data-view="dashboard"]').first().click();
    await page.getByText('Não foi possível consultar os prazos de manutenção.').waitFor();
    assert.equal(await page.getByText('Sem avisos de manutenção.').count(),0);
    await page.evaluate(()=>{window.calendarUnavailable=false;});
    await page.getByRole('button',{name:'Voltar a consultar prazos'}).click();
    await page.getByText('Sem avisos de manutenção.').waitFor();
    await page.evaluate(()=>{window.calendarFixture=Array.from({length:13},(_,i)=>({
      vehicle_id:i===0?'other-test':'car-test',component:'Componente '+i,component_key:'componente '+i,time_status:'unknown'
    }));});
    await page.locator('[data-view="dashboard"]').first().click();
    await page.getByText('Avisos de manutenção: 1 a 10 de 13.').waitFor();
    await page.evaluate(()=>{window.calendarUnavailable=true;});
    await page.getByRole('button',{name:'Avisos seguintes'}).click();
    await page.evaluate(()=>{window.calendarUnavailable=false;});
    await page.getByRole('button',{name:'Voltar a consultar prazos'}).click();
    await page.getByText('Avisos de manutenção: 11 a 13 de 13.').waitFor();
    assert.equal(await page.locator('#maintenanceCalendarAlerts li').count(),3);
    await page.getByRole('button',{name:/Componente 12 ·/}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Avisos seguintes'}).count(),0);
    const plateFilter = page.getByLabel('Filtrar avisos por matrícula');
    await plateFilter.selectOption('car-test');
    await page.getByText('Avisos de manutenção: 1 a 10 de 12.').waitFor();
    await page.getByRole('button',{name:'Avisos seguintes'}).click();
    await page.getByText('Avisos de manutenção: 11 a 12 de 12.').waitFor();
    assert.equal(await plateFilter.inputValue(),'car-test');
    await plateFilter.selectOption('');
    await page.getByText('Avisos de manutenção: 1 a 10 de 13.').waitFor();
    await page.getByRole('button',{name:'Avisos seguintes'}).click();
    await page.getByRole('button',{name:'Avisos anteriores'}).click();
    await page.getByText('Avisos de manutenção: 1 a 10 de 13.').waitFor();
    await page.clock.setSystemTime(new Date('2026-07-15T22:55:00Z'));
    await page.locator('[data-view="dashboard"]').first().click();
    if (integrated) {
      await page.evaluate(()=>{state.cartrackVehicles[0].eventTs=new Date(Date.now()-29*60000).toISOString();
        window.calendarFixture=[{vehicle_id:'car-test',component:'Filtro sintético',
        component_key:'filtro sintético',time_status:'due',km_status:'overdue',km_remaining:-0.25}];});
      await page.locator('[data-view="dashboard"]').first().click();
      await page.getByRole('button',{name:/Prazo: no limite.*Quilometragem: vencida.*CarTrack.*km de atraso/}).waitFor();
      assert.equal(await page.evaluate(()=>window.dashboardKm['car-test']),3000.25);
      await page.evaluate(()=>{window.delayNextCalendar=true;});
      await plateFilter.selectOption('car-test');
      await page.waitForFunction(()=>typeof window.releaseCalendar==='function');
      await page.evaluate(()=>{
        state.cartrackVehicles.push({...state.cartrackVehicles[0]});
        window.calendarFixture=[{...window.calendarFixture[0],km_status:'unknown',km_remaining:null}];
        window.releaseCalendar();
        delete window.releaseCalendar;
      });
      const unknownKm = page.getByRole('button',{name:/Prazo: no limite.*Quilometragem: por confirmar/});
      await unknownKm.waitFor({timeout:2500});
      assert.deepEqual(await page.evaluate(()=>window.dashboardKm),{});
      assert.equal(await plateFilter.inputValue(),'car-test');
      await page.evaluate(()=>{window.delayNextCalendar=true;});
      await plateFilter.selectOption('');
      await page.waitForFunction(()=>typeof window.releaseCalendar==='function');
      await page.evaluate(()=>{
        state.cartrackVehicles.pop();
        window.calendarFixture=[{...window.calendarFixture[0],km_status:'overdue',km_remaining:-0.25}];
        window.releaseCalendar();
        delete window.releaseCalendar;
      });
      await page.getByRole('button',{name:/Prazo: no limite.*Quilometragem: vencida.*CarTrack.*km de atraso/}).waitFor();
      assert.equal(await page.evaluate(()=>window.dashboardKm['car-test']),3000.25);
      const beforeChanges = await page.evaluate(()=>{
        window.delayNextCalendar=true;
        return window.dashboardReads;
      });
      await plateFilter.selectOption('car-test');
      await page.waitForFunction(()=>typeof window.releaseCalendar==='function');
      await page.evaluate(()=>{
        state.cartrackVehicles[0].eventTs = new Date(Date.now()-28*60000).toISOString();
        window.delayNextCalendar=true;
        window.releaseCalendar();
        delete window.releaseCalendar;
      });
      await page.waitForFunction(()=>typeof window.releaseCalendar==='function');
      await page.evaluate(()=>{
        state.cartrackVehicles[0].eventTs = new Date(Date.now()-29*60000).toISOString();
        window.releaseCalendar();
        delete window.releaseCalendar;
      });
      const retryAlerts = page.getByRole('button',{name:'Voltar a consultar prazos'});
      await retryAlerts.waitFor();
      assert.equal(await page.evaluate(()=>window.dashboardReads),beforeChanges+2);
      assert.equal(await page.locator('#maintenanceCalendarAlerts li').count(),0);
      await retryAlerts.click();
      await page.getByRole('button',{name:/Quilometragem: vencida.*CarTrack.*km de atraso/}).waitFor();
      assert.equal(await plateFilter.inputValue(),'car-test');
      await page.evaluate(()=>{
        window.calendarFixture[0].km_status='unknown';
        window.calendarFixture[0].km_remaining=null;
      });
      await page.clock.fastForward(61000);
      await page.getByRole('button',{name:/Quilometragem: por confirmar/}).waitFor();
      assert.deepEqual(await page.evaluate(()=>window.dashboardKm),{});
    }
    const beforeMidnight=await page.evaluate(()=>window.dashboardReads);
    await page.clock.fastForward(5*60000);
    await page.waitForFunction(count=>window.dashboardReads>count,beforeMidnight,{timeout:2500});
    await page.evaluate(()=>{
      window.delayNextCalendar=true;
      window.calendarFixture=[{vehicle_id:'car-test',component:'Resultado anterior',time_status:'due'}];
      document.getElementById('maintenanceCalendarAlerts').dispatchEvent(new Event('maintenancechange'));
    });
    await page.waitForFunction(()=>typeof window.releaseCalendar==='function');
    await page.clock.setSystemTime(new Date('2026-07-17T00:05:00Z'));
    await page.evaluate(()=>{
      window.calendarFixture=[];
      window.dispatchEvent(new Event('pageshow'));
    });
    await page.getByText('Sem avisos de manutenção.').waitFor();
    await page.evaluate(()=>window.releaseCalendar());
    assert.equal(await page.getByRole('button',{name:/Resultado anterior/}).count(),0);
    await page.locator('[data-view="vehicles"]').first().click();
    await page.locator('[data-edit-vehicle="car-test"]').click();
    await page.getByRole('button',{name:'Manutenção preventiva'}).click();
    const component=modal.getByLabel('Componente ou intervenção');
    const tyres=await component.evaluate(input=>Array.from(input.list.options,o=>o.value).filter(name=>name.startsWith('Pneu ')));
    assert.deepEqual(tyres,['Pneu dianteiro esquerdo','Pneu dianteiro direito','Pneu traseiro esquerdo','Pneu traseiro direito']);
    await component.fill(tyres[0]);
    assert.equal(await modal.getByLabel('Intervalo (km)',{exact:true}).inputValue(),'');
    await modal.getByLabel('Apenas por inspeção').check();
    await save.click();
    await modal.getByRole('status').filter({hasText:'Versão 1'}).waitFor();
    assert.equal(await component.inputValue(),tyres[0]);
    const revisions=await page.evaluate(()=>window.rules.length);
    await modal.getByLabel('Regra da viatura').selectOption('');
    await component.fill(tyres[0].toUpperCase());
    await save.click();
    await modal.getByRole('status').filter({hasText:'Já existe uma regra'}).waitFor();
    assert.equal(await component.inputValue(),tyres[0].toUpperCase());
    assert.equal(await page.evaluate(()=>window.rules.length),revisions);
    await component.fill(tyres[1]);
    const interval=modal.getByLabel('Intervalo (km)',{exact:true});
    const reload=modal.getByRole('button',{name:'Consultar regras guardadas'});
    await interval.fill('1234');
    await page.evaluate(()=>{window.ruleFailure='before';});
    await save.click();
    await page.evaluate(()=>{window.rulesOffline=true;});
    await reload.click();
    await page.evaluate(()=>{window.rulesOffline=false;});
    await reload.click();
    assert.equal(await component.inputValue(),tyres[1]);
    assert.equal(await interval.inputValue(),'1234');
    assert.equal(await save.isEnabled(),true);
    assert.equal(await page.evaluate(()=>window.rules.length),revisions);
    await page.evaluate(()=>{window.ruleFailure='after';});
    await save.click();
    await reload.click();
    await modal.getByRole('status').filter({hasText:'Versão 1'}).waitFor();
    assert.equal(await page.evaluate(()=>window.rules.length),revisions+1);
    await interval.fill('2345');
    await page.evaluate(()=>{window.ruleFailure='before';});
    await save.click();
    await reload.click();
    assert.equal(await interval.inputValue(),'2345');
    await page.evaluate(()=>{window.ruleFailure=null;});
    await save.click();
    await modal.getByRole('status').filter({hasText:'Versão 2'}).waitFor();
    assert.equal(await page.evaluate(()=>window.rules.at(-1).interval_km),2345);
    await page.evaluate(()=>{
      const latest=window.rules.at(-1);
      for (let revision=3;revision<=13;revision++) window.rules.push({...latest,revision,interval_days:30,warn_days:0});
    });
    await reload.click();
    await versions.getByRole('button',{name:'Consultar versões'}).click();
    assert.equal(await versions.locator('li').count(),10);
    assert.match(await versions.locator('li').first().textContent(),/Versão 13 .*30 dias .*0 dias de antecedência/);
    const olderVersions=versions.getByRole('button',{name:'Ver versões anteriores'});
    await page.evaluate(()=>{window.versionsOffline=true;});
    await olderVersions.click();
    await versions.getByText('Não foi possível consultar o histórico. Tenta novamente.').waitFor();
    assert.equal(await versions.locator('li').count(),10);
    await page.evaluate(()=>{window.versionsOffline=false;});
    await olderVersions.click();
    const versionNumbers=await versions.locator('li').allTextContents();
    assert.deepEqual(versionNumbers.map(line=>Number(line.match(/Versão (\d+)/)[1])),Array.from({length:13},(_,i)=>13-i));
    assert.equal(await olderVersions.isVisible(),false);
    await modal.getByLabel('Regra da viatura').selectOption('');
    assert.equal(await versions.isVisible(),false);
    assert.equal(await versions.locator('li').count(),0);
    assert.deepEqual(errors,[]);
    console.log('PASS mobile maintenance editor and dashboard, including expiry, midnight and page restoration');
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});

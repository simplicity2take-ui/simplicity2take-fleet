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
    await page.addInitScript(() => {
      const user = {id:'admin-test',email:'admin@example.test'};
      const profile = {...user,role:'admin',status:'Ativo',full_name:'Administrador de teste'};
      const vehicle = {id:'car-test',plate:'AA-00-AA',brand:'Marca',model:'Modelo',status:'Ativo'};
      window.rules = [];
      window.supabase = {createClient:() => ({
        auth:{getSession:async()=>({data:{session:{user}}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})},
        rpc:async()=>({data:[]}),
        from(table) {
          let after, car;
          const query = {select(){return this;}, order(){return this;}, limit(){return this;}, single(){return this;},
            range(){return this;}, gt(key,value){if(key!=='component_key')throw Error('Wrong cursor');after=value;return this;}, in(){return this;}, eq(key,value){if(key==='vehicle_id') car=value;return this;},
            async insert(row){
              if (table!=='fleet_vehicle_maintenance_rules' || row.vehicle_id!==vehicle.id || row.recorded_by!==user.id) throw Error('Wrong write');
              const key=row.component.toLowerCase();
              const previous=window.rules.filter(r=>r.component_key===key).at(-1);
              if (row.revision!==(previous?.revision ?? 0)+1) return {error:{code:'40001'}};
              window.rules.push({...row,component_key:key});
              return {error:null};
            },
            then(resolve){
              if(table==='fleet_current_maintenance_rules'){
                if (car!==vehicle.id) throw Error('Wrong vehicle');
                const latest=new Map(window.rules.map(r=>[r.component_key,r]));
                return resolve({data:[...latest.values()].filter(r=>!after || r.component_key>after).slice(0,100)});
              }
              return resolve({data:table==='profiles'?profile:table==='vehicles'?[vehicle]:[],count:0});
            }
          };
          return query;
        }
      })};
    });
    await page.route('**/*',async route=>{
      const url = new URL(route.request().url());
      if (url.origin!=='http://fleet.test') return route.abort();
      const file = url.pathname==='/' ? 'index.html' : url.pathname.slice(1);
      const contentType = {'.html':'text/html','.js':'application/javascript','.css':'text/css'}[path.extname(file)];
      if (!contentType || path.basename(file)!==file) return route.abort();
      return route.fulfill({contentType,body:await fs.readFile(path.join(root,file))});
    });
    await page.goto('http://fleet.test');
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
    await modal.getByLabel('Apenas por inspeção').check();
    await save.click();
    assert.deepEqual(await page.evaluate(()=>window.rules.map(r=>[r.revision,r.interval_km,r.warn_km,r.inspection_only])),[[1,2000,200,false],[2,null,null,true]]);
    await page.evaluate(()=>window.rules.push({...window.rules.at(-1),revision:3}));
    await modal.getByLabel('Regra ativa').uncheck();
    await save.click();
    assert.match(await modal.getByRole('status').textContent(),/outra versão/);
    await modal.getByRole('button',{name:'Consultar regras guardadas'}).click();
    assert.match(await modal.getByRole('status').textContent(),/Versão 3/);
    assert.equal(await modal.getByLabel('Regra ativa').isChecked(),true);
    await modal.getByLabel('Regra ativa').uncheck();
    await save.click();
    assert.equal(await page.evaluate(()=>window.rules.at(-1).enabled),false);
    assert.deepEqual(errors,[]);
    console.log('PASS mobile maintenance editor: configuration, inspection, concurrency and deactivation');
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});

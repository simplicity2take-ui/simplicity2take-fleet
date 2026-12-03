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
    await page.getByRole('button',{name:'Dados de aquisição'}).click();
    const modal = page.getByRole('dialog',{name:'Aquisição · AA-00-AA'});
    const price = modal.getByLabel('Valor de aquisição');
    const km = modal.getByLabel('Quilómetros à aquisição');
    const send = modal.getByRole('button',{name:'Guardar aquisição'});
    await send.click();
    assert.match(await modal.getByRole('status').textContent(),/pelo menos um/);
    await price.fill('12,345');
    await send.click();
    assert.match(await modal.getByRole('status').textContent(),/duas casas/);
    await price.fill('12345,67');
    await km.fill('0');
    await page.evaluate(()=>{window.dropWrite=true;});
    await send.click();
    assert.match(await modal.getByRole('status').textContent(),/por confirmar/);
    await page.evaluate(()=>{window.failRead=true;});
    await modal.getByRole('button',{name:'Carregar versão guardada'}).click();
    assert.match(await modal.getByRole('status').textContent(),/Não foi possível consultar/);
    await modal.getByRole('button',{name:'Carregar versão guardada'}).click();
    assert.equal(await price.inputValue(),'12345,67');
    assert.equal(await km.inputValue(),'0');
    assert.equal(await page.evaluate(()=>window.acquisitions.length),0);
    await send.click();
    assert.match(await modal.getByRole('status').textContent(),/guardada.*1/);
    await send.click();
    assert.match(await modal.getByRole('status').textContent(),/Versão 1 confirmada/);
    assert.deepEqual(await page.evaluate(()=>window.acquisitions.map(row=>[row.price_cents,row.purchase_km,row.purchased_on])),[[1234567,0,null]]);
    await page.evaluate(()=>window.acquisitions.push({...window.acquisitions[0],revision:2,purchase_km:12}));
    await km.fill('10');
    await send.click();
    assert.match(await modal.getByRole('status').textContent(),/outra versão/);
    await modal.getByRole('button',{name:'Carregar versão guardada'}).click();
    assert.equal(await km.inputValue(),'12');
    assert.equal(await price.inputValue(),'12345,67');
    await km.fill('13');
    await page.evaluate(()=>{window.dropWrite=true;});
    await send.click();
    await modal.getByRole('button',{name:'Carregar versão guardada'}).click();
    assert.equal(await km.inputValue(),'13');
    assert.equal(await page.evaluate(()=>window.acquisitions.length),2);
    await page.evaluate(()=>window.loseResponse=true);
    await send.click();
    assert.match(await modal.getByRole('status').textContent(),/por confirmar/);
    await modal.getByRole('button',{name:'Carregar versão guardada'}).click();
    assert.equal(await km.inputValue(),'13');
    await send.click();
    assert.equal(await page.evaluate(()=>window.acquisitions.length),3);
    const older = modal.getByRole('button',{name:'Ver versões anteriores'});
    await km.fill('14');
    await page.evaluate(()=>{window.failHistory=true;});
    await older.click();
    assert.match(await modal.locator('[data-history] p').textContent(),/indisponível/);
    await older.click();
    const entries = await modal.locator('[data-history] li').allTextContents();
    assert.equal(entries.length,2);
    assert.match(entries[0],/Versão 2.*12 km/);
    assert.match(entries[1],/Versão 1.*por si.*11:00:00.*Compra: por indicar.*12345,67 €.*0 km/);
    assert.equal(await older.isVisible(),false);
    assert.equal(await km.inputValue(),'14');
    assert.equal(await page.evaluate(()=>window.acquisitions.length),3);
    await modal.getByRole('button',{name:'Fechar'}).click();
    assert.equal(await modal.isVisible(),false);
    await page.evaluate(()=>{
      for (let revision=4; revision<=13; revision++) window.acquisitions.push({...window.acquisitions[0],revision});
    });
    await page.getByRole('button',{name:'Dados de venda'}).click();
    const sale = page.getByRole('dialog',{name:'Venda · AA-00-AA'});
    const saleDate = sale.getByLabel('Data de venda');
    const salePrice = sale.getByLabel('Valor de venda');
    const saveSale = sale.getByRole('button',{name:'Guardar venda'});
    await salePrice.fill('8000,50');
    await saveSale.click();
    assert.equal(await saleDate.evaluate(el=>el.validity.valueMissing),true);
    await saleDate.fill('2099-12-31');
    await saveSale.click();
    assert.equal(await saleDate.evaluate(el=>el.validity.rangeOverflow),true);
    await saleDate.fill('2026-03-01');
    await saveSale.click();
    assert.match(await sale.getByRole('status').textContent(),/Venda guardada.*1/);
    const compare = sale.getByRole('button',{name:'Conferir compra e venda guardadas'});
    const comparison = sale.locator('[data-comparison]');
    await salePrice.fill('8100');
    await page.evaluate(()=>{window.comparisonReply={error:{message:'offline'}};});
    await compare.click();
    assert.match(await comparison.textContent(),/indisponível/);
    await page.evaluate(()=>{window.comparisonReply={data:[{purchase_revision:13,sale_revision:1,purchased_on:'2026-03-02',sold_on:'2026-03-01',
      dates_reversed:true,km_reversed:true,purchase_km:12,sale_km:0}]};});
    await compare.click();
    assert.match(await comparison.textContent(),/Compra v13.*Venda v1.*venda em 2026-03-01.*compra em 2026-03-02.*0 km na venda.*12 km na compra/);
    assert.equal(await salePrice.inputValue(),'8100');
    assert.equal(await page.evaluate(()=>window.sales.length),1);
    await saveSale.click();
    await sale.getByRole('button',{name:'Ver versões anteriores'}).click();
    assert.match(await sale.locator('[data-history] li').textContent(),/Venda: 2026-03-01.*8000,50 €.*Odómetro: por indicar/);
    assert.deepEqual(await page.evaluate(()=>window.sales.map(row=>[row.sold_on,row.price_cents,row.sale_km])),[
      ['2026-03-01',800050,null],['2026-03-01',810000,null]
    ]);
    const voidSale = sale.getByRole('button',{name:'Anular registo de venda'});
    page.once('dialog',dialog=>dialog.dismiss());
    await voidSale.click();
    assert.equal(await page.evaluate(()=>window.sales.length),2);
    page.once('dialog',dialog=>dialog.accept('   '));
    await voidSale.click();
    assert.equal(await page.evaluate(()=>window.sales.length),2);
    await page.evaluate(()=>{window.loseResponse=true;});
    page.once('dialog',dialog=>dialog.accept('Matrícula incorreta'));
    await voidSale.click();
    assert.match(await sale.getByRole('status').textContent(),/por confirmar/);
    await sale.getByRole('button',{name:'Carregar versão guardada'}).click();
    assert.match(await sale.getByRole('status').textContent(),/anulado.*Matrícula incorreta/);
    assert.equal(await voidSale.isVisible(),false);
    assert.equal(await saleDate.inputValue(),'');
    assert.equal(await salePrice.inputValue(),'');
    await page.evaluate(()=>{window.comparisonReply={data:[]};});
    await compare.click();
    assert.match(await comparison.textContent(),/requer uma aquisição e uma venda em vigor/);
    await saleDate.fill('2026-04-02');
    await saveSale.click();
    await sale.getByRole('button',{name:'Ver versões anteriores'}).click();
    assert.match(await sale.locator('[data-history] li').first().textContent(),/Versão 3.*por si.*anulado.*Matrícula incorreta/);
    assert.equal(await page.evaluate(()=>window.sales.length),4);
    // Another administrator voids the sale after this editor has loaded revision 4.
    await page.evaluate(()=>window.sales.push({...window.sales.at(-1),revision:5,sold_on:null,void_reason:'Outra matrícula'}));
    await saveSale.click();
    assert.match(await sale.getByRole('status').textContent(),/anulado.*Outra matrícula/);
    assert.equal(await saleDate.inputValue(),'');
    assert.equal(await page.evaluate(()=>window.sales.length),5);
    assert.equal(await page.evaluate(()=>window.acquisitions.length),13);
    await sale.getByRole('button',{name:'Fechar'}).click();
    const listeners = await page.evaluate(()=>window.authListeners.size);
    await page.getByRole('button',{name:'Dados de aquisição'}).click();
    await older.click();
    assert.equal(await modal.locator('[data-history] li').count(),10);
    await older.click();
    const versions = (await modal.locator('[data-history] li').allTextContents()).map(line=>Number(line.match(/Versão (\d+)/)[1]));
    assert.deepEqual(versions,[12,11,10,9,8,7,6,5,4,3,2,1]);
    await page.evaluate(()=>{window.acquisitions.push({...window.acquisitions.at(-1),revision:14,purchase_km:123});window.failRead=true;});
    await send.click();
    assert.match(await modal.getByRole('status').textContent(),/Não foi possível consultar/);
    await modal.getByRole('button',{name:'Carregar versão guardada'}).click();
    assert.equal(await km.inputValue(),'123');
    assert.match(await modal.getByRole('status').textContent(),/Versão 14/);
    assert.equal(await page.evaluate(()=>window.acquisitions.length),14);
    assert.equal(await page.evaluate(()=>window.authListeners.size),listeners+1);
    await page.evaluate(()=>{for (const fn of window.authListeners) fn('SIGNED_IN',{user:{id:'another-test-admin'}});});
    assert.equal(await modal.isVisible(),false);
    assert.equal(await page.evaluate(()=>window.authListeners.size),listeners);
    assert.equal(await page.locator('#acquisitionDialog [data-history] li').count(),0);
    assert.deepEqual(errors,[]);
    console.log('PASS mobile vehicle editor: acquisition, exact cents, unknown fields, concurrent edit and lost response');
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {execFileSync} = require('node:child_process');
const {chromium} = require(process.env.FLEET_PLAYWRIGHT_MODULE || 'playwright');

(async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'fleet-interno-'));
  const browser = await chromium.launch({executablePath:process.env.FLEET_CHROMIUM_PATH});
  try {
    execFileSync(process.execPath,[path.join(__dirname,'../tools/build-internal-preview.cjs'),folder]);
    for (const scenario of ['conference','mileage','transactions','maintenance','driver','documents','lifecycle']) {
      const page = await browser.newPage(scenario==='driver'?{viewport:{width:390,height:844},isMobile:true,hasTouch:true}:{});
      const outbound = [], errors = [];
      await page.route(/^https?:/i, route => {outbound.push(route.request().url()); return route.abort();});
      page.on('pageerror', error => errors.push(error.message));
      if (['conference','mileage','lifecycle'].includes(scenario)) await page.clock.setFixedTime(new Date('2026-11-16T12:00:00Z'));
      await page.goto(pathToFileURL(path.join(folder, scenario+'.html')).href);
      if (scenario === 'conference') {
        await page.locator('[data-view="activity"]').first().click();
        await page.getByRole('button',{name:'Semana anterior'}).click();
        const trips = page.locator('.metric-card').filter({has:page.getByText(/^Viagens Bolt(?: concluídas nos registos)?$/)});
        assert.equal(await trips.locator('strong').innerText(),'5');
        const daily = page.locator('#activity-bolt tbody tr');
        assert.equal(await daily.count(),5);
        for (const row of await daily.all()) assert.equal(await row.locator('td').nth(3).innerText(),'1');
        const panel = page.locator('#activity-conference');
        const expected = [[1,1],[0,1],[1,1],[1,1],[1,1],[1,0],[0,0]];
        for (const [offset,[uber,bolt]] of expected.entries()) {
          const day = String(9 + offset).padStart(2,'0');
          await panel.locator('#tripConferenceDay').fill('2026-11-'+day);
          await panel.locator('[data-trip-conference]').click();
          await panel.getByRole('status').filter({hasText:'Todas as páginas'}).waitFor();
          assert.match(await panel.getByRole('status').innerText(),/cobertura das importações Uber\/Bolt continua por confirmar/i);
          if (uber+bolt === 0) {
            assert.match(await panel.locator('tbody').innerText(),/ausência de registos não prova inatividade/);
            continue;
          }
          const cells = panel.locator('tbody tr').first().locator('td');
          assert.equal(await cells.nth(1).innerText(),'AA-00-AA');
          assert.deepEqual([await cells.nth(2).innerText(),await cells.nth(3).innerText()],[String(uber),String(bolt)]);
          await panel.locator('summary').click();
          const services = await panel.locator('details[open] li').allInnerTexts();
          assert.equal(services.length,uber+bolt);
          for (const service of services) assert.match(service,/Entrada declarada/);
        }
      } else if (scenario === 'mileage') {
        await page.locator('[data-view="activity"]').first().click();
        await page.locator('#shiftRegisterDay').fill('2026-11-10');
        const calculate = page.getByRole('button',{name:'Consultar quilómetros dos turnos'});
        const panel = calculate.locator('xpath=ancestor::article');
        await calculate.click();
        const tracked = panel.locator('tbody tr').filter({hasText:'AA-00-AA'});
        const manual = panel.locator('tbody tr').filter({hasText:'BB-11-BB'});
        await tracked.getByText('120.00 km · CarTrack',{exact:true}).waitFor();
        await manual.getByText('50.00 km · Ficha de turno',{exact:true}).waitFor();
        assert.equal(await panel.locator('tbody tr').count(),2);
        await page.locator('#cartrackIgnitionDay').fill('2026-11-10');
        const ignition = page.getByRole('button',{name:'Consultar ignição'});
        await ignition.click();
        const ignitionPanel = ignition.locator('xpath=ancestor::article');
        await ignitionPanel.getByText('02:00:00',{exact:true}).first().waitFor();
        assert.match(await ignitionPanel.innerText(),/Baseado nos intervalos completos/);
        await page.evaluate(()=>{window.fixture.roster=null;});
        await calculate.click();
        await manual.getByText('Falta leitura CarTrack próxima',{exact:true}).waitFor();
        assert.doesNotMatch(await manual.innerText(),/km · Ficha de turno/);
        await tracked.getByText('120.00 km · CarTrack',{exact:true}).waitFor();
      } else if (scenario === 'lifecycle') {
        await page.locator('[data-view="vehicles"]').first().click();
        const car = page.locator('tbody tr').filter({hasText:'AA-00-AA'});
        await car.getByText('Ativo',{exact:true}).waitFor();
        await car.getByRole('button',{name:'Editar'}).click();
        const modal = page.getByRole('dialog',{name:'Editar veículo'});
        await modal.getByLabel('Modelo',{exact:true}).fill('Modelo de ensaio');
        assert.equal(await modal.getByLabel('Motorista de ensaio',{exact:true}).isChecked(),true);
        await modal.getByRole('button',{name:'Guardar',exact:true}).click();
        await car.getByText('Marca Modelo de ensaio',{exact:true}).waitFor();
        for (const [view,action] of [['vehicles','Arquivar'],['drivers','Desativar']]) {
          await page.locator('[data-view="'+view+'"]').first().click();
          page.once('dialog',d=>d.accept());
          await page.getByRole('button',{name:action,exact:true}).click();
          await page.getByText('Existe um turno aberto. Termine ou encerre o turno antes de continuar.',{exact:true}).waitFor();
        }
        assert.deepEqual(await page.evaluate(()=>[window.lifecycleFixture.car.status,window.lifecycleFixture.driver.status,window.lifecycleFixture.assignment.active_until]),['Ativo','Ativo',null]);
        await page.getByRole('button',{name:'Simular encerramento do turno'}).click();
        await page.locator('[data-view="vehicles"]').first().click();
        page.once('dialog',d=>d.accept());
        await car.getByRole('button',{name:'Arquivar',exact:true}).click();
        await car.getByText('Inativo',{exact:true}).waitFor();
        await car.getByText('Sem motorista',{exact:true}).waitFor();
        await page.locator('[data-view="drivers"]').first().click();
        page.once('dialog',d=>d.accept());
        await page.getByRole('button',{name:'Desativar',exact:true}).click();
        await page.locator('tbody tr').filter({hasText:'Motorista de ensaio'}).getByText('Inativo',{exact:true}).waitFor();
        assert.equal(await page.evaluate(()=>window.lifecycleFixture.assignment.active_until),'2026-11-15');
      } else if (scenario === 'documents') {
        await page.locator('[data-view="documents"]').click();
        const allowed = page.locator('[data-open-doc="current"]');
        await allowed.waitFor();
        assert.equal(await page.locator('[data-open-doc="expired"],[data-open-doc="other"]').count(),0);
        assert.equal(await page.locator('[data-download-doc],[data-delete-document]').count(),0);
        await allowed.click();
        await page.waitForFunction(()=>document.querySelector('#documentViewerContent img')?.naturalWidth===700);
        await page.getByRole('button',{name:'Fechar',exact:true}).click();
        await page.waitForFunction(()=>!document.querySelector('#documentViewerContent').childElementCount);
        assert.equal(await page.evaluate(()=>window.documentFixture.requests),1);
        await page.evaluate(()=>{window.documentFixture.revoked=true;});
        await allowed.click();
        await page.getByText('Documento sem autorização (ensaio).',{exact:true}).waitFor();
        assert.equal(await page.evaluate(()=>window.documentFixture.requests),2);
        assert.equal(await page.locator('#documentViewerModal').evaluate(modal=>modal.open),false);
        assert.equal(await page.locator('#documentViewerContent img').count(),0);
        // Even direct calls cannot open expired or unrelated stale metadata.
        for(const id of ['expired','other']) {
          const denied=await page.evaluate(async id=>{try{await openDocument(id);return false;}catch{return true;}},id);
          assert.equal(denied,true);
        }
        assert.equal(await page.evaluate(()=>window.documentFixture.requests),2);
      } else if (scenario === 'driver') {
        await page.locator('#loginIdentifier').fill('driver@example.test');
        await page.locator('#loginPassword').fill('incorrect-test-password');
        await page.getByRole('button',{name:'Entrar',exact:true}).click();
        await page.getByText('Email/telemóvel ou palavra-passe inválidos.',{exact:true}).waitFor();
        await page.locator('#loginPassword').fill('synthetic-password');
        await page.getByRole('button',{name:'Entrar',exact:true}).click();
        await page.getByRole('heading',{name:'Pronto para começar'}).waitFor();
        await page.locator('#nativeShiftQr').fill('c'.repeat(32));
        await page.getByRole('button',{name:'Reconhecer viatura'}).click();
        await page.getByText('Não foi possível reconhecer a viatura. Confirma o QR e a ligação.',{exact:true}).waitFor();
        assert.equal(await page.getByRole('button',{name:'Iniciar turno',exact:true}).count(),0);
        await page.locator('#nativeShiftQr').fill('a'.repeat(32));
        await page.getByRole('button',{name:'Reconhecer viatura'}).click();
        await page.getByRole('heading',{name:'AA-00-AA',exact:true}).waitFor();
        await page.getByRole('button',{name:'Iniciar turno',exact:true}).click();
        await page.getByRole('heading',{name:'Turno em curso'}).waitFor();
        await page.reload();
        await page.getByRole('heading',{name:'Turno em curso'}).waitFor();
        await page.getByRole('button',{name:'Terminar turno',exact:true}).click();
        await page.getByRole('heading',{name:'Pronto para começar'}).waitFor();
        await page.getByText('Quilómetros Cartrack por confirmar',{exact:true}).waitFor();
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>390),false);
        assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('fixture-shifts')).length),1);
      } else {
        await page.locator('[data-view="vehicles"]').first().click();
        await page.locator('[data-edit-vehicle="car-test"]').click();
        if (scenario === 'maintenance') {
          await page.getByRole('button',{name:'Manutenção preventiva'}).click();
          const modal = page.getByRole('dialog',{name:/Manutenção preventiva/});
          await modal.getByLabel('Componente ou intervenção').fill('Filtro sintético');
          await modal.getByLabel('Intervalo (km)',{exact:true}).fill('2000');
          await modal.getByRole('button',{name:'Guardar regra'}).click();
          await modal.getByRole('status').filter({hasText:'Versão 1'}).waitFor();
        } else {
          await page.getByRole('button',{name:'Dados de aquisição'}).click();
          const modal = page.getByRole('dialog',{name:/Aquisição/});
          await modal.getByLabel('Valor de aquisição').fill('1000,00');
          await modal.getByRole('button',{name:'Guardar aquisição'}).click();
          await modal.getByRole('status').filter({hasText:'Versão 1'}).waitFor();
        }
      }
      assert.deepEqual(errors,[]);
      assert.deepEqual(outbound,[]);
      await page.close();
      console.log('PASS offline:',scenario);
    }
  } finally {await browser.close(); await fs.rm(folder,{recursive:true,force:true});}
})().catch(error => {console.error(error);process.exitCode=1;});

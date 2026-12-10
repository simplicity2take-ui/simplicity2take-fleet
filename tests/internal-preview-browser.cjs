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
    for (const scenario of ['conference','mileage','transactions','maintenance']) {
      const page = await browser.newPage();
      const outbound = [], errors = [];
      await page.route(/^https?:/i, route => {outbound.push(route.request().url()); return route.abort();});
      page.on('pageerror', error => errors.push(error.message));
      if (['conference','mileage'].includes(scenario)) await page.clock.setFixedTime(new Date('2026-11-16T12:00:00Z'));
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

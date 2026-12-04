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
    for (const scenario of ['conference','transactions','maintenance']) {
      const page = await browser.newPage();
      const outbound = [], errors = [];
      await page.route(/^https?:/i, route => {outbound.push(route.request().url()); return route.abort();});
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(pathToFileURL(path.join(folder, scenario+'.html')).href);
      if (scenario === 'conference') {
        await page.locator('[data-view="activity"]').first().click();
        await page.locator('#tripConferenceDay').fill('2026-11-10');
        await page.locator('[data-trip-conference]').click();
        await page.locator('#activity-conference summary').click();
        await page.getByText('Motorista de teste',{exact:true}).first().waitFor();
        assert.match(await page.locator('#activity-conference details[open]').innerText(),/Entrada declarada/);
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

// Run with Playwright and Chromium. All portal assets and responses come from local fixtures.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require(process.env.FLEET_PLAYWRIGHT_MODULE || 'playwright');

const installFixture = require('./fixtures/conference.cjs');

async function checkMobile(browser) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const origin = 'http://fleet.test';
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === origin && /^\/(?:[\w.-]+)?$/.test(url.pathname)) {
      return route.fulfill({ path: path.join(__dirname, '..', url.pathname.slice(1) || 'index.html') });
    }
    if (url.href === 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2') {
      return route.fulfill({ contentType: 'application/javascript', body: '(' + installFixture.toString() + ')()' });
    }
    return route.abort();
  });
  try {
    await page.clock.setFixedTime(new Date('2026-11-10T12:00:00Z'));
    await page.goto(origin);
    await page.locator('[data-view="activity"]').click();
    await page.locator('a[href="#activity-conference"]').tap();
    const panel = page.locator('#activity-conference');
    const status = panel.getByRole('status');
    await status.filter({ hasText: 'Todas as páginas' }).waitFor();
    assert.equal(await panel.locator('tbody tr').count(), 1);
    const reads = await page.evaluate(() => window.fixture.reads);
    await panel.locator('summary').click();
    const detail = panel.locator('details[open]');
    assert.match(await detail.innerText(), /Recolha: Sem registo/);
    assert.match(await detail.innerText(), /Entrada declarada:/);
    assert.equal(await page.evaluate(() => window.fixture.reads), reads);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 390), 'Page overflows the mobile viewport');
    assert.ok(await panel.locator('.table-wrap').evaluate(element =>
      element.scrollWidth > element.clientWidth && getComputedStyle(element).overflowX === 'auto'
    ), 'The wide table must scroll within the panel');
    const search = panel.getByLabel('Motorista ou matrícula');
    const submit = panel.getByRole('button', { name: 'Conferir viagens e turnos' });
    await search.fill('ZZ99ZZ');
    await submit.click();
    await status.filter({ hasText: '0 combinações apresentadas' }).waitFor();
    await page.evaluate(() => { window.fixture.partial = true; });
    await search.fill('AA00AA');
    await submit.click();
    await status.filter({ hasText: 'Consulta parcial' }).waitFor();
    await panel.locator('summary').click();
    assert.match(await detail.innerText(), /Consulta parcial: declaração por confirmar/);
    assert.doesNotMatch(await detail.innerText(), /Entrada declarada:/);
    const calculate = page.getByRole('button',{name:'Consultar quilómetros dos turnos'});
    await page.evaluate(()=>{window.fixture.roster=['AA00AA'];});
    await calculate.click();
    await page.getByText('Falta leitura CarTrack próxima',{exact:true}).waitFor();
    await page.evaluate(()=>{window.fixture.roster=['BB11BB'];});
    await calculate.click();
    await page.getByText('100.00 km · Ficha de turno',{exact:true}).waitFor();
    await page.evaluate(()=>{
      const previous = window.fixture.events[1];
      window.fixture.events.push(
        {...previous,id:'next-entry',driver_id:'other',driver_name:'Segundo motorista',event_kind:'entry',registered_at:'2026-11-10T11:05:00Z',declared_odometer_km:1190},
        {...previous,id:'next-exit',driver_id:'other',driver_name:'Segundo motorista',registered_at:'2026-11-10T11:55:00Z',declared_odometer_km:1210}
      );
    });
    await calculate.click();
    const warning = page.getByText('Conferir os odómetros das duas fichas na troca de turno',{exact:true});
    await warning.first().waitFor();
    assert.equal(await warning.count(),2);
    await page.evaluate(()=>{window.fixture.events[2].declared_odometer_km=1200;});
    await calculate.click();
    await page.getByText('10.00 km · Ficha de turno',{exact:true}).waitFor();
    assert.equal(await warning.count(),0);
    const mileagePanel = calculate.locator('xpath=ancestor::article');
    for (const failure of ['offline','second-page']) {
      await page.evaluate(mode=>{window.fixture.historyFailure=mode;}, failure);
      await calculate.click();
      await mileagePanel.getByRole('alert').waitFor();
      const firstShift = mileagePanel.locator('tbody tr').first();
      assert.equal(await mileagePanel.locator('tbody tr').count(),2);
      assert.match(await firstShift.innerText(),/Motorista de teste/);
      assert.match(await firstShift.innerText(),/AA-00-AA/);
      assert.match(await firstShift.innerText(),/Histórico parcial/);
      assert.doesNotMatch(await mileagePanel.innerText(),/km · Ficha de turno/);
    }
    await page.evaluate(()=>{window.fixture.historyFailure=null;});
    await calculate.click();
    await mileagePanel.getByText('100.00 km · Ficha de turno',{exact:true}).waitFor();
    assert.equal(await mileagePanel.getByRole('alert').count(),0);
    await page.evaluate(()=>{window.fixture.events[0].review_flags=['source_changed_pending_review'];});
    const register = page.locator('#activity-turns');
    await register.getByRole('button',{name:'Consultar turnos'}).click();
    assert.match(await register.locator('tbody tr').first().innerText(),/Ficha alterada na reimportação/);
    await page.evaluate(()=>{window.fixture.formUnavailable=true;});
    await calculate.click();
    await mileagePanel.getByText('Não foi possível carregar os registos de turno importados.',{exact:true}).waitFor();
    assert.equal(await mileagePanel.locator('tbody tr').count(),0);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.FLEET_CHROMIUM_PATH });
  try {
    await checkMobile(browser);
    console.log('PASS mobile conference: navigation, details, filtering, partial results and viewport');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

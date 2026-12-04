// Run from the repository root with Playwright and Chromium. All network requests are intercepted.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require(process.env.FLEET_PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(__dirname, '..');

function sessionFixture() {
  let notify;
  const id = sessionStorage.getItem('fixture-user') || (location.pathname.startsWith('/teste/') ? 'fixture-first-driver' : 'fixture-admin');
  const user = {id, email: id + '@example.invalid'};
  const role = id === 'fixture-admin' ? 'admin' : 'driver';
  const profile = {id, role, status: 'Ativo', full_name: id};
  window.switchFixtureAccount = next => {
    sessionStorage.setItem('fixture-user', next);
    notify('SIGNED_IN', {user: {id: next}});
  };
  window.supabase = {createClient: () => ({
    auth: {
      onAuthStateChange(fn) { notify = fn; },
      getSession: async () => ({data: {session: {user}}})
    },
    from(table) {
      const query = {
        select() {return query;}, eq() {return query;}, in() {return query;},
        order() {return query;}, limit() {return query;}, range() {return query;}, single() {return query;},
        then(resolve) {resolve({data: table === 'profiles' ? profile : [], count: 0});}
      };
      return query;
    },
    rpc: async () => ({data: {}})
  })};
}

(async () => {
  const browser = await chromium.launch({executablePath: process.env.FLEET_CHROMIUM_PATH, headless: true});
  try {
    for (const entry of ['/', '/teste/']) {
      const context = await browser.newContext({serviceWorkers: 'block'});
      await context.addInitScript(sessionFixture);
      await context.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin === 'https://fleet.invalid') {
          const file = path.resolve(root, '.' + url.pathname + (url.pathname.endsWith('/') ? 'index.html' : ''));
          if (file.startsWith(root + path.sep)) return route.fulfill({path:file});
        }
        if (route.request().resourceType() === 'script') return route.fulfill({contentType:'application/javascript', body:''});
        return route.abort();
      });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.goto('https://fleet.invalid' + entry);
      const initialId = entry === '/' ? 'fixture-admin' : 'fixture-first-driver';
      await page.waitForFunction(id => document.querySelector('#sessionName').textContent === id, initialId);
      if (entry === '/') await page.evaluate(() => openModal('document', '', {scope:'company'}));
      await page.evaluate(id => window.switchFixtureAccount(id), initialId);
      assert.equal(await page.locator('#entityModal').evaluate(dialog => dialog.open), entry === '/');
      await Promise.all([
        page.waitForNavigation(),
        page.evaluate(() => window.switchFixtureAccount('fixture-driver'))
      ]);
      await page.waitForFunction(() => document.querySelector('#sessionName').textContent === 'fixture-driver');
      assert.equal(await page.locator('#sessionRole').textContent(), 'Motorista');
      assert.equal(await page.locator('#entityModal').evaluate(dialog => dialog.open), false);
      assert.deepEqual(errors, []);
      await context.close();
      console.log('PASS account switch:', entry);
    }
  } finally { await browser.close(); }
})().catch(error => {console.error(error); process.exitCode = 1;});

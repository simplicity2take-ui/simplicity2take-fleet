// Run with Playwright, Chromium and the PDF.js build referenced by the portal.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const { chromium } = require(process.env.FLEET_PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(__dirname, '..');
const pdfBuild = process.env.FLEET_PDFJS_BUILD || path.dirname(require.resolve('pdfjs-dist/legacy/build/pdf.min.mjs'));

function samplePdf() {
  const content = 'BT /F1 12 Tf 10 350 Td (Carta Verde documento ficticio para ensaio integral da leitura PDF) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>',
    ...Array(2).fill('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 400] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>'),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream',
  ];
  let file = '%PDF-1.4\n';
  const offsets = objects.map((value, i) => {
    const offset = file.length;
    file += (i + 1) + ' 0 obj\n' + value + '\nendobj\n';
    return offset;
  });
  const start = file.length;
  file += 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n' + offsets.map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('');
  return file + 'trailer\n<< /Size ' + (objects.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + start + '\n%%EOF\n';
}

function fixture({ role, pdf }) {
  const profile = { id: 'user', role, status: 'Ativo', full_name: 'Teste', email: 'user@example.invalid' };
  const driver = { id: 'driver', profile_id: profile.id, status: 'Ativo' };
  const docs = ['pdf', 'png'].map(ext => ({
    id: ext, name: 'Teste.' + ext, driver_id: role === 'driver' ? driver.id : null,
    original_file_name: 'Teste.' + ext, mime_type: ext === 'png' ? 'image/png' : 'application/pdf',
    drive_file_id: ext,
  }));
  let onAuthChange, signedIn = true;
  window.endFixtureSession = () => { signedIn = false; onAuthChange('SIGNED_OUT'); };
  window.supabase = { createClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: signedIn ? { user: profile, access_token: 'fixture-token' } : null } }),
      onAuthStateChange(fn) { onAuthChange = fn; },
    },
    from(table) {
      const data = { profiles: profile, drivers: [driver], documents: docs }[table] || [];
      const q = {
        select: () => q, in: () => q, eq: () => q, order: () => q, range: () => q, single: () => q, limit: () => q,
        then(resolve) { resolve({ data, error: null, count: 0 }); },
      };
      return q;
    },
    rpc: async name => ({data:name==='s2t_list_internal_documents' ? docs.map(doc=>({...doc,edit_revision:1,viewer_driver_ids:[]})) : null}),
  }) };
  const realFetch = window.fetch.bind(window);
  window.fetch = async (url, options) => {
    if (!String(url).endsWith('/functions/v1/document-access')) return realFetch(url, options);
    if (window.holdDocument) await new Promise(resolve => { window.releaseDocument = resolve; });
    const png = JSON.parse(options.body).document_id === 'png';
    const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
    return new Response(png ? Uint8Array.from(atob(image), c => c.charCodeAt(0)) : pdf, {
      headers: { 'content-type': png ? 'image/png' : 'application/pdf' },
    });
  };
}

async function check(browser, entry, role) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    await context.addInitScript(fixture, { role, pdf: samplePdf() });
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin === 'https://fleet.invalid') {
        const pathname = url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname;
        const file = path.resolve(root, '.' + pathname);
        if (file.startsWith(root + path.sep)) {
          if (path.basename(file) === 'app.js') {
            const body = (await fs.readFile(file, 'utf8'))
              .replace(/(const SUPABASE_URL = )"[^"]*";/g, '$1"https://backend.invalid";')
              .replace(/(const SUPABASE_PUBLISHABLE_KEY = )"[^"]*";/g, '$1"offline-fixture";');
            return route.fulfill({contentType:'application/javascript', body});
          }
          return route.fulfill({path:file});
        }
      }
      if (url.origin === 'https://cdn.jsdelivr.net' && ['/npm/pdfjs-dist@4.10.38/legacy/build/pdf.min.mjs', '/npm/pdfjs-dist@4.10.38/legacy/build/pdf.worker.min.mjs'].includes(url.pathname)) {
        return route.fulfill({ path: path.join(pdfBuild, path.basename(url.pathname)), headers: { 'access-control-allow-origin': '*', 'content-type': 'text/javascript' } });
      }
      if (url.origin === 'https://cdn.jsdelivr.net') return route.fulfill({ body: '', contentType: 'text/javascript' });
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto('https://fleet.invalid' + entry);
    await page.locator('[data-view="documents"]').click();
    if (role === 'admin') {
      // Keep a fetch pending across the auth callback, then wait for the actual consumer.
      const result = page.evaluate(async () => {
        window.holdDocument = true;
        try { await downloadDocument('pdf'); return 'completed'; } catch { return 'cancelled'; }
      });
      await page.waitForFunction(() => typeof window.releaseDocument === 'function');
      await page.evaluate(() => { window.endFixtureSession(); window.releaseDocument(); });
      assert.equal(await result, 'cancelled');
      assert.equal(await page.evaluate(() => documentBlobCache.size), 0);
    } else {
      const reading = await page.evaluate(async pdf => {
        const file = new File([pdf], 'fixture.pdf', {type:'application/pdf'});
        const result = await window.FleetDocumentReader.read(file, 'vehicle');
        return {result, version:window.pdfjsLib.version, worker:window.pdfjsLib.GlobalWorkerOptions.workerSrc};
      }, samplePdf());
      assert.equal(reading.version, '4.10.38');
      assert.match(reading.worker, /4\.10\.38\/legacy\/build\/pdf\.worker\.min\.mjs$/);
      assert.equal(reading.result.type, 'Carta Verde');
      assert.equal(reading.result.contentRead, true);
      assert.equal(reading.result.pagesRead, 2);
      await page.locator('[data-open-doc="pdf"]').click();
      await page.locator('canvas[aria-label="Página 2 de 2"]').waitFor();
      await page.getByRole('button', { name: 'Fechar', exact: true }).click();
      await page.waitForFunction(() => !document.querySelector('#documentViewerContent').childElementCount);
      await page.locator('[data-open-doc="png"]').click();
      await page.waitForFunction(() => document.querySelector('#documentViewerContent img')?.naturalWidth === 1);
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#documentViewerContent').childElementCount);
      for (const action of ['close', 'logout']) {
        const pending = page.evaluate(async () => {
          window.holdDocument = true; window.releaseDocument = null; await openDocument('pdf');
        });
        await page.waitForFunction(() => typeof window.releaseDocument === 'function');
        if (action === 'close') await page.locator('#closeDocumentViewer').click();
        else await page.evaluate(() => window.endFixtureSession());
        await page.evaluate(() => window.releaseDocument());
        await pending;
        await page.waitForFunction(() => !document.querySelector('#documentViewerModal').open &&
          !document.querySelector('#documentViewerContent').childElementCount);
      }
    }
    assert.deepEqual(errors, []);
    console.log('PASS', entry, role);
  } finally { await context.close(); }
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.FLEET_CHROMIUM_PATH, headless: true,
    args: ['--host-resolver-rules=MAP * ~NOTFOUND'] });
  try {
    await check(browser, '/', 'driver');
    await check(browser, '/teste/', 'driver');
    await check(browser, '/', 'admin');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });

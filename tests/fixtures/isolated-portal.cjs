// One closed network boundary for operational browser tests. No live credentials
// or remote assets are needed, even if a test fixture omits an endpoint.
const fs = require('node:fs/promises');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const origin = 'https://fleet.invalid';
const csp = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'";
async function routePortal(route) {
  const url = new URL(route.request().url());
  if (url.origin !== origin) return route.abort();
  const file = url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname;
  const relative = file.slice(1);
  if (!/^(?:teste\/)?[\w.-]+\.(?:html|js|css)$/.test(relative)) return route.abort();
  const contentType = {'.html':'text/html','.js':'application/javascript','.css':'text/css'}[path.extname(relative)];
  try {
    let body = await fs.readFile(path.join(root, relative), 'utf8');
    if (path.basename(relative) === 'app.js') body = body
      .replace(/(const SUPABASE_URL = )"[^"]*";/g, '$1"https://backend.invalid";')
      .replace(/(const SUPABASE_PUBLISHABLE_KEY = )"[^"]*";/g, '$1"offline-fixture";');
    return await route.fulfill({ contentType, body, headers:relative.endsWith('.html')?{'Content-Security-Policy':csp}:{} });
  } catch { return route.abort(); }
}
const launchArgs = ['--host-resolver-rules=MAP * ~NOTFOUND'];
module.exports = { origin, routePortal, launchArgs };

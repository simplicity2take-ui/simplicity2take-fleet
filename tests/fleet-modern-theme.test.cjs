const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
test('presentation theme is local, shared and loaded after older styles',()=>{
  for(const p of ['index.html','teste/index.html']){
    const html=read(p); const links=[...html.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/g)].map(m=>m[1]);
    assert.match(links.at(-1),/fleet-modern\.css\?v=/);
    assert.ok(links.every(s=>!s.startsWith('http')));
    assert.match(html,/class="logo fleet-brand"/);
    assert.match(html,/class="fleet-login-copy"/);
    assert.match(html,/id="loginIdentifier"/);
    assert.match(html,/id="loginPassword"/);
  }
  const css=read('fleet-modern.css');
  assert.doesNotMatch(css,/@import|https?:\/\//);
  assert.match(css,/:focus-visible/);
  assert.match(css,/prefers-reduced-motion/);
});
test('presentation script is shared, contains no API configuration and marks navigation semantically',()=>{
  for(const p of ['index.html','teste/index.html']){
    const html=read(p);
    assert.match(html,/fleet-modern-ui\.js\?v=/);
  }
  const js=read('fleet-modern-ui.js');
  assert.match(js,/const FLEET_NAV_ICON = Object\.freeze/);
  assert.match(js,/aria-current", "page"/);
  assert.match(js,/aria-hidden", "true"/);
  assert.match(js,/fleet-overview-metrics/);
  assert.doesNotMatch(js,/supabase|fetch\(|https?:\/\/|localStorage|sessionStorage/i);
});

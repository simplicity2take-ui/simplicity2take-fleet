const installFixture=require('./fixtures/transactions.cjs');
const {chromium}=require(process.env.FLEET_PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const root=path.resolve(__dirname,'..');

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.FLEET_CHROMIUM_PATH});
  try {
    for(const portal of ['', 'teste/']){
      const page=await browser.newPage({viewport:{width:390,height:844},serviceWorkers:'block'});
      const errors=[],outbound=[];
      page.on('pageerror',err=>errors.push(err.message));
      await page.addInitScript({content:'('+installFixture.toString()+')(); ('+function(){
        const create=window.supabase.createClient;
        const id='12345678-1234-4123-8123-123456789abc';
        window.boltFixture={enabled:false,pending:true,calls:[],loseResponse:true,id};
        window.supabase.createClient=()=>{
          const client=create();
          client.auth.signOut=async()=>{window.boltFixture.signOuts=(window.boltFixture.signOuts||0)+1;return {error:null};};
          client.auth.signInWithPassword=async()=>({data:{user:{id:'admin-test',email:'admin@example.test'}},error:null});
          client.functions={async invoke(name,{body}){
            const f=window.boltFixture;f.calls.push({name,body});
            if(name!=='bolt-sync')throw Error('Unexpected provider request');
            if(body.pending_only)return {data:{ok:true,state:f.pending?'pending':'none',sync_id:id,created_at:'2026-12-09T12:00:00Z',recoveryAvailable:f.enabled}};
            if(body.cancel_pending){
              if(!f.enabled||!f.pending||body.sync_id!==id||!body.confirm_recovery)throw Error('Invalid cancellation');
              f.pending=false;
              if(f.loseResponse)throw Error('Synthetic lost response');
              return {data:{ok:true,sync_id:id,state:'rejected'}};
            }
            if(body.status_only&&body.sync_id===id)return {data:{ok:true,sync_id:id,state:f.pending?'unknown':'rejected'}};
            throw Error('Unexpected request');
          }};
          return client;
        };
      }.toString()+')();'});
      await page.route('**/*',async route=>{
        const url=new URL(route.request().url());
        if(url.origin!=='http://fleet.test'){outbound.push(url.origin);return route.abort();}
        const file=url.pathname.endsWith('/')?url.pathname+'index.html':url.pathname;
        const relative=file.slice(1);
        if(!/^(?:teste\/)?[\w.-]+\.(?:html|js|css)$/.test(relative))return route.abort();
        const contentType={'.html':'text/html','.js':'application/javascript','.css':'text/css'}[path.extname(relative)];
        try{
          let body=await fs.readFile(path.join(root,relative),'utf8');
          if(relative.endsWith('app.js'))body=body.replace(/(const SUPABASE_URL = )"[^"]*";/g,'$1"https://fleet.invalid";')
            .replace(/(const SUPABASE_PUBLISHABLE_KEY = )"[^"]*";/g,'$1"offline-fixture";');
          return await route.fulfill({contentType,body,headers:relative.endsWith('.html')?{
            'Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'"
          }:{}});
        }catch{return route.abort();}
      });
      // CDN dependencies are blocked and fixture supplies Supabase locally.
      await page.goto('http://fleet.test/'+portal);
      if(portal){
        // The driver-only portal must reject both restored and explicit admin login.
        await page.waitForFunction(()=>window.boltFixture.signOuts===1);
        await page.locator('#toast').filter({hasText:'Este QR é exclusivo para acesso de motorista'}).waitFor();
        await page.locator('#loginIdentifier').fill('admin@example.test');
        await page.locator('#loginPassword').fill('fixture-only-password');
        await page.locator('#loginForm button[type=submit]').click();
        await page.waitForFunction(()=>window.boltFixture.signOuts===2);
        await page.locator('#toast').filter({hasText:'Email/telemóvel ou palavra-passe inválidos'}).waitFor();
        assert.equal(await page.locator('#loginScreen').isVisible(),true);
        assert.equal(await page.locator('#appShell').isVisible(),false);
        assert.equal(await page.locator('[data-bolt-recovery-panel]').count(),0);
        assert.deepEqual(await page.evaluate(()=>window.boltFixture.calls),[]);
        assert.deepEqual(errors,[]);
        assert.deepEqual(outbound,[]);
        await page.close();
        console.log('PASS isolated mobile driver portal rejects admin recovery access');
        continue;
      }
      await page.locator('[data-view="settings"]').first().click();
      const panel=page.locator('[data-bolt-recovery-panel]');
      const check=panel.getByRole('button',{name:'Consultar operação pendente'});
      const cancel=panel.getByRole('button',{name:'Cancelar operação pendente'});
      const status=panel.getByRole('status');
      assert.equal(await cancel.isDisabled(),true);
      await check.click();
      await status.filter({hasText:'Recuperação bloqueada'}).waitFor();
      assert.equal(await cancel.isDisabled(),true);
      await page.evaluate(()=>{window.boltFixture.enabled=true;localStorage.setItem('s2t-fleet-bolt-pending-v1',window.boltFixture.id);});
      await check.click();
      await status.filter({hasText:'selecione o motivo'}).waitFor();
      assert.equal(await cancel.isEnabled(),true);
      await panel.getByLabel('Motivo da resolução').selectOption('interrupted_request');
      page.once('dialog',dialog=>dialog.dismiss());
      await cancel.click();
      assert.equal(await page.evaluate(()=>window.boltFixture.calls.filter(x=>x.body.cancel_pending).length),0);
      page.once('dialog',dialog=>dialog.accept());
      await cancel.click();
      await status.filter({hasText:'encerrada sem gravação'}).waitFor();
      assert.equal(await page.evaluate(()=>localStorage.getItem('s2t-fleet-bolt-pending-v1')),null);
      const calls=await page.evaluate(()=>window.boltFixture.calls);
      assert.equal(calls.filter(x=>x.body.cancel_pending).length,1);
      assert.equal(calls.filter(x=>x.body.status_only).length,1);
      assert.equal(calls.find(x=>x.body.cancel_pending).body.reason,'interrupted_request');
      await check.click();await status.filter({hasText:'Não existe uma operação Bolt pendente'}).waitFor();
      assert.equal(await cancel.isDisabled(),true);
      assert.deepEqual(errors,[]);
      // Every external attempt was intercepted; no network request could leave the fixture.
      assert.deepEqual(outbound,[],'CSP must prevent all external requests');
      await page.close();
      console.log('PASS isolated mobile browser recovery:',portal||'root');
    }
  }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});

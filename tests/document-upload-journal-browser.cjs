const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const {chromium} = require(process.env.FLEET_PLAYWRIGHT_MODULE || 'playwright');
const script = fs.readFileSync(path.join(__dirname,'..','document-upload-recovery.js'));

(async()=>{
  const server = http.createServer((req,res)=>{
    if(req.url==='/journal.js'){res.setHeader('Content-Type','application/javascript; charset=utf-8');return res.end(script);}
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.end('<!doctype html><title>Isolated document journal</title><script src="/journal.js"></script>');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let browser;
  try {
    browser=await chromium.launch({executablePath:process.env.FLEET_CHROMIUM_PATH || '/usr/bin/chromium',headless:true,args:['--no-sandbox']});
    const context=await browser.newContext();
    const first=await context.newPage(),second=await context.newPage();
    const url='http://127.0.0.1:'+server.address().port;
    await first.goto(url);await second.goto(url);
    assert.equal(await first.evaluate(()=>document.characterSet),'UTF-8');
    const receipt=await first.evaluate(async()=>FleetDocumentRecovery.run('fixture-A',async j=>{
      const uploadId=crypto.randomUUID();
      const record={v:1,uploadId,creationId:uploadId,scopeHash:await j.hash('fictitious-document'),editRevision:null,phase:'drive',intentHash:null,sqlRevision:null};
      j.write(record);return record;
    }));
    await first.reload();
    assert.deepEqual(await first.evaluate(()=>FleetDocumentRecovery.run('fixture-A',j=>j.read())),receipt);
    assert.deepEqual(await second.evaluate(()=>FleetDocumentRecovery.run('fixture-A',j=>j.read())),receipt);
    assert.equal(await second.evaluate(()=>FleetDocumentRecovery.run('fixture-B',j=>j.read())),null);
    await first.evaluate(()=>{
      window.lockStarted=false;
      window.lockPromise=FleetDocumentRecovery.run('fixture-A',()=>new Promise(resolve=>{
        window.releaseLock=resolve;
        window.lockStarted=true;
      }));
    });
    await first.waitForFunction(()=>window.lockStarted);
    const held=await first.evaluate(async()=>{const snapshot=await navigator.locks.query();return snapshot.held.length;});
    assert.equal(held,1,'The first tab must hold the real browser lock');
    const blocked=await second.evaluate(async()=>{
      let entered=false;
      try {await FleetDocumentRecovery.run('fixture-A',()=>{entered=true;});return {entered,error:null};}
      catch(e){return {entered,error:e.message};}
    });
    assert.equal(blocked.entered,false,'The second tab must not enter the protected operation');
    assert.match(blocked.error,/gravação de documento em curso/,'Expected the recovery module to reject the competing tab');
    await first.evaluate(async()=>{window.releaseLock();await window.lockPromise;});
    await second.evaluate(id=>FleetDocumentRecovery.run('fixture-A',j=>j.clear(id)),receipt.uploadId);
    assert.equal(await first.evaluate(()=>FleetDocumentRecovery.run('fixture-A',j=>j.read())),null);
    await context.close();
    console.log('PASS: Chromium real storage, reload, cross-tab exclusion, account isolation and cleanup.');
  }finally{
    if(browser)await browser.close();
    await new Promise(resolve=>server.close(resolve));
  }
})().catch(err=>{console.error(err);process.exitCode=1;});

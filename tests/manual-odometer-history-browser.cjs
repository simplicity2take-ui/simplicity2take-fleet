const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require(process.env.FLEET_PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(__dirname, '..');

(async () => {
  const browser = await chromium.launch({executablePath:process.env.FLEET_CHROMIUM_PATH, headless:true});
  try {
    const page = await browser.newPage({viewport:{width:390,height:844}});
    await page.route('**/*', route => route.abort());
    const html = fs.readFileSync(path.join(root,'index.html'),'utf8');
    await page.setContent(html.match(/<dialog id="manualOdometerDialog"[\s\S]*?<\/dialog>/)[0]);
    await page.addStyleTag({path:path.join(root,'styles.css')});
    for (const script of ['shift-mileage.js','vehicle-manual-odometer.js']) {
      await page.addScriptTag({path:path.join(root,script)});
    }
    await page.evaluate(async () => {
      const rows = Array.from({length:13}, (_,i) => ({
        km:4000-i, recorded_at:new Date(Date.UTC(2026,1,20-i)).toISOString(),
        recorded_by:'admin', request_id:String(i)
      }));
      let offline = true;
      const client = {from() {
        let start = 0;
        const query = {select:()=>query, eq:()=>query, order:()=>query,
          or(){start=10; return query;}, limit:async n=>{
            if (offline) {offline=false; return {error:{message:'offline'}};}
            return {data:rows.slice(start,start+n)};
          }};
        return query;
      }};
      await FleetManualOdometer.open({client, vehicle:{id:'vehicle',plate:'AA-00-AA'},
        getUser:()=>({id:'admin',role:'admin',status:'Ativo'}), cartrack:{label:'Sem CarTrack'}});
    });
    const retry = page.getByRole('button',{name:'Voltar a consultar histórico'});
    const km = page.getByRole('spinbutton');
    assert.equal(await retry.isVisible(),true);
    assert.equal(await km.isEditable(),false);
    assert.equal(await page.locator('[type=submit]').isDisabled(),true);
    await retry.click();
    assert.equal(await retry.isVisible(),false);
    assert.equal(await km.isEditable(),true);
    assert.equal(await page.locator('[type=submit]').isEnabled(),true);
    const button = page.locator('[data-older]');
    assert.equal(await page.locator('ol li').count(),10);
    await button.click();
    assert.equal(await page.locator('ol li').count(),13);
    assert.equal(await button.isVisible(),false);
    console.log('PASS mobile odometer history: first page, older readings and final button visibility');
  } finally {await browser.close();}
})().catch(error=>{console.error(error); process.exitCode=1;});

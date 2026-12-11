// Synthetic browser test. Never sends credentials or writes to a real Supabase project.
const assert=require('node:assert/strict');
const {chromium}=require(process.env.FLEET_PLAYWRIGHT_MODULE||'playwright');
const {origin:base, routePortal, launchArgs} = require('./fixtures/isolated-portal.cjs');
const installShiftFixture=require('./fixtures/native-shifts.cjs');
(async()=>{
 const browser=await chromium.launch({headless:true,args:launchArgs,...(process.env.FLEET_CHROMIUM_PATH?{executablePath:process.env.FLEET_CHROMIUM_PATH}:{})});
 try{
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(installShiftFixture);
  await page.route('**/*',routePortal);
  await page.goto(base+'/teste/');
  await page.locator('#loginIdentifier').fill('driver@example.test');await page.locator('#loginPassword').fill('synthetic-password');
  await page.getByRole('button',{name:'Entrar',exact:true}).click();
  await page.getByRole('heading',{name:'Pronto para começar'}).waitFor();
  await page.locator('#nativeShiftQr').fill(base+'/?vehicle='+('a'.repeat(32))+'&mode=driver');
  await page.getByRole('button',{name:'Reconhecer viatura'}).click();
  await page.getByRole('heading',{name:'AA-00-AA',exact:true}).waitFor();
  const replacement=base+'/?vehicle='+('b'.repeat(32))+'&mode=driver';
  await page.locator('#nativeShiftQr').fill(replacement);
  assert.equal(await page.getByRole('button',{name:'Iniciar turno',exact:true}).count(),0,'Editing the QR must invalidate the recognized vehicle');
  assert.equal(await page.getByRole('heading',{name:'AA-00-AA',exact:true}).count(),0);
  await page.getByRole('button',{name:'Atualizar turnos',exact:true}).click();
  assert.equal(await page.locator('#nativeShiftQr').inputValue(),replacement);
  await page.getByRole('button',{name:'Reconhecer viatura'}).click();
  await page.getByRole('heading',{name:'BB-11-BB',exact:true}).waitFor();
  await page.getByRole('button',{name:'Iniciar turno',exact:true}).click();
  await page.getByRole('heading',{name:'Turno em curso'}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Iniciar turno',exact:true}).count(),0);
  assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem('fixture-shifts')).map(shift=>shift.vehicle_id)),['second-vehicle']);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>390),false);
  if(process.env.FLEET_QA_SCREENSHOT)await page.screenshot({path:process.env.FLEET_QA_SCREENSHOT,fullPage:true});
  await page.reload();await page.getByRole('heading',{name:'Turno em curso'}).waitFor();
  await page.getByRole('button',{name:'Terminar turno',exact:true}).click();
  await page.getByRole('heading',{name:'Pronto para começar'}).waitFor();
  await page.getByText('Quilómetros Cartrack por confirmar',{exact:true}).waitFor();
  assert.ok(await page.evaluate(()=>JSON.parse(localStorage.getItem('fixture-shifts'))[0].ended_at));
  assert.deepEqual(errors,[]);
  console.log('PASS mobile browser: login, QR lookup without fixed assignment, server-confirmed start/end, reload recovery, one session, pending mileage and no horizontal overflow');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});

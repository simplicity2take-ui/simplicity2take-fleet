/* Real Chromium layout checks using local synthetic fixtures only. */
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {pathToFileURL}=require('node:url');
const {execFileSync}=require('node:child_process');
const {chromium}=require(process.env.FLEET_PLAYWRIGHT_MODULE||'playwright');
(async()=>{
 const fixture=await fs.mkdtemp(path.join(os.tmpdir(),'fleet-modern-'));
 const shots=process.env.FLEET_VISUAL_ARTIFACT_DIR;
 if(shots)await fs.mkdir(shots,{recursive:true});
 const browser=await chromium.launch({executablePath:process.env.FLEET_CHROMIUM_PATH});
 const capture=async(page,name)=>{if(shots)await page.screenshot({path:path.join(shots,name+'.png'),fullPage:true,animations:'disabled'})};
 async function noPageOverflow(page,width,label){
   const dims=await page.evaluate(()=>({root:document.documentElement.scrollWidth,body:document.body.scrollWidth,vp:innerWidth}));
   assert.ok(dims.root<=width+1&&dims.body<=width+1,Math.floor(width)+' '+label+' overflow: '+JSON.stringify(dims));
 }
 try{
  execFileSync(process.execPath,[path.join(__dirname,'../tools/build-internal-preview.cjs'),fixture]);
  for(const width of [360,390,768,1440]){
   const page=await browser.newPage({viewport:{width,height:900},hasTouch:width<=768});
   const requests=[],errors=[];
   await page.route(/^https?:/i,r=>{requests.push(r.request().url());return r.abort();});
   page.on('pageerror',err=>errors.push(err.message));
   await page.clock.setFixedTime(new Date('2026-11-16T12:00:00Z'));
   await page.goto(pathToFileURL(path.join(fixture,'lifecycle.html')).href);
   await page.locator('#appShell:not(.hidden)').waitFor();
   await page.locator('.fleet-overview-intro').waitFor();
   assert.equal(await page.locator('#sideNav [aria-current="page"]').count(),1);
   assert.equal(await page.locator('#sideNav [aria-current="page"]').getAttribute('data-view'),'dashboard');
   const activeContrast=await page.locator('#sideNav [aria-current="page"]').evaluate(el=>{
     const luminance=rgb=>{const v=rgb.match(/\d+/g).slice(0,3).map(n=>Number(n)/255).map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4);return .2126*v[0]+.7152*v[1]+.0722*v[2]};
     const style=getComputedStyle(el), a=luminance(style.color), b=luminance(style.backgroundColor);
     return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
   });
   assert.ok(activeContrast>=4.5,'active navigation contrast '+activeContrast);
   assert.ok(await page.locator('#sideNav .nav-item span:last-child').evaluateAll(nodes=>nodes.every(node=>node.scrollWidth<=node.clientWidth+1)),'navigation labels fit');
   const nav=await page.locator('#sideNav .nav-item').evaluateAll(items=>items.map(item=>({height:item.getBoundingClientRect().height,svg:!!item.querySelector('svg'),width:item.getBoundingClientRect().width})));
   assert.ok(nav.length>=8&&nav.every(item=>item.height>=44&&item.width>=44&&item.svg),'navigation hit targets');
   assert.equal(await page.locator('.fleet-overview-metrics .metric-card').count(),8);
   await noPageOverflow(page,width,'dashboard');
   if(width===1440||width===390)await capture(page,'dashboard-'+width);
   const quick=page.getByRole('button',{name:'Pesquisar matrícula',exact:true});
   await quick.waitFor();
   assert.equal(await page.locator('#headerAction').isVisible(),false);
   await quick.click();
   const search=page.getByRole('searchbox',{name:'Pesquisar matrícula',exact:true});
   await search.waitFor();
   assert.equal(await search.evaluate(el=>el===document.activeElement),true,'quick search focuses real filter');
   assert.equal(await quick.isVisible(),false);
   await search.fill('aa 00 aa');
   await page.locator('tbody tr').filter({hasText:'AA-00-AA'}).waitFor();
   await search.fill('ZZ-99-ZZ');
   await page.getByText('Sem veículos para apresentar.',{exact:true}).waitFor();
   assert.equal(await page.locator('tbody tr').filter({hasText:'AA-00-AA'}).count(),0);
   await search.fill('');
   await page.locator('tbody tr').filter({hasText:'AA-00-AA'}).waitFor();
   const card=page.locator('.fleet-vehicle-list tbody tr').filter({hasText:'AA-00-AA'});
   assert.equal(await card.locator('td[data-fleet-label]').count(),8);
   if(width<=640){
     const fits=await card.evaluate(row=>{
       const bounds=row.getBoundingClientRect();
       return getComputedStyle(row).display==='grid' &&
        [...row.querySelectorAll('button')].every(button=>{
          const b=button.getBoundingClientRect();
          return b.height>=44 && b.x>=bounds.x-1 && b.right<=bounds.right+1;
        });
     });
     assert.ok(fits,'all vehicle actions visible inside mobile card');
   }else{
     assert.equal(await card.evaluate(el=>getComputedStyle(el).display),'table-row');
   }
   assert.equal(await page.locator('#sideNav [aria-current="page"]').getAttribute('data-view'),'vehicles');
   await noPageOverflow(page,width,'vehicles');
   if(width===1440||width===390)await capture(page,'viaturas-'+width);
   await page.locator('tbody tr').filter({hasText:'AA-00-AA'}).getByRole('button',{name:'Editar'}).click();
   const dialog=page.getByRole('dialog',{name:'Editar veículo'});
   await dialog.waitFor();
   const box=await dialog.boundingBox();
   assert.ok(box&&box.x>=-1&&box.x+box.width<=width+1,'dialog must fit: '+JSON.stringify(box));
   if(width===390)await capture(page,'editar-viatura-390');
   await dialog.getByRole('button',{name:'Fechar',exact:true}).click();
   await page.locator('#sideNav [data-view="settings"]').click();
   await page.getByRole('button',{name:'Alterar palavra-passe',exact:true}).waitFor();
   await quick.waitFor();
   assert.deepEqual(requests,[]); assert.deepEqual(errors,[]);
   await page.close();
   console.log('Fleet layout: '+width+'px aprovado.');
  }
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const requests=[];
  await page.route(/^https?:/i,r=>{requests.push(r.request().url());return r.abort();});
  await page.goto(pathToFileURL(path.join(fixture,'driver.html')).href);
  await page.locator('#loginForm').waitFor();
  assert.equal(await page.locator('#loginIdentifier').evaluate(el=>getComputedStyle(el).fontSize),'16px');
  await noPageOverflow(page,390,'login');
  await capture(page,'login-390');
  await page.locator('#loginIdentifier').fill('driver@example.test');
  await page.locator('#loginPassword').fill('synthetic-password');
  await page.getByRole('button',{name:'Entrar',exact:true}).click();
  await page.getByRole('heading',{name:'Pronto para começar'}).waitFor();
  assert.equal(await page.locator('#sideNav [aria-current="page"]').getAttribute('data-view'),'shift');
  await noPageOverflow(page,390,'driver');
  assert.equal(await page.getByRole('button',{name:'Pesquisar matrícula',exact:true}).count(),0);
  assert.equal(await page.locator('#globalSearch').isVisible(),false);
  await capture(page,'motorista-390');
  assert.deepEqual(requests,[]);
  await page.close();
  console.log('Fleet login e motorista: 390px aprovado.');
 }finally{await browser.close();await fs.rm(fixture,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1});

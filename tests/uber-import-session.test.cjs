const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

for (const file of ['app.js','teste/app.js']) {
  test(file+': Uber CSV stays in initiating admin session and simultaneous imports are blocked', async () => {
    const source=fs.readFileSync(file,'utf8');
    const script=source.slice(source.indexOf('function inferUberReportPeriod('),source.indexOf('\nfunction renderSettings()'));
    const fixture=()=>{
      const calls=[],notices=[],state={sessionGeneration:1,sessionUserId:'admin-a',profile:{id:'admin-a',role:'admin',status:'Ativo'}};
      const swap=()=>{state.sessionGeneration++;state.sessionUserId='admin-b';state.profile={id:'admin-b',role:'admin',status:'Ativo'};};
      const context={state,Date,URLSearchParams,alert:msg=>notices.push(msg),showToast:msg=>notices.push(msg),
        renderApp:()=>notices.push('render'),loadBackendData:async()=>{},
        window:{confirm:()=>{notices.push('confirm');return true;}},
        supabaseClient:{auth:{getSession:async()=>({data:{session:{user:{id:state.sessionUserId},access_token:'token-'+state.sessionUserId}}})},
          functions:{invoke:async(name,options)=>{calls.push({name,options});return {data:{ok:true,result:{validTrips:1,saved:1}}};}}}};
      vm.createContext(context);vm.runInContext(script,context);
      const input=(read=async()=>'synthetic-csv')=>({files:[{name:'20261109-20261115-fixture.csv',text:read}]});
      return {context,state,calls,notices,swap,input,run:(type='status',dry=false,selected=input())=>context.importUberReport(type,selected,'','',dry)};
    };
    {
      const f=fixture();f.state.profile.role='driver';await f.run();
      assert.equal(f.calls.length,0);
    }
    {
      const f=fixture();await f.run('status',false,f.input(async()=>{f.swap();return 'csv';}));
      assert.equal(f.calls.length,0);assert.deepEqual(f.notices,[]);
    }
    {
      const f=fixture();f.context.supabaseClient.auth.getSession=async()=>({data:{session:{user:{id:'admin-b'},access_token:'token-b'}}});
      await assert.rejects(f.run(),/Sessão alterada/);assert.equal(f.calls.length,0);
      assert.equal(f.state.uberReportImport,null);
    }
    for(const type of ['status','trip_activity']){
      const f=fixture();const invoke=f.context.supabaseClient.functions.invoke;
      f.context.supabaseClient.functions.invoke=async(...args)=>{const response=await invoke(...args);f.swap();return response;};
      await f.run(type);assert.equal(f.calls.length,1);assert.deepEqual(f.notices,[]);
      const g=fixture();g.context.window.confirm=()=>{g.state.sessionGeneration++;return true;};
      await g.run(type);assert.equal(g.calls.length,1);assert.deepEqual(g.notices,[]);
    }
    {
      const f=fixture();const invoke=f.context.supabaseClient.functions.invoke;
      f.context.supabaseClient.functions.invoke=async(...args)=>{await invoke(...args);f.swap();throw Error('old private failure');};
      await f.run('status',true);assert.equal(f.calls.length,1);assert.deepEqual(f.notices,[]);
    }
    {
      const f=fixture();const invoke=f.context.supabaseClient.functions.invoke;
      f.context.supabaseClient.functions.invoke=async(...args)=>{const response=await invoke(...args);f.state.profile.status='Inativo';return response;};
      await f.run('activity');assert.equal(f.calls.length,1);assert.deepEqual(f.notices,[]);
    }
    {
      const f=fixture();f.context.loadBackendData=async()=>{f.swap();};
      await f.run('activity');assert.equal(f.calls.length,1);assert.deepEqual(f.notices,[]);
    }
    {
      const f=fixture();f.context.loadBackendData=async()=>{throw Error('offline');};
      await f.run('activity');assert.equal(f.calls.length,1);assert.match(f.notices[0],/guardado.*atualizar/);
      assert.equal(f.state.uberReportImport,null);
    }
    {
      const f=fixture();let release;
      const pending=f.run('status',false,f.input(()=>new Promise(resolve=>{release=resolve;})));
      await assert.rejects(f.run('activity'),/em curso/);
      f.swap();
      let releaseNew;
      const newPending=f.run('activity',false,f.input(()=>new Promise(resolve=>{releaseNew=resolve;})));
      release('old-csv');await pending;
      await assert.rejects(f.run('activity'),/em curso/);
      releaseNew('new-csv');await newPending;
      assert.equal(f.calls.length,1);assert.equal(f.calls[0].options.body,'new-csv');
      assert.equal(f.calls[0].options.headers.Authorization,'Bearer token-admin-b');
      assert.equal(f.state.uberReportImport,null);
    }
    {
      const f=fixture();await f.run('trip_activity');
      assert.deepEqual(f.calls.map(c=>new URLSearchParams(c.name.split('?')[1]).get('dry_run')),['true',null]);
      assert.deepEqual(f.calls.map(c=>c.options.headers.Authorization),['Bearer token-admin-a','Bearer token-admin-a']);
      assert.deepEqual(f.notices.slice(0,2),['confirm','render']);
      assert.equal(f.state.uberReportImport,null);
    }
  });
}

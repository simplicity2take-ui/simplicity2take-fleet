(() => {
  let closeActive;

  async function open(vehicle, client, getProfile) {
    const admin = getProfile();
    if (!vehicle?.id || !admin?.id || admin.role !== 'admin' || admin.status !== 'Ativo') return;
    closeActive?.();
    const dialog = document.getElementById('maintenancePlan');
    const form = dialog.querySelector('form');
    const {fields,rule,component,inspection,enabled} = form.elements;
    const numbers = ['interval_km','warn_km','interval_days','warn_days'];
    const status = dialog.querySelector('[data-status]');
    const refresh = dialog.querySelector('[data-refresh]');
    let rules = [], subscription;
    const close = () => {
      if (closeActive !== close) return;
      closeActive = null;
      subscription?.unsubscribe();
      if (dialog.open) dialog.close();
      form.reset();
      rule.replaceChildren();
      status.textContent = '';
      dialog.querySelector('h2').textContent = '';
    };
    closeActive = close;
    const current = () => {
      const user = getProfile();
      return closeActive === close && dialog.open && user?.id === admin.id && user.role === 'admin' && user.status === 'Ativo';
    };
    const mode = () => {for (const key of numbers) form.elements[key].disabled = inspection.checked;};
    function select() {
      const row = rules.find(item=>item.component_key===rule.value);
      component.value = row?.component || '';
      component.readOnly = Boolean(row);
      enabled.checked = row?.enabled ?? true;
      inspection.checked = row?.inspection_only ?? false;
      for (const key of numbers) form.elements[key].value = row?.[key] ?? '';
      mode();
      status.textContent = row ? 'Versão ' + row.revision + '.' : 'Nova regra.';
    }
    function lock(value) {fields.disabled=value;rule.disabled=value;refresh.disabled=value;}
    async function load(selected) {
      lock(true);
      status.textContent = 'A consultar regras…';
      try {
        const {data:auth,error:authError} = await client.auth.getSession();
        if (!current()) return;
        if (authError || auth?.session?.user?.id!==admin.id) {close();return;}
        const rows = [];
        for (;;) {
          let query = client.from('fleet_current_maintenance_rules')
            .select('component_key,component,revision,enabled,inspection_only,interval_km,warn_km,interval_days,warn_days')
            .eq('vehicle_id',vehicle.id).order('component_key').limit(100);
          if (rows.length) query = query.gt('component_key',rows[rows.length-1].component_key);
          const {data,error} = await query;
          if (!current()) return;
          if (error || !Array.isArray(data)) throw Error('read');
          if (!data.length) break;
          rows.push(...data);
        }
        rules=rows;
        rule.replaceChildren(new Option('Nova regra',''),...rows.map(row=>new Option(row.component+(row.enabled?'':' (inativa)'),row.component_key)));
        const chosen = rows.find(row=>row.component===selected);
        if (chosen) rule.value=chosen.component_key;
        select();
        lock(false);
      } catch {
        if (current()) {status.textContent='Não foi possível consultar as regras.';refresh.disabled=false;}
      }
    }
    form.onsubmit = async event => {
      event.preventDefault();
      if (!current() || fields.disabled || !form.reportValidity()) return;
      const name = component.value.trim();
      if (!name) {status.textContent='Indica o componente ou a intervenção.';return;}
      const row = rules.find(item=>item.component_key===rule.value);
      const values = {component:name, enabled:enabled.checked, inspection_only:inspection.checked};
      for (const key of numbers) {
        const input = form.elements[key];
        values[key] = inspection.checked || input.value==='' ? null : input.valueAsNumber;
      }
      if (!inspection.checked && !values.interval_km && !values.interval_days) {
        status.textContent='Indica um intervalo em km ou dias, ou escolhe a inspeção.';return;
      }
      for (const unit of ['km','days']) {
        const warn=values['warn_'+unit], interval=values['interval_'+unit];
        if (warn!==null && (interval===null || warn>interval)) {
          status.textContent='A antecedência de cada aviso tem de caber no respetivo intervalo.';return;
        }
      }
      if (row && Object.entries(values).every(([key,v])=>row[key]===v)) {
        await load(name);return;
      }
      lock(true);
      status.textContent='A guardar…';
      try {
        const {error} = await client.from('fleet_vehicle_maintenance_rules').insert({
          ...values,vehicle_id:vehicle.id,revision:(row?.revision ?? 0)+1,recorded_by:admin.id
        });
        if (!current()) return;
        if (error) throw error;
        await load(name);
      } catch (error) {
        if (current()) {
          status.textContent=['40001','23505'].includes(error?.code)
            ? 'A regra já tem outra versão. Consulta as regras guardadas.'
            : 'Gravação por confirmar. Consulta as regras guardadas.';
          refresh.disabled=false;
        }
      }
    };
    rule.onchange=select;
    inspection.onchange=mode;
    refresh.onclick=()=>load(component.value.trim());
    dialog.querySelector('[data-close]').onclick=close;
    dialog.onclose=()=>{if (!dialog.open) close();};
    dialog.querySelector('h2').textContent='Manutenção preventiva · '+vehicle.plate;
    dialog.showModal();
    subscription=client.auth.onAuthStateChange((event,session)=>{
      if (event==='SIGNED_OUT' || (session?.user?.id && session.user.id!==admin.id)) close();
    }).data.subscription;
    await load();
  }
  window.FleetMaintenance={open};
})();

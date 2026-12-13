(() => {
  let closeActive;
  let calendarTimer;
  let calendarDeadline = Infinity;

  function refreshExpiredCalendar() {
    if (document.hidden || !Number.isFinite(calendarDeadline)) return;
    clearTimeout(calendarTimer);
    const remaining = calendarDeadline - Date.now();
    if (remaining > 0) {
      calendarTimer = setTimeout(refreshExpiredCalendar, remaining);
      return;
    }
    calendarDeadline = Infinity;
    refreshCalendarAlerts();
  }
  document.addEventListener('visibilitychange', refreshExpiredCalendar);
  window.addEventListener('pageshow', refreshExpiredCalendar);

  const meanings = {
    ok:'dentro do intervalo', approaching:'próxima', due:'no limite', overdue:'vencida',
    unknown:'por confirmar', not_applicable:'não aplicável'
  };

  function refreshCalendarAlerts() {
    document.getElementById('maintenanceCalendarAlerts')?.dispatchEvent(new Event('maintenancechange'));
  }

  async function recordMaintenance(client, table, values) {
    try {
      return await client.from(table).insert(values);
    } finally {
      // The write may have reached the server even if its response was lost.
      refreshCalendarAlerts();
    }
  }

  const historyTime = new Intl.DateTimeFormat('pt-PT',{
    dateStyle:'short',timeStyle:'short',timeZone:'Europe/Lisbon'
  });

  function describeService(row) {
    const day = row.performed_on.split('-').reverse().join('/');
    const km = row.odometer_km == null ? 'km por confirmar' : row.odometer_km + ' km';
    return day + ' · ' + km + ' · Regra v' + row.rule_revision + ' · Registado em ' +
      historyTime.format(new Date(row.recorded_at)) + ' por ' + row.recorded_by;
  }

  function describeRule(row) {
    const parts = ['Versão ' + row.revision, row.enabled ? 'Ativa' : 'Inativa'];
    if (row.inspection_only) parts.push('Apenas por inspeção');
    for (const [interval, warning, unit] of [[row.interval_km,row.warn_km,'km'],[row.interval_days,row.warn_days,'dias']]) {
      if (interval != null) parts.push(interval + ' ' + unit +
        (warning == null ? '' : ' (aviso com ' + warning + ' ' + unit + ' de antecedência)'));
    }
    parts.push(historyTime.format(new Date(row.recorded_at)) + ' (Lisboa) · ' + row.recorded_by);
    return parts.join(' · ');
  }

  function bindHistory(panel, current, loadPage, describe, subject) {
    const refresh = panel.querySelector('[data-read-history]');
    const older = panel.querySelector('[data-older]');
    const status = panel.querySelector('[data-history-status]');
    const list = panel.querySelector('ol');
    let componentKey, cursor, generation = 0;

    async function read(before) {
      if (!current() || !componentKey) return;
      const ticket = ++generation;
      refresh.disabled = older.disabled = true;
      if (!before) {
        cursor = null;
        list.replaceChildren();
        older.hidden = true;
      }
      status.textContent = 'A consultar ' + subject + '…';
      try {
        const {data,error} = await loadPage(componentKey,before);
        if (ticket !== generation || !current()) return;
        if (error || !Array.isArray(data)) throw Error('read');
        const page = data.slice(0,10);
        const entries = page.map(row => {
          const entry = document.createElement('li');
          entry.textContent = describe(row);
          return entry;
        });
        list.append(...entries);
        cursor = page.at(-1);
        older.hidden = data.length <= 10;
        status.textContent = list.children.length ? list.children.length + ' ' + subject + ' apresentadas.' : 'Sem ' + subject + ' registadas.';
      } catch {
        if (ticket === generation && current()) status.textContent = 'Não foi possível consultar o histórico. Tenta novamente.';
      } finally {
        if (ticket === generation && current()) refresh.disabled = older.disabled = false;
      }
    }
    refresh.onclick = () => read(null);
    older.onclick = () => read(cursor);
    return function reset(row) {
      generation++;
      componentKey = row?.component_key;
      cursor = null;
      panel.hidden = !componentKey;
      older.hidden = true;
      refresh.disabled = older.disabled = false;
      list.replaceChildren();
      status.textContent = '';
    };
  }

  function bindServicePanel(dialog, client, vehicleId, adminId, current, readCartrack) {
    const panel = dialog.querySelector('[data-services]');
    const serviceForm = panel.querySelector('[data-service-form]');
    const assessForm = panel.querySelector('[data-assess-form]');
    const summary = panel.querySelector('[data-assessment]');
    const message = panel.querySelector('[data-service-message]');
    const fields = serviceForm.querySelector('fieldset');
    const verify = serviceForm.querySelector('[data-verify-service]');
    const register = serviceForm.querySelector('[type=submit]');
    let pendingService, draft;
    const performedOn = serviceForm.elements.performed_on;
    function updateServiceDateLimit() {
      performedOn.max = localDay(Date.now());
    }
    performedOn.onfocus = performedOn.oninput = performedOn.onpointerdown = updateServiceDateLimit;
    const resetHistory = bindHistory(dialog.querySelector('[data-service-history]'),current,
      (componentKey,before) => client.rpc('fleet_maintenance_service_history',{
        p_vehicle_id:vehicleId,p_component_key:componentKey,
        p_before_date:before?.performed_on ?? null,p_before_km:before?.odometer_km ?? null
      }),describeService,'intervenções');
    const resetRuleHistory = bindHistory(dialog.querySelector('[data-rule-history]'),current,(componentKey,before) => {
      const query = client.from('fleet_vehicle_maintenance_rules')
        .select('revision,enabled,inspection_only,interval_km,warn_km,interval_days,warn_days,recorded_at,recorded_by')
        .eq('vehicle_id',vehicleId).eq('component_key',componentKey).order('revision',{ascending:false}).limit(11);
      return before ? query.lt('revision',before.revision) : query;
    },describeRule,'versões');
    let selected, manualReadingDay, request = 0;
    const active = row => row && current() && selected === row;
    const kmValue = input => input.value === '' ? null : input.valueAsNumber;

    async function assess() {
      const row = selected;
      const ticket = ++request;
      if (!active(row)) return;
      const cartrack = row.interval_km ? readCartrack?.() : null;
      const input = assessForm.elements.current_km;
      input.disabled = Boolean(cartrack);
      const assessmentDay = localDay(Date.now());
      if (manualReadingDay !== assessmentDay) input.value = '';
      if (!assessForm.reportValidity()) return;
      summary.textContent = 'A consultar…';
      try {
        const manualKm = cartrack ? null : kmValue(input);
        const {data,error} = await client.rpc('fleet_maintenance_status',{
          p_vehicle_id:vehicleId, p_component_key:row.component_key,
          p_current_km:cartrack?.reading?.km ?? manualKm
        });
        if (!active(row) || ticket !== request) return;
        if (error || !Array.isArray(data)) throw Error('read');
        const result = data[0];
        if (!result || result.revision !== row.revision) {
          register.disabled = true;
          summary.textContent = 'A regra mudou. Consulta as regras guardadas.';
          return;
        }
        if (localDay(Date.now()) !== assessmentDay) {
          input.value = '';
          summary.textContent = 'O dia mudou em Lisboa. Confirma o odómetro de hoje e volta a consultar o estado.';
          return;
        }
        const currentSource = row.interval_km ? readCartrack?.() : null;
        const readingChanged = Boolean(currentSource) !== Boolean(cartrack) ||
          currentSource?.reading?.at !== cartrack?.reading?.at || currentSource?.reading?.km !== cartrack?.reading?.km;
        input.disabled = Boolean(currentSource);
        const baseline = result.performed_on
          ? 'Última intervenção: ' + result.performed_on.split('-').reverse().join('/') +
            (result.service_km == null ? ' (km por confirmar).' : ' (' + result.service_km + ' km).')
          : 'Sem intervenção registada.';
        const metric = (label,state,remaining,unit) => label + ': ' + (meanings[state] || 'por confirmar') +
          (remaining == null ? '' : ' (' + Math.abs(remaining) + ' ' + unit + (remaining < 0 ? ' de atraso' : ' restantes') + ')');
        summary.textContent = [baseline,metric('Prazo',result.time_status,result.days_remaining,'dias'),
          metric('Quilometragem',readingChanged ? 'unknown' : result.km_status,readingChanged ? null : result.km_remaining,'km')].join(' · ');
        if (readingChanged) summary.textContent += ' · A leitura CarTrack mudou ou expirou. Volta a consultar a quilometragem.';
        else if (cartrack?.reading) summary.textContent += ' · Leitura utilizada: ' + cartrack.label;
        else if (cartrack) summary.textContent += ' · ' + cartrack.label + '.';
        else if (manualKm !== null) summary.textContent += ' · Leitura introduzida: ' + manualKm + ' km.';
      } catch {
        if (active(row) && ticket === request) summary.textContent = 'Não foi possível consultar o estado.';
      }
    }

    assessForm.onsubmit = event => {event.preventDefault(); assess();};
    assessForm.elements.current_km.oninput = () => {
      manualReadingDay = localDay(Date.now());
      request++;
      summary.textContent = 'Consulta novamente o estado com esta leitura.';
    };
    function clearPendingService() {
      pendingService = null;
      verify.hidden = true;
    }
    serviceForm.oninput = () => {
      if (pendingService) {
        clearPendingService();
        message.textContent = '';
      }
    };
    verify.onclick = async () => {
      const row = selected;
      const pending = pendingService;
      if (!active(row) || !pending || fields.disabled) return;
      fields.disabled = true;
      message.textContent = 'A verificar a intervenção…';
      try {
        const query = client.from('fleet_maintenance_services').select('performed_on')
          .eq('vehicle_id',vehicleId).eq('component_key',row.component_key).eq('performed_on',pending.performed_on);
        const match = pending.odometer_km === null ? query.is('odometer_km',null) : query.eq('odometer_km',pending.odometer_km);
        const {data,error} = await match.limit(1);
        if (!active(row)) return;
        if (error || !Array.isArray(data)) throw Error('read');
        if (!data.length) {
          message.textContent = 'A consulta ainda não mostra esta intervenção. Confere os dados antes de repetir o registo.';
          return;
        }
        clearPendingService();
        serviceForm.reset();
        message.textContent = 'Intervenção confirmada no histórico.';
        resetHistory(row);
        refreshCalendarAlerts();
        await assess();
      } catch {
        if (active(row)) message.textContent = 'Não foi possível verificar a intervenção. Volta a consultar.';
      } finally {
        if (active(row)) fields.disabled = false;
      }
    };
    serviceForm.onsubmit = async event => {
      event.preventDefault();
      const row = selected;
      if (!active(row) || fields.disabled || register.disabled || !serviceForm.reportValidity()) return;
      clearPendingService();
      const service = {
        vehicle_id:vehicleId, component_key:row.component_key, rule_revision:row.revision,
        performed_on:serviceForm.elements.performed_on.value,
        odometer_km:kmValue(serviceForm.elements.service_km), recorded_by:adminId
      };
      fields.disabled = true;
      message.textContent = 'A registar…';
      try {
        const {error} = await recordMaintenance(client,'fleet_maintenance_services',service);
        if (!active(row)) return;
        if (error && error.code !== '23505') throw error;
        message.textContent = error ? 'Esta intervenção já estava registada.' : 'Intervenção registada.';
        serviceForm.reset();
        await assess();
      } catch {
        if (active(row)) {
          pendingService = service;
          verify.hidden = false;
          message.textContent = 'Registo por confirmar. Verifica a intervenção guardada antes de repetir.';
        }
      } finally {
        if (active(row)) {
          fields.disabled = false;
          resetHistory(row);
        }
      }
    };
    function show(row) {
      clearPendingService();
      resetHistory(row);
      resetRuleHistory(row);
      // Give each selection its own identity, even when the same component is reopened.
      selected = row?.enabled ? {...row} : null;
      request++;
      panel.hidden = !selected;
      fields.disabled = !selected;
      register.disabled = !selected;
      serviceForm.reset();
      assessForm.reset();
      message.textContent = summary.textContent = '';
      panel.querySelector('[data-service-title]').textContent = selected ? 'Manutenção · ' + row.component : '';
      if (selected) {
        updateServiceDateLimit();
        if (draft?.key === row.component_key) {
          performedOn.value = draft.date;
          serviceForm.elements.service_km.value = draft.km;
          pendingService = draft.pending;
          verify.hidden = !pendingService;
          message.textContent = pendingService ? 'Registo por confirmar. Verifica a intervenção guardada antes de repetir.'
            : 'Rascunho recuperado. Confere a intervenção antes de a registar.';
        }
        assess();
      }
      draft = null;
    }
    function suspend() {
      if (draft && !selected) return; // A retry is still waiting for the same rule.
      const keep = selected && !fields.disabled && (performedOn.value || serviceForm.elements.service_km.value);
      const saved = keep ? {key:selected.component_key, date:performedOn.value,
        km:serviceForm.elements.service_km.value, pending:pendingService} : null;
      show(null);
      draft = saved;
    }
    return {show,suspend};
  }

  async function open(vehicle, client, getProfile, alertComponentKey, readCartrack) {
    const admin = getProfile();
    if (!vehicle?.id || !admin?.id || admin.role !== 'admin' || admin.status !== 'Ativo') return;
    closeActive?.();
    const dialog = document.getElementById('maintenancePlan');
    const form = dialog.querySelector('form');
    const {fields,rule,component,inspection,enabled} = form.elements;
    const numbers = ['interval_km','warn_km','interval_days','warn_days'];
    const status = dialog.querySelector('[data-status]');
    const refresh = dialog.querySelector('[data-refresh]');
    let rules = [], subscription, requestedKey = alertComponentKey;
    let unconfirmedBaseRevision = null;
    let openingAlert = Boolean(alertComponentKey);
    const close = () => {
      if (closeActive !== close) return;
      closeActive = null;
      subscription?.unsubscribe();
      if (dialog.open) dialog.close();
      servicePanel.show(null);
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
    const servicePanel = bindServicePanel(dialog,client,vehicle.id,admin.id,current,readCartrack);
    const mode = () => {for (const key of numbers) form.elements[key].disabled = inspection.checked;};
    function select() {
      const row = rules.find(item=>item.component_key===rule.value);
      component.value = row?.component || '';
      component.readOnly = Boolean(row);
      enabled.checked = row?.enabled ?? true;
      inspection.checked = row?.inspection_only ?? false;
      for (const key of numbers) form.elements[key].value = row?.[key] ?? '';
      mode();
      servicePanel.show(row);
      status.textContent = row ? 'Versão ' + row.revision + '.' : 'Nova regra.';
    }
    function lock(value) {
      fields.disabled = rule.disabled = refresh.disabled = value;
      if (value) servicePanel.suspend();
    }
    async function load(selectedName, selectedKey) {
      requestedKey = selectedKey;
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
        const chosen = selectedKey
          ? rows.find(row => row.component_key === selectedKey || row.component === selectedKey)
          : rows.find(row => row.component === selectedName || row.component_key === selectedName?.toLowerCase());
        const obsoleteAlert = openingAlert && (!chosen?.enabled || chosen.inspection_only);
        openingAlert = false;
        if (obsoleteAlert) refreshCalendarAlerts();
        if (selectedKey && !chosen) {
          servicePanel.show(null);
          form.reset();
          rule.replaceChildren();
          status.textContent = 'A regra deste aviso já não está disponível.';
          refresh.disabled = false;
          return;
        }
        requestedKey = null;
        if (chosen) rule.value=chosen.component_key;
        if (unconfirmedBaseRevision !== null && (chosen?.revision ?? 0) === unconfirmedBaseRevision) {
          servicePanel.show(chosen);
          status.textContent = 'A consulta ainda não mostra a alteração. Confere o rascunho antes de repetir a gravação.';
        } else {
          select();
          if (obsoleteAlert) status.textContent += chosen.enabled
            ? ' A regra passou a ser apenas por inspeção.'
            : ' A regra deste aviso foi desativada.';
        }
        unconfirmedBaseRevision = null;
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
      if (!row && rules.some(item=>item.component_key === name.toLowerCase())) {
        status.textContent='Já existe uma regra para este componente. Seleciona-a em «Regra da viatura» para consultar ou alterar.';
        return;
      }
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
        await load(name,row?.component_key);return;
      }
      lock(true);
      status.textContent='A guardar…';
      try {
        const {error} = await recordMaintenance(client,'fleet_vehicle_maintenance_rules',{
          ...values,vehicle_id:vehicle.id,revision:(row?.revision ?? 0)+1,recorded_by:admin.id
        });
        if (!current()) return;
        if (error) throw error;
        await load(name,row?.component_key);
      } catch (error) {
        if (current()) {
          const conflict = ['40001','23505'].includes(error?.code);
          if (!conflict) unconfirmedBaseRevision = row?.revision ?? 0;
          status.textContent=conflict
            ? 'A regra já tem outra versão. Consulta as regras guardadas.'
            : 'Gravação por confirmar. Consulta as regras guardadas.';
          refresh.disabled=false;
        }
      }
    };
    rule.onchange=select;
    inspection.onchange=mode;
    refresh.onclick=()=>load(component.value.trim(),requestedKey || rule.value);
    dialog.querySelector('[data-close]').onclick=close;
    dialog.onclose=()=>{if (!dialog.open) close();};
    dialog.querySelector('h2').textContent='Manutenção preventiva · '+vehicle.plate;
    dialog.showModal();
    subscription=client.auth.onAuthStateChange((event,session)=>{
      if (event==='SIGNED_OUT' || (session?.user?.id && session.user.id!==admin.id)) close();
    }).data.subscription;
    await load(undefined,alertComponentKey);
  }
  async function showCalendarAlerts(container, client, vehicles, current, readCartrack, page = 1, vehicleId = null) {
    const panel = document.createElement('section');
    panel.className = 'panel';
    panel.id = 'maintenanceCalendarAlerts';
    const title = document.createElement('h2');
    title.textContent = 'Avisos de manutenção';
    const summary = document.createElement('p');
    summary.setAttribute('aria-live','polite');
    summary.textContent = 'A consultar prazos…';
    const label = document.createElement('label');
    label.textContent = 'Filtrar avisos por matrícula';
    const filter = document.createElement('select');
    filter.add(new Option('Todas as viaturas',''));
    const byPlate = [...vehicles].sort((a,b) => (a.plate || '').localeCompare(b.plate || '', 'pt'));
    for (const vehicle of byPlate) filter.add(new Option(vehicle.plate || 'Viatura sem matrícula',vehicle.id));
    filter.value = vehicleId || '';
    label.append(filter);
    panel.append(title,label,summary);
    const previous = container.querySelector('#maintenanceCalendarAlerts');
    const filterHadFocus = previous?.querySelector('select') === document.activeElement;
    if (previous) previous.replaceWith(panel);
    else container.append(panel);
    if (filterHadFocus) filter.focus();
    const goTo = (targetPage, targetVehicle = vehicleId) => {
      if (panel.isConnected && current()) void showCalendarAlerts(container, client, vehicles, current, readCartrack, targetPage, targetVehicle);
    };
    filter.onchange = () => goTo(1,filter.value || null);
    const reload = () => goTo(page);
    panel.addEventListener('maintenancechange',reload);
    try {
      const scope = vehicleId ? vehicles.filter(vehicle => vehicle.id === vehicleId) : vehicles;
      const readings = new Map();
      let data, error;
      for (let attempt = 0; attempt < 2; attempt++) {
        const kilometres = {};
        readings.clear();
        let expiresAt = reportMidnight(reportDayShift(localDay(Date.now()), 1));
        for (const vehicle of scope) {
          const source = readCartrack?.(vehicle);
          if (source?.reading) {
            expiresAt = Math.min(expiresAt, source.expiresAt);
            readings.set(vehicle.id,source);
            kilometres[vehicle.id] = source.reading.km;
          }
        }
        clearTimeout(calendarTimer);
        calendarDeadline = expiresAt;
        calendarTimer = setTimeout(refreshExpiredCalendar, Math.max(0, expiresAt - Date.now()));
        const params = {p_page:page,p_odometer_km:kilometres};
        if (vehicleId) params.p_vehicle_id = vehicleId;
        ({data,error} = await client.rpc('fleet_maintenance_calendar_alerts',params));
        if (!current() || !panel.isConnected) return;
        if (Date.now() >= expiresAt) {
          refreshExpiredCalendar();
          return;
        }
        if (error) break;
        const changed = scope.some(vehicle => {
          const before = readings.get(vehicle.id)?.reading;
          const after = readCartrack?.(vehicle)?.reading;
          return before?.at !== after?.at || before?.km !== after?.km;
        });
        if (!changed) break;
        if (attempt === 1) throw Error('unstable readings');
      }
      if (error || !Number.isSafeInteger(data?.total) || !Number.isSafeInteger(data.page) ||
          data.page < 1 || !Array.isArray(data.items)) throw Error('read');
      page = data.page;
      if (!data.total) {
        summary.textContent = 'Sem avisos de manutenção.';
        return;
      }
      const first = (page - 1) * 10 + 1;
      const last = first + data.items.length - 1;
      summary.textContent = 'Avisos de manutenção: ' + first + ' a ' + last + ' de ' + data.total + '.';
      const list = document.createElement('ul');
      for (const item of data.items) {
        const vehicle = vehicles.find(row => row.id === item.vehicle_id);
        const entry = document.createElement('li');
        const detail = document.createElement(vehicle ? 'button' : 'span');
        if (vehicle) {
          detail.type = 'button';
          detail.className = 'mini-button';
          detail.dataset.maintenancePlan = vehicle.id;
          detail.dataset.maintenanceComponent = item.component_key || item.component;
        }
        const labels = [vehicle?.plate || 'Viatura sem matrícula disponível',item.component];
        if (meanings[item.time_status] && !['ok','not_applicable'].includes(item.time_status)) {
          labels.push(item.time_status === 'unknown' ? 'data da intervenção por confirmar' : 'Prazo: ' + meanings[item.time_status]);
        }
        if (meanings[item.km_status] && !['ok','not_applicable'].includes(item.km_status)) {
          labels.push('Quilometragem: ' + meanings[item.km_status]);
          const source = readings.get(item.vehicle_id);
          if (source) labels.push(source.label);
          if (item.km_remaining != null) labels.push(Math.abs(item.km_remaining).toLocaleString('pt-PT',{maximumFractionDigits:20}) +
            (item.km_remaining < 0 ? ' km de atraso' : ' km restantes'));
        }
        detail.textContent = labels.join(' · ');
        entry.append(detail);
        list.append(entry);
      }
      panel.append(list);
      function addPageButton(label, targetPage) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'mini-button';
        button.textContent = label;
        button.onclick = () => goTo(targetPage);
        panel.append(button);
      }
      if (page > 1) addPageButton('Avisos anteriores',page - 1);
      if (last < data.total) addPageButton('Avisos seguintes',page + 1);
    } catch {
      if (!current() || !panel.isConnected) return;
      summary.textContent = 'Não foi possível consultar os prazos de manutenção.';
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'mini-button';
      retry.textContent = 'Voltar a consultar prazos';
      retry.onclick = reload;
      panel.append(retry);
    }
  }
  window.FleetMaintenance={open, showCalendarAlerts};
})();

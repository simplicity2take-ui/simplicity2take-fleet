(() => {
  let active = null;
  const pending = new Map();

  function clear() {
    active = null;
    const dialog = document.getElementById('manualOdometerDialog');
    if (!dialog) return;
    if (dialog.open) dialog.close();
    dialog.querySelector('form').reset();
    for (const node of dialog.querySelectorAll('[data-value]')) node.textContent = '';
  }

  function microsecondsWithinMillisecond(timestamp) {
    // PostgreSQL timestamptz keeps six fractional digits; Date keeps only three.
    const fraction = timestamp?.match(/\.(\d+)(?:Z|[+-]\d{2}(?::?\d{2})?)$/i)?.[1] || '';
    return Number(fraction.slice(3, 6).padEnd(3, '0'));
  }

  function comparisonNote(manualKm, manualTime, recordedAt, automatic) {
    if (!automatic || !Number.isSafeInteger(manualKm) || manualKm < 0 ||
        !Number.isFinite(manualTime) || manualTime > Date.now()) return '';
    // The dashboard reading is entered in whole km. A fractional difference
    // below one km can result from the two displays' precision.
    const difference = manualKm - automatic.km;
    if (Math.abs(difference) < 1) return '';
    const order = manualTime - automatic.at ||
      microsecondsWithinMillisecond(recordedAt) - microsecondsWithinMillisecond(automatic.eventTs);
    if (order === 0) return ' · Confirmar: valores diferentes no mesmo instante.';
    if (order > 0 && difference < 0) return ' · Confirmar: inferior ao CarTrack anterior.';
    if (order < 0 && difference > 0) return ' · Confirmar: superior ao CarTrack posterior.';
    return '';
  }

  function manualKm(row) {
    const value = typeof row.km === 'string' && /^\d+(?:\.0+)?$/.test(row.km) ? Number(row.km) : row.km;
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  }

  function manualHistoryNotes(rows) {
    // PostgreSQL returns descending timestamps in one format, including microseconds.
    const groups = new Map();
    for (const row of rows) {
      const km = manualKm(row);
      if (km === null || ShiftMileage.timestamp(row.recorded_at) === null) continue;
      if (!groups.has(row.recorded_at)) groups.set(row.recorded_at, new Set());
      groups.get(row.recorded_at).add(km);
    }
    const notes = new Map();
    let previous = null;
    for (const [at, values] of [...groups].reverse()) {
      if (values.size > 1) {
        notes.set(at, ' · Confirmar: leituras manuais diferentes no mesmo instante.');
        previous = null;
      } else {
        const [km] = values;
        if (previous !== null && km < previous) notes.set(at, ' · Confirmar: inferior à leitura manual anterior.');
        previous = km;
      }
    }
    return notes;
  }

  function activeAdminId(user) {
    return user?.role === 'admin' && user.status === 'Ativo' ? user.id : null;
  }

  async function open({vehicle, client, getUser, cartrack}) {
    const user = getUser();
    if (!activeAdminId(user) || !vehicle?.id) return;
    clear();
    const dialog = document.getElementById('manualOdometerDialog');
    const form = dialog.querySelector('form');
    const input = form.elements.km;
    const submit = form.querySelector('[type=submit]');
    const status = dialog.querySelector('[data-status]');
    const list = dialog.querySelector('ol');
    const context = {userId:user.id, vehicleId:vehicle.id};
    active = context;
    const current = () => active === context && dialog.open && activeAdminId(getUser()) === context.userId;
    const key = 'fleet.manual-odometer.' + user.id + '.' + vehicle.id;
    function pendingRequest() {
      if (pending.has(key)) return pending.get(key);
      try { return JSON.parse(sessionStorage.getItem(key)); } catch { return null; }
    }
    function forgetRequest() {
      pending.delete(key);
      try { sessionStorage.removeItem(key); } catch {}
    }
    async function findRequest(request, rows = []) {
      const matches = row => row.recorded_by === user.id && row.request_id === request.id;
      let record = rows.find(matches);
      if (!record) {
        const lookup = await client.from('fleet_manual_odometer').select('recorded_by,request_id,km')
          .eq('vehicle_id', vehicle.id).eq('recorded_by', user.id).eq('request_id', request.id).maybeSingle();
        if (lookup.error) throw Error('read');
        record = lookup.data;
      }
      if (!record) return null;
      const km = manualKm(record);
      if (!matches(record) || km === null) throw Error('read');
      return km;
    }

    function confirmedDifference(recordedKm) {
      return `O pedido anterior registou ${recordedKm.toLocaleString('pt-PT')} km. Confirma o valor no painel antes de registar uma nova leitura.`;
    }

    const retryHistory = dialog.querySelector('[data-retry-history]');
    const older = dialog.querySelector('[data-older]');
    const historyStatus = dialog.querySelector('[data-history-status]');
    const pageSize = 10;
    let history = [];
    let revision = 0;
    async function readPage(last) {
      let query = client.from('fleet_manual_odometer')
        .select('recorded_at,km,recorded_by,request_id').eq('vehicle_id', vehicle.id);
      if (last) {
        // The cursor contains only the database timestamp and UUIDs from the last visible row.
        const {recorded_at:at, recorded_by:author, request_id:id} = last;
        query = query.or([
          `recorded_at.lt."${at}"`,
          `and(recorded_at.eq."${at}",recorded_by.gt.${author})`,
          `and(recorded_at.eq."${at}",recorded_by.eq.${author},request_id.gt.${id})`
        ].join(','));
      }
      const {data, error} = await query.order('recorded_at', {ascending:false})
        .order('recorded_by').order('request_id').limit(pageSize + 1);
      if (error || !Array.isArray(data)) throw Error('read');
      return data;
    }

    let ready = false;
    dialog.querySelector('h2').textContent = 'Leituras manuais · ' + vehicle.plate;
    dialog.querySelector('[data-cartrack]').textContent = cartrack.label;
    dialog.querySelector('[data-close]').onclick = clear;
    dialog.onclose = () => { if (!dialog.open) clear(); };
    dialog.showModal();

    function displayPage(data) {
      history = history.concat(data.slice(0, pageSize));
      older.hidden = data.length <= pageSize;
      const manualNotes = manualHistoryNotes(history);
      list.replaceChildren(...history.map(row => {
        const li = document.createElement('li');
        const time = ShiftMileage.timestamp(row.recorded_at);
        const km = manualKm(row);
        const at = time === null ? 'Hora por confirmar' : new Date(time).toLocaleString('pt-PT', {timeZone:'Europe/Lisbon'}) + ' (Lisboa)';
        li.textContent = `${Number(row.km).toLocaleString('pt-PT')} km · ${at} · ${row.recorded_by === user.id ? 'Registada por si' : 'Outro administrador'}`;
        li.textContent += comparisonNote(km, time, row.recorded_at, cartrack.reading);
        li.textContent += manualNotes.get(row.recorded_at) || '';
        return li;
      }));
    }

    older.onclick = async () => {
      if (!current() || older.hidden || older.disabled) return;
      const version = revision;
      older.disabled = true;
      historyStatus.textContent = 'A consultar leituras anteriores…';
      try {
        const data = await readPage(history[history.length - 1]);
        if (!current() || version !== revision) return;
        displayPage(data);
        historyStatus.textContent = `${history.length} leituras apresentadas.`;
      } catch {
        if (current() && version === revision) historyStatus.textContent = 'Não foi possível consultar leituras anteriores. Tenta novamente.';
      } finally {
        if (current() && version === revision) older.disabled = false;
      }
    };

    async function refresh(confirmation = '') {
      retryHistory.hidden = true;
      revision++;
      history = [];
      older.hidden = true;
      older.disabled = false;
      historyStatus.textContent = '';
      ready = false;
      submit.disabled = true;
      status.textContent = confirmation ? confirmation + ' A atualizar histórico…' : 'A consultar histórico…';
      try {
        const data = await readPage();
        if (!current()) return;
        displayPage(data);
        status.textContent = confirmation || (data.length ? '' : 'Sem leituras manuais.');
        const request = pendingRequest();
        if (!confirmation && request?.id && Number.isSafeInteger(request.km) && request.km >= 0) {
          const recordedKm = await findRequest(request, data);
          if (!current()) return;
          if (recordedKm !== null) {
            forgetRequest();
            if (recordedKm === request.km) {
              status.textContent = 'Leitura anterior confirmada. Podes registar uma nova leitura.';
            } else {
              input.valueAsNumber = request.km;
              status.textContent = confirmedDifference(recordedKm);
            }
          } else {
            input.valueAsNumber = request.km;
            status.textContent = 'Leitura por confirmar. Repete o registo para confirmar este pedido.';
          }
        }
        ready = true;
        submit.disabled = false;
      } catch {
        if (!current()) return;
        status.textContent = [confirmation, 'Histórico indisponível.'].filter(Boolean).join(' ');
        retryHistory.hidden = false;
        retryHistory.onclick = () => {
          if (current() && !retryHistory.hidden) return refresh(confirmation);
        };
      }
    }

    form.onsubmit = async event => {
      event.preventDefault();
      if (!ready || !current()) return;
      const km = input.valueAsNumber;
      if (!Number.isSafeInteger(km) || km < 0 || !form.reportValidity()) return;
      ready = false;
      submit.disabled = true;
      input.disabled = true;
      status.textContent = 'A registar…';
      // Recover the same command on a transport failure, including a page reload.
      try {
        const previous = pendingRequest();
        if (previous?.id) {
          const recordedKm = await findRequest(previous);
          if (!current()) return;
          if (recordedKm !== null) {
            forgetRequest();
            form.reset();
            if (recordedKm !== km) input.valueAsNumber = km;
            await refresh(recordedKm === km ? 'Leitura registada.' : confirmedDifference(recordedKm));
            return;
          }
        }
        // A missing row can still be in flight. Keeping its key lets the
        // database accept at most one value even when the administrator edits it.
        const request = {km, id:previous?.id || crypto.randomUUID()};
        pending.set(key, request);
        try { sessionStorage.setItem(key, JSON.stringify(request)); } catch {}
        const {data, error} = await client.rpc('fleet_record_manual_odometer', {
          p_vehicle_id:vehicle.id, p_request_id:request.id, p_km:km
        });
        if (!current()) return;
        if (error || !data) throw Error('unconfirmed');
        forgetRequest();
        form.reset();
        await refresh('Leitura registada.');
      } catch {
        if (current()) {
          status.textContent = 'Registo por confirmar. Podes repetir o mesmo valor para confirmar o pedido.';
          ready = true;
          submit.disabled = false;
        }
      } finally {
        if (current()) input.disabled = false;
      }
    };
    input.disabled = false;
    await refresh();
  }
  window.FleetManualOdometer = {open, clear};
})();

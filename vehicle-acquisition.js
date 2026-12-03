(() => {
  let active;
  const dialog = () => document.getElementById('acquisitionDialog');

  function clear() {
    active?.subscription?.unsubscribe();
    active = null;
    const node = dialog();
    if (!node) return;
    if (node.open) node.close();
    node.querySelector('form').reset();
    node.querySelector('[data-history]').hidden = true;
    node.querySelector('[data-history] ul').replaceChildren();
    node.querySelector('[data-status]').textContent = '';
    node.querySelector('[data-comparison]').textContent = '';
    node.querySelector('h2').textContent = '';
  }

  function integer(text) {
    if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text))) throw Error('Valor inteiro inválido.');
    return Number(text);
  }

  function cents(text) {
    const parts = /^(\d+)(?:[,.](\d{1,2}))?$/.exec(text);
    if (!parts) throw Error('Introduz o valor em euros com até duas casas decimais.');
    return integer(parts[1] + (parts[2] || '').padEnd(2,'0'));
  }

  function euros(amount) {
    if (amount == null) return '';
    const digits = String(amount).padStart(3,'0');
    return digits.slice(0,-2) + ',' + digits.slice(-2);
  }

  async function open(vehicle, client, getProfile, sale = false) {
    const table = sale ? 'fleet_vehicle_sales' : 'fleet_vehicle_acquisitions';
    const dateColumn = sale ? 'sold_on' : 'purchased_on';
    const kmColumn = sale ? 'sale_km' : 'purchase_km';
    const title = sale ? 'Venda' : 'Aquisição';
    const name = title.toLocaleLowerCase('pt-PT');
    const columns = ['revision',dateColumn,'price_cents',kmColumn].join(',') + (sale ? ',void_reason' : '');
    const profile = getProfile();
    if (!vehicle?.id || !profile?.id || profile.role !== 'admin' || profile.status !== 'Ativo') return;
    clear();
    const context = {};
    active = context;
    const node = dialog();
    const form = node.querySelector('form');
    const {fields, transactionDate, price, km} = form.elements;
    fields.querySelector('legend').textContent = 'Dados da ' + name;
    fields.querySelector('[data-label="date"]').textContent = 'Data de ' + name;
    fields.querySelector('[data-label="price"]').textContent = 'Valor de ' + name + ' (€)';
    fields.querySelector('[data-label="km"]').textContent = sale ? 'Quilómetros à venda' : 'Quilómetros à aquisição';
    fields.querySelector('[type=submit]').textContent = 'Guardar ' + name;
    transactionDate.required = sale;
    transactionDate.max = sale ? new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Lisbon',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()) : '';
    const status = node.querySelector('[data-status]');
    const reload = node.querySelector('[data-reload]');
    const voidSale = fields.querySelector('[data-void-sale]');
    voidSale.hidden = true;
    const current = () => {
      const account = getProfile();
      return active === context && node.open && account?.id === profile.id &&
        account.role === 'admin' && account.status === 'Ativo';
    };
    const history = node.querySelector('[data-history]');
    history.querySelector('h3').textContent = 'Histórico de ' + name;
    history.setAttribute('aria-label','Histórico de ' + name);
    const older = history.querySelector('[data-older]');
    const historyMessage = history.querySelector('p');
    const list = history.querySelector('ul');
    const compare = node.querySelector('[data-compare]');
    const comparison = node.querySelector('[data-comparison]');
    let beforeRevision;
    let historyGeneration = 0;
    function resetHistory(latestRevision = 0) {
      historyGeneration++;
      comparison.textContent = '';
      compare.disabled = false;
      compare.hidden = !latestRevision;
      beforeRevision = latestRevision;
      list.replaceChildren();
      historyMessage.textContent = '';
      older.hidden = false;
      older.disabled = false;
      history.hidden = latestRevision <= 1;
    }
    compare.onclick = async () => {
      if (!current() || compare.disabled || compare.hidden) return;
      const generation = historyGeneration;
      compare.disabled = true;
      comparison.textContent = 'A conferir os registos guardados…';
      try {
        const {data, error} = await client.rpc('fleet_check_vehicle_transactions',{p_vehicle_id:vehicle.id});
        if (!current() || generation !== historyGeneration) return;
        if (error || !Array.isArray(data)) throw Error('comparison');
        const [row] = data;
        if (!row) {
          comparison.textContent = 'A conferência requer uma aquisição e uma venda em vigor para esta viatura.';
          return;
        }
        const dates = row.dates_reversed == null ? 'Data da compra por indicar.'
          : row.dates_reversed ? `Conferir datas: venda em ${row.sold_on}, anterior à compra em ${row.purchased_on}.`
          : 'Datas em ordem.';
        const km = row.km_reversed == null ? 'Quilometragem insuficiente para comparar.'
          : row.km_reversed ? `Conferir odómetro: ${row.sale_km} km na venda, abaixo dos ${row.purchase_km} km na compra.`
          : 'Quilometragem em ordem.';
        comparison.textContent = `Compra v${row.purchase_revision} · Venda v${row.sale_revision}. ${dates} ${km}`;
      } catch {
        if (current() && generation === historyGeneration) comparison.textContent = 'Conferência indisponível. Tenta novamente.';
      } finally {
        if (current() && generation === historyGeneration) compare.disabled = false;
      }
    };
    older.onclick = async () => {
      if (!current() || history.hidden || older.disabled || older.hidden) return;
      const generation = historyGeneration;
      older.disabled = true;
      historyMessage.textContent = 'A consultar versões anteriores…';
      try {
        const {data, error} = await client.from(table)
          .select(columns + ',recorded_at,recorded_by')
          .eq('vehicle_id',vehicle.id).lt('revision',beforeRevision).order('revision',{ascending:false}).limit(10);
        if (!current() || generation !== historyGeneration) return;
        if (error || !data?.length) throw Error('history');
        const items = data.map(row => {
          const item = document.createElement('li');
          const priceLabel = row.price_cents == null ? 'por indicar' : euros(row.price_cents) + ' €';
          const kmLabel = row[kmColumn] == null ? 'por indicar' : row[kmColumn] + ' km';
          const author = row.recorded_by === profile.id ? 'por si' : 'por ' + row.recorded_by;
          const time = new Date(row.recorded_at).toLocaleString('pt-PT',{timeZone:'Europe/Lisbon'});
          const details = row.void_reason ? `Registo de venda anulado · Motivo: ${row.void_reason}`
            : `${sale ? 'Venda' : 'Compra'}: ${row[dateColumn] ?? 'por indicar'} · Valor: ${priceLabel} · Odómetro: ${kmLabel}`;
          item.textContent = `Versão ${row.revision} · Registada ${author} em ${time} (Lisboa) · ${details}`;
          return item;
        });
        list.append(...items);
        beforeRevision = data[data.length-1].revision;
        older.hidden = beforeRevision <= 1;
        historyMessage.textContent = older.hidden ? 'Início do histórico.' : '';
      } catch {
        if (current() && generation === historyGeneration) historyMessage.textContent = 'Histórico indisponível. Tenta novamente.';
      } finally {
        if (current() && generation === historyGeneration) older.disabled = false;
      }
    };
    let saved;
    let unconfirmedBaseRevision = null;
    node.querySelector('h2').textContent = title + ' · ' + vehicle.plate;
    node.querySelector('[data-close]').onclick = clear;
    node.onclose = () => { if (!node.open) clear(); };
    node.showModal();
    context.subscription = client.auth.onAuthStateChange((event, session) => {
      if (active === context && (event === 'SIGNED_OUT' || (session?.user?.id && session.user.id !== profile.id))) clear();
    }).data.subscription;

    function showVersion(data, keepDraft = false) {
      saved = data;
      resetHistory(data?.revision);
      if (!keepDraft) {
        transactionDate.value = data?.[dateColumn] ?? '';
        price.value = euros(data?.price_cents);
        km.value = data?.[kmColumn] ?? '';
      }
      voidSale.hidden = !sale || !data?.sold_on;
      status.textContent = data?.void_reason ? 'Registo de venda anulado · ' + data.void_reason : data ? 'Versão ' + data.revision + '.' : 'Sem ' + name + ' registada.';
    }

    async function load(unchangedRevision) {
      resetHistory();
      fields.disabled = true;
      reload.hidden = true;
      status.textContent = 'A consultar a ' + name + '…';
      try {
        const {data:session, error:authError} = await client.auth.getSession();
        if (!current()) return;
        if (authError || session?.session?.user?.id !== profile.id) {clear(); return;}
        const {data, error} = await client.from(table).select(columns)
          .eq('vehicle_id',vehicle.id).order('revision',{ascending:false}).limit(1).maybeSingle();
        if (!current()) return;
        if (error) throw error;
        const keepDraft = unconfirmedBaseRevision === (data?.revision ?? 0);
        unconfirmedBaseRevision = null;
        showVersion(data, keepDraft);
        if (keepDraft) {
          status.textContent = 'A consulta não encontrou uma nova versão. Confere o rascunho e volta a guardar.';
        } else if (data && data.revision === unchangedRevision) {
          status.textContent = 'Sem alterações. Versão ' + data.revision + ' confirmada.';
        }
        fields.disabled = false;
      } catch {
        if (!current()) return;
        status.textContent = 'Não foi possível consultar a ' + name + '.';
        reload.hidden = false;
      }
    }

    reload.onclick = () => {if (current() && !reload.hidden) return load();};
    form.onsubmit = async event => {
      event.preventDefault();
      if (!current() || fields.disabled || !form.reportValidity()) return;
      let values;
      try {
        values = {
          [dateColumn]:transactionDate.value || null,
          price_cents:price.value.trim() ? cents(price.value.trim()) : null,
          [kmColumn]:km.value.trim() ? integer(km.value.trim()) : null
        };
      } catch (error) {
        status.textContent = error.message;
        return;
      }
      if (Object.values(values).every(value => value === null)) {
        status.textContent = 'Preenche pelo menos um dado da aquisição.';
        return;
      }
      if (saved && Object.entries(values).every(([key,value]) => String(value) === String(saved[key]))) {
        await load(saved.revision);
        return;
      }
      await save(values);
    };
    voidSale.onclick = async () => {
      if (!current() || fields.disabled || !sale || !saved?.sold_on) return;
      const response = window.prompt('Indica o motivo para anular o registo de venda da viatura ' + vehicle.plate + '. O histórico será conservado.');
      if (response === null) return;
      const reason = response.trim();
      if (!reason || reason.length > 500) {
        status.textContent = 'Indica um motivo com até 500 caracteres.';
        return;
      }
      await save({sold_on:null, price_cents:null, sale_km:null, void_reason:reason});
    };
    async function save(values) {
      const revision = (saved?.revision ?? 0) + 1;
      resetHistory();
      fields.disabled = true;
      status.textContent = 'A guardar…';
      try {
        const {error} = await client.from(table).insert({
          vehicle_id:vehicle.id, recorded_by:profile.id, revision, ...values
        });
        if (!current()) return;
        if (error) throw error;
        showVersion({revision, ...values});
        if (!values.void_reason) status.textContent = title + ' guardada. Versão ' + revision + '.';
        fields.disabled = false;
      } catch (error) {
        if (!current()) return;
        const conflict = ['40001','23505'].includes(error?.code);
        if (!conflict && !values.void_reason) unconfirmedBaseRevision = revision - 1;
        status.textContent = conflict
          ? 'A ficha já tem outra versão. Confere a versão guardada antes de voltar a editar.'
          : 'Gravação por confirmar. Consulta a versão guardada antes de repetir.';
        reload.hidden = false;
      }
    }
    await load();
  }
  window.FleetVehicleAcquisition = {open, clear};
})();

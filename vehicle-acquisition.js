(() => {
  const table = 'fleet_vehicle_acquisitions';
  let active;
  const dialog = () => document.getElementById('acquisitionDialog');

  function clear() {
    active?.subscription?.unsubscribe();
    active = null;
    const node = dialog();
    if (!node) return;
    if (node.open) node.close();
    node.querySelector('form').reset();
    node.querySelector('[data-status]').textContent = '';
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

  async function open(vehicle, client, getProfile) {
    const profile = getProfile();
    if (!vehicle?.id || !profile?.id || profile.role !== 'admin' || profile.status !== 'Ativo') return;
    clear();
    const context = {};
    active = context;
    const node = dialog();
    const form = node.querySelector('form');
    const {fields, purchasedOn, price, km} = form.elements;
    const status = node.querySelector('[data-status]');
    const reload = node.querySelector('[data-reload]');
    const current = () => {
      const account = getProfile();
      return active === context && node.open && account?.id === profile.id &&
        account.role === 'admin' && account.status === 'Ativo';
    };
    let saved;
    node.querySelector('h2').textContent = 'Aquisição · ' + vehicle.plate;
    node.querySelector('[data-close]').onclick = clear;
    node.onclose = () => { if (!node.open) clear(); };
    node.showModal();
    context.subscription = client.auth.onAuthStateChange((event, session) => {
      if (active === context && (event === 'SIGNED_OUT' || (session?.user?.id && session.user.id !== profile.id))) clear();
    }).data.subscription;

    async function load() {
      fields.disabled = true;
      reload.hidden = true;
      status.textContent = 'A consultar a aquisição…';
      try {
        const {data:session, error:authError} = await client.auth.getSession();
        if (!current()) return;
        if (authError || session?.session?.user?.id !== profile.id) {clear(); return;}
        const {data, error} = await client.from(table).select('revision,purchased_on,price_cents,purchase_km')
          .eq('vehicle_id',vehicle.id).order('revision',{ascending:false}).limit(1).maybeSingle();
        if (!current()) return;
        if (error) throw error;
        saved = data;
        purchasedOn.value = data?.purchased_on ?? '';
        price.value = euros(data?.price_cents);
        km.value = data?.purchase_km ?? '';
        status.textContent = data ? 'Versão ' + data.revision + '.' : 'Sem aquisição registada.';
        fields.disabled = false;
      } catch {
        if (!current()) return;
        status.textContent = 'Não foi possível consultar a aquisição.';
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
          purchased_on:purchasedOn.value || null,
          price_cents:price.value.trim() ? cents(price.value.trim()) : null,
          purchase_km:km.value.trim() ? integer(km.value.trim()) : null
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
        status.textContent = 'Os dados já correspondem à versão guardada.';
        return;
      }
      const revision = (saved?.revision ?? 0) + 1;
      fields.disabled = true;
      status.textContent = 'A guardar…';
      try {
        const {error} = await client.from(table).insert({
          vehicle_id:vehicle.id, recorded_by:profile.id, revision, ...values
        });
        if (!current()) return;
        if (error) throw error;
        saved = {revision, ...values};
        status.textContent = 'Aquisição guardada. Versão ' + revision + '.';
        fields.disabled = false;
      } catch (error) {
        if (!current()) return;
        status.textContent = ['40001','23505'].includes(error?.code)
          ? 'A ficha já tem outra versão. Confere a versão guardada antes de voltar a editar.'
          : 'Gravação por confirmar. Consulta a versão guardada antes de repetir.';
        reload.hidden = false;
      }
    };
    await load();
  }
  window.FleetVehicleAcquisition = {open, clear};
})();

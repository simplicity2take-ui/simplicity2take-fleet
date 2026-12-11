"use strict";
(() => {
  const URL = "https://lmutpimlokagjwngqanx.supabase.co";
  const KEY = "sb_publishable_8NuXQQp9sef-eTwGMItD0Q_GyD1GBVS";
  const status = document.getElementById("status");
  const run = document.getElementById("run");
  const verify = document.getElementById("verify");
  const results = document.getElementById("results");
  const metrics = document.getElementById("metrics");
  const time = document.getElementById("time");
  const fields = [
    ["missingIdentifiers","Identificadores sem cadastro"],
    ["presentInCatalogue","Presentes no catálogo Bolt"],
    ["absentFromCatalogue","Ausentes no catálogo Bolt"],
    ["tripsWithPresentIdentifier","Viagens com referência presente"],
    ["tripsWithAbsentIdentifier","Viagens com referência ausente"]
  ];
  let generation = 0, busy = false, actor = null;
  verify.disabled = false;
  function clear() { results.hidden = true; metrics.replaceChildren(); time.textContent = ""; }
  function message(s) { status.textContent = s; }
  if (!window.supabase) { message("Não foi possível carregar a autenticação. Reabra a página."); return; }
  const client = window.supabase.createClient(URL, KEY, {auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:false}});
  const allowed = p => String(p?.role ?? "").trim().toLowerCase() === "admin" &&
    String(p?.status ?? "").trim().toLowerCase() === "ativo";
  async function authorized() {
    const initial = await client.auth.getSession();
    const token = initial.data?.session?.access_token;
    if (initial.error || !token) return null;
    const {data, error} = await client.auth.getUser(token);
    if (error || !data?.user?.id) return null;
    const id = data.user.id;
    if (initial.data.session.user?.id !== id) return null;
    const profile = await client.from("profiles").select("role,status").eq("id",id).maybeSingle();
    if (profile.error || !allowed(profile.data)) return null;
    const session = await client.auth.getSession();
    if (session.error || session.data?.session?.user?.id !== id || !session.data.session.access_token) return null;
    return {id,token:session.data.session.access_token};
  }
  async function refresh() {
    if (busy) return;
    const version = ++generation; actor = null; clear(); run.disabled = true;
    message("A verificar a sessão do Fleet…");
    try {
      const current = await authorized();
      if (version !== generation) return;
      actor = current?.id ?? null;
      message(actor ? "Sessão administrativa confirmada. Pode executar a consulta." : "Inicie sessão no Fleet com uma conta de administrador ativa e volte a esta página.");
      run.disabled = !actor || busy;
    } catch { if(version === generation) message("Não foi possível confirmar a sessão. Reabra o Fleet."); }
  }
  client.auth.onAuthStateChange((event,session) => {
    if (event === "INITIAL_SESSION") return;
    if (event === "SIGNED_OUT" || (actor !== null && session?.user?.id !== actor)) {
      ++generation; actor = null; clear(); run.disabled = true;
      message("A sessão mudou. Inicie sessão no Fleet e selecione Verificar sessão.");
    }
  });
  verify.addEventListener("click", refresh);
  const number = n => Number.isSafeInteger(n) && n >= 0;
  const valid = value => value && typeof value === "object" &&
    fields.every(([key]) => number(value[key])) &&
    value.missingIdentifiers === value.presentInCatalogue + value.absentFromCatalogue;
  run.addEventListener("click", async () => {
    if (busy || !actor) return;
    busy = true; run.disabled = true; verify.disabled = true; clear();
    const version = ++generation, id = actor;
    message("A consultar a Bolt v2. Aguarde…");
    try {
      const before = await authorized();
      if (!before || before.id !== id || version !== generation) throw Error("session");
      const response = await client.functions.invoke("bolt-fleet-preview", {
        body: {reconciliation_preview:true},
        headers: {Authorization:"Bearer " + before.token}
      });
      const after = await authorized();
      if (!after || after.id !== id || version !== generation) throw Error("session");
      const r = response.data;
      if (response.error || !r || r.ok !== true || r.mode !== "reconciliation_preview" ||
          r.source !== "bolt" || r.writesPerformed !== false || "sync_id" in r || "snapshot_digest" in r ||
          !valid(r.catalogueGap?.driver) || !valid(r.catalogueGap?.vehicle)) throw Error("response");
      const fmt = new Intl.NumberFormat("pt-PT");
      for (const [field,label] of fields) {
        const tr = document.createElement("tr"), th = document.createElement("th");
        th.scope="row"; th.textContent=label; tr.append(th);
        for (const kind of ["driver","vehicle"]) {
          const td=document.createElement("td"); td.textContent=fmt.format(r.catalogueGap[kind][field]); tr.append(td);
        }
        metrics.append(tr);
      }
      time.textContent="Consulta em " + new Intl.DateTimeFormat("pt-PT",{dateStyle:"short",timeStyle:"short",timeZone:"Europe/Lisbon"}).format(new Date()) + " (Lisboa)";
      results.hidden=false;
      message("Diagnóstico concluído. Não foram efetuadas gravações.");
    } catch {
      if(version === generation){clear();message("Não foi possível concluir o diagnóstico. Confirme a sessão e a disponibilidade da integração. Nenhum resultado foi apresentado.");}
    } finally { busy=false; verify.disabled=false; if(version===generation && actor===id) run.disabled=false; }
  });
  window.addEventListener("pagehide",()=>{++generation;actor=null;clear();run.disabled=true;});
  window.addEventListener("pageshow",event=>{if(event.persisted)refresh();});
  refresh();
})();

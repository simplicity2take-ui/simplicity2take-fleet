"use strict";
(() => {
  const URL = "https://lmutpimlokagjwngqanx.supabase.co";
  const KEY = "sb_publishable_8NuXQQp9sef-eTwGMItD0Q_GyD1GBVS";
  const status = document.getElementById("status");
  const run = document.getElementById("run");
  const identity = document.getElementById("identity");
  const aggregateResults = document.getElementById("aggregate-results");
  const identityResults = document.getElementById("identity-results");
  const identityMetrics = document.getElementById("identity-metrics");
  const cross = document.getElementById("cross");
  const kind = document.getElementById("cross-kind");
  const a = document.getElementById("cross-a"), b = document.getElementById("cross-b");
  const crossResults = document.getElementById("cross-results"), crossMetrics=document.getElementById("cross-metrics");
  function resetInputs(){a.value="";b.value="";}
  kind.addEventListener("change",()=>{resetInputs();document.getElementById("cross-a-label").textContent=kind.value==="driver"?"Email Uber":"Matrícula Uber";document.getElementById("cross-b-label").textContent=kind.value==="driver"?"Telefone Uber":"VIN Uber";});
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
  function clear() { results.hidden = true; crossResults.hidden=true;crossMetrics.replaceChildren(); identityResults.hidden = true; aggregateResults.hidden = true; identityMetrics.replaceChildren(); metrics.replaceChildren(); time.textContent = ""; }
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
    const version = ++generation; actor = null; resetInputs(); clear(); run.disabled = identity.disabled = cross.disabled = true;
    message("A verificar a sessão do Fleet…");
    try {
      const current = await authorized();
      if (version !== generation) return;
      actor = current?.id ?? null;
      message(actor ? "Sessão administrativa confirmada. Pode executar a consulta." : "Inicie sessão no Fleet com uma conta de administrador ativa e volte a esta página.");
      run.disabled = identity.disabled = cross.disabled = !actor || busy;
    } catch { if(version === generation) message("Não foi possível confirmar a sessão. Reabra o Fleet."); }
  }
  client.auth.onAuthStateChange((event,session) => {
    if (event === "INITIAL_SESSION") return;
    if (event === "SIGNED_OUT" || (actor !== null && session?.user?.id !== actor)) {
      ++generation; actor = null; resetInputs(); clear(); run.disabled = identity.disabled = cross.disabled = true;
      message("A sessão mudou. Inicie sessão no Fleet e selecione Verificar sessão.");
    }
  });
  verify.addEventListener("click", refresh);
  const number = n => Number.isSafeInteger(n) && n >= 0;
  const valid = value => value && typeof value === "object" &&
    fields.every(([key]) => number(value[key])) &&
    value.missingIdentifiers === value.presentInCatalogue + value.absentFromCatalogue;
  const classifications = {absent:"Ausente na Bolt",ambiguous:"Ambíguo",no_match:"Sem correspondência",one_field_only:"Só um campo coincide",already_linked:"Outro UUID associado",two_fields_review:"Dois campos coincidem — rever"};
  const validIdentity = x => x && ["driver","vehicle"].includes(x.kind) && number(x.trips) &&
    Object.hasOwn(classifications,x.status) && [x.providerLabel,x.candidateLabel].every(v=>v===null||typeof v==="string"&&v.length<=200) &&
    (x.status==="two_fields_review"||x.candidateLabel===null);
  const crossStatuses={unique_pair:"Par único",ambiguous:"Ambíguo — rever",one_field_only:"Só um campo coincide",no_match:"Sem correspondência"};
  async function execute(review, crossRef=null) {
    if (busy || !actor) return;
    busy = true; run.disabled = identity.disabled = cross.disabled = true; verify.disabled = true; clear();
    const version = ++generation, id = actor;
    message("A consultar a Bolt v2. Aguarde…");
    try {
      const before = await authorized();
      if (!before || before.id !== id || version !== generation) throw Error("session");
      const response = await client.functions.invoke("bolt-fleet-preview", {
        body: crossRef ? {cross_platform_reference:crossRef} : review ? {identity_review:true} : {reconciliation_preview:true},
        headers: {Authorization:"Bearer " + before.token}
      });
      const after = await authorized();
      if (!after || after.id !== id || version !== generation) throw Error("session");
      const r = response.data;
      if (response.error || !r || r.ok !== true || r.mode !== (crossRef?"cross_platform_reference":review?"identity_review":"reconciliation_preview") ||
          r.source !== "bolt" || r.writesPerformed !== false || "sync_id" in r || "snapshot_digest" in r ||
          (crossRef ? !r.comparison||r.comparison.kind!==crossRef.kind||!Object.hasOwn(crossStatuses,r.comparison.status)||!["firstMatches","secondMatches","bothMatches","historicalReferences","historicalTrips"].every(k=>number(r.comparison[k])) : review ? !Array.isArray(r.identities)||r.identities.length>10000||!r.identities.every(validIdentity) : !valid(r.catalogueGap?.driver)||!valid(r.catalogueGap?.vehicle))) throw Error("response");
      const fmt = new Intl.NumberFormat("pt-PT");
      if(crossRef){
        const c=r.comparison;
        for(const [label,value] of [["Resultado",crossStatuses[c.status]],["Primeiro campo",c.firstMatches],["Segundo campo",c.secondMatches],["Ambos os campos",c.bothMatches],["Referências históricas pendentes",c.historicalReferences],["Viagens pendentes",c.historicalTrips]]){
          const p=document.createElement("p");p.textContent=label+": "+value;crossMetrics.append(p);
        }
        crossResults.hidden=false;
      } else if(review) {
        for(const x of r.identities){
          const tr=document.createElement("tr");
          for(const cell of [x.kind==="driver"?"Motorista":"Viatura",x.providerLabel||"—",fmt.format(x.trips),classifications[x.status],x.candidateLabel||"—"]){
            const td=document.createElement("td");td.textContent=cell;tr.append(td);
          }
          identityMetrics.append(tr);
        }
        identityResults.hidden=false;
      } else {
      aggregateResults.hidden=false;
      for (const [field,label] of fields) {
        const tr = document.createElement("tr"), th = document.createElement("th");
        th.scope="row"; th.textContent=label; tr.append(th);
        for (const kind of ["driver","vehicle"]) {
          const td=document.createElement("td"); td.textContent=fmt.format(r.catalogueGap[kind][field]); tr.append(td);
        }
        metrics.append(tr);
      }
      }
      time.textContent="Consulta em " + new Intl.DateTimeFormat("pt-PT",{dateStyle:"short",timeStyle:"short",timeZone:"Europe/Lisbon"}).format(new Date()) + " (Lisboa)";
      results.hidden=false;
      message("Diagnóstico concluído. Não foram efetuadas gravações.");
    } catch {
      if(version === generation){clear();message("Não foi possível concluir o diagnóstico. Confirme a sessão e a disponibilidade da integração. Nenhum resultado foi apresentado.");}
    } finally { busy=false; verify.disabled=false; if(version===generation && actor===id) run.disabled=identity.disabled=cross.disabled=false; }
  }
  run.addEventListener("click",()=>execute(false));
  identity.addEventListener("click",()=>execute(true));
  cross.addEventListener("click",()=>{if(busy||!actor)return;const ref={kind:kind.value,a:a.value.trim(),b:b.value.trim()};if(!ref.a||!ref.b){message("Preencha ambos os campos.");return;}resetInputs();execute(false,ref);});
  window.addEventListener("pagehide",()=>{++generation;actor=null;resetInputs();clear();run.disabled=identity.disabled=cross.disabled=true;});
  window.addEventListener("pageshow",event=>{if(event.persisted)refresh();});
  refresh();
})();

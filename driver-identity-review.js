"use strict";
(() => {
  const $ = id => document.getElementById(id);
  const status = $("status"), workspace = $("workspace"), pending = $("pending"), form = $("proposal"), refresh = $("refresh"), discover = $("discover");
  const clear = () => { workspace.hidden=true; pending.replaceChildren(); $("count").textContent=""; form.reset(); };
  const msg = text => {status.textContent=text;};
  if (!window.supabase) {msg("Autenticação indisponível."); return;}
  const client=window.supabase.createClient("https://lmutpimlokagjwngqanx.supabase.co","sb_publishable_8NuXQQp9sef-eTwGMItD0Q_GyD1GBVS",{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:false}});
  let actor=null, generation=0, busy=false;
  async function authorized() {
    const {data:s,error:se}=await client.auth.getSession();
    const token=s?.session?.access_token, id=s?.session?.user?.id;
    if(se||!token||!id) return null;
    const {data:u,error:ue}=await client.auth.getUser(token);
    if(ue||u?.user?.id!==id) return null;
    const {data:p,error:pe}=await client.from("profiles").select("role,status").eq("id",id).maybeSingle();
    const last=await client.auth.getSession();
    return !pe&&p?.role==="admin"&&p?.status==="Ativo"&&!last.error&&last.data?.session?.user?.id===id?id:null;
  }
  async function guard(version,id) {
    if(version!==generation||await authorized()!==id||version!==generation) throw Error("session");
  }
  const el=(tag,txt)=>{const n=document.createElement(tag);if(txt!==undefined)n.textContent=txt;return n;};
  const maskEmail=v=>v?v.slice(0,1)+"***@"+(v.split("@")[1]||"***"):"Não disponível";
  const maskPhone=v=>v?"***"+v.replace(/[^0-9]/g,"").slice(-3):"Não disponível";
  function disable(value){refresh.disabled=discover.disabled=value;form.querySelectorAll("input,select,button").forEach(x=>x.disabled=value);pending.querySelectorAll("select,button").forEach(x=>x.disabled=value);}
  async function run(task){
    if(busy)return;
    const previous=actor, version=++generation;busy=true;disable(true);
    try{
      const id=await authorized();if(!id||version!==generation||(previous&&id!==previous))throw Error("session");
      actor=id;await task(version,id);await guard(version,id);
    }catch(error){if(version===generation){clear();actor=null;msg(error.message==="session"?"Inicia sessão como administrador ativo.":"Não foi possível concluir. Atualiza e verifica os dados; não repitas a decisão sem conferir o estado.");}}
    finally{busy=false;disable(false);}
  }
  async function load(version,id,message="Lista atualizada.") {
    clear();
    const [r,d]=await Promise.all([
      client.from("driver_identity_reviews").select("id,platform,provider_name,email,phone,suggested_driver_id,created_at").eq("decision","pending").order("created_at",{ascending:true}).limit(100),
      client.from("drivers").select("id,full_name,email,phone").order("full_name").limit(1000)
    ]);
    await guard(version,id);
    if(r.error||d.error)throw Error("data");
    $("count").textContent=r.data.length===100?"Primeiros 100 registos pendentes.":r.data.length+" registo(s) pendente(s).";
    for(const row of r.data){
      const section=el("section");section.className="panel";
      section.append(el("h3",row.provider_name+" · "+row.platform),el("p","Email: "+maskEmail(row.email)+" · Telefone: "+maskPhone(row.phone)));
      const label=el("label","Ficha de motorista no Fleet"), choice=el("select");choice.id="driver-"+row.id;label.htmlFor=choice.id;choice.append(new Option("Selecionar ficha…",""));
      for(const driver of d.data)choice.append(new Option(driver.full_name+" · "+maskEmail(driver.email)+" · "+maskPhone(driver.phone)+" · "+driver.id.slice(-8),driver.id));
      if(row.suggested_driver_id&&d.data.some(x=>x.id===row.suggested_driver_id))choice.value=row.suggested_driver_id;
      const accept=el("button","Confirmar associação"),reject=el("button","Rejeitar proposta");
      accept.type=reject.type="button";
      accept.addEventListener("click",()=>{if(!choice.value){msg("Seleciona primeiro o motorista correto.");return;}const target=choice.value;
        if(window.confirm("Confirmar esta associação à ficha selecionada?"))decide(row.id,"confirmed",target);});
      reject.addEventListener("click",()=>{if(window.confirm("Rejeitar esta proposta?"))decide(row.id,"rejected",null);});
      section.append(label,choice,accept,reject);pending.append(section);
    }
    workspace.hidden=false;msg(message);
  }
  function decide(reviewId,decision,driverId){
    run(async(version,id)=>{
      await guard(version,id);
      const r=await client.from("driver_identity_reviews").update({decision,driver_id:driverId}).eq("id",reviewId).eq("decision","pending").select("id,decision").maybeSingle();
      await guard(version,id);
      if(r.error?.code==="23505"){await load(version,id,"Conflito de contactos ou identificador. Revê a ficha; a proposta permanece pendente.");return;}
      if(r.error||r.data?.decision!==decision)throw Error("write");
      await load(version,id,decision==="confirmed"?"Associação confirmada.":"Proposta rejeitada.");
    });
  }
  form.addEventListener("submit",event=>{
    event.preventDefault();
    const payload={platform:$("platform").value,external_id:$("external").value.trim(),provider_name:$("name").value.trim(),email:$("email").value.trim()||null,phone:$("phone").value.trim()||null};
    run(async(version,id)=>{
      await guard(version,id);
      const r=await client.from("driver_identity_reviews").insert(payload);
      await guard(version,id);
      if(r.error?.code==="23505"){await load(version,id,"Já existe uma proposta ou associação para este identificador.");return;}
      if(r.error)throw Error("write");
      await load(version,id,"Proposta guardada. Aguarda confirmação.");
    });
  });
  discover.addEventListener("click",()=>{
    if(!window.confirm("Consultar o cadastro Bolt v2 e guardar apenas novas propostas pendentes?"))return;
    run(async(version,id)=>{
      await guard(version,id);
      const r=await client.functions.invoke("bolt-driver-review",{body:{discover:true}});
      await guard(version,id);
      const v=r.data;
      if(r.error||!v||v.ok!==true||v.mode!=="driver_review_discovery"||v.source!=="bolt"||v.canonicalWritesPerformed!==false||
        ![v.rosterCount,v.queuedCount,v.unchangedCount].every(n=>Number.isSafeInteger(n)&&n>=0)||v.rosterCount!==v.queuedCount+v.unchangedCount)
        throw Error("discovery");
      await load(version,id,v.queuedCount+" nova(s) proposta(s) de "+v.rosterCount+" motoristas consultados. Aguarda confirmação.");
    });
  });
  refresh.addEventListener("click",()=>run(load));
  client.auth.onAuthStateChange((event,session)=>{
    if(event==="SIGNED_OUT"||(actor&&session?.user?.id!==actor)){++generation;actor=null;clear();msg("Sessão alterada. Atualiza a lista após iniciar sessão.");}
  });
  window.addEventListener("pagehide",()=>{++generation;actor=null;clear();});
  run(load);
})();

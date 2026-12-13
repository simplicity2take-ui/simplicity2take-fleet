import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { isActiveInternalAdmin } from "../internal-admin-auth.ts";

// One exact HTTPS origin per deployment. The default preserves existing clients;
// a deliberately invalid setting omits CORS rather than allowing any origin.
const configuredOrigin = Deno.env.get("FLEET_ALLOWED_ORIGIN") ?? "https://fleet.simplicity2take.com";
const fleetCorsOrigin = ((): Record<string, string> => {
  try {
    const url = new URL(configuredOrigin);
    if (url.protocol === "https:" && !url.hostname.includes("*") && url.origin === configuredOrigin) {
      return { "Access-Control-Allow-Origin": configuredOrigin };
    }
  } catch { /* Fail closed for invalid origin settings. */ }
  return {};
})();

const corsHeaders = {
  ...fleetCorsOrigin,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "private, no-store"
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" }
  });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ ok: false, error: "Método não permitido." }, 405);

  try {
    const auth = req.headers.get("Authorization");
    if (!auth?.startsWith("Bearer ")) return json({ ok: false, error: "Sessão não autorizada." }, 401);

    const url = Deno.env.get("SUPABASE_URL")!;
    const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !service) return json({ ok: false, error: "Configuração do servidor incompleta." }, 503);

    const accessToken = auth.replace(/^Bearer\s+/i, "").trim();
    const admin = createClient(url, service);

    // The primary-account allowlist is an additional restriction, never a substitute
    // for the active role stored in the Fleet database.
    const adminEmails = new Set(["simplicity2take@gmail.com"]);
    const authorize = async (expectedId?: string) => {
      const { data: { user: caller }, error: callerError } = await admin.auth.getUser(accessToken);
      if (callerError || !caller || (expectedId && caller.id !== expectedId)) {
        return json({ ok: false, error: "Sessão inválida." }, 401);
      }
      const { data: callerProfile, error: profileLookupError } = await admin
        .from("profiles").select("role,status").eq("id", caller.id).maybeSingle();
      if (profileLookupError) return json({ ok: false, error: "Não foi possível validar as permissões do utilizador." }, 500);
      if (!isActiveInternalAdmin(callerProfile) || !caller.email ||
          !adminEmails.has(caller.email.toLowerCase())) {
        return json({ ok: false, error: "Apenas o administrador ativo pode alterar palavras-passe." }, 403);
      }
      return caller;
    };

    const caller = await authorize();
    if (caller instanceof Response) return caller;
    const reauthorize = () => authorize(caller.id);
    const body = await req.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return json({ ok: false, error: "Pedido inválido." }, 400);
    }
    const driverId = String(body.driverId || "");
    const password = typeof body.password === "string" ? body.password : "";
    const email = String(body.email || "").trim().toLowerCase();
    const phone = String(body.phone || "").trim();

    if (!driverId || password.length < 8) {
      return json({ ok: false, error: "Motorista ou palavra-passe inválidos." }, 400);
    }

    const readDriver = () => admin.from("drivers")
      .select("id,profile_id,email,phone,full_name,status").eq("id", driverId).single();
    const { data: driver, error: driverError } = await readDriver();
    if (driverError || !driver || driver.id !== driverId) {
      return json({ ok: false, error: "Motorista não encontrado." }, 404);
    }
    const conflict = () => json({ ok: false, error: "A associação do acesso mudou ou não é única. Reveja a ficha antes de continuar." }, 409);
    const uncertain = () => json({ ok: false, error: "Não foi possível confirmar a operação de acesso. Reveja a ficha antes de repetir; não foi removida automaticamente uma conta que possa estar associada." }, 409);
    const fields = ["id", "profile_id", "email", "phone", "full_name", "status"] as const;
    const unchangedDriver = async () => {
      const {data: current, error} = await readDriver();
      return !error && !!current && fields.every(field => current[field] === driver[field]);
    };

    if (!driver.profile_id) {
      if (driver.profile_id !== null || !["Ativo","Inativo"].includes(driver.status)) return conflict();
      const loginEmail = email || String(driver.email || "").trim().toLowerCase();
      if (!loginEmail) return json({ ok: false, error: "O motorista precisa de um email para criar o acesso." }, 400);

      if (!await unchangedDriver()) return conflict();
      const beforeCreate = await reauthorize();
      if (beforeCreate instanceof Response) return beforeCreate;
      const { data: created, error: createError } = await admin.auth.admin.createUser({
        email: loginEmail, password, email_confirm: true,
        user_metadata: { full_name: driver.full_name || "", phone: phone || driver.phone || "" }
      });
      if (createError || !created?.user?.id) {
        return json({ ok: false, error: "Não foi possível confirmar a criação do acesso. Reveja a ficha antes de repetir." }, 400);
      }
      const profileId = created.user.id;

      // Compensate a newly created, definitely unlinked account only. If an
      // update has been sent with an uncertain outcome, do not delete it.
      const compensate = async (failure: Response): Promise<Response> => {
        try {
          const {data: links,error: lookupError} = await admin.from("drivers")
            .select("id").eq("profile_id",profileId).limit(1);
          if (lookupError || !Array.isArray(links) || links.length) return uncertain();
          const {error: removeProfileError} = await admin.from("profiles").delete().eq("id",profileId);
          if (removeProfileError) return uncertain();
          const {error: removeUserError} = await admin.auth.admin.deleteUser(profileId);
          return removeUserError ? uncertain() : failure;
        } catch {
          return uncertain();
        }
      };

      if (!await unchangedDriver()) return await compensate(conflict());
      const beforeProfile = await reauthorize();
      if (beforeProfile instanceof Response) return await compensate(beforeProfile);
      const { error: profileUpsertError } = await admin.from("profiles").upsert({
        id: profileId, full_name: driver.full_name || loginEmail, email: loginEmail,
        phone: phone || driver.phone || null, role: "driver", status: driver.status
      }, { onConflict: "id" });
      if (profileUpsertError) return uncertain();

      if (!await unchangedDriver()) return await compensate(conflict());
      const beforeLink = await reauthorize();
      if (beforeLink instanceof Response) return await compensate(beforeLink);
      // An intervening administrative edit must not be overwritten, even if
      // it occurred after the last read. No update can replace an existing link.
      let update = admin.from("drivers").update({
        profile_id: profileId, email: loginEmail, phone: phone || driver.phone || null
      }).eq("id",driverId).is("profile_id",null);
      for (const field of ["email","phone","full_name","status"] as const) {
        update = driver[field] === null ? update.is(field,null) : update.eq(field,driver[field]);
      }
      const {data: linked,error: driverUpdateError} = await update.select("id,profile_id").maybeSingle();
      if (driverUpdateError) return uncertain();
      if (!linked) return await compensate(conflict());
      if (linked.id !== driverId || linked.profile_id !== profileId) return uncertain();
      return json({ ok: true, created: true });
    }

    // A corrupt driver link must never reset an administrator or another
    // account. More than one driver referencing the same profile is ambiguous.
    if (!await unchangedDriver()) return conflict();
    const {data: links,error: linkError} = await admin.from("drivers")
      .select("id").eq("profile_id",driver.profile_id).limit(2);
    if (linkError || !Array.isArray(links) || links.length !== 1 || links[0].id !== driverId) return conflict();
    const {data: target,error: targetError} = await admin.from("profiles")
      .select("role,status").eq("id",driver.profile_id).maybeSingle();
    if (targetError || target?.role !== "driver" || !["Ativo","Inativo"].includes(target.status)) return conflict();
    const beforeReset = await reauthorize();
    if (beforeReset instanceof Response) return beforeReset;
    const { error: passwordError } = await admin.auth.admin.updateUserById(driver.profile_id, { password });
    if (passwordError) return json({ ok: false, error: "Não foi possível confirmar a alteração da palavra-passe." }, 400);
    return json({ ok: true, created: false });
  } catch {
    console.error("Driver password reset failed.");
    return json({ ok: false, error: "Não foi possível concluir a operação de acesso. Reveja a ficha antes de repetir." }, 500);
  }
});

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

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" }
  });
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return json({ ok: false, error: "Método não permitido." }, 405);

  try {
    const authorization = request.headers.get("Authorization");
    if (!authorization?.startsWith("Bearer ")) return json({ ok: false, error: "Sessão não autorizada." }, 401);

    const url = Deno.env.get("SUPABASE_URL");
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !anonKey || !serviceRoleKey) return json({ ok: false, error: "Configuração do servidor incompleta." }, 503);

    const callerClient = createClient(url, anonKey, { global: { headers: { Authorization: authorization } } });
    const adminClient = createClient(url, serviceRoleKey);
    const authorize = async (expectedId?: string) => {
      const { data: { user: caller }, error: callerError } = await callerClient.auth.getUser();
      if (callerError || !caller || (expectedId && caller.id !== expectedId)) return json({ ok: false, error: "Sessão inválida." }, 401);
      const { data: callerProfile, error: profileError } = await adminClient.from("profiles").select("role,status").eq("id", caller.id).single();
      if (profileError) return json({ ok: false, error: "Não foi possível validar as permissões do utilizador." }, 500);
      if (!isActiveInternalAdmin(callerProfile)) return json({ ok: false, error: "Apenas o administrador pode criar motoristas." }, 403);
      return caller;
    };
    const caller = await authorize();
    if (caller instanceof Response) return caller;
    const reauthorize = () => authorize(caller.id);

    const body = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) return json({ ok: false, error: "Pedido inválido." }, 400);
    const fullName = typeof body.fullName === "string" ? body.fullName.trim() : "";
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const phone = typeof body.phone === "string" ? body.phone.trim() : "";
    const password = typeof body.password === "string" ? body.password : "";
    const status = body.status === undefined ? "Ativo" : typeof body.status === "string" ? body.status.trim() : "";

    if (!fullName || !email || !password) return json({ ok: false, error: "Nome, email e palavra-passe são obrigatórios." }, 400);
    if (password.length < 8) return json({ ok: false, error: "A palavra-passe deve ter pelo menos 8 caracteres." }, 400);
    if (!["Ativo","Inativo"].includes(status)) return json({ ok: false, error: "Estado do motorista inválido." }, 400);

    const checkDuplicate = async (): Promise<Response | null> => {
      const {data: existing,error} = await adminClient.from("drivers").select("id").eq("email",email).maybeSingle();
      if (error) return json({ ok: false, error: "Não foi possível verificar se o email já está registado." }, 500);
      if (existing) return json({ ok: false, error: "Já existe um motorista com este email." }, 409);
      return null;
    };
    const duplicate = await checkDuplicate();
    if (duplicate) return duplicate;
    const beforeCreate = await reauthorize();
    if (beforeCreate instanceof Response) return beforeCreate;
    const { data: created, error: authError } = await adminClient.auth.admin.createUser({
      email, password, email_confirm: true, user_metadata: { full_name: fullName, phone }
    });
    const uncertain = () => json({ ok: false, error: "Não foi possível confirmar a criação do acesso. Reveja a ficha antes de repetir; não foi removida automaticamente uma conta que possa estar associada." }, 409);
    if (authError || !created?.user?.id) return uncertain();
    const userId = created.user.id;

    // Compensate only before any possibly committed link/driver insertion.
    const compensate = async (failure: Response): Promise<Response> => {
      try {
        const {data: links,error: lookupError}=await adminClient.from("drivers").select("id").eq("profile_id",userId).limit(1);
        if (lookupError || !Array.isArray(links) || links.length) return uncertain();
        const {error: removeProfileError}=await adminClient.from("profiles").delete().eq("id",userId);
        if (removeProfileError) return uncertain();
        const {error: removeUserError}=await adminClient.auth.admin.deleteUser(userId);
        return removeUserError ? uncertain() : failure;
      } catch {
        return uncertain();
      }
    };

    const beforeProfile = await reauthorize();
    if (beforeProfile instanceof Response) return await compensate(beforeProfile);
    const { error: profileError } = await adminClient.from("profiles").insert({
      id: userId, full_name: fullName, email, phone: phone || null, role: "driver", status
    });
    if (profileError) return uncertain();

    const duplicateBeforeDriver = await checkDuplicate();
    if (duplicateBeforeDriver) return await compensate(duplicateBeforeDriver);
    const beforeDriver = await reauthorize();
    if (beforeDriver instanceof Response) return await compensate(beforeDriver);
    const { data: driver, error: driverError } = await adminClient.from("drivers").insert({
      profile_id: userId, full_name: fullName, email, phone: phone || null, status
    }).select("id,profile_id").single();

    // An error response may follow a committed insert. Never delete the new
    // account in that uncertain state; leave an explicit review requirement.
    if (driverError || !driver?.id || driver.profile_id !== userId) return uncertain();
    return json({ ok: true, userId, driverId: driver.id });
  } catch {
    console.error("Driver account creation failed.");
    return json({ ok: false, error: "Não foi possível concluir a criação do acesso. Reveja a ficha antes de repetir." }, 500);
  }
});

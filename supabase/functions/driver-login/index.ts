import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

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

function normalizePhone(value: string) {
  const phone = String(value || "").replace(/[^0-9+]/g, "").replace(/^00/, "+");
  if (/^9\d{8}$/.test(phone)) return "+351" + phone;
  if (/^3519\d{8}$/.test(phone)) return "+" + phone;
  return phone;
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return json({ ok: false, error: "Método não permitido." }, 405);

  try {
    const body = await request.json();
    const phone = normalizePhone(body.phone);
    const password = String(body.password || "");

    if (!phone || !password) return json({ ok: false, error: "Telemóvel e palavra-passe são obrigatórios." }, 400);

    const url = Deno.env.get("SUPABASE_URL");
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !anonKey || !serviceRoleKey) {
      return json({ ok: false, error: "Configuração do servidor incompleta." }, 503);
    }

    const admin = createClient(url, serviceRoleKey);
    const invalid = () => json({ ok: false, error: "Credenciais inválidas." }, 401);
    async function resolveActiveDriver() {
      const { data: drivers, error: driverError } = await admin
        .from("drivers")
        .select("id,profile_id,email,phone,status")
        .eq("status", "Ativo");
      if (driverError || !Array.isArray(drivers)) return null;
      const matches = drivers.filter((item: any) => normalizePhone(item.phone) === phone);
      const driver = matches.length === 1 ? matches[0] : null;
      if (!driver?.id || !driver.profile_id || !driver.email || driver.status !== "Ativo") return null;
      const { data: profile, error: profileError } = await admin
        .from("profiles").select("role,status").eq("id", driver.profile_id).maybeSingle();
      if (profileError || profile?.role !== "driver" || profile.status !== "Ativo") return null;
      return driver;
    }

    const driver = await resolveActiveDriver();
    if (!driver) return invalid();

    const response = await fetch(`${url}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: anonKey },
      body: JSON.stringify({ email: driver.email, password })
    });

    const authBody = await response.json();
    if (!response.ok || !authBody?.access_token || !authBody?.refresh_token) {
      return json({ ok: false, error: "Credenciais inválidas." }, 401);
    }

    // Do not hand a session to a different Auth identity or one revoked during sign-in.
    if (authBody.user?.id !== driver.profile_id) return invalid();
    const current = await resolveActiveDriver();
    if (!current || current.id !== driver.id || current.profile_id !== driver.profile_id || current.email !== driver.email) return invalid();

    return json({
      ok: true,
      access_token: authBody.access_token,
      refresh_token: authBody.refresh_token,
      expires_in: authBody.expires_in,
      expires_at: authBody.expires_at,
      token_type: authBody.token_type,
      user: authBody.user
    });
  } catch {
    console.error("Driver phone sign-in failed.");
    return json({ ok: false, error: "Não foi possível iniciar sessão." }, 500);
  }
});

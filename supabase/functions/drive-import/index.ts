import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { resolveDriveDocumentOwner } from "../drive-document-owner.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "private, no-store"
};

async function token(serviceAccount: any) {
  const now = Math.floor(Date.now() / 1000);
  const b64 = (s: string) => btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  const enc = new TextEncoder();
  const header = b64(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64(JSON.stringify({ iss: serviceAccount.client_email, scope: "https://www.googleapis.com/auth/drive.readonly", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 }));
  const unsigned = `${header}.${claim}`;
  const pem = serviceAccount.private_key.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
  const raw = Uint8Array.from(atob(pem), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", raw, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, enc.encode(unsigned));
  const assertion = unsigned + "." + b64(String.fromCharCode(...new Uint8Array(sig)));
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion })
  });
  if (!response.ok) throw new Error("Não foi possível autenticar no Google Drive.");
  return (await response.json()).access_token;
}

async function driveGet(accessToken: string, url: string) {
  const response = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!response.ok) throw new Error("Não foi possível ler o ficheiro do Google Drive.");
  return response.json();
}

function reply(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}
class ImportAuthorizationError extends Error {}

Deno.serve(async request => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return reply({ ok: false, error: "Método não permitido." }, 405);
  try {
    const auth = request.headers.get("Authorization");
    if (!auth?.startsWith("Bearer ")) return new Response(JSON.stringify({ ok: false, error: "Sessão não autorizada." }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } } });
    const bearer = auth.slice(7);
    let actorId: string | null = null;
    async function requireActiveAdmin() {
      const { data, error } = await supabase.auth.getUser(bearer);
      const user = data?.user;
      if (error || !user?.id || (actorId !== null && actorId !== user.id)) throw new ImportAuthorizationError();
      const { data: profile, error: profileError } = await supabase.from("profiles").select("role,status").eq("id", user.id).single();
      if (profileError || profile?.role !== "admin" || profile.status !== "Ativo") throw new ImportAuthorizationError();
      actorId = user.id;
      return user.id;
    }
    const userId = await requireActiveAdmin();

    const body = await request.json();
    const fileId = String(body.fileId || "").trim();
    if (!fileId) throw new Error("fileId em falta.");

    const serviceAccountJson = Deno.env.get("GOOGLE_SERVICE_ACCOUNT_JSON");
    if (!serviceAccountJson) throw new Error("Google Drive ainda não está configurado no servidor.");

    await requireActiveAdmin();
    const accessToken = await token(JSON.parse(serviceAccountJson));
    await requireActiveAdmin();
    const metadata = await driveGet(accessToken, "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(fileId) + "?fields=id,name,mimeType,webViewLink,trashed");

    await requireActiveAdmin();
    if (metadata.id !== fileId) throw new Error("Identidade do ficheiro inesperada.");
    if (metadata.trashed) throw new Error("O ficheiro está no lixo do Google Drive.");

    const { data: vehicles, count: vehicleCount, error: vehicleError } = await supabase.from("vehicles").select("id,plate", { count: "exact" });
    if (vehicleError) throw vehicleError;
    const { data: drivers, count: driverCount, error: driverError } = await supabase.from("drivers").select("id,full_name,name", { count: "exact" });
    if (driverError) throw driverError;
    if (!Array.isArray(vehicles) || !Array.isArray(drivers) ||
        vehicleCount !== vehicles.length || driverCount !== drivers.length) {
      throw new Error("Cadastro de viaturas ou motoristas incompleto; importação suspensa.");
    }

    const classification = resolveDriveDocumentOwner(metadata.name, vehicles || [], drivers || []);
    const { vehicleId, driverId } = classification;

    await requireActiveAdmin();
    const { data: existing, error: existenceError } = await supabase.from("documents").select("id").eq("drive_file_id", fileId).maybeSingle();
    if (existenceError) throw existenceError;
    await requireActiveAdmin();
    if (existing?.id) return new Response(JSON.stringify({ ok: true, duplicate: true, documentId: existing.id }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });

    let saved: { id?: string } | null = null;
    let error: unknown;
    try {
      ({ data: saved, error } = await supabase.from("documents").insert({
        name: metadata.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim(),
        document_type: classification.type,
        expiry_date: classification.expiryDate,
        original_file_name: metadata.name,
        mime_type: metadata.mimeType,
        drive_file_id: metadata.id,
        drive_web_view_link: metadata.webViewLink || null,
        vehicle_id: vehicleId,
        driver_id: driverId,
        uploaded_by: userId
      }).select("id").single());
    } catch (writeError) {
      error = writeError;
    }
    await requireActiveAdmin();
    if (error || !saved?.id) {
      // The write may have committed even if the response was lost. Never retry it here.
      const { data: recovered, error: recoveryError } = await supabase.from("documents").select("id").eq("drive_file_id", fileId).maybeSingle();
      await requireActiveAdmin();
      if (recoveryError || !recovered?.id) throw new Error("Gravação não confirmada.");
      return reply({ ok: true, duplicate: true, documentId: recovered.id });
    }

    return new Response(JSON.stringify({
      ok: true,
      documentId: saved.id,
      classification: { type: classification.type, expiryDate: classification.expiryDate, vehicleId, driverId }
    }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
  } catch (error) {
    if (error instanceof ImportAuthorizationError) return reply({ ok: false, error: "Autorização administrativa inválida." }, 403);
    console.error("Document import failed.");
    return reply({ ok: false, error: "Erro na importação." }, 500);
  }
});

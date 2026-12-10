import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { resolveDriveDocumentOwner } from "../drive-document-owner.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS"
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

Deno.serve(async request => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const auth = request.headers.get("Authorization");
    if (!auth?.startsWith("Bearer ")) return new Response(JSON.stringify({ ok: false, error: "Sessão não autorizada." }), { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } } });
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) throw new Error("Sessão inválida.");

    const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).single();
    if (profile?.role !== "admin") return new Response(JSON.stringify({ ok: false, error: "Apenas o administrador pode importar documentos." }), { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const body = await request.json();
    const fileId = String(body.fileId || "").trim();
    if (!fileId) throw new Error("fileId em falta.");

    const serviceAccountJson = Deno.env.get("GOOGLE_SERVICE_ACCOUNT_JSON");
    if (!serviceAccountJson) throw new Error("Google Drive ainda não está configurado no servidor.");

    const accessToken = await token(JSON.parse(serviceAccountJson));
    const metadata = await driveGet(accessToken, "https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(fileId) + "?fields=id,name,mimeType,webViewLink,trashed");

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

    const { data: existing } = await supabase.from("documents").select("id").eq("drive_file_id", fileId).maybeSingle();
    if (existing?.id) return new Response(JSON.stringify({ ok: true, duplicate: true, documentId: existing.id }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });

    const { data: saved, error } = await supabase.from("documents").insert({
      name: metadata.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim(),
      document_type: classification.type,
      expiry_date: classification.expiryDate,
      original_file_name: metadata.name,
      mime_type: metadata.mimeType,
      drive_file_id: metadata.id,
      drive_web_view_link: metadata.webViewLink || null,
      vehicle_id: vehicleId,
      driver_id: driverId,
      uploaded_by: user.id
    }).select("id").single();
    if (error) throw error;

    return new Response(JSON.stringify({
      ok: true,
      documentId: saved.id,
      classification: { type: classification.type, expiryDate: classification.expiryDate, vehicleId, driverId }
    }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
  } catch (error) {
    console.error(error);
    return new Response(JSON.stringify({ ok: false, error: error?.message || "Erro na importação." }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  }
});

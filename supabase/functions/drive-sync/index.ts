import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { resolveDriveDocumentOwner } from "../drive-document-owner.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-s2t-sync-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "private, no-store"
};

function b64(value: ArrayBuffer | string) {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : new Uint8Array(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function googleToken(serviceAccount: any) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64(JSON.stringify({
    iss: serviceAccount.client_email,
    scope: "https://www.googleapis.com/auth/drive.readonly",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600
  }));
  const unsigned = header + "." + claim;
  const pem = serviceAccount.private_key.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
  const raw = Uint8Array.from(atob(pem), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", raw, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned));
  const assertion = unsigned + "." + b64(signature);

  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion
    })
  });
  if (!response.ok) throw new Error("Não foi possível autenticar no Google Drive.");
  return (await response.json()).access_token;
}

async function driveGet(accessToken: string, url: string) {
  const response = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!response.ok) throw new Error("Não foi possível ler o Google Drive.");
  return response.json();
}

async function listDriveFiles(accessToken: string, folderId: string, requireAuthorization: () => void) {
  const files: any[] = [];
  let pageToken = "";
  do {
    requireAuthorization();
    const params = new URLSearchParams({
      q: `'${folderId}' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'`,
      fields: "nextPageToken,files(id,name,mimeType,webViewLink,modifiedTime)",
      pageSize: "100"
    });
    if (pageToken) params.set("pageToken", pageToken);
    const data = await driveGet(accessToken, "https://www.googleapis.com/drive/v3/files?" + params.toString());
    requireAuthorization();
    files.push(...(data.files || []));
    pageToken = data.nextPageToken || "";
  } while (pageToken);
  return files;
}

class SyncAuthorizationError extends Error {}
function reply(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}

Deno.serve(async request => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return reply({ ok: false, error: "Método não permitido." }, 405);
  try {
    const candidate = request.headers.get("x-s2t-sync-secret");
    function requireAuthorization() {
      const expected = Deno.env.get("DRIVE_SYNC_SECRET");
      if (!candidate || !expected || candidate !== expected) throw new SyncAuthorizationError();
    }
    requireAuthorization();

    const serviceAccountJson = Deno.env.get("GOOGLE_SERVICE_ACCOUNT_JSON");
    const inboxId = Deno.env.get("GOOGLE_DRIVE_INBOX_FOLDER_ID");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!serviceAccountJson || !inboxId || !serviceRoleKey) {
      throw new Error("Configuração incompleta: Google Drive, pasta de entrada ou chave interna.");
    }

    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, serviceRoleKey);
    const accessToken = await googleToken(JSON.parse(serviceAccountJson));
    requireAuthorization();
    const files = await listDriveFiles(accessToken, inboxId, requireAuthorization);

    const [{ data: vehicles, count: vehicleCount, error: vehicleError }, { data: drivers, count: driverCount, error: driverError }] = await Promise.all([
      supabase.from("vehicles").select("id,plate", { count: "exact" }),
      supabase.from("drivers").select("id,full_name,name", { count: "exact" })
    ]);
    if (vehicleError) throw vehicleError;
    if (driverError) throw driverError;
    if (!Array.isArray(vehicles) || !Array.isArray(drivers) ||
        vehicleCount !== vehicles.length || driverCount !== drivers.length) {
      throw new Error("Cadastro de viaturas ou motoristas incompleto; importação suspensa.");
    }

    let imported = 0, duplicates = 0, unmatched = 0, failed = 0;
    const results: any[] = [];

    for (const file of files) {
      requireAuthorization();
      try {
        if (typeof file.id !== "string" || !file.id || file.id.trim() !== file.id) throw new Error("Identificador inválido.");
        const { data: existing, error: existenceError } = await supabase.from("documents").select("id").eq("drive_file_id", file.id).maybeSingle();
        if (existenceError) throw existenceError;
        requireAuthorization();
        if (existing?.id) {
          duplicates++;
          continue;
        }

        const classification = resolveDriveDocumentOwner(file.name, vehicles || [], drivers || []);
        const { vehicleId, driverId } = classification;
        const matched = Boolean(vehicleId || driverId);

        requireAuthorization();
        let saved: { id?: string } | null = null;
        let error: unknown;
        try {
          ({ data: saved, error } = await supabase.from("documents").insert({
            name: file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim(),
            document_type: classification.type,
            expiry_date: classification.expiryDate,
            original_file_name: file.name,
            mime_type: file.mimeType,
            drive_file_id: file.id,
            drive_web_view_link: file.webViewLink || null,
            vehicle_id: vehicleId,
            driver_id: driverId,
            uploaded_by: null
          }).select("id").single());
        } catch (writeError) {
          error = writeError;
        }
        requireAuthorization();
        if (error || !saved?.id) {
          const { data: recovered, error: recoveryError } = await supabase.from("documents").select("id").eq("drive_file_id", file.id).maybeSingle();
          requireAuthorization();
          if (recoveryError || !recovered?.id) throw new Error("Gravação não confirmada.");
          duplicates++;
          continue;
        }
        imported++;
        if (!matched) unmatched++;
        results.push({ file: file.name, documentId: saved.id, type: classification.type, vehicleId, driverId, matched });
      } catch (error) {
        if (error instanceof SyncAuthorizationError) throw error;
        requireAuthorization();
        failed++;
        results.push({ file: file.name, error: "Erro na importação do ficheiro." });
      }
    }

    requireAuthorization();
    return new Response(JSON.stringify({ ok: true, scanned: files.length, imported, duplicates, unmatched, failed, results }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" }
    });
  } catch (error) {
    if (error instanceof SyncAuthorizationError) return reply({ ok: false, error: "Não autorizado." }, 401);
    console.error("Document sync failed.");
    return reply({ ok: false, error: "Erro na sincronização." }, 500);
  }
});

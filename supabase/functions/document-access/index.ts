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

const cors = {
  ...fleetCorsOrigin,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "content-type": "application/json", "cache-control": "private, no-store", "x-content-type-options": "nosniff" },
  });
}

function base64ToBytes(base64: string) {
  const binary = atob(base64);
  return Uint8Array.from(binary, c => c.charCodeAt(0));
}


function base64Url(bytes: Uint8Array | string): string {
  const input = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  let binary = "";
  for (const byte of input) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function driveAccessToken(serviceAccount: { client_email: string; private_key: string }): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64Url(JSON.stringify({
    iss: serviceAccount.client_email,
    scope: "https://www.googleapis.com/auth/drive.readonly",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  }));
  const pem = serviceAccount.private_key.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
  const privateBytes = base64ToBytes(pem);
  const key = await crypto.subtle.importKey(
    "pkcs8", privateBytes, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"],
  );
  const unsigned = header + "." + claim;
  const signature = new Uint8Array(await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned),
  ));
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: unsigned + "." + base64Url(signature),
    }),
  });
  if (!response.ok) throw new Error("Não foi possível autenticar no Google Drive.");
  const result = await response.json();
  if (!result.access_token) throw new Error("Google Drive não devolveu um token.");
  return result.access_token;
}

function lisbonToday(): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Lisbon", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date());
  const value = (type: string) => parts.find(item => item.type === type)?.value || "";
  return [value("year"), value("month"), value("day")].join("-");
}

// Encode the original Unicode filename using RFC 5987, while keeping an
// ASCII fallback for browsers and HTTP header implementations that require it.
function safeInlineContentDisposition(rawName: unknown): string {
  const cleaned = Array.from(
    String(rawName || "documento").replace(/[\x00-\x1f\x7f"\\]/g, "")
  ).filter(char => !/^[\uD800-\uDFFF]$/.test(char))
    .slice(0, 180).join("").trim() || "documento";
  const fallback = cleaned.normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7e]/g, "_")
    .replace(/["\\]/g, "_") || "documento";
  const encoded = encodeURIComponent(cleaned).replace(/[!'()*]/g, char =>
    "%" + char.charCodeAt(0).toString(16).toUpperCase());
  return 'inline; filename="' + fallback + '"; filename*=UTF-8' + "''" + encoded;
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: cors });
  }

  if (request.method !== "POST") return json({ error: "Método não permitido." }, 405);

  try {
    const auth = request.headers.get("Authorization");
    if (!auth?.startsWith("Bearer ")) {
      return json({ error: "Não autenticado." }, 401);
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;

    const supabase = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: auth } },
    });

    const { data: { user }, error: userError } =
      await supabase.auth.getUser();

    if (userError || !user) {
      return json({ error: "Sessão inválida." }, 401);
    }

    let body: Record<string, unknown>;
    try {
      const parsed = await request.json();
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return json({ error: "Pedido JSON inválido." }, 400);
      }
      body = parsed as Record<string, unknown>;
    } catch {
      return json({ error: "Pedido JSON inválido." }, 400);
    }
    const documentId = typeof body.document_id === "string" ? body.document_id.trim() : "";
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(documentId)) {
      return json({ error: "document_id inválido." }, 400);
    }

    const userId = user.id;
    async function checkDocumentAccess() {
      const { data: document, error: documentError } =
        await supabase
          .from("documents")
          .select("id,name,original_file_name,mime_type,drive_file_id,vehicle_id,driver_id,expiry_date")
          .eq("id", documentId)
          .maybeSingle();

      if (documentError) throw documentError;
      if (!document?.drive_file_id) {
        return json({ error: "Documento não autorizado ou sem ficheiro." }, 404);
      }

      // Enforce document validity server-side; an expired file must never be
      // delivered to a driver, even if they bypass the UI.
      const { data: profile, error: profileError } = await supabase
        .from("profiles")
        .select("role,status")
        .eq("id", userId)
        .maybeSingle();

      if (profileError) throw profileError;
      // A valid JWT is not enough once an account has been inactivated.
      if (profile?.status !== "Ativo") {
        return json({ error: "Conta inativa ou não autorizada." }, 403);
      }
      const isAdmin = profile.role === "admin";

      if (!isAdmin) {
        if (profile?.role !== "driver" || !document) {
          return json({ error: "Documento não autorizado." }, 403);
        }
        const { data: driver, error: driverError } = await supabase
          .from("drivers")
          .select("id,status")
          .eq("profile_id", userId)
          .maybeSingle();
        if (driverError) throw driverError;
        if (!driver || driver.status !== "Ativo") {
          return json({ error: "Motorista inativo ou não autorizado." }, 403);
        }

        // Reject inconsistent records that are simultaneously personal and
        // vehicle documents. They must be repaired by an administrator.
        if (document.driver_id && document.vehicle_id) {
          return json({ error: "Documento não autorizado." }, 403);
        }
        // A personal document must belong to the requesting driver.
        if (document.driver_id && document.driver_id !== driver.id) {
          return json({ error: "Documento não autorizado." }, 403);
        }

        if (document.vehicle_id) {
          const { data: assignments, error: assignmentError } = await supabase
            .from("vehicle_assignments")
            .select("active,active_from,active_until")
            .eq("vehicle_id", document.vehicle_id)
            .eq("driver_id", driver.id);
          if (assignmentError) throw assignmentError;
          const todayLocal = lisbonToday();
          const assigned = (assignments || []).some(item =>
            item.active !== false && Boolean(item.active_from) && item.active_from <= todayLocal && (!item.active_until || item.active_until >= todayLocal)
          );
          if (!assigned) return json({ error: "Viatura não atribuída ao motorista." }, 403);
        } else if (!document.driver_id) {
          const { data: viewer, error: viewerError } = await supabase
            .from("document_viewers")
            .select("document_id")
            .eq("document_id", document.id)
            .eq("driver_id", driver.id)
            .eq("can_view", true)
            .maybeSingle();
          if (viewerError) throw viewerError;
          if (!viewer) return json({ error: "Documento não autorizado." }, 403);
        }
        const today = lisbonToday();
        if (document.expiry_date && document.expiry_date < today) {
          return json({ error: "Documento expirado. Contacte o administrador." }, 403);
        }
      }
      return document;
    }

    const document = await checkDocumentAccess();
    if (document instanceof Response) return document;

    // The OAuth request and binary read are independent asynchronous phases.
    // Recheck the original identity, current grants and file reference before
    // starting the file request, and again before releasing any bytes.
    const revalidateDocument = async (): Promise<Response | null> => {
      const { data: { user: currentUser }, error: currentUserError } =
        await supabase.auth.getUser();
      if (currentUserError || !currentUser || currentUser.id !== userId) {
        return json({ error: "Sessão inválida." }, 401);
      }
      const latest = await checkDocumentAccess();
      if (latest instanceof Response) return latest;
      const fields = ["id", "drive_file_id", "driver_id", "vehicle_id", "expiry_date",
        "mime_type", "original_file_name", "name"] as const;
      if (fields.some(field => latest[field] !== document[field])) {
        return json({ error: "O documento foi alterado durante a consulta. Volte a abrir." }, 409);
      }
      return null;
    };

    // Use the same service account as drive-upload, so new uploads are
    // immediately readable without a second Google Apps Script integration.
    const serviceAccountJson = Deno.env.get("GOOGLE_SERVICE_ACCOUNT_JSON");
    if (!serviceAccountJson) {
      return json({ error: "Conta de serviço Google Drive não configurada." }, 503);
    }
    const serviceAccount = JSON.parse(serviceAccountJson);
    const token = await driveAccessToken(serviceAccount);
    const beforeRead = await revalidateDocument();
    if (beforeRead) return beforeRead;
    const fileId = encodeURIComponent(document.drive_file_id);
    let driveResponse: Response;
    try {
      driveResponse = await fetch(
        "https://www.googleapis.com/drive/v3/files/" + fileId + "?alt=media",
        { headers: { Authorization: "Bearer " + token } },
      );
    } catch {
      return json({ error: "Não foi possível obter o ficheiro do Google Drive." }, 502);
    }
    if (driveResponse.status !== 200 || driveResponse.headers.has("content-range")) {
      await driveResponse.body?.cancel().catch(() => {});
      return json({ error: "Não foi possível obter o ficheiro completo do Google Drive." }, 502);
    }
    const maxDocumentBytes = 12 * 1024 * 1024;
    const lengthHeader = driveResponse.headers.get("content-length");
    const declaredLength = lengthHeader === null ? null : Number(lengthHeader);
    if (declaredLength !== null && declaredLength > maxDocumentBytes) {
      await driveResponse.body?.cancel().catch(() => {});
      return json({ error: "Documento demasiado grande para visualização." }, 413);
    }
    if (!driveResponse.body) {
      return json({ error: "O Google Drive não devolveu conteúdo." }, 502);
    }
    const reader = driveResponse.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > maxDocumentBytes) {
          await reader.cancel().catch(() => {});
          return json({ error: "Documento demasiado grande para visualização." }, 413);
        }
        chunks.push(value);
      }
    } catch {
      return json({ error: "A leitura do ficheiro do Google Drive foi interrompida." }, 502);
    } finally {
      reader.releaseLock();
    }
    // Fetch may decode the stream while retaining the encoded Content-Length.
    const encoding = driveResponse.headers.get("content-encoding")?.toLowerCase();
    if ((!encoding || encoding === "identity") && declaredLength !== null && totalBytes !== declaredLength) {
      return json({ error: "O Google Drive devolveu um ficheiro incompleto." }, 502);
    }
    const bytes = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const result = { mimeType: driveResponse.headers.get("content-type") || "", fileName: "" };
    const headers = new Headers(cors);

    const allowedMimeTypes = ["application/pdf", "image/jpeg", "image/png"];
    const contentType = allowedMimeTypes.includes(document.mime_type)
      ? document.mime_type
      : allowedMimeTypes.includes(result.mimeType)
        ? result.mimeType
        : "application/octet-stream";
    const isPdf = bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d;
    const isJpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];
    const isPng = bytes.length >= 8 && pngSignature.every((byte, index) => bytes[index] === byte);
    const verifiedType = (contentType === "application/pdf" && isPdf) ||
      (contentType === "image/jpeg" && isJpeg) ||
      (contentType === "image/png" && isPng)
      ? contentType : "application/octet-stream";
    if (verifiedType === "application/octet-stream") {
      return json({ error: "Formato do documento não corresponde ao ficheiro." }, 415);
    }
    // Never release bytes using permissions or file metadata from before a remote read.
    const beforeDelivery = await revalidateDocument();
    if (beforeDelivery) return beforeDelivery;
    headers.set("content-type", verifiedType);
    headers.set("x-content-type-options", "nosniff");

    headers.set(
      "content-disposition",
      safeInlineContentDisposition(
        document.original_file_name || document.name || result.fileName || "documento"
      )
    );

    headers.set("cache-control", "private, no-store");

    return new Response(bytes, {
      status: 200,
      headers,
    });

  } catch {
    // Do not log raw upstream errors: they can contain document identifiers,
    // service-account details, or request metadata.
    console.error("Document access failed unexpectedly.");
    return json({ error: "Erro interno ao consultar o documento." }, 500);
  }
});
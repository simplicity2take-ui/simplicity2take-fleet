import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { readBoundedUploadJson, UploadRequestTooLargeError } from "./read-bounded-upload.mjs";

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
  "Access-Control-Allow-Methods": "POST, OPTIONS"
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" }
  });
}

function pemToArrayBuffer(pem: string) {
  const base64 = pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
  const binary = atob(base64);
  return Uint8Array.from(binary, char => char.charCodeAt(0)).buffer;
}

function base64Url(input: ArrayBuffer | string) {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : new Uint8Array(input);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function googleAccessToken(serviceAccount: any) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64Url(JSON.stringify({
    iss: serviceAccount.client_email,
    scope: "https://www.googleapis.com/auth/drive",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600
  }));
  const unsigned = `${header}.${claim}`;
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToArrayBuffer(serviceAccount.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned));
  const assertion = `${unsigned}.${base64Url(signature)}`;
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion
    })
  });
  if (!response.ok) throw new Error("Não foi possível obter acesso ao Google Drive.");
  const data = await response.json();
  return data.access_token;
}

async function driveRequest(token: string, url: string, init: RequestInit = {}, allowFolderConflict = false) {
  const response = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.headers || {})
    }
  });
  if (!response.ok && !(allowFolderConflict && response.status === 409)) {
    throw new Error(`Google Drive HTTP ${response.status}`);
  }
  return response;
}

function validDriveFolder(folder: unknown, name: string, parentId: string): folder is { id: string } {
  if (!folder || typeof folder !== "object") return false;
  const candidate = folder as Record<string, unknown>;
  return typeof candidate.id === "string" &&
    /^[A-Za-z0-9_-]{10,}$/.test(candidate.id) &&
    candidate.name === name &&
    candidate.mimeType === "application/vnd.google-apps.folder" &&
    Array.isArray(candidate.parents) &&
    candidate.parents.length === 1 &&
    candidate.parents[0] === parentId;
}

async function findFolder(token: string, name: string, parentId: string) {
  const safeName = name.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  const safeParent = parentId.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  const q = [
    "mimeType='application/vnd.google-apps.folder'",
    `name='${safeName}'`,
    `'${safeParent}' in parents`,
    "trashed=false"
  ].join(" and ");
  const url = "https://www.googleapis.com/drive/v3/files?" + new URLSearchParams({
    q,
    fields: "nextPageToken,incompleteSearch,files(id,name,mimeType,parents)",
    pageSize: "2"
  });
  const response = await driveRequest(token, url);
  const data = await response.json();
  // Never guess which folder is correct if the Drive list is partial,
  // ambiguous or inconsistent; stop rather than uploading in the wrong place.
  if (!data || !Array.isArray(data.files) || data.incompleteSearch ||
      data.nextPageToken || data.files.length > 1 ||
      (data.files.length === 1 && !validDriveFolder(data.files[0], name, parentId))) {
    throw new Error("Google Drive folder lookup ambiguous or invalid.");
  }
  return data.files.length === 1 ? data.files[0].id : null;
}

// Reserve a provider-generated ID before each create. A transport may replay
// a POST after Drive has committed it but before we receive its response.
// Drive rejects repeated creates with the same reserved ID (HTTP 409).
// Independent requests for the same uploadId are gated by the database reservation.
async function generateDriveFileId(token: string, requireAdmin: () => Promise<void>): Promise<string> {
  await requireAdmin();
  const response = await driveRequest(token, "https://www.googleapis.com/drive/v3/files/generateIds?count=1&space=drive&type=files");
  const data = await response.json();
  if (data?.kind !== "drive#generatedIds" || data.space !== "drive" ||
      !Array.isArray(data.ids) || data.ids.length !== 1 ||
      typeof data.ids[0] !== "string" || !/^[A-Za-z0-9_-]{10,}$/.test(data.ids[0])) {
    throw new Error("Google Drive did not provide one valid reserved identifier.");
  }
  await requireAdmin();
  return data.ids[0];
}

type FolderReservation = (parentId: string, name: string, candidateId: string | null) => Promise<string | null>;

async function ensureFolder(token: string, name: string, parentId: string, requireAdmin: () => Promise<void>,
  reserveFolder: FolderReservation, recoverOnly = false) {
  const existing = await findFolder(token, name, parentId);
  if (existing) {
    // An existing folder can establish a mapping on the normal write path.
    // Recovery does not create a mapping. Never accept replacement IDs.
    const known = await reserveFolder(parentId, name, recoverOnly ? null : existing);
    if (known !== existing && (known !== null || !recoverOnly)) {
      throw new Error("Google Drive folder differs from the reserved identifier.");
    }
    return existing;
  }
  if (recoverOnly) return null;

  // Multiple independent uploads may have seen the same empty folder list.
  // Generate a candidate but POST only the shared, database-elected ID.
  const candidateId = await generateDriveFileId(token, requireAdmin);
  const folderId = await reserveFolder(parentId, name, candidateId);
  if (!folderId || !/^[A-Za-z0-9_-]{10,}$/.test(folderId)) {
    throw new Error("Google Drive folder reservation could not be confirmed.");
  }
  await requireAdmin();
  const response = await driveRequest(token, "https://www.googleapis.com/drive/v3/files?fields=id,name,mimeType,parents&ignoreDefaultVisibility=true", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: folderId,
      name,
      mimeType: "application/vnd.google-apps.folder",
      parents: [parentId]
    })
  }, true);
  if (response.status === 409) {
    // A committed create (even the other handler's) may precede this reply.
    // Do not infer success from conflict: verify the exact ID via listing.
    await response.body?.cancel().catch(() => {});
  } else {
    const created = await response.json();
    if (!validDriveFolder(created, name, parentId) || created.id !== folderId) {
      throw new Error("Google Drive did not confirm the requested parent folder.");
    }
  }
  await requireAdmin();
  // Re-list after success OR conflict; a partial/ambiguous list fails closed.
  const confirmedId = await findFolder(token, name, parentId);
  if (confirmedId !== folderId) {
    throw new Error("Google Drive folder creation could not be verified.");
  }
  return folderId;
}

async function sha256(bytes: Uint8Array) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes))),
    byte => byte.toString(16).padStart(2, "0")).join("");
}

async function verifyStoredBytes(token: string, fileId: string, byteLength: number, checksum: string) {
  // Drive does not guarantee a checksum in every response. If absent, read
  // only this already-verified file, bounded by the validated upload length.
  try {
    const response = await fetch("https://www.googleapis.com/drive/v3/files/" +
      encodeURIComponent(fileId) + "?alt=media", {
      headers: { Authorization: "Bearer " + token }, redirect: "error",
      signal: AbortSignal.timeout(15_000)
    });
    if (response.status !== 200 || response.headers.has("content-range") || !response.body) {
      await response.body?.cancel().catch(() => {});
      return false;
    }
    const reader = response.body.getReader();
    const bytes = new Uint8Array(byteLength);
    let offset = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value.byteLength > byteLength - offset) {
          await reader.cancel().catch(() => {});
          return false;
        }
        bytes.set(value, offset);
        offset += value.byteLength;
      }
    } finally {
      reader.releaseLock();
    }
    return offset === byteLength && await sha256(bytes) === checksum;
  } catch {
    return false;
  }
}

async function verifiedUploadedFile(file: unknown, name: string, mimeType: string,
  parentId: string, byteLength: number, uploadId: string, checksum: string, token: string) {
  if (!file || typeof file !== "object") return false;
  const item = file as Record<string, unknown>;
  if (!(typeof item.id === "string" && /^[A-Za-z0-9_-]{10,}$/.test(item.id) &&
    item.name === name && item.mimeType === mimeType &&
    Array.isArray(item.parents) && item.parents.length === 1 &&
    item.parents[0] === parentId && item.size === String(byteLength) &&
    (!uploadId || (item.appProperties as Record<string, unknown> | undefined)?.s2tUploadId === uploadId))) return false;
  if (item.sha256Checksum !== undefined && item.sha256Checksum !== null) {
    return typeof item.sha256Checksum === "string" && item.sha256Checksum.toLowerCase() === checksum;
  }
  return verifyStoredBytes(token, item.id as string, byteLength, checksum);
}

async function findUploadedFile(token: string, parentId: string, uploadId: string,
  fileName: string, mimeType: string, byteLength: number, checksum: string) {
  // Private appProperties allow the same service account to locate a prior
  // upload without exposing tokens, document contents or an external view URL.
  const safeParent = parentId.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  const q = [
    `'${safeParent}' in parents`,
    `appProperties has { key='s2tUploadId' and value='${uploadId}' }`,
    "trashed=false"
  ].join(" and ");
  const url = "https://www.googleapis.com/drive/v3/files?" + new URLSearchParams({
    q,
    fields: "nextPageToken,incompleteSearch,files(id,name,mimeType,parents,size,appProperties,sha256Checksum)",
    pageSize: "2"
  });
  const response = await driveRequest(token, url);
  const result = await response.json();
  if (!result || !Array.isArray(result.files) || result.incompleteSearch ||
      result.nextPageToken || result.files.length > 1 ||
      (result.files.length === 1 && !await verifiedUploadedFile(
        result.files[0], fileName, mimeType, parentId, byteLength, uploadId, checksum, token
      ))) {
    throw new Error("Google Drive upload recovery is ambiguous or invalid.");
  }
  return result.files[0] || null;
}

function decodeBase64(base64: string) {
  const binary = atob(base64);
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

class UploadAuthorizationError extends Error {
  readonly status: number;
  constructor(message: string, status: number) { super(message); this.status = status; }
}

Deno.serve(async request => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return json({ ok: false, error: "Método não permitido." }, 405);

  try {
    const auth = request.headers.get("Authorization");
    if (!auth?.startsWith("Bearer ")) return json({ ok: false, error: "Sessão não autorizada." }, 401);

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: auth } } }
    );
    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError || !user) return json({ ok: false, error: "Sessão inválida." }, 401);

    const { data: profile, error: profileError } = await supabase.from("profiles")
      .select("role,status").eq("id", user.id).maybeSingle();
    if (profileError || profile?.role !== "admin" || profile.status !== "Ativo") {
      return json({ ok: false, error: "Conta administrativa inativa ou não autorizada." }, 403);
    }

    const userId = user.id;
    async function requireAdmin() {
      const { data: { user: current }, error } = await supabase.auth.getUser();
      if (error || !current || current.id !== userId) {
        throw new UploadAuthorizationError("Sessão inválida.", 401);
      }
      const { data: active, error: activeError } = await supabase.from("profiles")
        .select("role,status").eq("id", userId).maybeSingle();
      if (activeError || active?.role !== "admin" || active.status !== "Ativo") {
        throw new UploadAuthorizationError("Conta administrativa inativa ou não autorizada.", 403);
      }
    }

    // Enforce the limit against actual bytes, even with missing or incorrect Content-Length.
    let body: Record<string, unknown>;
    try {
      const parsed = await readBoundedUploadJson(request);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return json({ ok: false, error: "Pedido JSON inválido." }, 400);
      }
      body = parsed as Record<string, unknown>;
    } catch (error) {
      if (error instanceof UploadRequestTooLargeError) {
        return json({ ok: false, error: "Pedido demasiado grande." }, 413);
      }
      return json({ ok: false, error: "Pedido JSON inválido." }, 400);
    }
    const fileName = typeof body.fileName === "string" ? body.fileName.trim() : "";
    const mimeType = typeof body.mimeType === "string" ? body.mimeType : "";
    const base64 = typeof body.base64 === "string" ? body.base64 : "";
    const folderType = typeof body.folderType === "string" ? body.folderType : "";
    const folderName = typeof body.folderName === "string" ? body.folderName.trim() : "";
    const uploadId = typeof body.uploadId === "string" ? body.uploadId.toLowerCase() : "";
    const recoverOnly = body.recoverOnly === true;
    if (body.recoverOnly !== undefined && typeof body.recoverOnly !== "boolean") {
      return json({ ok: false, error: "Pedido de recuperação inválido." }, 400);
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(uploadId)) {
      return json({ ok: false, error: "Identificador de carregamento inválido." }, 400);
    }

    if (!fileName || !base64) return json({ ok: false, error: "Ficheiro em falta." }, 400);
    if (fileName.length > 180 || /[\x00-\x1f\x7f]/.test(fileName) || fileName.includes("/") || fileName.includes("\\")) {
      return json({ ok: false, error: "Nome do ficheiro inválido." }, 400);
    }
    if (folderName.length > 180 || /[\x00-\x1f\x7f]/.test(folderName) || folderName.includes("/") || folderName.includes("\\")) {
      return json({ ok: false, error: "Nome da pasta inválido." }, 400);
    }
    if (!["application/pdf", "image/jpeg", "image/png"].includes(mimeType)) {
      return json({ ok: false, error: "Formato não suportado." }, 400);
    }
    // A 10 MB file needs at most 13,333,336 base64 characters.
    if (base64.length > 13_333_336) return json({ ok: false, error: "Ficheiro demasiado grande." }, 413);
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64)) {
      return json({ ok: false, error: "Conteúdo do ficheiro inválido." }, 400);
    }
    if (!["drivers", "vehicles", "documents"].includes(folderType)) {
      return json({ ok: false, error: "Destino do documento inválido." }, 400);
    }
    if (folderType !== "documents" && !folderName) {
      return json({ ok: false, error: "Identificação do motorista ou da viatura em falta." }, 400);
    }

    const binary = decodeBase64(base64);
    if (binary.length > 10_000_000) {
      return json({ ok: false, error: "Ficheiro demasiado grande." }, 413);
    }
    const isPdf = binary.length >= 5 && binary[0] === 0x25 && binary[1] === 0x50 && binary[2] === 0x44 && binary[3] === 0x46 && binary[4] === 0x2d;
    const isJpeg = binary.length >= 3 && binary[0] === 0xff && binary[1] === 0xd8 && binary[2] === 0xff;
    const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];
    const isPng = binary.length >= 8 && pngSignature.every((byte, index) => binary[index] === byte);
    if (!((mimeType === "application/pdf" && isPdf) ||
      (mimeType === "image/jpeg" && isJpeg) ||
      (mimeType === "image/png" && isPng))) {
      return json({ ok: false, error: "O conteúdo não corresponde ao formato declarado." }, 400);
    }

    // Check the actual bytes, not just the filename, MIME, length or upload UUID.
    const checksum = await sha256(binary);
    await requireAdmin();
    const rootFolderId = Deno.env.get("GOOGLE_DRIVE_ROOT_FOLDER_ID");
    const serviceAccountJson = Deno.env.get("GOOGLE_SERVICE_ACCOUNT_JSON");
    if (!rootFolderId || !serviceAccountJson) {
      return json({ ok: false, error: "Integração Google Drive ainda não configurada no servidor." }, 503);
    }

    const serviceAccount = JSON.parse(serviceAccountJson);
    // Bind the operation to the exact normalized destination, filename, media
    // type and content. Only the hash (not the name, bytes or path) is stored.
    const fingerprint = await sha256(new TextEncoder().encode(JSON.stringify([
      "fleet-drive-v1", rootFolderId, folderType, folderName, fileName, mimeType,
      binary.byteLength, checksum
    ])));
    await requireAdmin();
    const {data: reservation, error: reservationError} = await supabase.rpc(
      "s2t_reserve_internal_document_upload", {
        p_upload_id: uploadId, p_fingerprint: fingerprint, p_recover_only: recoverOnly
      }
    );
    // Fail closed on missing migration, lost DB response or unrecognized state.
    // Do not call the provider unless the database authorized this exact action.
    if (reservationError) {
      return json({ ok: false, error: "Não foi possível confirmar a reserva do carregamento. Reveja a tentativa antes de repetir." }, 503);
    }
    if (reservation === "pending" || reservation === "conflict") {
      return json({ ok: false, error: "Carregamento já iniciado ou incompatível. Confirme o resultado antes de repetir." }, 409);
    }
    if (recoverOnly ? !["recover", "recover_legacy"].includes(reservation) : reservation !== "reserved") {
      return json({ ok: false, error: "Não foi possível validar a reserva do carregamento." }, 503);
    }
    await requireAdmin();
    const token = await googleAccessToken(serviceAccount);

    const reserveFolder: FolderReservation = async (parentId, name, candidateId) => {
      const folderKey = await sha256(new TextEncoder().encode(JSON.stringify(["fleet-drive-folder-v1", parentId, name])));
      await requireAdmin();
      const {data, error} = await supabase.rpc("s2t_resolve_internal_drive_folder", {
        p_folder_key: folderKey, p_candidate_id: candidateId
      });
      if (error || (data === null ? candidateId !== null :
          typeof data !== "string" || !/^[A-Za-z0-9_-]{10,}$/.test(data))) {
        throw new Error("Google Drive folder reservation could not be confirmed.");
      }
      await requireAdmin();
      return data;
    };
    const folderNames: Record<string, string> = { drivers: "Motoristas", vehicles: "Veículos", documents: "Empresa" };
    const topFolderName = folderNames[folderType];
    if (!topFolderName) return json({ ok: false, error: "Destino do documento inválido." }, 400);
    await requireAdmin();
    const topFolderId = await ensureFolder(token, topFolderName, rootFolderId, requireAdmin, reserveFolder, recoverOnly);
    if (!topFolderId) {
      return json({ ok: false, error: "Não foi possível confirmar o carregamento anterior. Contacte o administrador." }, 409);
    }
    await requireAdmin();
    const targetFolderId = folderName
      ? await ensureFolder(token, folderName, topFolderId, requireAdmin, reserveFolder, recoverOnly)
      : topFolderId;
    if (!targetFolderId) {
      return json({ ok: false, error: "Não foi possível confirmar o carregamento anterior. Contacte o administrador." }, 409);
    }
    await requireAdmin();
    {
      const recovered = await findUploadedFile(token, targetFolderId, uploadId,
        fileName, mimeType, binary.byteLength, checksum);
      await requireAdmin();
      if (recovered) {
        return json({ ok: true, fileId: recovered.id, fileName, mimeType });
      }
      if (recoverOnly) {
        // Never start another upload after a lost/ambiguous response.
        return json({ ok: false, error: "Não foi possível confirmar o carregamento anterior. Contacte o administrador." }, 409);
      }
    }

    const reservedFileId = await generateDriveFileId(token, requireAdmin);
    const metadata = {
      id: reservedFileId,
      name: fileName,
      mimeType,
      parents: [targetFolderId],
      appProperties: { s2tUploadId: uploadId }
    };
    const boundary = "s2t_" + crypto.randomUUID();
    const metadataPart = new TextEncoder().encode(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`
    );
    const endPart = new TextEncoder().encode(`\r\n--${boundary}--`);
    const payload = new Uint8Array(metadataPart.length + binary.length + endPart.length);
    payload.set(metadataPart, 0);
    payload.set(binary, metadataPart.length);
    payload.set(endPart, metadataPart.length + binary.length);

    await requireAdmin();
    const upload = await driveRequest(token, "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,parents,size,appProperties,sha256Checksum&ignoreDefaultVisibility=true", {
      method: "POST",
      headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
      body: payload
    });
    const file = await upload.json();
    if (!file || typeof file.id !== "string" || file.id !== reservedFileId) {
      console.error("Google Drive upload returned no valid file identifier.");
      return json({ ok: false, error: "O Google Drive não confirmou o identificador do documento." }, 502);
    }

    // A successful HTTP upload is not sufficient: only register the file when
    // Google confirms its exact destination, decoded byte length and SHA-256.
    if (!await verifiedUploadedFile(file, fileName, mimeType, targetFolderId,
      binary.byteLength, uploadId, checksum, token)) {
      console.error("Google Drive upload returned inconsistent file metadata.");
      return json({ ok: false, error: "O Google Drive devolveu dados inconsistentes do documento." }, 502);
    }
    await requireAdmin();
    return json({
      ok: true,
      fileId: file.id,
      fileName: file.name,
      mimeType: file.mimeType
    });
  } catch (error) {
    if (error instanceof UploadAuthorizationError) {
      return json({ ok: false, error: error.message }, error.status);
    }
    // Avoid logging upstream exceptions that could contain private document metadata.
    console.error("Drive upload failed unexpectedly.");
    return json({ ok: false, error: "Erro interno ao carregar o documento." }, 500);
  }
});

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "https://fleet.simplicity2take.com",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
  "Cache-Control": "private, no-store"
};

const COMPANY_ID = 9360; // Frota interna, tal como bolt-activity-sync e bolt-online-read.
const BOLT_TOKEN_URL = "https://oidc.bolt.eu/token";
const BOLT_API_BASE = "https://node.bolt.eu/fleet-integration-gateway-v2";

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: corsHeaders });
}
import { assertNoDuplicateExternalIdentity, assertRequiredExternalIdentities, clean, first, normalizeActiveVehicle, normalizeDriverId, normalizePlate, normalizeVehicleId, safeSyncError, statusToPortal, isBoltWriteAllowed, isActiveGlobalAdmin } from "./normalization.ts";
import { extractBoltCompanies, fetchAllBoltPages } from "./bolt-v2.ts";
import { parseCrossReference, compareCrossReference } from "./cross-platform.ts";
import { exactCatalogueIds, safeBoltProviderCode } from "./catalogue-gap.ts";

async function getBoltToken() {
  const clientId = Deno.env.get("BOLT_CLIENT_ID") || "";
  const clientSecret = Deno.env.get("BOLT_CLIENT_SECRET") || "";
  if (!clientId || !clientSecret) throw new Error("Faltam BOLT_CLIENT_ID e BOLT_CLIENT_SECRET nos Secrets do Supabase.");
  const body = new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: "client_credentials", scope: "fleet-integration:api" });
  const response = await fetch(BOLT_TOKEN_URL, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body });
  const text = await response.text();
  let data: any = {};
  try { data = JSON.parse(text); } catch {}
  if (!response.ok || !data.access_token) throw new Error("A Bolt recusou a autenticação API. Verifique as credenciais e o acesso Fleet Integration.");
  return data.access_token as string;
}
class BoltProviderFailure extends Error {
  readonly providerCode:number;
  constructor(providerCode:number) { super("Bolt provider request failed"); this.providerCode=providerCode; }
}
let lastBoltRequestAt = 0;
async function boltPost(path: string, token: string, payload?: unknown) {
  // Stay below the documented limit of 2 requests/second/API key.
  const waitMs = Math.max(0, 550 - (Date.now() - lastBoltRequestAt));
  if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
  const response = await fetch(BOLT_API_BASE + path, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) })
  });
  lastBoltRequestAt = Date.now();
  const text = await response.text();
  let data: any = {};
  try { data = JSON.parse(text); } catch { throw new Error("A Bolt devolveu uma resposta que não é JSON válido."); }
  const providerCode = safeBoltProviderCode(data?.code);
  if (providerCode !== null) throw new BoltProviderFailure(providerCode);
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new Error("A Bolt recusou a autenticação ou as permissões da integração Fleet. Verifique o acesso autorizado.");
    }
    if (response.status === 429) throw new Error("A Bolt limitou temporariamente os pedidos da integração. Tente novamente mais tarde.");
    throw new Error("A API Bolt recusou o pedido. Verifique o contrato e as permissões da integração.");
  }
  return data;
}
async function fetchBoltDrivers(token: string, companyId: number) {
  return await fetchAllBoltPages<any>(
    (offset, limit) => boltPost("/fleetIntegration/v2/getDrivers", token, { company_id: companyId, offset, limit }),
    "drivers",
  );
}
async function fetchBoltVehicles(token: string, companyId: number) {
  return await fetchAllBoltPages<any>(
    (offset, limit) => boltPost("/fleetIntegration/v2/getVehicles", token, { company_id: companyId, offset, limit }),
    "vehicles",
  );
}
function normalizeSnapshot(vehicles: any[], drivers: any[]) {
  // Stable order makes retries independent of pagination order.
  const sorted = (rows: any[]) => rows.sort((a,b) => {
    const x = JSON.stringify(a), y = JSON.stringify(b);
    return x < y ? -1 : x > y ? 1 : 0;
  });
  const value = (raw: unknown) => clean(raw).trim() || null;
  return {
    version: 1,
    vehicles: sorted(vehicles.map(vehicle => {
      const year = Number(first(vehicle, ["year", "vehicle_year"]));
      return {
        bolt_vehicle_uuid: value(normalizeVehicleId(vehicle)),
        plate: value(normalizePlate(vehicle)),
        model: value(first(vehicle, ["model", "vehicle_model"])),
        vehicle_year: Number.isSafeInteger(year) && year > 1900 ? year : null,
        vin: value(first(vehicle, ["vin", "VIN"])),
        status: statusToPortal(first(vehicle, ["state", "status"]), "Inativo")
      };
    })),
    drivers: sorted(drivers.map(driver => {
      const active = normalizeActiveVehicle(driver);
      return {
        bolt_driver_uuid: value(normalizeDriverId(driver)),
        full_name: [value(first(driver, ["first_name", "firstName"])), value(first(driver, ["last_name", "lastName"]))].filter(Boolean).join(" ") || null,
        email: value(first(driver, ["email"])),
        phone: value(first(driver, ["phone", "phone_number"])),
        status: statusToPortal(first(driver, ["state", "status"]), "Inativo"),
        bolt_partner_uuid: value(first(driver, ["partner_uuid", "partnerUuid"])),
        vehicle_bolt_id: value(normalizeVehicleId(active)),
        vehicle_plate: value(normalizePlate(active))
      };
    }))
  };
}
async function snapshotDigest(snapshot: unknown) {
  const bytes = new TextEncoder().encode(JSON.stringify(snapshot));
  if (bytes.length > 1000000) throw new Error("Snapshot exceeds safe limit");
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), b => b.toString(16).padStart(2,"0")).join("");
}
const validSyncId = (id: unknown) => typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);

export async function handleFleetSync(req: Request, previewOnly = false, reviewDiscoveryOnly = false) {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ ok: false, error: "Método não permitido." }, 405);
  let diagnosticStage = "session";
  let reconciliationRequested = false;
  try {
    const authHeader = req.headers.get("Authorization") || "";
    const userToken = authHeader.replace(/^Bearer\s+/i, "");
    if (!userToken) return json({ ok: false, error: "Sessão não encontrada." }, 401);
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const admin = createClient(supabaseUrl, serviceRoleKey);
    const { data: authData, error: authError } = await admin.auth.getUser(userToken);
    if (authError || !authData.user) return json({ ok: false, error: "Sessão inválida." }, 401);
    const { data: profile, error: profileError } = await admin
      .from("profiles")
      .select("role,status")
      .eq("id", authData.user.id)
      .maybeSingle();
    if (profileError || !isActiveGlobalAdmin(profile)) {
      return json({ ok: false, error: "Apenas um administrador ativo pode sincronizar a Bolt." }, 403);
    }

    const requestBody = await req.clone().json().catch(() => ({}));
    // Distinct endpoint; never transform the existing read-only preview into a write path.
    if(reviewDiscoveryOnly) {
      if(previewOnly || Deno.env.get("BOLT_REVIEW_DISCOVERY_ENABLED")==="false")
        return json({ok:false,code:"DRIVER_REVIEW_DISABLED"},409);
      if(!requestBody || requestBody.discover!==true || Object.keys(requestBody).length!==1)
        return json({ok:false,code:"INVALID_DRIVER_REVIEW_REQUEST"},400);
      const gate=await admin.rpc("s2t_driver_review_discovery_enabled");
      if(gate.error||gate.data!==true) return json({ok:false,code:"DRIVER_REVIEW_DISABLED"},409);
      diagnosticStage="review_provider_token";
      const token=await getBoltToken();
      const companies=extractBoltCompanies(await boltPost("/fleetIntegration/v2/getCompanies",token));
      if(companies.length!==1||companies[0].company_id!==COMPANY_ID)
        return json({ok:false,code:"DRIVER_REVIEW_WRONG_FLEET"},409);
      diagnosticStage="review_provider_drivers";
      const rows=await fetchBoltDrivers(token,COMPANY_ID);
      const ids=exactCatalogueIds(rows,normalizeDriverId,true);
      if(!ids.length) return json({ok:false,code:"DRIVER_REVIEW_EMPTY_ROSTER"},502);
      const actorId=authData.user.id;
      const session=await admin.auth.getUser(userToken);
      const current=await admin.from("profiles").select("role,status").eq("id",actorId).maybeSingle();
      if(session.error||session.data.user?.id!==actorId||current.error||!isActiveGlobalAdmin(current.data))
        return json({ok:false,code:"DRIVER_REVIEW_AUTH_CHANGED"},403);
      diagnosticStage="review_queue_rpc";
      const result=await admin.rpc("s2t_queue_driver_identity_reviews",{
        p_platform:"bolt",p_actor_id:actorId,p_roster:rows.map((d:any)=>({
          external_id:normalizeDriverId(d),
          name:[clean(first(d,["first_name","firstName"])),clean(first(d,["last_name","lastName"]))].join(" ").trim(),
          email:clean(first(d,["email"])),phone:clean(first(d,["phone","phone_number"]))
        }))
      });
      const counts=result.data;
      if(result.error||!counts||counts.rosterCount!==ids.length||
         ![counts.queuedCount,counts.unchangedCount].every(n=>Number.isSafeInteger(n)&&n>=0)||
         counts.queuedCount+counts.unchangedCount!==counts.rosterCount)
        return json({ok:false,code:"DRIVER_REVIEW_OUTCOME_UNCERTAIN"},502);
      // A retry is idempotent. Return only counts, never external identifiers or contacts.
      return json({ok:true,mode:"driver_review_discovery",source:"bolt",rosterCount:counts.rosterCount,queuedCount:counts.queuedCount,unchangedCount:counts.unchangedCount,canonicalWritesPerformed:false});
    }
    if(requestBody?.discover!==undefined) return json({ok:false,code:"DRIVER_REVIEW_SEPARATE_ENDPOINT"},400);
    const isPreview = previewOnly || requestBody?.dry_run === true;
    const identityReview = requestBody?.identity_review === true;
    const crossRequested = requestBody?.cross_platform_reference !== undefined;
    const reconciliation = requestBody?.reconciliation_preview === true || identityReview || crossRequested;
    reconciliationRequested = previewOnly && reconciliation;
    // This diagnostic is deliberately unavailable on the write-capable endpoint.
    if (reconciliation && (!previewOnly || requestBody?.confirm_write === true)) {
      return json({ok:false,code:"BOLT_RECONCILIATION_PREVIEW_ONLY",writesPerformed:false},400);
    }
    const crossReference = crossRequested ? parseCrossReference(requestBody.cross_platform_reference) : null;
    if(crossRequested && (!crossReference || identityReview || requestBody?.reconciliation_preview === true)) {
      return json({ok:false,code:"INVALID_CROSS_REFERENCE",writesPerformed:false},400);
    }
    if (!isPreview && requestBody?.pending_only === true) {
      const pending = await admin.from("s2t_internal_bolt_operations").select("sync_id,created_at").eq("state","pending").maybeSingle();
      if (pending.error) throw pending.error;
      return json({ok:true,state:pending.data ? "pending" : "none",recoveryAvailable:Deno.env.get("BOLT_SYNC_ALLOW_RECOVERY") === "true",
        ...(pending.data ? {sync_id:pending.data.sync_id,created_at:pending.data.created_at} : {})});
    }
    if (!isPreview && requestBody?.cancel_pending === true) {
      // Recovery stays separately disabled by default; no provider request.
      if (Deno.env.get("BOLT_SYNC_ALLOW_RECOVERY") !== "true" || requestBody.confirm_recovery !== true) {
        return json({ok:false,code:"BOLT_RECOVERY_DISABLED",error:"A recuperação administrativa está bloqueada."},409);
      }
      if (!validSyncId(requestBody.sync_id) ||
          !["interrupted_request","confirmed_rollback","administrative_review"].includes(requestBody.reason)) {
        return json({ok:false,code:"BOLT_RECOVERY_INVALID"},400);
      }
      const result = await admin.rpc("s2t_cancel_pending_internal_bolt_operation", {
        p_sync_id:requestBody.sync_id,p_actor_id:authData.user.id,p_reason:requestBody.reason
      });
      if (result.error || !result.data) throw new Error("Bolt recovery failed");
      return json({ok:true,sync_id:requestBody.sync_id,...result.data});
    }
    if (!isPreview && requestBody?.status_only === true) {
      if (!validSyncId(requestBody.sync_id)) return json({ok:false, code:"INVALID_SYNC_ID"},400);
      const receipt = await admin.from("s2t_internal_bolt_apply_receipts")
        .select("outcome").eq("sync_id",requestBody.sync_id).maybeSingle();
      if (receipt.error) throw receipt.error;
      if (receipt.data) return json({ok:true,sync_id:requestBody.sync_id,state:"committed",...receipt.data.outcome});
      const operation = await admin.from("s2t_internal_bolt_operations").select("state").eq("sync_id",requestBody.sync_id).maybeSingle();
      if (operation.error) throw operation.error;
      return json({ok:true,sync_id:requestBody.sync_id,state:operation.data?.state === "rejected" ? "rejected" : "unknown"});
    }
    if (!isPreview && !isBoltWriteAllowed(Deno.env.get("BOLT_SYNC_ALLOW_WRITES"), requestBody?.confirm_write)) {
      return json({ok:false,code:"BOLT_SYNC_WRITES_DISABLED",sync_id:validSyncId(requestBody?.sync_id) ? requestBody.sync_id : null,error:"A sincronização com gravações está bloqueada.",writesPerformed:false},409);
    }
    if (!isPreview && (!validSyncId(requestBody?.sync_id) || typeof requestBody?.snapshot_digest !== "string" || !/^[0-9a-f]{64}$/.test(requestBody.snapshot_digest))) {
      return json({ok:false,code:"BOLT_PREVIEW_REQUIRED",sync_id:validSyncId(requestBody?.sync_id) ? requestBody.sync_id : null,error:"É necessária uma pré-visualização válida.",writesPerformed:false},400);
    }
    diagnosticStage = "provider_token";
    const token = await getBoltToken();
    diagnosticStage = "provider_companies";
    const companiesPayload = await boltPost("/fleetIntegration/v2/getCompanies", token);
    const companies = extractBoltCompanies(companiesPayload);
    // The current Fleet database does not yet enforce tenant-scoped writes.
    // Fail closed if the Bolt key exposes more than one company; never mix fleets.
    if (companies.length !== 1) {
      return json({
        ok: false,
        error: companies.length === 0
          ? "A chave Bolt não devolveu nenhuma empresa acessível."
          : "A chave Bolt tem acesso a várias empresas. A sincronização está bloqueada até existir mapeamento e isolamento por empresa."
      }, 409);
    }
    const companyId = companies[0].company_id;
    if (companyId !== COMPANY_ID) {
      return json({ ok: false, error: "A empresa autorizada pela Bolt não corresponde à frota configurada." }, 409);
    }
    diagnosticStage = "provider_drivers";
    const boltDrivers = await fetchBoltDrivers(token, companyId);
    diagnosticStage = "provider_vehicles";
    const boltVehicles = await fetchBoltVehicles(token, companyId);
    if (!boltDrivers.length && !boltVehicles.length) {
      return json({ ok: false, error: "A Bolt devolveu motoristas e viaturas vazios. Sincronização interrompida para revisão." }, 502);
    }

    // Reconciliation is exact-ID only; fallback contacts/plates are write guards.
    if (reconciliation) {
      diagnosticStage = "catalogue_driver_ids";
      const driverIds = exactCatalogueIds(boltDrivers, normalizeDriverId, true);
      diagnosticStage = "catalogue_vehicle_ids";
      const vehicleIds = exactCatalogueIds(boltVehicles, normalizeVehicleId, true);
      diagnosticStage = "authorization_recheck";
      const actorId = authData.user.id;
      const stillAuthorized = async () => {
        const session = await admin.auth.getUser(userToken);
        if(session.error || session.data.user?.id !== actorId) return false;
        const current = await admin.from("profiles").select("role,status").eq("id",actorId).maybeSingle();
        return !current.error && isActiveGlobalAdmin(current.data);
      };
      if(!await stillAuthorized()) return json({ok:false,writesPerformed:false,error:"Sessão ou autorização alterada."},403);
      if(crossReference) {
        diagnosticStage = "cross_platform_compare";
        const {sameIds,...comparison}=compareCrossReference(crossReference,boltDrivers,boltVehicles);
        let historicalReferences=0,historicalTrips=0;
        if(sameIds.length){
          const result=await admin.rpc("s2t_preview_bolt_catalogue_gap",{
            p_driver_ids:crossReference.kind==="driver"?sameIds:[],
            p_vehicle_ids:crossReference.kind==="vehicle"?sameIds:[]
          });
          const group=result.data?.[crossReference.kind];
          if(result.error||!group||!Number.isSafeInteger(group.presentInCatalogue)||!Number.isSafeInteger(group.tripsWithPresentIdentifier))throw new Error("Historical cross reference unavailable");
          historicalReferences=group.presentInCatalogue;historicalTrips=group.tripsWithPresentIdentifier;
        }
        diagnosticStage="authorization_final";
        if(!await stillAuthorized())return json({ok:false,writesPerformed:false,error:"Sessão ou autorização alterada."},403);
        return json({ok:true,mode:"cross_platform_reference",source:"bolt",companyId,writesPerformed:false,
          comparison:{kind:crossReference.kind,...comparison,historicalReferences,historicalTrips},
          note:"Coincidência de cadastro; não confirma a atribuição histórica."});
      }
      if(identityReview) {
        diagnosticStage = "identity_review_rpc";
        const result = await admin.rpc("s2t_preview_bolt_identity_review", {
          p_drivers: boltDrivers.map((d:any)=>({
            external_id: normalizeDriverId(d),
            label: [clean(first(d,["first_name","firstName"])),clean(first(d,["last_name","lastName"]))].join(" ").trim(),
            email: clean(first(d,["email"])),phone: clean(first(d,["phone","phone_number"]))
          })),
          p_vehicles: boltVehicles.map((v:any)=>({
            external_id:normalizeVehicleId(v),label:normalizePlate(v),plate:normalizePlate(v),vin:clean(first(v,["vin","VIN"]))
          }))
        });
        if(result.error || !Array.isArray(result.data)) throw new Error("Identity review unavailable");
        diagnosticStage = "authorization_final";
        if(!await stillAuthorized()) return json({ok:false,writesPerformed:false,error:"Sessão ou autorização alterada."},403);
        return json({ok:true,mode:"identity_review",source:"bolt",companyId,writesPerformed:false,
          identities:result.data,note:"Candidatos para revisão; não confirma a atribuição histórica."});
      }
      diagnosticStage = "aggregate_rpc";
      const result = await admin.rpc("s2t_preview_bolt_catalogue_gap", {
        p_driver_ids: driverIds,
        p_vehicle_ids: vehicleIds
      });
      if(result.error || !result.data) throw new Error("Bolt reconciliation preview unavailable");
      diagnosticStage = "authorization_final";
      if(!await stillAuthorized()) return json({ok:false,writesPerformed:false,error:"Sessão ou autorização alterada."},403);
      // Counts only. No digest or sync ID: this response cannot authorize a write.
      return json({ok:true,mode:"reconciliation_preview",source:"bolt",companyId,writesPerformed:false,
        catalogueGap:result.data,note:"Presença no catálogo não confirma associação histórica. Nenhum registo alterado."});
    }

    // Validate the full response before any database writes, so duplicate source
    // identities cannot cause partial or ambiguous upserts.
    // Check the identity actually used for matching, including fallback fields,
    // before any database writes. This prevents duplicate fallback identities
    // (email/phone or registration) from reaching the upsert loops.
    // Validate each fallback channel independently. A unique UUID must not
    // hide duplicate emails, phone numbers, or registrations in other records.
    assertNoDuplicateExternalIdentity(
      boltDrivers,
      "UUID de motorista",
      (driver: any) => normalizeDriverId(driver),
    );
    assertNoDuplicateExternalIdentity(
      boltDrivers,
      "email de motorista",
      (driver: any) => clean(first(driver, ["email"])).trim().toLowerCase(),
    );
    assertNoDuplicateExternalIdentity(
      boltDrivers,
      "telefone de motorista",
      (driver: any) => clean(first(driver, ["phone", "phone_number"])).replace(/\s+/g, ""),
    );
    assertNoDuplicateExternalIdentity(
      boltVehicles,
      "UUID de viatura",
      (vehicle: any) => normalizeVehicleId(vehicle),
    );
    assertNoDuplicateExternalIdentity(
      boltVehicles,
      "matrícula de viatura",
      (vehicle: any) => normalizePlate(vehicle).replace(/[\s-]+/g, "").toUpperCase(),
    );
    assertRequiredExternalIdentities(
      boltDrivers,
      "motorista",
      (driver: any) => normalizeDriverId(driver) || clean(first(driver, ["email"])) || clean(first(driver, ["phone", "phone_number"])),
    );
    assertRequiredExternalIdentities(
      boltVehicles,
      "viatura",
      (vehicle: any) => normalizeVehicleId(vehicle) || normalizePlate(vehicle),
    );

    // Validate the provider snapshot before either preview. The normal dry-run does
    // not query Fleet business tables; the optional reconciliation reads aggregate counts.
    const snapshot = normalizeSnapshot(boltVehicles, boltDrivers);
    const digest = await snapshotDigest(snapshot);
    if (isPreview) {
      return json({
        ok: true,
        mode: "dry_run",
        source: "bolt",
        companyId,
        preview: true,
        sync_id: crypto.randomUUID(),
        snapshot_digest: digest,
        driversReceived: boltDrivers.length,
        vehiclesReceived: boltVehicles.length,
        writesPerformed: false,
        writeConfirmationAvailable: Deno.env.get("BOLT_SYNC_ALLOW_WRITES") === "true",
        note: "Os dados foram validados em memória; não foram consultados nem alterados registos do Fleet."
      });
    }

    if (digest !== requestBody.snapshot_digest) {
      return json({ok:false,code:"BOLT_SNAPSHOT_CHANGED",sync_id:validSyncId(requestBody?.sync_id) ? requestBody.sync_id : null,error:"Os dados Bolt mudaram. É necessária uma nova pré-visualização.",writesPerformed:false},409);
    }
    const reservation = await admin.rpc("s2t_begin_internal_bolt_operation", { p_sync_id:requestBody.sync_id });
    if (reservation.error) throw new Error("Bolt reservation failed");
    if (reservation.data?.state === "committed") {
      // Do not return an old receipt for a potentially different payload.
      return json({ok:false,code:"BOLT_ALREADY_COMMITTED",sync_id:requestBody.sync_id},409);
    }
    if (reservation.data?.state === "busy" || reservation.data?.state === "rejected") {
      return json({ok:false,code:"BOLT_OPERATION_BUSY",sync_id:requestBody.sync_id,writesPerformed:false},409);
    }
    if (reservation.data?.state !== "reserved") {
      return json({ok:false,code:"BOLT_OPERATION_PENDING",sync_id:requestBody.sync_id},409);
    }
    const result = await admin.rpc("s2t_apply_reserved_internal_bolt_snapshot", {
      p_sync_id: requestBody.sync_id,
      p_snapshot: snapshot
    });
    if (result.error || !result.data) throw new Error("Atomic apply failed");
    return json({ok:true,source:"bolt",sync_id:requestBody.sync_id,...result.data});

  } catch (error) {
    // Do not return or log raw provider/database exceptions; they may contain
    // internal schema details or sensitive request/response data.
    const safeError = safeSyncError(error);
    const diagnostic = reconciliationRequested ? {stage:diagnosticStage,...(error instanceof BoltProviderFailure ? {providerCode:error.providerCode}:{}),writesPerformed:false} : {};
    console.error("bolt-sync failed", { code: safeError.code, ...diagnostic });
    return json({ ok: false, ...safeError, ...diagnostic }, 500);
  }
}


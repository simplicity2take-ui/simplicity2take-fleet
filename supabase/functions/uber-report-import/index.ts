import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { isOrganizationRow, isEligibleUberDriverRow, analyzeUberStatusMatches } from "./status-import-helpers.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

function detectDelimiter(text: string): string {
  const firstLine = text.replace(/^\uFEFF/, "").split(/\r?\n/, 1)[0] || "";
  const candidates = [",", ";", "\t"];
  const countOutsideQuotes = (line: string, delimiter: string) => {
    let quoted = false, count = 0;
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '"') {
        if (quoted && line[i + 1] === '"') i++;
        else quoted = !quoted;
      } else if (line[i] === delimiter && !quoted) count++;
    }
    return count;
  };
  return candidates.sort((a, b) => countOutsideQuotes(firstLine, b) - countOutsideQuotes(firstLine, a))[0];
}
function parseCsv(text: string) {
  const source = text.replace(/^\uFEFF/, "");
  if (!source.trim()) return [];
  const delimiter = detectDelimiter(source);
  const records: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === '"') {
      if (quoted && source[i + 1] === '"') { cell += '"'; i++; }
      else quoted = !quoted;
    } else if (c === delimiter && !quoted) {
      row.push(cell); cell = "";
    } else if ((c === "\n" || c === "\r") && !quoted) {
      if (c === "\r" && source[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some(value => value.trim())) records.push(row);
      row = [];
    } else cell += c;
  }
  if (quoted) throw new Error("CSV inválido: existe um campo entre aspas que não foi fechado.");
  row.push(cell);
  if (row.some(value => value.trim())) records.push(row);
  if (!records.length) return [];
  const headers = records[0].map(value => value.trim());
  if (!headers.some(Boolean)) return [];
  return records.slice(1).map(values =>
    Object.fromEntries(headers.map((header, i) => [header, (values[i] ?? "").trim()]))
  );
}
function numberValue(v: string) {
  if (!v) return null;
  let normalized = String(v).trim().replace(/[%€$£\s]/g, "");
  if (!normalized) return null;
  const comma = normalized.lastIndexOf(",");
  const dot = normalized.lastIndexOf(".");
  if (comma >= 0 && dot >= 0) {
    if (comma > dot) normalized = normalized.replace(/\./g, "").replace(",", ".");
    else normalized = normalized.replace(/,/g, "");
  } else if (comma >= 0) {
    normalized = normalized.replace(/\./g, "").replace(",", ".");
  }
  normalized = normalized.replace(/[^0-9+\-.]/g, "");
  const n = Number(normalized);
  return normalized && Number.isFinite(n) ? n : null;
}
async function getRestRows(path: string) {
  const response = await fetch(SUPABASE_URL + "/rest/v1/" + path, {
    headers: { apikey: SERVICE_ROLE_KEY, Authorization: "Bearer " + SERVICE_ROLE_KEY }
  });
  if (!response.ok) {
    const detail = (await response.text()).replace(/\s+/g, " ").slice(0, 300);
    const label = path.split("?")[0].replace(/[^a-zA-Z0-9_./-]/g, "").slice(0, 100);
    console.error("uber-report-import getRestRows failed", { status: response.status, path: label, detail });
    throw new Error("Falha ao consultar correspondências internas (" + response.status + ") em " + label + (detail ? ": " + detail : "."));
  }
  return await response.json();
}
function localLisbonTimestamp(value: string) {
  if (!value) return null;
  const match = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/);
  if (!match) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  const [, year, month, day, hour, minute, second] = match;
  const probe = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second)));
  const zone = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Lisbon", timeZoneName: "shortOffset" })
    .formatToParts(probe).find(part => part.type === "timeZoneName")?.value || "GMT+0";
  const offset = zone.match(/GMT([+-])(\d{1,2})(?::(\d{2}))?/);
  const suffix = offset ? offset[1] + offset[2].padStart(2, "0") + ":" + (offset[3] || "00") : "+00:00";
  return year + "-" + month + "-" + day + "T" + hour + ":" + minute + ":" + second + suffix;
}
function rateValue(v: string) {
  const n = numberValue(v);
  if (n === null) return null;
  return v.includes("%") ? n / 100 : n;
}
function minutes(v: string) {
  if (!v) return null;
  const p = v.split(":").map(Number);
  if (p.some(Number.isNaN)) return null;
  if (p.length === 3) return p[0] * 24 * 60 + p[1] * 60 + p[2];
  return null;
}
async function rpc(name: string, body: unknown) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "apikey": SERVICE_ROLE_KEY, "Authorization": `Bearer ${SERVICE_ROLE_KEY}` },
    body: JSON.stringify(body)
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${name}: ${r.status} ${text}`);
  return JSON.parse(text);
}
function baseDates(periodStart: string | null, periodEnd: string | null) {
  return { period_start: periodStart || null, period_end: periodEnd || null };
}

class ImportAuthorizationError extends Error {
  readonly status: number;
  constructor(message: string, status: number) { super(message); this.status = status; }
}

Deno.serve(async (req) => {
  // Request-local metadata: never retain CSV contents, credentials or contacts in logs.
  const audit: { trace?: Record<string, unknown> } = {};
  const response = await (async () => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204 });
  if (req.method !== "POST") return new Response(JSON.stringify({ ok: false, error: "Método não permitido." }), { status: 405, headers: { "Content-Type": "application/json", Allow: "POST, OPTIONS" } });
  try {
    const auth = req.headers.get("Authorization") || "";
    if (!auth.startsWith("Bearer ")) return new Response(JSON.stringify({ error: "Não autenticado" }), { status: 401, headers: { "Content-Type": "application/json" } });
    const token = auth.slice(7);
    const me = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: SERVICE_ROLE_KEY, Authorization: `Bearer ${token}` } });
    if (!me.ok) return new Response(JSON.stringify({ error: "Sessão inválida" }), { status: 401, headers: { "Content-Type": "application/json" } });
    const authenticatedUser = await me.json();
    if (!authenticatedUser?.id) return new Response(JSON.stringify({ ok: false, error: "Sessão inválida" }), { status: 401, headers: { "Content-Type": "application/json" } });
    const profiles = await getRestRows("profiles?select=role,status&id=eq." + encodeURIComponent(authenticatedUser.id) + "&limit=2");
    if (!Array.isArray(profiles) || profiles.length !== 1 || profiles[0].role !== "admin" || profiles[0].status !== "Ativo") {
      return new Response(JSON.stringify({ ok: false, error: "Apenas um administrador ativo pode importar relatórios Uber." }), { status: 403, headers: { "Content-Type": "application/json" } });
    }

    // The import reads and normalizes data before writing with service-role authority.
    // Revalidate the original bearer and actor immediately before any write or
    // private preview response; never substitute a different authenticated actor.
    const reauthorize = async () => {
      const current = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: SERVICE_ROLE_KEY, Authorization: `Bearer ${token}` } });
      if (!current.ok || (await current.json())?.id !== authenticatedUser.id) {
        throw new ImportAuthorizationError("Sessão inválida ou alterada durante a importação.", 401);
      }
      const currentProfiles = await getRestRows("profiles?select=role,status&id=eq." + encodeURIComponent(authenticatedUser.id) + "&limit=2");
      if (!Array.isArray(currentProfiles) || currentProfiles.length !== 1 || currentProfiles[0].role !== "admin" || currentProfiles[0].status !== "Ativo") {
        throw new ImportAuthorizationError("A autorização administrativa foi revogada durante a importação.", 403);
      }
    };
    const authorizedRpc = async (name: string, body: unknown) => {
      await reauthorize();
      return await rpc(name, body);
    };

    const url = new URL(req.url);
    const requestedType = url.searchParams.get("type") || "status";
    // The frontend uses a hyphenated type for individual trip CSV previews.
    const type = requestedType === "trip-activity" ? "trip_activity" : requestedType;
    const periodStart = url.searchParams.get("period_start");
    const periodEnd = url.searchParams.get("period_end");
    const supportedTypes = ["status", "activity", "driver_time_distance", "driver_quality", "driver_payments", "trip_activity", "vehicle_performance", "vehicle_time_distance"];
    if (!supportedTypes.includes(type)) throw new Error("Tipo de relatório inválido");
    const dryRun = url.searchParams.get("dry_run");
    if (dryRun !== null && dryRun !== "true" && dryRun !== "false") throw new Error("Modo de pré-visualização inválido.");
    if (dryRun === "true" && type !== "status" && type !== "trip_activity") throw new Error("Este relatório não suporta pré-visualização; nenhum dado foi gravado.");
    const validDate = (value: string | null) => Boolean(value && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value);
    if ((periodStart || periodEnd || !["status", "trip_activity"].includes(type)) && (!validDate(periodStart) || !validDate(periodEnd) || periodStart! > periodEnd!)) {
      throw new Error("Indique um período válido para o relatório. Nenhum dado foi gravado.");
    }
    const csv = await req.text();
    if (dryRun !== "true") {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(csv));
      audit.trace = { request_id: crypto.randomUUID(), actor_id: authenticatedUser.id, platform: "uber", type,
        requested_period_start: periodStart, requested_period_end: periodEnd,
        source_sha256: Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join(""),
        started_at: new Date().toISOString(), coverage_verified: false, source_scope: "uploaded_csv_completeness_unverified" };
      console.info(JSON.stringify({ event: "platform_report_import_started", ...audit.trace }));
    }
    const rows = parseCsv(csv);
    if (audit.trace) audit.trace.received_rows = rows.length;
    if (!rows.length) throw new Error("CSV vazio ou sem linhas de dados.");
    const headers = new Set(Object.keys(rows[0] || {}));
    const requireAnyHeader = (names: string[], description: string) => {
      if (!names.some(name => headers.has(name))) {
        throw new Error(`Este CSV não parece ser um relatório de ${description}. Colunas esperadas: ${names.join(" ou ")}.`);
      }
    };
    if (type === "status" || type === "activity" || type === "driver_time_distance" || type === "driver_quality" || type === "driver_payments" || type === "trip_activity") {
      requireAnyHeader(["UUID do motorista"], "motoristas");
    } else if (type === "vehicle_performance") {
      requireAnyHeader(["UUID do veículo", "Número da matrícula do veículo"], "desempenho de viaturas");
    } else if (type === "vehicle_time_distance") {
      requireAnyHeader(["UUID do veículo", "Matrícula do veículo"], "tempo e distância de viaturas");
    } else {
      throw new Error("Tipo de relatório inválido");
    }

    if (type === "trip_activity") {
      const requiredTripHeaders = ["UUID da viagem", "UUID do motorista", "Estado da viagem"];
      const missingTripHeaders = requiredTripHeaders.filter(name => !headers.has(name));
      if (missingTripHeaders.length) throw new Error("CSV de viagens incompleto. Colunas em falta: " + missingTripHeaders.join(", ") + ".");
      const driverRows = await getRestRows("drivers?select=id,uber_driver_uuid,full_name&limit=1000");
      const vehicleRows = await getRestRows("vehicles?select=id,uber_vehicle_uuid,plate&limit=1000");
      const driversByUuid = new Map(driverRows.filter((item: any) => item.uber_driver_uuid).map((item: any) => [item.uber_driver_uuid, item.id]));
      const normalizePersonName = (value: string) => String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().replace(/\s+/g, " ").toLocaleLowerCase("pt-PT");
      const driverIdsByName = new Map<string, string[]>();
      for (const driver of driverRows as any[]) {
        const normalizedName = normalizePersonName(driver.full_name || "");
        if (!normalizedName) continue;
        const ids = driverIdsByName.get(normalizedName) || [];
        ids.push(driver.id);
        driverIdsByName.set(normalizedName, ids);
      }
      const vehiclesByUuid = new Map(vehicleRows.filter((item: any) => item.uber_vehicle_uuid).map((item: any) => [item.uber_vehicle_uuid, item.id]));
      const vehiclesByPlate = new Map(vehicleRows.filter((item: any) => item.plate).map((item: any) => [String(item.plate).replace(/[^A-Z0-9]/gi, "").toUpperCase(), item.id]));
      const importObservedAt = new Date().toISOString();
      const normalized = rows.map(r => {
        const tripId = (r["UUID da viagem"] || "").trim();
        const driverUuid = (r["UUID do motorista"] || "").trim();
        const driverName = ((r["Nome próprio do motorista"] || "") + " " + (r["Apelido do motorista"] || "")).trim();
        const nameMatches = driverIdsByName.get(normalizePersonName(driverName)) || [];
        const matchedDriverId = driversByUuid.get(driverUuid) || (nameMatches.length === 1 ? nameMatches[0] : null);
        const vehicleUuid = (r["UUID do veículo"] || "").trim();
        const plate = (r["Matrícula"] || "").trim();
        const status = (r["Estado da viagem"] || "").trim().toLowerCase();
        const requestedAt = localLisbonTimestamp(r["Hora do pedido de viagem"] || "");
        const arrivedAt = localLisbonTimestamp(r["Hora de chegada da viagem"] || "");
        const completed = status === "completed";
        const record = {
          platform: "uber",
          source_trip_id: tripId,
          driver_id: matchedDriverId,
          vehicle_id: vehiclesByUuid.get(vehicleUuid) || vehiclesByPlate.get(plate.replace(/[^A-Z0-9]/gi, "").toUpperCase()) || null,
          platform_driver_uuid: driverUuid || null,
          platform_vehicle_uuid: vehicleUuid || null,
          vehicle_plate: plate || null,
          order_status: status || null,
          accepted_at: null,
          pickup_at: null,
          dropoff_at: completed ? arrivedAt : null,
          finished_at: completed ? arrivedAt : null,
          ride_distance_km: numberValue(r["Distância da viagem"] || ""),
          observed_at: arrivedAt || requestedAt || importObservedAt
        };
        // Include source facts used for matching even if they are not persisted.
        // A single report must not choose a driver, vehicle or service time
        // depending on the order of contradictory rows.
        const signature = JSON.stringify([record, normalizePersonName(driverName), requestedAt, arrivedAt]);
        return { record, signature };
      }).filter(r => r.record.source_trip_id);
      if (!normalized.length) throw new Error("O CSV não contém UUIDs de viagem válidos.");
      const uniqueByReference = new Map<string, (typeof normalized)[number]>();
      const conflictingReferences = new Set<string>();
      for (const row of normalized) {
        const reference = row.record.source_trip_id;
        const previous = uniqueByReference.get(reference);
        if (!previous) uniqueByReference.set(reference, row);
        else if (previous.signature !== row.signature) conflictingReferences.add(reference);
      }
      if (conflictingReferences.size) {
        throw new Error("Importação bloqueada: " + conflictingReferences.size +
          " referência(s) de viagem repetida(s) com dados contraditórios. Reveja o CSV; nenhum dado foi guardado.");
      }
      const uniqueTrips = Array.from(uniqueByReference.values(), row => row.record);
      const duplicateRowsInCsv = normalized.length - uniqueTrips.length;
      const linkedDrivers = uniqueTrips.filter((r: any) => r.driver_id).length;
      const linkedVehicles = uniqueTrips.filter((r: any) => r.vehicle_id).length;
      const tripIds = uniqueTrips.map((r: any) => String(r.source_trip_id));
      const validUuidTripIds = tripIds.filter((id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id));
      // Query existing trip IDs in small batches to avoid excessively long PostgREST URLs.
      const existingRows: any[] = [];
      for (let i = 0; i < validUuidTripIds.length; i += 50) {
        const batch = validUuidTripIds.slice(i, i + 50);
        const batchRows = await getRestRows("platform_trip_records?select=source_trip_id,driver_id,vehicle_id,platform_driver_uuid,platform_vehicle_uuid,vehicle_plate&platform=eq.uber&source_trip_id=in.(" + batch.join(",") + ")&limit=1000");
        existingRows.push(...batchRows);
      }
      // The write RPC remains authoritative: the preview can only detect
      // conflicts in the snapshot read here, not later concurrent changes.
      const existingById = new Map(existingRows.map(row => [String(row.source_trip_id), row]));
      const identity = (value: unknown) => value == null ? "" : String(value).trim();
      const plateIdentity = (value: unknown) => identity(value).toUpperCase().replace(/[^A-Z0-9]/g, "");
      const contradicts = (left: string, right: string) => !!left && !!right && left !== right;
      const historicalConflicts = uniqueTrips.filter(row => {
        const existing = existingById.get(row.source_trip_id);
        if (!existing) return false;
        return ["driver_id", "vehicle_id", "platform_driver_uuid", "platform_vehicle_uuid"].some(
          field => contradicts(identity(existing[field]), identity(row[field as keyof typeof row]))
        ) || contradicts(plateIdentity(existing.vehicle_plate), plateIdentity(row.vehicle_plate));
      }).length;
      if (historicalConflicts) {
        await reauthorize();
        throw new Error("Importação bloqueada: " + historicalConflicts +
          " referência(s) Uber com atribuição histórica contraditória. Reveja o relatório; nenhum dado foi guardado.");
      }
      const existingIds = new Set(existingRows.map(row => String(row.source_trip_id)));
      const alreadyImported = uniqueTrips.filter((row: any) => existingIds.has(String(row.source_trip_id))).length;
      const newTrips = uniqueTrips.length - alreadyImported;
      const unlinkedDrivers = uniqueTrips.length - linkedDrivers;
      const unlinkedVehicles = uniqueTrips.length - linkedVehicles;
      const preview = {
        totalRows: rows.length,
        validTrips: normalized.length,
        uniqueTrips: uniqueTrips.length,
        duplicateRowsInCsv,
        alreadyImported,
        newTrips,
        linkedDrivers,
        unlinkedDrivers,
        linkedVehicles,
        unlinkedVehicles,
        completedTrips: uniqueTrips.filter((row: any) => row.order_status === "completed").length
      };
      if (url.searchParams.get("dry_run") === "true") {
        await reauthorize();
        return new Response(JSON.stringify({ ok: true, type, dry_run: true, result: preview }), {
          headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
        });
      }
      await reauthorize();
      const response = await fetch(SUPABASE_URL + "/rest/v1/rpc/s2t_import_uber_trips", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: SERVICE_ROLE_KEY,
          Authorization: "Bearer " + SERVICE_ROLE_KEY
        },
        body: JSON.stringify({ p_trips: uniqueTrips })
      });
      const responseText = await response.text();
      if (!response.ok) {
        if (responseText.includes("UBER_TRIP_IDENTITY_CONFLICT")) {
          throw new Error("Importação bloqueada: referência Uber com atribuição histórica contraditória. Reveja o relatório; nenhum dado foi guardado.");
        }
        throw new Error("Falha ao guardar viagens Uber (" + response.status + ").");
      }
      return new Response(JSON.stringify({
        ok: true, type, rows: uniqueTrips.length,
        result: { saved: uniqueTrips.length, skipped: rows.length - uniqueTrips.length, linkedDrivers, linkedVehicles, duplicateRowsInCsv, alreadyImported, newTrips }
      }), { headers: { "Content-Type": "application/json" } });
    }

    if (type === "status") {
      const organizationRowsSkipped = rows.filter(isOrganizationRow).length;
      const driverRows = rows.filter((r: any) => !isOrganizationRow(r));
      if (url.searchParams.get("dry_run") === "true") {
        const eligibleRows = driverRows.filter(isEligibleUberDriverRow);
        const skippedRows = driverRows.length - eligibleRows.length;
        const existingDrivers = await getRestRows("drivers?select=id,email,phone,uber_driver_uuid&limit=1000");
        const matchAnalysis = analyzeUberStatusMatches(eligibleRows, existingDrivers as any[]);
        const { matchedExisting, wouldCreate, ambiguousMatches, duplicateUuidRows } = matchAnalysis;
        await reauthorize();
        return new Response(JSON.stringify({
          ok: true, type, dry_run: true, rows: rows.length,
          result: {
            totalRows: rows.length,
            organizationRowsSkipped,
            eligibleRows: eligibleRows.length,
            matchedExisting,
            wouldCreate,
            skippedRows,
            ambiguousMatches,
            duplicateUuidRows
          }
        }), { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
      }
      // Enforce the same safety checks on the server, not only in the UI.
      // Authenticated clients must not be able to bypass the preview/confirmation guard.
      const eligibleForImport = driverRows.filter(isEligibleUberDriverRow);
      const existingForImport = await getRestRows("drivers?select=id,email,phone,uber_driver_uuid&limit=1000");
      const importMatchAnalysis = analyzeUberStatusMatches(eligibleForImport, existingForImport as any[]);
      const importDuplicateUuidRows = importMatchAnalysis.duplicateUuidRows;
      const importAmbiguousMatches = importMatchAnalysis.ambiguousMatches;
      if (importAmbiguousMatches > 0 || importDuplicateUuidRows > 0) {
        throw new Error("Importação bloqueada no servidor: " + importAmbiguousMatches +
          " correspondências ambíguas e " + importDuplicateUuidRows +
          " linhas com UUID repetido. Reveja o CSV e corrija os conflitos antes de voltar a tentar.");
      }
      // Send only rows that passed the exact same eligibility checks as the preview.
      // Non-active Uber states remain untouched in Fleet and are counted as skipped.
      const normalized = eligibleForImport.map(r => ({
        uber_driver_uuid: String(r["UUID do motorista"] || "").trim(),
        status: String(r["Estado"] || "").trim().toUpperCase(),
        realtime_status: r["Tempo real"],
        full_name: r["Nome do motorista"],
        email: r["E-mail do motorista"],
        phone: r["Telemóvel"],
        last_online_at: r["Última vez online"],
        observed_at: new Date().toISOString(),
        raw: r
      }));
      const result = await authorizedRpc("sync_uber_driver_status", { p_rows: normalized });
      return new Response(JSON.stringify({
        ok: true, type, rows: eligibleForImport.length,
        result: {
          ...(result || {}),
          organizationRowsSkipped,
          eligibleRows: eligibleForImport.length,
          skippedRows: driverRows.length - eligibleForImport.length
        }
      }), { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
    }

    if (type === "activity") {
      const normalized = rows.map(r => ({
        uber_driver_uuid: r["UUID do motorista"],
        driver_name: [r["Nome próprio do motorista"], r["Apelido do motorista"]].filter(Boolean).join(" "),
        completed_trips: numberValue(r["Viagens concluídas"]),
        online_duration_minutes: minutes(r["Tempo online (dias: horas: minutos)"]),
        trip_duration_minutes: minutes(r["Tempo em viagem (dias: horas: minutos)"]),
        ...baseDates(periodStart, periodEnd),
        raw: r
      }));
      const result = await authorizedRpc("sync_uber_driver_activity", { p_rows: normalized });
      return new Response(JSON.stringify({ ok: true, type, rows: rows.length, result }), { headers: { "Content-Type": "application/json" } });
    }

    if (type === "vehicle_performance") {
      const normalized = rows.map(r => ({
        uber_vehicle_uuid: r["UUID do veículo"],
        plate: r["Número da matrícula do veículo"],
        total_earnings: numberValue(r["Rendimentos totais"]),
        earnings_per_hour: numberValue(r["Rendimentos/hora"]),
        cash_received: numberValue(r["Dinheiro recebido"]),
        trips_per_hour: numberValue(r["Viagens/hora"]),
        online_hours: numberValue(r["Horas online"]),
        trip_hours: numberValue(r["Horas em viagem"]),
        work_hours: numberValue(r["Horas de trabalho"]),
        total_trips: numberValue(r["Total Trips"]),
        acceptance_rate: rateValue(r["Acceptance Rate"]),
        cancellation_rate: rateValue(r["Taxa de cancelamento"]),
        accepted_trips: numberValue(r["Viagens aceites (excluindo radar de viagem ou semelhante)"]),
        rejected_trips: numberValue(r["Viagens rejeitadas"]),
        cancelled_trips: numberValue(r["Viagens Canceladas"]),
        failed_trips: numberValue(r["Falha nas viagens"]),
        total_trip_assignments: numberValue(r["Total de Atribuições de Viagens"]),
        ...baseDates(periodStart, periodEnd),
        raw: r
      }));
      const result = await authorizedRpc("sync_uber_vehicle_performance", { p_rows: normalized });
      return new Response(JSON.stringify({ ok: true, type, rows: rows.length, result }), { headers: { "Content-Type": "application/json" } });
    }

    if (type === "vehicle_time_distance") {
      const normalized = rows.map(r => ({
        uber_vehicle_uuid: r["UUID do veículo"],
        plate: r["Matrícula do veículo"],
        opening_minutes: minutes(r["Hora de abertura"]),
        route_minutes: minutes(r["Tempo em rota"]),
        trip_minutes: minutes(r["Tempo em viagem"]),
        unavailable_minutes: minutes(r["Tempo indisponível"]),
        free_distance_km: numberValue(r["Distância livre"]),
        route_distance_km: numberValue(r["Distância em rota"]),
        trip_distance_km: numberValue(r["Distância em viagem"]),
        unavailable_distance_km: numberValue(r["Distância indisponível"]),
        ...baseDates(periodStart, periodEnd),
        raw: r
      }));
      const result = await authorizedRpc("sync_uber_vehicle_time_distance", { p_rows: normalized });
      return new Response(JSON.stringify({ ok: true, type, rows: rows.length, result }), { headers: { "Content-Type": "application/json" } });
    }

    if (type === "driver_time_distance") {
      const normalized = rows.map(r => ({
        uber_driver_uuid: r["UUID do motorista"],
        driver_name: [r["Nome próprio do motorista"], r["Apelido do motorista"]].filter(Boolean).join(" "),
        opening_minutes: minutes(r["Hora de abertura"]),
        route_minutes: minutes(r["Tempo em rota"]),
        trip_minutes: minutes(r["Tempo em viagem"]),
        unavailable_minutes: minutes(r["Tempo indisponível"]),
        free_distance_km: numberValue(r["Distância livre"]),
        route_distance_km: numberValue(r["Distância em rota"]),
        trip_distance_km: numberValue(r["Distância em viagem"]),
        unavailable_distance_km: numberValue(r["Distância indisponível"]),
        ...baseDates(periodStart, periodEnd),
        raw: r
      }));
      const result = await authorizedRpc("sync_uber_driver_time_distance", { p_rows: normalized });
      return new Response(JSON.stringify({ ok: true, type, rows: rows.length, result }), { headers: { "Content-Type": "application/json" } });
    }

    if (type === "driver_quality") {
      const normalized = rows.map(r => ({
        uber_driver_uuid: r["UUID do motorista"],
        driver_name: [r["Nome próprio do motorista"], r["Apelido do motorista"]].filter(Boolean).join(" "),
        completed_trips: numberValue(r["Viagens concluídas"]),
        acceptance_rate: rateValue(r["Taxa de aceitação"]),
        cancellation_rate: rateValue(r["Taxa de cancelamento"]),
        completion_rate: rateValue(r["Taxa de conclusão"]),
        rating_last_4_weeks: numberValue(r["Classificações do motorista (últimas 4 semanas)"]),
        rating_last_500_trips: numberValue(r["Classificações do motorista (500 viagens anteriores)"]),
        current_acceptance_rate: rateValue(r["Taxa de aceitação atual do motorista, tal como apresentada na aplicação para motoristas"]),
        current_cancellation_rate: rateValue(r["Taxa de cancelamento atual do motorista, tal como apresentada na aplicação para motoristas"]),
        accepted_trips: numberValue(r["Viagens aceites (excluindo radar de viagem ou semelhante)"]),
        rejected_trips: numberValue(r["Viagens rejeitadas"]),
        cancelled_trips: numberValue(r["Viagens Canceladas"]),
        driver_cancelled_trips: numberValue(r["Viagens canceladas por motoristas responsáveis"]),
        failed_trips: numberValue(r["Falha nas viagens"]),
        total_trip_assignments: numberValue(r["Total de Atribuições de Viagens"]),
        ...baseDates(periodStart, periodEnd),
        raw: r
      }));
      const result = await authorizedRpc("sync_uber_driver_quality", { p_rows: normalized });
      return new Response(JSON.stringify({ ok: true, type, rows: rows.length, result }), { headers: { "Content-Type": "application/json" } });
    }

    if (type === "driver_payments") {
      const normalized = rows.map(r => ({
        uber_driver_uuid: r["UUID do motorista"],
        driver_name: [r["Nome próprio do motorista"], r["Apelido do motorista"]].filter(Boolean).join(" "),
        paid_to_you: numberValue(r["Pago a si"]),
        earnings: numberValue(r["Pago a si : Os seus rendimentos"]),
        cash_received: numberValue(r["Pago a si : Saldo da viagem : Pagamentos : Dinheiro recebido"]),
        fare: numberValue(r["Pago a si : Os seus rendimentos : Tarifa"]),
        taxes: numberValue(r["Pago a si : Os seus rendimentos : Impostos"]),
        service_fee: numberValue(r["Pago a si : Os seus rendimentos : Taxa de serviço"] || r["Pago a si:Os seus rendimentos:Taxa de serviço"] || ""),
        tolls: numberValue(r["Pago a si : Saldo da viagem : Reembolsos : Portagem"] || r["Pago a si:Saldo da viagem:Reembolsos:Portagem"] || ""),
        tips: numberValue(r["Pago a si : Os seus rendimentos : Gratificação"] || r["Pago a si:Os seus rendimentos:Gratificação"] || ""),
        adjustments: numberValue(r["Pago a si : Os seus rendimentos : Outros rendimentos : Ajustes após a viagem"] || r["Pago a si:Os seus rendimentos:Outros rendimentos:Ajustes após a viagem"] || ""),
        ...baseDates(periodStart, periodEnd),
        raw: r
      }));
      const result = await authorizedRpc("sync_uber_driver_payments", { p_rows: normalized });
      return new Response(JSON.stringify({ ok: true, type, rows: rows.length, result }), { headers: { "Content-Type": "application/json" } });
    }

    throw new Error("Tipo de relatório inválido");
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: e instanceof Error ? e.message : String(e) }), { status: e instanceof ImportAuthorizationError ? e.status : 400, headers: { "Content-Type": "application/json" } });
  }
  })();
  if (audit.trace) {
    let outcome: any = null;
    try { outcome = await response.clone().json(); } catch {}
    const succeeded = response.ok && outcome?.ok === true;
    // A successful write and a declared period do not prove complete platform coverage.
    console.info(JSON.stringify({ event: succeeded ? "platform_report_import_succeeded" : "platform_report_import_failed",
      ...audit.trace, finished_at: new Date().toISOString(), http_status: response.status,
      response_rows: Number.isSafeInteger(outcome?.rows) ? outcome.rows : null,
      coverage_verified: false }));
  }
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", "*");
  headers.set("Access-Control-Allow-Headers", "authorization, x-client-info, apikey, content-type");
  headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  headers.set("Access-Control-Max-Age", "86400");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
});
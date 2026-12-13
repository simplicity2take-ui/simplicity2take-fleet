let documentBlobCache = new Map();
let closeDocumentPreview = null;

const state = {
  sessionUserId: null,
  sessionGeneration: 0,
  profile: null,
  backendReady: false,
  activeView: "dashboard",
  nativeShiftAvailable: false,
  editing: null,
  smartPreview: null,
  requestedVehicleId: null,
  requestedDriverId: null,
  documentContext: "company",
  users: [],
  drivers: [],
  vehicles: [],
  documents: [],
  recruitmentConfig: {
    requirements: [
      "Carta de condução válida",
      "Certificado TVDE recomendado",
      "Disponibilidade para horários flexíveis",
      "Boa apresentação e comunicação"
    ],
    faqs: [
      { q: "Como posso trabalhar na Simplicity2Take?", a: "Pode iniciar a candidatura aqui. O S2T AI Recruiter recolhe os seus dados, documentos e envia o resumo para análise." },
      { q: "Quais são os requisitos?", a: "Carta de condução válida, documentação de identificação, disponibilidade e, preferencialmente, certificado TVDE." },
      { q: "Preciso de certificado TVDE?", a: "É recomendado. Se ainda não tiver, indique isso na candidatura para o Administrador avaliar o caso." },
      { q: "Como obtenho o certificado TVDE?", a: "Deve fazer formação certificada TVDE numa entidade reconhecida e submeter o pedido junto das entidades competentes." },
      { q: "Posso trabalhar em part-time?", a: "Sim. Indique a sua disponibilidade e preferência de horário." },
      { q: "Posso utilizar o meu próprio veículo?", a: "Pode indicar essa intenção. O veículo terá de cumprir os requisitos legais e documentais." },
      { q: "Como funciona o processo de seleção?", a: "A candidatura é analisada pelo Administrador, que valida documentos, disponibilidade e requisitos." },
      { q: "Quais os documentos necessários?", a: "Carta de condução, certificado TVDE se existir, identificação e outros documentos pedidos pelo Administrador." }
    ]
  },
  applications: [],
  recruiterSession: null,
  activityEvents: [],
  activityPeriodDays: 7,
  activityWeek: "current",
  tripRecords: [],
  tripHistoryTruncated: false,
  uberTripCount: 0,
  cartrackVehicles: [],
  cartrackSnapshots: []
};

const SUPABASE_URL = "https://lmutpimlokagjwngqanx.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_8NuXQQp9sef-eTwGMItD0Q_GyD1GBVS";
const supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
});

const documentTypes = [
  "DUA",
  "Seguro",
  "Carta Verde",
  "IPO",
  "Licença TVDE",
  "Carta de Condução",
  "Cartão de Cidadão",
  "Contrato",
  "Outros"
];
const vehicleDocumentTypes = ["DUA", "Carta Verde", "Inspeção (INSP)", "Condições Particulares", "Licença TVDE", "Outros"];

const navByRole = {
  admin: [["dashboard", "Dashboard", "DB"], ["vehicles", "Veículos", "VE"], ["drivers", "Motoristas", "MO"], ["activity", "Utilização", "UT"], ["documents", "Documentos da Empresa", "DO"], ["applications", "Candidaturas", "AI"], ["alerts", "Alertas", "AL"], ["settings", "Configurações", "CO"]],
  driver: [["shift", "O meu turno", "TU"], ["vehicles", "Meus Veículos", "VE"], ["documents", "Meus Documentos", "DO"], ["account", "Minha Conta", "EU"]]
};

const $ = selector => document.querySelector(selector);
const selectors = {
  loginScreen: $("#loginScreen"),
  loginForm: $("#loginForm"),
  loginIdentifier: $("#loginIdentifier"),
  loginPassword: $("#loginPassword"),
  loginOptions: $("#loginOptions"),
  recruitmentScreen: $("#recruitmentScreen"),
  recruiterChatLog: $("#recruiterChatLog"),
  recruiterForm: $("#recruiterForm"),
  recruiterInput: $("#recruiterInput"),
  candidateDocuments: $("#candidateDocuments"),
  publicRequirements: $("#publicRequirements"),
  appShell: $("#appShell"),
  sideNav: $("#sideNav"),
  content: $("#content"),
  sessionRole: $("#sessionRole"),
  sessionName: $("#sessionName"),
  pageTitle: $("#pageTitle"),
  modal: $("#entityModal"),
  form: $("#entityForm"),
  modalTitle: $("#modalTitle"),
  modalFields: $("#modalFields"),
  toast: $("#toast")
};

const nativeShiftPortal = window.NativeShiftPortal.create({client:supabaseClient,getUser:currentUser,escapeHtml,visible:()=>state.activeView==='shift'||state.activeView==='activity',changed:()=>{if(state.profile && (state.activeView==='shift'||state.activeView==='activity'))renderApp();}});
const tripConferencePortal = window.TripConferencePortal.create({
  client:supabaseClient,getUser:()=>state.profile,escapeHtml,
  today:()=>localDay(Date.now()),getCartrack:()=>state.cartrackVehicles||[],
  getRange:day=>/^\d{4}-\d{2}-\d{2}$/.test(day||'')&&day<=localDay(Date.now())&&localDay(reportMidnight(day))===day?{start:reportMidnight(day),end:reportMidnight(reportDayShift(day,1))}:null,
  changed:()=>{if(state.profile?.role==='admin'&&state.activeView==='activity')renderActivity();}
});
async function loadNativeShiftAccess() {
  const userId=state.sessionUserId;
  state.nativeShiftAvailable=false;
  if(!userId || state.profile?.role!=='driver')return;
  try{
    const {data,error}=await supabaseClient.rpc('fleet_shift_access');
    if(state.sessionUserId!==userId)return;
    state.nativeShiftAvailable=!error&&(data?.can_start===true||data?.has_open_shift===true);
  }catch{if(state.sessionUserId===userId)state.nativeShiftAvailable=false;}
}
function renderNativeShift(){selectors.pageTitle.textContent='O meu turno';selectors.content.innerHTML=nativeShiftPortal.render();}

function currentUser() {
  if (state.profile) {
    return {
      id: state.profile.id,
      role: state.profile.role,
      name: state.profile.full_name || state.profile.name || state.profile.email,
      email: state.profile.email || "",
      phone: state.profile.phone || "",
      driverId: state.profile.driver_id || state.drivers.find(driver => driver.profileId === state.profile.id)?.id || ""
    };
  }
  return state.users.find(user => user.id === state.sessionUserId);
}

function valueOf(row, ...keys) {
  for (const key of keys) if (row?.[key] !== undefined && row?.[key] !== null) return row[key];
  return "";
}

async function loadPlatformTripRecords(maxRows = 5000) {
  const rows = [];
  while (rows.length <= maxRows) {
    const end = Math.min(rows.length + 500, maxRows + 1) - 1;
    const result = await supabaseClient.from("platform_trip_records").select("*")
      .in("platform", ["bolt", "uber"])
      .order("observed_at", { ascending: false }).order("id", { ascending: false })
      .range(rows.length, end);
    if (result.error) return { data: null, error: result.error };
    if (!result.data?.length) break;
    rows.push(...result.data);
  }
  return { data: rows.slice(0, maxRows), hasMore: rows.length > maxRows, error: null };
}

async function loadBackendData() {
  const generation = state.sessionGeneration;
  const [driversResult, vehiclesResult, assignmentsResult, documentsResult, applicationsResult, applicationDocumentsResult, applicationMessagesResult, activityResult, tripsResult, cartrackVehiclesResult, cartrackSnapshotsResult, uberTripCountResult] = await Promise.all([
    supabaseClient.from("drivers").select("*"),
    supabaseClient.from("vehicles").select("*"),
    supabaseClient.from("vehicle_assignments").select("*"),
    supabaseClient.rpc("s2t_list_internal_documents"),
    supabaseClient.from("applications").select("*").order("created_at", { ascending: false }),
    supabaseClient.from("application_documents").select("*"),
    supabaseClient.from("application_messages").select("*").order("created_at", { ascending: true }),
    supabaseClient.from("platform_activity_events").select("*").eq("platform", "bolt").order("observed_at", { ascending: false }).limit(5000),
    loadPlatformTripRecords(),
    supabaseClient.from("cartrack_vehicles").select("*",{count:"exact"}).order("registration"),
    supabaseClient.from("cartrack_vehicle_snapshots").select("*",{count:"exact"}).order("observed_at", { ascending: false }).limit(5000),
    supabaseClient.from("platform_trip_records").select("id", { count: "exact", head: true }).eq("platform", "uber")
  ]);

  if (generation !== state.sessionGeneration) throw new Error("A sessão mudou durante a atualização dos dados.");
  const firstError = [driversResult, vehiclesResult, assignmentsResult, documentsResult, applicationsResult, applicationDocumentsResult, applicationMessagesResult, activityResult, tripsResult, cartrackVehiclesResult, cartrackSnapshotsResult, uberTripCountResult].find(result => result.error)?.error;
  if (firstError) throw firstError;
  if (!Array.isArray(documentsResult.data) || documentsResult.data.some(row =>
      !row || !Array.isArray(row.viewer_driver_ids) || !Number.isSafeInteger(row.edit_revision) || row.edit_revision < 1)) {
    throw new Error("Não foi possível confirmar os documentos e as permissões na mesma versão.");
  }

  state.uberTripCount = uberTripCountResult.count ?? 0;
  const assignments = assignmentsResult.data || [];
  state.drivers = (driversResult.data || []).map(row => ({
    id: row.id,
    profileId: valueOf(row, "profile_id", "user_id"),
    name: valueOf(row, "full_name", "name"),
    email: valueOf(row, "email"),
    phone: valueOf(row, "phone"),
    status: valueOf(row, "status") || "Ativo",
    boltDriverUuid: valueOf(row, "bolt_driver_uuid"),
    boltPartnerUuid: valueOf(row, "bolt_partner_uuid"),
    boltLastSyncedAt: valueOf(row, "bolt_last_synced_at"),
    uberDriverUuid: valueOf(row, "uber_driver_uuid"),
    uberStatus: valueOf(row, "uber_status"),
    uberRealtimeStatus: valueOf(row, "uber_realtime_status"),
    uberLastOnlineAt: valueOf(row, "uber_last_online_at"),
    uberLastSyncedAt: valueOf(row, "uber_last_synced_at"),
    raw: row
  }));
  state.vehicles = (vehiclesResult.data || []).map(row => ({
    id: row.id,
    plate: valueOf(row, "plate", "registration_plate", "license_plate"),
    brand: valueOf(row, "brand", "make"),
    model: valueOf(row, "model"),
    year: valueOf(row, "vehicle_year", "year"),
    vin: valueOf(row, "vin"),
    qrToken: valueOf(row, "qr_token", "qrToken"),
    status: valueOf(row, "status") || "Ativo",
    boltVehicleUuid: valueOf(row, "bolt_vehicle_uuid"),
    boltLastSyncedAt: valueOf(row, "bolt_last_synced_at"),
    uberVehicleUuid: valueOf(row, "uber_vehicle_uuid"),
    uberVehicleEncryptedUuid: valueOf(row, "uber_vehicle_encrypted_uuid"),
    uberLastSyncedAt: valueOf(row, "uber_last_synced_at"),
    assignments: assignments.filter(item => item.vehicle_id === row.id),
    get driverIds() {
      const today = localDay(Date.now());
      const allowMissingStart = state.profile?.role === "admin";
      return this.assignments.filter(item => assignmentIsActive(item, today, allowMissingStart)).map(item => item.driver_id);
    },
    raw: row
  }));
  state.documents = (documentsResult.data || []).map(row => ({
    id: row.id,
    name: valueOf(row, "name", "title", "file_name"),
    type: valueOf(row, "document_type", "type") || "Outros",
    number: valueOf(row, "document_number", "number"),
    policyNumber: valueOf(row, "policy_number"),
    issueDate: valueOf(row, "issue_date"),
    expiryDate: valueOf(row, "expiry_date"),
    observations: valueOf(row, "observations", "notes"),
    fileName: valueOf(row, "original_file_name", "file_name", "name"),
    fileType: valueOf(row, "mime_type", "file_type"),
    editRevision: row.edit_revision,
    driveFileId: valueOf(row, "drive_file_id", "google_drive_file_id"),
    driveUrl: valueOf(row, "drive_web_view_link", "drive_url", "web_view_link", "file_url"),
    vehicleId: valueOf(row, "vehicle_id"),
    driverId: valueOf(row, "driver_id"),
    viewerDriverIds: row.viewer_driver_ids,
    raw: row
  }));
  state.activityEvents = (activityResult.data || []).map(row => ({
    id: row.id, driverId: row.driver_id, vehicleId: row.vehicle_id,
    driverUuid: row.platform_driver_uuid, vehicleUuid: row.platform_vehicle_uuid,
    status: row.status, observedAt: row.observed_at, eventKey: row.event_key
  }));
  state.cartrackRosterComplete = Array.isArray(cartrackVehiclesResult.data) && cartrackVehiclesResult.count === cartrackVehiclesResult.data.length;
  state.cartrackVehicles = (cartrackVehiclesResult.data || []).map(row => ({
    registration: row.registration,
    vehicleId: row.vehicle_id,
    odometerKm: CartrackOdometer.current(row),
    speedKmh: row.speed_kmh,
    ignition: row.ignition,
    idling: row.idling,
    eventTs: CartrackOdometer.currentEventTime(row, ShiftMileage.timestamp),
    lastSyncedAt: row.last_synced_at
  }));
  state.cartrackSnapshotsTruncated = cartrackSnapshotsResult.count !== (cartrackSnapshotsResult.data || []).length;
  state.cartrackSnapshots = (cartrackSnapshotsResult.data || []).map(row => ({
    registration: row.registration,
    vehicleId: row.vehicle_id,
    observedAt: row.observed_at,
    eventTs: row.raw?.event_ts,
    odometerKm: CartrackOdometer.snapshot(row),
    speedKmh: row.speed_kmh,
    ignition: row.ignition,
    idling: row.idling
  }));
  state.vehicleOdometerHistory = state.profile?.role === "admin"
    ? indexVehicleOdometerHistory(cartrackSnapshotsResult.data || [])
    : new Map();
  state.tripHistoryTruncated = tripsResult.hasMore === true;
  state.tripRecords = (tripsResult.data || []).map(row => ({
    id: row.id, platform: row.platform || "bolt", sourceTripId: row.source_trip_id, driverId: row.driver_id, vehicleId: row.vehicle_id,
    driverUuid: row.platform_driver_uuid, vehicleUuid: row.platform_vehicle_uuid, plate: row.vehicle_plate,
    status: row.order_status, acceptedAt: row.accepted_at, pickupAt: row.pickup_at,
    dropoffAt: row.dropoff_at, finishedAt: row.finished_at, distance: row.ride_distance_km, observedAt: row.observed_at
  }));
  const applicationDocuments = applicationDocumentsResult.data || [];
  const applicationMessages = applicationMessagesResult.data || [];
  state.applications = (applicationsResult.data || []).map(row => ({
    id: row.id,
    candidate: {
      name: valueOf(row, "candidate_name", "full_name", "name"),
      phone: valueOf(row, "candidate_phone", "phone"),
      email: valueOf(row, "candidate_email", "email"),
      tvdeCertificate: valueOf(row, "tvde_certificate"),
      drivingLicense: valueOf(row, "driving_license"),
      tvdeExperience: valueOf(row, "tvde_experience"),
      availability: valueOf(row, "availability"),
      schedulePreference: valueOf(row, "schedule_preference")
    },
    documents: applicationDocuments.filter(doc => doc.application_id === row.id).map(doc => ({
      name: doc.original_file_name || "Documento",
      url: doc.drive_web_view_link || "",
      mimeType: doc.mime_type || ""
    })),
    status: valueOf(row, "status") || "Nova",
    summary: valueOf(row, "ai_summary", "summary") || "Candidatura recebida.",
    conversation: applicationMessages.filter(message => message.application_id === row.id).map(message => ({
      role: message.sender_role === "candidate" ? "candidate" : message.sender_role === "admin" ? "admin" : "assistant",
      text: message.message
    })),
    raw: row
  }));
  state.backendReady = true;
}

function assignmentIsActive(assignment, today, allowMissingStart) {
  // Administrative editing retains legacy rows for review; driver access does not.
  if (!allowMissingStart && assignment.active === false) return false;
  const started = assignment.active_from ? assignment.active_from <= today : allowMissingStart;
  return started &&
    (assignment.active_until == null || assignment.active_until >= today);
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, match => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" })[match]);
}

function safeExternalUrl(value) {
  try {
    const url = new URL(String(value ?? ""));
    const trustedHosts = new Set(["drive.google.com", "docs.google.com"]);
    return url.protocol === "https:" && trustedHosts.has(url.hostname.toLowerCase()) ? url.href : "";
  } catch {
    return "";
  }
}

function makeId(prefix) {
  return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
}

function driverName(id) {
  return state.drivers.find(driver => driver.id === id)?.name || "Sem motorista";
}

function vehicleName(id) {
  const vehicle = state.vehicles.find(item => item.id === id);
  return vehicle ? `${vehicle.plate} · ${vehicle.brand} ${vehicle.model}` : "Sem veículo";
}

function vehicleQrUrl(vehicle) {
  const token = valueOf(vehicle, "qrToken", "qr_token") || vehicle.id;
  return `https://fleet.simplicity2take.com/?vehicle=${encodeURIComponent(token)}&mode=driver`;
}

function requestedVehicleToken() {
  return new URLSearchParams(window.location.search).get("vehicle")?.trim() || "";
}

function isVehicleQrMode() {
  return new URLSearchParams(window.location.search).get("mode") === "driver" && Boolean(requestedVehicleToken());
}

async function openRequestedVehicle() {
  state.requestedVehicleId = null;
  const token = requestedVehicleToken();
  if (!token) return;
  if(currentUser().role==='driver'&&state.nativeShiftAvailable){state.activeView='shift';await nativeShiftPortal.lookup(token);return;}
  const vehicle = state.vehicles.find(item =>
    String(item.qrToken || "").toLowerCase() === token.toLowerCase() ||
    String(item.id) === token
  );
  if (!vehicle) { showToast("QR de viatura não reconhecido."); return; }
  const user = currentUser();
  if (user.role === "driver" && !vehicle.driverIds.includes(user.driverId)) {
    showToast("Esta viatura não está atribuída à sua conta.");
    return;
  }
  state.requestedVehicleId = vehicle.id;
  state.activeView = "vehicles";
  showToast(`Viatura ${vehicle.plate} reconhecida. A carregar os dados autorizados.`);
}

function showVehicleQr(vehicleId) {
  const vehicle = state.vehicles.find(item => item.id === vehicleId);
  if (!vehicle) return;
  const modal = $("#qrModal");
  const target = $("#qrCode");
  target.innerHTML = "";
  $("#qrTitle").textContent = `QR · ${vehicle.plate}`;
  $("#qrCaption").textContent = `QR permanente de ${vehicle.plate}. O endereço fica associado à viatura, independentemente do motorista.`;
  new QRCode(target, { text: vehicleQrUrl(vehicle), width: 240, height: 240, correctLevel: QRCode.CorrectLevel.M });
  modal.showModal();
}

function companyDocuments() {
  return state.documents.filter(doc => !doc.driverId && !doc.vehicleId);
}

function driverDocuments() {
  const user = currentUser();
  if (user?.role !== "driver" || !user.driverId) return [];
  const driver = state.drivers.find(item => item.id === user.driverId);
  if (!driver || (driver.raw ? driver.raw.status : driver.status) !== "Ativo") return [];
  if (state.profile && (state.profile.status !== "Ativo" || driver.profileId !== state.profile.id)) return [];

  const assignedVehicleIds = new Set(driverVehicles().map(vehicle => vehicle.id));
  const now = new Date();
  return state.documents.filter(doc => {
    if (doc.expiryDate && !(daysUntil(doc.expiryDate, now) >= 0)) return false;
    if (doc.vehicleId) return !doc.driverId && assignedVehicleIds.has(doc.vehicleId);
    if (doc.driverId) return doc.driverId === driver.id;
    return (doc.viewerDriverIds || []).includes(driver.id);
  });
}

function driverVehicles() {
  const driverId = currentUser().driverId;
  return state.vehicles.filter(vehicle => vehicle.driverIds.includes(driverId));
}

function daysUntil(date, now = new Date()) {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || "");
  if (!parts) return NaN;
  const year = Number(parts[1]), month = Number(parts[2]), day = Number(parts[3]);
  const expiry = new Date(Date.UTC(year, month - 1, day));
  if (expiry.getUTCFullYear() !== year || expiry.getUTCMonth() !== month - 1 || expiry.getUTCDate() !== day) return NaN;
  const today = Date.parse(localDay(now) + "T00:00:00Z");
  return (expiry.getTime() - today) / 86400000;
}

function alertLevel(doc) {
  if (!doc.expiryDate) return "Sem validade";
  const days = daysUntil(doc.expiryDate);
  if (!Number.isFinite(days)) return "Sem validade";
  if (days < 0) return "Expirado";
  if (days <= 3) return "3 dias";
  if (days <= 7) return "7 dias";
  if (days <= 15) return "15 dias";
  if (days <= 30) return "30 dias";
  return "OK";
}

function visibleDocuments() {
  const user = currentUser();
  if (user.role === "admin") return state.documents;
  return driverDocuments();
}

function showToast(message) {
  selectors.toast.textContent = message;
  selectors.toast.classList.add("visible");
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => selectors.toast.classList.remove("visible"), 2600);
}

const recruiterFields = [
  ["name", "nome"],
  ["phone", "telemóvel"],
  ["email", "email"],
  ["tvdeCertificate", "certificado TVDE (Sim/Não)"],
  ["drivingLicense", "carta de condução (Sim/Não)"],
  ["tvdeExperience", "experiência em TVDE"],
  ["availability", "disponibilidade"],
  ["schedulePreference", "preferência de horário"]
];

function openRecruitment() {
  selectors.loginScreen.classList.add("hidden");
  selectors.appShell.classList.add("hidden");
  selectors.recruitmentScreen.classList.remove("hidden");
  startRecruiterSession();
}

function closeRecruitment() {
  // Clear candidate contact details, conversation and selected file objects when leaving the public application flow.
  state.recruiterSession = {
    candidate: {},
    documents: [],
    files: [],
    conversation: [],
    submitted: false
  };
  if (selectors.candidateDocuments) selectors.candidateDocuments.value = "";
  if (selectors.recruiterInput) selectors.recruiterInput.value = "";
  if (selectors.recruiterChatLog) selectors.recruiterChatLog.replaceChildren();
  selectors.recruitmentScreen.classList.add("hidden");
  selectors.loginScreen.classList.remove("hidden");
}

function startRecruiterSession() {
  state.recruiterSession = {
    candidate: {},
    documents: [],
    files: [],
    conversation: [],
    submitted: false
  };
  selectors.publicRequirements.innerHTML = state.recruitmentConfig.requirements.map(item => `<span class="tag">${escapeHtml(item)}</span>`).join("");
  addRecruiterMessage("assistant", "Olá. Sou o S2T AI Recruiter. Vou explicar o processo, responder a perguntas e recolher os dados necessários para a candidatura.");
  addRecruiterMessage("assistant", `Processo: candidatura, validação de requisitos, análise de documentos e contacto pelo Administrador. Para começar, indique o seu ${nextRecruiterField()?.[1]}.`);
}

function addRecruiterMessage(role, text) {
  state.recruiterSession.conversation.push({ role, text });
  renderRecruiterChat();
}

function renderRecruiterChat() {
  selectors.recruiterChatLog.innerHTML = state.recruiterSession.conversation.map(message => `
    <div class="chat-message ${message.role}">
      <strong>${message.role === "assistant" ? "S2T AI Recruiter" : "Candidato"}</strong>
      <p>${escapeHtml(message.text)}</p>
    </div>
  `).join("");
  selectors.recruiterChatLog.scrollTop = selectors.recruiterChatLog.scrollHeight;
}

function nextRecruiterField() {
  return recruiterFields.find(([key]) => !state.recruiterSession.candidate[key]);
}

async function answerRecruiter(input) {
  const text = input.trim();
  if (!text || state.recruiterSession.submitted) return;
  addRecruiterMessage("candidate", text);

  const faq = findRecruiterFaq(text);
  if (faq) {
    addRecruiterMessage("assistant", faq.a);
    const missing = nextRecruiterField();
    if (missing) addRecruiterMessage("assistant", `Para continuar a candidatura, indique o seu ${missing[1]}.`);
    return;
  }

  if (text.toLowerCase() === "confirmar") {
    await submitRecruiterApplication();
    return;
  }

  const missing = nextRecruiterField();
  if (missing) {
    state.recruiterSession.candidate[missing[0]] = text;
  }

  const next = nextRecruiterField();
  if (next) {
    addRecruiterMessage("assistant", `Obrigado. Indique agora: ${next[1]}.`);
    return;
  }

  if (!state.recruiterSession.documents.length) {
    addRecruiterMessage("assistant", "Dados recolhidos. Envie agora os documentos disponíveis em PDF, JPG, JPEG ou PNG. Depois escreva Confirmar.");
    return;
  }

  addRecruiterMessage("assistant", recruiterSummaryText() + "\n\nSe estiver correto, escreva Confirmar.");
}

function findRecruiterFaq(text) {
  const normalized = normalizeText(text);
  return state.recruitmentConfig.faqs.find(item => {
    const question = normalizeText(item.q);
    return question.includes(normalized) || normalized.includes(question.split(" ").slice(0, 4).join(" "));
  });
}

function normalizeText(text) {
  return text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\w\s]/g, "").trim();
}

function recruiterSummaryText() {
  const c = state.recruiterSession.candidate;
  return `Resumo da candidatura:
Nome: ${c.name}
Telemóvel: ${c.phone}
Email: ${c.email}
Certificado TVDE: ${c.tvdeCertificate}
Carta de Condução: ${c.drivingLicense}
Experiência TVDE: ${c.tvdeExperience}
Disponibilidade: ${c.availability}
Preferência de horário: ${c.schedulePreference}
Documentos: ${state.recruiterSession.documents.join(", ") || "sem documentos enviados"}`;
}

async function submitRecruiterApplication() {
  const missing = nextRecruiterField();
  if (missing) {
    addRecruiterMessage("assistant", `Ainda falta indicar: ${missing[1]}.`);
    return;
  }

  const files = state.recruiterSession.files || [];
  if (files.length > 3) {
    addRecruiterMessage("assistant", "Pode enviar no máximo 3 documentos.");
    return;
  }
  for (const file of files) {
    if (!["application/pdf", "image/jpeg", "image/png"].includes(file.type)) {
      addRecruiterMessage("assistant", "Só são permitidos documentos PDF, JPG ou PNG.");
      return;
    }
    if (file.size > 4 * 1024 * 1024) {
      addRecruiterMessage("assistant", "Cada documento deve ter no máximo 4 MB.");
      return;
    }
  }

  addRecruiterMessage("assistant", "A submeter a candidatura e a guardar os documentos em segurança…");
  try {
    const uploadedFiles = await Promise.all(files.map(async file => ({
      fileName: file.name,
      mimeType: file.type,
      base64: await fileToBase64(file)
    })));
    const conversation = state.recruiterSession.conversation.slice(0, -1);
    const { data, error } = await supabaseClient.functions.invoke("public-application-submit", {
      body: {
        candidate: { ...state.recruiterSession.candidate },
        files: uploadedFiles,
        conversation
      }
    });
    if (error) throw error;
    if (!data?.ok || !data?.applicationId) {
      throw new Error(data?.error || "Não foi possível confirmar a candidatura.");
    }

    const application = {
      id: data.applicationId,
      candidate: { ...state.recruiterSession.candidate },
      documents: Array.isArray(data.documents) && data.documents.length ? data.documents : files.map(file => file.name),
      status: "Nova",
      summary: recruiterSummaryText().replace(/\n/g, " · "),
      conversation
    };
    state.applications.unshift(application);
    state.recruiterSession.submitted = true;
    addRecruiterMessage("assistant", "Candidatura submetida com sucesso. Os dados e documentos foram guardados para análise pelo Administrador.");
  } catch (error) {
    console.error("Erro ao submeter candidatura:", error);
    addRecruiterMessage("assistant", error?.message || "Não foi possível submeter a candidatura. Os dados continuam nesta sessão; tente novamente.");
  }
}

function renderLogin() {
  selectors.loginOptions.innerHTML = "";
}

async function login(identifier, password) {
  const submitButton = selectors.loginForm.querySelector('button[type="submit"]');
  submitButton.disabled = true;
  submitButton.textContent = "A entrar…";
  try {
    const value = identifier.trim();
    let data;
    let error;

    if (value.includes("@")) {
      ({ data, error } = await supabaseClient.auth.signInWithPassword({
        email: value.toLowerCase(),
        password
      }));
    } else {
      const response = await supabaseClient.functions.invoke("driver-login", {
        body: { phone: value, password }
      });
      if (response.error) throw response.error;
      const result = response.data;
      if (!result?.access_token || !result?.refresh_token) {
        throw new Error(result?.error || "Sessão inválida.");
      }
      const sessionResult = await supabaseClient.auth.setSession({
        access_token: result.access_token,
        refresh_token: result.refresh_token
      });
      data = sessionResult.data;
      error = sessionResult.error;
    }

    if (error || !data?.user) throw error || new Error("Sessão inválida.");
    await startAuthenticatedSession(data.user);
  } catch (error) {
    console.error(error);
    showToast("Email/telemóvel ou palavra-passe inválidos.");
  } finally {
    submitButton.disabled = false;
    submitButton.textContent = "Entrar";
  }
}

async function startAuthenticatedSession(user) {
  resetDocumentSession();
  const generation = state.sessionGeneration;
  state.openingSessionUserId = user.id;
  const { data: profile, error } = await supabaseClient.from("profiles").select("*").eq("id", user.id).single();
  if (generation !== state.sessionGeneration) return;
  state.openingSessionUserId = null;
  if (error || !profile) {
    await supabaseClient.auth.signOut();
    throw error || new Error("Perfil não encontrado.");
  }
  if (isVehicleQrMode() && profile.role !== "driver") {
    await supabaseClient.auth.signOut({ scope: "local" });
    throw new Error("Este QR é exclusivo para acesso de motorista.");
  }
  if (profile.status !== "Ativo") {
    await supabaseClient.auth.signOut();
    throw new Error("Conta inativa.");
  }
  state.profile = { ...profile, email: profile.email || user.email };
  state.sessionUserId = user.id;
  await loadBackendData();
  if (generation !== state.sessionGeneration) return;
  await loadNativeShiftAccess();
  if (generation !== state.sessionGeneration) return;
  state.activeView = profile.role === "admin" ? "dashboard" : state.nativeShiftAvailable ? "shift" : "vehicles";
  if(profile.role==='driver'&&state.nativeShiftAvailable)await nativeShiftPortal.load();
  if (generation !== state.sessionGeneration) return;
  await openRequestedVehicle();
  if (generation !== state.sessionGeneration) return;
  selectors.loginScreen.classList.add("hidden");
  selectors.appShell.classList.remove("hidden");
  renderApp();
}

async function logout() {
  clearPortalSession();
  await supabaseClient.auth.signOut();
}

function clearPortalSession() {
  resetDocumentSession();
  state.openingSessionUserId = null;
  state.backendReady = false;
  state.vehicleSearch = "";
  state.sessionUserId = null;
  state.profile = null;
  window.FleetManualOdometer?.clear();
  nativeShiftPortal.clear();
  tripConferencePortal.clear();
  state.nativeShiftAvailable = false;
  state.boltOnlineRead = null;
  state.shiftMileage = null;
  state.shiftRegister = null;
  state.shiftRegisterDay = null;
  state.shiftRegisterFilter = null;
  state.uberRideHistory = null;
  state.uberRideDay = null;
  state.uberRideFilter = null;
  state.boltRideHistory = null;
  state.boltRideDay = null;
  state.boltRideFilter = null;
  state.boltConfigCheck = null;
  state.boltConfigSuffix = "";
  state.cartrackIgnitionHistory = null;
  state.cartrackIgnitionPlate = "";
  state.cartrackIgnitionDay = "";
  state.requestedVehicleId = null;
  state.requestedDriverId = null;
  state.drivers = [];
  state.vehicles = [];
  state.documents = [];
  state.applications = [];
  state.activityEvents = [];
  state.tripRecords = [];
  state.tripHistoryTruncated = false;
  state.uberTripCount = 0;
  state.cartrackVehicles = [];
  state.cartrackSnapshots = [];
  state.cartrackSnapshotsTruncated = false;
  selectors.appShell.classList.add("hidden");
  selectors.content.innerHTML = "";
  const qrModal = document.querySelector("#qrModal");
  if (qrModal) {
    qrModal.close();
    qrModal.querySelector("#qrCode").replaceChildren();
    qrModal.querySelector("#qrTitle").textContent = "QR da viatura";
    qrModal.querySelector("#qrCaption").textContent = "";
  }
  selectors.loginScreen.classList.remove("hidden");
  selectors.loginPassword.value = "";
}

function renderApp() {
  const user = currentUser();
  selectors.sessionRole.textContent = user.role === "admin" ? "Administrador" : "Motorista";
  selectors.sessionName.textContent = user.name;
  renderNav();
  const vehicleSearch = user.role === "admin" && state.activeView === "vehicles";
  const search = document.querySelector("#globalSearch");
  const action = document.querySelector("#headerAction");
  if (search) {
    search.placeholder = "Pesquisar";
    search.setAttribute("aria-label", search.placeholder);
    search.value = vehicleSearch ? state.vehicleSearch || "" : "";
    search.hidden = !vehicleSearch;
    search.parentElement.hidden = !vehicleSearch;
  }
  if (action) {
    action.textContent = vehicleSearch ? "Procurar" : "Alterar palavra-passe";
    if (vehicleSearch) { delete action.dataset.open; action.dataset.searchVehicles = "true"; }
    else { delete action.dataset.searchVehicles; action.dataset.open = "password"; }
  }
  renderContent();
}

function renderNav() {
  const user = currentUser();
  selectors.sideNav.innerHTML = navByRole[user.role].filter(([view])=>view!=='shift'||state.nativeShiftAvailable).map(([view, label, icon]) => `
    <button class="nav-item ${state.activeView === view ? "active" : ""}" type="button" data-view="${view}">
      <span class="nav-icon">${icon}</span>
      <span>${label}</span>
    </button>
  `).join("");
}

function setView(view) {
  if(view==='shift'&&!state.nativeShiftAvailable)return;
  const allowed = navByRole[currentUser().role].some(item => item[0] === view);
  if (!allowed) return;
  state.activeView = view;
  renderApp();
  if(view==='shift'||view==='activity')void nativeShiftPortal.load();
  if(view==='activity'&&currentUser().role==='admin')void tripConferencePortal.ensureLoaded();
}

function renderContent() {
  const views = {
    shift: renderNativeShift,
    dashboard: renderDashboard,
    vehicles: renderVehicles,
    drivers: renderDrivers,
    documents: renderDocuments,
    applications: renderApplications,
    alerts: renderAlerts,
    settings: renderSettings,
    activity: renderActivity,
    account: renderAccount
  };
  views[state.activeView]();
}

function maintenanceCartrackReading(vehicle) {
  const plate = normalizePlateSearch(vehicle.plate);
  const roster = state.cartrackVehicles || [];
  const matches = plate && roster.some(row => normalizePlateSearch(row.registration) === plate);
  const historical = plate && state.cartrackSnapshots?.some(row => normalizePlateSearch(row.registration) === plate);
  if (!matches && !historical && plate && state.cartrackRosterComplete &&
      roster.every(row => normalizePlateSearch(row.registration))) return null;
  const unavailable = {label:'Associação ou leitura CarTrack por confirmar'};
  if (!matches || typeof vehicleOdometerDetails !== "function" || typeof CartrackOdometer === "undefined") return unavailable;
  const details = vehicleOdometerDetails(vehicle);
  const at = details.reading?.at;
  const now = Date.now();
  return Number.isFinite(at) && !cartrackTimestampIsStale(at,now) && localDay(at) === localDay(now)
    ? {...details, expiresAt:cartrackReadingExpiresAt(at)} : unavailable;
}

function renderDashboard() {
  selectors.pageTitle.textContent = "Dashboard";

  const companyDocs = companyDocuments();
  const vehicleDocs = state.documents.filter(doc => Boolean(doc.vehicleId));
  const driverDocs = state.documents.filter(doc => Boolean(doc.driverId));

  const expiring = state.documents.filter(doc => ["30 dias", "15 dias", "7 dias", "3 dias"].includes(alertLevel(doc)));
  const expired = state.documents.filter(doc => alertLevel(doc) === "Expirado");
  const missingExpiry = state.documents.filter(doc => alertLevel(doc) === "Sem validade");

  const max = Math.max(
    state.drivers.length,
    state.vehicles.length,
    companyDocs.length,
    vehicleDocs.length,
    driverDocs.length,
    expiring.length,
    expired.length,
    missingExpiry.length,
    1
  );

  selectors.content.innerHTML = `
    <section class="status-strip">
      ${metric("Total de motoristas", state.drivers.length)}
      ${metric("Total de veículos", state.vehicles.length)}
      ${metric("Documentos da empresa", companyDocs.length)}
      ${metric("Documentos das viaturas", vehicleDocs.length)}
      ${metric("Documentos dos motoristas", driverDocs.length)}
      ${metric("A expirar", expiring.length)}
      ${metric("Expirados", expired.length)}
      ${metric("Sem validade", missingExpiry.length)}
    </section>

    <section class="content-grid">
      <article class="panel">
        <div class="panel-heading">
          <h2>Resumo documental</h2>
          <span class="tag active">Atualizado</span>
        </div>
        <div class="bar-chart">
          ${bar("Empresa", companyDocs.length, max)}
          ${bar("Viaturas", vehicleDocs.length, max)}
          ${bar("Motoristas", driverDocs.length, max)}
          ${bar("A expirar", expiring.length, max)}
          ${bar("Expirados", expired.length, max)}
          ${bar("Sem validade", missingExpiry.length, max)}
        </div>
      </article>

      <article class="panel">
        <div class="panel-heading">
          <h2>S2T SmartDocs</h2>
          <span class="tag">IA preparada</span>
        </div>
        <p class="section-copy">
          Carrega um PDF ou imagem e o sistema tenta identificar automaticamente
          o tipo e a validade. A informação é sempre confirmada pelo Administrador.
        </p>
        <div class="row-actions">
          <button class="primary-button" type="button" data-open="document">Carregar documento da empresa</button>
          <button class="secondary-button" type="button" data-view="alerts">Ver alertas</button>
        </div>
      </article>
    </section>
  `;
  if (state.profile?.role === "admin" && state.profile.status === "Ativo" && window.FleetMaintenance) {
    const adminId = state.profile.id;
    window.FleetMaintenance.showCalendarAlerts(selectors.content, supabaseClient, state.vehicles,
      () => state.activeView === "dashboard" && state.profile?.id === adminId &&
        state.profile.role === "admin" && state.profile.status === "Ativo", maintenanceCartrackReading);
  }
}

function metric(label, value) {
  return `<article class="metric-card"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong><small>Simplicity2Take Fleet</small></article>`;
}

function bar(label, value, max) {
  const safeValue = Number.isFinite(Number(value)) ? Number(value) : 0;
  const safeMax = Number.isFinite(Number(max)) && Number(max) > 0 ? Number(max) : 1;
  const width = Math.max(8, Math.min(100, (safeValue / safeMax) * 100));
  return `<div class="bar-row"><span>${escapeHtml(label)}</span><div class="bar-track"><div class="bar-fill" style="width:${width}%"></div></div><strong>${safeValue}</strong></div>`;
}

function vehicleDocumentCategory(type) {
  if (type === "Seguro") return "Condições Particulares";
  if (type === "IPO") return "Inspeção (INSP)";
  return type;
}

function vehicleDocumentSlot(vehicle, type, label, doc) {
  const admin = currentUser().role === "admin";
  const upload = admin ? `<button class="mini-button" type="button" data-open-vehicle-doc="${escapeHtml(vehicle.id)}" data-doc-type="${escapeHtml(type)}">+ Documento</button>` : "";
  if (!doc) return `<div class="vehicle-document-slot missing"><div><strong>${escapeHtml(label)}</strong><small>Não carregado</small></div>${upload}</div>`;
  const level = alertLevel(doc);
  const cls = level === "Expirado" ? "inactive" : level === "OK" ? "active" : level === "Sem validade" ? "" : "expiring";
  return `<div class="vehicle-document-slot">
    <div><strong>${escapeHtml(label)}</strong><small>${escapeHtml(doc.name)}</small><small>Validade: ${escapeHtml(doc.expiryDate || "Não indicada")}</small></div>
    <div class="vehicle-document-slot-actions"><span class="tag ${cls}">${escapeHtml(level)}</span>
      <button class="mini-button" type="button" data-open-doc="${escapeHtml(doc.id)}">Ver</button>
      ${admin ? `<button class="danger-button" type="button" data-delete-document="${escapeHtml(doc.id)}">Eliminar</button>${upload}` : ""}
    </div></div>`;
}

function vehicleDocumentsPanel(vehicle, compact = false) {
  const docs = visibleDocuments().filter(doc => doc.vehicleId === vehicle.id);
  const legacy = docs.filter(doc => !vehicleDocumentTypes.includes(vehicleDocumentCategory(doc.type)));
  return `<div class="vehicle-documents-panel ${compact ? "compact" : ""}">
    <div class="panel-heading"><div><h3>Documentos da viatura</h3><p class="section-copy">Tudo fica associado a esta viatura.</p></div>
    ${currentUser().role === "admin" ? `<button class="mini-button" type="button" data-open-vehicle-doc="${escapeHtml(vehicle.id)}">+ Documento</button>` : ""}</div>
    <div class="vehicle-document-slots">${vehicleDocumentTypes.map(type => {
      const matches = docs.filter(doc => vehicleDocumentCategory(doc.type) === type);
      return matches.length ? matches.map(doc => vehicleDocumentSlot(vehicle, type, type, doc)).join("") : vehicleDocumentSlot(vehicle, type, type);
    }).join("")}
    ${legacy.map(doc => vehicleDocumentSlot(vehicle, "Outros", doc.type || "Documento anterior", doc)).join("")}</div></div>`;
}

function normalizePlateSearch(value) {
  return String(value || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function searchVehicles() {
  if (currentUser().role !== "admin" || state.activeView !== "vehicles") return;
  state.vehicleSearch = document.querySelector("#globalSearch")?.value || "";
  renderContent();
}

function renderVehicles() {
  const admin = currentUser().role === "admin";
  const vehicles = admin ? state.vehicles.filter(vehicle => normalizePlateSearch(vehicle.plate).includes(normalizePlateSearch(state.vehicleSearch))) : driverVehicles();
  const requested = vehicles.find(vehicle => vehicle.id === state.requestedVehicleId);
  selectors.pageTitle.textContent = admin ? "Veículos" : "Meus Veículos";

  if (!admin) {
    if (requested && isVehicleQrMode()) {
      selectors.content.innerHTML = vehicleAccessPanel(requested, false);
      return;
    }
    selectors.content.innerHTML = `
      ${heading("Os meus veículos", "Aqui podes consultar os dados e todos os documentos das viaturas que te estão atribuídas.", "")}
      <section class="cards-grid">
        ${vehicles.map(vehicle => {
          return `
            <article class="data-card vehicle-driver-card">
              <div class="panel-heading">
                <div>
                  <span class="eyebrow">Viatura atribuída</span>
                  <h2>${escapeHtml(vehicle.plate)}</h2>
                  <p class="section-copy">${escapeHtml(vehicle.brand)} ${escapeHtml(vehicle.model)} · ${escapeHtml(vehicle.year || "—")}</p>
                </div>
                <span class="tag ${vehicle.status === "Ativo" ? "active" : "expiring"}">${escapeHtml(vehicle.status)}</span>
              </div>
              <div class="meta-line">
                <span>VIN: ${escapeHtml(vehicle.vin || "—")}</span>
              </div>
              ${vehicleDocumentsPanel(vehicle)}
            </article>
          `;
        }).join("") || emptyCard("Não tens nenhuma viatura atribuída.")}
      </section>
    `;
    return;
  }

  selectors.content.innerHTML = `
    ${heading("Gestão de veículos", "Criar, editar e arquivar veículos, preservando o histórico.", `<button class="primary-button" type="button" data-open="vehicle">Criar veículo</button>`)}
    ${requested ? vehicleAccessPanel(requested, admin) : ""}
    <div class="table-wrap">
      <table>
        <thead><tr><th>Matrícula</th><th>Marca / Modelo</th><th>Ano</th><th>VIN</th><th>Estado</th><th>Motoristas</th><th>Documentos</th><th>Ações</th></tr></thead>
        <tbody>${vehicles.map(vehicle => vehicleRow(vehicle, admin)).join("") || '<tr><td colspan="8">Sem veículos para apresentar.</td></tr>'}</tbody>
      </table>
    </div>
  `;
}
function vehicleOdometer(vehicle) {
  return vehicleOdometerDetails(vehicle).label;
}

function vehicleOdometerDetails(vehicle) {
  const plate = normalizePlateSearch(vehicle.plate);
  if (!plate) return {label:"Matrícula por confirmar"};
  const matches = state.cartrackVehicles.filter(row => normalizePlateSearch(row.registration) === plate);
  if (!matches.length) return {label:"Sem leitura CarTrack"};
  if (matches.length !== 1 || state.vehicles.filter(row => normalizePlateSearch(row.plate) === plate).length !== 1) {
    return {label:"Correspondência CarTrack por confirmar"};
  }
  const row = matches[0];
  const km = row.odometerKm;
  if (!Number.isFinite(km) || km < 0) return {label:"Sem leitura de odómetro CarTrack"};
  const at = ShiftMileage.timestamp(row.eventTs);
  if (at === null || at > Date.now()) return {label:"Data da leitura CarTrack por confirmar"};
  const status = cartrackTimestampIsStale(at) ? " · Leitura antiga" : "";
  const display = (value, time) => `${value.toLocaleString("pt-PT")} km · CarTrack · ${new Date(time).toLocaleString("pt-PT", {timeZone:"Europe/Lisbon"})} (Lisboa)`;
  const current = display(km, at) + status;
  const key = odometerHistoryKey(plate, row.vehicleId);
  const history = state.vehicleOdometerHistory?.get(key) || [];
  for (const previous of history) {
    if (previous.at > at) return {label:`${current} · Existe uma leitura posterior: ${display(previous.km, previous.at)}. Confirmar odómetro.`};
    if (previous.km > km || (previous.at === at && previous.km !== km)) {
      return {label:`${current} · Divergência com a leitura de ${display(previous.km, previous.at)}. Confirmar odómetro.`};
    }
  }
  return {label:current, reading:{km, at, eventTs:row.eventTs}};
}

function odometerHistoryKey(plate, vehicleId) {
  const id = String(vehicleId ?? "").trim();
  return plate && id ? JSON.stringify([plate, id]) : null;
}

function indexVehicleOdometerHistory(rows) {
  const history = new Map();
  const now = Date.now();
  // The query supplies newest observations first. observed_at can also be an import time.
  for (const row of rows) {
    const at = ShiftMileage.timestamp(row.raw?.event_ts);
    if (at === null || at > now || at !== ShiftMileage.timestamp(row.observed_at)) continue;
    const key = odometerHistoryKey(normalizePlateSearch(row.registration), row.vehicle_id);
    const km = CartrackOdometer.snapshot(row);
    if (!key || km === null) continue;
    if (!history.has(key)) history.set(key, []);
    history.get(key).push({at, km});
  }
  return history;
}

function vehicleAccessPanel(vehicle, admin) {
  return `
    <article class="panel vehicle-access-panel">
      <div class="panel-heading"><div><span class="eyebrow">Documentos da viatura</span><h2>${escapeHtml(vehicle.plate)}</h2><p class="section-copy">${escapeHtml(vehicle.brand)} ${escapeHtml(vehicle.model)} · VIN ${escapeHtml(vehicle.vin || "—")}</p></div><span class="tag ${vehicle.status === "Ativo" ? "active" : "expiring"}">${escapeHtml(vehicle.status)}</span></div>
      ${admin ? `<p class="section-copy">Odómetro: ${escapeHtml(vehicleOdometer(vehicle))}</p>` : ""}
      ${vehicleDocumentsPanel(vehicle)}
    </article>
  `;
}

function vehicleRow(vehicle, admin) {
  const vehicleDocs = state.documents.filter(doc => doc.vehicleId === vehicle.id);
  const documentSummary = vehicleDocs.length
    ? vehicleDocs.map(doc => {
        const label = vehicleDocumentCategory(doc.type) || "Documento";
        const level = alertLevel(doc);
        const cls = level === "Expirado" ? "inactive" : level === "OK" ? "active" : level === "Sem validade" ? "" : "expiring";
        return `
          <button class="document-mini-link" type="button" data-open-doc="${escapeHtml(doc.id)}" title="${escapeHtml(doc.name)} — validade: ${escapeHtml(doc.expiryDate || "sem validade")}">
            <span class="tag ${cls}">${escapeHtml(label)}</span>
          </button>
        `;
      }).join("")
    : '<span class="section-copy">Sem documentos</span>';

  return `
    <tr>
      <td><strong>${escapeHtml(vehicle.plate)}</strong>${admin ? `<details><summary>Odómetro</summary>${escapeHtml(vehicleOdometer(vehicle))}</details>` : ""}</td>
      <td>${escapeHtml(vehicle.brand)} ${escapeHtml(vehicle.model)}</td>
      <td>${escapeHtml(vehicle.year)}</td>
      <td>${escapeHtml(vehicle.vin)}</td>
      <td><span class="tag ${vehicle.status === "Ativo" ? "active" : vehicle.status === "Inativo" ? "inactive" : "expiring"}">${escapeHtml(vehicle.status)}</span></td>
      <td>${escapeHtml(vehicle.driverIds.map(driverName).join(", ") || "Sem motorista")}</td>
      <td><button class="mini-button" type="button" data-view-vehicle-docs="${escapeHtml(vehicle.id)}">Ver documentos</button><div class="vehicle-document-links">${documentSummary}</div></td>
      <td>${admin ? `<div class="row-actions"><button class="mini-button" type="button" data-manual-odometer="${escapeHtml(vehicle.id)}">Leituras manuais</button><button class="mini-button" type="button" data-qr-vehicle="${escapeHtml(vehicle.id)}">QR</button><button class="mini-button" type="button" data-open-vehicle-doc="${escapeHtml(vehicle.id)}">+ Documento</button><button class="mini-button" type="button" data-edit-vehicle="${escapeHtml(vehicle.id)}">Editar</button><button class="danger-button" type="button" data-delete-vehicle="${escapeHtml(vehicle.id)}">Arquivar</button></div>` : "Consulta"}</td>
    </tr>
  `;
}

function renderDrivers() {
  const selected = state.drivers.find(driver => driver.id === state.requestedDriverId);
  selectors.pageTitle.textContent = "Motoristas";
  selectors.content.innerHTML = `
    ${heading("Gestão de motoristas", "Criar, editar, desativar e definir palavras-passe. O administrador entrega a palavra-passe diretamente ao motorista.", `<button class="primary-button" type="button" data-open="driver">Criar motorista</button>`)}
    ${selected ? driverDocumentsPanel(selected) : ""}
    <div class="table-wrap">
      <table>
        <thead><tr><th>Nome completo</th><th>Email</th><th>Telemóvel</th><th>Estado</th><th>Uber</th><th>Documentos</th><th>Ações</th></tr></thead>
        <tbody>${state.drivers.map(driverRow).join("")}</tbody>
      </table>
    </div>
  `;
}

function driverDocumentsPanel(driver) {
  if (currentUser().role !== "admin") return "";
  const docs = state.documents.filter(doc => doc.driverId === driver.id);
  return `<section class="panel driver-documents-panel">
    <div class="panel-heading"><div><span class="eyebrow">Documentos do motorista</span><h2>${escapeHtml(driver.name)}</h2></div>
    <button class="mini-button" type="button" data-doc-driver="${escapeHtml(driver.id)}">+ Documento</button></div>
    <div class="cards-grid">${docs.map(doc => documentCard(doc, true)).join("") || emptyCard("Este motorista ainda não tem documentos carregados.")}</div>
  </section>`;
}

function driverRow(driver) {
  const docs = state.documents.filter(doc => doc.driverId === driver.id);
  return `
    <tr>
      <td><strong>${escapeHtml(driver.name)}</strong></td>
      <td>${escapeHtml(driver.email)}</td>
      <td>${escapeHtml(driver.phone)}</td>
      <td><span class="tag ${driver.status === "Ativo" ? "active" : "inactive"}">${escapeHtml(driver.status)}</span></td>
      <td>${driver.uberDriverUuid
        ? `<span class="tag ${activityStateClass(driver.uberRealtimeStatus || driver.uberStatus)}">${escapeHtml(activityStateLabel(driver.uberRealtimeStatus || driver.uberStatus))}</span>`
        : '<span class="tag">Sem Uber</span>'}</td>
      <td><button class="mini-button" type="button" data-view-driver-docs="${escapeHtml(driver.id)}">Ver documentos (${docs.length})</button></td>
      <td><div class="row-actions"><button class="mini-button" type="button" data-doc-driver="${escapeHtml(driver.id)}">+ Documento</button><button class="mini-button" type="button" data-edit-driver="${escapeHtml(driver.id)}">Editar</button><button class="mini-button" type="button" data-reset-password="${escapeHtml(driver.id)}">Definir passe</button><button class="danger-button" type="button" data-delete-driver="${escapeHtml(driver.id)}">Desativar</button></div></td>
    </tr>
  `;
}

function renderDocuments() {
  const admin = currentUser().role === "admin";
  const documents = admin ? companyDocuments() : driverDocuments();
  selectors.pageTitle.textContent = admin ? "Documentos da Empresa" : "Meus Documentos";
  selectors.content.innerHTML = `
    ${heading(
      admin ? "Gestão documental da empresa" : "Os meus documentos",
      admin ? "Aqui ficam apenas os documentos da empresa. Documentos de viaturas e de motoristas são geridos nas respetivas áreas." : "Aqui ficam os teus documentos pessoais, os documentos das viaturas atribuídas e os documentos da empresa partilhados contigo.",
      admin ? `<button class="primary-button" type="button" data-open="document">Carregar documento da empresa</button>` : ""
    )}
    <section class="cards-grid">${documents.map(doc => documentCard(doc, admin)).join("") || emptyCard(admin ? "Ainda não existem documentos da empresa." : "Sem documentos para apresentar.")}</section>
  `;
}

function documentCard(doc, admin) {
  const level = alertLevel(doc);
  return `
    <article class="data-card">
      <span class="tag ${level === "Expirado" ? "inactive" : level === "OK" ? "active" : level === "Sem validade" ? "" : "expiring"}">${escapeHtml(level)}</span>
      <h3>${escapeHtml(doc.name)}</h3>
      <div class="meta-line">
        <span>${escapeHtml(doc.type)}</span>
        <span>${escapeHtml(doc.number || "Sem número")}</span>
        <span>Validade: ${escapeHtml(doc.expiryDate)}</span>
        <span>${doc.driverId ? escapeHtml(driverName(doc.driverId)) : doc.vehicleId ? escapeHtml(vehicleName(doc.vehicleId)) : "Empresa"}</span>
      </div>
      <div class="row-actions">
        <button class="mini-button" type="button" data-open-doc="${escapeHtml(doc.id)}">Abrir Documento</button>
        ${admin ? `<button class="mini-button" type="button" data-download-doc="${escapeHtml(doc.id)}">Download</button>` : ""}
        ${admin ? `<button class="mini-button" type="button" data-edit-document="${escapeHtml(doc.id)}">Editar</button><button class="danger-button" type="button" data-delete-document="${escapeHtml(doc.id)}">Eliminar</button>` : ""}
      </div>
    </article>
  `;
}


function renderApplications() {
  selectors.pageTitle.textContent = "Candidaturas";
  const applications = state.applications || [];

  selectors.content.innerHTML = `
    <section class="panel">
      <div class="panel-header">
        <div>
          <h2>Candidaturas</h2>
          <p>Pedidos recebidos pelo S2T AI Recruiter.</p>
        </div>
        <span class="tag">${applications.length} candidatura(s)</span>
      </div>
      <div class="application-list">
        ${applications.length ? applications.map(application => {
          const candidate = application.candidate || {};
          return `
            <article class="application-card">
              <div>
                <strong>${escapeHtml(candidate.name || "Candidato sem nome")}</strong>
                <div class="muted">${escapeHtml(candidate.email || "")} · ${escapeHtml(candidate.phone || "")}</div>
                <p>${escapeHtml(application.summary || "Candidatura recebida.")}</p>
                ${(application.documents || []).length ? `
                  <div class="application-documents">
                    <strong>Documentos</strong>
                    <ul>${application.documents.map(doc => {
                      const item = typeof doc === "string" ? { name: doc, url: "" } : doc;
                      const safeUrl = safeExternalUrl(item.url);
                      return `<li>${safeUrl ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.name)}</a>` : escapeHtml(item.name)}</li>`;
                    }).join("")}</ul>
                  </div>
                ` : ""}
                ${(application.conversation || []).length ? `
                  <details class="application-conversation">
                    <summary>Ver conversa (${application.conversation.length} mensagens)</summary>
                    <ol>${application.conversation.map(message => `<li><strong>${escapeHtml(message.role === "candidate" ? "Candidato" : message.role === "admin" ? "Administrador" : "S2T AI Recruiter")}:</strong> ${escapeHtml(message.text || "")}</li>`).join("")}</ol>
                  </details>
                ` : ""}
              </div>
              <div class="application-meta">
                <span class="tag">${escapeHtml(application.status || "Nova")}</span>
                <small>${escapeHtml(candidate.availability || "Disponibilidade não indicada")}</small>
              </div>
            </article>
          `;
        }).join("") : `
          <div class="empty-state">
            <strong>Sem candidaturas</strong>
            <p>Ainda não existem candidaturas para análise.</p>
          </div>
        `}
      </div>
    </section>
  `;
}

function renderAlerts() {
  selectors.pageTitle.textContent = "Alertas";

  const alerts = visibleDocuments()
    .filter(doc => ["Expirado", "3 dias", "7 dias", "15 dias", "30 dias"].includes(alertLevel(doc)))
    .sort((a, b) => {
      const order = { Expirado: 0, "3 dias": 1, "7 dias": 2, "15 dias": 3, "30 dias": 4 };
      return (order[alertLevel(a)] ?? 9) - (order[alertLevel(b)] ?? 9);
    });

  const admin = currentUser().role === "admin";

  const contextLabel = doc =>
    doc.driverId
      ? `Motorista: ${driverName(doc.driverId)}`
      : doc.vehicleId
        ? `Viatura: ${vehicleName(doc.vehicleId)}`
        : "Empresa";

  selectors.content.innerHTML = `
    ${heading(
      "Alertas documentais",
      admin
        ? "Documentos expirados e documentos que entram nos períodos de 30, 15, 7 e 3 dias."
        : "Alertas apenas dos teus documentos e das viaturas que te estão atribuídas.",
      ""
    )}
    <section class="cards-grid">
      ${alerts.map(doc => {
        const level = alertLevel(doc);
        const severityClass = level === "Expirado" ? "inactive" : "expiring";
        return `
          <article class="data-card">
            <div class="panel-heading">
              <span class="tag ${severityClass}">${escapeHtml(level)}</span>
              <strong>${escapeHtml(contextLabel(doc))}</strong>
            </div>
            <h3>${escapeHtml(doc.name)}</h3>
            <p class="section-copy">${escapeHtml(doc.type)}</p>
            <div class="meta-line">
              <span><strong>Validade:</strong> ${escapeHtml(doc.expiryDate || "Sem validade")}</span>
              <span><strong>Área:</strong> ${doc.driverId ? "Motoristas" : doc.vehicleId ? "Veículos" : "Empresa"}</span>
            </div>
            <div class="row-actions">
              <button class="mini-button" type="button" data-open-document-id="${escapeHtml(doc.id)}">Abrir documento</button>
              ${admin ? `<button class="mini-button" type="button" data-edit-document-id="${escapeHtml(doc.id)}">Editar</button>` : ""}
            </div>
          </article>
        `;
      }).join("") || emptyCard(admin ? "Não existem documentos com alerta neste momento." : "Não existem alertas nos teus documentos ou nas tuas viaturas.")}
    </section>
  `;
}


function activityStateLabel(status) {
  const s = String(status || "").toLowerCase();
  if (/(trip|ride|busy|accepted|pickup|arrived|drop|passenger|serving)/.test(s)) return "Em serviço";
  if (/(online|available|idle|waiting|ready)/.test(s)) return "Online sem serviço";
  if (/(offline|inactive|logged.?out|suspended)/.test(s)) return "Fora de serviço";
  return status ? String(status) : "Sem dados";
}

function activityStateClass(status) {
  const label = activityStateLabel(status);
  if (label === "Em serviço") return "active";
  if (label === "Online sem serviço") return "expiring";
  return label === "Fora de serviço" ? "inactive" : "";
}

function localDay(iso) {
  if (!iso) return "";
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}

function reportDayShift(day, days) {
  return new Date(Date.parse(day + "T12:00:00Z") + days * 86400000).toISOString().slice(0, 10);
}

function reportMidnight(day) {
  const target = Date.parse(day + "T00:00:00Z");
  let time = target;
  const formatter = new Intl.DateTimeFormat("en-GB", {timeZone:"Europe/Lisbon",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
  for (let i = 0; i < 3; i++) {
    const parts = Object.fromEntries(formatter.formatToParts(new Date(time)).map(p => [p.type, p.value]));
    time += target - Date.UTC(+parts.year,+parts.month-1,+parts.day,+parts.hour,+parts.minute,+parts.second);
  }
  return time;
}

function activityReportRange(days, week, now) {
  if (week !== "current" && week !== "previous") return {start:now-days*86400000,end:now};
  const today = localDay(now);
  const weekday = (new Date(today+"T12:00:00Z").getUTCDay()+6)%7;
  const monday = reportDayShift(today, -weekday);
  return week === "previous" ? {start:reportMidnight(reportDayShift(monday,-7)),end:reportMidnight(monday)} : {start:reportMidnight(monday),end:now};
}

function boltActivitySummary(days = 7, now = Date.now(), week = null) {
  const range = activityReportRange(days, week, now);
  const timestamp = value => new Date(value).getTime();
  const allEvents = state.activityEvents.filter(e => e.observedAt && timestamp(e.observedAt) <= now).sort((a,b)=>timestamp(a.observedAt)-timestamp(b.observedAt));
  const events = allEvents.filter(e => timestamp(e.observedAt)>=range.start && timestamp(e.observedAt)<range.end);
  const completedStates = new Set(["completed", "complete", "finished", "success", "successful", "done", "dropped_off"]);
  const serviceDate = trip => trip.finishedAt || trip.dropoffAt || trip.pickupAt || trip.acceptedAt;
  const trips = state.tripRecords.filter(trip => {
    const time = Date.parse(serviceDate(trip));
    return trip.platform === "bolt" && completedStates.has(String(trip.status ?? "").trim().toLowerCase())
      && time >= range.start && time < range.end;
  });
  const latestByVehicle = new Map();
  for (const event of allEvents) if(event.vehicleId) latestByVehicle.set(event.vehicleId,event);
  let onlineMinutes = 0, serviceMinutes = 0;
  const grouped = new Map();
  const bucketFor = day => {
    if(!grouped.has(day)) grouped.set(day,{onlineMinutes:0,serviceMinutes:0,trips:0,distance:0,distanceCount:0,coverageMinutes:0});
    return grouped.get(day);
  };
  const byKey = new Map();
  for(const event of allEvents) {
    const key = event.vehicleId || event.driverId || event.vehicleUuid || event.driverUuid || "unknown";
    if(!byKey.has(key)) byKey.set(key,[]);
    byKey.get(key).push(event);
  }
  for(const list of byKey.values()) for(let i=0;i<list.length;i++) {
    const event=list[i], observed=timestamp(event.observedAt);
    let start=Math.max(observed,range.start);
    const end=Math.min(i+1<list.length?timestamp(list[i+1].observedAt):now, range.end, observed+24*60*60000);
    const label=activityStateLabel(event.status);
    while(start<end) {
      const day=localDay(start), boundary=Math.min(end,reportMidnight(reportDayShift(day,1)));
      if(boundary<=start) break;
      const minutes=(boundary-start)/60000, bucket=bucketFor(day);
      bucket.coverageMinutes+=minutes;
      if(label==="Em serviço") {serviceMinutes+=minutes;bucket.serviceMinutes+=minutes;}
      if(label==="Em serviço" || label==="Online sem serviço") {onlineMinutes+=minutes;bucket.onlineMinutes+=minutes;}
      start=boundary;
    }
  }
  for(const trip of trips) {
    const bucket=bucketFor(localDay(serviceDate(trip)));
    bucket.trips++;
    const distance=Number(trip.distance);
    if(trip.distance != null && trip.distance !== "" && Number.isFinite(distance) && distance >= 0) { bucket.distance+=distance; bucket.distanceCount++; }
  }
  return {events,trips,latestByVehicle,onlineMinutes,serviceMinutes,grouped,range};
}

function cartrackDistanceSummary(range = {start:-Infinity,end:Date.now()}) {
  const groups = new Map();
  const now = Date.now();
  for (const reading of state.cartrackSnapshots || []) {
    const time = ShiftMileage.timestamp(reading.eventTs);
    if (time === null || time !== ShiftMileage.timestamp(reading.observedAt) || time > now) continue;
    const odometer = reading.odometerKm == null || reading.odometerKm === "" ? NaN : Number(reading.odometerKm);
    const registration = String(reading.registration || "").trim().toUpperCase();
    const plateKey = registration.replace(/[^A-Z0-9]/g, "");
    if (!plateKey || time < range.start || time >= range.end || !Number.isFinite(odometer) || odometer < 0) continue;
    const day = localDay(time), key = day + "|" + plateKey;
    if (!groups.has(key)) groups.set(key,{day,registration,vehicleIds:new Set(),readings:new Map(),conflict:false});
    const group = groups.get(key);
    const vehicleId = String(reading.vehicleId ?? "").trim();
    if (vehicleId) group.vehicleIds.add(vehicleId);
    if (group.readings.has(time) && group.readings.get(time) !== odometer) group.conflict = true;
    group.readings.set(time,odometer);
  }
  const rows = [...groups.values()].map(group => {
    const points = [...group.readings].sort((a,b)=>a[0]-b[0]);
    const invalid = group.vehicleIds.size > 1 || group.conflict || points.some((point,i)=>i>0 && point[1]<points[i-1][1]);
    return {day:group.day,registration:group.registration,count:points.length,firstAt:points[0][0],lastAt:points[points.length-1][0],firstOdometer:points[0][1],lastOdometer:points[points.length-1][1],distance:invalid || points.length<2 ? null : points[points.length-1][1]-points[0][1],invalid};
  }).sort((a,b)=>b.day.localeCompare(a.day)||a.registration.localeCompare(b.registration));
  const valid = rows.filter(row=>row.distance!==null);
  return {rows,total:valid.length ? valid.reduce((sum,row)=>sum+row.distance,0) : null,coveredDays:valid.length};
}

function cartrackCurrentStateLabel(item) {
  const ignition = item?.ignition === true ? "Ignição ligada" : item?.ignition === false ? "Ignição desligada" : "Sem dados de ignição";
  const speed = Number(item?.speedKmh);
  if (Number.isFinite(speed) && speed > 0) return ignition + " · Em movimento";
  if (item?.ignition === true && item?.idling === true) return ignition + " · Parada";
  return ignition;
}

function cartrackTimestampIsStale(iso, now = Date.now()) {
  const time = iso ? new Date(iso).getTime() : NaN;
  return !Number.isFinite(time) || time > now || now >= cartrackReadingExpiresAt(time);
}

function cartrackReadingExpiresAt(time) {
  return time + 30 * 60 * 1000 + 1;
}


function uberRideRows(rides, drivers, filter = "") {
  const normalize = value => String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const query = normalize(filter);
  return rides.map(ride => {
    const driver = drivers.find(item => item.id === ride.driver_id || (ride.platform_driver_uuid && item.uberDriverUuid === ride.platform_driver_uuid));
    return { ...ride, name: driver?.name || "Motorista não associado", time: ride.finished_at || ride.observed_at };
  }).filter(ride => !query || normalize(ride.name).includes(query) || normalize(ride.vehicle_plate).includes(query))
    .sort((a, b) => Date.parse(a.time) - Date.parse(b.time) || String(a.id).localeCompare(String(b.id)));
}

function uberRidePlateGroups(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = row.driver_id || row.platform_driver_uuid;
    if (!key || !row.vehicle_plate) continue;
    if (!groups.has(key)) groups.set(key, { name: row.name, plates: new Set() });
    groups.get(key).plates.add(row.vehicle_plate);
  }
  return [...groups.values()].filter(group => group.plates.size > 1);
}

function renderUberRideHistory() {
  const history = state.uberRideHistory;
  const rows = uberRideRows(history?.rides || [], state.drivers, state.uberRideFilter);
  const groups = uberRidePlateGroups(rows);
  const date = value => Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString("pt-PT", { timeZone: "Europe/Lisbon" }) : "Sem hora";
  const status = value => ({ completed: "Concluída", rider_cancelled: "Cancelada pelo passageiro", driver_cancelled: "Cancelada pelo motorista" })[value] || value || "Não indicado";
  return `<article id="activity-uber" class="panel activity-section" tabindex="-1"><h2>Histórico de viagens Uber</h2>
    <p class="section-copy">Consulta dos relatórios importados, por dia em hora de Lisboa. A matrícula é a registada em cada viagem; não indica os períodos online sem serviço nem a hora exata da troca de viatura. A hora apresentada é o fim da viagem ou, quando indisponível, a hora registada no relatório.</p>
    <div class="row-actions"><label>Dia das viagens Uber <input id="uberRideDay" type="date" value="${escapeHtml(state.uberRideDay || localDay(Date.now()))}" max="${localDay(Date.now())}"></label>
      <label>Motorista ou matrícula Uber <input id="uberRideFilter" type="search" value="${escapeHtml(state.uberRideFilter || "")}" placeholder="Ex.: Álvaro ou 82-ZH-99"></label>
      <button type="button" class="secondary-button" data-uber-rides ${history?.loading ? "disabled" : ""}>${history?.loading ? "A consultar…" : "Consultar viagens Uber"}</button></div>
    ${history?.error ? `<p role="alert">${escapeHtml(history.error)}</p>` : ""}
    ${history?.rides ? `<p class="section-copy">${history.rides.length} registos recebidos; ${rows.length} apresentados. ${history.partial ? "Resultado parcial: escolhe um período com menos registos." : "Todas as páginas recebidas."} Pesquisa aplicada aos registos recebidos.</p>
      ${groups.length ? `<h3>Motoristas com mais de uma matrícula nos resultados</h3><ul>${groups.map(group => `<li>${escapeHtml(group.name)}: ${[...group.plates].map(escapeHtml).join(", ")}</li>`).join("")}</ul>` : ""}
      <div class="table-wrap"><table><thead><tr><th>Motorista</th><th>Matrícula na viagem</th><th>Estado</th><th>Hora registada (Lisboa)</th><th>Distância (km)</th></tr></thead><tbody>${rows.map(row => `<tr><td>${escapeHtml(row.name)}</td><td>${escapeHtml(row.vehicle_plate || "Não indicada")}</td><td>${escapeHtml(status(row.order_status))}</td><td>${escapeHtml(date(row.time))}</td><td>${row.order_status === "completed" && row.ride_distance_km != null && Number.isFinite(Number(row.ride_distance_km)) ? Number(row.ride_distance_km).toFixed(2) : "—"}</td></tr>`).join("") || '<tr><td colspan="5">Sem viagens importadas para este dia e pesquisa. Isto não prova que o motorista esteve offline.</td></tr>'}</tbody></table></div>` : ""}
  </article>`;
}

async function loadUberRideHistory() {
  if (state.profile?.role !== "admin" || state.uberRideHistory?.loading) return;
  const day = document.querySelector("#uberRideDay")?.value || "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day > localDay(Date.now()) || localDay(reportMidnight(day)) !== day) {
    showToast("Escolhe um dia válido até hoje."); return;
  }
  state.uberRideDay = day;
  state.uberRideFilter = document.querySelector("#uberRideFilter")?.value.trim() || "";
  const request = { loading: true, day };
  const userId = state.sessionUserId;
  state.uberRideHistory = request;
  renderActivity();
  const current = () => state.uberRideHistory === request && state.sessionUserId === userId && state.profile?.role === "admin";
  try {
    const start = new Date(reportMidnight(day)).toISOString();
    const end = new Date(reportMidnight(reportDayShift(day, 1))).toISOString();
    const rides = [];
    let total = null;
    while (rides.length < 5000) {
      const result = await supabaseClient.from("platform_trip_records").select("*", { count: "exact" })
        .eq("platform", "uber").gte("observed_at", start).lt("observed_at", end)
        .order("observed_at", { ascending: true }).order("id", { ascending: true })
        .range(rides.length, Math.min(rides.length + 500, 5000) - 1);
      if (!current()) return;
      if (result.error) throw new Error("Não foi possível carregar as viagens Uber importadas.");
      total = result.count ?? total;
      if (!result.data?.length) break;
      rides.push(...result.data);
      if (total !== null && rides.length >= total) break;
    }
    if (current()) state.uberRideHistory = { day, rides, partial: total === null ? rides.length === 5000 : total > rides.length };
  } catch (error) {
    if (current()) state.uberRideHistory = { day, error: error.message };
  }
  if (state.activeView === "activity" && state.sessionUserId === userId && state.profile?.role === "admin") renderActivity();
}


function renderShiftMileage() {
  const history = state.shiftMileage;
  const normalize = value => String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const query = normalize(history?.filter);
  const sessions = history?.events ? ShiftMileage.sessions(history.events).filter(session => {
    const row=session.entry||session.exit;
    const entry = ShiftMileage.timestamp(session.entry?.registered_at);
    const exit = ShiftMileage.timestamp(session.exit?.registered_at);
    const eventOnDay = [entry,exit].some(at=>at!==null && at>=history.dayStart && at<history.dayEnd);
    const spansDay = entry!==null && exit!==null && entry<history.dayStart && exit>=history.dayEnd
      && !session.flags.includes('invalid_or_long_shift');
    return (eventOnDay || spansDay) && (!query || normalize(row.driver_name).includes(query) || normalize(row.vehicle_plate).includes(query));
  }) : [];
  const date = value => value===null||value===undefined ? "Sem registo" : new Date(value).toLocaleString("pt-PT",{timeZone:"Europe/Lisbon"});
  const reading = (value,source) => value ? `${value.km.toFixed(2)} km<br><small>${escapeHtml(date(value.at))} · ${source === "form" ? "Ficha de turno" : "CarTrack · desvio " + Math.round(value.gapSeconds) + " s"}</small>` : "Leitura por confirmar";
  const reason = value => ({partial_history:"Histórico parcial",incomplete_shift:"Rever entrada/saída ou associação",declared_handover_conflict:"Conferir os odómetros das duas fichas na troca de turno",missing_declaration:"Falta odómetro na ficha",missing_reading:"Falta leitura CarTrack próxima",inconsistent_readings:"Leituras inconsistentes"})[value]||"";
  return `<article class="panel"><h2>Quilómetros dos turnos</h2>
    <p class="section-copy">Usa o dia e a pesquisa dos registos de turno acima. Junta apenas entradas e saídas declaradas do mesmo motorista e viatura, incluindo turnos que atravessam a meia-noite. Em cada dia abrangido, o painel mostra a mesma distância entre as leituras do turno. Leituras de odómetro no início/fim da ignição, até 15 minutos da submissão do formulário. Mostra a hora real e o desvio de cada leitura. A diferença é a distância entre leituras, não uma medição exata de todo o turno. Quando o inventário e o histórico permitem confirmar que a viatura está sem CarTrack, a distância declarada vem da ficha de entrada e saída.</p>
    <button class="secondary-button" type="button" data-shift-mileage ${history?.loading?"disabled":""}>${history?.loading?"A consultar…":"Consultar quilómetros dos turnos"}</button>
    ${history?.error?`<p role="alert">${escapeHtml(history.error)}</p>`:""}
    ${history?.events?`<p class="section-copy">${sessions.length} turnos ou registos incompletos apresentados para ${escapeHtml(history.day)}. ${history.partial?"Consulta parcial: não são calculadas distâncias.":"Todas as páginas recebidas."} Uma entrada ou saída em falta não é preenchida automaticamente.</p>
      <div class="table-wrap"><table><thead><tr><th>Motorista / viatura</th><th>Entrada declarada</th><th>Saída declarada</th><th>Odómetro inicial</th><th>Odómetro final</th><th>Distância entre leituras</th></tr></thead><tbody>${sessions.map(session=>{
        const row=session.entry||session.exit,result=ShiftMileage.mileage(session,history.trips,history.partial,history.registeredPlates);
        return `<tr><td>${escapeHtml(row.driver_name)}<br><strong>${escapeHtml(row.vehicle_plate)}</strong></td><td>${escapeHtml(date(session.entry?.registered_at))}</td><td>${escapeHtml(date(session.exit?.registered_at))}</td><td>${reading(result.start,result.source)}</td><td>${reading(result.end,result.source)}</td><td>${result.distance===null?escapeHtml(reason(result.reason)):`${result.distance.toFixed(2)} km · ${result.source === "form" ? "Ficha de turno" : "CarTrack"}`}</td></tr>`;
      }).join("")||'<tr><td colspan="6">Sem registos de turno para este dia e pesquisa.</td></tr>'}</tbody></table></div>`:""}
  </article>`;
}

async function loadShiftMileage() {
  if(state.profile?.role!=="admin"||state.shiftMileage?.loading)return;
  const day=document.querySelector("#shiftRegisterDay")?.value||"";
  if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||day>localDay(Date.now())||localDay(reportMidnight(day))!==day){showToast("Escolhe um dia válido até hoje.");return;}
  const dayStart=reportMidnight(day),dayEnd=reportMidnight(reportDayShift(day,1));
  const start=reportMidnight(reportDayShift(day,-2));
  // Allow a 36-hour shift starting late in the day and a reading up to 15 minutes after exit.
  const end=Math.min(Date.now(),dayEnd+(36*60+15)*60000);
  const filter=document.querySelector("#shiftRegisterFilter")?.value.trim()||"";
  state.shiftRegisterDay=day;state.shiftRegisterFilter=filter;
  const request={loading:true,day,filter},userId=state.sessionUserId;
  state.shiftMileage=request;renderActivity();
  const current=()=>state.shiftMileage===request&&state.sessionUserId===userId&&state.profile?.role==="admin";
  let form;
  try {
    form = await readShiftEvents(new Date(start).toISOString(), new Date(end).toISOString(), current);
    if (!form || !current()) return;
    const events = form.rows, trips = [];
    let registeredPlates = null;
    const hasDeclaredKm = events.some(row => Number.isSafeInteger(row.declared_odometer_km));
    let partial = form.partial;
    const checkPage=ShiftMileage.historyPagination();
    for(let page=1;page<=10;page++){
      const {data,error}=await supabaseClient.functions.invoke("cartrack-history",{body:{start:new Date(start).toISOString(),end:new Date(end).toISOString(),page,includeVehicleRoster:page===1 && hasDeclaredKm}});
      if(!current())return;
      if(error||!data?.success||!Array.isArray(data.trips))throw new Error("Não foi possível obter as leituras históricas Cartrack.");
      if (page === 1 && Array.isArray(data.registeredPlates)) {
        const known = (state.cartrackVehicles || []).concat(state.cartrackSnapshots || []).map(row=>String(row.registration || "").toUpperCase().replace(/[^A-Z0-9]/g,""));
        if (known.every(Boolean)) registeredPlates = [...new Set([...data.registeredPlates,...known])];
      }
      trips.push(...data.trips);
      const status=checkPage(page,data,true);
      if(status!=='next'){
        if(status==='partial')partial=true;
        break;
      }
      if(page===10)partial=true;
    }
    if(current())state.shiftMileage={day,filter,dayStart,dayEnd,events,trips,partial,registeredPlates};
  } catch {
    if (!current()) return;
    if (form) {
      state.shiftMileage = {day,filter,dayStart,dayEnd,events:form.rows,trips:[],registeredPlates:null,partial:true,
        error:"Não foi possível concluir a consulta ao CarTrack. Os quilómetros ficam por confirmar."};
    } else {
      state.shiftMileage = {day,filter,error:"Não foi possível carregar os registos de turno importados."};
    }
  }
  if(state.activeView==="activity"&&state.sessionUserId===userId&&state.profile?.role==="admin")renderActivity();
}


async function readShiftEvents(start, end, current) {
  const rows = [], ids = new Set();
  let expected = null, partial = false, offset = 0;
  while (offset < 5000) {
    const page = await supabaseClient.from("vehicle_shift_events").select("*", {count:"exact"})
      .gte("registered_at", start).lt("registered_at", end)
      .order("registered_at", {ascending:true}).order("id", {ascending:true})
      .range(offset, Math.min(offset + 500, 5000) - 1);
    if (!current()) return null;
    if (page.error || !Array.isArray(page.data)) throw new Error("Não foi possível carregar os registos de turno importados.");
    if (!Number.isSafeInteger(page.count) || page.count < 0) partial = true;
    else if (expected === null) expected = page.count;
    else if (expected !== page.count) partial = true;
    for (const row of page.data) {
      if (!row.id || ids.has(row.id)) {
        partial = true;
        continue;
      }
      ids.add(row.id);
      rows.push(row);
    }
    offset += page.data.length;
    if (!page.data.length || (expected !== null && offset >= expected)) break;
  }
  return {rows, partial: partial || expected !== rows.length};
}

function renderShiftRegister() {
  const history = state.shiftRegister;
  const normalize = value => String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const query = normalize(state.shiftRegisterFilter);
  const rows = (history?.rides || []).filter(row => !query || normalize(row.driver_name).includes(query) || normalize(row.vehicle_plate).includes(query));
  const date = value => Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString("pt-PT", {timeZone:"Europe/Lisbon"}) : "Rever data na origem";
  const reviewNote = flags => {
    if (flags?.includes('source_changed_pending_review')) return " · Ficha alterada na reimportação. Conferir motorista, viatura e hora.";
    return flags?.length ? " · Rever associação ou data" : "";
  };
  return `<article id="activity-turns" class="panel activity-section" tabindex="-1"><h2>Registos de entrada e saída de turno</h2>
    <p class="section-copy">Registos submetidos pelos motoristas no formulário Google. A hora é a submissão, não uma confirmação automática da hora de entrega da viatura. A falta de entrada ou saída não prova ausência de trabalho. A ficha associa o motorista à viatura. Os quilómetros declarados só são usados quando se confirma que a viatura está sem CarTrack.</p>
    <div class="row-actions"><label>Dia dos registos <input id="shiftRegisterDay" type="date" value="${escapeHtml(state.shiftRegisterDay || localDay(Date.now()))}" max="${localDay(Date.now())}"></label><label>Motorista ou matrícula do turno <input id="shiftRegisterFilter" type="search" value="${escapeHtml(state.shiftRegisterFilter || "")}" placeholder="Ex.: Álvaro ou AC-85-ZT"></label><button type="button" class="secondary-button" data-shift-register ${history?.loading ? "disabled" : ""}>${history?.loading ? "A consultar…" : "Consultar turnos"}</button></div>
    ${history?.error ? `<p role="alert">${escapeHtml(history.error)}</p>` : ""}
    ${history?.rides ? `<p class="section-copy">${rows.length} registos apresentados. ${history.partial ? "Resultado parcial. Não foi possível confirmar todos os registos." : "Todas as páginas recebidas."} O histórico é uma cópia importada do Google Drive; esta consulta não atualiza o ficheiro de origem.</p><div class="table-wrap"><table><thead><tr><th>Motorista declarado</th><th>Matrícula declarada</th><th>Registo</th><th>Hora de submissão (Lisboa)</th><th>Conferência</th></tr></thead><tbody>${rows.map(row => `<tr><td>${escapeHtml(row.driver_name)}</td><td>${escapeHtml(row.vehicle_plate)}</td><td>${row.event_kind === "entry" ? "Entrada de turno" : row.event_kind === "exit" ? "Saída de turno" : "Rever tipo"}</td><td>${escapeHtml(date(row.registered_at))}</td><td>Linha ${Number(row.source_row)}${reviewNote(row.review_flags)}</td></tr>`).join("") || '<tr><td colspan="5">Sem registos importados para este dia e pesquisa. Não significa que não houve turno.</td></tr>'}</tbody></table></div>` : ""}
  </article>`;
}


async function loadShiftRegister() {
  if (state.profile?.role !== "admin" || state.shiftRegister?.loading) return;
  const day = document.querySelector("#shiftRegisterDay")?.value || "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day > localDay(Date.now()) || localDay(reportMidnight(day)) !== day) {
    showToast("Escolhe um dia válido até hoje."); return;
  }
  state.shiftRegisterDay = day;
  state.shiftRegisterFilter = document.querySelector("#shiftRegisterFilter")?.value.trim() || "";
  const request = { loading: true, day };
  const userId = state.sessionUserId;
  state.shiftRegister = request;
  renderActivity();
  const current = () => state.shiftRegister === request && state.sessionUserId === userId && state.profile?.role === "admin";
  try {
    const start = new Date(reportMidnight(day)).toISOString();
    const end = new Date(reportMidnight(reportDayShift(day, 1))).toISOString();
    const form = await readShiftEvents(start, end, current);
    if (form && current()) state.shiftRegister = {day, rides:form.rows, partial:form.partial};
  } catch (error) {
    if (current()) state.shiftRegister = { day, error: error.message };
  }
  if (state.activeView === "activity" && state.sessionUserId === userId && state.profile?.role === "admin") renderActivity();
}


function renderBoltRideHistory() {
  const h=state.boltRideHistory,filter=state.boltRideFilter||"";
  const norm=s=>String(s||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]/g,"");
  const rows=(h?.rides||[]).filter(r=>norm(r.name+" "+(r.plate||"")).includes(norm(filter)));
  const date=v=>v?new Date(v).toLocaleString("pt-PT",{timeZone:"Europe/Lisbon"}):"—";
  return `<article class="panel"><h2>Histórico de viagens Bolt</h2><p class="section-copy">Motorista e matrícula registados em cada viagem. Não indica os períodos online sem viagem nem a hora exata de troca da viatura.</p><div class="row-actions"><label>Dia das viagens <input id="boltRideDay" type="date" value="${escapeHtml(state.boltRideDay||localDay(Date.now()))}" max="${localDay(Date.now())}"></label><label>Motorista ou matrícula <input id="boltRideFilter" type="search" value="${escapeHtml(filter)}" placeholder="Ex.: Álvaro ou 82-ZH-99"></label><button type="button" class="secondary-button" data-bolt-rides ${h?.loading?"disabled":""}>${h?.loading?"A consultar…":"Consultar viagens Bolt"}</button></div>${h?.error?`<p role="alert">${escapeHtml(h.error)}</p>`:""}${h?.rides?`<p class="section-copy">${h.rides.length} de ${h.total} registos recebidos; ${rows.length} apresentados. ${h.nextOffset!==null?"Resultado parcial: existem mais páginas.":"Todas as páginas recebidas."} Pesquisa aplicada às páginas recebidas.</p><div class="table-wrap"><table><thead><tr><th>Motorista</th><th>Matrícula na viagem</th><th>Estado</th><th>Pedido</th><th>Aceitação</th><th>Recolha</th><th>Fim</th></tr></thead><tbody>${rows.map(r=>`<tr><td>${escapeHtml(r.name)}</td><td>${escapeHtml(r.plate||"Não indicada")}</td><td>${escapeHtml(({finished:"Concluída",rider_cancelled:"Cancelada pelo passageiro",driver_did_not_respond:"Sem resposta",driver_rejected:"Recusada",rider_did_not_show:"Passageiro ausente",driver_cancelled_after_accept:"Cancelada pelo motorista"})[r.status]||r.status||"Não indicado")}</td><td>${date(r.requestedAt)}</td><td>${date(r.acceptedAt)}</td><td>${date(r.pickupAt)}</td><td>${date(r.finishedAt)}</td></tr>`).join("")||'<tr><td colspan="7">Sem viagens nas páginas recebidas para esta pesquisa. Isto não prova que o motorista esteve offline.</td></tr>'}</tbody></table></div>${h.nextOffset!==null?`<button type="button" class="secondary-button" data-bolt-rides-next ${h.loading?"disabled":""}>Carregar mais viagens</button>`:""}`:""}</article>`;
}

async function loadBoltRideHistory(next=false) {
  if(state.profile?.role!=="admin"||state.boltRideHistory?.loading) return;
  const old=state.boltRideHistory;
  const day=next?state.boltRideDay:document.querySelector("#boltRideDay")?.value;
  if(!/^\d{4}-\d{2}-\d{2}$/.test(day||"")){showToast("Escolhe o dia das viagens.");return;}
  state.boltRideDay=day;
  state.boltRideFilter=document.querySelector("#boltRideFilter")?.value.trim()||"";
  const start=next?old.range.start:reportMidnight(day),end=next?old.range.end:reportMidnight(reportDayShift(day,1));
  const offset=next?old.nextOffset:0;
  if(next&&offset===null)return;
  const request={...(next?old:{}),loading:true},userId=state.sessionUserId;
  state.boltRideHistory=request;renderActivity();
  const current=()=>state.boltRideHistory===request&&state.sessionUserId===userId&&state.profile?.role==="admin";
  try{
    const {data,error}=await supabaseClient.functions.invoke("bolt-online-read",{body:{mode:"rides",start:new Date(start).toISOString(),end:new Date(end).toISOString(),offset}});
    if(!current())return;
    if(error||!data?.ok||!Array.isArray(data.rides))throw new Error(data?.error||"Não foi possível consultar o histórico Bolt.");
    state.boltRideHistory={...data,rides:[...(next?old.rides:[]),...data.rides]};
  }catch(error){if(current())state.boltRideHistory={...(next?old:{}),error:error.message};}
  if(state.activeView==="activity"&&state.sessionUserId===userId&&state.profile?.role==="admin")renderActivity();
}

function renderBoltOnlineRead() {
  const config=state.boltConfigCheck;
  const settings=config?.configuration;
  const result = state.boltOnlineRead;
  const date = value => value ? new Date(value).toLocaleString("pt-PT",{timeZone:"Europe/Lisbon"}) : "Sem data";
  const label = value => ({waiting:"Online, a aguardar",on_ride:"Em viagem",on_break:"Em pausa"}[value] || "Estado não indicado");
  return `<article class="panel"><div class="panel-heading"><h2>Bolt: motorista e viatura selecionada</h2><button class="secondary-button" type="button" data-bolt-online-read ${result?.loading ? "disabled" : ""}>${result?.loading ? "A consultar…" : "Consultar online Bolt"}</button></div>
    <p class="section-copy">Consulta pontual da viatura selecionada pelo motorista online na Bolt. Estar online não prova circulação. Esta consulta não reconstitui trocas anteriores; a data de mudança do estado não indica quando a viatura foi trocada.</p>
    ${result?.error ? `<p role="alert">${escapeHtml(result.error)}${result.code != null ? " Código Bolt: "+escapeHtml(result.code) : ""}</p>` : ""}
    ${result?.drivers ? `<p class="section-copy">Consulta efetuada em ${date(result.observedAt)} (Lisboa).</p><div class="table-wrap"><table><thead><tr><th>Motorista</th><th>Viatura selecionada na consulta</th><th>Estado Bolt</th><th>Estado desde (Bolt)</th></tr></thead><tbody>${result.drivers.map(row=>`<tr><td>${escapeHtml(row.name)}</td><td>${escapeHtml(row.plate || "Sem matrícula devolvida")}</td><td>${label(row.state)}</td><td>${date(row.stateChangedAt)}</td></tr>`).join("") || '<tr><td colspan="4">A Bolt não devolveu motoristas online nesta consulta.</td></tr>'}</tbody></table></div>` : '<p class="section-copy">Consulta apenas de leitura. Os dados recebidos são apresentados aqui.</p>'}
    <details ${config ? "open" : ""}><summary>Diagnóstico da ligação</summary><p class="section-copy">Compara apenas os 6 caracteres finais do ID visível no portal Bolt com o ID guardado no Fleet. Esta verificação não consulta nem valida o segredo e não faz pedidos à Bolt.</p><div class="row-actions"><label>Final do ID do cliente <input id="boltClientIdSuffix" maxlength="6" placeholder="6 caracteres finais" value="${escapeHtml(state.boltConfigSuffix||"")}" ${config?.loading ? "disabled" : ""}></label><button class="secondary-button" type="button" data-bolt-config-check ${config?.loading ? "disabled" : ""}>${config?.loading ? "A verificar…" : "Comparar chave"}</button></div>${config?.error ? `<p role="alert">${escapeHtml(config.error)}</p>` : ""}${settings ? `<p role="status">ID configurado: ${settings.idConfigured ? "Sim" : "Não"}. Segredo configurado: ${settings.secretConfigured ? "Sim" : "Não"}. ${settings.clientIdSuffixMatches ? "O final do ID corresponde ao indicado. Isto não valida o segredo." : "O final do ID guardado no Fleet é diferente do indicado."}</p>` : ""}</details>
  </article>`;
}

async function checkBoltConfiguration() {
  if (state.profile?.role !== "admin" || state.boltConfigCheck?.loading) return;
  const suffix=document.querySelector("#boltClientIdSuffix")?.value.trim() || "";
  if (!/^[A-Za-z0-9_-]{6}$/.test(suffix)) { showToast("Indica os 6 caracteres finais do ID do cliente, sem o segredo."); return; }
  state.boltConfigSuffix=suffix;
  const request={loading:true},userId=state.sessionUserId;
  state.boltConfigCheck=request;renderActivity();
  const current=()=>state.boltConfigCheck===request && state.sessionUserId===userId && state.profile?.role==="admin";
  try {
    const {data,error}=await supabaseClient.functions.invoke("bolt-online-read",{body:{mode:"configuration",expectedClientIdSuffix:suffix}});
    if(!current()) return;
    if(error||!data?.ok||!data.configuration) throw new Error("Não foi possível verificar a configuração.");
    state.boltConfigCheck={configuration:data.configuration};
  } catch(error) { if(current()) state.boltConfigCheck={error:error.message}; }
  if(state.activeView==="activity" && state.sessionUserId===userId && state.profile?.role==="admin") renderActivity();
}

async function loadBoltOnlineRead() {
  if (state.profile?.role !== "admin" || state.boltOnlineRead?.loading) return;
  const request = {loading:true}, userId = state.sessionUserId;
  state.boltOnlineRead = request; renderActivity();
  const current = () => state.boltOnlineRead === request && state.sessionUserId === userId && state.profile?.role === "admin";
  try {
    const {data,error} = await supabaseClient.functions.invoke("bolt-online-read",{body:{}});
    if (!current()) return;
    if (error) throw new Error("Não foi possível efetuar a consulta Bolt.");
    if (!data?.ok || !Array.isArray(data.drivers)) state.boltOnlineRead = {error:data?.error || "A Bolt não devolveu uma resposta válida.",code:data?.code??null};
    else state.boltOnlineRead = {drivers:data.drivers,observedAt:data.observedAt};
  } catch(error) { if (current()) state.boltOnlineRead = {error:error.message}; }
  if (state.activeView === "activity" && state.sessionUserId === userId && state.profile?.role === "admin") renderActivity();
}

function renderCartrackIgnitionHistory() {
  const history = state.cartrackIgnitionHistory;
  const plate = state.cartrackIgnitionPlate || "";
  const rows = history?.trips ? CartrackIgnition.rows(history.trips, history.range, plate) : [];
  const totals = history?.trips ? CartrackIgnition.summary(history.trips, history.range, plate, {day:localDay,nextDayStart:day=>reportMidnight(reportDayShift(day,1))}) : null;
  const date = value => value === null ? "—" : new Date(value).toLocaleString("pt-PT", {timeZone:"Europe/Lisbon",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit"});
  return `<article class="panel">
    <div class="panel-heading"><h2>Histórico da ignição Cartrack</h2></div>
    <p class="section-copy">Consulta os intervalos entre ligar e desligar a ignição, com segundos e hora de Lisboa. Inclui tempo com a viatura parada e ligada. Não indica atividade na Uber ou Bolt. A ausência de intervalos não prova que esteve desligada. Os trajetos privados não estão incluídos.</p>
    <div class="row-actions"><label>Matrícula <input id="cartrackIgnitionPlate" type="search" placeholder="Ex.: BJ-57-AN" value="${escapeHtml(plate)}" ${history?.loading ? "disabled" : ""}></label><label>Dia específico (opcional) <input id="cartrackIgnitionDay" type="date" max="${localDay(Date.now())}" value="${escapeHtml(state.cartrackIgnitionDay || "")}" ${history?.loading ? "disabled" : ""}></label><button class="secondary-button" type="button" data-cartrack-history ${history?.loading ? "disabled" : ""}>${history?.loading ? "A consultar…" : "Consultar ignição"}</button></div>
    ${history?.error ? `<p role="alert">${escapeHtml(history.error)}</p>` : ""}
    ${history?.trips ? `<p class="section-copy">Consulta: ${date(history.range.start)} a ${date(history.range.end)}. ${history.partial ? "Resultado parcial: a paginação é incompleta, contraditória ou atingiu o limite. Revê a consulta." : "Todas as páginas recebidas."} Duração total de cada intervalo; pode começar ou terminar fora do período escolhido.</p>
      <h3>Tempo com ignição ligada no período</h3>
      <p class="section-copy">Total somado das viaturas apresentadas: <strong>${CartrackIgnition.duration(totals.totalSeconds)}</strong> (HH:MM:SS). Apenas o tempo dentro do período escolhido, repartido por dia em hora de Lisboa. Intervalos sobrepostos da mesma viatura contam uma vez. ${history.partial || totals.excluded ? "Total parcial: há intervalos incompletos, datas inválidas ou páginas por receber." : "Baseado nos intervalos completos devolvidos pela Cartrack."} A ausência de dados não corresponde a zero horas.</p>
      <div class="table-wrap"><table><thead><tr><th>Viatura</th><th>Total no período (HH:MM:SS)</th></tr></thead><tbody>${totals.vehicles.map(row=>`<tr><td><strong>${escapeHtml(row.registration)}</strong></td><td>${CartrackIgnition.duration(row.seconds)}</td></tr>`).join("") || '<tr><td colspan="2">Sem intervalos completos para calcular o total.</td></tr>'}</tbody></table></div>
      <h3>Tempo por dia e viatura</h3>
      <div class="table-wrap"><table><thead><tr><th>Dia</th><th>Viatura</th><th>Ignição ligada (HH:MM:SS)</th></tr></thead><tbody>${totals.daily.map(row=>`<tr><td>${escapeHtml(row.day)}</td><td><strong>${escapeHtml(row.registration)}</strong></td><td>${CartrackIgnition.duration(row.seconds)}</td></tr>`).join("") || '<tr><td colspan="3">Sem intervalos completos para calcular o tempo diário.</td></tr>'}</tbody></table></div>
      <h3>Intervalos de ignição</h3>
      <div class="table-wrap"><table><thead><tr><th>Viatura</th><th>Ligou</th><th>Desligou</th><th>Duração total (HH:MM:SS)</th></tr></thead><tbody>${rows.map(row=>`<tr><td><strong>${escapeHtml(row.registration)}</strong></td><td>${date(row.startMs)}</td><td>${date(row.endMs)}${row.end == null ? " · Sem desligação registada" : ""}</td><td>${row.invalid ? "Rever datas do registo" : CartrackIgnition.duration(row.seconds)}${row.crossesPeriod ? " · Atravessa o limite do período" : ""}</td></tr>`).join("") || '<tr><td colspan="4">Sem intervalos devolvidos para esta matrícula e período.</td></tr>'}</tbody></table></div>` : '<p class="section-copy">Escolhe o período acima ou um dia específico e clica em Consultar ignição.</p>'}
  </article>`;
}

async function loadCartrackIgnitionHistory() {
  if (state.profile?.role !== "admin" || state.cartrackIgnitionHistory?.loading) return;
  state.cartrackIgnitionPlate = document.querySelector("#cartrackIgnitionPlate")?.value.trim() || "";
  const day = document.querySelector("#cartrackIgnitionDay")?.value || "";
  const now = Math.floor(Date.now()/1000)*1000;
  const range = day ? CartrackIgnition.dayRange(day, now, {day:localDay,startDay:reportMidnight,nextDayStart:value=>reportMidnight(reportDayShift(value,1))}) : boltActivitySummary(state.activityPeriodDays || 7, now, state.activityWeek).range;
  if (!range) { showToast("Escolhe um dia válido até hoje."); return; }
  state.cartrackIgnitionDay = day;
  const request = {loading:true,range:{start:range.start,end:Math.min(range.end,now)}};
  const userId = state.sessionUserId;
  state.cartrackIgnitionHistory = request;
  renderActivity();
  const current = () => state.cartrackIgnitionHistory === request && state.sessionUserId === userId && state.profile?.role === "admin";
  try {
    const trips = [];
    let partial = false;
    const checkPage = ShiftMileage.historyPagination();
    for (let page=1; page<=10; page++) {
      const {data,error} = await supabaseClient.functions.invoke("cartrack-history", {body:{start:new Date(request.range.start).toISOString(),end:new Date(request.range.end).toISOString(),page}});
      if (!current()) return;
      if (error || !data?.success || !Array.isArray(data.trips)) throw new Error("Não foi possível consultar a ignição. Tenta novamente mais tarde.");
      trips.push(...data.trips);
      const status = checkPage(page, data, true);
      if (status !== "next") {
        if (status === "partial") partial = true;
        break;
      }
      if (page===10) partial=true;
    }
    if (current()) state.cartrackIgnitionHistory = {loading:false,trips,range:request.range,partial};
  } catch (error) {
    if (current()) state.cartrackIgnitionHistory = {loading:false,error:error.message};
  }
  if (state.activeView === "activity" && state.sessionUserId === userId && state.profile?.role === "admin") renderActivity();
}

function renderFleetMileageReport(report, periodLabel) {
  const fmt = n => n === null || !Number.isFinite(n) ? "—" : n.toLocaleString("pt-PT", {minimumFractionDigits:1,maximumFractionDigits:1});
  const observed = r => r.identityConflict || r.invalid
    ? '<span class="tag expiring">Rever leituras</span>'
    : r.observedKm === null ? "Sem leituras suficientes" : fmt(r.observedKm);
  const category = (r, field) => r.observedKm === null ? "—" : fmt(r[field]);
  const reported = (r, platform) => r[platform+"ReportedKm"] === null ? "—" :
    fmt(r[platform+"ReportedKm"]) + (r[platform+"DistanceCount"] < r[platform+"Trips"] ? " · Parcial" : "");
  const row = (r, daily) => `<tr>${daily ? '<td>'+escapeHtml(r.day)+'</td>' : ''}
    <td><strong>${escapeHtml(r.plate)}</strong>${r.tripConflict ? '<br><span class="tag expiring">Rever viagens</span>' : ''}</td>
    <td>${observed(r)}</td><td>${category(r,"pickupKm")}</td><td>${category(r,"passengerKm")}</td>
    <td>${category(r,"unsplitServiceKm")}</td><td>${category(r,"unknownKm")}</td>
    ${daily ? '' : '<td>'+category(r,"crossDayKm")+'</td>'}
    <td>${reported(r,"uber")}</td><td>${reported(r,"bolt")}</td></tr>`;
  const table = (rows,daily) => `<div class="table-wrap"><table><thead><tr>${daily?'<th>Dia</th>':''}<th>Matrícula</th>
    <th>Cartrack observado (km)</th><th>Recolha</th><th>Com cliente</th><th>Serviço sem divisão</th><th>Por classificar</th>
    ${daily?'':'<th>Entre dias¹</th>'}<th>Uber reportado</th><th>Bolt reportado</th></tr></thead>
    <tbody>${rows.map(r=>row(r,daily)).join("") || '<tr><td colspan="9">Sem dados verificáveis neste período.</td></tr>'}</tbody>
    ${daily || !rows.length ? '' : '<tfoot>'+row(report.total,false)+'</tfoot>'}</table></div>`;
  return `<article id="activity-mileage-report" class="panel activity-section" tabindex="-1">
    <div class="panel-heading"><h2>Conferência de quilómetros</h2><span class="tag">${escapeHtml(periodLabel)}</span></div>
    <section class="status-strip">
      ${metric("Cartrack observado (km)",fmt(report.total.observedKm))}
      ${metric("Em serviço comprovado (km)",category(report.total,"serviceKm"))}
      ${metric("Por classificar (km)",category(report.total,"unknownKm"))}
      ${metric("Online sem serviço","Indisponível")}
      ${metric("Offline","Indisponível")}
    </section>
    <p class="section-copy">A distância real provém do odómetro Cartrack. Só é classificada quando todo o intervalo entre leituras cabe num serviço Uber ou Bolt confirmado. O restante fica por classificar. As distâncias reportadas pelas plataformas são informação separada e nunca são somadas aos quilómetros Cartrack.</p>
    <p class="section-copy">Os registos disponíveis não provam cobertura integral do período nem os estados online/offline das duas plataformas. Um zero em serviço representa apenas ausência de quilómetros comprovados. Não se preenchem falhas com estimativas ou fichas manuais.</p>
    ${state.cartrackSnapshotsTruncated || state.tripHistoryTruncated ? '<p role="status">Amostra limitada de leituras ou viagens. Podem faltar dados no período selecionado.</p>' : ''}
    ${report.unmatchedTrips || report.conflictingTrips ? '<p role="status">Viagens sem associação confirmada: '+report.unmatchedTrips+' · Referências contraditórias: '+report.conflictingTrips+'. Não atribuídas a quilómetros em serviço.</p>' : ''}
    <h3>Totais por matrícula no período</h3>${table(report.vehicles,false)}
    <p class="section-copy">¹ Quilómetros entre duas datas de Lisboa fazem parte do total do período, mas não são distribuídos artificialmente pelos dias. Serviço sem divisão: intervalo inclui recolha e cliente sem leitura na passagem entre fases.</p>
    <details open><summary><strong>Detalhe diário · hora de Lisboa</strong></summary>${table(report.days,true)}</details>
    <p class="section-copy">Uber/Bolt reportado: viagens concluídas agrupadas pela data de conclusão. Reportado não é odómetro; a distância pode estar incompleta.</p>
  </article>`;
}

function renderActivity() {
  selectors.pageTitle.textContent = "Utilização da Frota";

  const periodDays = [1, 7, 30].includes(Number(state.activityPeriodDays)) ? Number(state.activityPeriodDays) : 7;
  state.activityPeriodDays = periodDays;
  const week = state.activityWeek;
  const periodLabel = week === "current" ? "Semana atual · segunda a domingo" : week === "previous" ? "Semana anterior · segunda a domingo" : periodDays === 1 ? "Últimas 24 horas" : `Últimos ${periodDays} dias`;
  const summary = boltActivitySummary(periodDays, Date.now(), week);
  const cartrackDistance = cartrackDistanceSummary(summary.range);
  const mileageReport = FleetMileageReport.build({range:summary.range,snapshots:state.cartrackSnapshots,trips:state.tripRecords,vehicles:state.vehicles});
  const completedTrips = summary.trips.length;
  const buckets = [...summary.grouped.values()];
  const knownDistances = buckets.reduce((sum, day) => sum + day.distanceCount, 0);
  const totalDistance = buckets.reduce((sum, day) => sum + day.distance, 0);

  const cartrackByPlate = new Map((state.cartrackVehicles || []).map(item => [
    String(item.registration || "").toUpperCase(),
    item
  ]));

  const rows = state.vehicles.map(vehicle => {
    const latest = summary.latestByVehicle.get(vehicle.id);
    const trips = summary.trips.filter(trip => trip.vehicleId === vehicle.id);
    const cartrack = cartrackByPlate.get(String(vehicle.plate || "").toUpperCase());
    const distance = trips.reduce((sum, trip) => {
      const value = Number(trip.distance);
      return Number.isFinite(value) ? sum + value : sum;
    }, 0);
    return { vehicle, latest, trips: trips.length, distance, cartrack };
  });

  const dayRows = [...summary.grouped.entries()]
    .sort((a,b) => b[0].localeCompare(a[0]));

  const matchedCartrackRows = rows.filter(row => row.cartrack);
  const matchedRegistrations = new Set(matchedCartrackRows.map(row => String(row.cartrack.registration || "").trim().toUpperCase()));
  const unmatchedCartrack = (state.cartrackVehicles || []).filter(item => !matchedRegistrations.has(String(item.registration || "").trim().toUpperCase()));
  const cartrackRows = [...matchedCartrackRows, ...unmatchedCartrack.map(item => ({ vehicle: { plate: item.registration, brand: "", model: "Sem registo no Fleet" }, cartrack: item }))];
  const cartrackIsStale = item => cartrackTimestampIsStale(item?.eventTs);
  const cartrackSyncIsStale = item => cartrackTimestampIsStale(item?.lastSyncedAt);
  const staleCartrackRows = cartrackRows.filter(row => cartrackIsStale(row.cartrack));
  const statusLabel = cartrackCurrentStateLabel;

  selectors.content.innerHTML = `
    ${heading("Utilização da frota", "Cartrack: última leitura e quilometragem registada. Bolt: atividade e viagens no período selecionado.", `<div class="row-actions"><button class="${week === "current" ? "primary-button" : "secondary-button"}" type="button" data-activity-week="current">Semana atual</button><button class="${week === "previous" ? "primary-button" : "secondary-button"}" type="button" data-activity-week="previous">Semana anterior</button><button class="${!week && periodDays === 1 ? "primary-button" : "secondary-button"}" type="button" data-activity-days="1">24 horas</button><button class="${!week && periodDays === 7 ? "primary-button" : "secondary-button"}" type="button" data-activity-days="7">7 dias</button><button class="${!week && periodDays === 30 ? "primary-button" : "secondary-button"}" type="button" data-activity-days="30">30 dias</button><button class="secondary-button" type="button" data-bolt-activity-sync>Atualizar Bolt</button></div>`)}

    <nav class="activity-shortcuts" aria-label="Consultas de utilização">
      <a href="#activity-conference"><strong>Conferência</strong><span>Motoristas, matrículas e serviços</span></a>
      <a href="#activity-turns"><strong>Turnos</strong><span>Entradas, saídas e quilómetros</span></a>
      <a href="#activity-uber"><strong>Uber</strong><span>Viagens e matrículas importadas</span></a>
      <a href="#activity-bolt"><strong>Bolt</strong><span>Atividade e viagens da plataforma</span></a>
      <a href="#activity-mileage-report"><strong>Quilómetros</strong><span>Conferência diária e semanal</span></a>
      <a href="#activity-cartrack"><strong>Cartrack</strong><span>Leituras e histórico da viatura</span></a>
    </nav>

    <section class="status-strip">
      ${metric("Viaturas Cartrack", (state.cartrackVehicles || []).length)}
      ${metric("Km Cartrack observados", mileageReport.total.observedKm === null ? "—" : mileageReport.total.observedKm.toFixed(1))}
      ${metric("Cartrack sem registo no Fleet", unmatchedCartrack.length)}
      ${metric("Leituras Cartrack antigas", staleCartrackRows.length)}
      ${metric("Eventos Bolt", summary.events.length)}
      ${metric("Viagens Bolt concluídas nos registos", completedTrips)}
      ${metric("Distância Bolt (km)", knownDistances ? totalDistance.toFixed(1) + (knownDistances < completedTrips ? " · Parcial" : "") : "Indisponível")}
    </section>

    <section class="content-grid">
      ${renderFleetMileageReport(mileageReport,periodLabel)}
      <article id="activity-cartrack" class="panel activity-section" tabindex="-1">
        <div class="panel-heading">
          <h2>Última leitura das viaturas</h2>
          <span class="tag ${staleCartrackRows.length ? "expiring" : "active"}">${staleCartrackRows.length ? "Há dados antigos" : "Dados recentes"}</span>
        </div>
        <div class="table-wrap"><table>
          <thead><tr><th>Viatura</th><th>Estado Cartrack</th><th>Odómetro</th><th>Velocidade</th><th>Última leitura</th><th>Sincronização</th></tr></thead>
          <tbody>
            ${cartrackRows.map(row => {
              const item = row.cartrack;
              return `
                <tr>
                  <td><strong>${escapeHtml(row.vehicle.plate)}</strong><br><span class="section-copy">${escapeHtml(row.vehicle.brand)} ${escapeHtml(row.vehicle.model)}</span></td>
                  <td><span class="tag ${cartrackIsStale(item) ? "expiring" : "active"}">${escapeHtml(statusLabel(item))}</span>${cartrackIsStale(item) ? '<br><span class="section-copy">Leitura antiga ou sem data</span>' : ""}</td>
                  <td>${item.odometerKm != null ? Number(item.odometerKm).toFixed(1) + " km" : "—"}</td>
                  <td>${item.speedKmh != null ? Number(item.speedKmh).toFixed(1) + " km/h" : "—"}</td>
                  <td>${item.eventTs ? new Date(item.eventTs).toLocaleString("pt-PT") : "—"}</td>
                  <td><span class="tag ${cartrackSyncIsStale(item) ? "expiring" : "active"}">${cartrackSyncIsStale(item) ? "Desatualizada" : "Recente"}</span><br><span class="section-copy">${item.lastSyncedAt ? new Date(item.lastSyncedAt).toLocaleString("pt-PT") : "Sem sincronização"}</span></td>
                </tr>`;
            }).join("") || emptyRow("Ainda não existem dados Cartrack.")}
          </tbody>
        </table></div>
        <p class="section-copy" style="margin-top:14px">O estado da viatura usa a data da última leitura Cartrack: leituras com mais de 30 minutos, sem data válida ou com data futura são assinaladas. A coluna Sincronização indica separadamente quando o Fleet consultou a Cartrack; uma consulta recente pode trazer uma leitura antiga. O odómetro Cartrack é telemático; a distância Bolt é apresentada separadamente.</p>
      </article>

      <article id="activity-bolt" class="panel activity-section" tabindex="-1">
        <div class="panel-heading"><h2>Atividade Bolt</h2><span class="tag">${escapeHtml(periodLabel)}</span></div>
        ${state.tripHistoryTruncated ? '<p role="status">Histórico parcial. O resumo usa os 5 000 registos mais recentes de viagens Uber e Bolt. Podem faltar serviços no período selecionado.</p>' : ''}
        <p class="section-copy">Dias e semanas em hora de Lisboa. Os totais contam os serviços concluídos com hora registada. A cobertura da importação Bolt no período está por confirmar. Tempos estimados entre leituras de estado, limitados a 24 horas por intervalo; dependem da cobertura dos dados recebidos. Sem histórico de estados, os tempos ficam indisponíveis; viagens sem estados não significam zero horas online.</p>
        <div class="table-wrap"><table>
          <thead><tr><th>Dia</th><th>Online</th><th>Em serviço</th><th>Viagens</th><th>Distância</th></tr></thead>
          <tbody>
            ${dayRows.map(([day, value]) => `
              <tr><td><strong>${escapeHtml(day)}</strong></td><td>${value.coverageMinutes ? (value.onlineMinutes / 60).toFixed(1) + " h · Estimado" : "Indisponível"}</td><td>${value.coverageMinutes ? (value.serviceMinutes / 60).toFixed(1) + " h · Estimado" : "Indisponível"}</td><td>${value.trips}</td><td>${value.distanceCount ? value.distance.toFixed(1) + (value.distanceCount < value.trips ? " · Parcial" : "") : "Indisponível"}</td></tr>
            `).join("") || emptyRow("Ainda não existem dados de atividade Bolt.")}
          </tbody>
        </table></div>
      </article>
      <article class="panel">
        <div class="panel-heading"><h2>Leituras de odómetro por dia</h2><span class="tag">${escapeHtml(periodLabel)}</span></div>
        <p class="section-copy">Detalhe das primeiras e últimas leituras dentro de cada dia, em Lisboa. A conferência acima também conta intervalos válidos entre dias no total do período. Este detalhe não inclui esses intervalos; uma única leitura não permite calcular distância.</p>
        <div class="table-wrap"><table><thead><tr><th>Dia</th><th>Viatura</th><th>Primeira leitura</th><th>Última leitura</th><th>Leituras</th><th>Km observados</th></tr></thead>
        <tbody>${cartrackDistance.rows.map(row=>`<tr><td>${escapeHtml(row.day)}</td><td><strong>${escapeHtml(row.registration)}</strong></td><td>${new Date(row.firstAt).toLocaleTimeString("pt-PT",{timeZone:"Europe/Lisbon"})}<br>${row.firstOdometer.toFixed(1)} km</td><td>${new Date(row.lastAt).toLocaleTimeString("pt-PT",{timeZone:"Europe/Lisbon"})}<br>${row.lastOdometer.toFixed(1)} km</td><td>${row.count}</td><td>${row.distance === null ? `<span class="tag expiring">${row.invalid ? "Rever odómetro" : "Leituras insuficientes"}</span>` : row.distance.toFixed(1)+" km"}</td></tr>`).join("") || '<tr><td colspan="6">Sem leituras Cartrack neste período.</td></tr>'}</tbody></table></div>
      </article>
      ${tripConferencePortal.render()}${nativeShiftPortal.adminPanel()}${renderBoltOnlineRead()}${renderBoltRideHistory()}${renderUberRideHistory()}${renderShiftRegister()}${renderShiftMileage()}
      ${renderCartrackIgnitionHistory()}
    </section>
  `;
}

async function syncCartrack() {
  const button = document.querySelector("[data-cartrack-sync]");
  if (button) { button.disabled = true; button.textContent = "A sincronizar Cartrack…"; }
  try {
    const { data, error } = await supabaseClient.functions.invoke("cartrack-sync", { body: {} });
    if (error) throw error;
    if (!data?.success) throw new Error(data?.error || "A sincronização Cartrack falhou.");
    await loadBackendData(); renderApp();
    showToast("Cartrack ligada: " + (data.vehiclesSaved ?? 0) + " viaturas e " + (data.snapshotsSaved ?? 0) + " estados recebidos.");
  } catch (error) {
    console.error("Cartrack sync error", error);
    showToast(error?.message || "Não foi possível ligar à Cartrack.");
  } finally {
    const currentButton = document.querySelector("[data-cartrack-sync]");
    if (currentButton) { currentButton.disabled = false; currentButton.textContent = "Sincronizar Cartrack"; }
  }
}

async function syncBoltActivity() {
  const button = document.querySelector("[data-bolt-activity-sync]");
  if (button) { button.disabled = true; button.textContent = "A recolher atividade Bolt…"; }
  try {
    const { data, error } = await supabaseClient.functions.invoke("bolt-activity-sync", { body: { days: state.activityPeriodDays || 7 } });
    if (error) throw error;
    if (!data?.ok) throw new Error(data?.error || "A sincronização da atividade Bolt falhou.");
    await loadBackendData(); renderApp();
    showToast(data.stateHistoryAvailable === false ? `Bolt: ${data.tripsPrepared ?? 0} registos de viagens processados. Tempos online indisponíveis nesta consulta.` : `Atividade Bolt atualizada: ${data.eventsPrepared ?? 0} estados e ${data.tripsPrepared ?? 0} registos de viagens processados.`);
  } catch (error) {
    console.error("Bolt activity sync error", error);
    showToast(error?.message || "Não foi possível atualizar a atividade Bolt.");
  } finally {
    const currentButton = document.querySelector("[data-bolt-activity-sync]");
    if (currentButton) { currentButton.disabled = false; currentButton.textContent = "Atualizar atividade Bolt"; }
  }
}

async function syncBolt() {
  const generation = state.sessionGeneration;
  // Serialize confirmations across tabs of this origin. Browsers without
  // Web Locks may consult a receipt or preview, but must not write.
  if (typeof navigator !== "undefined" && navigator.locks?.request) {
    return navigator.locks.request("s2t-fleet-bolt-sync-v1", { ifAvailable: true }, lock => {
      if (!lock) return showToast("Já existe uma consulta Bolt em curso neste navegador.");
      if (generation === state.sessionGeneration) return runBoltSync(true);
    });
  }
  return runBoltSync(false);
}

async function runBoltSync(canWrite) {
  const generation = state.sessionGeneration;
  const button = document.querySelector("[data-bolt-sync]");
  if (button) { button.disabled = true; button.textContent = "A consultar a frota Bolt…"; }
  try {
    const key = "s2t-fleet-bolt-pending-v1";
    const validId = id => typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);
    // Store only the opaque operation UUID, never provider data or credentials.
    // The marker survives logout/reload and is shared by the internal portals.
    let pending = null;
    try { pending = localStorage.getItem(key); } catch { canWrite = false; }
    const unknown = id => new Error("Resultado Bolt não confirmado. Não repita a gravação sem revisão. Referência: " + id);
    const readReceipt = async id => {
      const receipt = await supabaseClient.functions.invoke("bolt-sync", { body: { status_only: true, sync_id: id } }).catch(() => null);
      if (receipt?.error || receipt?.data?.ok !== true || receipt.data.sync_id !== id) throw unknown(id);
      if (receipt.data.state === "rejected") {
        clearPending(id);
        throw new Error("Gravação Bolt recusada sem alterações. Faça uma nova pré-visualização.");
      }
      if (receipt.data.state !== "committed") throw unknown(id);
      return receipt.data;
    };
    const clearPending = id => {
      if (localStorage.getItem(key) === id) localStorage.removeItem(key);
    };
    let data, operationId;
    if (pending !== null) {
      if (!validId(pending)) throw new Error("Referência de sincronização Bolt inválida. Solicite revisão técnica antes de gravar.");
      operationId = pending;
      data = await readReceipt(pending);
    } else {
      const preview = await supabaseClient.functions.invoke("bolt-fleet-preview", { body: {} });
      if (generation !== state.sessionGeneration) return;
      if (preview.error) throw preview.error;
      const result = preview.data;
      if (!result?.ok || result.mode !== "dry_run" || result.writesPerformed !== false ||
          !Number.isSafeInteger(result.driversReceived) || result.driversReceived < 0 ||
          !Number.isSafeInteger(result.vehiclesReceived) || result.vehiclesReceived < 0) {
        throw new Error("Não foi possível confirmar a pré-visualização Bolt.");
      }
      const totals = `Frota Bolt: ${result.driversReceived} motoristas e ${result.vehiclesReceived} viaturas.`;
      if (result.writeConfirmationAvailable !== true || !canWrite || !window.confirm(totals + " Confirmar a sincronização com o Fleet?")) {
        showToast(totals + " Consulta concluída sem gravações." + (result.writeConfirmationAvailable === true && !canWrite ? " Este navegador não permite a proteção necessária para gravar." : ""));
        return;
      }
      if (!validId(result.sync_id) || typeof result.snapshot_digest !== "string" || !/^[0-9a-f]{64}$/.test(result.snapshot_digest)) {
        throw new Error("A pré-visualização Bolt não suporta ainda a sincronização segura.");
      }
      if (generation !== state.sessionGeneration) return;
      if (localStorage.getItem(key) !== null) throw new Error("Existe uma sincronização Bolt pendente. Consulte o resultado primeiro.");
      operationId = result.sync_id;
      localStorage.setItem(key, operationId);
      if (localStorage.getItem(key) !== operationId) throw new Error("Não foi possível guardar a referência Bolt. Gravação bloqueada.");
      let rejected;
      try {
        const applied = await supabaseClient.functions.invoke("bolt-sync", { body: {
          confirm_write: true, sync_id: operationId, snapshot_digest: result.snapshot_digest
        } });
        if (applied.error || applied.data?.ok !== true || applied.data.sync_id !== operationId) {
          const refusal = applied.data || await applied.error?.context?.json?.().catch(() => null);
          if (refusal?.sync_id === operationId && refusal.writesPerformed === false &&
              ["BOLT_SNAPSHOT_CHANGED","BOLT_SYNC_WRITES_DISABLED","BOLT_PREVIEW_REQUIRED","BOLT_OPERATION_BUSY"].includes(refusal.code)) {
            rejected = refusal.code;
          }
          throw new Error("Não foi possível confirmar a gravação.");
        }
        data = applied.data;
      } catch {
        if (generation !== state.sessionGeneration) return;
        if (rejected) {
          clearPending(operationId);
          throw new Error("Gravação Bolt recusada sem alterações. Faça uma nova pré-visualização.");
        }
        data = await readReceipt(operationId);
      }
    }
    if (generation !== state.sessionGeneration) return;
    clearPending(operationId);
    if (!data?.ok) throw new Error(data?.error || "A sincronização Bolt falhou.");
    await loadBackendData();
    if (generation !== state.sessionGeneration) return;
    renderApp();
    const drivers = data.drivers || {};
    const vehicles = data.vehicles || {};
    const assignments = data.assignments || null;
    if (assignments) {
      const created = Number(assignments.created || 0);
      const conflicts = Number(assignments.conflictsRequiringReview || 0);
      const summary = `Bolt sincronizada: ${drivers.active ?? drivers.received ?? 0} motoristas, ${vehicles.active ?? vehicles.received ?? 0} viaturas; ${created} novas associações.`;
      showToast(conflicts > 0 ? `${summary} Atenção: ${conflicts} conflitos de associação precisam de revisão manual.` : summary);
    } else {
      const legacyAssignments = Number(data.assignmentsUpdated || 0);
      showToast(`Bolt sincronizada: ${drivers.active ?? drivers.received ?? 0} motoristas ativos, ${vehicles.active ?? vehicles.received ?? 0} viaturas ativas e ${legacyAssignments} associações.`);
    }
  } catch (error) {
    if (generation !== state.sessionGeneration) return;
    console.error("Bolt sync error", error);
    showToast(error?.message || "Não foi possível sincronizar a Bolt.");
  } finally {
    const currentButton = document.querySelector("[data-bolt-sync]");
    if (currentButton) { currentButton.disabled = false; currentButton.textContent = "Consultar frota Bolt"; }
  }
}

async function reviewBoltRecovery(cancel = false) {
  const generation = state.sessionGeneration;
  const isCurrentAdmin = () => generation === state.sessionGeneration &&
    state.profile?.role === "admin" && state.profile?.status === "Ativo";
  if (!isCurrentAdmin()) return;
  const panel = document.querySelector("[data-bolt-recovery-panel]");
  if (!panel) return;
  const status = panel.querySelector("[data-bolt-recovery-status]");
  const lookup = panel.querySelector("[data-bolt-recovery-lookup]");
  const action = panel.querySelector("[data-bolt-recovery-cancel]");
  const reason = panel.querySelector("[data-bolt-recovery-reason]");
  const current = () => isCurrentAdmin() && document.querySelector("[data-bolt-recovery-panel]") === panel;
  if (lookup.disabled) return;
  const id = action.dataset.syncId;
  const validId = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
  if (cancel && (action.disabled || !validId(id) ||
      !["interrupted_request","confirmed_rollback","administrative_review"].includes(reason.value))) return;
  const selectedReason = reason.value;
  if (cancel && !window.confirm("Cancelar a operação pendente " + id +
      "? Uma gravação já concluída não será desfeita. A decisão ficará na auditoria.")) return;
  if (!current()) return;
  lookup.disabled = true;
  action.disabled = true;
  delete action.dataset.syncId;
  status.textContent = cancel ? "A confirmar o resultado…" : "A consultar operações pendentes…";
  try {
    let result;
    if (cancel) {
      try {
        result = await supabaseClient.functions.invoke("bolt-sync", {body:{
          cancel_pending:true,confirm_recovery:true,sync_id:id,reason:selectedReason
        }});
      } catch { result = null; }
      if (!current()) return;
      if (result?.error || result?.data?.ok !== true || result.data.sync_id !== id ||
          !["committed","rejected"].includes(result.data.state)) {
        // A lost response is not evidence that cancellation failed. Never retry
        // cancellation automatically; ask only for the durable status.
        result = await supabaseClient.functions.invoke("bolt-sync", {body:{status_only:true,sync_id:id}});
      }
      if (!current()) return;
      if (result?.error || result?.data?.ok !== true || result.data.sync_id !== id ||
          !["committed","rejected"].includes(result.data.state)) {
        status.textContent = "Resultado não confirmado. Consulte novamente antes de agir. Referência: " + id;
        return;
      }
      try {
        const key = "s2t-fleet-bolt-pending-v1";
        if (localStorage.getItem(key) === id) localStorage.removeItem(key);
      } catch { /* Local marker remains recoverable from the server. */ }
      status.textContent = result.data.state === "committed"
        ? "A operação já estava concluída. Nenhuma gravação foi anulada."
        : "Operação encerrada sem gravação. Pode fazer nova consulta Bolt.";
      return;
    }
    result = await supabaseClient.functions.invoke("bolt-sync", {body:{pending_only:true}});
    if (!current()) return;
    if (result.error || result.data?.ok !== true) throw new Error("Consulta inválida");
    if (result.data.state === "none") {
      let localId = null;
      try { localId = localStorage.getItem("s2t-fleet-bolt-pending-v1"); } catch { /* No local reference available. */ }
      if (!validId(localId)) {
        status.textContent = "Não existe uma operação Bolt pendente no servidor.";
        return;
      }
      const recoveryAvailable = result.data.recoveryAvailable === true;
      const receipt = await supabaseClient.functions.invoke("bolt-sync", {body:{status_only:true,sync_id:localId}});
      if (!current()) return;
      if (receipt.error || receipt.data?.ok !== true || receipt.data.sync_id !== localId ||
          !["committed","rejected","unknown"].includes(receipt.data.state)) throw new Error("Consulta inválida");
      if (["committed","rejected"].includes(receipt.data.state)) {
        try {
          if (localStorage.getItem("s2t-fleet-bolt-pending-v1") === localId) localStorage.removeItem("s2t-fleet-bolt-pending-v1");
        } catch { /* Local marker remains recoverable. */ }
        status.textContent = receipt.data.state === "committed"
          ? "A operação já estava concluída. Nenhuma gravação foi anulada."
          : "Operação encerrada sem gravação. Pode fazer nova consulta Bolt.";
        return;
      }
      status.textContent = "Referência local sem resultado confirmado: " + localId +
        (recoveryAvailable ? ". Se necessário, confirme o encerramento para impedir uma gravação atrasada." : ". Recuperação bloqueada no servidor.");
      if (recoveryAvailable) {
        action.dataset.syncId = localId;
        action.disabled = false;
      }
      return;
    }
    if (result.data.state !== "pending" || !validId(result.data.sync_id) ||
        typeof result.data.created_at !== "string" || !Number.isFinite(Date.parse(result.data.created_at))) throw new Error("Resposta inválida");
    status.textContent = "Operação pendente: " + result.data.sync_id + " · " +
      new Date(result.data.created_at).toLocaleString("pt-PT") +
      (result.data.recoveryAvailable === true ? ". Se necessário, selecione o motivo e confirme o cancelamento." : ". Recuperação bloqueada no servidor.");
    if (result.data.recoveryAvailable === true) {
      action.dataset.syncId = result.data.sync_id;
      action.disabled = false;
    }
  } catch {
    if (current()) status.textContent = "Não foi possível confirmar o estado Bolt. Consulte novamente.";
  } finally {
    if (current()) lookup.disabled = false;
  }
}

async function syncUber() {
  const button = document.querySelector("[data-uber-sync]");
  if (button) { button.disabled = true; button.textContent = "A sincronizar Uber…"; }
  try {
    const { data, error } = await supabaseClient.functions.invoke("uber-sync", { body: {} });
    if (error) throw error;
    if (!data?.ok) throw new Error(data?.error || "A sincronização Uber falhou.");
    await loadBackendData();
    renderApp();
    const drivers = data.drivers || {};
    const vehicles = data.vehicles || {};
    const assignments = Number(data.assignmentsUpdated || 0);
    showToast(`Uber sincronizada: ${drivers.active ?? drivers.received ?? 0} motoristas ativos, ${vehicles.active ?? vehicles.received ?? 0} viaturas ativas e ${assignments} associações.`);
  } catch (error) {
    console.error("Uber sync error", error);
    showToast(error?.message || "Não foi possível sincronizar a Uber.");
  } finally {
    const currentButton = document.querySelector("[data-uber-sync]");
    if (currentButton) { currentButton.disabled = false; currentButton.textContent = "Sincronizar Uber agora"; }
  }
}

function inferUberReportPeriod(fileName) {
  const match = String(fileName || "").match(/(20\d{6})-(20\d{6})/);
  if (!match) return { start: "", end: "" };
  const iso = value => `${value.slice(0,4)}-${value.slice(4,6)}-${value.slice(6,8)}`;
  const start = iso(match[1]), end = iso(match[2]);
  const validDate = value => {
    const date = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  };
  if (!validDate(start) || !validDate(end) || start > end) return { start: "", end: "" };
  return { start, end };
}

async function importUberReport(type, input, periodStart = "", periodEnd = "", dryRun = false) {
  const generation = state.sessionGeneration;
  const actor = state.sessionUserId;
  const isCurrent = () => actor && state.sessionGeneration === generation &&
    state.sessionUserId === actor && state.profile?.id === actor &&
    state.profile.role === "admin" && state.profile.status === "Ativo";
  if (!isCurrent()) return;
  if (state.uberReportImport?.generation === generation) {
    throw new Error("Já existe uma importação ou pré-visualização Uber em curso.");
  }
  const operation = { generation };
  state.uberReportImport = operation;
  try {
    const file = input?.files?.[0];
    if (!file) throw new Error("Selecione um ficheiro CSV.");
    const inferred = inferUberReportPeriod(file.name);
    const text = await file.text();
    if (!isCurrent()) return;
    const inferredPeriod = { start: periodStart || inferred.start, end: periodEnd || inferred.end };
    if (type === "activity" && (!inferredPeriod.start || !inferredPeriod.end)) {
      throw new Error("O CSV de atividade precisa de um período válido no nome: AAAAMMDD-AAAAMMDD. A importação não foi guardada.");
    }
    const { data: sessionData, error: sessionError } = await supabaseClient.auth.getSession();
    if (!isCurrent()) return;
    if (sessionError) throw sessionError;
    const session = sessionData?.session;
    if (!session?.access_token || session.user?.id !== actor) {
      throw new Error("Sessão alterada. Volte a selecionar o relatório Uber.");
    }
    // Pin the bearer to the actor that selected the CSV. A later auth refresh or
    // account switch must never submit the old CSV under a newly selected account.
    const headers = { "Content-Type": "text/csv", Authorization: "Bearer " + session.access_token };
    if (type === "trip_activity" && !dryRun) {
      const previewQuery = new URLSearchParams({ type, dry_run: "true" });
      if (inferredPeriod.start) previewQuery.set("period_start", inferredPeriod.start);
      if (inferredPeriod.end) previewQuery.set("period_end", inferredPeriod.end);
      const { data: previewData, error: previewError } = await supabaseClient.functions.invoke("uber-report-import?" + previewQuery.toString(), {
        body: text,
        headers
      });
      if (!isCurrent()) return;
      if (previewError) throw previewError;
      if (!previewData?.ok) throw new Error(previewData?.error || "Não foi possível validar o CSV de viagens antes da importação.");
      const preview = previewData.result || {};
      if (Number(preview.validTrips || 0) <= 0) {
        throw new Error("Importação bloqueada: a pré-visualização não encontrou viagens válidas.");
      }
      const confirmation = [
        "CONFIRMAR IMPORTAÇÃO DE VIAGENS UBER",
        "",
        "Linhas no CSV: " + (preview.totalRows ?? 0),
        "Viagens válidas: " + (preview.validTrips ?? 0),
        "Viagens únicas: " + (preview.uniqueTrips ?? 0),
        "Linhas repetidas no CSV (serão deduplicadas): " + (preview.duplicateRowsInCsv ?? 0),
        "Já existentes (serão atualizadas sem duplicar): " + (preview.alreadyImported ?? 0),
        "Novas viagens previstas: " + (preview.newTrips ?? 0),
        "Associadas a motoristas: " + (preview.linkedDrivers ?? 0),
        "Sem motorista associado: " + (preview.unlinkedDrivers ?? 0),
        "Associadas a viaturas: " + (preview.linkedVehicles ?? 0),
        "Sem viatura associada: " + (preview.unlinkedVehicles ?? 0),
        "",
        "ATENÇÃO: viagens sem motorista/viatura associado serão importadas sem essa ligação. Importa primeiro o Estado do motorista Uber para melhorar a correspondência.",
        "Confirma apenas se reviu estes números."
      ].join("\n");
      if (!window.confirm(confirmation)) return;
    }
    if (type === "status" && !dryRun) {
      const previewQuery = new URLSearchParams({ type, dry_run: "true" });
      if (inferredPeriod.start) previewQuery.set("period_start", inferredPeriod.start);
      if (inferredPeriod.end) previewQuery.set("period_end", inferredPeriod.end);
      const { data: previewData, error: previewError } = await supabaseClient.functions.invoke("uber-report-import?" + previewQuery.toString(), {
        body: text,
        headers
      });
      if (!isCurrent()) return;
      if (previewError) throw previewError;
      if (!previewData?.ok) throw new Error(previewData?.error || "Não foi possível validar o CSV antes da importação.");
      const preview = previewData.result || {};
      if (Number(preview.ambiguousMatches || 0) > 0 || Number(preview.duplicateUuidRows || 0) > 0) {
        throw new Error("Importação bloqueada por segurança: foram detetadas " + (preview.ambiguousMatches || 0) + " correspondências ambíguas e " + (preview.duplicateUuidRows || 0) + " linhas com UUID repetido. Corrija/reveja o CSV e volte a pré-visualizar antes de importar.");
      }
      const confirmation = [
        "CONFIRMAR IMPORTAÇÃO DO ESTADO UBER",
        "",
        "Linhas no CSV: " + (preview.totalRows ?? 0),
        "Linha(s) da própria empresa a ignorar: " + (preview.organizationRowsSkipped ?? 0),
        "Motoristas elegíveis (ACTIVE/ACCEPTED): " + (preview.eligibleRows ?? 0),
        "Motoristas existentes a atualizar: " + (preview.matchedExisting ?? 0),
        "Novos registos previstos: " + (preview.wouldCreate ?? 0),
        "Registos ignorados (estado não elegível ou UUID em falta): " + (preview.skippedRows ?? 0),
        "",
        "ATENÇÃO: nos motoristas correspondentes, a importação pode atualizar o UUID Uber, nome, email e telefone com os valores do relatório.",
        "Só serão sincronizados registos ACTIVE/ACCEPTED com UUID válido.",
        "Registos em espera/rejeitados ou sem UUID serão ignorados e não serão marcados como ativos.",
        "Só prossiga se reviu o relatório e aceita estas alterações.",
        "",
        "Não serão importados CSVs com correspondências ambíguas ou UUIDs repetidos."
      ].join("\n");
      if (!window.confirm(confirmation)) return;
    }
    if (!isCurrent()) return;
    const query = new URLSearchParams({ type });
    const start = periodStart || inferred.start;
    const end = periodEnd || inferred.end;
    if (start) query.set("period_start", start);
    if (end) query.set("period_end", end);
    if (dryRun) query.set("dry_run", "true");
    const { data, error } = await supabaseClient.functions.invoke("uber-report-import?" + query.toString(), {
      body: text,
      headers
    });
    if (!isCurrent()) return;
    if (error) throw error;
    if (!data?.ok) throw new Error(data?.error || "Não foi possível importar o relatório Uber.");
    if (dryRun) {
      const result = data.result || {};
      const lines = type === "status" ? [
        "PRÉ-VISUALIZAÇÃO — ESTADO DOS MOTORISTAS UBER",
        "",
        `Linhas no CSV: ${result.totalRows ?? 0}`,
        `Linha(s) da própria empresa ignorada(s): ${result.organizationRowsSkipped ?? 0}`,
        `Motoristas elegíveis (ACTIVE/ACCEPTED): ${result.eligibleRows ?? 0}`,
        `Correspondências com motoristas existentes: ${result.matchedExisting ?? 0}`,
        `Novos registos que seriam criados: ${result.wouldCreate ?? 0}`,
        `Correspondências ambíguas (rever antes de importar): ${result.ambiguousMatches ?? 0}`,
        `Linhas ignoradas por estado/UUID: ${result.skippedRows ?? 0}`,
        `UUIDs repetidos no CSV: ${result.duplicateUuidRows ?? 0}`,
        "",
        "Esta pré-visualização não guardou nem alterou dados."
      ] : [
        "PRÉ-VISUALIZAÇÃO — VIAGENS UBER",
        "",
        `Linhas no CSV: ${result.totalRows ?? 0}`,
        `Viagens válidas: ${result.validTrips ?? 0}`,
        `Viagens únicas: ${result.uniqueTrips ?? 0}`,
        `Linhas repetidas no próprio CSV: ${result.duplicateRowsInCsv ?? 0}`,
        `Já existentes na base de dados: ${result.alreadyImported ?? 0}`,
        `Novas viagens previstas: ${result.newTrips ?? 0}`,
        `Associadas a motoristas: ${result.linkedDrivers ?? 0}`,
        `Sem motorista associado: ${result.unlinkedDrivers ?? 0}`,
        `Associadas a viaturas: ${result.linkedVehicles ?? 0}`,
        `Sem viatura associada: ${result.unlinkedVehicles ?? 0}`,
        `Viagens concluídas: ${result.completedTrips ?? 0}`,
        "",
        "Esta pré-visualização não guardou nem alterou dados."
      ];
      alert(lines.join("\n"));
      return data;
    }
    try {
      await loadBackendData();
      if (!isCurrent()) return;
      renderApp();
    } catch {
      if (isCurrent()) showToast("Relatório Uber guardado, mas não foi possível atualizar a lista. Atualize a página antes de repetir a importação.");
      return;
    }
    const saved = data.result?.saved ?? 0;
    if (type === "status") showToast(`Uber: ${data.result?.matched ?? 0} atualizados, ${data.result?.created ?? 0} novos; ${data.result?.organizationRowsSkipped ?? 0} linha(s) da empresa ignorada(s).`);
    else if (type === "trip_activity") showToast(`Uber: ${saved} viagens importadas; ${data.result?.linkedDrivers ?? 0} ligadas a motoristas e ${data.result?.linkedVehicles ?? 0} a viaturas; ${data.result?.duplicateRowsInCsv ?? 0} linhas repetidas ignoradas.`);
    else showToast(`Relatório Uber importado: ${saved} registos.`);
  } catch (error) {
    if (isCurrent()) throw error;
  } finally {
    if (state.uberReportImport === operation) state.uberReportImport = null;
  }
}

function renderSettings() {
  selectors.pageTitle.textContent = "Configurações";
  const boltDrivers = state.drivers.filter(driver => driver.boltDriverUuid).length;
  const boltVehicles = state.vehicles.filter(vehicle => vehicle.boltVehicleUuid).length;
  const lastBoltSync = [...state.drivers, ...state.vehicles].map(item => item.boltLastSyncedAt).filter(Boolean).sort().pop();
  const uberDrivers = state.drivers.filter(driver => driver.uberDriverUuid).length;
  const uberVehicles = state.vehicles.filter(vehicle => vehicle.uberVehicleUuid).length;
  const lastUberSync = [...state.drivers, ...state.vehicles].map(item => item.uberLastSyncedAt).filter(Boolean).sort().pop();
  const uberTripRecords = state.tripRecords.filter(item => item.platform === "uber");
  const lastUberTrip = uberTripRecords.map(item => item.observedAt).filter(Boolean).sort().pop();

  selectors.content.innerHTML = `
    ${heading("Configurações", "Segurança, palavras-passe e integrações.", "")}
    <section class="content-grid">
      <article class="panel">
        <div class="panel-heading"><h2>Segurança</h2><span class="tag active">Ativo</span></div>
        <div class="settings-list">
          <div class="settings-row"><strong>Administrador único</strong><span class="tag active">Configurado</span></div>
          <div class="settings-row"><strong>Motoristas sem edição crítica</strong><span class="tag active">Configurado</span></div>
          <div class="settings-row"><strong>Recuperação de palavra-passe pelo Administrador</strong><span class="tag active">Configurado</span></div>
        </div>
      </article>
      <article class="panel">
        <div class="panel-heading"><h2>Integrações</h2><span class="tag active">Bolt preparada</span></div>
        <div class="integration-card">
          <div class="panel-heading">
            <div>
              <strong>🟢 Bolt Fleet</strong>
              <p class="section-copy">Sincronização de motoristas, viaturas e associação motorista ↔ viatura.</p>
            </div>
            <span class="tag active">API</span>
          </div>
          <div class="settings-list">
            <div class="settings-row"><strong>Motoristas Bolt no Portal</strong><span>${boltDrivers}</span></div>
            <div class="settings-row"><strong>Viaturas Bolt no Portal</strong><span>${boltVehicles}</span></div>
            <div class="settings-row"><strong>Última sincronização</strong><span>${lastBoltSync ? new Date(lastBoltSync).toLocaleString("pt-PT") : "Ainda não executada"}</span></div>
          </div>
          <div class="integration-note">
            <strong>Credenciais seguras no Supabase</strong>
            <p>O Portal usa a API Fleet Integration da Bolt com OAuth Client Credentials. O Client Secret nunca fica no navegador.</p>
          </div>
          <button class="primary-button" type="button" data-bolt-sync>Consultar frota Bolt</button>
          <div class="integration-note" data-bolt-recovery-panel>
            <strong>Recuperação de sincronização Bolt</strong>
            <p data-bolt-recovery-status role="status" aria-live="polite">Consulte uma operação pendente sem contactar a Bolt.</p>
            <button class="secondary-button" type="button" data-bolt-recovery-lookup>Consultar operação pendente</button>
            <label>Motivo da resolução
              <select data-bolt-recovery-reason>
                <option value="administrative_review">Revisão administrativa</option>
                <option value="interrupted_request">Pedido interrompido</option>
                <option value="confirmed_rollback">Reversão confirmada</option>
              </select>
            </label>
            <button class="secondary-button" type="button" data-bolt-recovery-cancel disabled>Cancelar operação pendente</button>
          </div>
        </div>
        <div class="settings-list">
          <div class="settings-row"><strong>Google Drive</strong><span class="tag active">Ligado</span></div>
          <div class="settings-row"><strong>S2T SmartDocs</strong><span class="tag active">Ativo no Portal</span></div>
          <div class="integration-card">
            <div class="panel-heading">
              <div>
                <strong>Cartrack</strong>
                <p class="section-copy">Sincronização segura da lista de viaturas, estado atual e odómetro da telemática.</p>
              </div>
              <span class="tag active">API</span>
            </div>
            <div class="settings-list">
              <div class="settings-row"><strong>Viaturas Cartrack no Portal</strong><span>${state.cartrackVehicles.length}</span></div>
              <div class="settings-row"><strong>Última sincronização</strong><span>${state.cartrackVehicles.length ? new Date(Math.max(...state.cartrackVehicles.map(item => new Date(item.lastSyncedAt || 0).getTime()))).toLocaleString("pt-PT") : "Ainda não executada"}</span></div>
            </div>
            <div class="integration-note">
              <strong>Dados utilizados</strong>
              <p>Apenas viaturas, odómetro atual e estado atual (movimento/parado). Não usamos localização, percursos ou telemetria histórica.</p>
            </div>
            <button class="secondary-button" type="button" data-cartrack-sync>Sincronizar Cartrack</button>
          </div>
          <div class="integration-card">
            <div class="panel-heading">
              <div>
                <strong>Uber Fleet</strong>
                <p class="section-copy">Importação de motoristas, viaturas e associação motorista ↔ viatura.</p>
              </div>
              <span class="tag expiring">Acesso pendente</span>
            </div>
            <div class="settings-list">
              <div class="settings-row"><strong>Motoristas Uber no Portal</strong><span>${uberDrivers}</span></div>
              <div class="settings-row"><strong>Viaturas Uber no Portal</strong><span>${uberVehicles}</span></div>
              <div class="settings-row"><strong>Viagens Uber importadas</strong><span>${state.uberTripCount}</span></div>
              <div class="settings-row"><strong>Último registo de viagem</strong><span>${lastUberTrip ? new Date(lastUberTrip).toLocaleString("pt-PT") : "Ainda sem viagens importadas"}</span></div>
              <div class="settings-row"><strong>Última sincronização</strong><span>${lastUberSync ? new Date(lastUberSync).toLocaleString("pt-PT") : "Ainda não executada"}</span></div>
              <div class="settings-row"><strong>Backend de sincronização</strong><span class="tag active">Preparado</span></div>
            </div>
            <div class="integration-note">
              <strong>Fleet Hub / Relatórios</strong>
              <p>O relatório <strong>Estado do motorista</strong> atualiza o estado Uber e o UUID de cada motorista. O relatório <strong>Atividade do motorista</strong> guarda viagens e tempos do período.</p>
              <p>O importador usa o UUID Uber e, quando necessário, email/telefone para fazer a correspondência sem duplicar motoristas.</p>
              <p class="warning-note"><strong>Antes de importar:</strong> os registos que correspondam a motoristas existentes podem também atualizar o nome, email e telefone com os valores do relatório Uber. Pré-visualiza primeiro e confirma os dados antes de importar.</p>
            </div>
            <div class="settings-list">
              <label class="file-upload-row">Estado do motorista (CSV)
                <input id="uberStatusCsv" type="file" accept=".csv,text/csv">
              </label>
              <button class="secondary-button" type="button" data-uber-import-status>Importar estado Uber</button>
              <button class="secondary-button" type="button" data-uber-preview-status>Pré-visualizar estado Uber (sem guardar)</button>

              <label class="file-upload-row">Atividade do motorista (CSV)
                <input id="uberActivityCsv" type="file" accept=".csv,text/csv">
              </label>
              <button class="secondary-button" type="button" data-uber-import-activity>Importar atividade Uber</button>

              <label class="file-upload-row">Viagens individuais (CSV)
                <input id="uberTripActivityCsv" type="file" accept=".csv,text/csv">
              </label>
              <button class="secondary-button" type="button" data-uber-import-trip-activity>Importar viagens Uber</button>
              <button class="secondary-button" type="button" data-uber-preview-trip-activity>Pré-visualizar CSV (sem guardar)</button>

              <label class="file-upload-row">Desempenho do veículo (CSV)
                <input id="uberVehiclePerformanceCsv" type="file" accept=".csv,text/csv">
              </label>
              <button class="secondary-button" type="button" data-uber-import-vehicle-performance>Importar desempenho do veículo</button>

              <label class="file-upload-row">Tempo e distância do veículo (CSV)
                <input id="uberVehicleTimeDistanceCsv" type="file" accept=".csv,text/csv">
              </label>
              <button class="secondary-button" type="button" data-uber-import-vehicle-time-distance>Importar tempo e distância do veículo</button>

              <label class="file-upload-row">Tempo e distância do motorista (CSV)
                <input id="uberDriverTimeDistanceCsv" type="file" accept=".csv,text/csv">
              </label>
              <button class="secondary-button" type="button" data-uber-import-driver-time-distance>Importar tempo e distância do motorista</button>

              <label class="file-upload-row">Qualidade do motorista (CSV)
                <input id="uberDriverQualityCsv" type="file" accept=".csv,text/csv">
              </label>
              <button class="secondary-button" type="button" data-uber-import-driver-quality>Importar qualidade do motorista</button>

              <label class="file-upload-row">Pagamentos de motorista (CSV)
                <input id="uberDriverPaymentsCsv" type="file" accept=".csv,text/csv">
              </label>
              <button class="secondary-button" type="button" data-uber-import-driver-payments>Importar pagamentos de motorista</button>

              <p class="section-copy">O período é lido automaticamente do nome do ficheiro quando estiver no formato AAAAMMDD-AAAAMMDD.</p>
            </div>
            <button class="secondary-button" type="button" data-uber-sync title="Sincronizar a frota Uber agora">Sincronizar Uber agora</button>
          </div>
          <div class="settings-row"><strong>Gestão de Revisões</strong><span class="tag">Preparado</span></div>
          <div class="settings-row"><strong>Gestão de Inspeções</strong><span class="tag">Preparado</span></div>
        </div>
      </article>
      <article class="panel recruiter-config">
        <div class="panel-heading"><h2>S2T AI Recruiter</h2><span class="tag active">Editável</span></div>
        <form id="recruiterConfigForm" class="config-form">
          <label>Requisitos de recrutamento<textarea name="requirements" rows="5">${escapeHtml(state.recruitmentConfig.requirements.join("\n"))}</textarea></label>
          <label>Perguntas frequentes e respostas<textarea name="faqs" rows="8">${escapeHtml(state.recruitmentConfig.faqs.map(item => `${item.q} | ${item.a}`).join("\n"))}</textarea></label>
          <button class="primary-button" type="submit">Guardar configuração da IA</button>
        </form>
      </article>
    </section>
  `;
}

function renderAccount() {
  selectors.pageTitle.textContent = "Minha Conta";
  const user = currentUser();
  selectors.content.innerHTML = `
    ${heading("Minha Conta", user.role === "admin" ? "Pode alterar a sua palavra-passe." : "Se se esquecer da palavra-passe, peça uma nova ao administrador.", user.role === "admin" ? `<button class="primary-button" type="button" data-open="password">Alterar palavra-passe</button>` : `<button class="secondary-button" type="button" data-request-password>Copiar mensagem ao administrador</button>`)}
    <article class="panel">
      <h2>${escapeHtml(user.name)}</h2>
      <p class="section-copy">${escapeHtml(user.email)} · ${escapeHtml(user.phone)}</p>
    </article>
  `;
}

function heading(title, copy, actions) {
  return `<section class="section-heading"><div><p class="eyebrow">${currentUser().role === "admin" ? "Administrador" : "Motorista"}</p><h2>${escapeHtml(title)}</h2><p class="section-copy">${escapeHtml(copy)}</p></div><div class="button-row">${actions}</div></section>`;
}

function emptyRow(message) {
  return `<tr><td colspan="8">${escapeHtml(message)}</td></tr>`;
}

function emptyCard(message) {
  return `<article class="empty-state">${escapeHtml(message)}</article>`;
}

function openVehicleDocumentModal(vehicleId, docType = "") {
  if (!openModal("document", "", { scope: "vehicle" })) return;
  const vehicleSelect = selectors.modalFields.querySelector('[name="vehicleId"]');
  const typeSelect = selectors.modalFields.querySelector('[name="type"]');
  if (vehicleSelect) vehicleSelect.value = vehicleId;
  if (typeSelect && docType) typeSelect.value = docType;
  state.smartPreview = { vehicleId, driverId: "", scope: "vehicle" };
}

function openDriverDocumentModal(driverId, docType = "") {
  if (!openModal("document", "", { scope: "driver" })) return;
  const driverSelect = selectors.modalFields.querySelector('[name="driverId"]');
  const typeSelect = selectors.modalFields.querySelector('[name="type"]');
  if (driverSelect) driverSelect.value = driverId;
  if (typeSelect && docType) typeSelect.value = docType;
  state.smartPreview = { vehicleId: "", driverId, scope: "driver" };
}

function hasUnresolvedDocumentSave() {
  // Both the Drive response-loss receipt and a confirmed Drive upload whose
  // database/viewer save has not finished also have a browser-local receipt.
  return Boolean(state.pendingDriveUploadRequest?.uploadAttempted ||
    state.pendingDocumentUpload?.driveData?.fileId);
}

function allowAdminModalClose(event) {
  if (state.modalSaveInFlight) {
    event?.preventDefault();
    return false;
  }
  if (hasUnresolvedDocumentSave()) {
    const abandon = window.confirm(
      "Existe um carregamento de documento por confirmar. Se sair, terá de selecionar novamente o mesmo ficheiro, destino e dados para verificar a tentativa. Quer mesmo sair?"
    );
    if (!abandon) {
      event?.preventDefault();
      return false;
    }
    // Only the in-memory receipts are discarded; the browser journal remains.
    state.pendingDriveUploadRequest = null;
    state.pendingDocumentUpload = null;
  }
  return true;
}

function openModal(type, id = "", options = {}) {
  // Never replace the form while a request runs, or silently discard an
  // ambiguous Drive/SQL receipt from the preceding form.
  if (!allowAdminModalClose()) return false;
  state.editing = { type, id };
  state.pendingDocumentUpload = null; // A new form must not reuse a previous upload receipt.
  state.pendingDriveUploadRequest = null; // The browser journal can recover an ambiguous upload in a new form.
  if (type === "document") {
    const existing = state.documents.find(item => item.id === id);
    state.editing.documentRevision = existing?.editRevision;
    state.documentContext = options.scope || (existing?.vehicleId ? "vehicle" : existing?.driverId ? "driver" : "company");
  }
  const title = { driver: "motorista", vehicle: "veículo", document: "documento", "admin-password": "palavra-passe do motorista" }[type];
  const action = type === "admin-password" ? "Definir" : id ? "Editar" : type === "document" ? "Carregar" : "Criar";
  selectors.modalTitle.textContent = `${action} ${title}`;
  selectors.modalFields.innerHTML = modalFields(type, id);
  const submit = selectors.form.querySelector('button[type="submit"]');
  submit.disabled = false;
  submit.textContent = "Guardar";
  selectors.modal.showModal();
  if (type === "document") wireSmartDocsUpload();
  return true;
}

function modalFields(type, id) {
  if (type === "driver") {
    const driver = state.drivers.find(item => item.id === id) || {};
    const setupPassword = !id ? `<div class="smartdocs-box span-full"><strong>Acesso do motorista</strong><p>Defina a palavra-passe e entregue-a diretamente ao motorista.</p></div>${field("password", "Palavra-passe inicial", "", "password", true)}${field("passwordConfirm", "Confirmar palavra-passe", "", "password", true)}` : "";
    return [
      field("name", "Nome completo", driver.name),
      field("email", "Email", driver.email, "email"),
      field("phone", "Telemóvel", driver.phone, "tel"),
      selectField("status", "Estado", ["Ativo", "Inativo"], driver.status || "Ativo"), setupPassword
    ].join("");
  }

  if (type === "admin-password") {
    const driver = state.drivers.find(item => item.id === id) || {};
    return [`<div class="smartdocs-box span-full"><strong>Administrador</strong><p>Defina uma nova palavra-passe para ${escapeHtml(driver.name || "o motorista")}. Entregue-a diretamente ao motorista.</p></div>`, field("password", "Nova palavra-passe", "", "password", true), field("passwordConfirm", "Confirmar palavra-passe", "", "password", true)].join("");
  }
  if (type === "vehicle") {
    const vehicle = state.vehicles.find(item => item.id === id) || {};
    return [
      vehicle.id && state.profile?.role === "admin" && state.profile.status === "Ativo"
        ? `<button class="secondary-button" type="button" data-acquisition="${escapeHtml(vehicle.id)}">Dados de aquisição</button><button class="secondary-button" type="button" data-sale="${escapeHtml(vehicle.id)}">Dados de venda</button>` : "",
      field("plate", "Matrícula", vehicle.plate),
      field("brand", "Marca", vehicle.brand),
      field("model", "Modelo", vehicle.model),
      vehicle.id && state.profile?.role === "admin" && state.profile.status === "Ativo"
        ? `<button type="button" class="secondary-button" data-maintenance-plan="${escapeHtml(vehicle.id)}">Manutenção preventiva</button>` : "",
      field("year", "Ano", vehicle.year, "number"),
      field("vin", "VIN", vehicle.vin, "text", false, "", false),
      selectField("status", "Estado", ["Ativo", "Manutenção", "Inativo"], vehicle.status || "Ativo"),
      checkList("driverIds", "Motoristas atribuídos", state.drivers, vehicle.driverIds || [])
    ].join("");
  }
  if (type === "password") {
    return [field("password", "Nova palavra-passe", "", "password", true)].join("");
  }

  const doc = state.documents.find(item => item.id === id) || {};
  const context = state.documentContext || "company";
  const selectedDriver = doc.driverId || "";
  const selectedVehicle = doc.vehicleId || "";
  const privateDriverDoc = Boolean(selectedDriver);

  if (context === "company") {
    const companyTypes = [
      "Certidão Permanente",
      "Licença / Alvará",
      "RNAVT",
      "Seguro da Empresa",
      "Contrato",
      "Documento Fiscal",
      "Fatura / Comprovativo",
      "Outros"
    ];
    return `
      <div class="smartdocs-box span-full">
        <strong>Gestão documental da empresa</strong>
        <p>Este documento pertence à empresa. Pode partilhar a consulta com os motoristas que selecionar abaixo. Sem seleção, fica apenas disponível ao administrador.</p>
      </div>
      ${field("file", "Ficheiro original", "", "file", true, 'accept=".pdf,.jpg,.jpeg,.png"')}
      <div class="smart-preview span-full" id="smartPreview">Pré-visualização SmartDocs ainda sem ficheiro.</div>
      ${field("name", "Nome do documento", doc.name)}
      ${selectField("type", "Tipo", companyTypes, doc.type || "Outros")}
      ${field("expiryDate", "Data de validade (se aplicável)", doc.expiryDate, "date", false, "", false)}
      ${checkList("viewerDriverIds", "Motoristas autorizados a consultar este documento", state.drivers, doc.viewerDriverIds || [])}
    `;
  }

  if (context === "driver") {
    return `
      <div class="smartdocs-box span-full">
        <strong>Documento do motorista</strong>
        <p>Este documento fica privado e associado exclusivamente ao motorista.</p>
      </div>
      ${field("file", "Ficheiro original", "", "file", true, 'accept=".pdf,.jpg,.jpeg,.png"')}
      <div class="smart-preview span-full" id="smartPreview">Pré-visualização SmartDocs ainda sem ficheiro.</div>
      ${field("name", "Nome do documento", doc.name)}
      ${selectField("type", "Tipo", documentTypes, doc.type || "Carta de Condução")}
      ${field("expiryDate", "Data de validade (se aplicável)", doc.expiryDate, "date", false, "", false)}
      ${selectField("driverId", "Motorista associado (privado)", [["", "Selecione o motorista"], ...state.drivers.map(driver => [driver.id, driver.name])], selectedDriver)}
    `;
  }

  return `
    <div class="smartdocs-box span-full">
      <strong>Documento da viatura</strong>
      <p>Este documento fica associado exclusivamente à viatura e pode ser consultado pelos motoristas autorizados dessa viatura.</p>
    </div>
    ${field("file", "Ficheiro original", "", "file", true, 'accept=".pdf,.jpg,.jpeg,.png"')}
    <div class="smart-preview span-full" id="smartPreview">Pré-visualização SmartDocs ainda sem ficheiro.</div>
    ${field("name", "Nome do documento", doc.name)}
    ${selectField("type", "Tipo", vehicleDocumentTypes, vehicleDocumentCategory(doc.type) || "DUA")}
    ${field("expiryDate", "Data de validade (se aplicável)", doc.expiryDate, "date", false, "", false)}
    ${selectField("vehicleId", "Veículo associado", [["", "Selecione a viatura"], ...state.vehicles.map(vehicle => [vehicle.id, vehicle.plate + " — " + vehicle.brand + " " + vehicle.model])], selectedVehicle)}
    ${checkList("viewerDriverIds", "Visualização adicional (apenas documentos sem motorista)", state.drivers, doc.viewerDriverIds || [])}
  `;
}

function field(name, label, value = "", type = "text", span = false, extra = "", required = true) {
  const requiredAttr = type === "file" || !required ? "" : "required";
  return `<label class="${span ? "span-full" : ""}">${label}<input name="${name}" type="${type}" value="${type === "file" ? "" : escapeHtml(value)}" ${extra} ${requiredAttr}></label>`;
}

function selectField(name, label, options, value, required = true) {
  const normalized = options.map(option => Array.isArray(option) ? option : [option, option]);
  return `<label>${label}<select name="${name}" ${required ? "required" : ""}>${normalized.map(([optionValue, optionLabel]) => `<option value="${escapeHtml(optionValue)}" ${optionValue === value ? "selected" : ""}>${escapeHtml(name === "type" && optionValue === "Seguro" ? "Condições particulares" : name === "type" && optionValue === "IPO" ? "INSP" : optionLabel)}</option>`).join("")}</select></label>`;
}

function checkList(name, label, items, selected) {
  return `
    <fieldset class="check-list span-full">
      <legend>${label}</legend>
      ${items.map(item => `<label><input type="checkbox" name="${name}" value="${escapeHtml(item.id)}" ${selected.includes(item.id) ? "checked" : ""}>${escapeHtml(item.name)}</label>`).join("")}
    </fieldset>
  `;
}

function smartDateFromFilename(fileName) {
  const matches = [
    fileName.match(/(?:^|[^0-9])(20\\d{2})[-_](0[1-9]|1[0-2])[-_](0[1-9]|[12]\\d|3[01])(?:[^0-9]|$)/),
    fileName.match(/(?:^|[^0-9])(0[1-9]|[12]\\d|3[01])[-_](0[1-9]|1[0-2])[-_](20\\d{2})(?:[^0-9]|$)/)
  ];
  if (matches[0]) return `${matches[0][1]}-${matches[0][2]}-${matches[0][3]}`;
  if (matches[1]) return `${matches[1][3]}-${matches[1][2]}-${matches[1][1]}`;
  return "";
}

function normalizePlate(value) {
  return String(value || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function documentWords(value) {
  return String(value || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function findVehicleFromFilename(fileName) {
  const words = " " + documentWords(fileName.replace(/\.(?:pdf|jpe?g|png)$/i, "")) + " ";
  const matches = state.vehicles.filter(vehicle => {
    const plate = normalizePlate(vehicle.plate).toLowerCase();
    // Only the normalized alphanumeric plate enters the pattern.
    return plate && new RegExp(" " + plate.split("").join(" ?") + " ").test(words);
  });
  return matches.length === 1 ? matches[0] : null;
}

function findDriverFromFilename(fileName) {
  const words = " " + documentWords(fileName.replace(/\.(?:pdf|jpe?g|png)$/i, "")) + " ";
  const matches = state.drivers.filter(driver => {
    const name = documentWords(driver.name);
    return name && words.includes(" " + name + " ");
  });
  return matches.length === 1 ? matches[0] : null;
}

function smartDocumentScope(fileName, type, driver, vehicle) {
  const text = normalizeText(fileName);
  const privateKeywords = ["contrato", "contratacao", "prestacao", "cartao cidadao", "carta conducao"];
  if (driver && (type === "Contrato" || privateKeywords.some(keyword => text.includes(keyword)))) return "driver";
  if (vehicle) return "vehicle";
  if (driver) return "driver";
  return "unassigned";
}

function analyseFileName(fileName) {
  const text = normalizeText(fileName);
  const vehicleLicence = state.documentContext === "vehicle" && /\b(?:licenca ?tvde|tvde ?licenca)\b/.test(documentWords(fileName));
  const companyType =
    text.includes("certidao permanente") || text.includes("certidao-permanente") || text.includes("c. permanente") || text.includes("c permanente") ? "Certidão Permanente" :
    text.includes("rnavt") ? "RNAVT" :
    text.includes("seguro empresa") || text.includes("seguro da empresa") ? "Seguro da Empresa" :
    !vehicleLicence && (text.includes("licenca") || text.includes("alvara")) ? "Licença / Alvará" :
    text.includes("fatura") || text.includes("factura") || text.includes("comprovativo") ? "Fatura / Comprovativo" :
    text.includes("fiscal") ? "Documento Fiscal" :
    null;
  const type = companyType || documentTypes.find(item => {
    const normalizedType = normalizeText(item);
    return text.includes(normalizedType) || text.includes(normalizedType.replaceAll(" ", ""));
  }) || (
    text.includes("ipo") ? "IPO" :
    text.includes("seguro") || text.includes("apolice") ? "Seguro" :
    text.includes("carta verde") || text.includes("carta-verde") ? "Carta Verde" :
    text.includes("licenca") || text.includes("tvde") ? "Licença TVDE" :
    text.includes("cartao cidadao") || text.includes("cartao-cidadao") ? "Cartão de Cidadão" :
    text.includes("carta conducao") || text.includes("carta") ? "Carta de Condução" :
    text.includes("dua") || text.includes("livrete") ? "DUA" :
    "Outros"
  );
  const vehicle = findVehicleFromFilename(fileName);
  const driver = findDriverFromFilename(fileName);
  const expiryDate = smartDateFromFilename(fileName);
  const scope = companyType ? "unassigned" : smartDocumentScope(fileName, type, driver, vehicle);
  return {
    type,
    expiryDate,
    vehicleId: scope === "vehicle" ? vehicle?.id || "" : "",
    driverId: scope === "driver" ? driver?.id || "" : "",
    vehicle,
    driver,
    scope,
    name: fileName.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim()
  };
}

function applySmartPreview(preview) {
  const setValue = (name, value) => {
    const input = selectors.modalFields.querySelector(`[name="${name}"]`);
    if (input && value && (input.tagName !== "SELECT" || Array.from(input.options).some(option => option.value === value))) input.value = value;
  };
  const category = state.documentContext === "vehicle" ? vehicleDocumentCategory(preview.type) : preview.type;
  setValue("type", category);
  setValue("name", preview.name);
  setValue("expiryDate", preview.expiryDate);
  if ((state.documentContext || "company") === "vehicle") setValue("vehicleId", preview.vehicleId);
  if ((state.documentContext || "company") === "driver") setValue("driverId", preview.driverId);
  const vehicleLabel = preview.vehicle ? preview.vehicle.plate : "não identificado";
  const driverLabel = preview.driver ? preview.driver.name : "não identificado";
  const scopeLabel = preview.scope === "driver" ? "Privado do motorista" : preview.scope === "vehicle" ? "Documento da viatura" : "Sem associação automática";
  $("#smartPreview").innerHTML = `
    <strong>S2T SmartDocs — leitura do documento</strong>
    <dl>
      <dt>Tipo:</dt><dd>${escapeHtml(category === "Seguro" ? "Condições particulares" : category === "IPO" ? "INSP" : category)}</dd>
      <dt>Motorista:</dt><dd>${escapeHtml(driverLabel)}</dd>
      <dt>Viatura:</dt><dd>${escapeHtml(vehicleLabel)}</dd>
      <dt>Validade:</dt><dd>${escapeHtml(preview.expiryDate || "não encontrada")}</dd>
      <dt>Estado:</dt><dd><span id="smartValidityStatus" role="status"></span></dd>
      <dt>Acesso:</dt><dd>${escapeHtml(scopeLabel)}</dd>
    </dl>
    <small>${escapeHtml(preview.dateReview || "Confirme os dados antes de guardar.")} ${preview.totalPages > preview.pagesRead ? `Foram lidas ${preview.pagesRead} de ${preview.totalPages} páginas.` : ""}</small>
  `;
}

function updateSmartValidityStatus() {
  const status = document.querySelector("#smartValidityStatus");
  if (!status) return;
  const expiry = selectors.modalFields.querySelector('[name="expiryDate"]')?.value || "";
  const result = window.FleetDocumentReader.assessExpiry(expiry);
  status.textContent = result;
  status.className = `tag ${result === "Fora de validade" ? "inactive" : result === "Dentro da validade" ? "active" : "expiring"}`;
}

function validateDocumentFile(file) {
  if (!file) return;
  if (!file.size) throw new Error("O ficheiro está vazio. Selecione outro ficheiro.");
  if (file.size > 10_000_000) throw new Error("O ficheiro ultrapassa 10 MB.");
  if (!["application/pdf", "image/jpeg", "image/png"].includes(file.type)) throw new Error("Só são permitidos PDF, JPG e PNG.");
}

let documentAnalysisRun = 0;
function wireSmartDocsUpload() {
  selectors.modalFields.querySelector('[name="expiryDate"]')?.addEventListener("input", updateSmartValidityStatus);
  const fileInput = selectors.modalFields.querySelector('input[name="file"]');
  const scope = state.documentContext || "company";
  const owner = scope === "company" ? null : selectors.modalFields.querySelector(`[name="${scope}Id"]`);
  const metadataFields = ["name", "type", "expiryDate"]
    .map(name => selectors.modalFields.querySelector(`[name="${name}"]`)).filter(Boolean);
  let metadataBeforeFile = [];
  let suggestedOwner = "";
  owner?.addEventListener("change", () => { suggestedOwner = ""; });
  fileInput?.addEventListener("change", async () => {
    const run = ++documentAnalysisRun;
    if (suggestedOwner && owner?.value === suggestedOwner) owner.value = "";
    suggestedOwner = "";
    for (const [field, value] of metadataBeforeFile) field.value = value;
    metadataBeforeFile = [];
    const file = fileInput.files[0];
    if (!file) {
      state.smartPreview = null;
      $("#smartPreview").textContent = "Pré-visualização SmartDocs ainda sem ficheiro.";
      selectors.form.querySelector('button[type="submit"]').disabled = false;
      return;
    }
    try { validateDocumentFile(file); }
    catch (error) {
      state.smartPreview = null;
      $("#smartPreview").textContent = error.message;
      selectors.form.querySelector('button[type="submit"]').disabled = true;
      return;
    }
    metadataBeforeFile = metadataFields.map(field => [field, field.value]);
    const preview = analyseFileName(file.name);
    // Keep the vehicle/driver deliberately selected by the administrator.
    preview.vehicleId = selectors.modalFields.querySelector('[name="vehicleId"]')?.value || preview.vehicleId;
    preview.driverId = selectors.modalFields.querySelector('[name="driverId"]')?.value || preview.driverId;
    preview.expiryDate = "";
    preview.scope = scope === "company" ? "unassigned" : scope;
    preview.vehicle = state.vehicles.find(vehicle => vehicle.id === preview.vehicleId);
    preview.driver = state.drivers.find(driver => driver.id === preview.driverId);
    const expiryInput = selectors.modalFields.querySelector('[name="expiryDate"]');
    if (expiryInput) expiryInput.value = "";
    const nameInput = selectors.modalFields.querySelector('[name="name"]');
    if (nameInput) nameInput.value = preview.name;
    state.smartPreview = preview;
    const active = () => run === documentAnalysisRun && fileInput.isConnected && selectors.modal.open && fileInput.files[0] === file;
    const submit = selectors.form.querySelector('button[type="submit"]');
    submit.disabled = true;
    const fields = ["type", "name", "expiryDate", "vehicleId", "driverId"].map(name => selectors.modalFields.querySelector(`[name="${name}"]`)).filter(Boolean);
    const initial = new Map(fields.map(field => [field, field.value]));
    const status = message => {
      if (active()) $("#smartPreview").textContent = message;
    };
    status("A analisar o conteúdo do documento…");
    try {
      const read = await window.FleetDocumentReader.read(file, scope, status);
      if (!active()) return;
      Object.assign(preview, read, { type: read.type || preview.type });
      state.smartPreview = preview;
      const edited = fields.filter(field => field.value !== initial.get(field)).map(field => [field, field.value]);
      applySmartPreview(preview);
      for (const [field, value] of edited) field.value = value;
      if (owner && !initial.get(owner) && !edited.some(([field]) => field === owner)) {
        suggestedOwner = owner.value;
      }
      updateSmartValidityStatus();
    } catch (error) {
      if (!active()) return;
      preview.contentRead = false;
      preview.dateReview = "Não foi possível ler o conteúdo. Preencha e confirme os dados manualmente.";
      state.smartPreview = preview;
      status(preview.dateReview);
      console.warn("SmartDocs: leitura indisponível", error);
    } finally {
      if (active()) submit.disabled = false;
    }
  });
}

async function submitModal(event) {
  event.preventDefault();
  // Lock synchronously: disabling a button alone cannot prevent overlapping
  // form submit events (e.g. repeated Enter presses during an async upload).
  if (state.modalSaveInFlight) return;
  const generation = state.sessionGeneration;
  state.modalSaveInFlight = true;
  let saved = false;
  let submitButton = null;
  try {
    submitButton = selectors.form?.querySelector('button[type="submit"]');
    if (!submitButton) throw new Error("Formulário indisponível. Abra-o novamente.");
    submitButton.disabled = true;
    submitButton.textContent = "A guardar…";
    const data = new FormData(selectors.form);
    const values = Object.fromEntries(data.entries());
    const checked = name => data.getAll(name);
    const { type, id } = state.editing;
    if (type === "driver") await saveDriver(values, id);
    if (type === "vehicle") await saveVehicle(values, checked("driverIds"), id);
    if (type === "document") await saveDocument(values, checked("viewerDriverIds"), id);
    if (type === "password") await savePassword(values.password);
    if (type === "admin-password") await saveAdminPassword(id, values.password, values.passwordConfirm);
    // Only report a save failure when the write itself failed. A refresh
    // error after a successful save must never encourage a duplicate upload.
    if (generation !== state.sessionGeneration) return;
    saved = true;
    selectors.modal.close();
    await loadBackendData();
    if (generation === state.sessionGeneration) renderApp();
  } catch (error) {
    if (generation !== state.sessionGeneration) return;
    console.error(error);
    showToast(saved
      ? "Alterações guardadas, mas não foi possível atualizar a lista. Atualize a página para ver os dados."
      : (error?.message || "Não foi possível guardar."));
  } finally {
    if (generation === state.sessionGeneration) {
      state.modalSaveInFlight = false;
      if (submitButton) {
        submitButton.disabled = false;
        submitButton.textContent = "Guardar";
      }
    }
  }
}

async function saveDriver(values, id) {
  const payload = {
    full_name: values.name,
    email: values.email,
    phone: values.phone,
    status: values.status
  };

  if (!id) {
    if (!values.password || values.password.length < 8) throw new Error("Use pelo menos 8 caracteres na palavra-passe inicial.");
    if (values.password !== values.passwordConfirm) throw new Error("As palavras-passe não coincidem.");
    const { data, error } = await supabaseClient.functions.invoke("admin-create-driver", { body: { fullName: values.name, email: values.email, phone: values.phone, status: values.status, password: values.password } });
    if (error) throw error;
    if (!data?.ok) throw new Error(data?.error || "Não foi possível criar o motorista.");
    showToast("Motorista criado. Entregue a palavra-passe diretamente.");
    return;
  }
  const { error } = await supabaseClient.rpc("s2t_update_internal_driver", {
    p_driver_id: id,
    p_full_name: payload.full_name,
    p_email: payload.email,
    p_phone: payload.phone,
    p_status: payload.status
  });

  if (error) throw error;
  showToast("Motorista atualizado.");
}

async function saveVehicle(values, driverIds, id) {
  const { error } = await supabaseClient.rpc("s2t_save_internal_vehicle", {
    p_vehicle_id: id || null,
    p_plate: values.plate,
    p_brand: values.brand,
    p_model: values.model,
    p_vehicle_year: Number(values.year),
    p_vin: values.vin,
    p_status: values.status,
    p_driver_ids: driverIds
  });
  if (error) throw error;
  showToast(id ? "Veículo atualizado." : "Veículo criado.");
}

// Keep a successful Drive upload receipt only while this document form is open.
// Retrying a failed database/viewer save must not create another Drive copy.
function driveDriverFolderName(driver, driverId) {
  // Human-readable folder names are not unique; include the immutable driver ID.
  // Do not rename legacy Drive folders or move existing documents.
  const cleanName = String(driver?.name || "Motorista")
    .replace(/[\\/\x00-\x1f\x7f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120) || "Motorista";
  return `${cleanName} [${driverId}]`;
}

function matchesPendingDocumentUpload(pending, file, context, vehicleId, driverId, editingId, folderName, contentHash) {
  if (!pending) return false;
  const sameFile = contentHash === undefined ? pending.file === file :
    pending.contentHash === contentHash && pending.file.name === file.name &&
    pending.file.type === file.type && pending.file.size === file.size;
  return Boolean(sameFile &&
    pending.context === context &&
    pending.vehicleId === vehicleId &&
    pending.driverId === driverId &&
    pending.editingId === editingId &&
    pending.folderName === folderName);
}

async function documentContentHash(base64) {
  // Fingerprint the exact encoded payload sent to Drive, including on the first attempt.
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(base64));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function saveDocument(values, viewerDriverIds, id) {
  const generation = state.sessionGeneration;
  const actor = state.sessionUserId;
  if (!window.FleetDocumentRecovery) throw new Error("A recuperação segura dos documentos não está disponível. Recarregue a página.");
  return window.FleetDocumentRecovery.run(actor, journal => {
    if (generation !== state.sessionGeneration || actor !== state.sessionUserId) {
      throw new Error("A sessão mudou durante a gravação do documento.");
    }
    return saveDocumentWithJournal(values, viewerDriverIds, id, journal);
  });
}

async function saveDocumentWithJournal(values, viewerDriverIds, id, journal) {
  let durable = journal.read();
  const file = selectors.modalFields.querySelector('[name="file"]')?.files?.[0];
  const generation = state.sessionGeneration;
  const checkSession = () => {
    if (generation !== state.sessionGeneration) throw new Error("A sessão mudou durante a gravação do documento.");
  };
  const existing = state.documents.find(item => item.id === id);
  const context = state.documentContext || "company";
  const expectedRevision = state.editing?.id === id ? state.editing.documentRevision : null;
  if (id && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1 ||
      !existing || existing.editRevision !== expectedRevision)) {
    throw new Error("O documento foi alterado entretanto ou não tem uma versão confirmada. Reabra o formulário.");
  }

  if (!file && (durable || state.pendingDriveUploadRequest || state.pendingDocumentUpload)) {
    throw new Error("Existe um carregamento anterior por confirmar. A edição sem ficheiro está bloqueada enquanto essa tentativa estiver pendente.");
  }
  validateDocumentFile(file);
  const finalVehicleId = context === "vehicle"
    ? (values.vehicleId || null)
    : null;
  const finalDriverId = context === "driver"
    ? (values.driverId || null)
    : null;

  if (context === "vehicle" && !finalVehicleId) {
    throw new Error("Selecione a viatura.");
  }
  if (context === "driver" && !finalDriverId) {
    throw new Error("Selecione o motorista.");
  }
  if (context === "vehicle" && !state.vehicles.some(vehicle => vehicle.id === finalVehicleId)) {
    throw new Error("A viatura selecionada não existe na lista atual.");
  }
  if (context === "driver" && !state.drivers.some(driver => driver.id === finalDriverId)) {
    throw new Error("O motorista selecionado não existe na lista atual.");
  }

  const previousAttempt = state.pendingDocumentUpload?.editingId === id ? state.pendingDocumentUpload : null;
  let driveData = existing ? {
    fileId: existing.driveFileId,
    fileName: existing.fileName,
    mimeType: existing.fileType,
    webViewLink: existing.driveUrl
  } : null;

  if (file) {
    const folderType = context === "vehicle" ? "vehicles" : context === "driver" ? "drivers" : "documents";
    const folderName = context === "vehicle"
      ? (state.vehicles.find(vehicle => vehicle.id === finalVehicleId)?.plate || "")
      : context === "driver"
        ? driveDriverFolderName(state.drivers.find(driver => driver.id === finalDriverId), finalDriverId)
        : "";

    let previousRequest = state.pendingDriveUploadRequest;
    const pending = previousRequest || previousAttempt;
    const matches = hash => matchesPendingDocumentUpload(
      pending, file, context, finalVehicleId, finalDriverId, id, folderName, hash
    );
    // A confirmed upload of the very same File needs no further disk read.
    const reuseConfirmedFile = !previousRequest && matches();
    const base64 = reuseConfirmedFile ? null : await fileToBase64(file);
    const contentHash = reuseConfirmedFile ? pending.contentHash : await documentContentHash(base64);
    checkSession();
    const scopeHash = await journal.hash([context, finalVehicleId, finalDriverId, id || null,
      folderName, values.type, file.name, file.type, file.size, contentHash]);
    checkSession();
    if (durable && !previousRequest && !previousAttempt) {
      if (durable.scopeHash !== scopeHash) {
        throw new Error("Existe um carregamento por confirmar. Selecione o mesmo ficheiro, tipo e destino.");
      }
      if (durable.phase === "drive" && durable.editRevision !== (id ? expectedRevision : null)) {
        throw new Error("A versão do documento mudou. Não foi iniciada outra operação.");
      }
      previousRequest = {editingId:id, file, contentHash, context, vehicleId:finalVehicleId,
        driverId:finalDriverId, folderName, uploadId:durable.uploadId, uploadAttempted:true,
        restoredFromJournal:true};
      state.pendingDriveUploadRequest = previousRequest;
    }
    const sameUpload = previousRequest?.restoredFromJournal
      ? durable?.scopeHash === scopeHash
      : matches(contentHash);
    if ((previousRequest || previousAttempt) && (!durable ||
        durable.uploadId !== (previousRequest || previousAttempt).uploadId)) {
      throw new Error("Não foi possível confirmar o registo de recuperação do carregamento.");
    }
    if (sameUpload && durable?.scopeHash !== scopeHash) {
      throw new Error("Confirme primeiro o carregamento anterior com o mesmo tipo de documento.");
    }
    if ((previousRequest?.uploadAttempted || previousAttempt?.restoredFromJournal) && !sameUpload) {
      throw new Error("Confirme primeiro o carregamento anterior com o mesmo ficheiro e destino.");
    }
    const reusingUpload = !previousRequest && sameUpload;
    // A previous insert might have committed despite a lost SQL response.
    // Reconcile that earlier Drive file BEFORE changing the upload/destination;
    // otherwise a new file may be inserted as a second document.
    if (!reusingUpload && previousAttempt?.insertAttempted && !previousAttempt.savedDocumentId) {
      const { data: recovered, error: recoveryError } = await supabaseClient.from("documents")
        .select("id").eq("drive_file_id", previousAttempt.driveData.fileId).maybeSingle();
      checkSession();
      if (recoveryError) {
        throw new Error("Não foi possível confirmar se o documento anterior já foi guardado. Tente novamente.");
      }
      if (recovered?.id) {
        if (recovered.id !== previousAttempt.creationId) throw new Error("O ficheiro anterior pertence a outro documento. Reveja a associação.");
        previousAttempt.savedDocumentId = recovered.id;
      }
    }

    if (reusingUpload) {
      driveData = previousAttempt.driveData;
    } else {
      // The Drive operation ID is created BEFORE the HTTP call. If its
      // response is lost, the next click can only look up this operation,
      // never start a second upload with a new ID.
      const uploadRequest = sameUpload ? previousRequest : {
        editingId: id, file, contentHash, context,
        vehicleId: finalVehicleId, driverId: finalDriverId, folderName,
        uploadId: crypto.randomUUID(), uploadAttempted: false
      };
      const recoverOnly = uploadRequest.uploadAttempted;
      if (!recoverOnly) {
        durable = journal.write({v:1, uploadId:uploadRequest.uploadId, scopeHash,
          creationId:previousAttempt?.creationId || uploadRequest.uploadId,
          editRevision:id ? expectedRevision : null, phase:"drive", intentHash:null,
          sqlRevision:previousAttempt?.savedDocumentId ? previousAttempt.creationRevision : null});
      }
      state.pendingDriveUploadRequest = uploadRequest;
      uploadRequest.uploadAttempted = true;
      const { data, error } = await supabaseClient.functions.invoke("drive-upload", {
        body: {
          fileName: file.name,
          mimeType: file.type,
          base64,
          folderType,
          folderName,
          documentType: values.type,
          uploadId: uploadRequest.uploadId,
          recoverOnly
        }
      });
      checkSession();
      if (error) {
        throw new Error(recoverOnly
          ? "Não foi possível confirmar o carregamento anterior. Contacte o administrador."
          : "Não foi possível confirmar o carregamento. Prima Guardar novamente para verificar, sem enviar outra cópia.");
      }
      if (!data?.ok) throw new Error(data?.error || "Não foi possível confirmar o carregamento.");
      driveData = data;
      state.pendingDriveUploadRequest = null;
      state.pendingDocumentUpload = {
        editingId: id, file, contentHash, context,
        vehicleId: finalVehicleId, driverId: finalDriverId, folderName,
        driveData, uploadId:uploadRequest.uploadId, creationId:durable.creationId,
        restoredFromJournal:uploadRequest.restoredFromJournal === true,
        savedDocumentId: previousAttempt?.savedDocumentId || (!id && durable.sqlRevision !== null ? durable.creationId : null),
        creationRevision: !id ? durable.sqlRevision : null
      };
    }
  }

  if (!driveData) throw new Error("Selecione um ficheiro.");


  const payload = {
    name: values.name,
    document_type: values.type,
    document_number: existing?.number || null,
    policy_number: existing?.policyNumber || null,
    issue_date: existing?.issueDate || null,
    expiry_date: values.expiryDate || null,
    observations: existing?.observations || null,
    original_file_name: driveData.fileName,
    mime_type: driveData.mimeType,
    drive_file_id: driveData.fileId,
    // Do not persist new direct Drive links; opening is authorized through document-access.
    // Preserve any legacy link only when editing metadata without replacing the file.
    drive_web_view_link: file ? null : (existing?.driveUrl || null),
    vehicle_id: finalVehicleId,
    driver_id: finalDriverId,
    uploaded_by: state.sessionUserId
  };

  // The previous insert may have committed even if its response was lost.
  // On retry, look up the unique Drive file ID before attempting another insert.
  const pendingSave = state.pendingDocumentUpload?.editingId === id ? state.pendingDocumentUpload : null;
  let targetDocumentId = pendingSave?.savedDocumentId || id;
  if (pendingSave?.restoredFromJournal && durable?.phase === "sql") {
    const {data:recovered, error:recoveryError} = await supabaseClient.from("documents")
      .select("id").eq("drive_file_id", driveData.fileId).maybeSingle();
    checkSession();
    if (recoveryError) throw new Error("Não foi possível verificar a gravação anterior. Tente novamente.");
    if (recovered?.id) {
      if (recovered.id !== (id || durable.creationId)) throw new Error("O ficheiro pertence a outro documento. Reveja a associação.");
      journal.clear(durable.uploadId);
      state.pendingDocumentUpload = null;
      documentBlobCache.delete(recovered.id);
      showToast("O documento anterior já estava guardado. Reabra-o para verificar os dados.");
      return;
    }
    if (id && durable.sqlRevision !== expectedRevision) {
      throw new Error("A versão do documento mudou. Reveja a gravação anterior.");
    }
    if (!id && durable.sqlRevision !== null) {
      targetDocumentId = durable.creationId;
      pendingSave.savedDocumentId = targetDocumentId;
      pendingSave.creationRevision = durable.sqlRevision;
    }
  }
  if (!targetDocumentId && pendingSave?.insertAttempted && pendingSave.driveData?.fileId === driveData.fileId) {
    const { data: recovered, error: recoveryError } = await supabaseClient.from("documents")
      .select("id").eq("drive_file_id", driveData.fileId).maybeSingle();
    checkSession();
    if (recoveryError) {
      throw new Error("Não foi possível confirmar se o documento já foi guardado. Tente novamente.");
    }
    if (recovered?.id) {
      if (recovered.id !== pendingSave.creationId) throw new Error("O ficheiro pertence a outro documento. Reveja a associação.");
      targetDocumentId = recovered.id;
      pendingSave.savedDocumentId = recovered.id;
    }
  }
  const requestedViewerIds = [...new Set(context === "driver" ? [] : viewerDriverIds)];
  if (!targetDocumentId && pendingSave) {
    // Capture the revision produced by THIS insert before sending it.
    // Do not adopt a newer revision from a subsequently changed document.
    pendingSave.creationRevision = 1 + requestedViewerIds.length;
    pendingSave.insertAttempted = true;
    payload.id = pendingSave.creationId;
  }
  if (targetDocumentId) {
    const revision = id ? expectedRevision : pendingSave?.creationRevision;
    if (!Number.isSafeInteger(revision) || revision < 1) {
      throw new Error("Não foi possível confirmar a versão inicial do documento. Reveja a gravação.");
    }
    payload.edit_revision = revision;
  }
  checkSession();
  if (file && pendingSave) {
    const intentHash = await journal.hash([targetDocumentId || null, payload, [...requestedViewerIds].sort()]);
    checkSession();
    if (pendingSave.restoredFromJournal && durable.phase === "sql" && durable.intentHash !== intentHash) {
      throw new Error("Confirme primeiro a tentativa anterior com os mesmos dados e destinatários.");
    }
    durable = journal.write({...durable, phase:"sql", intentHash,
      sqlRevision:targetDocumentId ? payload.edit_revision : null});
  }
  const { data: savedId, error } = await supabaseClient.rpc("s2t_save_internal_document", {
    p_document_id: targetDocumentId || null,
    p_payload: payload,
    p_viewer_ids: requestedViewerIds
  });
  checkSession();
  if (error) throw error;
  if (typeof savedId !== "string" || !savedId || (targetDocumentId && savedId !== targetDocumentId)
      || (!targetDocumentId && pendingSave && savedId !== pendingSave.creationId)) {
    throw new Error("Não foi possível confirmar a gravação do documento.");
  }

  const documentId = savedId;
  if (file && pendingSave) journal.clear(durable.uploadId);
  if (state.pendingDocumentUpload?.editingId === id) state.pendingDocumentUpload.savedDocumentId = documentId;
  documentBlobCache.delete(documentId);
  if (context === "driver") state.requestedDriverId = finalDriverId;

  state.pendingDocumentUpload = null;
  state.activeView = context === "vehicle" ? "vehicles" : context === "driver" ? "drivers" : "documents";
  showToast(
    context === "vehicle"
      ? "Documento da viatura guardado no Google Drive."
      : context === "driver"
        ? "Documento do motorista guardado no Google Drive."
        : "Documento da empresa guardado no Google Drive."
  );
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(new Error("Não foi possível ler o ficheiro."));
    reader.readAsDataURL(file);
  });
}

function resetDocumentSession() {
  state.sessionGeneration = (state.sessionGeneration ?? 0) + 1;
  state.pendingDriveUploadRequest = null;
  state.pendingDocumentUpload = null;
  state.smartPreview = null;
  state.modalSaveInFlight = false;
  if (state.editing) {
    selectors.modal.close();
    selectors.modalFields.replaceChildren();
    state.editing = null;
  }
  closeDocumentPreview?.();
  document.querySelector("#documentViewerModal")?.close();
  documentBlobCache.clear();
  documentBlobCache = new Map();
}

async function fetchDocumentBlob(documentId) {
  const doc = visibleDocuments().find(item => item.id === documentId);
  if (!doc) throw new Error("Documento não encontrado ou sem autorização.");
  const user = currentUser();
  const sessionCache = documentBlobCache;
  const checkAccess = () => {
    const current = currentUser();
    if (sessionCache !== documentBlobCache || !current || current.id !== user.id || current.role !== user.role) {
      throw new Error("A sessão mudou. Volte a abrir o documento.");
    }
    if (!visibleDocuments().some(item => item.id === documentId)) throw new Error("Documento sem autorização.");
  };

  const { data: sessionData, error: sessionError } = await supabaseClient.auth.getSession();
  if (sessionError) throw sessionError;
  const token = sessionData?.session?.access_token;
  if (!token || sessionData.session.user?.id !== user.id) {
    throw new Error("Sessão terminada. Entre novamente para abrir o documento.");
  }
  checkAccess();
  // Every opening or download requires current server authorization, including admins.
  // Read raw bytes: functions.invoke treats image/jpeg and image/png as text.
  const response = await fetch(`${SUPABASE_URL}/functions/v1/document-access`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, apikey: SUPABASE_PUBLISHABLE_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ document_id: documentId }),
    cache: "no-store"
  });
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error(result.error || "Não foi possível obter o documento.");
  }
  const data = await response.blob();
  if (!data.size) throw new Error("O ficheiro recebido está vazio.");
  checkAccess();
  return { doc, data };
}

async function openDocument(documentId) {
  const modal = document.querySelector("#documentViewerModal");
  const title = document.querySelector("#documentViewerTitle");
  const content = document.querySelector("#documentViewerContent");

  if (!modal || !title || !content) {
    throw new Error("Visualizador de documentos indisponível.");
  }

  closeDocumentPreview?.();
  let objectUrl = null;
  let pdfTask = null;
  const isCurrent = () => closeDocumentPreview === cleanup && modal.open;
  const onClose = () => { if (!modal.open) cleanup(); };
  const cleanup = () => {
    modal.removeEventListener("close", onClose);
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    if (pdfTask) void pdfTask.destroy().catch(console.error);
    if (closeDocumentPreview === cleanup) {
      closeDocumentPreview = null;
      content.replaceChildren();
    }
  };
  closeDocumentPreview = cleanup;
  modal.addEventListener("close", onClose);

  const doc = visibleDocuments().find(item => item.id === documentId);
  title.textContent = doc?.fileName || doc?.name || "Documento";
  content.innerHTML = '<div class="document-viewer-loading">A abrir documento…</div>';

  try {
    if (!modal.open) modal.showModal();
    const result = await fetchDocumentBlob(documentId);
    if (!isCurrent()) return;
    const data = result.data;
    title.textContent = result.doc.fileName || result.doc.name || "Documento";
    content.replaceChildren();

    const mimeType = data.type || result.doc.fileType || "";
    if (mimeType === "application/pdf") {
      await window.FleetDocumentReader.ensurePdfReader();
      if (!isCurrent()) return;

      const loading = document.createElement("div");
      loading.className = "document-viewer-loading";
      loading.textContent = "A preparar documento…";
      content.appendChild(loading);

      const bytes = await data.arrayBuffer();
      if (!isCurrent()) return;
      pdfTask = window.pdfjsLib.getDocument({ data: bytes, isEvalSupported: false });
      const pdf = await pdfTask.promise;
      if (!isCurrent()) return;
      content.replaceChildren();

      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
        const page = await pdf.getPage(pageNumber);
        if (!isCurrent()) return;
        const viewport = page.getViewport({ scale: 1.35 });
        const canvas = document.createElement("canvas");
        canvas.className = "document-viewer-page";
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        canvas.setAttribute("aria-label", "Página " + pageNumber + " de " + pdf.numPages);
        content.appendChild(canvas);
        await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
      }
    } else if (mimeType.startsWith("image/")) {
      objectUrl = URL.createObjectURL(data);
      const image = document.createElement("img");
      image.src = objectUrl;
      image.alt = title.textContent;
      image.className = "document-viewer-image";
      content.appendChild(image);
    } else {
      throw new Error("Este tipo de documento não pode ser visualizado diretamente.");
    }
  } catch (error) {
    if (closeDocumentPreview !== cleanup) return;
    const wasOpen = modal.open;
    cleanup();
    if (wasOpen) modal.close();
    if (!wasOpen) return;
    if (error?.name === "InvalidPDFException") {
      throw new Error("Não foi possível abrir este PDF. O ficheiro pode estar danificado.", { cause: error });
    }
    throw error;
  }
}

async function downloadDocument(documentId) {
  if (currentUser().role !== "admin") throw new Error("Apenas o administrador pode descarregar documentos.");
  const sessionCache = documentBlobCache;
  const { doc, data } = await fetchDocumentBlob(documentId);
  if (sessionCache !== documentBlobCache || currentUser()?.role !== "admin") {
    throw new Error("A sessão mudou. Volte a abrir o documento.");
  }
  const url = URL.createObjectURL(data);
  const link = document.createElement("a");

  link.href = url;
  link.download = doc.fileName || doc.name || "documento";
  document.body.appendChild(link);
  link.click();
  link.remove();

  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function savePassword(password) {
  const { error } = await supabaseClient.auth.updateUser({ password });
  if (error) throw error;
  showToast("Palavra-passe alterada.");
}

async function copyPasswordRequest() {
  const message = "Olá. Esqueci-me da minha palavra-passe da Simplicity2Take Fleet. Pode definir uma nova, por favor?";
  try { await navigator.clipboard.writeText(message); showToast("Mensagem copiada. Envie-a ao administrador."); } catch { showToast(message); }
}

async function saveAdminPassword(driverId, password, confirmation) {
  if (currentUser().role !== "admin") throw new Error("Só o administrador pode definir palavras-passe.");
  if (!password || password.length < 8) throw new Error("Use pelo menos 8 caracteres na palavra-passe.");
  if (password !== confirmation) throw new Error("As palavras-passe não coincidem.");
  const driver = state.drivers.find(item => item.id === driverId);
  const { error } = await supabaseClient.functions.invoke("admin-reset-driver-password", {
    body: {
      driverId,
      password,
      email: driver?.email || "",
      phone: driver?.phone || ""
    }
  });
  if (error) throw error;
  showToast("Palavra-passe do motorista alterada.");
}
async function handleAdminAction(action) {
  if (currentUser().role !== "admin") return;
  try {
    if (action.type === "delete-document") {
      if (!confirm("Eliminar este documento do portal?")) return;
      const { error } = await supabaseClient.from("documents").delete().eq("id", action.id);
      if (error) throw error;
      await loadBackendData(); renderApp(); showToast("Documento eliminado.");
    }
    if (action.type === "delete-vehicle") {
      if (!confirm("Arquivar esta viatura? As associações ativas serão encerradas e todo o histórico será preservado.")) return;
      const { error } = await supabaseClient.rpc("s2t_archive_internal_vehicle", { p_vehicle_id: action.id });
      if (error) throw error;
      await loadBackendData();
      renderApp();
      showToast("Viatura arquivada. O histórico foi preservado.");
    }
    if (action.type === "delete-driver") {
      const driver = state.drivers.find(item => item.id === action.id);
      if (!driver) return;
      if (!confirm("Desativar este motorista? As associações ativas serão encerradas e o histórico documental e operacional será preservado.")) return;
      const { error } = await supabaseClient.rpc("s2t_deactivate_internal_driver", { p_driver_id: action.id });
      if (error) throw error;
      await loadBackendData();
      renderApp();
      showToast("Motorista desativado. O histórico foi preservado.");
    }
  } catch (error) {
    console.error(error);
    showToast(error?.message || "Não foi possível concluir a operação.");
  }
}

function printQr() {
  const title = document.querySelector("#qrTitle")?.textContent || "QR da viatura";
  const qr = document.querySelector("#qrCode")?.innerHTML || "";
  const win = window.open("", "_blank", "width=500,height=700");
  if (!win) { showToast("Permita janelas pop-up para imprimir o QR."); return; }
  win.document.write("<!doctype html><html><head><title>"+escapeHtml(title)+"</title><style>body{font-family:Arial;text-align:center;padding:40px}img{width:280px;height:280px}</style></head><body><h1>"+escapeHtml(title)+"</h1>"+qr+"<p>Simplicity2Take Portal</p><script>window.onload=()=>window.print()<\\/script></body></html>");
  win.document.close();
}

function bindPortalEvents() {
  document.querySelector("#globalSearch")?.addEventListener("input", searchVehicles);
  document.querySelector("#globalSearch")?.addEventListener("keydown", event => {
    if (event.key === "Enter") { event.preventDefault(); searchVehicles(); }
  });
  selectors.loginForm?.addEventListener("submit", event => {
    event.preventDefault();
    login(selectors.loginIdentifier.value, selectors.loginPassword.value);
  });

  document.addEventListener("click", async event => {
    const target = event.target.closest("button,[data-view],[data-open],[data-qr-vehicle],[data-open-doc],[data-open-vehicle-doc],[data-doc-driver],[data-open-document-id],[data-edit-document-id],[data-download-doc],[data-edit-driver],[data-edit-vehicle],[data-edit-document],[data-reset-password],[data-delete-driver],[data-delete-vehicle],[data-delete-document],[data-request-password],[data-bolt-activity-sync],[data-cartrack-sync],[data-bolt-sync]");
    if (!target) return;

    if (target.dataset.manualOdometer) {
      const vehicle = state.vehicles.find(row => row.id === target.dataset.manualOdometer);
      if (state.profile?.role === 'admin' && vehicle) {
        return window.FleetManualOdometer.open({vehicle, client:supabaseClient, getUser:()=>state.profile, cartrack:vehicleOdometerDetails(vehicle)});
      }
      return;
    }

    if(target.dataset.nativeShiftAdminClose && currentUser().role==='admin'){
      const note=window.prompt('Encerrar este turno agora para libertar a viatura? A hora de agora não confirma a saída real. Indica o motivo (8 a 500 caracteres):');
      if(note!==null)return nativeShiftPortal.adminClose(target.dataset.nativeShiftAdminClose,note);
      return;
    }
    if (target.dataset.maintenancePlan) {
      const vehicle = state.vehicles.find(row => row.id === target.dataset.maintenancePlan);
      return window.FleetMaintenance.open(vehicle, supabaseClient, () => state.profile,
        target.dataset.maintenanceComponent, () => maintenanceCartrackReading(vehicle));
    }
    if(target.dataset.nativeShiftRefresh!==undefined)return nativeShiftPortal.load();
    if(target.dataset.tripConference!==undefined)return tripConferencePortal.load({day:document.querySelector('#tripConferenceDay')?.value,filter:document.querySelector('#tripConferenceFilter')?.value});
    if(target.dataset.nativeShiftLookup!==undefined)return nativeShiftPortal.lookup(document.querySelector('#nativeShiftQr')?.value);
    if(target.dataset.nativeShiftStart!==undefined)return nativeShiftPortal.submit('start');
    if(target.dataset.nativeShiftEnd!==undefined)return nativeShiftPortal.submit('end');
    if (target.dataset.acquisition || target.dataset.sale) {
      const vehicle = state.vehicles.find(row => row.id === (target.dataset.acquisition || target.dataset.sale));
      return window.FleetVehicleAcquisition.open(vehicle, supabaseClient, () => state.profile, Boolean(target.dataset.sale));
    }
    const view = target.dataset.view;
    if (view) return setView(view);
    if (target.dataset.viewDriverDocs && currentUser().role === "admin") {
      state.requestedDriverId = target.dataset.viewDriverDocs;
      state.activeView = "drivers";
      renderContent();
      document.querySelector(".driver-documents-panel")?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    if (target.dataset.viewVehicleDocs && currentUser().role === "admin") {
      state.requestedVehicleId = target.dataset.viewVehicleDocs;
      renderContent();
      document.querySelector(".vehicle-access-panel")?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    if (target.dataset.searchVehicles) return searchVehicles();
    if (target.dataset.open) return openModal(target.dataset.open);
    if (target.dataset.openVehicleDoc) return openVehicleDocumentModal(target.dataset.openVehicleDoc, target.dataset.docType || "");
    if (target.dataset.docDriver) return openDriverDocumentModal(target.dataset.docDriver);
    if (target.dataset.qrVehicle) return showVehicleQr(target.dataset.qrVehicle);
    if (target.dataset.openDocumentId) {
      try { await openDocument(target.dataset.openDocumentId); } catch (error) { console.error(error); showToast(error?.message || "Não foi possível abrir o documento."); }
      return;
    }
    if (target.dataset.editDocumentId) return openModal("document", target.dataset.editDocumentId);
    if (target.dataset.openDoc) {
      try { await openDocument(target.dataset.openDoc); } catch (error) { console.error(error); showToast(error?.message || "Não foi possível abrir o documento."); }
      return;
    }
    if (target.dataset.downloadDoc) {
      try { await downloadDocument(target.dataset.downloadDoc); } catch (error) { console.error(error); showToast(error?.message || "Não foi possível descarregar o documento."); }
      return;
    }
    if (target.id === "closeDocumentViewer") {
      return document.querySelector("#documentViewerModal")?.close();
    }
    if (target.dataset.editDriver) return openModal("driver", target.dataset.editDriver);
    if (target.dataset.editVehicle) return openModal("vehicle", target.dataset.editVehicle);
    if (target.dataset.editDocument) return openModal("document", target.dataset.editDocument);
    if (target.dataset.resetPassword) return openModal("admin-password", target.dataset.resetPassword);
    if (target.dataset.deleteDriver) return handleAdminAction({type:"delete-driver",id:target.dataset.deleteDriver});
    if (target.dataset.deleteVehicle) return handleAdminAction({type:"delete-vehicle",id:target.dataset.deleteVehicle});
    if (target.dataset.deleteDocument) return handleAdminAction({type:"delete-document",id:target.dataset.deleteDocument});
    if (target.dataset.requestPassword) return copyPasswordRequest();
    if (target.dataset.boltSync !== undefined) return syncBolt();
    if (target.dataset.boltRecoveryLookup !== undefined) return reviewBoltRecovery();
    if (target.dataset.boltRecoveryCancel !== undefined) return reviewBoltRecovery(true);
    if (["current", "previous"].includes(target.dataset.activityWeek)) {
      state.cartrackIgnitionHistory = null;
      state.cartrackIgnitionDay = "";
      state.activityWeek = target.dataset.activityWeek;
      state.activityPeriodDays = 7;
      renderActivity();
      return;
    }
    if (target.dataset.activityDays !== undefined) {
      const days = Number(target.dataset.activityDays);
      if ([1, 7, 30].includes(days)) { state.cartrackIgnitionHistory = null; state.cartrackIgnitionDay = ""; state.activityPeriodDays = days; state.activityWeek = null; renderActivity(); }
      return;
    }
    if (target.dataset.shiftMileage !== undefined) return loadShiftMileage();
    if (target.dataset.shiftRegister !== undefined) return loadShiftRegister();
    if (target.dataset.uberRides !== undefined) return loadUberRideHistory();
    if (target.dataset.boltRides !== undefined) return loadBoltRideHistory();
    if (target.dataset.boltRidesNext !== undefined) return loadBoltRideHistory(true);
    if (target.dataset.boltConfigCheck !== undefined) return checkBoltConfiguration();
    if (target.dataset.boltOnlineRead !== undefined) return loadBoltOnlineRead();
    if (target.dataset.boltActivitySync !== undefined) return syncBoltActivity();
    if (target.dataset.cartrackHistory !== undefined) return loadCartrackIgnitionHistory();
    if (target.dataset.cartrackSync !== undefined) return syncCartrack();
    const uberReportActions = {
      uberImportStatus: ["status", "#uberStatusCsv", "Não foi possível importar o estado Uber."],
      uberPreviewStatus: ["status", "#uberStatusCsv", "Não foi possível pré-visualizar o estado Uber.", true],
      uberImportActivity: ["activity", "#uberActivityCsv", "Não foi possível importar a atividade Uber."],
      uberImportTripActivity: ["trip_activity", "#uberTripActivityCsv", "Não foi possível importar as viagens Uber."],
      uberPreviewTripActivity: ["trip_activity", "#uberTripActivityCsv", "Não foi possível pré-visualizar as viagens Uber.", true],
      uberImportVehiclePerformance: ["vehicle_performance", "#uberVehiclePerformanceCsv", "Não foi possível importar o desempenho do veículo."],
      uberImportVehicleTimeDistance: ["vehicle_time_distance", "#uberVehicleTimeDistanceCsv", "Não foi possível importar o tempo e distância do veículo."],
      uberImportDriverTimeDistance: ["driver_time_distance", "#uberDriverTimeDistanceCsv", "Não foi possível importar o tempo e distância do motorista."],
      uberImportDriverQuality: ["driver_quality", "#uberDriverQualityCsv", "Não foi possível importar a qualidade do motorista."],
      uberImportDriverPayments: ["driver_payments", "#uberDriverPaymentsCsv", "Não foi possível importar os pagamentos de motorista."]
    };
    for (const [key, [type, selector, message, dryRun = false]] of Object.entries(uberReportActions)) {
      if (target.dataset[key] !== undefined) {
        try { await importUberReport(type, document.querySelector(selector), "", "", dryRun); }
        catch (error) { console.error(error); showToast(error?.message || message); }
        return;
      }
    }
    if (target.dataset.uberSync !== undefined) return syncUber();
    if (target.id === "logoutButton") return logout();
    if (target.id === "workWithUsButton") return openRecruitment();
    if (target.id === "backToLoginButton") return closeRecruitment();
    if (target.id === "closeModal" || target.id === "cancelModal") {
      if (allowAdminModalClose()) selectors.modal?.close();
      return;
    }
    if (target.id === "closeQrModal") return document.querySelector("#qrModal")?.close();
    if (target.id === "printQrButton") return printQr();
  });

  // Escape/cancel must not dismiss a form while the save is unresolved.
  selectors.modal?.addEventListener("cancel", allowAdminModalClose);
  selectors.form?.addEventListener("submit", submitModal);
  selectors.recruiterForm?.addEventListener("submit", async event => {
    event.preventDefault();
    const submitButton = selectors.recruiterForm.querySelector('button[type="submit"]');
    submitButton.disabled = true;
    try {
      await answerRecruiter(selectors.recruiterInput.value);
      selectors.recruiterInput.value = "";
    } finally {
      submitButton.disabled = false;
      selectors.recruiterInput.focus();
    }
  });
  selectors.candidateDocuments?.addEventListener("change", event => {
    const files = [...(event.target.files || [])];
    state.recruiterSession.files = files.slice(0, 3);
    state.recruiterSession.documents = state.recruiterSession.files.map(file => file.name);
    if (files.length > 3) addRecruiterMessage("assistant", "Só pode selecionar até 3 documentos. Foram considerados os primeiros 3.");
    if (state.recruiterSession.files.some(file => file.size > 4 * 1024 * 1024)) {
      addRecruiterMessage("assistant", "Cada documento deve ter no máximo 4 MB.");
    } else if (files.length) {
      addRecruiterMessage("assistant", `${state.recruiterSession.files.length} documento(s) selecionado(s): ${state.recruiterSession.documents.join(", ")}. Os ficheiros serão carregados quando confirmar a candidatura.`);
    }
  });

  supabaseClient.auth.onAuthStateChange((event, session) => {
    const portalUserId = state.openingSessionUserId || state.sessionUserId;
    const switched = event === "SIGNED_IN" && portalUserId && session?.user?.id !== portalUserId;
    if (switched || event === "SIGNED_OUT") {
      clearPortalSession();
      // Normal startup validates the new profile. QR access requires its own driver login.
      if (switched && !isVehicleQrMode()) window.location.reload();
    }
  });

  const generation = state.sessionGeneration;
  supabaseClient.auth.getSession().then(async ({ data }) => {
    if (generation !== state.sessionGeneration) return;
    if (isVehicleQrMode()) {
      if (data.session?.user) await supabaseClient.auth.signOut({ scope: "local" });
      selectors.loginOptions.innerHTML = '<div class="smartdocs-box"><strong>Acesso de motorista</strong><p>Entre com a conta do motorista autorizado para esta viatura.</p></div>';
      selectors.loginIdentifier.placeholder = "Email ou telemóvel do motorista";
      return;
    }
    if (data.session?.user) {
      try { await startAuthenticatedSession(data.session.user); }
      catch (error) { console.error(error); showToast(error?.message || "Não foi possível restaurar a sessão."); }
    }
  });
}

document.addEventListener("DOMContentLoaded", () => {
  renderLogin();
  bindPortalEvents();
});

// Conservative filename convention for both Drive ingestion paths.
// Unknown/ambiguous ownership is never inferred from substrings.
type Vehicle = { id?: unknown; plate?: unknown };
type Driver = { id?: unknown; full_name?: unknown; name?: unknown };
const conventions = [
  ["carta de conducao", "Carta de Condução", "driver"],
  ["carta conducao", "Carta de Condução", "driver"],
  ["cartao de cidadao", "Cartão de Cidadão", "driver"],
  ["cartao cidadao", "Cartão de Cidadão", "driver"],
  ["contrato", "Contrato", "driver"],
  ["condicoes particulares", "Seguro", "vehicle"],
  ["carta verde", "Carta Verde", "vehicle"],
  ["licenca tvde", "Licença TVDE", "vehicle"],
  ["inspecao insp", "IPO", "vehicle"],
  ["inspecao", "IPO", "vehicle"],
  ["seguro", "Seguro", "vehicle"],
  ["apolice", "Seguro", "vehicle"],
  ["ipo", "IPO", "vehicle"],
  ["insp", "IPO", "vehicle"],
  ["dua", "DUA", "vehicle"],
  ["livrete", "DUA", "vehicle"]
] as const;
function words(value: unknown): string {
  return typeof value === "string" ? value.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[-_()\s]+/g, " ").trim() : "";
}
function plateKey(value: unknown): string {
  const text = words(value);
  if (!/^(?:[a-z0-9]{6}|[a-z0-9]{2} [a-z0-9]{2} [a-z0-9]{2})$/.test(text)) return "";
  const key = text.replace(/ /g, "");
  return /[0-9]/.test(key) && /[a-z]/.test(key) ? key : "";
}
function validDate(year: string, month: string, day: string): string | null {
  const value = year + "-" + month + "-" + day;
  const parsed = new Date(value + "T00:00:00Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : null;
}
export function resolveDriveDocumentOwner(filename: unknown, vehicles: Vehicle[], drivers: Driver[]) {
  const name = typeof filename === "string" ? words(filename.replace(/\.[^.]+$/, "")) : "";
  const convention = conventions.find(([prefix]) => name === prefix || name.startsWith(prefix + " "));
  const result = { type: convention?.[1] ?? "Outros", expiryDate: null as string | null,
    vehicleId: null as string | null, driverId: null as string | null };
  if (!convention) return result;
  let owner = name.slice(convention[0].length).trim();
  const ymd = owner.match(/(?:^| )(20\d{2}) (\d{2}) (\d{2})$/);
  const dmy = owner.match(/(?:^| )(\d{2}) (\d{2}) (20\d{2})$/);
  if (ymd || dmy) {
    const date = ymd ? validDate(ymd[1],ymd[2],ymd[3]) : validDate(dmy![3],dmy![2],dmy![1]);
    if (!date) return result;
    result.expiryDate = date;
    owner = owner.slice(0, (ymd || dmy)!.index).trim();
  }
  if (convention[2] === "vehicle") {
    const key = plateKey(owner);
    if (!key) return result;
    const matches = vehicles.filter(item => plateKey(item.plate) === key);
    if (matches.length === 1 && typeof matches[0].id === "string" && matches[0].id) result.vehicleId = matches[0].id;
  } else {
    // A single given name is insufficient to identify a person.
    if (!owner.includes(" ")) return result;
    const matches = drivers.filter(item => words(item.full_name || item.name) === owner);
    if (matches.length === 1 && typeof matches[0].id === "string" && matches[0].id) result.driverId = matches[0].id;
  }
  return result;
}

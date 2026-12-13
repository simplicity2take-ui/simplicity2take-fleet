(function (root) {
  "use strict";
  const plateKey = v => typeof v === "string" ? v.toUpperCase().replace(/[^A-Z0-9]/g, "") : "";
  const identifier = v => typeof v === "string" || typeof v === "number" ? String(v).trim() : "";
  const km = v => {
    if (typeof v === "string" && /^\d+(?:\.\d+)?$/.test(v.trim())) v = Number(v);
    return Number.isFinite(v) && v >= 0 ? v : null;
  };
  const timestamp = v => {
    if (typeof v !== "string" || !/(Z|[+-]\d{2}(?::?\d{2})?)$/i.test(v)) return null;
    const n = Date.parse(v.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00"));
    return Number.isFinite(n) ? n : null;
  };
  const formatter = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon", year: "numeric", month: "2-digit", day: "2-digit" });
  const dayOf = at => formatter.format(new Date(at));
  const completed = new Set(["completed","complete","finished","success","successful","done","dropped_off"]);
  const bucket = (plate, day = null) => ({
    plate, day, readings: 0, observedKm: null, serviceKm: 0, pickupKm: 0, passengerKm: 0,
    unsplitServiceKm: 0, uberServiceKm: 0, boltServiceKm: 0, unknownKm: 0, crossDayKm: 0,
    uberReportedKm: null, boltReportedKm: null, uberTrips: 0, boltTrips: 0, uberDistanceCount: 0, boltDistanceCount: 0,
    invalid: false, identityConflict: false, tripConflict: false
  });
  function addDistance(b, field, n) { b[field] = (b[field] ?? 0) + n; }
  function addSegment(row, distance, classification) {
    addDistance(row, "observedKm", distance);
    if (!classification) { addDistance(row, "unknownKm", distance); return; }
    addDistance(row, "serviceKm", distance);
    addDistance(row, classification.platform + "ServiceKm", distance);
    addDistance(row, classification.phase + "Km", distance);
  }
  // Only a whole odometer interval contained in one confirmed service window is
  // classified. No interpolation, platform-distance subtraction or inference
  // from ignition / missing trips. Missing Uber online history is not offline.
  function classify(a, b, windows) {
    const overlaps = windows.filter(w => w.start < b && w.end > a);
    if (overlaps.length !== 1) return null;
    const w = overlaps[0];
    if (a < w.start || b > w.end) return null;
    return { platform: w.platform, phase: b <= w.pickup ? "pickup" : a >= w.pickup ? "passenger" : "unsplitService" };
  }
  function build({ range, snapshots = [], trips = [], vehicles = [] }) {
    if (!Number.isFinite(range?.start) || !Number.isFinite(range?.end) || range.end <= range.start) {
      return { vehicles: [], days: [], total: bucket(""), unmatchedTrips: 0, conflictingTrips: 0 };
    }
    const byPlate = new Map(), byId = new Map(), groups = new Map(), days = new Map();
    const group = (key, label) => {
      if (!groups.has(key)) groups.set(key, { row: bucket(label), points: new Map(), ids: new Set(), windows: [] });
      return groups.get(key);
    };
    const daily = (key, label, day) => {
      const id = key + "|" + day;
      if (!days.has(id)) days.set(id, bucket(label, day));
      return days.get(id);
    };
    for (const vehicle of vehicles) {
      const key = plateKey(vehicle.plate), id = identifier(vehicle.id);
      if (!key || !id) continue;
      if (!byPlate.has(key)) byPlate.set(key, new Set());
      byPlate.get(key).add(id);
      if (byId.has(id) && byId.get(id)?.key !== key) byId.set(id, null);
      else if (!byId.has(id)) byId.set(id, { key, plate: vehicle.plate, bolt: identifier(vehicle.boltVehicleUuid), uber: identifier(vehicle.uberVehicleUuid) });
    }
    for (const s of snapshots) {
      const key = plateKey(s.registration), observed = timestamp(s.observedAt), source = timestamp(s.eventTs);
      if (!key || observed === null || observed < range.start || observed > range.end) continue;
      const g = group(key, s.registration);
      const current = daily(key, g.row.plate, dayOf(observed === range.end ? observed - 1 : observed));
      const id = identifier(s.vehicleId);
      if (id) g.ids.add(id);
      const value = km(s.odometerKm);
      if (source !== observed || value === null) { g.row.invalid = true; current.invalid = true; continue; }
      if (g.points.has(observed) && g.points.get(observed) !== value) { g.row.invalid = true; current.invalid = true; }
      g.points.set(observed, value);
    }
    // Deduplicate by the source's own service identity; contradictory duplicates
    // are withheld rather than selecting whichever record was loaded first.
    const tripKeys = new Map(), conflictKeys = new Set(), sourceSignatures = new Map();
    // A conflicting source record is unsafe even if one copy cannot be mapped
    // to a local vehicle or lies outside the selected period.
    for (const t of trips) {
      const sourceId = identifier(t.sourceTripId);
      if (!sourceId || !["uber","bolt"].includes(t.platform)) continue;
      const key = t.platform + "|" + sourceId;
      const signature = JSON.stringify([identifier(t.vehicleId),plateKey(t.plate),identifier(t.vehicleUuid),
        identifier(t.driverId),identifier(t.driverUuid),String(t.status || "").trim().toLowerCase(),
        timestamp(t.acceptedAt),timestamp(t.pickupAt),timestamp(t.dropoffAt),timestamp(t.finishedAt),km(t.distance)]);
      if (sourceSignatures.has(key) && sourceSignatures.get(key) !== signature) conflictKeys.add(key);
      else sourceSignatures.set(key,signature);
    }
    let unmatchedTrips = 0, conflictingTrips = 0;
    for (const t of trips) {
      if (!["uber","bolt"].includes(t.platform) || !completed.has(String(t.status || "").trim().toLowerCase())) continue;
      const pickup = timestamp(t.pickupAt), end = timestamp(t.dropoffAt), accepted = timestamp(t.acceptedAt);
      const completion = end ?? timestamp(t.finishedAt);
      // Include an overlapping completed service even if it ends after the range.
      const starts = accepted ?? pickup;
      if (!((completion !== null && completion >= range.start && completion < range.end) ||
            (starts !== null && end !== null && starts < range.end && end > range.start))) continue;
      const sourceId = identifier(t.sourceTripId), localId = identifier(t.vehicleId), vehicle = byId.get(localId);
      const reportedPlate = plateKey(t.plate), reportedUuid = identifier(t.vehicleUuid);
      const validVehicle = vehicle && byPlate.get(vehicle.key)?.size === 1 &&
        (!reportedPlate || reportedPlate === vehicle.key) &&
        (!reportedUuid || !vehicle[t.platform] || reportedUuid === vehicle[t.platform]);
      if (!sourceId || !validVehicle) { unmatchedTrips++; continue; }
      const g = group(vehicle.key, vehicle.plate);
      const key = t.platform + "|" + sourceId;
      const record = { vehicle, g, platform: t.platform, pickup, accepted, end, completion, distance: km(t.distance) };
      const signature = JSON.stringify([vehicle.key, pickup, accepted, end, completion, record.distance, identifier(t.driverId), identifier(t.driverUuid), reportedPlate, reportedUuid]);
      if (tripKeys.has(key) && tripKeys.get(key).signature !== signature) {
        conflictKeys.add(key);
        tripKeys.get(key).record.g.row.tripConflict = true;
        g.row.tripConflict = true;
      } else if (!tripKeys.has(key)) tripKeys.set(key, { record, signature });
    }
    for (const [key, {record: r}] of tripKeys) {
      if (conflictKeys.has(key)) { r.g.row.tripConflict = true; conflictingTrips++; continue; }
      if (r.completion !== null && r.completion >= range.start && r.completion < range.end) {
        const row = daily(r.vehicle.key, r.g.row.plate, dayOf(r.completion));
        for (const b of [row, r.g.row]) {
          b[r.platform + "Trips"]++;
          if (r.distance !== null) { addDistance(b, r.platform + "ReportedKm", r.distance); b[r.platform + "DistanceCount"]++; }
        }
      }
      if (r.pickup === null || r.end === null || r.end <= r.pickup || (r.accepted !== null && r.accepted > r.pickup)) continue;
      r.g.windows.push({ platform: r.platform, start: r.accepted ?? r.pickup, pickup: r.pickup, end: r.end });
    }
    const collisionPlates = new Set(), providerIdentities = new Map();
    for (const [key, g] of groups) for (const id of g.ids) {
      const previous = providerIdentities.get(id);
      if (previous && previous !== key) { collisionPlates.add(previous); collisionPlates.add(key); }
      else providerIdentities.set(id, key);
    }
    for (const [key, g] of groups) {
      const points = [...g.points].sort((a,b) => a[0]-b[0]);
      const row = g.row;
      row.readings = points.length;
      row.identityConflict = g.ids.size > 1 || collisionPlates.has(key) || (byPlate.get(key)?.size ?? 0) > 1;
      if (points.some((p,i) => i && p[1] < points[i-1][1])) row.invalid = true;
      for (const p of points) daily(key,row.plate,dayOf(p[0] === range.end ? p[0]-1 : p[0])).readings++;
      if (row.invalid || row.identityConflict) {
        for (const [id, d] of days) if (id.startsWith(key+"|")) { d.invalid = row.invalid; d.identityConflict = row.identityConflict; }
        continue;
      }
      for (let i=1; i<points.length; i++) {
        const [a, first] = points[i-1], [b, last] = points[i];
        const distance = last-first;
        const classification = row.tripConflict || !byPlate.has(key) ? null : classify(a,b,g.windows);
        addSegment(row,distance,classification);
        // A reading at midnight can close the previous day; a segment spanning
        // days is kept in the period total without fictitious daily allocation.
        const firstDay = dayOf(a), lastDay = dayOf(b-1);
        if (firstDay === lastDay) addSegment(daily(key,row.plate,firstDay),distance,classification);
        else row.crossDayKm += distance;
      }
    }
    const total = bucket("Total");
    const rows = [...groups.values()].map(g=>g.row).sort((a,b)=>a.plate.localeCompare(b.plate));
    for (const r of rows) {
      for (const field of ["observedKm","uberReportedKm","boltReportedKm"]) if (r[field] !== null) addDistance(total,field,r[field]);
      for (const field of ["readings","serviceKm","pickupKm","passengerKm","unsplitServiceKm","uberServiceKm","boltServiceKm","unknownKm","crossDayKm","uberTrips","boltTrips","uberDistanceCount","boltDistanceCount"]) total[field] += r[field];
    }
    return { vehicles:rows, days:[...days.values()].sort((a,b)=>b.day.localeCompare(a.day)||a.plate.localeCompare(b.plate)), total, unmatchedTrips, conflictingTrips };
  }
  const api = { build, dayOf };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.FleetMileageReport = api;
})(typeof globalThis !== "undefined" ? globalThis : this);

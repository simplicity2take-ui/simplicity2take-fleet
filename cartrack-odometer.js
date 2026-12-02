(function (root) {
  "use strict";

  function kilometres(value) {
    if (typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value.trim())) value = Number(value);
    return Number.isFinite(value) && value >= 0 ? value : null;
  }

  function verified(row, observation, vehicle) {
    const sources = [row, observation, vehicle];
    const ids = sources.map(source => String(source?.vehicle_id ?? "").trim()).filter(Boolean);
    const plates = sources.map(source => String(source?.registration ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "")).filter(Boolean);
    if (new Set(ids).size > 1 || new Set(plates).size > 1) return null;
    const km = kilometres(row.odometer_km);
    return observation != null && kilometres(observation.odometer) !== km ? null : km;
  }

  function currentEventTime(row, timestamp) {
    // Older rows can predate storage of the original CarTrack response.
    if (row.raw?.status == null) return row.event_ts;
    const sourceTime = timestamp(row.raw.status.event_ts);
    return sourceTime !== null && sourceTime === timestamp(row.event_ts) ? row.event_ts : null;
  }

  const api = {
    currentEventTime,
    current: row => verified(row, row.raw?.status, row.raw?.vehicle),
    snapshot: row => verified(row, row.raw)
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.CartrackOdometer = api;
})(typeof globalThis !== "undefined" ? globalThis : this);

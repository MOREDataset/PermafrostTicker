// Data access shared by the Cloudflare Worker (live API) and the GitHub Pages build
// (scripts/build-static-data.mjs, run by GitHub Actions). Plain JavaScript, no platform APIs
// beyond fetch, so it runs in both places.
import { parseHeader, parseRecords, listingNames, qc } from "./toa5.js";
import { batteryColumn } from "./record.js";

export const STATION_BASE = "https://gwscientific.com/remote/UND_DOT_RWIS/";
const LOGGER_OFFSET = "-09:00"; // logger clocks run on Alaska Standard Time all year
const INSTALL_CUTOFF = { DBSF27: "2026-10-11 00:00:00" }; // bench/installation data before this
// One rule set for the whole site, the same as the visit priority (decide.js): files arrive about hourly,
// so a record is late after 3 hours and the station silent after 6; the battery is low below 12.2 V and
// close to the cutoff within 0.3 V of 11.0 V (DBSF10 went silent at 11.05 V).
const LATE_MIN = 180;
const SILENT_MIN = 360;
const BATTERY_LOW_V = 12.2;
const BATTERY_NEAR_CUTOFF_V = 11.3;
const UA = "GEOTITAN-globe/0.1 (research dashboard)";

// ---------------------------------------------------------------- small helpers
// Per-process memory cache (a Worker isolate or one build run). Best effort only.
const memo = new Map();
export async function cached(key, ttlSeconds, producer) {
  const hit = memo.get(key);
  const now = Date.now();
  if (hit && now - hit.t < ttlSeconds * 1000) return hit.v;
  try {
    const v = await producer();
    memo.set(key, { t: now, v });
    return v;
  } catch (e) {
    if (hit) return hit.v; // serve the old copy if the refresh fails
    throw e;
  }
}

export async function fetchText(url, init = {}) {
  const r = await fetch(url, { ...init, headers: { "user-agent": UA, ...(init.headers || {}) } });
  if (!r.ok && r.status !== 206) throw new Error(`${url} -> HTTP ${r.status}`);
  return { text: await r.text(), status: r.status };
}

// ---------------------------------------------------------------- satellites
/** TLE text for the catalogue from CelesTrak (one small query per satellite). */
// CelesTrak's usage policy: GP data change every 2 hours, download them once per update, and stop
// querying at the first error response (https://celestrak.org/usage-policy.php). So the requests go
// one after another and stop at the first failure; callers keep the result for 2 hours.
export async function fetchTle(satellites, init = {}) {
  const parts = [];
  for (const s of satellites) {
    let text;
    try {
      ({ text } = await fetchText(`https://celestrak.org/NORAD/elements/gp.php?CATNR=${s.norad}&FORMAT=TLE`, init));
    } catch (e) {
      console.warn(`CelesTrak stopped at ${s.name}: ${e.message}`);
      break;
    }
    const lines = text.trim().split(/\r?\n/).map((l) => l.trimEnd());
    if (lines.length >= 3 && lines[1].startsWith("1 ") && lines[2].startsWith("2 ")) parts.push([s.name, lines[1], lines[2]].join("\n"));
  }
  const ok = parts;
  if (ok.length < satellites.length / 2) throw new Error("CelesTrak unavailable");
  return ok.join("\n") + "\n";
}

// ---------------------------------------------------------------- stations
async function stationFiles(station) {
  return cached(`listing:${station}`, 3600, async () => {
    const { text } = await fetchText(`${STATION_BASE}${station}/data/`);
    return listingNames(text, station);
  });
}

/** Header + the last `tailBytes` of one station table. */
export async function readTable(station, table, tailBytes) {
  const names = await stationFiles(station);
  const name = names.find((n) => n.endsWith(`_${table}.dat`));
  if (!name) return { rows: [], file: null };
  const url = `${STATION_BASE}${station}/data/${encodeURIComponent(name)}`;
  const header = await cached(`head:${url}`, 6 * 3600, async () => {
    const { text } = await fetchText(url, { headers: { range: "bytes=0-8191" } });
    return parseHeader(text.slice(0, 8192));
  });
  return cached(`tail:${url}:${tailBytes}`, 600, async () => {
    const { text, status } = await fetchText(url, { headers: { range: `bytes=-${tailBytes}` } });
    // A server that ignores Range sends the whole file (200): keep only its end.
    const body = status === 200 ? text.slice(-tailBytes) : text;
    let rows = qc(parseRecords(body, header.names, true));
    const cut = INSTALL_CUTOFF[station];
    if (cut) rows = rows.filter((r) => r.TIMESTAMP >= cut);
    return { rows, file: name, names: header.names };
  });
}

/** A whole station table (for the GitHub Actions build; several MB, so not for the Worker). */
export async function readFullTable(station, table) {
  const names = await stationFiles(station);
  const name = names.find((n) => n.endsWith(`_${table}.dat`));
  if (!name) return { rows: [], file: null, names: [] };
  const url = `${STATION_BASE}${station}/data/${encodeURIComponent(name)}`;
  const { text } = await fetchText(url);
  const header = parseHeader(text.slice(0, 8192));
  let rows = qc(parseRecords(text, header.names, false));
  const cut = INSTALL_CUTOFF[station];
  if (cut) rows = rows.filter((r) => r.TIMESTAMP >= cut);
  return { rows, file: name, names: header.names, url };
}

const iso = (ts) => (ts ? ts.replace(" ", "T") + LOGGER_OFFSET : null);

/**
 * Health colour and reason. `lagMin`: how old the last record was when the files were read (in the static
 * build, when they were copied), so a late copy of the files does not turn every station red.
 */
export function health(lagMin, batt) {
  if (lagMin == null) return ["red", "no data"];
  if (lagMin > SILENT_MIN) return ["red", `no new record for ${(lagMin / 60).toFixed(1)} h`];
  if (batt != null && batt <= BATTERY_NEAR_CUTOFF_V) return ["red", `battery ${batt.toFixed(2)} V, near the 11.0 V cutoff`];
  if (lagMin > LATE_MIN) return ["orange", `last record ${(lagMin / 60).toFixed(1)} h old`];
  if (batt != null && batt < BATTERY_LOW_V) return ["orange", `battery low (${batt.toFixed(2)} V)`];
  return ["green", "reporting normally"];
}

/** Latest values of one station. `age_min` is relative to now; static builds recompute it in the browser. */
export async function latest(st) {
  const out = { id: st.id };
  try {
    const [q, d] = await Promise.all([readTable(st.id, "QtrHrly", 16384), readTable(st.id, "HrlyDiag", 8192)]);
    const row = q.rows.at(-1);
    if (row) {
      out.time = iso(row.TIMESTAMP);
      out.age_min = Math.round((Date.now() - Date.parse(out.time)) / 60000);
      out.lag_min = out.age_min; // read live: the age at reading time is the age now
      out.air_c = row.AirT_Primary_C ?? null;
      out.rh_pct = row.RH ?? null;
      out.soil_c = Object.fromEntries(st.soil_channels.map((c) => [c.depth_cm, row[`SoilT_${c.channel}_C`] ?? null]));
    }
    // the newest hourly diagnostics row with a plausible battery voltage
    const bcol = batteryColumn(d.names || []);
    const drow = bcol ? d.rows.findLast((r) => r[bcol] != null) : null;
    out.batt_v = drow ? drow[bcol] : null;
    out.batt_time = drow ? iso(drow.TIMESTAMP) : null;
  } catch (e) {
    out.error = String(e.message || e);
  }
  [out.health, out.health_reason] = health(out.lag_min ?? null, out.batt_v);
  return out;
}

/** Quarter-hour air, RH and soil temperatures for the last `days` days. */
export async function series(st, days) {
  // ~400 bytes per quarter-hour record, 96 records a day
  const tail = Math.min(400 * 96 * days + 4096, 400_000);
  const q = await readTable(st.id, "QtrHrly", tail);
  const since = Date.now() - days * 86400_000;
  const keep = ["AirT_Primary_C", "RH", ...st.soil_channels.map((c) => `SoilT_${c.channel}_C`)];
  const rows = q.rows
    .map((r) => ({ t: iso(r.TIMESTAMP), ...Object.fromEntries(keep.map((k) => [k, r[k] ?? null])) }))
    .filter((r) => Date.parse(r.t) >= since);
  return { id: st.id, file: q.file, timezone: "AKST (UTC-9)", columns: keep, rows };
}

// ---------------------------------------------------------------- point queries
// These URLs are public and also called straight from the browser on the GitHub Pages build.
export const ASF_KINDS = {
  s1: { platform: "SENTINEL-1", processingLevel: "GRD_HD", days: 45 },
  nisar: { dataset: "NISAR", processingLevel: "RRSD", days: 120 }, // raw (L0B) products: one per acquisition, newest first; skips ancillary files
  uavsar: { platform: "UAVSAR", processingLevel: "PROJECTED" },
};

export function asfUrl(kind, lat, lon) {
  const k = ASF_KINDS[kind];
  const p = new URLSearchParams({ intersectsWith: `POINT(${lon.toFixed(4)} ${lat.toFixed(4)})`, maxResults: "8", output: "geojson" });
  for (const key of ["platform", "dataset", "processingLevel"]) if (k[key]) p.set(key, k[key]);
  if (k.days) p.set("start", new Date(Date.now() - k.days * 86400_000).toISOString().slice(0, 10));
  return `https://api.daac.asf.alaska.edu/services/search/param?${p}`;
}

export function asfScenes(gj) {
  const scenes = (gj.features || []).map((f) => {
    const pr = f.properties || {};
    return {
      id: pr.sceneName || pr.fileID,
      time: pr.startTime,
      platform: pr.platform,
      beam: pr.beamModeType,
      direction: pr.flightDirection,
      polarization: pr.polarization,
      level: pr.processingLevel,
      browse: Array.isArray(pr.browse) ? pr.browse[0] : pr.browse || null,
      url: pr.url || null,
      footprint: f.geometry || null,
    };
  });
  // ancillary products (e.g. NISAR's ECMWF_SMST files) carry no acquisition time: leave them out
  return scenes.filter((s) => s.time && !Number.isNaN(Date.parse(s.time))).sort((a, b) => (a.time < b.time ? 1 : -1));
}

export function soilUrl(lat, lon, props = ["clay", "sand", "soc", "bdod"]) {
  const p = new URLSearchParams({ lon: lon.toFixed(4), lat: lat.toFixed(4), value: "mean" });
  for (const prop of props) p.append("property", prop);
  for (const d of ["0-5cm", "5-15cm", "15-30cm", "30-60cm", "60-100cm"]) p.append("depth", d);
  return `https://rest.isric.org/soilgrids/v2.0/properties/query?${p}`;
}

export function soilLayers(r) {
  return (r.properties?.layers || []).map((L) => ({
    name: L.name,
    units: L.unit_measure?.target_units,
    depths: L.depths.map((d) => ({
      label: d.label,
      top_cm: d.range?.top_depth,
      bottom_cm: d.range?.bottom_depth,
      value: d.values?.mean == null ? null : d.values.mean / (L.unit_measure?.d_factor || 1),
    })),
  }));
}

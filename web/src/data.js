// Where the site gets its data. Two builds share the same code:
//  * Cloudflare (default): a Worker answers /api/... live, with Auth0 sign-in.
//  * GitHub Pages (VITE_STATIC=1): no server. GitHub Actions saves station data and satellite
//    orbits as files next to the site every hour; ASF and SoilGrids are called from the browser.
import { api } from "./auth.js";
import { asfUrl, asfScenes, soilUrl, soilLayers, health } from "../../worker/data.js";
import { buildRecord } from "../../worker/record.js";

export const STATIC = import.meta.env.VITE_STATIC === "1";
export const BASE = import.meta.env.BASE_URL; // "/" or "/PermafrostTicker/"
export const asset = (path) => `${BASE}${path.replace(/^\//, "")}`;

async function getJson(url) {
  const r = await fetch(url);
  if (!r.ok) {
    const e = new Error(`HTTP ${r.status}`);
    e.status = r.status;
    throw e;
  }
  return r.json();
}

/** Satellite orbit elements as TLE text, and where they came from. */
export async function getTle() {
  const tries = STATIC
    ? [[asset("data/live/tle.txt"), "CelesTrak (refreshed hourly)"]]
    : [["/api/tle", "CelesTrak (live)"]];
  for (const [url, label] of tries) {
    try {
      const r = await fetch(url);
      if (r.ok && (STATIC || r.headers.get("x-tle-source") === "celestrak")) return { text: await r.text(), source: label };
    } catch {
      /* try the next */
    }
  }
  const r = await fetch(asset("data/tle_fallback.txt"));
  return { text: await r.text(), source: "bundled snapshot (16 Dec 2026)" };
}

let snapshot = null; // when GitHub Actions wrote the station files (static build only)
export const snapshotTime = () => snapshot;

/** Latest values for every station. */
export async function getLive() {
  if (!STATIC) return (await api("/api/stations")).live;
  const j = await getJson(asset("data/live/stations.json"));
  snapshot = j.written || null;
  // The files were copied at `written` (about hourly, sometimes later). The age of each record is counted
  // up to now for display, but its health from the copy time: a late copy is not a silent station.
  const copied = Date.parse(j.written) || Date.now();
  return j.live.map((l) => {
    if (!l.time) return l;
    const t = Date.parse(l.time);
    const age = Math.round((Date.now() - t) / 60000);
    const lag = Math.max(0, Math.round((copied - t) / 60000));
    const [h, reason] = health(lag, l.batt_v);
    return { ...l, age_min: age, lag_min: lag, health: h, health_reason: reason };
  });
}

/** Quarter-hour series for one station over the last `days` days. */
export async function getSeries(id, days = 3) {
  if (!STATIC) return api(`/api/stations/${id}?days=${days}`);
  const s = await getJson(asset(`data/live/${id}.json`));
  const since = Date.now() - days * 86400_000;
  return { ...s, rows: s.rows.filter((r) => Date.parse(r.t) >= since) };
}

/** Latest radar acquisitions over a point (ASF). */
export async function getAsf(kind, lat, lon) {
  if (!STATIC) return api(`/api/asf?kind=${kind}&lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`);
  return { kind, lat, lon, scenes: asfScenes(await getJson(asfUrl(kind, lat, lon))) };
}

/** SoilGrids profile at a point. */
export async function getSoil(lat, lon, props) {
  if (!STATIC && !props) return api(`/api/soil?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`);
  const url = soilUrl(lat, lon, props);
  return { lat, lon, url, layers: soilLayers(await getJson(url)) };
}

/**
 * The station's whole record (hourly and daily values, completeness, battery) for the site report.
 * The Worker build has no whole-record endpoint (too heavy for a request), so it rebuilds the same
 * structure from the last 7 days.
 */
const records = new Map();
export function getRecord(st) {
  if (!records.has(st.id)) records.set(st.id, loadRecord(st).catch((e) => (records.delete(st.id), Promise.reject(e))));
  return records.get(st.id);
}
async function loadRecord(st) {
  if (STATIC) return getJson(asset(`data/live/${st.id}_record.json`));
  const s = await api(`/api/stations/${st.id}?days=7`);
  const rows = s.rows.map((r) => ({ ...r, TIMESTAMP: r.t.slice(0, 19).replace("T", " ") }));
  return { ...buildRecord(st, rows), partial: "last 7 days only" };
}

/** Download links for the station's whole record, when the build provides them. */
export const recordCsvUrl = (id) => (STATIC ? asset(`data/live/${id}_qtrhrly.csv`) : null);

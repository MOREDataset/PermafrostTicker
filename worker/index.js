// GEOTITAN Worker: serves the static site (from ./dist) and a small /api.
//
//   GET /api/config              public   Auth0 settings for the browser (public values only)
//   GET /api/tle                 public   satellite orbit elements (CelesTrak, cached 6 h, bundled fallback)
//   GET /api/stations            data     station list + latest values
//   GET /api/stations/:id?days=3 data     quarter-hour series for one station
//   GET /api/asf?kind=&lat=&lon= data     latest Sentinel-1 / NISAR / UAVSAR acquisitions over a point (ASF)
//   GET /api/soil?lat=&lon=      data     SoilGrids profile at a point
//   GET /api/private/alt         private  internal active-layer thickness raster (PNG)
//   GET /api/private/alt.json    private  its bounds and colour scale
//
// "data" endpoints need a valid Auth0 token once Auth0 is configured (preview mode before that).
// "private" endpoints always need a valid token, so they stay locked until Auth0 is set up.

import { createRemoteJWKSet, jwtVerify } from "jose";
import { parseHeader, parseRecords, listingNames, qc } from "./toa5.js";
import altPng from "./private/alt_overlay.png";
import altInfo from "./private/alt_overlay.json";
import { SATELLITES } from "../web/src/satellite-catalog.js";
import STATIONS from "../web/public/data/stations.json";

const STATION_BASE = "https://gwscientific.com/remote/UND_DOT_RWIS/";
const LOGGER_OFFSET = "-09:00"; // logger clocks run on Alaska Standard Time all year
const INSTALL_CUTOFF = { DBSF27: "2026-10-11 00:00:00" }; // bench/installation data before this
const STALE_MIN = 120;
const BATTERY_LOW_V = 12.2;
const BATTERY_WARN_V = 12.4;
const UA = "GEOTITAN-globe/0.1 (research dashboard)";

// ---------------------------------------------------------------- small helpers
const json = (data, status = 200, maxAge = 0) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": maxAge ? `private, max-age=${maxAge}` : "no-store",
    },
  });

const fail = (status, message) => json({ error: message }, status);

// Per-isolate memory cache. Cloudflare keeps an isolate alive between requests, so this
// spares the upstream servers most repeat downloads. Best effort only.
const memo = new Map();
async function cached(key, ttlSeconds, producer) {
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

async function fetchText(url, init = {}) {
  const r = await fetch(url, { ...init, headers: { "user-agent": UA, ...(init.headers || {}) } });
  if (!r.ok && r.status !== 206) throw new Error(`${url} -> HTTP ${r.status}`);
  return { text: await r.text(), status: r.status };
}

function num(v, lo, hi) {
  const x = Number(v);
  return Number.isFinite(x) && x >= lo && x <= hi ? x : null;
}

// ---------------------------------------------------------------- Auth0
function authSettings(env) {
  const domain = (env.AUTH0_DOMAIN || "").trim().replace(/^https?:\/\//, "").replace(/\/$/, "");
  const clientId = (env.AUTH0_CLIENT_ID || "").trim();
  const audience = (env.AUTH0_AUDIENCE || "").trim();
  return domain && clientId && audience ? { domain, clientId, audience } : null;
}

let jwks = null;
let jwksDomain = null;
async function verifiedUser(request, env) {
  const auth = authSettings(env);
  if (!auth) return null;
  const h = request.headers.get("authorization") || "";
  const token = h.startsWith("Bearer ") ? h.slice(7) : null;
  if (!token) return null;
  if (!jwks || jwksDomain !== auth.domain) {
    jwks = createRemoteJWKSet(new URL(`https://${auth.domain}/.well-known/jwks.json`));
    jwksDomain = auth.domain;
  }
  try {
    const { payload } = await jwtVerify(token, jwks, {
      issuer: `https://${auth.domain}/`,
      audience: auth.audience,
    });
    return payload;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- satellites
async function tle() {
  return cached("tle", 6 * 3600, async () => {
    const parts = await Promise.all(
      SATELLITES.map(async (s) => {
        try {
          const { text } = await fetchText(
            `https://celestrak.org/NORAD/elements/gp.php?CATNR=${s.norad}&FORMAT=TLE`,
            { cf: { cacheTtl: 6 * 3600, cacheEverything: true } },
          );
          const lines = text.trim().split(/\r?\n/).map((l) => l.trimEnd());
          if (lines.length >= 3 && lines[1].startsWith("1 ") && lines[2].startsWith("2 ")) {
            return [s.name, lines[1], lines[2]].join("\n");
          }
        } catch {
          /* fall through */
        }
        return null;
      }),
    );
    const ok = parts.filter(Boolean);
    if (ok.length < SATELLITES.length / 2) throw new Error("CelesTrak unavailable");
    return ok.join("\n") + "\n";
  });
}

// ---------------------------------------------------------------- stations
async function stationFiles(station) {
  return cached(`listing:${station}`, 3600, async () => {
    const { text } = await fetchText(`${STATION_BASE}${station}/data/`);
    return listingNames(text, station);
  });
}

/** Header + the last `tailBytes` of one station table. */
async function readTable(station, table, tailBytes) {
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
    return { rows, file: name };
  });
}

const iso = (ts) => (ts ? ts.replace(" ", "T") + LOGGER_OFFSET : null);

function health(ageMin, batt) {
  if (ageMin == null) return ["red", "no data"];
  if (ageMin > STALE_MIN) return ["red", `no new record for ${(ageMin / 60).toFixed(1)} h`];
  if (batt != null && batt < BATTERY_LOW_V) return ["red", `battery low (${batt.toFixed(2)} V)`];
  if (batt != null && batt < BATTERY_WARN_V) return ["orange", `battery getting low (${batt.toFixed(2)} V)`];
  return ["green", "reporting normally"];
}

async function latest(st) {
  const out = { id: st.id };
  try {
    const [q, d] = await Promise.all([readTable(st.id, "QtrHrly", 16384), readTable(st.id, "HrlyDiag", 8192)]);
    const row = q.rows.at(-1);
    if (row) {
      out.time = iso(row.TIMESTAMP);
      out.age_min = Math.round((Date.now() - Date.parse(out.time)) / 60000);
      out.air_c = row.AirT_Primary_C ?? null;
      out.rh_pct = row.RH ?? null;
      out.soil_c = Object.fromEntries(st.soil_channels.map((c) => [c.depth_cm, row[`SoilT_${c.channel}_C`] ?? null]));
    }
    const drow = d.rows.at(-1);
    out.batt_v = drow ? (drow.Batt_V ?? drow.Batt_V_Avg ?? null) : null;
  } catch (e) {
    out.error = String(e.message || e);
  }
  [out.health, out.health_reason] = health(out.age_min, out.batt_v);
  return out;
}

async function series(st, days) {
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
const ASF_KINDS = {
  s1: { platform: "SENTINEL-1", processingLevel: "GRD_HD", days: 45 },
  nisar: { dataset: "NISAR", days: 120 },
  uavsar: { platform: "UAVSAR", processingLevel: "PROJECTED" },
};

async function asf(kind, lat, lon) {
  const k = ASF_KINDS[kind];
  const p = new URLSearchParams({
    intersectsWith: `POINT(${lon.toFixed(4)} ${lat.toFixed(4)})`,
    maxResults: "8",
    output: "geojson",
  });
  for (const key of ["platform", "dataset", "processingLevel"]) if (k[key]) p.set(key, k[key]);
  if (k.days) p.set("start", new Date(Date.now() - k.days * 86400_000).toISOString().slice(0, 10));
  const key = `asf:${p}`;
  return cached(key, 1800, async () => {
    const { text } = await fetchText(`https://api.daac.asf.alaska.edu/services/search/param?${p}`);
    const gj = JSON.parse(text);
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
    scenes.sort((a, b) => (a.time < b.time ? 1 : -1));
    return { kind, lat, lon, scenes };
  });
}

async function soil(lat, lon) {
  const p = new URLSearchParams({ lon: lon.toFixed(4), lat: lat.toFixed(4), value: "mean" });
  for (const prop of ["clay", "sand", "soc", "bdod"]) p.append("property", prop);
  for (const d of ["0-5cm", "5-15cm", "15-30cm", "30-60cm", "60-100cm"]) p.append("depth", d);
  return cached(`soil:${p}`, 86400, async () => {
    const { text } = await fetchText(`https://rest.isric.org/soilgrids/v2.0/properties/query?${p}`);
    const r = JSON.parse(text);
    const layers = (r.properties?.layers || []).map((L) => ({
      name: L.name,
      units: L.unit_measure?.target_units,
      depths: L.depths.map((d) => ({
        label: d.label,
        top_cm: d.range?.top_depth,
        bottom_cm: d.range?.bottom_depth,
        value: d.values?.mean == null ? null : d.values.mean / (L.unit_measure?.d_factor || 1),
      })),
    }));
    return { lat, lon, layers };
  });
}

// ---------------------------------------------------------------- router
async function api(request, env, url) {
  const path = url.pathname.replace(/\/+$/, "");
  const auth = authSettings(env);

  if (path === "/api/config") {
    return json({ auth, preview: !auth, version: "0.1.0" });
  }
  if (path === "/api/tle") {
    try {
      return new Response(await tle(), {
        headers: { "content-type": "text/plain", "cache-control": "public, max-age=3600", "x-tle-source": "celestrak" },
      });
    } catch {
      return env.ASSETS.fetch(new URL("/data/tle_fallback.txt", url));
    }
  }

  const user = await verifiedUser(request, env);
  if (path.startsWith("/api/private/")) {
    if (!user) return fail(auth ? 401 : 403, auth ? "sign in required" : "locked until sign-in is set up");
    if (path === "/api/private/alt") {
      return new Response(altPng, { headers: { "content-type": "image/png", "cache-control": "private, max-age=3600" } });
    }
    if (path === "/api/private/alt.json") return json(altInfo, 200, 3600);
    return fail(404, "not found");
  }
  if (auth && !user) return fail(401, "sign in required");

  const lat = num(url.searchParams.get("lat"), -90, 90);
  const lon = num(url.searchParams.get("lon"), -180, 180);
  try {
    if (path === "/api/stations") {
      const live = await Promise.all(STATIONS.stations.map(latest));
      return json({ stations: STATIONS.stations, live, source: STATIONS.source }, 200, 300);
    }
    const m = path.match(/^\/api\/stations\/([A-Z0-9]+)$/);
    if (m) {
      const st = STATIONS.stations.find((s) => s.id === m[1]);
      if (!st) return fail(404, "unknown station");
      const days = num(url.searchParams.get("days") ?? 3, 1, 7) ?? 3;
      return json(await series(st, Math.round(days)), 200, 300);
    }
    if (path === "/api/asf") {
      const kind = url.searchParams.get("kind");
      if (!ASF_KINDS[kind] || lat == null || lon == null) return fail(400, "kind, lat and lon required");
      return json(await asf(kind, lat, lon), 200, 1800);
    }
    if (path === "/api/soil") {
      if (lat == null || lon == null) return fail(400, "lat and lon required");
      return json(await soil(lat, lon), 200, 86400);
    }
  } catch (e) {
    return fail(502, `upstream error: ${e.message || e}`);
  }
  return fail(404, "not found");
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      if (request.method !== "GET") return fail(405, "GET only");
      return api(request, env, url);
    }
    return env.ASSETS.fetch(request);
  },
};

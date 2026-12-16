// GEOTITAN Worker (Cloudflare): serves the static site (from ./dist) and a small /api.
// Not needed for the GitHub Pages build, which uses data prepared by GitHub Actions instead.
//
//   GET /api/config              public   Auth0 settings for the browser (public values only)
//   GET /api/tle                 public   satellite orbit elements (CelesTrak, cached 6 h, bundled fallback)
//   GET /api/stations            data     station list + latest values
//   GET /api/stations/:id?days=3 data     quarter-hour series for one station
//   GET /api/asf?kind=&lat=&lon= data     latest Sentinel-1 / NISAR / UAVSAR acquisitions over a point (ASF)
//   GET /api/soil?lat=&lon=      data     SoilGrids profile at a point
//
// "data" endpoints need a valid Auth0 token once Auth0 is configured (preview mode before that).

import { createRemoteJWKSet, jwtVerify } from "jose";
import { cached, fetchText, fetchTle, latest, series, ASF_KINDS, asfUrl, asfScenes, soilUrl, soilLayers } from "./data.js";
import { SATELLITES } from "../web/src/satellite-catalog.js";
import STATIONS from "../web/public/data/stations.json";

const json = (data, status = 200, maxAge = 0) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": maxAge ? `private, max-age=${maxAge}` : "no-store",
    },
  });

const fail = (status, message) => json({ error: message }, status);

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
    const { payload } = await jwtVerify(token, jwks, { issuer: `https://${auth.domain}/`, audience: auth.audience });
    return payload;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- router
async function api(request, env, url) {
  const path = url.pathname.replace(/\/+$/, "");
  const auth = authSettings(env);

  if (path === "/api/config") return json({ auth, preview: !auth, version: "0.1.0" });
  if (path === "/api/tle") {
    try {
      const text = await cached("tle", 6 * 3600, () => fetchTle(SATELLITES, { cf: { cacheTtl: 6 * 3600, cacheEverything: true } }));
      return new Response(text, {
        headers: { "content-type": "text/plain", "cache-control": "public, max-age=3600", "x-tle-source": "celestrak" },
      });
    } catch {
      return env.ASSETS.fetch(new URL("/data/tle_fallback.txt", url));
    }
  }

  const user = await verifiedUser(request, env);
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
      const u = asfUrl(kind, lat, lon);
      const scenes = await cached(u, 1800, async () => asfScenes(JSON.parse((await fetchText(u)).text)));
      return json({ kind, lat, lon, scenes }, 200, 1800);
    }
    if (path === "/api/soil") {
      if (lat == null || lon == null) return fail(400, "lat and lon required");
      const u = soilUrl(lat, lon);
      const layers = await cached(u, 86400, async () => soilLayers(JSON.parse((await fetchText(u)).text)));
      return json({ lat, lon, layers }, 200, 86400);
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

// One-off check of station positions (scratch branch only): road distance, USGS 3DEP elevation,
// named places nearby, and any position fields the loggers carry.
const UA = { "user-agent": "geotitan-position-check/1.0 (+https://github.com/MOREDataset/PermafrostTicker)" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const C = [
  ["DYTF20 listed", 65.8259, -149.5346, 1924],
  ["DBSF10 original site (photo GPS May 2026)", 66.138185, -150.173455, null],
  ["DBSF10* 2026 station (read from wiki map)", 66.1808, -150.0876, null],
  ["DBSF27 listed", 67.684157, -149.726958, 1466],
  ["DBSF27 photo GPS (Oct 2026)", 67.6944, -149.73215, 1466],
  ["DBNF26 listed", 68.108451, -149.532086, 3541],
  ["DBNF26 photo GPS (4-5 Oct 2026)", 68.17793, -149.42887, 3541],
  ["DBNF22 listed", 68.628139, -149.592644, 2392],
  ["DBNF23 listed", 68.640056, -149.515086, 2967],
];
function local(lat0, lon0) {
  const kx = 111.32 * Math.cos((lat0 * Math.PI) / 180), ky = 110.57;
  return (lat, lon) => [(lon - lon0) * kx, (lat - lat0) * ky];
}
function segDist(p, a, b) {
  const [px, py] = p, [ax, ay] = a, [bx, by] = b;
  const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
  let t = L ? ((px - ax) * dx + (py - ay) * dy) / L : 0; t = Math.max(0, Math.min(1, t));
  return [Math.hypot(px - (ax + t * dx), py - (ay + t * dy)), ax + t * dx, ay + t * dy];
}
async function overpass(q) {
  for (const host of ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"]) {
    try {
      const r = await fetch(host, { method: "POST", signal: AbortSignal.timeout(45000), headers: { ...UA, "content-type": "application/x-www-form-urlencoded" }, body: "data=" + encodeURIComponent(q) });
      if (r.ok) return await r.json();
      console.log("overpass", host, r.status);
    } catch (e) { console.log("overpass", host, e.message); }
  }
  return null;
}
async function epqs(lat, lon) {
  for (let i = 0; i < 2; i++) {
    try {
      const r = await fetch(`https://epqs.nationalmap.gov/v1/json?x=${lon}&y=${lat}&units=Meters&wkid=4326&includeDate=false`, { headers: UA, signal: AbortSignal.timeout(15000) });
      if (r.ok) { const j = await r.json(); const v = Number(j.value); if (Number.isFinite(v) && v > -1000) return v; }
    } catch (e) { /* retry */ }
    await sleep(1500);
  }
  return null;
}
const out = { candidates: [] };
// 1. Dalton Highway geometry and a few named features
const road = await overpass(`[out:json][timeout:120];(way["highway"]["name"~"Dalton",i](65.6,-151.2,68.9,-148.6);way["highway"]["ref"~"^AK[ -]?11$"](65.6,-151.2,68.9,-148.6););out geom;`);
const segs = [];
for (const w of road?.elements || []) for (let i = 1; i < (w.geometry || []).length; i++) segs.push([w.geometry[i - 1], w.geometry[i], w.tags?.name || w.tags?.ref]);
console.log(`Dalton Highway: ${road?.elements?.length ?? 0} ways, ${segs.length} segments`);
const feats = await overpass(`[out:json][timeout:60];(node["natural"="saddle"](67.9,-150.2,68.4,-149.0);nwr["name"~"Toolik",i](68.5,-149.9,68.8,-149.3););out center tags;`);
for (const e of feats?.elements || []) console.log("feature:", e.tags?.name, e.lat ?? e.center?.lat, e.lon ?? e.center?.lon, e.tags?.ele ?? "", e.tags?.natural ?? e.tags?.amenity ?? e.tags?.building ?? "");
// 2. Each candidate: nearest road point, elevation there and at the candidate, named places within 3 km
for (const [name, lat, lon, elevFt] of (process.env.SKIP_CANDIDATES ? [] : C)) {
  const L = local(lat, lon), p = [0, 0];
  let best = [Infinity];
  for (const [a, b] of segs) { const d = segDist(p, L(a.lat, a.lon), L(b.lat, b.lon)); if (d[0] < best[0]) best = d; }
  const kx = 111.32 * Math.cos((lat * Math.PI) / 180);
  const roadPt = best[0] < Infinity ? [lat + best[2] / 110.57, lon + best[1] / kx] : null;
  const z = await epqs(lat, lon); await sleep(400);
  const zr = roadPt ? await epqs(roadPt[0], roadPt[1]) : null; await sleep(400);
  const near = await overpass(`[out:json][timeout:60];nwr(around:2500,${lat},${lon})["name"];out center tags 25;`);
  const names = [...new Set((near?.elements || []).map((e) => `${e.tags.name} (${Object.entries(e.tags).filter(([k]) => ["highway", "natural", "waterway", "place", "amenity", "building", "landuse", "man_made", "aeroway", "tourism"].includes(k)).map(([k, v]) => `${k}=${v}`).join(",")})`))].slice(0, 15);
  const row = { name, lat, lon, listed_elev_m: elevFt ? +(elevFt * 0.3048).toFixed(1) : null, dem_m: z, road_km: +best[0].toFixed(3), road_point: roadPt?.map((v) => +v.toFixed(5)), road_dem_m: zr, named_within_3km: names };
  out.candidates.push(row);
  console.log(JSON.stringify(row));
  await sleep(1000);
}
const near = segs.filter(([a]) => a.lat > 68.04 && a.lat < 68.24).map(([a]) => [+a.lat.toFixed(5), +a.lon.toFixed(5)]);
console.log("ROADPTS " + JSON.stringify(near));
// 3. Elevation profile along the road near Atigun Pass (DBNF26): every ~250 m between 68.05 and 68.25 N
const along = segs.filter(([a, b]) => Math.min(a.lat, b.lat) > 68.03 && Math.max(a.lat, b.lat) < 68.27);
const prof = [];
let last = null;
for (const [a] of along.sort((s1, s2) => s1[0].lat - s2[0].lat)) {
  if (last && Math.hypot((a.lat - last.lat) * 110.57, (a.lon - last.lon) * 41.5) < 1.0) continue;
  if (prof.length >= 40) break;
  last = a; const z = await epqs(a.lat, a.lon); prof.push([+a.lat.toFixed(5), +a.lon.toFixed(5), z]); await sleep(250);
}
console.log("Road profile near Atigun Pass (lat, lon, 3DEP m):", JSON.stringify(prof));
// 4. Position fields in the logger tables (NTCIP, Status, Public, Const)
const BASE = "https://gwscientific.com/remote/UND_DOT_RWIS/";
for (const st of ["DYTF20", "DBSF10", "DBSF27", "DBNF26", "DBNF22", "DBNF23"]) {
  try {
    const list = await (await fetch(`${BASE}${st}/data/`, { headers: UA, signal: AbortSignal.timeout(30000) })).text();
    const files = [...list.matchAll(/href="([^"]+\.dat)"/gi)].map((m) => decodeURIComponent(m[1]).split("/").pop());
    const pick = files.filter((f) => /(NTCIP|Status|Public|Const)/i.test(f) && !/US\.dat$/i.test(f));
    console.log(`\n${st}: tables ${files.length}; checking ${pick.join(", ")}`);
    for (const f of pick) {
      const url = `${BASE}${st}/data/${encodeURIComponent(f)}`;
      const head = await (await fetch(url, { headers: { ...UA, range: "bytes=0-4095" }, signal: AbortSignal.timeout(30000) })).text();
      const lines = head.split(/\r?\n/);
      const fields = (lines[1] || "").split(",").map((s) => s.replace(/"/g, ""));
      const posIdx = fields.map((n, i) => [n, i]).filter(([n]) => /lat|lon|elev|alt|gps|posit|station|site|name|serial|prog/i.test(n));
      const tail = await (await fetch(url, { headers: { ...UA, range: "bytes=-3000" }, signal: AbortSignal.timeout(30000) })).text();
      const lastLine = tail.trim().split(/\r?\n/).pop().split(",");
      console.log(`  ${f}\n    env: ${lines[0]}\n    position-like fields: ${posIdx.map(([n, i]) => `${n}=${(lastLine[i] ?? "").replace(/"/g, "")}`).join("; ") || "none"}`);
    }
  } catch (e) { console.log(st, "error", e.message); }
}
console.log("\nJSON " + JSON.stringify(out));

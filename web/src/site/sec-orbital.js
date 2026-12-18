// Orbital and airborne section of the site report: satellite passes, radar acquisitions with
// predicted repeats, a MODIS land-surface temperature series, airborne radar and links out.
import { getTle } from "../data.js";
import { SATELLITES } from "../satellite-catalog.js";
import { parseTle, passes, tleEpoch } from "../lib/orbits.js";
import { timeChart, attachHover } from "../lib/svgchart.js";
import { esc, fmt, block, failed, getJSON, addSource, report } from "./util.js";

const ASF = "https://api.daac.asf.alaska.edu/services/search/param";
const DAY = 86400000;
const ymd = (ms) => new Date(ms).toISOString().slice(0, 10);

export async function orbitalSection(root, ctx) {
  const { lat, lon, alaska } = ctx;
  const tz = alaska ? [-9, "AKST"] : null;
  const passBox = block(root, "Satellites in view, next 72 hours", ["calc"], { wide: true });
  const s1Box = block(root, "Sentinel-1 radar acquisitions, last 60 days", ["sat"]);
  const nisarBox = block(root, "NISAR acquisitions, last 120 days", ["sat"]);
  const lstBox = block(root, "MODIS land surface temperature, last 12 months", ["sat"], { wide: true });
  const airBox = block(root, "Airborne", ["air"], { fold: true });
  const linkBox = block(root, "Open this point in", [], { fold: true });
  report.sections.orbital = {};

  links(linkBox, lat, lon, alaska);
  passTable(passBox, lat, lon, tz).catch((e) => (passBox.innerHTML = failed("Pass prediction", e)));
  sarBox(s1Box, "s1", lat, lon).catch((e) => (s1Box.innerHTML = failed("The ASF search", e)));
  sarBox(nisarBox, "nisar", lat, lon).catch((e) => (nisarBox.innerHTML = failed("The ASF search", e)));
  airborne(airBox, lat, lon, alaska).catch((e) => (airBox.innerHTML = failed("The ASF search", e)));
  lstBox.innerHTML = `<p class="muted">Aqua MODIS 8-day land surface temperature at 1 km (MYD11A2), day (about 13:30) and night (about 01:30) overpasses, from the ORNL DAAC subsetting service.
    Cloudy composites are empty. Ten small requests; load on demand.</p><button class="ghost" type="button">Load the MODIS series</button>`;
  lstBox.querySelector("button").addEventListener("click", () => modisLst(lstBox, lat, lon).catch((e) => (lstBox.innerHTML = failed("The MODIS subset service", e))));
}

async function passTable(box, lat, lon, tz) {
  const { text, source } = await getTle();
  const recs = parseTle(text);
  const items = SATELLITES.filter((m) => recs.has(m.name)).map((meta) => ({ meta, satrec: recs.get(meta.name) }));
  await new Promise((r) => setTimeout(r, 30)); // let the page paint first
  const list = passes(items, lat, lon, new Date(), 72, 20);
  const oldest = Math.min(...items.map((i) => tleEpoch(i.satrec).getTime()));
  const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const hm = (d, offH = 0) => {
    const x = new Date(d.getTime() + offH * 3600e3);
    return `${x.getUTCDate()} ${MON[x.getUTCMonth()]} ${String(x.getUTCHours()).padStart(2, "0")}:${String(x.getUTCMinutes()).padStart(2, "0")}`;
  };
  const t = (d) => `<span class="nw">${hm(d)} UTC</span>${tz ? `<br><span class="muted nw">${hm(d, tz[0])} ${esc(tz[1])}</span>` : ""}`;
  // one row per satellite: its next pass in full, then the times of the following ones
  const bySat = new Map();
  for (const p of list) {
    if (!bySat.has(p.meta.name)) bySat.set(p.meta.name, []);
    bySat.get(p.meta.name).push(p);
  }
  const rows = [...bySat.values()].sort((a, b) => a[0].rise - b[0].rise);
  const short = (p) => `<span class="nw">${hm(p.rise)} (${p.maxEl.toFixed(0)}°)</span>`;
  box.innerHTML = list.length
    ? `<div class="scroll" tabindex="0"><table class="data passes"><thead><tr><th>Satellite</th><th>Instrument</th><th>Next rise above 20°</th><th>Highest</th><th>Direction</th><th>In view</th><th>Passes in 72&nbsp;h</th><th>Following passes, UTC (highest elevation)</th></tr></thead><tbody>
      ${rows
        .map((ps) => {
          const p = ps[0];
          return `<tr><td>${esc(p.meta.label)}</td><td>${esc(p.meta.sensor)}</td><td>${t(p.rise)}</td><td>${p.maxEl.toFixed(0)}°</td><td>${Math.round(p.azAtPeak)}°</td>
          <td>${Math.max(1, Math.round((p.set - p.rise) / 60000))} min</td><td>${ps.length}</td><td class="more">${ps.slice(1, 5).map(short).join(" ")}${ps.length > 5 ? " …" : ""}</td></tr>`;
        })
        .join("")}</tbody></table></div>
      <div class="note">${list.length} passes above 20° by ${bySat.size} of the ${items.length} catalogue satellites; the full list is in the JSON download. "In view" is geometry only: whether an instrument is switched on and pointed here depends on each mission's acquisition plan
      (and optical sensors need daylight). Direction: azimuth of the satellite at its highest point. Orbits: ${esc(source)}, element sets from ${esc(ymd(oldest))} or newer, SGP4.</div>`
    : `<div class="muted">No catalogue satellite rises above 20° here in the next 72 hours.</div>`;
  report.sections.orbital.passes = list.map((p) => ({ satellite: p.meta.name, rise_utc: p.rise.toISOString(), peak_utc: p.peak.toISOString(), max_elevation_deg: +p.maxEl.toFixed(1), azimuth_at_peak_deg: Math.round(p.azAtPeak) }));
  addSource({ id: "celestrak", name: "CelesTrak orbital elements (T.S. Kelso) with SGP4 (satellite.js)", what: "Satellite positions and passes", url: "https://celestrak.org/" });
}

function asfQuery(params, lat, lon) {
  const p = new URLSearchParams({ intersectsWith: `POINT(${lon.toFixed(4)} ${lat.toFixed(4)})`, output: "geojson", ...params });
  return `${ASF}?${p}`;
}

async function sarBox(box, kind, lat, lon) {
  const days = kind === "s1" ? 60 : 120;
  const params =
    kind === "s1"
      ? { platform: "SENTINEL-1", processingLevel: "GRD_HD,GRD_MD", start: ymd(Date.now() - days * DAY), maxResults: "250" }
      : { dataset: "NISAR", processingLevel: "RRSD", start: ymd(Date.now() - days * DAY), maxResults: "500" }; // raw products, one per acquisition
  const url = asfQuery(params, lat, lon);
  const gj = await getJSON(url, { timeout: 45000 });
  // keep acquisitions only: ancillary products have no start time
  const scenes = (gj.features || []).map((f) => ({ ...f.properties, geometry: f.geometry })).filter((s) => s.startTime && !Number.isNaN(Date.parse(s.startTime)));
  addSource({ id: "asf", name: "Alaska Satellite Facility DAAC search API", what: "Sentinel-1, NISAR and UAVSAR acquisition records", url: "https://search.asf.alaska.edu/", licence: "Copernicus Sentinel data (free and open); NASA open data", query: url });
  if (!scenes.length) {
    box.innerHTML = `<div class="muted">${kind === "s1" ? "No Sentinel-1 acquisitions here in the last 60 days." : "No NISAR products over this point in the last 120 days. NISAR science data are still being released."}</div>`;
    return;
  }
  // one row per track: platform, relative orbit (path), frame and direction
  const groups = new Map();
  for (const s of scenes) {
    const key = [s.platform, s.pathNumber ?? "?", s.frameNumber ?? "?", s.flightDirection ?? ""].join("|");
    const minute = (s.startTime || "").slice(0, 16);
    const g = groups.get(key) || { platform: s.platform, path: s.pathNumber, frame: s.frameNumber, dir: s.flightDirection, times: new Set(), last: null };
    g.times.add(minute);
    if (!g.last || s.startTime > g.last.startTime) g.last = s;
    groups.set(key, g);
  }
  const rows = [...groups.values()].sort((a, b) => (a.last.startTime < b.last.startTime ? 1 : -1));
  const repeat = 12; // days, Sentinel-1C/1D each and NISAR
  const next = (iso) => {
    let t = Date.parse(iso) + repeat * DAY;
    if (Number.isNaN(t)) return "–";
    while (t < Date.now() - DAY) t += repeat * DAY;
    return new Date(t).toISOString().slice(0, 16).replace("T", " ");
  };
  box.innerHTML = `<div class="scroll" tabindex="0"><table class="data"><thead><tr><th>Satellite</th><th>Path / frame</th><th>Pass</th><th>Scenes</th><th>Latest (UTC)</th><th>Next if the ${repeat}-day pattern holds</th></tr></thead><tbody>
    ${rows
      .map(
        (g) => `<tr><td>${esc(g.platform)}</td><td>${esc(g.path ?? "–")} / ${esc(g.frame ?? "–")}</td><td>${esc((g.dir || "").toLowerCase())}</td><td>${g.times.size}</td>
        <td>${esc((g.last.startTime || "").slice(0, 16).replace("T", " "))}</td><td>${esc(next(g.last.startTime))}</td></tr>`,
      )
      .join("")}</tbody></table></div>
    ${rows[0]?.last?.browse ? `<img class="browse" loading="lazy" alt="Browse image of the latest scene" src="${esc(Array.isArray(rows[0].last.browse) ? rows[0].last.browse[0] : rows[0].last.browse)}" onerror="this.remove()">` : ""}
    <div class="note">${kind === "s1" ? "Sentinel-1C and 1D each repeat every 12 days (together every 6 on a shared track). " : "NISAR repeats every 12 days. "}
    Predicted dates assume the observation plan continues; check the mission's published plans before tasking field work. Downloads need a free NASA Earthdata login.
    <a href="${esc(url.replace("output=geojson", "output=csv"))}" target="_blank" rel="noopener">Full list (CSV) ↗</a></div>`;
  report.sections.orbital[kind] = rows.map((g) => ({ platform: g.platform, path: g.path, frame: g.frame, direction: g.dir, scenes: g.times.size, latest_utc: g.last.startTime, next_if_pattern_holds_utc: next(g.last.startTime) }));
}

async function airborne(box, lat, lon, alaska) {
  const url = asfQuery({ platform: "UAVSAR", processingLevel: "PROJECTED", maxResults: "50" }, lat, lon);
  const gj = await getJSON(url, { timeout: 45000 });
  const fl = (gj.features || []).map((f) => f.properties).sort((a, b) => (a.startTime < b.startTime ? 1 : -1));
  box.innerHTML = `${
    fl.length
      ? `<ul class="plain">${fl.slice(0, 8).map((p) => `<li>${esc((p.startTime || "").slice(0, 10))} · ${esc(p.sceneName || p.fileID)}</li>`).join("")}</ul><div class="note">NASA UAVSAR L-band flight lines (ASF), ${fl.length} found${fl.length > 8 ? ", newest 8 shown" : ""}.</div>`
      : `<div class="muted">No NASA UAVSAR flight lines cover this point.</div>`
  }
    <div class="note">${alaska ? "Elevation here comes from the USGS 3DEP Alaska IfSAR survey (airborne radar, 5 m), shown as hillshade on the globe. " : ""}GEOTITAN fixed-wing and UAS products will be listed here once flights are processed.</div>`;
  report.sections.orbital.uavsar = fl.map((p) => ({ date: (p.startTime || "").slice(0, 10), name: p.sceneName || p.fileID }));
}

async function modisLst(box, lat, lon) {
  box.innerHTML = `<div class="loading">Loading 12 months of MODIS composites…</div>`;
  const product = "MYD11A2";
  const base = `https://modis.ornl.gov/rst/api/v1/${product}/subset`;
  const aDate = (ms) => {
    const d = new Date(ms);
    const doy = Math.floor((ms - Date.UTC(d.getUTCFullYear(), 0, 1)) / DAY) + 1;
    return `A${d.getUTCFullYear()}${String(doy).padStart(3, "0")}`;
  };
  const end = Date.now();
  const windows = [];
  for (let t = end - 365 * DAY; t < end; t += 80 * DAY) windows.push([aDate(t), aDate(Math.min(end, t + 79 * DAY))]);
  const out = { LST_Day_1km: new Map(), LST_Night_1km: new Map() };
  const jobs = [];
  for (const band of Object.keys(out)) for (const [a, b] of windows) jobs.push({ band, a, b });
  let firstUrl = null;
  // two at a time, to be gentle with the service
  for (let i = 0; i < jobs.length; i += 2) {
    await Promise.all(
      jobs.slice(i, i + 2).map(async ({ band, a, b }) => {
        const url = `${base}?latitude=${lat.toFixed(5)}&longitude=${lon.toFixed(5)}&band=${band}&startDate=${a}&endDate=${b}&kmAboveBelow=0&kmLeftRight=0`;
        firstUrl ??= url;
        const j = await getJSON(url, { timeout: 45000 });
        const scale = Number(j.scale) || 0.02;
        for (const s of j.subset || []) {
          const raw = s.data?.[0];
          out[band].set(s.calendar_date, raw ? raw * scale - 273.15 : null);
        }
      }),
    );
  }
  const dates = [...new Set([...out.LST_Day_1km.keys(), ...out.LST_Night_1km.keys()])].sort();
  const x = dates.map((d) => Date.parse(d + "T12:00:00Z"));
  box.innerHTML =
    timeChart({
      title: "MODIS land surface temperature, 8-day composites, day and night",
      series: [
        { name: "Day LST", colour: "#fc8d59", x, y: dates.map((d) => out.LST_Day_1km.get(d) ?? null), gapMs: 17 * DAY },
        { name: "Night LST", colour: "#74add1", x, y: dates.map((d) => out.LST_Night_1km.get(d) ?? null), gapMs: 17 * DAY },
      ],
      refLines: [{ y: 0, colour: "#ffffff", dash: "2 3" }],
      yUnit: "°C",
      height: 230,
      dateOnly: true,
      digits: 1,
    }) +
    `<div class="note">8-day composites of clear-sky skin temperature (not air temperature), 1 km pixel containing this point. Polar-night and cloudy composites have gaps.
    <a href="${esc(firstUrl)}" target="_blank" rel="noopener">Example request ↗</a></div>`;
  attachHover(box);
  report.sections.orbital.modis_lst = dates.map((d) => ({ date: d, day_c: out.LST_Day_1km.get(d) ?? null, night_c: out.LST_Night_1km.get(d) ?? null }));
  addSource({ id: "modis", name: "Aqua MODIS Land Surface Temperature 8-day L3 1 km, MYD11A2 v061 (Wan, Hook and Hulley), via the ORNL DAAC MODIS/VIIRS subsetting service", what: "Land surface temperature series", url: "https://modis.ornl.gov/data/modis_webservice.html", doi: "10.5067/MODIS/MYD11A2.061; 10.3334/ORNLDAAC/1379", query: firstUrl });
}

function links(box, lat, lon, alaska) {
  const la = lat.toFixed(5);
  const lo = lon.toFixed(5);
  const yday = ymd(Date.now() - DAY);
  const L = [
    ["NASA Worldview (daily satellite imagery)", `https://worldview.earthdata.nasa.gov/?v=${(lon - 1.5).toFixed(3)},${(lat - 0.6).toFixed(3)},${(lon + 1.5).toFixed(3)},${(lat + 0.6).toFixed(3)}&t=${yday}`],
    ["ASF Vertex (radar data search)", `https://search.asf.alaska.edu/#/?zoom=8&center=${lo},${la}&polygon=POINT(${lo}%20${la})&dataset=SENTINEL-1`],
    ["Copernicus Browser (Sentinel-1 and 2)", `https://browser.dataspace.copernicus.eu/?zoom=11&lat=${la}&lng=${lo}`],
    ["NASA Earthdata Search", `https://search.earthdata.nasa.gov/search?sp[0]=${lo}%2C${la}`],
    ["Google Earth", `https://earth.google.com/web/@${la},${lo},500a,25000d,35y,0h,0t,0r`],
    ["OpenStreetMap", `https://www.openstreetmap.org/?mlat=${la}&mlon=${lo}#map=11/${la}/${lo}`],
  ];
  if (alaska) L.push(["Alaska elevation data portal (DGGS)", "https://elevation.alaska.gov/"]);
  box.innerHTML = `<ul class="links">${L.map(([n, u]) => `<li><a href="${esc(u)}" target="_blank" rel="noopener">${esc(n)} ↗</a></li>`).join("")}</ul>`;
  report.sections.orbital.links = Object.fromEntries(L);
}

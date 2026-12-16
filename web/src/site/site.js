// GEOTITAN site report: everything the project can say about one point, on one printable page.
// Opened from the data column on the globe as site.html?station=ID or site.html?lat=..&lon=..
import "./site.css";
import { initAuth, signedIn, login } from "../auth.js";
import { asset, STATIC } from "../data.js";
import { formatDD, formatSigned, formatDMS, toUTM, formatUTM, toMGRS, distanceKm, bearing, compass } from "../lib/coords.js";
import { sunDay, polarPeriods } from "../lib/sun.js";
import { esc, fmt, fmtInt, $, getJSON, addSource, report, onSources, copy, download, inOffset } from "./util.js";
import { inAlaskaBox } from "./geo.js";
import { stationSection } from "./sec-station.js";
import { climateSection } from "./sec-climate.js";
import { groundSection } from "./sec-ground.js";
import { orbitalSection } from "./sec-orbital.js";
import { forecastSection } from "./sec-forecast.js";
import { sourcesHtml, citation } from "./sources.js";

const main = $("report");
const params = new URLSearchParams(location.search);

function fail(msg) {
  main.innerHTML = `<section class="card"><h2>Site report</h2><p>${msg}</p><p><a href="./">Back to the globe</a></p></section>`;
}

const auth = await initAuth();
const stations = (await (await fetch(asset("data/stations.json"))).json()).stations;
const stationId = (params.get("station") || "").toUpperCase();
const st = stationId ? stations.find((s) => s.id === stationId) : null;
let lat = st ? st.lat : Number(params.get("lat"));
let lon = st ? st.lon : Number(params.get("lon"));

if (stationId && !st) fail(`There is no GEOTITAN station called ${esc(stationId)}.`);
else if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) fail("This link has no valid location. Open a site report from the data column on the globe.");
else if (!signedIn()) {
  main.innerHTML = `<section class="card"><h2>Sign in to open site reports</h2><p>Site reports are for signed-in GEOTITAN users.</p><button class="primary" id="go">Sign in</button></section>`;
  $("go").addEventListener("click", login);
} else {
  render();
}

function render() {
  lon = ((((lon + 180) % 360) + 360) % 360) - 180;
  const alaska = inAlaskaBox(lat, lon);
  const utm = toUTM(lat, lon);
  const mgrs = toMGRS(lat, lon, 5);
  const title = st ? `${st.id} · ${st.region}` : formatDD(lat, lon, 4);
  document.title = `GEOTITAN · ${st ? st.id : formatDD(lat, lon, 3)} site report`;
  $("back").href = st ? `./?station=${st.id}` : `./?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}`;

  // nearest other station
  const others = stations
    .filter((s) => s.id !== st?.id)
    .map((s) => ({ s, km: distanceKm(lat, lon, s.lat, s.lon), dir: compass(bearing(lat, lon, s.lat, s.lon)) }))
    .sort((a, b) => a.km - b.km);
  const near = others[0];

  report.location = {
    station: st?.id || null,
    latitude: +lat.toFixed(6),
    longitude: +lon.toFixed(6),
    dms: formatDMS(lat, lon),
    utm: utm ? { zone: `${utm.zone}${utm.band}`, easting_m: +utm.easting.toFixed(1), northing_m: +utm.northing.toFixed(1) } : null,
    mgrs,
    datum: "WGS84",
  };

  const coordRow = (label, value, copyText = value) =>
    `<dt>${label}</dt><dd><span class="mono">${esc(value)}</span>${copyText ? ` <button class="copy" data-copy="${esc(copyText)}" title="Copy">⧉</button>` : ""}</dd>`;

  main.innerHTML = `
  <section class="card hero">
    <div class="kicker">Site report · GEOTITAN data column</div>
    <h1>${esc(title)}</h1>
    <div class="hero-sub">${
      st
        ? `${esc(st.name)} · weather and soil station online through ${esc(st.connectivity)} · elevation ${fmtInt(st.elev_ft)} ft (${fmtInt(st.elev_ft * 0.3048)} m) as surveyed`
        : `Clicked location · nearest GEOTITAN station ${esc(near.s.id)}, ${near.km.toFixed(1)} km ${near.dir}`
    }</div>
    ${st?.location_note ? `<div class="flag">Location: ${esc(st.location_note)}</div>` : ""}
    ${st?.depth_unverified ? `<div class="flag">Soil sensor depths unverified: ${esc(st.depth_unverified)}.</div>` : ""}
    <div class="facts">
      <div class="fact">
        <h4>Coordinates (WGS84)</h4>
        <dl class="kv">
          ${coordRow("Decimal", formatSigned(lat, lon, 5))}
          ${coordRow("DMS", formatDMS(lat, lon))}
          ${coordRow("UTM", formatUTM(utm), utm ? formatUTM(utm) : "")}
          ${coordRow("MGRS", mgrs || "n/a (polar UPS zone)", mgrs || "")}
        </dl>
      </div>
      <div class="fact"><h4>Elevation and terrain</h4><div id="f-elev"><div class="loading">Loading…</div></div></div>
      <div class="fact"><h4>Daylight</h4><div id="f-sun"></div></div>
      <div class="fact"><h4>Place</h4><div id="f-place"><div class="loading">Loading…</div></div>
        <div class="muted small" style="margin-top:6px">${st ? `Nearest other station: ${esc(near.s.id)}, ${near.km.toFixed(1)} km ${near.dir}.` : ""}</div></div>
    </div>
  </section>
  <nav class="toc">
    <a href="#station">Surface · station</a><a href="#climate">Climate</a><a href="#ground">Subsurface · ground</a>
    <a href="#orbital">Orbital and airborne</a><a href="#forecast">Field forecast</a><a href="#sources">Sources and citation</a>
  </nav>
  <section class="card sec surface" id="station"><h2><span class="glyph">📡</span> Surface · ${st ? "station record" : "nearest station"}</h2><div class="sec-body"></div></section>
  <section class="card sec climate" id="climate"><h2><span class="glyph">🌡</span> Climate since 1991 and freezing/thawing indices</h2><div class="sec-body"></div></section>
  <section class="card sec subsurface" id="ground"><h2><span class="glyph">⛏</span> Subsurface · ground and permafrost</h2><div class="sec-body"></div></section>
  <section class="card sec orbital" id="orbital"><h2><span class="glyph">🛰</span> Orbital and airborne</h2><div class="sec-body"></div></section>
  <section class="card sec surface" id="forecast"><h2><span class="glyph">❄</span> Field forecast, next 7 days</h2><div class="sec-body"></div></section>
  <section class="card sec" id="sources"><h2>Sources and citation</h2><div class="sec-body"></div></section>`;

  main.querySelectorAll("button.copy").forEach((b) => b.addEventListener("click", () => copy(b.dataset.copy, b)));
  daylight(lat, lon, alaska);
  elevation(lat, lon, st, alaska);
  place(lat, lon);

  const ctx = { lat, lon, st, stations, alaska, near };
  const body = (id) => document.querySelector(`#${id} .sec-body`);
  const climateP = climateSection(body("climate"), ctx);
  stationSection(body("station"), ctx);
  groundSection(body("ground"), ctx, climateP);
  orbitalSection(body("orbital"), ctx);
  forecastSection(body("forecast"), ctx);

  const renderSources = () => {
    body("sources").innerHTML = sourcesHtml(report, ctx);
    body("sources").querySelector("button.copy")?.addEventListener("click", (e) => copy(citation(ctx, report), e.currentTarget));
  };
  onSources(renderSources);
  renderSources();

  $("rp-foot").innerHTML = `Generated ${esc(inOffset(report.generated, 0, "UTC"))} by the GEOTITAN ${STATIC ? "preview site (GitHub Pages)" : "site"}.
    Observed, model, map and satellite values are marked as such; check them against the sources before using them in design.`;
}

// ---------------------------------------------------------------- header facts

function daylight(lat, lon, alaska) {
  const localDay = new Date(Date.now() + (lon / 15) * 3600000).toISOString().slice(0, 10);
  const s = sunDay(localDay, lat, lon);
  const p = polarPeriods(localDay, lat, lon);
  const fmtD = (ymd) => new Date(ymd + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  const tz = alaska ? [-9, "AKST"] : [0, "UTC"];
  const t = (d) => inOffset(d, tz[0], tz[1]).slice(11);
  const today =
    s.state === "normal"
      ? `Today ${s.hours.toFixed(1)} h of daylight: sunrise ${t(s.sunrise)}, sunset ${t(s.sunset)}.`
      : s.state === "polar night"
        ? "Today the Sun does not rise (polar night)."
        : "Today the Sun does not set (midnight sun).";
  const lines = [today];
  if (p.night) lines.push(`Polar night ${fmtD(p.night.start)} to ${fmtD(p.night.end)} (${p.night.days} days).`);
  if (p.day) lines.push(`Midnight sun ${fmtD(p.day.start)} to ${fmtD(p.day.end)} (${p.day.days} days).`);
  if (!p.night && !p.day && Math.abs(lat) > 60) lines.push("South of the Arctic Circle: the Sun rises and sets every day.");
  $("f-sun").innerHTML = `${lines.map((l) => `<div>${esc(l)}</div>`).join("")}<div class="muted small">NOAA solar equations, sunrise at −0.833°. Times ${tz[1]}${alaska ? " (UTC−9)" : ""}.</div>`;
  report.sections.daylight = { local_date: localDay, today: s.state, hours: +s.hours.toFixed(2), polar_night: p.night, midnight_sun: p.day };
}

async function elevation(lat, lon, st, alaska) {
  const el = $("f-elev");
  const d = 0.001; // ~111 m north-south
  const dl = d / Math.cos((lat * Math.PI) / 180);
  const pts = [[lat, lon], [lat + d, lon], [lat - d, lon], [lat, lon + dl], [lat, lon - dl]];
  const omUrl = `https://api.open-meteo.com/v1/elevation?latitude=${pts.map((p) => p[0].toFixed(5)).join(",")}&longitude=${pts.map((p) => p[1].toFixed(5)).join(",")}`;
  const epqsUrl = `https://epqs.nationalmap.gov/v1/json?x=${lon.toFixed(6)}&y=${lat.toFixed(6)}&wkid=4326&units=Meters&includeDate=false`;
  const [om, usgs] = await Promise.allSettled([getJSON(omUrl), alaska ? getJSON(epqsUrl, { timeout: 30000 }) : Promise.reject(new Error("outside the US"))]);
  const rows = [];
  const out = {};
  if (st) rows.push(`<dt>Surveyed (station list)</dt><dd>${fmtInt(st.elev_ft * 0.3048)} m · ${fmtInt(st.elev_ft)} ft</dd>`);
  if (usgs.status === "fulfilled" && Number(usgs.value?.value) > -1000) {
    const v = Number(usgs.value.value);
    out.usgs_3dep_m = +v.toFixed(1);
    rows.push(`<dt>USGS 3DEP</dt><dd>${fmt(v, 1)} m · ${fmtInt(v / 0.3048)} ft</dd>`);
    addSource({ id: "3dep", name: "USGS 3D Elevation Program (3DEP), Elevation Point Query Service", what: "Elevation (Alaska: mostly 5 m airborne IfSAR)", url: "https://www.usgs.gov/3d-elevation-program", licence: "Public domain", query: epqsUrl });
  }
  if (om.status === "fulfilled" && om.value.elevation?.length === 5) {
    const [z0, zN, zS, zE, zW] = om.value.elevation;
    const dy = 2 * d * 111320;
    const dx = 2 * dl * 111320 * Math.cos((lat * Math.PI) / 180);
    const gx = (zE - zW) / dx;
    const gy = (zN - zS) / dy;
    const slope = (Math.atan(Math.hypot(gx, gy)) * 180) / Math.PI;
    const aspect = ((Math.atan2(-gx, -gy) * 180) / Math.PI + 360) % 360;
    out.copernicus_glo90_m = z0;
    out.slope_deg = +slope.toFixed(1);
    out.aspect_deg = slope < 0.5 ? null : Math.round(aspect);
    rows.push(`<dt>Copernicus GLO-90</dt><dd>${fmtInt(z0)} m</dd>`);
    rows.push(`<dt>Slope, aspect</dt><dd>${slope.toFixed(1)}° · ${slope < 0.5 ? "flat" : `faces ${compass(aspect)} (${Math.round(aspect)}°)`}</dd>`);
    addSource({ id: "glo90", name: "Copernicus DEM GLO-90 via Open-Meteo Elevation API", what: "Elevation, slope and aspect (90 m grid, ±111 m stencil)", url: "https://open-meteo.com/en/docs/elevation-api", doi: "10.5270/ESA-c5d3d65", licence: "Copernicus DEM licence; Open-Meteo CC BY 4.0", query: omUrl });
  }
  report.sections.elevation = out;
  el.innerHTML = rows.length ? `<dl class="kv">${rows.join("")}</dl>` : `<div class="muted">Elevation services unavailable right now.</div>`;
}

async function place(lat, lon) {
  const url = `https://nominatim.openstreetmap.org/reverse?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}&format=jsonv2&zoom=10`;
  try {
    const j = await getJSON(url, { timeout: 15000 });
    const name = j.display_name || "No named place";
    $("f-place").innerHTML = `<div>${esc(name)}</div><div class="muted small">OpenStreetMap Nominatim reverse lookup.</div>`;
    report.sections.place = { name };
    addSource({ id: "osm", name: "OpenStreetMap Nominatim", what: "Place name", url: "https://nominatim.openstreetmap.org/", licence: "© OpenStreetMap contributors, ODbL", query: url });
  } catch {
    $("f-place").innerHTML = `<div class="muted">Place lookup unavailable.</div>`;
  }
}

// ---------------------------------------------------------------- page actions
$("copy-link").addEventListener("click", (e) => copy(location.href, e.currentTarget));
$("print").addEventListener("click", () => window.print());
$("dl-json").addEventListener("click", () => {
  const out = { ...report, sources: [...report.sources.values()], url: location.href };
  const name = report.location?.station || `${report.location?.latitude}_${report.location?.longitude}`;
  download(`geotitan_site_${name}_${report.generated.slice(0, 10)}.json`, JSON.stringify(out, null, 2), "application/json");
});

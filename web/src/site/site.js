// GEOTITAN site report: everything the project can say about one point, on one printable page.
// Opened from the data column on the globe as site.html?station=ID or site.html?lat=..&lon=..
import "../shared.css";
import "./site.css";
import { initAuth, signedIn, login } from "../auth.js";
import { asset, STATIC, getLive, snapshotTime } from "../data.js";
import { formatDD, formatSigned, formatDMS, toUTM, formatUTM, toMGRS, distanceKm, bearing, compass } from "../lib/coords.js";
import { sunDay, polarPeriods } from "../lib/sun.js";
import { esc, fmt, fmtInt, $, getJSON, addSource, report, onSources, copy, download, inOffset, dmy, dayTime } from "./util.js";
import { inAlaskaBox } from "./geo.js";
import { stationSection } from "./sec-station.js";
import { climateSection } from "./sec-climate.js";
import { groundSection } from "./sec-ground.js";
import { orbitalSection } from "./sec-orbital.js";
import { forecastSection } from "./sec-forecast.js";
import { decisionSection } from "./sec-decide.js";
import { learnSection } from "./sec-learn.js";
import { getPhotos, photoDate, getLearning } from "../lib/learning.js";
import { nextSteps, nextStepsHtml } from "../lib/next-steps.js";
import { getDecisions, PRIORITY, dtg } from "../lib/decisions.js";
import { vitals } from "../lib/vitals-view.js";
import { getSeries, getRecord } from "../data.js";
import { aerialHtml, fitZoom, ESRI_CREDIT } from "../lib/aerial.js";
import { STRATA_STYLE } from "../lib/strata.js";
import { sourcesHtml, citation } from "./sources.js";
import { briefInit, brief, briefItems, briefCovered } from "./brief.js";
import { initTheme } from "../lib/theme.js";
import { ATTRIBUTION, footerHtml } from "../config.js";
import { registerOffline, offlineNote } from "../lib/offline.js";

const main = $("report");
const params = new URLSearchParams(location.search);
initTheme($("theme-toggle"));
registerOffline();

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

  // phrasing content only: these sit inside each section's <summary>
  const kick = (k, what) => `<span class="sec-kicker c-${k}"><span class="dot" aria-hidden="true"></span>${esc(STRATA_STYLE[k].label)}${what ? ` · ${esc(what)}` : ""}</span>`;
  const chip = (k, href, label) => `<a href="${href}" class="tc c-${k}"><span class="dot" aria-hidden="true"></span>${label}</a>`;
  main.innerHTML = `
  <section class="card hero" aria-labelledby="rp-title">
    <div class="hero-grid">
      <div class="hero-text">
        <div class="kicker">Site report · GEOTITAN data column</div>
        <h1 id="rp-title">${esc(title)}</h1>
        <div class="hero-sub">${
          st
            ? `Weather and soil station online through ${esc(st.connectivity)} · elevation ${fmtInt(st.elev_ft)} ft (${fmtInt(st.elev_ft * 0.3048)} m)${st.position?.status === "listed" ? " as surveyed" : ` from ${esc(st.position?.elev_source || "the station list")}`}`
            : `Clicked location · nearest GEOTITAN station ${esc(near.s.id)}, ${near.km.toFixed(1)} km ${near.dir}`
        }</div>
        ${st?.location_note ? `<div class="flag">Location: ${esc(st.location_note)}${st.position?.listed ? ` <a href="#position">Evidence ↓</a>` : ""}</div>` : ""}
        ${st?.depth_unverified ? `<div class="flag" id="hero-depth-flag">Soil sensor depths unverified: ${esc(st.depth_unverified)}.</div>` : ""}
        <div class="hero-coords"><span class="mono">${esc(formatSigned(lat, lon, 5))}</span> <button class="copy" data-copy="${esc(formatSigned(lat, lon, 5))}" title="Copy decimal latitude, longitude">⧉</button>${mgrs ? ` · MGRS <span class="mono">${esc(mgrs)}</span> <button class="copy" data-copy="${esc(mgrs)}" title="Copy MGRS">⧉</button>` : ""}</div>
        <div id="hero-status" class="hero-status"></div>
      </div>
      <figure class="hero-media" id="hero-media" aria-label="Pictures of this place"></figure>
    </div>
    <details class="facts-fold"><summary>Site facts: coordinates in other formats, elevation and terrain, daylight, place</summary>
    <div class="facts">
      <div class="fact">
        <h2 class="fact-h">Coordinates (WGS84)</h2>
        <dl class="kv">
          ${coordRow("Decimal", formatSigned(lat, lon, 5))}
          ${coordRow("DMS", formatDMS(lat, lon))}
          ${coordRow("UTM", formatUTM(utm), utm ? formatUTM(utm) : "")}
          ${coordRow("MGRS", mgrs || "n/a (polar UPS zone)", mgrs || "")}
        </dl>
      </div>
      <div class="fact"><h2 class="fact-h">Elevation and terrain</h2><div id="f-elev"><div class="loading">Loading…</div></div></div>
      <div class="fact"><h2 class="fact-h">Daylight</h2><div id="f-sun"></div></div>
      <div class="fact"><h2 class="fact-h">Place</h2><div id="f-place"><div class="loading">Loading…</div></div>
        <div class="muted small" style="margin-top:6px">${st ? `Nearest other station: ${esc(near.s.id)}, ${near.km.toFixed(1)} km ${near.dir}.` : ""}</div></div>
    </div></details>
  </section>
  ${st ? `<section class="card vitals-card" id="vitals" aria-labelledby="vitals-h">
    <h2 id="vitals-h">Vital signs <span class="h-when" id="vitals-when"></span></h2>
    <div id="vitals-body"><div class="loading">Loading…</div></div>
  </section>` : ""}
  <section class="card brief" id="brief" aria-labelledby="brief-h">
    <h2 id="brief-h">Bottom line</h2>
    <p class="lead">${st ? "What else needs attention, beyond the station's status and next steps above" : "What needs attention first"}, each linked to its evidence. Background notes are folded below.</p>
    <div id="brief-body"></div>
  </section>
  <nav class="toc" aria-label="Report sections">
    <a href="#brief" class="tc">Bottom line</a>${chip("decide", "#decide", "Decisions")}${chip("learn", "#learn", "Learning")}${chip("surface", "#station", st ? "Station" : "Nearest station")}${chip("surface", "#forecast", "Field forecast")}${chip("subsurface", "#ground", "Ground")}${chip("subsurface", "#install", "When to install")}${chip("climate", "#climate", "Climate &amp; design")}${chip("orbital", "#orbital", "Satellites")}<a href="#sources" class="tc">Sources</a>
  </nav>
  <details class="card sec decide" id="decide" ${st ? "open" : ""}><summary>${kick("decide", "for planning")}<h2 id="h-decide"><span class="glyph" aria-hidden="true">🧭</span> Decision support</h2>${st ? `<span class="lead why">Which station needs a visit, where the ground temperature is heading, and when the soil meets the winter-access criterion. Models trained on this station's record, with their past skill.</span>` : ""}</summary>
    <div class="sec-body"></div></details>
  <details class="card sec learn" id="learn" ><summary>${kick("learn", "models that improve every hour")}<h2 id="h-learn"><span class="glyph" aria-hidden="true">🧠</span> Learning loop</h2><span class="lead why">The models score their own outlooks and ask an expert about the readings they are least sure of.</span></summary>
    <div class="sec-body"></div></details>
  <details class="card sec surface" id="station" ${st ? "" : "open"}><summary>${kick("surface", "measured at the station")}<h2 id="h-station"><span class="glyph" aria-hidden="true">📡</span> ${st ? "Station record" : "Nearest station"}</h2>${st ? `<span class="lead why">Air and soil every 15 minutes since installation: record, ground profile, freezing season, power.</span>` : ""}</summary>
    <div class="sec-body"></div></details>
  <details class="card sec surface" id="forecast" ${st ? "" : "open"}><summary>${kick("surface", "weather model")}<h2 id="h-forecast"><span class="glyph" aria-hidden="true">❄</span> Field forecast, next 7 days</h2><span class="lead why">Cold, wind chill, wind and snow for field work.</span></summary>
    <div class="sec-body"></div></details>
  <details class="card sec subsurface" id="ground" ${st ? "" : "open"}><summary>${kick("subsurface", "maps and soil models")}<h2 id="h-ground"><span class="glyph" aria-hidden="true">⛏</span> Ground and permafrost</h2><span class="lead why">When to dig in soil sensors, mapped permafrost and ground ice, the modelled soil profile, and an adjustable thaw and frost depth estimate.</span></summary>
    <div class="sec-body"></div></details>
  <details class="card sec climate" id="climate" ${st ? "" : "open"}><summary>${kick("climate", "ERA5 reanalysis since 1991")}<h2 id="h-climate"><span class="glyph" aria-hidden="true">🌡</span> Climate and design freezing and thawing indices</h2><span class="lead why">Freezing and thawing indices since 1991 and their trend: the design numbers for foundations and frost protection.</span></summary>
    <div class="sec-body"></div></details>
  <details class="card sec orbital" id="orbital" ><summary>${kick("orbital", "and airborne")}<h2 id="h-orbital"><span class="glyph" aria-hidden="true">🛰</span> Satellites and airborne surveys</h2><span class="lead why">Satellite passes, radar scenes and surface temperature from space.</span></summary>
    <div class="sec-body"></div></details>
  <details class="card sec" id="sources"><summary><h2 id="h-sources">Methods, sources and citation</h2></summary><div class="sec-body"></div></details>`;

  briefInit($("brief-body"), st ? ["status", "priority", "ground", "mapped", "outlook", "access", "winter", "design", "install", "field"] : ["status", "mapped", "winter", "design", "install", "field"]);
  // the hero already shows a station's status, priority and next steps (power, sensors, position, questions)
  if (st) briefCovered(["status", "priority", "learn", "sensors", "depths", "position"]);
  if (st?.position?.status === "proposed")
    brief("position", { level: "watch", text: `The marker uses the field crew's camera GPS, ${distanceKm(st.lat, st.lon, st.position.listed.lat, st.position.listed.lon).toFixed(1)} km from the station list's position, until UND confirms one of them.`, href: "#position" });
  else if (st?.position?.status === "approximate") brief("position", { level: "info", text: "The position is approximate: the camera GPS of the old station at this site.", href: "#position" });
  brief("confidence", {
    level: "info",
    text: st
      ? `Station values are measurements, quality-controlled but provisional${st.depth_unverified ? `; this station's sensor depths are unverified (${st.depth_unverified})` : ""}${st.location_note ? `; ${st.location_note}` : ""}. Climate values are reanalysis (about 9 km), forecasts are model output, and maps are 1:250,000 or coarser.`
      : "There are no measurements at this point: climate values are reanalysis (about 9 km), the ground comes from maps (1:250,000 or coarser) and soil models, and forecasts are model output.",
    href: "#sources",
  });
  if (!st) brief("status", { level: "info", text: `No GEOTITAN station at this point. Nearest: ${near.s.id}, ${near.km.toFixed(1)} km ${near.dir}.`, href: "#station" });

  main.querySelectorAll("button.copy").forEach((b) => b.addEventListener("click", () => copy(b.dataset.copy, b)));
  daylight(lat, lon, alaska);
  elevation(lat, lon, st, alaska);
  place(lat, lon);

  const ctx = { lat, lon, st, stations, alaska, near };
  const body = (id) => document.querySelector(`#${id} .sec-body`);
  const climateP = climateSection(body("climate"), ctx);
  stationSection(body("station"), ctx);
  getLive()
    .then((all) => (ctx.live = all.find((x) => x.id === st?.id) || null))
    .catch(() => null)
    .finally(() => {
      decisionSection(body("decide"), ctx);
      offlineNote($("offline-note"), snapshotTime, (t) => dayTime(t, -9, "AKST"));
    });
  learnSection(body("learn"), ctx);
  if (st) vitalsCard(st);
  heroMedia(lat, lon, st);
  groundSection(body("ground"), ctx, climateP);
  orbitalSection(body("orbital"), ctx);
  forecastSection(body("forecast"), ctx);

  const renderSources = () => {
    body("sources").innerHTML = sourcesHtml(report, ctx);
    body("sources").querySelector("button.copy")?.addEventListener("click", (e) => copy(citation(ctx, report), e.currentTarget));
  };
  onSources(renderSources);
  renderSources();

  $("rp-foot").innerHTML = `<p>Generated ${esc(inOffset(report.generated, 0, "UTC"))} (${esc(dtg(report.generated))}) by the GEOTITAN ${STATIC ? "preview site (GitHub Pages)" : "site"}.
    Observed, model, map and satellite values are marked as such; check them against the sources before using them in design.</p>${footerHtml()}`;
}

// ---------------------------------------------------------------- vital signs
/** The station's state in one screen: priority, power, link, air, ground, the thermal stripes and what comes next. */
async function vitalsCard(st) {
  const [all, live, rows, rec, learn] = await Promise.all([
    getDecisions(),
    getLive().catch(() => null),
    getSeries(st.id, 7).then((s) => s.rows).catch(() => null),
    getRecord(st).catch(() => null),
    getLearning().catch(() => null),
  ]);
  const d = all?.stations?.[st.id] || null;
  const l = live?.find((x) => x.id === st.id) || null;
  const p = d ? PRIORITY[d.priority.level] : null;
  // the status and what to do about it, each step linked to its evidence below
  const todo = nextSteps(st, d, l, learn?.stations?.[st.id] || null, { max: 5 });
  const steps = nextStepsHtml(todo, { headingTag: "h2" });
  // a sensor step says what the depth flag says, as something to do: keep one of them
  // once the heat-flow check has placed the sensors (worker/depth.js), its result replaces the old caveat
  if (todo.some((x) => x.key === "sensors") || d?.sensor_depths?.status === "checked") $("hero-depth-flag")?.remove();
  if (p)
    $("hero-status").innerHTML = `<div class="prio prio-${p.cls}" role="status"><span class="prio-mark" aria-hidden="true">${p.mark}</span> <b>${esc(p.label)}</b>${d.priority.reasons.length ? `: ${esc(d.priority.reasons.join("; "))}` : ": nothing needs a visit now"}.</div>${steps}`;
  const v = vitals({ st, d, l, rows, battery: rec?.battery, mode: "report" });
  if (l?.time) $("vitals-when").innerHTML = `latest record ${esc(dayTime(l.time, -9, "AKST"))} · <abbr title="Date-time group, UTC">${esc(dtg(l.time))}</abbr>`;
  $("vitals-body").innerHTML = `<div class="vit-grid">
      <div class="vit-now">${v.now}${v.next ? `<h3 class="vit-h">Next two weeks</h3>${v.next}` : ""}${v.visits ? `<h3 class="vit-h">Field days <span class="h-when">wind chill in the work window</span></h3>${v.visits}` : ""}</div>
      ${v.stripes ? `<figure class="vit-stripes"><h3 class="vit-h">Thermal stripes: air and soil, last 7 days, hourly</h3><div class="stripes-box">${v.stripes}</div>
        <figcaption>${esc(v.damping)} The pale band is the zero curtain, where soil water is freezing or thawing and the temperature holds near 0 °C.</figcaption></figure>` : ""}
    </div>`;
  report.sections.vital_signs = { summary: v.summary || null, damping: v.damping || null, tracks: v.stripeData?.tracks.map((t) => ({ track: t.key, now_c: t.now, min_c: t.min, max_c: t.max, state: t.state, damping: t.damping ?? null })) || null };
}

// ---------------------------------------------------------------- folded sections
/** Open the folded section or block that holds a link target, then scroll to it. */
function reveal(id) {
  const el = id && document.getElementById(id);
  if (!el) return false;
  for (let e = el; e; e = e.parentElement?.closest("details")) if (e.tagName === "DETAILS") e.open = true;
  el.scrollIntoView({ block: "start" });
  return true;
}
document.addEventListener("click", (e) => {
  const a = e.target.closest?.('a[href^="#"]');
  if (!a || a.getAttribute("href").length < 2) return;
  const id = a.getAttribute("href").slice(1);
  if (!document.getElementById(id)) return;
  e.preventDefault();
  history.replaceState(null, "", `#${id}`);
  reveal(id);
});
window.addEventListener("hashchange", () => reveal(location.hash.slice(1)));
// A link from the globe (site.html?station=…#sensors) can name a block that a section adds only once its
// data has loaded: wait for it, then scroll again once the charts above have taken their height.
if (location.hash.length > 1) {
  const id = decodeURIComponent(location.hash.slice(1));
  let userScrolled = false;
  const stop = () => (userScrolled = true);
  ["wheel", "touchmove", "keydown"].forEach((ev) => window.addEventListener(ev, stop, { once: true, passive: true }));
  const settle = () => setTimeout(() => !userScrolled && reveal(id), 1500);
  if (reveal(id)) settle();
  else {
    const obs = new MutationObserver(() => {
      if (document.getElementById(id)) {
        obs.disconnect();
        reveal(id);
        settle();
      }
    });
    obs.observe(document.body, { childList: true, subtree: true });
    setTimeout(() => obs.disconnect(), 20000);
  }
}
// print everything: open every fold for the printout, then put them back
let printFolds = [];
window.addEventListener("beforeprint", () => {
  printFolds = [...document.querySelectorAll("details:not([open])")];
  printFolds.forEach((d) => (d.open = true));
});
window.addEventListener("afterprint", () => printFolds.forEach((d) => (d.open = false)));

// ---------------------------------------------------------------- header picture
/** Field photo, the site from above and, where the position is in doubt, both positions on one view. */
async function heroMedia(lat, lon, st) {
  const fig = $("hero-media");
  const photo = st ? (await getPhotos())[st.id] : null;
  const views = [];
  if (photo)
    views.push({
      key: "photo",
      label: "Field photo",
      html: `<a href="${esc(photo.url)}" target="_blank" rel="noopener"><img class="photo" src="${esc(photo.url)}" alt="${esc(photo.alt || `${st.id} station`)}" loading="lazy"></a>`,
      caption: `${esc(photo.caption || "")}${photo.taken ? ` Taken ${esc(photoDate(photo.taken))}.` : ""} Photo: ${esc(photo.credit || "UND field crew")}; location data removed.`,
    });
  views.push({
    key: "above",
    label: "From above",
    html: aerialHtml({ lat, lon, z: st ? 16 : 15, w: 640, h: 400, markers: [{ lat, lon, kind: st ? "site" : "point" }], alt: `Satellite image around ${st ? `station ${st.id}` : "this point"}, about ${st ? "600 m" : "1.2 km"} across, ${st ? "station" : "point"} in the centre.` }),
    caption: `${ESRI_CREDIT}. Image dates vary, so a new station may not be visible yet.`,
  });
  const L = st?.position?.listed;
  if (L) {
    const pts = [{ lat, lon }, { lat: L.lat, lon: L.lon }];
    const z = fitZoom(pts, 640, 400, { maxZ: 16, pad: 60 });
    const c = { lat: (lat + L.lat) / 2, lon: (lon + L.lon) / 2 };
    views.push({
      key: "position",
      label: "Position check",
      html: aerialHtml({ ...c, z, w: 640, h: 400, markers: [{ lat, lon, kind: "site", label: "Field GPS (used)" }, { lat: L.lat, lon: L.lon, kind: "listed", label: "Station list" }], alt: `Satellite image showing the field-GPS position used here and the station list's position, ${distanceKm(lat, lon, L.lat, L.lon).toFixed(1)} km apart.` }),
      caption: `Filled marker: the field crew's camera GPS, used on this site. Dashed marker: the station list. ${ESRI_CREDIT}.`,
    });
  }
  fig.innerHTML = `${views.length > 1 ? `<div class="media-tabs" role="tablist" aria-label="Pictures of this place">${views.map((v, i) => `<button role="tab" id="ht-${v.key}" aria-selected="${i === 0}" aria-controls="hp-${v.key}" tabindex="${i === 0 ? 0 : -1}" data-view="${v.key}">${v.label}</button>`).join("")}</div>` : ""}
    ${views.map((v, i) => `<div class="media-pane" id="hp-${v.key}" ${views.length > 1 ? `role="tabpanel" aria-labelledby="ht-${v.key}"` : ""} ${i ? "hidden" : ""}>${v.html}<figcaption>${v.caption}</figcaption></div>`).join("")}`;
  const tabs = [...fig.querySelectorAll("[role=tab]")];
  const show = (key) =>
    tabs.forEach((t) => {
      const on = t.dataset.view === key;
      t.setAttribute("aria-selected", on);
      t.tabIndex = on ? 0 : -1;
      fig.querySelector(`#hp-${t.dataset.view}`).hidden = !on;
    });
  tabs.forEach((t, i) => {
    t.addEventListener("click", () => show(t.dataset.view));
    t.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      const n = tabs[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
      show(n.dataset.view);
      n.focus();
    });
  });
  // the position evidence links here
  document.querySelector('a[href="#position"]')?.addEventListener("click", () => L && show("position"));
}

// ---------------------------------------------------------------- header facts

function daylight(lat, lon, alaska) {
  const localDay = new Date(Date.now() + (lon / 15) * 3600000).toISOString().slice(0, 10);
  const s = sunDay(localDay, lat, lon);
  const p = polarPeriods(localDay, lat, lon);
  const fmtD = (ymd) => dmy(ymd);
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
  if (st) rows.push(`<dt>${st.position?.status === "listed" ? "Surveyed (station list)" : "Used here"}</dt><dd>${fmtInt(st.elev_ft * 0.3048)} m · ${fmtInt(st.elev_ft)} ft</dd>`);
  if (st?.position?.listed) rows.push(`<dt>Station list</dt><dd>${fmtInt(st.position.listed.elev_ft * 0.3048)} m · ${fmtInt(st.position.listed.elev_ft)} ft (at its own position)</dd>`);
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
  const out = { ...report, bottom_line: briefItems(), sources: [...report.sources.values()], url: location.href, attribution: ATTRIBUTION };
  const name = report.location?.station || `${report.location?.latitude}_${report.location?.longitude}`;
  download(`geotitan_site_${name}_${report.generated.slice(0, 10)}.json`, JSON.stringify(out, null, 2), "application/json");
});

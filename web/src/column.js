// The data-column panel: four strata for one clicked point, each with layer switches and
// live readouts. Layer choices stay on when another point is opened.
import { Cartesian3, Color, PolylineGlowMaterialProperty, GeoJsonDataSource, Math as CesiumMath } from "cesium";
import { LAYERS } from "./layers.js";
import { signedIn, isPreview } from "./auth.js";
import { getAsf, getSoil, asset, snapshotTime, getRecord } from "./data.js";
import { liveFor, stationById, series, nearestStation, DEPTH_COLOURS } from "./stations.js";
import { nextPasses } from "./satellites.js";
import { lineChart } from "./chart.js";
import { toMGRS, compass, bearing } from "./lib/coords.js";
import { getDecisions, PRIORITY, batteryText, accessText, soilOutlookText, headlineSoil, groundNowText, silentAge, dtg } from "./lib/decisions.js";
import { nextSteps, nextStepsHtml } from "./lib/next-steps.js";
import { vitals } from "./lib/vitals-view.js";
import { getLearning, getPhotos, photoDate } from "./lib/learning.js";
import { STRATA_STYLE } from "./lib/strata.js";
import { aerialHtml, fitZoom, ESRI_CREDIT } from "./lib/aerial.js";
import { baseSources, byLayer, inventoryLine, KINDS } from "./lib/inventory.js";

const STRATA = [
  { key: "orbital", sub: "Sentinel-1, NISAR and other Earth-observation satellites" },
  { key: "airborne", sub: "Fixed-wing and UAS surveys" },
  { key: "surface", sub: "Weather and soil monitoring stations, online via Starlink" },
  { key: "subsurface", sub: "Active layer, permafrost and soil, from mapping surveys" },
].map((s) => ({ ...s, title: STRATA_STYLE[s.key].label, glyph: STRATA_STYLE[s.key].glyph }));
// open when a column opens: a station's own layers, or everything but the (mostly empty) airborne one
// A station opens on its vital signs, with the layers folded away below; a clicked point opens its layers.
const OPEN = { station: [], point: ["orbital", "surface", "subsurface"] };

const active = {}; // stratum -> { id, handle }
let viewer = null;
let satItems = [];
let marker = [];
let footprint = null;
let current = null;
let opener = null; // where keyboard focus was before the column opened
let sources = []; // what data this point holds (lib/inventory.js), grown as searches answer
const redraw = () => viewer?.scene.requestRender();

export const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmt = (v, d = 1, unit = "") => {
  if (v == null || Number.isNaN(v)) return "–";
  const s = Number(v).toFixed(d);
  return `${/^-0(\.0*)?$/.test(s) ? s.slice(1) : s.replace(/^-/, "−")}${unit}`; // true minus sign, no "−0.0"
};
/** Small label saying what kind of number a readout holds. */
const TAGS = { obs: "Observed", model: "Model", map: "Map", sat: "Satellite", calc: "Computed", air: "Airborne" };
const tag = (k) => `<span class="tag t-${k}">${TAGS[k]}</span>`;
/** ISO time as "16 Dec 14:27 AKST" (station loggers keep Alaska Standard Time). */
function akst(iso) {
  const d = new Date(Date.parse(iso) - 9 * 3600e3);
  const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()];
  return `${d.getUTCDate()} ${mon} ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")} AKST`;
}
/** Address of the full site report for a point or a station. */
export const reportUrl = (lat, lon, stationId) =>
  asset(stationId ? `site.html?station=${encodeURIComponent(stationId)}` : `site.html?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}`);

/** Keep the open column in the address bar, so the link can be shared or bookmarked. */
function setUrl(params) {
  const u = new URL(window.location.href);
  for (const k of ["station", "lat", "lon"]) u.searchParams.delete(k);
  for (const [k, v] of Object.entries(params || {})) u.searchParams.set(k, v);
  window.history.replaceState(null, "", u);
}

async function copyText(btn, text) {
  try {
    await navigator.clipboard.writeText(text);
    const was = btn.textContent;
    btn.textContent = "Copied";
    setTimeout(() => (btn.textContent = was), 1400);
  } catch {
    window.prompt("Copy this:", text);
  }
}

const hemi = (lat, lon) => `${Math.abs(lat).toFixed(3)}° ${lat >= 0 ? "N" : "S"}, ${Math.abs(lon).toFixed(3)}° ${lon >= 0 ? "E" : "W"}`;
const ago = (min) => (min == null ? "–" : min < 90 ? `${min} min ago` : min < 48 * 60 ? `${(min / 60).toFixed(1)} h ago` : `${(min / 1440).toFixed(1)} days ago`);
const inHours = (d) => {
  const m = Math.round((d - Date.now()) / 60000);
  return m < 60 ? `in ${m} min` : `in ${Math.floor(m / 60)} h ${m % 60} min`;
};

export function initColumn(v, items) {
  viewer = v;
  satItems = items;
  document.getElementById("col-close").addEventListener("click", closeColumn);
}

export function setSatellites(items) {
  satItems = items;
}

export function closeColumn() {
  const col = document.getElementById("column");
  const wasOpen = !col.hidden;
  col.hidden = true;
  clearMarker();
  clearFootprint();
  if (current) setUrl(null);
  current = null;
  redraw();
  if (wasOpen) (opener?.isConnected ? opener : document.getElementById("net-list"))?.focus?.();
  opener = null;
}

function clearMarker() {
  for (const e of marker) viewer.entities.remove(e);
  marker = [];
  redraw();
}

function clearFootprint() {
  if (footprint) viewer.dataSources.remove(footprint, true);
  footprint = null;
  redraw();
}

/** A stacked vertical "column" at the point, one colour per stratum (heights exaggerated). */
function drawMarker(lat, lon) {
  clearMarker();
  const seg = [
    [0, 25_000, "#d9b48a"],
    [25_000, 60_000, "#9fdc6a"],
    [60_000, 120_000, "#bfe3ff"],
    [120_000, 260_000, "#7aa2ff"],
  ];
  for (const [a, b, c] of seg) {
    marker.push(
      viewer.entities.add({
        polyline: {
          positions: [Cartesian3.fromDegrees(lon, lat, a), Cartesian3.fromDegrees(lon, lat, b)],
          width: 10,
          material: new PolylineGlowMaterialProperty({ color: Color.fromCssColorString(c), glowPower: 0.25 }),
        },
      }),
    );
  }
  marker.push(
    viewer.entities.add({
      position: Cartesian3.fromDegrees(lon, lat, 0),
      ellipse: { semiMajorAxis: 12_000, semiMinorAxis: 12_000, material: Color.fromCssColorString("#ffd166").withAlpha(0.35), height: 0 },
    }),
  );
}

export function flyTo(lat, lon, height = 1_400_000) {
  viewer.camera.flyTo({
    destination: Cartesian3.fromDegrees(lon, lat - height / 200_000, height),
    orientation: { heading: 0, pitch: CesiumMath.toRadians(-62), roll: 0 },
    duration: 1.8,
  });
}

export async function openColumn({ lat, lon, stationId = null }) {
  const st = stationId ? stationById(stationId) : null;
  if (st) ({ lat, lon } = st);
  const col = document.getElementById("column");
  if (col.hidden && !col.contains(document.activeElement)) opener = document.activeElement;
  current = { lat, lon, stationId };
  drawMarker(lat, lon);
  clearFootprint();
  flyTo(lat, lon, st ? 450_000 : 1_400_000);

  const where = document.getElementById("col-where");
  where.innerHTML = st
    ? `${esc(st.id)} <small>${esc(st.region)} · ${hemi(lat, lon)} · ${st.elev_ft.toLocaleString()} ft</small>`
    : `${hemi(lat, lon)} <small>Clicked location</small>`;
  setUrl(st ? { station: st.id } : { lat: lat.toFixed(5), lon: lon.toFixed(5) });
  const l0 = st ? liveFor(st.id) : null;
  sources = baseSources({ lat, lon, st, soilDepths: st ? st.soil_channels.map((c) => c.depth_cm) : [] }).map((x) =>
    (x.id === "station" || x.id === "soil") && l0?.age_min != null ? { ...x, newest: `last record ${ago(l0.age_min)}` } : x,
  );
  renderCore(lat, lon);
  const mgrs = toMGRS(lat, lon, 5);
  const actions = document.getElementById("col-actions");
  actions.innerHTML = `<div class="btns">
      <a class="primary" href="${reportUrl(lat, lon, st?.id)}" target="_blank" rel="noopener" title="Decisions, the whole record, forecast, ground, climate, satellites and downloads for this point">${st ? "Full station report" : "Open site report"} ↗</a>
      <button class="ghost" data-copy="link" title="Copy a link that opens the globe at this column">Copy link</button>
      <button class="ghost" data-copy="xy" title="Copy decimal latitude, longitude (WGS84)">Copy lat, lon</button>
    </div>
    <div class="col-coords">${lat.toFixed(5)}, ${lon.toFixed(5)}${mgrs ? ` · MGRS ${esc(mgrs)}` : ""}</div>`;
  actions.querySelector('[data-copy="link"]').addEventListener("click", (e) => copyText(e.currentTarget, window.location.href));
  actions.querySelector('[data-copy="xy"]').addEventListener("click", (e) => copyText(e.currentTarget, `${lat.toFixed(5)}, ${lon.toFixed(5)}`));

  const body = document.getElementById("col-body");
  const open = OPEN[st ? "station" : "point"];
  body.innerHTML = STRATA.map(
    (s) => `<details class="stratum ${s.key}" data-stratum="${s.key}" id="st-${s.key}" ${open.includes(s.key) ? "open" : ""}>
      <summary><h3><span class="glyph" aria-hidden="true">${s.glyph}</span>${s.title}<span class="n-layers">${LAYERS[s.key].length} layer${LAYERS[s.key].length === 1 ? "" : "s"}</span></h3>
      <div class="sub">${s.sub}</div></summary>
      <div class="layers">${LAYERS[s.key].map((L) => layerRow(s.key, L)).join("")}</div>
      <div class="legend-slot"></div>
      <div class="readouts" id="ro-${s.key}"></div>
    </details>`,
  ).join("");
  document.getElementById("col-ctx-h").innerHTML = st ? `Map layers and context <span class="glance-when">satellites, maps, models</span>` : "";
  document.getElementById("col-ctx-h").hidden = !st;
  const nav = document.getElementById("col-nav");
  nav.innerHTML = STRATA.map((s) => `<a href="#st-${s.key}" class="chip c-${s.key}" data-go="${s.key}"><span class="dot" aria-hidden="true"></span>${s.title}</a>`).join("");
  nav.querySelectorAll("a[data-go]").forEach((a) =>
    a.addEventListener("click", (e) => {
      e.preventDefault();
      goLayer(a.dataset.go);
    }),
  );
  document.getElementById("column").hidden = false;
  document.getElementById("col-scroll").scrollTop = 0;
  where.focus({ preventScroll: true }); // screen readers announce the new column; Esc closes it
  columnMedia(lat, lon, st);
  columnBrief(st);

  body.querySelectorAll("input[data-layer]").forEach((inp) => inp.addEventListener("click", onLayerClick));
  for (const s of STRATA) showLegend(s.key);

  orbitalReadouts(lat, lon);
  countScenes("nisar", lat, lon);
  airborneReadouts(lat, lon);
  surfaceReadouts(lat, lon, st);
  subsurfaceReadouts(lat, lon, st);
}

/** Open one layer of the column and bring it into view (layer chips and the data core). */
function goLayer(key) {
  const sec = document.getElementById(`st-${key}`);
  if (!sec) return;
  sec.open = true;
  sec.scrollIntoView({ behavior: "smooth", block: "start" });
  sec.querySelector("summary")?.focus({ preventScroll: true });
}

/** Add a source found by a search to this point's inventory (ignored if the column moved on). */
function addSource(lat, lon, src) {
  if (!stillCurrent(lat, lon)) return;
  const i = sources.findIndex((x) => x.id === src.id);
  if (i >= 0) sources[i] = src;
  else sources.push(src);
  renderCore(lat, lon);
}

const SCENE_SOURCE = {
  s1: { layer: "orbital", name: "Radar scenes (Sentinel-1)", kind: "sat", days: 45 },
  nisar: { layer: "orbital", name: "Radar scenes (NISAR)", kind: "sat", days: 120 },
  uavsar: { layer: "airborne", name: "Airborne radar lines (NASA UAVSAR)", kind: "air", days: null },
};
/** The inventory entry for a radar search with results. */
function sceneSource(kind, scenes) {
  const S = SCENE_SOURCE[kind];
  const latest = scenes.map((x) => x.time || "").sort().at(-1) || "";
  const when = latest ? `latest ${Number(latest.slice(8, 10))} ${MONTHS[Number(latest.slice(5, 7)) - 1]} ${latest.slice(0, 4)}` : "";
  return { layer: S.layer, id: kind, name: S.name, kind: S.kind, newest: `${scenes.length}${S.days ? ` in ${S.days} days` : ` line${scenes.length === 1 ? "" : "s"}`}${when ? `, ${when}` : ""}` };
}
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** Search a radar archive only to count what it holds here (the scene list searches when asked). */
function countScenes(kind, lat, lon) {
  getAsf(kind, lat, lon)
    .then((r) => r.scenes?.length && addSource(lat, lon, sceneSource(kind, r.scenes)))
    .catch(() => {});
}

/**
 * The data core beside the picture: the four layers of the column as bands, each with its number of
 * sources and one mark per source (its shape says the kind), and the list of them all below.
 */
function renderCore(lat, lon) {
  const core = document.getElementById("col-core");
  const list = document.getElementById("col-sources");
  const groups = byLayer(sources);
  const line = inventoryLine(sources);
  core.setAttribute("aria-label", `Data at this point: ${line}`);
  core.innerHTML =
    `<div class="core-total" aria-hidden="true"><b>${sources.length}</b> sources</div>` +
    groups
      .map(
        (g) => `<a class="core-band c-${g.layer}${g.n ? "" : " empty"}" href="#st-${g.layer}" data-go="${g.layer}">
      <span class="core-top"><span class="core-n">${g.n}</span><span class="core-name">${STRATA_STYLE[g.layer].label}</span></span>
      <span class="core-marks" aria-hidden="true">${g.items.map((x) => `<i class="m m-${x.kind}"></i>`).join("")}</span>
      <span class="sr-only">: ${g.n} source${g.n === 1 ? "" : "s"}. Open this layer.</span></a>`,
      )
      .join("");
  core.querySelectorAll("a[data-go]").forEach((a) =>
    a.addEventListener("click", (e) => {
      e.preventDefault();
      goLayer(a.dataset.go);
    }),
  );
  core.hidden = false;
  list.innerHTML = `<summary>${esc(line)}</summary><div class="src-list">${groups
    .filter((g) => g.n)
    .map(
      (g) => `<div class="src-group c-${g.layer}"><h4><span class="dot" aria-hidden="true"></span>${STRATA_STYLE[g.layer].label}</h4><ul>${g.items
        .map((x) => `<li><span class="m m-${x.kind}" aria-hidden="true"></span><span class="src-name">${esc(x.name)}<span class="sr-only">, ${KINDS[x.kind].label}</span></span>${x.newest ? `<span class="src-new">${esc(x.newest)}</span>` : ""}</li>`)
        .join("")}</ul></div>`,
    )
    .join("")}<p class="src-key">${Object.entries(KINDS)
    .map(([k, v]) => `<span class="key-item"><span class="m m-${k}" aria-hidden="true"></span>${v.label}</span>`)
    .join("")}</p></div>`;
  list.hidden = false;
}

function layerRow(stratum, L) {
  if (L.fixed) {
    return `<label class="layer"><input type="checkbox" checked disabled><span>${esc(L.name)}<div class="meta">${esc(L.meta)}</div></span></label>`;
  }
  const locked = L.private && (isPreview() || !signedIn());
  const on = active[stratum]?.id === L.id;
  return `<label class="layer ${locked ? "locked" : ""}" title="${locked ? "Needs sign-in (not available in preview mode)" : ""}">
    <input type="radio" name="layer-${stratum}" data-layer="${L.id}" data-stratum="${stratum}" ${on ? "checked" : ""} ${locked ? "disabled" : ""}>
    <span>${esc(L.name)}${L.private ? " 🔒" : ""}<div class="meta">${esc(L.meta)}</div></span></label>`;
}

async function onLayerClick(ev) {
  const inp = ev.currentTarget;
  const stratum = inp.dataset.stratum;
  const id = inp.dataset.layer;
  const prev = active[stratum];
  if (prev) {
    prev.handle?.remove();
    delete active[stratum];
  }
  if (prev?.id === id) {
    inp.checked = false; // clicking the shown layer again hides it
    showLegend(stratum);
    redraw();
    return;
  }
  const L = LAYERS[stratum].find((x) => x.id === id);
  active[stratum] = { id, handle: null };
  showLegend(stratum, "Loading…");
  try {
    const handle = await L.add(viewer);
    if (active[stratum]?.id === id) active[stratum].handle = handle;
    else handle.remove();
    showLegend(stratum);
    redraw();
  } catch (e) {
    delete active[stratum];
    inp.checked = false;
    showLegend(stratum, `Could not load this layer: ${esc(e.message)}`);
  }
}

async function showLegend(stratum, note = "") {
  const slot = document.querySelector(`[data-stratum="${stratum}"] .legend-slot`);
  if (!slot) return;
  const a = active[stratum];
  if (!a) {
    slot.innerHTML = note ? `<div class="legend">${note}</div>` : "";
    return;
  }
  const L = LAYERS[stratum].find((x) => x.id === a.id);
  let lg = L.legend;
  if (!lg && L.legendFrom) {
    try {
      lg = await L.legendFrom();
    } catch {
      lg = null;
    }
  }
  let html = "";
  if (lg?.classes) html += lg.classes.map(([k, c]) => `<div class="row"><span class="sw" style="background:${c}"></span>${esc(k)}</div>`).join("");
  if (lg?.ramp) html += `<div class="ramp" style="background:${lg.ramp}"></div><div class="ends"><span>${esc(lg.ends[0])}</span><span>${esc(lg.ends[1])}</span></div>`;
  const src = L.link ? `<a href="${L.link}" target="_blank" rel="noopener">${esc(L.source)}</a>` : esc(L.source);
  slot.innerHTML = `<div class="legend">${note ? `<div>${note}</div>` : ""}${html}<div class="source">Source: ${src}</div></div>`;
}

function readout(stratum, html) {
  const el = document.getElementById(`ro-${stratum}`);
  if (el) el.insertAdjacentHTML("beforeend", html);
  return el?.lastElementChild;
}

function stillCurrent(lat, lon) {
  return current && current.lat === lat && current.lon === lon;
}

// ---------------------------------------------------------------- orbital
function orbitalReadouts(lat, lon) {
  const passes = nextPasses(satItems, lat, lon, new Date(), 24, 20);
  readout(
    "orbital",
    `<div class="readout"><h4>Next passes overhead (24 h, above 20°) ${tag("calc")}</h4>${
      passes.length
        ? `<dl class="kv">${passes.slice(0, 6).map((p) => `<dt>${esc(p.meta.label)}</dt><dd>${inHours(p.time)} · max ${p.maxEl.toFixed(0)}°</dd>`).join("")}</dl>`
        : `<div class="muted">No catalogue satellite passes above 20° here in the next 24 h.</div>`
    }<div class="source">Computed from public orbit elements (CelesTrak) with SGP4. Real-time clock.</div></div>`,
  );
  const box = readout(
    "orbital",
    `<div class="readout"><h4>Latest radar acquisitions here ${tag("sat")}</h4>
      <div class="tabs" role="group" aria-label="Radar mission"><button type="button" data-k="s1" class="on" aria-pressed="true">Sentinel-1</button><button type="button" data-k="nisar" aria-pressed="false">NISAR</button></div>
      <div class="scene-list muted">Loading…</div></div>`,
  );
  const load = (k) => {
    box.querySelectorAll(".tabs button").forEach((b) => {
      b.classList.toggle("on", b.dataset.k === k);
      b.setAttribute("aria-pressed", String(b.dataset.k === k));
    });
    sceneList(box.querySelector(".scene-list"), k, lat, lon);
  };
  box.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => load(b.dataset.k)));
  load("s1");
}

async function sceneList(el, kind, lat, lon) {
  el.innerHTML = "Loading…";
  el.className = "scene-list muted";
  try {
    const r = await getAsf(kind, lat, lon);
    if (!stillCurrent(lat, lon)) return;
    el.className = "scene-list";
    if (r.scenes.length) addSource(lat, lon, sceneSource(kind, r.scenes));
    if (!r.scenes.length) {
      el.innerHTML = `<div class="muted">${kind === "nisar" ? "No NISAR scenes over this point in the last 120 days. NISAR science products are still in early release." : kind === "uavsar" ? "No UAVSAR flight lines cover this point." : "No Sentinel-1 scenes in the last 45 days."}</div>`;
      return;
    }
    el.innerHTML =
      `<ul class="scenes">${r.scenes
        .slice(0, 6)
        .map((s, i) => `<li><button type="button" class="scene" data-i="${i}" title="${esc(s.id)}: draw its footprint"><span>${esc((s.time || "").slice(0, 16).replace("T", " "))} UTC</span><span class="muted">${esc([s.platform, s.direction, s.beam].filter(Boolean).join(" · "))}</span></button></li>`)
        .join("")}</ul><div class="browse-slot"></div>` +
      `<div class="source">Alaska Satellite Facility search API. Click a scene to draw its footprint. Downloads need a free NASA Earthdata login.</div>`;
    el.querySelectorAll("button.scene").forEach((li) =>
      li.addEventListener("click", () => {
        const s = r.scenes[Number(li.dataset.i)];
        showFootprint(s.footprint);
        const slot = el.querySelector(".browse-slot");
        slot.innerHTML = s.browse ? `<img class="browse" alt="Browse image of ${esc(s.id)}" src="${esc(s.browse)}" onerror="this.remove()">` : "";
      }),
    );
  } catch (e) {
    el.innerHTML = e.status === 401 ? "Sign in to search acquisitions." : `Search unavailable (${esc(e.message)}).`;
  }
}

async function showFootprint(geom) {
  clearFootprint();
  if (!geom) return;
  footprint = await GeoJsonDataSource.load(
    { type: "Feature", geometry: geom, properties: {} },
    { stroke: Color.fromCssColorString("#ffd166"), fill: Color.fromCssColorString("#ffd166").withAlpha(0.18), strokeWidth: 2 },
  );
  viewer.dataSources.add(footprint);
  redraw();
}

// ---------------------------------------------------------------- the station's answer first
/** Priority and next steps, vital signs with the thermal stripes, the next two weeks; the layers fold below. */
async function columnBrief(st) {
  const el = document.getElementById("col-brief");
  el.hidden = true;
  el.innerHTML = "";
  if (!st) return;
  const [all, learn, rows, rec] = await Promise.all([
    getDecisions(),
    getLearning(),
    series(st.id, 7).then((s) => s.rows).catch(() => null),
    getRecord(st).catch(() => null),
  ]);
  const d = all?.stations?.[st.id] || null;
  if (current?.stationId !== st.id) return;
  const l = liveFor(st.id);
  const p = d ? PRIORITY[d.priority.level] : null;
  const head = headlineSoil(d?.soil);
  const ground = l?.soil_c ? groundNowText(st, l.soil_c, l?.age_min ?? null) : null;
  const items = [
    ["Power", d ? batteryText(d.battery, l?.batt_v ?? null, silentAge(l), st.id, d.battery_outlook) : null],
    ["Ground now", ground],
    ["Next two weeks", head ? soilOutlookText(head) : null],
    ["Winter access", d?.access?.soil?.available ? accessText(d.access) : null],
  ].filter(([, t]) => t);
  const v = vitals({ st, d, l, rows, battery: rec?.battery, mode: "column" });
  // what to do, most urgent first, each linked to its evidence in the site report
  const steps = nextStepsHtml(nextSteps(st, d, l, learn?.stations?.[st.id] || null, { max: 3 }), { reportHref: reportUrl(st.lat, st.lon, st.id) });
  el.innerHTML = `${p ? `<div class="prio prio-${p.cls}" role="status"><span class="prio-mark" aria-hidden="true">${p.mark}</span> <b>${esc(p.label)}</b>${d.priority.reasons.length ? `: ${esc(d.priority.reasons.join("; "))}` : ": nothing needs a visit now"}.</div>` : ""}
    ${steps}
    <h3 class="glance-h">Vital signs <span class="glance-when">${l?.time ? `${esc(akst(l.time))} · <abbr title="Date-time group, UTC">${esc(dtg(l.time))}</abbr>` : ""}</span></h3>
    ${v.now}
    ${v.stripes ? `<h3 class="glance-h">Ground, last 7 days <span class="glance-when">hourly, air on top</span></h3><div class="stripes-box">${v.stripes}</div>` : ""}
    ${v.next ? `<h3 class="glance-h">Next two weeks</h3>${v.next}` : ""}
    ${v.visits ? `<h3 class="glance-h">Field days <span class="glance-when">wind chill in the work window, ECMWF 51 members</span></h3>${v.visits}` : ""}
    ${items.length ? `<details class="brief-more"><summary>In full sentences</summary><dl class="brief-kv">${items.map(([k, t]) => `<dt>${k}</dt><dd>${esc(t)}</dd>`).join("")}</dl>${v.damping ? `<p class="brief-note">${esc(v.damping)}</p>` : ""}</details>` : ""}`;
  el.hidden = false;
}

/**
 * The site window at the top of the column: the station's field photo (or, for a point, the site
 * from above), with the view switch laid over the picture and one short credit line under it.
 */
async function columnMedia(lat, lon, st) {
  const fig = document.getElementById("col-media");
  fig.hidden = false;
  fig.innerHTML = `<div class="photo" aria-hidden="true"></div>`; // keeps the window's place while the picture loads
  const photo = st ? (await getPhotos())[st.id] : null;
  if (!stillCurrent(lat, lon)) return;
  const z = st ? 16 : 14;
  const markers = [{ lat, lon, kind: st ? "site" : "point" }];
  const views = [];
  if (photo) {
    views.push({
      key: "photo",
      label: "Field photo",
      html: `<img class="photo" src="${esc(photo.small)}" alt="${esc(photo.alt || `${st.id} station`)}" title="${esc(photo.caption || "")}" loading="lazy">`,
      caption: `${photo.taken ? `${esc(photoDate(photo.taken))} · ` : ""}Photo: ${esc(photo.credit || "UND field crew")}`,
    });
    addSource(lat, lon, { layer: "surface", id: "photo", name: "Field photo of the station", kind: "obs", newest: photo.taken ? photoDate(photo.taken) : "" });
  }
  views.push({
    key: "above",
    label: "From above",
    html: aerialHtml({ lat, lon, z, w: 480, h: 360, markers, alt: `Satellite image around ${st ? `station ${st.id}` : "the clicked point"}, about ${z === 16 ? "450 m" : "1.8 km"} across, with the ${st ? "station" : "point"} marked in the centre.` }),
    caption: `${st?.position?.status === "proposed" ? "Proposed field-GPS position. " : st?.position?.status === "approximate" ? "Approximate position. " : ""}${ESRI_CREDIT}`,
    title: "Image dates vary by place, so the station may not be in the picture yet.",
  });
  fig.innerHTML = `${views.map((v, i) => `<div class="media-pane" id="mp-${v.key}" ${views.length > 1 ? `role="tabpanel" aria-labelledby="mt-${v.key}"` : ""} ${i ? "hidden" : ""}>${v.html}<figcaption${v.title ? ` title="${esc(v.title)}"` : ""}>${v.caption}</figcaption></div>`).join("")}
    ${views.length > 1 ? `<div class="media-tabs over" role="tablist" aria-label="Picture of this place">${views.map((v, i) => `<button role="tab" id="mt-${v.key}" aria-selected="${i === 0}" aria-controls="mp-${v.key}" tabindex="${i === 0 ? 0 : -1}" data-view="${v.key}">${v.label}</button>`).join("")}</div>` : ""}`;
  const tabs = [...fig.querySelectorAll("[role=tab]")];
  const show = (key) =>
    tabs.forEach((t) => {
      const on = t.dataset.view === key;
      t.setAttribute("aria-selected", on);
      t.tabIndex = on ? 0 : -1;
      fig.querySelector(`#mp-${t.dataset.view}`).hidden = !on;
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
  fig.hidden = false;
}

// ---------------------------------------------------------------- airborne
function airborneReadouts(lat, lon) {
  const box = readout("airborne", `<div class="readout"><h4>Airborne radar over this point (NASA UAVSAR) ${tag("air")}</h4><div class="scene-list muted">Loading…</div></div>`);
  sceneList(box.querySelector(".scene-list"), "uavsar", lat, lon);
  readout(
    "airborne",
    `<div class="readout muted">GEOTITAN fixed-wing and UAS survey products will appear in this stratum once flights are processed. UAVSAR lines include the NASA ABoVE campaign over Alaska (2017-2022).</div>`,
  );
}

// ---------------------------------------------------------------- surface
async function surfaceReadouts(lat, lon, st) {
  if (st) {
    stationCard(st);
  } else {
    const n = nearestStation(lat, lon);
    if (n) {
      readout(
        "surface",
        `<div class="readout"><h4>Nearest GEOTITAN station</h4><div>${esc(n.station.id)}, ${n.km.toFixed(n.km < 10 ? 1 : 0)} km ${compass(bearing(lat, lon, n.station.lat, n.station.lon))}
        <button class="ghost" style="float:right;padding:2px 8px" data-open="${esc(n.station.id)}">Open its column</button></div>
        <div class="source">Values in this column for a point without a station come from models, maps and satellites.</div></div>`,
      ).querySelector("button")?.addEventListener("click", () => openColumn({ stationId: n.station.id }));
    }
  }
  const box = readout("surface", `<div class="readout"><h4>Weather now ${tag("model")}</h4><div class="muted">Loading…</div></div>`);
  try {
    const m = await openMeteo(lat, lon);
    if (!stillCurrent(lat, lon)) return;
    addSource(lat, lon, { layer: "surface", id: "wxnow", name: "Weather and snow depth now (Open-Meteo models)", kind: "model", newest: "this hour" });
    box.innerHTML = `<h4>Weather now ${tag("model")}</h4><dl class="kv">
      <dt>Air temperature, 2 m</dt><dd>${fmt(m.temperature_2m, 1, " °C")}</dd>
      <dt>Snow depth</dt><dd>${fmt(m.snow_depth == null ? null : m.snow_depth * 100, 0, " cm")}</dd>
      </dl><div class="source">Open-Meteo forecast models, hour of ${esc(m.time)} (local). Modelled, not measured.</div>`;
  } catch {
    box.innerHTML = `<h4>Weather now ${tag("model")}</h4><div class="muted">Model data unavailable.</div>`;
  }
}

/** The depth note: the heat-flow check when it ran (worker/depth.js), otherwise the station's own caveat. */
function depthFlag(st, sd) {
  if (sd?.status === "checked") {
    const bad = sd.sensors.some((x) => ["swapped", "shallower", "deeper", "surface"].includes(x.verdict));
    return `<div class="${bad ? "flag" : "muted"}">Soil sensor depths, checked from heat flow: ${esc(sd.summary)}</div>`;
  }
  return st.depth_unverified ? `<div class="flag">Soil sensor depths unverified: ${esc(st.depth_unverified)}.</div>` : "";
}

async function stationCard(st) {
  const l = liveFor(st.id);
  const box = readout("surface", `<div class="readout station-card"></div>`);
  if (!l) {
    box.innerHTML = `<h4>${esc(st.id)} live data</h4><div class="muted">${signedIn() ? "Live values are loading or unavailable." : "Sign in to see live station data."}</div>`;
    return;
  }
  const sd = (await getDecisions().catch(() => null))?.stations?.[st.id]?.sensor_depths || null;
  const soilRows = st.soil_channels
    .map((c) => `<dt><span class="sw" style="display:inline-block;width:9px;height:9px;border-radius:2px;background:${DEPTH_COLOURS[c.depth_cm]}"></span> Soil ${c.depth_cm} cm</dt><dd>${fmt(l.soil_c?.[c.depth_cm], 2, " °C")}</dd>`)
    .join("");
  const snap = snapshotTime();
  box.innerHTML = `<div class="head"><h4 style="margin:0">${esc(st.id)} · latest ${tag("obs")}</h4><span class="pill ${esc(l.health)}">${esc(l.health_reason)}</span></div>
    <div class="big">${fmt(l.air_c, 1, " °C")} <span class="muted" style="font-size:13px">air, 2 m</span></div>
    <dl class="kv">${soilRows}
      <dt>Relative humidity</dt><dd>${fmt(l.rh_pct, 0, " %")}</dd>
      <dt>Battery</dt><dd>${fmt(l.batt_v, 2, " V")}</dd>
      <dt>Last record</dt><dd>${l.time ? `${akst(l.time)} · ` : ""}${ago(l.age_min)}</dd>
      ${snap ? `<dt>Files copied</dt><dd>${akst(snap)}</dd>` : ""}
      <dt>Link</dt><dd>${esc(st.connectivity)}</dd></dl>
    ${depthFlag(st, sd)}
    ${st.location_note ? `<div class="flag">Location: ${esc(st.location_note)}</div>` : ""}
    ${st.note ? `<div class="muted" style="margin-top:4px">${esc(st.note)}</div>` : ""}
    <div class="chart" style="margin-top:8px"><div class="muted">Loading 3-day chart…</div></div>
    <div class="source">Logger time is Alaska Standard Time (UTC-9) all year. Values outside plausible ranges are blanked.</div>
    <a class="more-link" href="${reportUrl(st.lat, st.lon, st.id)}" target="_blank" rel="noopener">Whole record, ground profile, freezing season and downloads in the site report ↗</a>`;
  try {
    const s = await series(st.id, 3);
    const t = s.rows.map((r) => Date.parse(r.t));
    const lines = [{ name: "Air", colour: DEPTH_COLOURS.air, points: s.rows.map((r, i) => [t[i], r.AirT_Primary_C]) }];
    for (const c of st.soil_channels) lines.push({ name: `${c.depth_cm} cm`, colour: DEPTH_COLOURS[c.depth_cm], points: s.rows.map((r, i) => [t[i], r[`SoilT_${c.channel}_C`]]) });
    box.querySelector(".chart").innerHTML = lineChart(lines);
  } catch (e) {
    box.querySelector(".chart").innerHTML = `<div class="muted">Chart unavailable (${esc(e.message)}).</div>`;
  }
}

async function openMeteo(lat, lon) {
  const p = new URLSearchParams({
    latitude: lat.toFixed(3),
    longitude: lon.toFixed(3),
    hourly: "temperature_2m,snow_depth,soil_temperature_0cm,soil_temperature_6cm,soil_temperature_18cm,soil_temperature_54cm",
    forecast_days: "1",
    past_days: "1",
    timezone: "auto",
  });
  const key = p.toString();
  if (openMeteo.cache?.key === key) return openMeteo.cache.value;
  const r = await fetch(`https://api.open-meteo.com/v1/forecast?${p}`);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const j = await r.json();
  const h = j.hourly;
  // the hour closest to now (Open-Meteo times are local to the point)
  const nowMs = Date.now() + (j.utc_offset_seconds || 0) * 1000;
  let best = 0;
  h.time.forEach((t, i) => {
    if (Math.abs(Date.parse(t + "Z") - nowMs) < Math.abs(Date.parse(h.time[best] + "Z") - nowMs)) best = i;
  });
  const value = Object.fromEntries(Object.keys(h).map((k) => [k, h[k][best]]));
  openMeteo.cache = { key, value };
  return value;
}

// ---------------------------------------------------------------- subsurface
async function subsurfaceReadouts(lat, lon, st) {
  if (st?.site) {
    const rows = Object.entries(st.site)
      .filter(([k]) => !k.startsWith("Ecoregion (level"))
      .map(([k, v]) => `<dt>${esc(k.replace(" (Jorgenson 2008)", ""))}</dt><dd>${esc(v)}</dd>`)
      .join("");
    readout("subsurface", `<div class="readout"><h4>Mapped site conditions ${tag("map")}</h4><dl class="kv">${rows}</dl><div class="source">Sampled from Jorgenson et al. (2008), Brown et al. (2002) and Nowacki et al. (2001) at the station coordinates.</div></div>`);
  }
  const tbox = readout("subsurface", `<div class="readout"><h4>Soil temperature now ${tag("model")}</h4><div class="muted">Loading…</div></div>`);
  const sbox = readout("subsurface", `<div class="readout"><h4>Soil profile (SoilGrids) ${tag("model")}</h4><div class="muted">Loading…</div></div>`);
  openMeteo(lat, lon)
    .then((m) => {
      if (!stillCurrent(lat, lon)) return;
      addSource(lat, lon, { layer: "subsurface", id: "soilnow", name: "Soil temperature now, 0 to 54 cm (Open-Meteo models)", kind: "model", newest: "this hour" });
      tbox.innerHTML = `<h4>Soil temperature now ${tag("model")}</h4><dl class="kv">
        <dt>0 cm</dt><dd>${fmt(m.soil_temperature_0cm, 1, " °C")}</dd>
        <dt>6 cm</dt><dd>${fmt(m.soil_temperature_6cm, 1, " °C")}</dd>
        <dt>18 cm</dt><dd>${fmt(m.soil_temperature_18cm, 1, " °C")}</dd>
        <dt>54 cm</dt><dd>${fmt(m.soil_temperature_54cm, 1, " °C")}</dd></dl>
        <div class="source">Open-Meteo land-surface model. Compare with the station's measured profile above.</div>`;
    })
    .catch(() => (tbox.innerHTML = `<h4>Soil temperature now ${tag("model")}</h4><div class="muted">Model data unavailable.</div>`));
  try {
    const r = await getSoil(lat, lon);
    if (!stillCurrent(lat, lon)) return;
    const by = Object.fromEntries(r.layers.map((L) => [L.name, L]));
    const depths = (by.clay || r.layers[0])?.depths || [];
    if (!depths.length || depths.every((d, i) => r.layers.every((L) => L.depths[i]?.value == null))) {
      sbox.innerHTML = `<h4>Soil profile (SoilGrids) ${tag("model")}</h4><div class="muted">No SoilGrids estimate here (water, ice or rock).</div>`;
      return;
    }
    addSource(lat, lon, { layer: "subsurface", id: "soilgrids", name: "Soil texture, carbon and density to 2 m (SoilGrids 2.0)", kind: "model", newest: "2020" });
    const cell = (name, i, d) => fmt(by[name]?.depths[i]?.value, d);
    sbox.innerHTML = `<h4>Soil profile (SoilGrids) ${tag("model")}</h4><table class="profile"><thead><tr><th>Depth</th><th>Clay %</th><th>Sand %</th><th>Org. C g/kg</th><th>Bulk dens. kg/dm³</th></tr></thead><tbody>${depths
      .map((d, i) => `<tr><td>${esc(d.label)}</td><td>${cell("clay", i, 0)}</td><td>${cell("sand", i, 0)}</td><td>${cell("soc", i, 0)}</td><td>${cell("bdod", i, 2)}</td></tr>`)
      .join("")}</tbody></table><div class="source">ISRIC SoilGrids 2.0, 250 m predicted means (CC-BY 4.0). Model estimates, weakest in permafrost peatlands.</div>`;
  } catch (e) {
    sbox.innerHTML = `<h4>Soil profile (SoilGrids) ${tag("model")}</h4><div class="muted">${e.status === 401 ? "Sign in to query the soil profile." : `SoilGrids unavailable (${esc(e.message)}).`}</div>`;
  }
}

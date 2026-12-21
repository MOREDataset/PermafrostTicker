import "cesium/Build/Cesium/Widgets/widgets.css";
import "./shared.css";
import "./style.css";
import { ScreenSpaceEventHandler, ScreenSpaceEventType, Cartographic, Math as CesiumMath, JulianDate, defined, PointPrimitive, Label } from "cesium";
import { createGlobe, idleSpin, setBase, addGraticule, ARCTIC_VIEW } from "./globe.js";
import { loadSatellites, altitudeKm } from "./satellites.js";
import { initAuth, login, logout, signedIn, isPreview, currentUser } from "./auth.js";
import { loadStationList, addStationPins, refreshLive, paintHealth, stationById, allLive } from "./stations.js";
import { initColumn, setSatellites, openColumn, closeColumn, flyTo, esc, reportUrl } from "./column.js";
import { aboutHtml } from "./about.js";
import { STATIC, snapshotTime } from "./data.js";
import { parseLocation, toMGRS } from "./lib/coords.js";
import { initTheme, reducedMotion } from "./lib/theme.js";
import { getDecisions } from "./lib/decisions.js";
import { renderNetwork } from "./network.js";
import { registerOffline } from "./lib/offline.js";

const $ = (id) => document.getElementById(id);
let dialogOpener = null; // element to refocus when a dialog closes
const BEHIND = ["topbar", "main", "column"]; // made inert while a dialog is open

initTheme($("theme-toggle"));
registerOffline();
// Many locked-down work computers and remote desktops have WebGL switched off. The globe then cannot
// be drawn, but the station list, search and site reports must still work, so a failure here is caught.
let viewer = null;
try {
  viewer = createGlobe("globe");
} catch (err) {
  console.warn("3D globe unavailable:", err?.message || err);
}
const GLOBE = viewer !== null;
const redraw = () => viewer?.scene.requestRender();
window.__geotitan = { viewer, openColumn }; // handy for debugging in the browser console
const spin = GLOBE ? idleSpin(viewer, { enabled: !reducedMotion() }) : { start() {}, stop() {}, allow() {} };
if (GLOBE) initColumn(viewer, []);
else showNoGlobe();

/** Without WebGL: say so plainly, switch off the globe controls, and let every way in lead to the site report. */
function showNoGlobe() {
  document.body.classList.add("no-globe");
  const box = document.createElement("div");
  box.className = "no-globe-msg";
  box.innerHTML = `<h2>The 3D globe can't be drawn on this computer</h2>
    <p>This browser has WebGL switched off or blocked, which is common on remote desktops and managed work computers.</p>
    <p>Everything else still works: pick a station in <b>Network status</b>, or search for coordinates, MGRS, a station ID or a place, to open its site report with the full record, models and sources.</p>`;
  $("globe").replaceChildren(box); // also removes Cesium's own error panel
  $("globe").setAttribute("aria-label", "Globe unavailable");
  $("globe-help").textContent = "The 3D globe is not available in this browser. Use the station list or the search box to open a site report.";
  for (const id of ["btn-home", "btn-motion", "btn-time", "btn-grid", "base-select"]) {
    $(id).disabled = true;
    $(id).title = "Needs the 3D globe (WebGL)";
  }
  $("hint").hidden = true;
  $("statusbar").hidden = true;
}

// ---------------------------------------------------------------- sign-in
const auth = await initAuth();
renderUser();
$("banner-close").addEventListener("click", () => ($("banner").hidden = true));
// The top bar wraps onto two or three rows on a phone: the notice and the station list sit below whatever it measures,
// so nothing hides under the buttons.
function layoutTop() {
  const root = document.documentElement.style;
  root.setProperty("--top-h", `${Math.ceil($("topbar").getBoundingClientRect().height)}px`);
  const b = $("banner");
  root.setProperty("--banner-h", b.hidden ? "0px" : `${Math.ceil(b.getBoundingClientRect().height) + 6}px`);
}
if ("ResizeObserver" in window) {
  const ro = new ResizeObserver(layoutTop);
  ro.observe($("topbar"));
  ro.observe($("banner"));
}
new MutationObserver(layoutTop).observe($("banner"), { attributes: true, attributeFilter: ["hidden"] });
layoutTop();
function renderBanner() {
  if (!auth.preview) return;
  const snap = snapshotTime();
  let when = "";
  if (snap) {
    const min = Math.round((Date.now() - Date.parse(snap)) / 60000);
    const d = new Date(Date.parse(snap) - 9 * 3600e3);
    const hhmm = `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
    const mon = d.toLocaleString("en", { month: "short", timeZone: "UTC" });
    when = ` · station files copied ${d.getUTCDate()} ${mon} ${hhmm} AKST (${min < 90 ? `${min} min` : `${(min / 60).toFixed(1)} h`} ago)`;
  }
  $("banner-text").textContent = STATIC
    ? `Preview without sign-in${when}`
    : "Preview mode: sign-in is not set up yet. All layers and station data are open.";
  $("banner").hidden = false;
}
renderBanner();

function renderUser() {
  const box = $("user-box");
  if (isPreview()) {
    box.innerHTML = "";
    return;
  }
  const u = currentUser();
  box.innerHTML = u
    ? `<span title="${esc(u.email || "")}">${esc(u.name || u.email || "Signed in")}</span><button id="btn-logout" class="ghost">Sign out</button>`
    : `<button id="btn-login" class="primary">Sign in</button>`;
  $("btn-login")?.addEventListener("click", login);
  $("btn-logout")?.addEventListener("click", logout);
}

// ---------------------------------------------------------------- stations + satellites
const stations = await loadStationList();
if (GLOBE) addStationPins(viewer, stations);

// Network status: every station in one list, most urgent first (also the keyboard way into the globe)
let decisions = null;
const renderNet = () =>
  renderNetwork({
    list: $("net-list"),
    summary: $("net-sum"),
    stations,
    live: allLive(),
    decisions,
    opens: GLOBE ? "open the data column" : "open the site report",
    onOpen: (id) => go({ stationId: id }),
  });
renderNet();
function setNetOpen(open) {
  $("net-toggle").setAttribute("aria-expanded", String(open));
  $("net-body").hidden = !open;
  $("network").classList.toggle("collapsed", !open);
}
$("net-toggle").addEventListener("click", () => setNetOpen($("net-toggle").getAttribute("aria-expanded") !== "true"));
const narrow = window.matchMedia("(max-width: 720px)");
if (narrow.matches) setNetOpen(false);
$("net-method").addEventListener("click", (e) => {
  e.preventDefault();
  openDialog("about", "about-tools");
});

if (signedIn()) {
  let first = true;
  const tick = () =>
    Promise.all([refreshLive(), getDecisions(!first)])
      .then(([, d]) => {
        first = false;
        decisions = d;
        if (GLOBE) paintHealth(viewer);
        renderBanner();
        renderNet();
        redraw();
      })
      .catch((e) => {
        console.warn("station data:", e.message);
        $("net-sum").textContent = "Live station values are unavailable right now.";
      });
  tick();
  setInterval(tick, 10 * 60_000);
} else {
  $("net-sum").textContent = "Sign in to see live values and priorities.";
}
const graticule = GLOBE ? addGraticule(viewer) : null;

let sats = null;
if (GLOBE) {
  sats = await loadSatellites(viewer, (msg) => ($("btn-time").title = msg));
  setSatellites(sats.items);
}

// ---------------------------------------------------------------- controls
$("btn-home").addEventListener("click", () => {
  closeColumn();
  viewer.camera.flyTo({ ...ARCTIC_VIEW, duration: 1.6 });
  spin.start();
});

let realTime = false;
function setRealTime(on) {
  realTime = on;
  viewer.clock.currentTime = JulianDate.now();
  viewer.clock.multiplier = realTime ? 1 : 60;
  $("btn-time").textContent = realTime ? "Satellites: real time" : "Satellites: 60× speed";
  redraw();
}
$("btn-time").addEventListener("click", () => setRealTime(!realTime));
// People who ask their system for reduced motion get a still globe and satellites in real time.
if (GLOBE && reducedMotion()) setRealTime(true);

// Pause motion (WCAG 2.2.2): stops the spin and the satellites; the globe then draws only on demand.
$("btn-motion").addEventListener("click", (e) => {
  const paused = e.currentTarget.getAttribute("aria-pressed") !== "true";
  e.currentTarget.setAttribute("aria-pressed", String(paused));
  e.currentTarget.classList.toggle("on", paused);
  viewer.clock.shouldAnimate = !paused;
  spin.allow(!paused && !reducedMotion());
  if (!paused) viewer.clock.currentTime = JulianDate.now();
  redraw();
});

$("base-select").addEventListener("change", (e) => {
  setBase(viewer, e.target.value);
  redraw();
});

$("btn-grid").addEventListener("click", (e) => {
  graticule.show = !graticule.show;
  e.currentTarget.classList.toggle("on", graticule.show);
  e.currentTarget.setAttribute("aria-pressed", String(graticule.show));
  redraw();
});

// ---------------------------------------------------------------- open a column (click, link or search)
function go(where) {
  $("hint").classList.add("gone");
  spin.stop();
  if (!signedIn()) {
    const st = where.stationId ? stationById(where.stationId) : null;
    if (GLOBE) flyTo(st ? st.lat : where.lat, st ? st.lon : where.lon, 1_400_000);
    openDialog("signin");
    return;
  }
  if (!GLOBE) {
    // no globe to open a column on: the site report has everything the column has, and more
    window.location.assign(reportUrl(where.lat, where.lon, where.stationId));
    return;
  }
  if (narrow.matches) setNetOpen(false);
  openColumn(where);
}

// a shared link: ?station=DBNF22 or ?lat=68.6&lon=-149.6
{
  const q = new URLSearchParams(window.location.search);
  const id = q.get("station");
  const lat = Number(q.get("lat"));
  const lon = Number(q.get("lon"));
  if (id && stationById(id.toUpperCase())) go({ stationId: id.toUpperCase() });
  else if (q.has("lat") && q.has("lon") && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) go({ lat, lon });
}

// ---------------------------------------------------------------- search
const searchMsg = (text) => {
  const m = $("search-msg");
  m.textContent = text || "";
  m.hidden = !text;
  if (text) setTimeout(() => (m.hidden = true), 5000);
};
$("search").addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = $("search-input").value.trim();
  if (!text) return;
  const st = stations.find((s) => s.id.toUpperCase() === text.toUpperCase());
  if (st) {
    searchMsg("");
    return go({ stationId: st.id });
  }
  const p = parseLocation(text);
  if (p) {
    searchMsg("");
    return go({ lat: p.lat, lon: p.lon });
  }
  // a place name: OpenStreetMap Nominatim, one request per search
  searchMsg("Searching OpenStreetMap…");
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=${encodeURIComponent(text)}`, { headers: { "accept-language": "en" } });
    const hits = r.ok ? await r.json() : [];
    if (!hits.length) return searchMsg(`Nothing found for "${text}". Try coordinates such as 68.63, -149.59 or an MGRS reference.`);
    searchMsg(hits[0].display_name);
    go({ lat: Number(hits[0].lat), lon: Number(hits[0].lon) });
  } catch {
    searchMsg("Place search is unavailable. Coordinates and MGRS still work.");
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "/" && document.activeElement?.tagName !== "INPUT") {
    e.preventDefault();
    $("search-input").focus();
  }
});

// ---------------------------------------------------------------- status bar: satellite clock and cursor position
const pad = (n) => String(n).padStart(2, "0");
if (GLOBE) setInterval(() => {
  const d = JulianDate.toDate(viewer.clock.currentTime);
  const mon = d.toLocaleString("en", { month: "short", timeZone: "UTC" });
  $("sb-clock").textContent = `Satellites at ${d.getUTCDate()} ${mon} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} UTC${realTime ? "" : " (60× speed)"}`;
}, 500);
let posFrame = 0;
function showPosition(screenPos) {
  if (posFrame) return;
  posFrame = requestAnimationFrame(() => {
    posFrame = 0;
    const cart = viewer.camera.pickEllipsoid(screenPos, viewer.scene.globe.ellipsoid);
    if (!cart) {
      $("sb-pos").textContent = "";
      return;
    }
    const c = Cartographic.fromCartesian(cart);
    const lat = CesiumMath.toDegrees(c.latitude);
    const lon = CesiumMath.toDegrees(c.longitude);
    const mgrs = toMGRS(lat, lon, 4);
    $("sb-pos").textContent = `${Math.abs(lat).toFixed(4)}° ${lat >= 0 ? "N" : "S"}, ${Math.abs(lon).toFixed(4)}° ${lon >= 0 ? "E" : "W"}${mgrs ? ` · MGRS ${mgrs}` : " · polar (UPS)"}`;
  });
}

// ---------------------------------------------------------------- dialogs: focus moves in, stays in, and comes back
function openDialog(id, focusId) {
  dialogOpener = document.activeElement;
  $(id).hidden = false;
  for (const b of BEHIND) $(b).inert = true;
  const target = (focusId && $(focusId)) || $(id).querySelector("h2");
  target?.closest("details")?.setAttribute("open", ""); // a folded About section opens to show it
  target?.setAttribute("tabindex", "-1");
  target?.focus();
  if (focusId) target?.scrollIntoView({ block: "start" });
}
function closeDialog(id) {
  if ($(id).hidden) return false;
  $(id).hidden = true;
  for (const b of BEHIND) $(b).inert = false;
  dialogOpener?.focus?.();
  dialogOpener = null;
  return true;
}
$("about-body").innerHTML = aboutHtml(stations);
$("btn-about").addEventListener("click", () => openDialog("about"));
document.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => closeDialog(b.dataset.close)));
for (const id of ["about", "signin"]) $(id).addEventListener("click", (e) => e.target === $(id) && closeDialog(id)); // click outside the box
$("signin-go").addEventListener("click", login);
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  // close the top-most thing only
  if (closeDialog("about") || closeDialog("signin")) return;
  if (!$("sat-card").hidden) return void ($("sat-card").hidden = true);
  if (GLOBE) closeColumn();
});

// ---------------------------------------------------------------- picking
const tooltip = $("tooltip");
const handler = GLOBE ? new ScreenSpaceEventHandler(viewer.scene.canvas) : null;

function pickedProps(pos) {
  const p = viewer.scene.pick(pos);
  if (!defined(p) || !p.id?.properties) return null;
  // only the dot or the name picks an object; orbit lines and the column marker do not
  if (!(p.primitive instanceof PointPrimitive || p.primitive instanceof Label)) return null;
  const props = p.id.properties;
  return Object.fromEntries(props.propertyNames.map((k) => [k, props[k].getValue()]));
}

handler?.setInputAction((move) => {
  showPosition(move.endPosition);
  const props = pickedProps(move.endPosition);
  if (!props) {
    tooltip.hidden = true;
    viewer.scene.canvas.style.cursor = "";
    return;
  }
  viewer.scene.canvas.style.cursor = "pointer";
  tooltip.style.left = `${move.endPosition.x + 14}px`;
  tooltip.style.top = `${move.endPosition.y + 14}px`;
  if (props.kind === "satellite") {
    tooltip.innerHTML = `<b>${esc(props.label)}</b><br>${esc(props.sensor)} · ${esc(props.agency)}`;
  } else if (props.kind === "station") {
    tooltip.innerHTML = `<b>${esc(props.id)}</b><br>GEOTITAN station · click for its data column`;
  }
  tooltip.hidden = false;
}, ScreenSpaceEventType.MOUSE_MOVE);

handler?.setInputAction((click) => {
  $("hint").classList.add("gone");
  tooltip.hidden = true;
  const props = pickedProps(click.position);
  if (props?.kind === "satellite") {
    showSatCard(props);
    return;
  }
  $("sat-card").hidden = true;
  if (!signedIn()) {
    openDialog("signin");
    return;
  }
  spin.stop();
  if (props?.kind === "station") {
    openColumn({ stationId: props.id });
    return;
  }
  const cart = viewer.camera.pickEllipsoid(click.position, viewer.scene.globe.ellipsoid);
  if (!cart) return;
  const c = Cartographic.fromCartesian(cart);
  // round to 5 decimals (about 1 m) so the column, its link and the site report name the same point
  const r5 = (x) => Math.round(x * 1e5) / 1e5;
  openColumn({ lat: r5(CesiumMath.toDegrees(c.latitude)), lon: r5(CesiumMath.toDegrees(c.longitude)) });
}, ScreenSpaceEventType.LEFT_CLICK);

function showSatCard(p) {
  const it = sats.items.find((i) => i.meta.name === p.name);
  const alt = it ? altitudeKm(it.satrec, JulianDate.toDate(viewer.clock.currentTime)) : null;
  const card = $("sat-card");
  card.innerHTML = `<button class="icon modal-close" id="sat-close" aria-label="Close the satellite card">×</button><h3>${esc(p.label)}</h3>
    <div>${esc(p.sensor)} · ${esc(p.agency)}</div>
    <div class="muted">${esc(p.focus)}</div>
    <div class="muted">Altitude ${alt ? alt.toFixed(0) : "–"} km · NORAD ${p.norad}</div>
    <div class="muted" style="margin-top:4px">Orbit from ${esc(sats.source)}.</div>`;
  card.hidden = false;
  $("sat-close").addEventListener("click", () => (card.hidden = true));
}

// Fade the hint after a while even without a click.
setTimeout(() => $("hint").classList.add("gone"), 20_000);

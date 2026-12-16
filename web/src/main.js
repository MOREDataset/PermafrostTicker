import "cesium/Build/Cesium/Widgets/widgets.css";
import "./style.css";
import { ScreenSpaceEventHandler, ScreenSpaceEventType, Cartographic, Math as CesiumMath, JulianDate, defined, PointPrimitive, Label } from "cesium";
import { createGlobe, idleSpin, setBase, ARCTIC_VIEW } from "./globe.js";
import { loadSatellites, altitudeKm } from "./satellites.js";
import { initAuth, login, logout, signedIn, isPreview, currentUser } from "./auth.js";
import { loadStationList, addStationPins, refreshLive, paintHealth } from "./stations.js";
import { initColumn, setSatellites, openColumn, closeColumn, esc } from "./column.js";
import { aboutHtml } from "./about.js";
import { STATIC } from "./data.js";

const $ = (id) => document.getElementById(id);

const viewer = createGlobe("globe");
window.__geotitan = { viewer, openColumn }; // handy for debugging in the browser console
const spin = idleSpin(viewer);
initColumn(viewer, []);

// ---------------------------------------------------------------- sign-in
const auth = await initAuth();
renderUser();
if (auth.preview) {
  const b = $("banner");
  b.textContent = STATIC
    ? "Preview on GitHub Pages: no sign-in yet. Station data and satellite orbits refresh every hour."
    : "Preview mode: sign-in is not set up yet. All layers and station data are open.";
  b.hidden = false;
}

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
addStationPins(viewer, stations);
if (signedIn()) {
  const tick = () => refreshLive().then(() => paintHealth(viewer)).catch((e) => console.warn("station data:", e.message));
  tick();
  setInterval(tick, 10 * 60_000);
}

const sats = await loadSatellites(viewer, (msg) => ($("btn-time").title = msg));
setSatellites(sats.items);

// ---------------------------------------------------------------- controls
$("btn-home").addEventListener("click", () => {
  closeColumn();
  viewer.camera.flyTo({ ...ARCTIC_VIEW, duration: 1.6 });
  spin.start();
});

let realTime = false;
$("btn-time").addEventListener("click", () => {
  realTime = !realTime;
  viewer.clock.currentTime = JulianDate.now();
  viewer.clock.multiplier = realTime ? 1 : 60;
  $("btn-time").textContent = realTime ? "Satellites: real time" : "Satellites: 60× speed";
});

$("base-select").addEventListener("change", (e) => setBase(viewer, e.target.value));

$("about-body").innerHTML = aboutHtml(stations);
$("btn-about").addEventListener("click", () => ($("about").hidden = false));
document.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => ($(b.dataset.close).hidden = true)));
$("signin-go").addEventListener("click", login);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    $("about").hidden = true;
    $("signin").hidden = true;
    closeColumn();
  }
});

// ---------------------------------------------------------------- picking
const handler = new ScreenSpaceEventHandler(viewer.scene.canvas);
const tooltip = $("tooltip");

function pickedProps(pos) {
  const p = viewer.scene.pick(pos);
  if (!defined(p) || !p.id?.properties) return null;
  // only the dot or the name picks an object; orbit lines and the column marker do not
  if (!(p.primitive instanceof PointPrimitive || p.primitive instanceof Label)) return null;
  const props = p.id.properties;
  return Object.fromEntries(props.propertyNames.map((k) => [k, props[k].getValue()]));
}

handler.setInputAction((move) => {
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

handler.setInputAction((click) => {
  $("hint").classList.add("gone");
  tooltip.hidden = true;
  const props = pickedProps(click.position);
  if (props?.kind === "satellite") {
    showSatCard(props);
    return;
  }
  $("sat-card").hidden = true;
  if (!signedIn()) {
    $("signin").hidden = false;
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
  openColumn({ lat: CesiumMath.toDegrees(c.latitude), lon: CesiumMath.toDegrees(c.longitude) });
}, ScreenSpaceEventType.LEFT_CLICK);

function showSatCard(p) {
  const it = sats.items.find((i) => i.meta.name === p.name);
  const alt = it ? altitudeKm(it.satrec, JulianDate.toDate(viewer.clock.currentTime)) : null;
  const card = $("sat-card");
  card.innerHTML = `<button class="icon modal-close" id="sat-close">×</button><h4>${esc(p.label)}</h4>
    <div>${esc(p.sensor)} · ${esc(p.agency)}</div>
    <div class="muted">${esc(p.focus)}</div>
    <div class="muted">Altitude ${alt ? alt.toFixed(0) : "–"} km · NORAD ${p.norad}</div>
    <div class="muted" style="margin-top:4px">Orbit from ${esc(sats.source)}.</div>`;
  card.hidden = false;
  $("sat-close").addEventListener("click", () => (card.hidden = true));
}

// Fade the hint after a while even without a click.
setTimeout(() => $("hint").classList.add("gone"), 20_000);

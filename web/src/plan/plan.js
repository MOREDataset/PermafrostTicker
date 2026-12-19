// GEOTITAN field trip plan: which stations need a crew, by when, and which days the weather allows,
// along the Dalton Highway. Everything comes from the hourly files (decisions.json, stations.json); the
// planning rules live in lib/trip.js, where the tests run them.
import "../shared.css";
import "../site/site.css";
import "./plan.css";
import { initAuth, signedIn, login } from "../auth.js";
import { asset, getLive } from "../data.js";
import { getDecisions, dtg, LEVEL } from "../lib/decisions.js";
import { initTheme } from "../lib/theme.js";
import { planTrips, groupText, bringList, tripBoard, boardLegend, boardTable, dayText, pOf, GOOD, SOON_DAYS, WATCH_DAYS } from "../lib/trip.js";
import { footerHtml } from "../config.js";
import { esc, $, dayTime } from "../site/util.js";
import { offlineCapable, registerOffline, saveForOffline, lastSave, offlineNote } from "../lib/offline.js";

const KEY = "geotitan:plan-workdays";
initTheme($("theme-toggle"));
$("print")?.addEventListener("click", () => window.print());
$("rp-foot").innerHTML = footerHtml();
const main = $("plan");
registerOffline();

await initAuth();
let current = null;
let data = null;
let loaded = 0;
let workdays = false;
try {
  workdays = localStorage.getItem(KEY) === "1";
} catch {
  /* not remembered */
}

/** stations.json, decisions.json and the latest values; `fresh` asks the server again. */
async function load(fresh = false) {
  const [stations, decisions, live] = await Promise.all([
    data?.stations ||
      fetch(asset("data/stations.json"))
        .then((r) => r.json())
        .then((j) => j.stations),
    getDecisions(fresh),
    getLive().catch(() => []),
  ]);
  data = { stations, decisions, live };
  loaded = Date.now();
}

function drawBoard() {
  const box = $("tb-svg");
  if (!current || !box) return;
  const width = boardWidth();
  box.innerHTML = tripBoard(current, { width, measure: measureText(box) });
  const o = $("board-orient");
  if (o) o.textContent = width < 560 ? "Fairbanks on the left, north to the right" : "north at the top, Fairbanks at the bottom";
}

/** Text widths in the board's own font, so the row labels get the room they need on any device. */
function measureText(el) {
  const ctx = document.createElement("canvas").getContext("2d");
  const family = getComputedStyle(el).fontFamily || "sans-serif";
  return (text, px, weight = 400) => {
    ctx.font = `${weight} ${px}px ${family}`;
    return ctx.measureText(text).width;
  };
}

const boardWidth = () => Math.max(300, Math.min(1100, ($("tb-wrap")?.clientWidth || main.clientWidth - 40) - 2));
const MARK = { act: LEVEL.act, watch: LEVEL.watch, task: { label: "On site", mark: "•" } };
const TRIP_LEVEL = { act: ["▲", "Act"], watch: ["◆", "Watch"], none: ["●", "No visit needed"] };

function render() {
  const { stations, decisions, live } = data;
  const plan = planTrips(stations, decisions, { live, workdays });
  current = plan;
  const written = decisions.written;
  const ageH = written ? (Date.now() - Date.parse(written)) / 3600e3 : null;
  const stale = ageH != null && ageH > 3 ? `<p class="flag" role="note">These files are ${ageH < 48 ? `${Math.round(ageH)} hours` : `${Math.round(ageH / 24)} days`} old: the hourly update has not run since. Check again before you leave.</p>` : "";
  const scroll = window.scrollY;
  main.innerHTML = `
    <section class="card plan-hero">
      <p class="kicker">Dalton Highway · next ${plan.days.length} days</p>
      <h1>Field trip plan</h1>
      <p class="hero-sub">Which stations need a crew, by when, and which days the weather allows.</p>
      <p class="plan-meta small">${written ? `Station data and ECMWF ensemble of ${esc(dayTime(written, -9, "AKST"))} <span class="mono">(${esc(dtg(written))})</span>. ` : ""}Roads and passes are not in this plan: check <a href="https://511.alaska.gov/" target="_blank" rel="noopener">511 Alaska ↗</a> before you leave.</p>
      ${stale}
    </section>
    <div class="trips">${plan.groups.map((g) => tripCard(g, plan)).join("")}</div>
    ${offlineCapable() ? `<section class="card offline-card" aria-labelledby="offline-h"><h2 id="offline-h" class="sr-only">Offline copy</h2><div class="offline-box"><button id="save-offline" class="primary" type="button">${lastSave() ? "Update the offline copy" : "Save for offline"}</button><span id="offline-status" class="small" role="status" aria-live="polite">${esc(saveStatus())}</span></div></section>` : ""}
    <section class="card" id="board" aria-labelledby="board-h">
      <div class="board-head">
        <h2 id="board-h">Station by station, day by day</h2>
        <label class="wd-toggle"><input type="checkbox" id="workdays"${workdays ? " checked" : ""} /> Work days only <span class="muted">(no weekends or holidays)</span></label>
      </div>
      <p class="muted small board-note">Stations in road order, <span id="board-orient">north at the top</span>. Each cell is the chance that the station's work window is workable: wind chill above −28 °C and gusts under 50 km/h. Point at a cell for the wind chill and gusts.</p>
      <div class="tb-wrap" id="tb-wrap"><div class="tb-svg" id="tb-svg"></div></div>
      ${boardLegend()}
      <details class="chart-data"><summary>The numbers as a table</summary><div class="scroll" tabindex="0" role="region" aria-label="Chance of a workable day, by day and station">${boardTable(plan)}</div></details>
    </section>
    ${methodHtml(plan)}`;
  drawBoard();
  wireTips($("tb-wrap"));
  $("save-offline")?.addEventListener("click", saveNow);
  window.scrollTo(0, scroll);
}

const akst = (t) => dayTime(t, -9, "AKST");
const mb = (b) => `${(b / 1048576).toFixed(1)} MB`;
function saveStatus() {
  const s = lastSave();
  if (!s) return "Keeps this plan and the station reports on this phone for the road, where most of the Dalton Highway has no signal (about 4 MB). Maps, forecasts and satellite passes in the reports still need a signal.";
  return `Saved on this phone ${akst(s.saved)}${s.data ? `, with data from ${akst(s.data)}` : ""} (${s.files} files, ${mb(s.bytes)}${s.failed ? `, ${s.failed} missing` : ""}). Pages you open with a signal stay current by themselves.`;
}
async function saveNow() {
  const btn = $("save-offline");
  const out = $("offline-status");
  if (navigator.onLine === false) {
    out.textContent = "No signal: save while you still have one, before you leave.";
    return;
  }
  btn.disabled = true;
  try {
    const r = await saveForOffline(data.stations, data.decisions?.written, (done, total) => (out.textContent = `Saving ${done} of ${total} files…`));
    out.textContent = r.failed.length ? `${saveStatus()} Some files did not download; try again with a better signal.` : saveStatus();
    btn.textContent = "Update the offline copy";
  } catch (e) {
    out.textContent = `Could not save for offline: ${e.message}.`;
  } finally {
    btn.disabled = false;
  }
}

function tripCard(g, plan) {
  const t = groupText(g);
  const [mark, word] = TRIP_LEVEL[g.level];
  const cls = g.level === "act" ? "act" : g.level === "watch" ? "watch" : "ok";
  const stops = g.rows.filter((r) => g.stops.includes(r.st.id));
  const bring = bringList(g);
  const later = g.trip ? [] : g.rows.filter((r) => r.needs.items.length);
  const pickOf = new Map(stops.map((r, k) => [r.st.id, g.pick?.dates[k] ?? null]));
  return `<article class="card trip prio-${cls}" aria-labelledby="trip-${g.key}">
    <div class="trip-head">
      <span class="trip-level"><span class="prio-mark" aria-hidden="true">${mark}</span> ${word}</span>
      <h2 id="trip-${g.key}">${esc(g.trip ? g.label : g.area)}</h2>
      <span class="trip-ids">${g.rows.map((r) => esc(r.st.id)).join(" · ")}</span>
    </div>
    <p class="trip-when">${esc(t.when)}</p>
    ${t.what ? `<p class="trip-what">${esc(t.what)}</p>` : ""}
    <p class="trip-why">${esc(t.why)}</p>
    ${t.alt ? `<p class="trip-alt">${esc(t.alt)}</p>` : ""}
    ${stops.length ? `<h3 class="trip-h">At each stop, in road order</h3><ol class="stops">${stops.map((r) => stopItem(r, pickOf.get(r.st.id))).join("")}</ol>` : ""}
    ${later.length ? `<h3 class="trip-h">For the next trip that passes</h3><ol class="stops">${later.map((r) => stopItem(r, null)).join("")}</ol>` : ""}
    ${bring.length ? `<p class="trip-bring"><b>Bring</b> ${esc(bring.join("; "))}.</p>` : ""}
  </article>`;
}

function stopItem(r, date) {
  const p = date ? pOf(r.d, date) : null;
  const day = date ? `<span class="stop-day">${esc(dayText(date))}${p != null ? ` · ${p < 0.05 ? "under 5%" : p > 0.95 ? "over 95%" : `${Math.round(p * 20) * 5}%`} workable` : ""}</span>` : "";
  const href = (a) => `site.html?station=${encodeURIComponent(r.st.id)}${a ? `#${a}` : ""}`;
  return `<li class="stop">
    <div class="stop-head"><a class="stop-id" href="${href("")}">${esc(r.st.id)}</a> <span class="muted stop-region">${esc(r.st.region)}</span>${day}</div>
    <ul class="stop-items">${r.needs.items
      .map((i) => {
        const L = MARK[i.level] || MARK.task;
        return `<li class="si si-${i.level}"><span class="si-mark" aria-hidden="true">${L.mark}</span><span class="si-text"><span class="sr-only">${esc(L.label)}: </span>${esc(i.text)} <a class="si-ev" href="${href(i.anchor)}">Evidence<span class="sr-only"> for ${esc(r.st.id)}</span></a></span></li>`;
      })
      .join("")}</ul>
  </li>`;
}

function methodHtml(plan) {
  return `<section class="card" id="how" aria-labelledby="how-h">
    <details class="methods plan-method"><summary><h2 id="how-h">How the plan is made</h2></summary>
      <h3>What needs a crew</h3>
      <ul>
        <li><b>Urgent (▲ Act):</b> a station that has sent no data for 6 hours, or whose battery has a 1 in 10 chance of running flat within ${SOON_DAYS} days. The battery chance comes from the run-flat model on each site report (2,000 runs of the battery's daily dip under the 51 ECMWF ensemble members).</li>
        <li><b>Next trip (◆ Watch):</b> a 1 in 10 chance of running flat within ${WATCH_DAYS} days, or a low battery the visit priority already flags.</li>
        <li><b>On site (•):</b> jobs that never start a trip on their own and ride along with the next one: a soil sensor the heat-flow check places away from its label, a sensor check that points at the hardware (a stuck or spiking air sensor, two air sensors that disagree, soil depths that swing out of order), and a GPS fix where the map still uses the camera GPS of the field photos.</li>
      </ul>
      <h3>Which days</h3>
      <p>Each cell is the share of the 51 ECMWF ensemble members, bias-corrected to the station, in which the coldest wind chill of the day's work window stays above −28 °C and the strongest gust stays under 50 km/h. The work window is the daylight and civil twilight between 08:00 and 18:00 AKST (at least the four hours around solar noon). Below −28 °C exposed skin can freeze in 10 to 30 minutes (TB MED 508 cold-injury bands, as tabled by Environment and Climate Change Canada). Chances are rounded to 5%; a day counts as good at ${Math.round(GOOD * 100)}% or more.</p>
      <h3>How days are picked</h3>
      <ul>
        <li>The two southern stations (south of ${"66.6"}° N) are one day trip from Fairbanks: both on the same day. The Brooks Range stations are one trip of up to three work days, driving north, at most two stops a work day in winter daylight. Travel days to and from Fairbanks are not counted.</li>
        <li>An urgent trip takes the first day that is good at every stop and before every battery deadline; a trip that is not urgent takes the best days in the forecast. When no day is good everywhere, the plan says so and takes the best of them.</li>
        <li>A silent station also gets the first day that is good there alone, in case it cannot wait for the others.</li>
        <li>Suggestions start tomorrow in Alaska; “Work days only” leaves out weekends, US federal holidays and Alaska's two state holidays.</li>
      </ul>
      <h3>Not in this plan</h3>
      <p>Road and pass conditions, closures and travel times (<a href="https://511.alaska.gov/" target="_blank" rel="noopener">511 Alaska ↗</a>), crew and vehicle availability, and anything the stations cannot measure. The plan refreshes with every hourly update; check it again on the morning you leave.</p>
      <p class="muted small">Planning rules: <span class="mono">web/src/lib/trip.js</span> (tested in <span class="mono">tests/trip.test.js</span>). The site report of each station has the evidence: battery outlook, field days, sensor depths, checks and position.</p>
    </details>
  </section>`;
}

/** A tooltip that follows the pointer (and a tap) over the board's cells. */
function wireTips(box) {
  if (!box || box.dataset.tips) return;
  box.dataset.tips = "1";
  box.style.position = "relative";
  const tip = document.createElement("div");
  tip.className = "hovertip tb-tip";
  tip.hidden = true;
  box.appendChild(tip);
  const show = (e) => {
    const g = e.target.closest?.("[data-tip]");
    if (!g) {
      tip.hidden = true;
      return;
    }
    tip.textContent = g.dataset.tip;
    tip.hidden = false;
    const r = box.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    const w = tip.offsetWidth;
    tip.style.left = `${Math.max(4, Math.min(r.width - w - 4, x + 12))}px`;
    tip.style.top = `${y + 16}px`;
  };
  box.addEventListener("pointermove", show);
  box.addEventListener("pointerdown", show);
  box.addEventListener("pointerleave", () => (tip.hidden = true));
}

// ---------------------------------------------------------------- start (after the helpers above are defined)
if (!signedIn()) {
  main.innerHTML = `<section class="card"><h1>Sign in to see the field trip plan</h1><p>The plan is for signed-in GEOTITAN users.</p><button class="primary" id="go">Sign in</button></section>`;
  $("go").addEventListener("click", login);
} else {
  await load();
  offlineNote($("offline-note"), () => data?.decisions?.written, akst, {
    onOnline: async () => {
      await load(true);
      if (data.decisions?.stations) render();
    },
  });
  if (!data.decisions?.stations) {
    main.innerHTML = `<section class="card"><h1>Field trip plan</h1><p>The hourly decision tools have not run yet, so there is nothing to plan from. Try again in an hour.</p><p><a href="./">Back to the globe</a></p></section>`;
  } else {
    render();
    main.addEventListener("change", (e) => {
      if (e.target.id !== "workdays") return;
      workdays = e.target.checked;
      try {
        localStorage.setItem(KEY, workdays ? "1" : "0");
      } catch {
        /* not remembered */
      }
      render();
      $("workdays")?.focus();
    });
    // the board is drawn for its width: phones get days down the side
    let lastW = 0;
    new ResizeObserver(() => {
      const w = boardWidth();
      if (Math.abs(w - lastW) > 24) {
        lastW = w;
        drawBoard();
      }
    }).observe(main);
    // back on the page after a while: new hourly files, or a new day in Alaska
    document.addEventListener("visibilitychange", async () => {
      if (document.visibilityState !== "visible" || Date.now() - loaded < 10 * 60e3) return;
      await load(true);
      if (data.decisions?.stations) render();
    });
  }
}

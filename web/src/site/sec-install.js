// "When to dig in soil sensors here": the install-window outlook (worker/thawwindow.js) for any point,
// station or not. Runs in a Web Worker on the ERA5 series the climate section has already loaded, with
// soil properties from the stations' learned ground models. A climatology for planning next season.
import { getDecisions } from "../lib/decisions.js";
import { networkPrior, learnedFrom, NOT_REPRESENTATIVE, WINDOW } from "../../../worker/thawwindow.js";
import { timeChart, attachHover } from "../lib/svgchart.js";
import { sunDay } from "../lib/sun.js";
import { asset } from "../data.js";
import { esc, fmt, block, failed, addSource, report, dmy } from "./util.js";
import { brief, briefSkip } from "./brief.js";

const DEPTHS = [30, 50, 75, 100];
const cache = new Map();

/** Calendar day "MM-DD" of next season as "27 Aug". */
const md = (m) => (m ? dmy(`2001-${m}`, { year: false }) : "–");
const range = (b, f = md) => (b?.p50 == null ? "–" : `${f(b.p50)} <span class="muted">(${f(b.p10)} to ${f(b.p90)})</span>`);
const cm = (v) => (v == null ? "–" : `${v} cm`);

function run(era5, options) {
  const key = JSON.stringify([era5.lat, era5.lon, era5.time.at(-1), options.depth_cm, options.prior.source, options.prior.stations]);
  if (cache.has(key)) return Promise.resolve(cache.get(key));
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL("../lib/installwindow.worker.js", import.meta.url), { type: "module" });
    w.onmessage = (e) => {
      if (e.data.progress != null) return options.onProgress?.(e.data.progress);
      w.terminate();
      if (e.data.error) reject(new Error(e.data.error));
      else {
        cache.set(key, e.data.result);
        resolve(e.data.result);
      }
    };
    w.onerror = (e) => {
      w.terminate();
      reject(new Error(e.message || "the model could not start"));
    };
    const { onProgress, ...plain } = options;
    w.postMessage({ era5: { time: era5.time, t: era5.t, s: era5.s }, options: plain });
  });
}

export async function installSection(root, ctx, climateP) {
  const { lat, lon, st } = ctx;
  const box = block(root, "When to dig in soil sensors here", ["model", "calc"], { wide: true, id: "install" });
  const clim = await climateP.catch(() => null);
  if (!clim?.era5?.time?.length) {
    box.innerHTML = `<div class="muted">Needs the ERA5 climate record above, which did not load.</div>`;
    briefSkip("install");
    return;
  }
  const [dec, val] = await Promise.all([getDecisions().catch(() => null), fetch(asset("data/installwindow_validation.json")).then((r) => (r.ok ? r.json() : null)).catch(() => null)]);
  // soil properties: this station's own learned ground where it has one, else what the network learned
  const all = learnedFrom(dec?.stations || {});
  const own = st ? all.filter((l) => l.id === st.id) : [];
  const prior = networkPrior(own.length ? own : all, lat);
  addSource({ id: "calm", name: "Circumpolar Active Layer Monitoring (CALM) protocol", what: "Thaw depth measured once a summer at the latest date before freeze-up, as the season's deepest thaw", url: "https://www2.gwu.edu/~calm/research/active_layer.html" });
  addSource({ id: "cao2020", name: "Cao, Gruber, Zheng and Li (2020), The ERA5-Land soil temperature bias in permafrost regions, The Cryosphere 14", what: "Why the install window uses its own ground model and not ERA5-Land soil temperature (ERA5-Land doubles shallow active layers)", doi: "10.5194/tc-14-2581-2020" });

  box.innerHTML = `<p class="lead">The best time to dig in soil temperature sensors is close to the <b>deepest thaw of the active layer</b>: the deepest pit for the least work, the bottom sensor in thawed soil, and the sensors record the whole freeze-back from their first winter. Too early and the pit hits frozen ground; too late and a frozen crust, snow and short days arrive.</p>
    <form class="iw-ctl" aria-label="Install-window settings"><label>Deepest sensor at <select name="depth">${DEPTHS.map((d) => `<option value="${d}"${d === 50 ? " selected" : ""}>${d} cm</option>`).join("")}</select></label>
      <span class="muted small">Soil from ${esc(prior.source)}${own.length ? "" : prior.stations?.length ? ` (${esc(prior.stations.join(", "))})` : ""}; last ${WINDOW.years} seasons of ERA5 weather.</span></form>
    <div class="iw-out" aria-live="polite"></div>`;
  const out = box.querySelector(".iw-out");
  const sel = box.querySelector("select");

  const show = async (depth) => {
    out.innerHTML = `<div class="loading">Running ${WINDOW.members} soil columns through ${WINDOW.years} seasons… <span class="iw-pc">0%</span></div>`;
    let res;
    try {
      res = await run(clim.era5, { lat, depth_cm: depth, prior, onProgress: (f) => out.querySelector(".iw-pc") && (out.querySelector(".iw-pc").textContent = `${Math.round(f * 100)}%`) });
    } catch (e) {
      out.innerHTML = failed("The install-window model", e);
      if (depth === 50) briefSkip("install");
      return;
    }
    if (res.skipped) {
      out.innerHTML = `<div class="muted">${esc(res.skipped)}.</div>`;
      if (depth === 50) briefSkip("install");
      return;
    }
    render(out, res, { lat, lon, st, val });
    if (depth === 50) briefLine(res);
    report.sections.install_window = { ...res, daily: undefined, by_year: undefined };
  };
  sel.addEventListener("change", () => show(Number(sel.value)));
  show(50);
}

function headline(res) {
  const need = res.target_depth_cm + res.rules.margin_cm;
  if (res.verdict === "window") {
    const b = res.best_day;
    return `<p class="iw-head"><b>Best day: about ${md(b.date)}</b>, when the thaw is within 2 cm of its deepest. Any day from <b>${md(res.window.from)} to ${md(res.window.to)}</b> has at least an ${Math.round(res.rules.p_good * 100)}% chance of soft ground to ${need} cm (a sensor at ${res.target_depth_cm} cm plus room for the pit floor) under no more than ${res.rules.crust_cm} cm of frozen crust.</p>`;
  }
  if (res.verdict === "too_deep")
    return `<p class="iw-head flagtext"><b>${res.target_depth_cm} cm is deeper than this ground usually thaws</b>: the model reaches ${need} cm in only ${Math.round(res.p_reach_depth * 100)}% of seasons (deepest thaw about ${cm(res.max_thaw_cm.p50)}). Plan the deepest sensor in frozen ground (power auger or core drill), or ${res.reach80_cm >= 15 ? `put it at ${res.reach80_cm} cm, which thaws in 4 seasons out of 5` : "keep to the top few centimetres"}. Dig near ${md(res.max_thaw_date.p50)} either way.</p>`;
  return `<p class="iw-head"><b>No reliable window for ${res.target_depth_cm} cm</b>: the best chance of soft ground to ${need} cm is ${Math.round(res.best_chance.p * 100)}%, on ${md(res.best_chance.date)}. ${res.reach80_cm >= 15 ? `A deepest sensor at ${res.reach80_cm} cm has a reliable window.` : ""}</p>`;
}

function render(out, res, { lat, lon, st, val }) {
  const need = res.target_depth_cm + res.rules.margin_cm;
  const year = new Date().getUTCFullYear() + (new Date().getUTCMonth() >= 10 ? 1 : 0);
  const bestYmd = res.best_day ? `${year}-${res.best_day.date}` : `${year}-${res.max_thaw_date.p50}`;
  const sun = sunDay(bestYmd, lat, lon);
  const xs = res.daily.date.map((m) => Date.parse(`${year}-${m}T12:00:00Z`));
  const kpi = (v, k, s = "") => `<div class="kpi"><div class="v">${v}</div><div class="k">${k}</div>${s ? `<div class="s">${s}</div>` : ""}</div>`;
  const narrow = window.innerWidth <= 640;
  // after the deepest thaw, a thaw depth of 0 means the active layer sits at 0 °C refreezing (zero
  // curtain), not that it is frozen solid: end the line there instead of drawing it down to 0
  const peak = res.daily.thaw_cm.reduce((b, v, i, a) => (v[1] > a[b][1] ? i : b), 0);
  const tail = (k) => res.daily.thaw_cm.map((b, i) => (i > peak && b[k] === 0 ? null : b[k]));
  out.innerHTML = `${headline(res)}
    <div class="kpis">
      ${kpi(cm(res.max_thaw_cm.p50), "Deepest thaw (active layer)", `${cm(res.max_thaw_cm.p10)} to ${cm(res.max_thaw_cm.p90)}, 10–90%`)}
      ${kpi(md(res.max_thaw_date.p50), "Thaw within 2 cm of its deepest", `${md(res.max_thaw_date.p10)} to ${md(res.max_thaw_date.p90)}; deepest ${md(res.deepest_date.p50)}`)}
      ${kpi(res.window ? `${md(res.window.from)} – ${md(res.window.to)}` : "none", `Diggable to ${need} cm, ≥ ${Math.round(res.rules.p_good * 100)}% of seasons`, res.window ? `${res.window.days} days` : `best ${Math.round(res.best_chance.p * 100)}% on ${md(res.best_chance.date)}`)}
      ${kpi(md(res.crust_date.p50), `Frozen crust over ${res.rules.crust_cm} cm`, `${md(res.crust_date.p10)} to ${md(res.crust_date.p90)}; model, likely early (see the check)`)}
      ${kpi(sun?.hours != null ? `${fmt(sun.hours, 1)} h` : "–", `Daylight on ${md(bestYmd.slice(5))}`, res.best_day ? `snow on the ground in ${Math.round(res.best_day.snow_chance * 100)}% of seasons` : "")}
    </div>
    ${timeChart({
      title: `Chance the ground can be dug to ${need} cm, by day`,
      series: [{ name: `Chance of soft ground to ${need} cm under ≤ ${res.rules.crust_cm} cm crust`, colour: "#47aa62", x: xs, y: res.daily.p_diggable.map((v) => v * 100), width: 2.2 }],
      refLines: [{ y: res.rules.p_good * 100, label: `${Math.round(res.rules.p_good * 100)}%` }],
      yUnit: "%",
      yMin: 0,
      yMax: 100,
      width: narrow ? 420 : 760,
      height: narrow ? 230 : 200,
      dateOnly: true,
      digits: 0,
    })}
    ${timeChart({
      title: "Model thaw depth through the season",
      series: [{ name: "Thaw depth, median", colour: "#ffd166", x: xs, y: tail(1), width: 2 }],
      bands: [{ name: "10–90% of seasons and soils", colour: "#ffd166", x: xs, lo: tail(0).map((v, i) => (v == null && tail(2)[i] != null ? 0 : v)), hi: tail(2), opacity: 0.22 }],
      refLines: [{ y: need, label: `pit floor ${need} cm`, colour: "#7aa2ff" }],
      yUnit: "cm below surface",
      yMin: 0,
      width: narrow ? 420 : 760,
      height: narrow ? 250 : 220,
      dateOnly: true,
      digits: 0,
    })}
    <p class="note">Thaw depth is the bottom of the above-0 °C soil. The line ends in autumn when the whole active layer has cooled to 0 °C: it then refreezes slowly in the zero curtain, still soft enough to dig until a crust forms.</p>
    <h4 class="sub">In the field</h4>
    <ul class="iw-notes">
      <li><b>Before you dig, probe.</b> Push a graduated steel rod to refusal at a few spots: that is the thaw depth today (the CALM method) and a free active-layer measurement for the station's record.</li>
      <li><b>Dig to ${need} cm</b>, set the deepest sensor in the undisturbed pit wall rather than the floor, and lay the soil out by horizon (moss and organic mat, mineral soil, anything icy) so it goes back in the same order and density. Replace the moss mat on top; a bare or mounded patch thaws deeper and settles.</li>
      <li><b>Where ground ice is mapped high</b>, the floor of a pit at the deepest thaw sits on the ice-rich layer at the top of the permafrost: keep the pit open as short a time as possible, keep water out, and do not dig below the frozen table.</li>
      <li><b>Expect a few warm weeks in the record.</b> Backfilled soil starts warmer and looser than the ground around it, and the 2026 records all begin with their warmest readings. Mark the first two to four weeks as settling.</li>
      <li><b>Late is possible, early is not.</b> Into October the active layer is still soft beneath a thin crust while it sits in the zero curtain (DBSF27's soil pit was dug to about 40 cm on 11 Oct 2026). Before mid-July the thaw is usually too shallow.</li>
    </ul>
    <details class="methods"><summary>How it works, and how far it has been checked</summary>
      <p>Heat flow with freezing and thawing in a 5 m soil column (the same model as the freeze-back outlook), driven by daily ERA5 air temperature for this point. Summer air above 0 °C over snow-free ground is scaled by a thawing n-factor; in winter snow insulates, with snow depth from a degree-day model on ERA5 snowfall (fitted to ERA5-Land snow depth at the six stations: snow on or off agrees on 95% of days). ${res.members} soil columns are drawn from ${esc(res.prior_source)}${res.prior_stations?.length > 1 ? `; ${Object.entries(NOT_REPRESENTATIVE).map(([k, v]) => `${k} is left out (${v})`).join(", ")}` : ""}. Each runs through the ${res.seasons.first}–${res.seasons.last} seasons: ${res.runs} column-seasons.</p>
      <p>Rules (choices, not standards): hard frozen = below ${res.rules.hard_c} °C, the project's frozen threshold; diggable = frozen crust no thicker than ${res.rules.crust_cm} cm (a digging bar breaks it) and no hard-frozen ground down to the target depth plus ${res.rules.margin_cm} cm; window = days diggable in at least ${Math.round(res.rules.p_good * 100)}% of column-seasons. Thaw depth = bottom of the above-0 °C layer; its season maximum is the active-layer thickness. ERA5-Land's own soil temperatures are not used: in permafrost they roughly double shallow active layers (Cao et al. 2020).</p>
      ${valHtml(val)}
    </details>`;
  attachHover(out);
}

function valHtml(val) {
  if (!val) return "";
  const S = val.summary || {};
  const t = val.thaw_on_install_day || [];
  const rows = (val.autumn || []).map((a) => `<tr><td>${esc(a.station)}</td><td>${a.depth_cm} cm</td><td class="nw">${a.observed_curtain ? esc(dmy(a.observed_curtain, { year: false })) : "–"}</td><td>${a.curtain_error_days ?? "–"}</td><td class="nw">${a.observed_hard_frozen ? esc(dmy(a.observed_hard_frozen, { year: false })) : "not yet"}</td><td>${a.frozen_error_days ?? "–"}</td></tr>`).join("");
  return `<p><b>Check against the stations (2026, each run as if it had no station).</b> ${esc(val.not_checkable_yet)} What can be checked:</p>
    <ul>
      <li>Thaw on the installation day, when every sensor down to 50 cm read above 0 °C: ${t.map((x) => `${esc(x.station)} model ${x.model_thaw_cm} cm`).join(", ")}. ${t.some((x) => x.model_thaw_cm < 50) ? "Too shallow where it is under 50 cm: in the cold, high northern foothills the pooled soil thaws too little, so there the window is conservative and a \"too deep\" verdict may be wrong." : "All deeper than 50 cm, as observed."}</li>
      <li>When the soil cooled into the autumn zero curtain (≤ 0.5 °C): median error ${S.curtain_median_abs_error_days ?? "–"} days.</li>
      <li>When the surface froze hard (below −0.5 °C for a week): the model was ${S.surface_hard_freeze_median_error_days != null ? `${Math.abs(S.surface_hard_freeze_median_error_days)} days early` : "–"} (median of ${S.surface_hard_freeze_events ?? "–"}). Real ground held in the zero curtain much longer, so the window's end date is a conservative "safe by" date.</li>
    </ul>
    <div class="scroll" tabindex="0"><table class="data"><thead><tr><th>Station</th><th>Sensor</th><th>Into zero curtain</th><th>Model error, days</th><th>Frozen hard</th><th>Model error, days</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="note">${esc(val.method)} Negative errors: the model was early.</p>`;
}

function briefLine(res) {
  if (res.verdict === "window")
    brief("install", { level: "info", text: `Best time to dig in soil sensors to 50 cm: about ${md(res.best_day.date)} (thaw near its deepest, about ${res.max_thaw_cm.p50} cm); reliable window ${md(res.window.from)} to ${md(res.window.to)}.`, href: "#install" });
  else if (res.verdict === "too_deep")
    brief("install", { level: "watch", text: `A 50 cm soil sensor would likely sit in frozen ground here (deepest thaw about ${res.max_thaw_cm.p50} cm): plan a drill, or a shallower bottom sensor. Dig near ${md(res.max_thaw_date.p50)}.`, href: "#install" });
  else brief("install", { level: "info", text: `No reliable window to dig sensors to 50 cm here; best chance ${Math.round(res.best_chance.p * 100)}% on ${md(res.best_chance.date)}.`, href: "#install" });
}

// "When to dig in soil sensors here": the install-window outlook (worker/thawwindow.js) for any point.
// Short on purpose: one sentence, a season strip and the inputs; charts, numbers and methods folded.
import { getDecisions } from "../lib/decisions.js";
import { networkPrior, learnedFrom, WINDOW } from "../../../worker/thawwindow.js";
import { timeChart, attachHover } from "../lib/svgchart.js";
import { asset } from "../data.js";
import { esc, block, failed, addSource, report, dmy } from "./util.js";
import { brief, briefSkip } from "./brief.js";

const DEPTHS = [30, 50, 75, 100];
const md = (m) => (m ? dmy(`2001-${m}`, { year: false }) : "–");
const pct = (p) => `${Math.round(p * 100)}%`;

/** A worker that simulates once and then summarises on demand. */
function model(era5, sim) {
  const w = new Worker(new URL("../lib/installwindow.worker.js", import.meta.url), { type: "module" });
  let pending = null;
  w.onmessage = (e) => {
    if (e.data.progress != null) return sim.onProgress?.(e.data.progress);
    const p = pending;
    pending = null;
    if (e.data.error) p?.reject(new Error(e.data.error));
    else p?.resolve(e.data.result ?? e.data);
  };
  w.onerror = (e) => pending?.reject(new Error(e.message || "the model could not start"));
  const ask = (msg) => new Promise((resolve, reject) => ((pending = { resolve, reject }), w.postMessage(msg)));
  const { onProgress, ...plain } = sim;
  const ready = ask({ cmd: "simulate", era5: { time: era5.time, t: era5.t, s: era5.s }, options: plain });
  return { summarise: (options) => ready.then((r) => (r.skipped ? r : ask({ cmd: "summarise", options }))) };
}

/** May–November strip: shade = chance the ground can be dug, marker = best day, blue = crust likely. */
function strip(res) {
  const W = window.innerWidth <= 640 ? 380 : 760;
  const H = 54;
  const n = res.daily.date.length;
  const x = (i) => (i / n) * W;
  let cells = "";
  res.daily.p_diggable.forEach((p, i) => {
    const c = res.daily.p_crust[i];
    const crust = c > 0.5;
    cells += `<rect x="${x(i).toFixed(1)}" y="10" width="${(W / n + 0.6).toFixed(1)}" height="24" fill="${crust ? "#7aa2ff" : "#47aa62"}" opacity="${(crust ? 0.2 + 0.5 * c : 0.06 + 0.94 * p).toFixed(2)}"/>`;
  });
  const lab = res.daily.date
    .map((d, i) => [d, i])
    .filter(([d]) => d.endsWith("-01"))
    .map(([d, i]) => `<line x1="${x(i)}" x2="${x(i)}" y1="8" y2="36" class="grid v"/><text class="lbl" x="${x(i) + 3}" y="49">${dmy(`2001-${d}`, { year: false }).split(" ")[1]}</text>`)
    .join("");
  const bi = res.best_day ? res.daily.date.indexOf(res.best_day.date) : -1;
  const best = bi >= 0 ? `<line x1="${x(bi)}" x2="${x(bi)}" y1="4" y2="40" stroke="#ffd166" stroke-width="3"/>` : "";
  const desc = res.window ? `Diggable from ${md(res.window.from)} to ${md(res.window.to)}, best ${md(res.best_day?.date)}.` : "No reliable window.";
  return `<figure class="iw-strip"><svg viewBox="0 0 ${W} ${H}" shape-rendering="crispEdges" role="img" aria-label="Season strip, May to November. ${esc(desc)} Green shade: chance the ground can be dug; blue: frozen crust likely; yellow line: best day.">${cells}${lab}${best}</svg>
    <figcaption><span><i class="sw g"></i>brighter = more likely diggable</span><span><i class="sw b"></i>frozen crust likely</span><span><i class="sw y"></i>best day</span></figcaption></figure>`;
}

function headline(res) {
  const need = res.target_depth_cm + res.rules.margin_cm;
  if (res.verdict === "window")
    return `Dig around <b>${md(res.best_day.date)}</b>. Window <b>${md(res.window.from)} – ${md(res.window.to)}</b> (soft to ${need} cm in ${pct(res.rules.p_good)}+ of seasons). Thaw reaches about <b>${res.max_thaw_cm.p50} cm</b>.`;
  if (res.verdict === "too_deep")
    return `<span class="flagtext"><b>${res.target_depth_cm} cm usually stays frozen here</b></span> (thaw about ${res.max_thaw_cm.p50} cm). Drill it, or ${res.reach80_cm >= 15 ? `set the deepest sensor at <b>${res.reach80_cm} cm</b>` : "stay near the surface"}; dig around <b>${md(res.max_thaw_date.p50)}</b>.`;
  return `<b>No reliable window for ${res.target_depth_cm} cm</b>: best chance ${pct(res.best_chance.p)} on ${md(res.best_chance.date)}.${res.reach80_cm >= 15 ? ` ${res.reach80_cm} cm works.` : ""}`;
}

export async function installSection(root, ctx, climateP) {
  const { lat, st } = ctx;
  const box = block(root, "When to dig in soil sensors", ["model", "calc"], { wide: true, id: "install" });
  const clim = await climateP.catch(() => null);
  if (!clim?.era5?.time?.length) {
    box.innerHTML = `<div class="muted">Needs the ERA5 climate record, which did not load.</div>`;
    briefSkip("install");
    return;
  }
  const [dec, val, tk] = await Promise.all([getDecisions().catch(() => null), fetch(asset("data/installwindow_validation.json")).then((r) => (r.ok ? r.json() : null)).catch(() => null), fetch(asset("data/toolik_validation.json")).then((r) => (r.ok ? r.json() : null)).catch(() => null)]);
  if (val && tk) val.toolik = tk;
  const all = learnedFrom(dec?.stations || {});
  const own = st ? all.filter((l) => l.id === st.id) : [];
  const prior = networkPrior(own.length ? own : all, lat);
  addSource({ id: "calm", name: "Circumpolar Active Layer Monitoring (CALM) protocol", what: "Thaw probing: once a summer, at the latest date before freeze-up", url: "https://www2.gwu.edu/~calm/research/active_layer.html" });
  addSource({ id: "calm-toolik", name: "CALM grid U12A, Toolik Lake (1 km × 1 km, about 100 probe nodes), 1995–2025", what: "31 summers of measured thaw depth used to test the install window", url: "https://www2.gwu.edu/~calm/data/north.html" });
  addSource({ id: "cao2020", name: "Cao, Gruber, Zheng and Li (2020), The ERA5-Land soil temperature bias in permafrost regions, The Cryosphere 14", what: "Why the install window does not use ERA5-Land soil temperature", doi: "10.5194/tc-14-2581-2020" });

  box.innerHTML = `<p class="iw-why muted small">Best near the deepest thaw: deepest pit, least digging, and the sensors catch the first freeze-back.</p>
    <div class="iw-out" aria-live="polite"><div class="loading">Running ${WINDOW.members} soil columns through ${WINDOW.years} seasons… <span class="iw-pc">0%</span></div></div>
    <form class="iw-ctl" aria-label="Install-window inputs">
      <label>Deepest sensor <select name="depth">${DEPTHS.map((d) => `<option value="${d}"${d === 50 ? " selected" : ""}>${d} cm</option>`).join("")}</select></label>
      <span class="iw-probe"><label>Probe reading <input name="pdate" type="date" aria-label="Probe date"></label> <input name="pcm" type="number" min="0" max="300" step="1" placeholder="cm" aria-label="Thaw depth, cm"> <button type="submit" class="primary">Update</button> <button type="button" name="clear" hidden>Clear</button></span>
    </form>
    <div class="iw-probe-note muted small" aria-live="polite"></div>
    <details class="iw-more"><summary>Charts, numbers, field notes and method</summary><div class="iw-detail"></div></details>`;
  const out = box.querySelector(".iw-out");
  const form = box.querySelector("form");
  const note = box.querySelector(".iw-probe-note");
  const detail = box.querySelector(".iw-detail");
  const m = model(clim.era5, { lat, prior, onProgress: (f) => out.querySelector(".iw-pc") && (out.querySelector(".iw-pc").textContent = pct(f)) });
  let probes = [];
  let first = true;

  const show = async () => {
    const depth = Number(form.depth.value);
    let res;
    try {
      res = await m.summarise({ depth_cm: depth, probes });
    } catch (e) {
      out.innerHTML = failed("The install-window model", e);
      if (first) briefSkip("install");
      return;
    }
    if (res.skipped) {
      out.innerHTML = `<div class="muted">${esc(res.skipped)}.</div>`;
      if (first) briefSkip("install");
      return;
    }
    out.innerHTML = `<p class="iw-head">${headline(res)}</p>${strip(res)}${trendLine(res)}`;
    const P = res.probes;
    note.innerHTML = P
      ? P.readings.map((r) => (r.used ? `Probe ${esc(dmy(r.date))}: ${r.cm} cm (model said ${r.model_median_cm} cm). Soils re-weighted; ${Math.round(P.effective_columns)} of ${res.members} columns still count.${P.effective_columns < 3 ? " Few fit this reading: treat with care." : ""}` : `Probe ${esc(r.date)} not used: ${esc(r.why)}.`)).join(" ")
      : `Have a thaw-probe reading from here (May–Nov, ${res.seasons.first} on)? Enter it to tune the soils.`;
    form.clear.hidden = !P;
    detail.innerHTML = details(res, val);
    attachHover(detail);
    if (first && !probes.length && depth === 50) briefLine(res);
    first = false;
    report.sections.install_window = { ...res, daily: undefined };
  };
  form.depth.addEventListener("change", show);
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const cm = Number(form.pcm.value);
    if (!form.pdate.value || form.pcm.value === "" || !(cm >= 0)) return;
    probes = [{ date: form.pdate.value, cm, sd: 5 }];
    show();
  });
  form.clear.addEventListener("click", () => {
    probes = [];
    form.pcm.value = "";
    show();
  });
  show();
}

function trendLine(res) {
  const t = res.trend?.max_thaw_date_days;
  const a = res.trend?.max_thaw_cm;
  const bits = [];
  if (t && t.p < 0.1) bits.push(`deepest thaw ${Math.abs(t.per_decade)} days ${t.per_decade > 0 ? "later" : "earlier"} per decade`);
  if (a && a.p < 0.1) bits.push(`${Math.abs(a.per_decade)} cm ${a.per_decade > 0 ? "deeper" : "shallower"} per decade`);
  return bits.length ? `<p class="small">Trend ${res.seasons.first}–${res.seasons.last}: ${bits.join(", ")}.</p>` : "";
}

function details(res, val) {
  const year = new Date().getUTCFullYear();
  const xs = res.daily.date.map((d) => Date.parse(`${year}-${d}T12:00:00Z`));
  const need = res.target_depth_cm + res.rules.margin_cm;
  const narrow = window.innerWidth <= 640;
  const peak = res.daily.thaw_cm.reduce((b, v, i, a) => (v[1] > a[b][1] ? i : b), 0);
  const tail = (k) => res.daily.thaw_cm.map((b, i) => (i > peak && b[k] === 0 ? null : b[k]));
  const row = (k, v) => `<dt>${k}</dt><dd>${v}</dd>`;
  const rng = (b, f = md) => `${f(b.p50)} <span class="muted">(${f(b.p10)}–${f(b.p90)})</span>`;
  const cm = (v) => `${v} cm`;
  const S = val?.summary || {};
  const T = val?.probe_twin;
  const K = val?.toolik;
  const Ka = K?.as_run_anywhere?.end_of_season;
  const Kc = K?.leave_one_year_out?.calibrated_with_model_error?.end_of_season;
  const Kclim = K?.leave_one_year_out?.climatology?.end_of_season;
  const Kearly = K?.leave_one_year_out?.calibrated_model?.early_season;
  const tr = (t, u) => (t ? `${t.per_decade > 0 ? "+" : ""}${t.per_decade} ${u}/decade (p = ${t.p})` : "–");
  return `${timeChart({
    title: `Chance the ground can be dug to ${need} cm`,
    series: [{ name: `Chance, soft to ${need} cm under ≤ ${res.rules.crust_cm} cm crust`, colour: "#47aa62", x: xs, y: res.daily.p_diggable.map((v) => v * 100), width: 2.2 }],
    refLines: [{ y: res.rules.p_good * 100, label: pct(res.rules.p_good) }],
    yUnit: "%", yMin: 0, yMax: 100, width: narrow ? 420 : 760, height: narrow ? 220 : 190, dateOnly: true, digits: 0,
  })}${timeChart({
    title: "Model thaw depth",
    series: [{ name: "Thaw depth, median", colour: "#ffd166", x: xs, y: tail(1), width: 2 }],
    bands: [{ name: "10–90%", colour: "#ffd166", x: xs, lo: tail(0).map((v, i) => (v == null && tail(2)[i] != null ? 0 : v)), hi: tail(2), opacity: 0.22 }],
    refLines: [{ y: need, label: `pit floor ${need} cm`, colour: "#7aa2ff" }],
    yUnit: "cm deep", yMin: 0, width: narrow ? 420 : 760, height: narrow ? 240 : 210, dateOnly: true, digits: 0,
  })}
  <dl class="kv tight">
    ${row("Deepest thaw", rng(res.max_thaw_cm, cm))}
    ${row("Within 2 cm of deepest", rng(res.max_thaw_date))}
    ${row("Frozen crust over 5 cm", `${rng(res.crust_date)} <span class="muted">(model runs early)</span>`)}
    ${row("Trend, date / depth", `${tr(res.trend?.max_thaw_date_days, "days")} / ${tr(res.trend?.max_thaw_cm, "cm")}`)}
    ${row("Soils from", `${esc(res.prior_source)}${res.prior_stations?.length > 1 ? ` (${esc(res.prior_stations.join(", "))})` : ""}`)}
  </dl>
  <h4 class="sub">In the field</h4>
  <ul class="iw-notes">
    <li>Probe first (steel rod to refusal): today's thaw depth, and a reading to enter above.</li>
    <li>Dig to ${need} cm; sensors into the undisturbed wall; backfill by horizon, moss mat back on top.</li>
    <li>Ice-rich ground: short open time, keep water out, stop at the frozen table.</li>
    <li>Flag the first 2–4 weeks of data as settling.</li>
  </ul>
  <h4 class="sub">Method and checks</h4>
  <ul class="iw-notes">
    <li>Heat flow with freezing in a 5 m column: ${res.members} soil columns × ${res.seasons.last - res.seasons.first + 1} ERA5 seasons, snow from ERA5 snowfall. ERA5-Land soil not used (it doubles shallow thaw; Cao et al. 2020).</li>
    <li>Diggable = crust ≤ ${res.rules.crust_cm} cm and nothing below ${res.rules.hard_c} °C down to ${need} cm. A probe reading re-weights the soil columns (Bayesian importance weights, 10 cm allowed between one spot and the model). Trend: Theil–Sen slope, Mann–Kendall p.</li>
    ${Ka ? `<li>Real-world test, Toolik CALM grid (${K.seasons} summers, ${K.surveys} surveys): with no local data, the mid-August thaw was off by ${Ka.mae_cm} cm on average (bias ${Ka.bias_cm} cm). Re-weighted on the other years, the summer's progress was within ${Kearly?.mae_cm} cm (r = ${Kearly?.corr}), but no year was forecast better than the long-term average (${Kclim?.mae_cm} cm): weather between years, not the soil, sets that miss. So every range carries a ${Kc?.error_cm} cm model error (10–90% range then held ${Kc?.cover_10_90}% of years).</li><li>Thaw differs from spot to spot: across the Toolik grid, the middle 80% of spots span ${K.observed.spread_across_grid_10_90_cm_median} cm in mid-August. Probe where you will dig.</li>` : ""}
    ${T ? `<li>Perfect-model test (${T.cases} hidden soils drawn from the same model, so real gains are smaller): one 1 Aug probe reading cut the thaw-depth error from ${T.median_error_before_cm} to ${T.median_error_after_cm} cm and the 10–90% range from ${T.median_width_before_cm} to ${T.median_width_after_cm} cm.</li>` : ""}
    ${S.curtain_median_abs_error_days != null ? `<li>2026 stations, run as if unmeasured: autumn cooling to 0 °C within ${S.curtain_median_abs_error_days} days (median); surface hard freeze ${Math.abs(S.surface_hard_freeze_median_error_days)} days early, so the window's end is conservative. The deepest-thaw date can be checked from autumn 2027.</li>` : ""}
  </ul>`;
}

function briefLine(res) {
  if (res.verdict === "window")
    brief("install", { level: "info", text: `Dig in soil sensors (50 cm) around ${md(res.best_day.date)}; window ${md(res.window.from)}–${md(res.window.to)}.`, href: "#install" });
  else if (res.verdict === "too_deep")
    brief("install", { level: "watch", text: `50 cm usually stays frozen here (thaw about ${res.max_thaw_cm.p50} cm): drill, or go shallower. Dig around ${md(res.max_thaw_date.p50)}.`, href: "#install" });
  else brief("install", { level: "info", text: `No reliable window to dig 50 cm sensors here.`, href: "#install" });
}

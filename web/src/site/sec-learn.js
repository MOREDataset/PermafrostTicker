// Learning loop section of the site report: the questions the fault model has for an expert (active
// learning), how the station's past outlooks verified and how their ranges were recalibrated, the
// unusual readings in the record with the model's view of each, and how all of it works.
// The numbers come from learning.json, written every hour by GitHub Actions (worker/learn.js).
import { getLearning } from "../lib/learning.js";
import { chance, getDecisions } from "../lib/decisions.js";
import { depthCore, depthCaption, depthLine, VERDICT_LEVEL } from "../lib/depthcore.js";
import { DEPTH_COLOURS } from "../lib/palette.js";
import { timeChart, attachHover } from "../lib/svgchart.js";
import { esc, fmt, block, addSource, report, failed } from "./util.js";
import { brief } from "./brief.js";

const TYPE = { spike: "Spike", jump: "Jump", flat: "Flat line", departure: "Off the model", airpair: "Air sensors disagree" };
const CLASS = { "likely fault": ["Likely fault", "act"], uncertain: ["Not sure", "watch"], "likely real": ["Likely real", "ok"], fault: ["Expert: fault", "act"], real: ["Expert: real", "ok"] };
const colourOf = (k) => (k === "air" ? "#d0d0d0" : k === "air2" ? "#9aa6b8" : DEPTH_COLOURS[Number(k.replace("soil_", ""))] || "#7aa2ff");
const nameOf = (k) => (k === "air" ? "Air" : k === "air2" ? "Air, second sensor" : `${k.replace("soil_", "")} cm`);
const day = (ymd) => {
  const M = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return ymd ? `${Number(ymd.slice(8, 10))} ${M[Number(ymd.slice(5, 7)) - 1]} ${ymd.slice(0, 4)}` : "–";
};

export async function learnSection(root, ctx) {
  const { st, near } = ctx;
  if (!st) {
    root.innerHTML = `<p>The models learn from a station's own record, so the learning loop runs for the six GEOTITAN stations only.
      The nearest is <b>${esc(near.s.id)}</b>, ${near.km.toFixed(1)} km ${near.dir}: <a href="site.html?station=${esc(near.s.id)}#learn">open its learning loop</a>.</p>`;
    return;
  }
  const askBox = block(root, "Questions for an expert", ["obs", "calc"], { wide: true, id: "questions" });
  const verBox = block(root, "How past outlooks verified", ["obs", "model", "calc"], { id: "verify" });
  const evBox = block(root, "Unusual readings and the fault model", ["obs", "calc"], { id: "faults" });
  const senBox = block(root, "How each sensor follows the air", ["obs", "calc"], { wide: true, id: "sensors" });
  const depBox = block(root, "Where the sensors really sit, from heat flow", ["obs", "calc"], { wide: true, id: "depths" });
  const howBox = block(root, "How the models learn", [], { wide: true, id: "learn-how", fold: true });
  depthsBlock(depBox, st).catch((e) => (depBox.innerHTML = failed("The depth check", e)));

  const L = await getLearning();
  const S = L?.stations?.[st.id];
  if (!S) {
    for (const b of [askBox, verBox, evBox, senBox]) b.innerHTML = `<div class="muted">The learning step has not run for this station yet; it runs with the hourly update.</div>`;
    howBox.innerHTML = "";
    return;
  }
  report.sections.learning = { written: L.written, events: S.events, questions: S.questions.map(({ window, ask, ...q }) => q), verification: S.verification, model: L.model };
  addSource({ id: "learn", name: "GEOTITAN learning loop (worker/learn.js)", what: "Forecast verification, range calibration, fault model and expert questions", url: `${L.repo}/blob/geotitan-globe/worker/learn.js`, licence: "Computed hourly from the station record" });

  // ---------------------------------------------------------------- questions
  if (!S.questions.length) {
    askBox.innerHTML = `<p class="note">No open questions: the fault model is sure enough about every unusual reading at ${esc(st.id)}${S.events.n ? ` (${S.events.n} in the record)` : ""}.</p>`;
  } else {
    askBox.innerHTML = `<p class="note">The model is least sure about these readings. One answer each, from someone who knows the station, teaches it the most:
      <b>Sensor fault</b> or <b>Real ground signal</b> opens a short GitHub issue that is already filled in; press Create and the site reads it at the next hourly update
      (answers count from project members). Faults you confirm are left out of the soil models' training.</p>
      <ol class="questions">${S.questions.map((q, i) => questionHtml(q, i)).join("")}</ol>`;
    attachHover(askBox);
    brief("learn", { level: "watch", text: `The fault model has ${S.questions.length} question${S.questions.length > 1 ? "s" : ""} for an expert about this station's readings; each answer retrains it.`, href: "#questions" });
  }

  // ---------------------------------------------------------------- verification
  const V = S.verification;
  const models = S.models || [];
  if (!V || !V.archived) verBox.innerHTML = `<div class="muted">No outlooks archived yet.</div>`;
  else {
    const rows = (V.depths || [])
      .map((d) => {
        const byL = Object.fromEntries(d.by_lead.map((r) => [r.lead_days, r]));
        const cell = (L) => {
          const r = byL[L];
          if (!r) return `<td class="na">–</td>`;
          return `<td>${fmt(r.mae_c, 2)}<span class="vs">${r.persistence_mae_c != null ? ` / ${fmt(r.persistence_mae_c, 2)}` : ""}</span></td>`;
        };
        const m = models.find((x) => x.depth_cm === d.depth_cm);
        const cal = d.calibration;
        return `<tr><th scope="row"><i class="sw" style="background:${DEPTH_COLOURS[d.depth_cm]}" aria-hidden="true"></i>${d.depth_cm} cm</th>${cell(1)}${cell(3)}${cell(7)}${cell(14)}
          <td>${d.coverage80 == null ? "–" : `${Math.round(d.coverage80 * 100)}%`}</td>
          <td>${cal.applied ? `×${cal.scale.toFixed(2)}` : cal.n < 20 ? `<span class="muted">after 20 (${cal.n})</span>` : "×1.00"}</td>
          <td>${m?.method === "persistence" ? "persistence" : m?.method === "learned" ? "learned" : "–"}</td></tr>`;
      })
      .join("");
    const n = V.all.n_scored;
    verBox.innerHTML = `<p class="note">${V.archived} outlook${V.archived === 1 ? "" : "s"} archived since ${esc(day(V.first_from))}; ${n} forecast day${n === 1 ? "" : "s"} measured and scored so far.
      ${n ? `Overall the 80% ranges held ${Math.round(V.all.coverage80 * 100)}% of the measurements (80% is right).` : "The first scores come once the first forecast days have been measured, the day after an outlook is issued."}</p>
      ${rows ? `<div class="tablewrap"><table class="data verify"><caption class="sr-only">Mean absolute error of the outlook median against persistence by lead time, range coverage and calibration per sensor depth</caption>
      <thead><tr><th scope="col">Sensor</th><th scope="col">1 day</th><th scope="col">3 days</th><th scope="col">7 days</th><th scope="col">14 days</th><th scope="col">80% range held</th><th scope="col">Range factor</th><th scope="col">Outlook now</th></tr></thead>
      <tbody>${rows}</tbody></table></div>
      <p class="note">Mean absolute error of the outlook median in °C, then that of persistence ("no change"); smaller is better. The range factor widens (above 1) or narrows (below 1) the next outlooks' ranges so that they hold 80% of measurements; it starts after 20 scored days.</p>` : ""}`;
    if (n >= 10) {
      const worst = (V.depths || []).map((d) => d.coverage80).filter((c) => c != null);
      const low = Math.min(...worst);
      if (low < 0.6) brief("learn-cal", { level: "info", text: `Past outlooks' 80% ranges held only ${Math.round(low * 100)}% of measurements at one sensor; later ranges are widened to match.`, href: "#verify" });
    }
  }

  // ---------------------------------------------------------------- events
  const E = S.events;
  const acc = L.model?.accuracy;
  evBox.innerHTML = `<p class="note">${E.n} unusual reading${E.n === 1 ? "" : "s"} in the whole record: ${E.likely_fault} likely sensor fault${E.likely_fault === 1 ? "" : "s"}, ${E.likely_real} likely real, ${E.uncertain} not sure${E.answered ? `, ${E.answered} answered by an expert` : ""}.
    ${(S.masked || []).length ? `${S.masked.length} confirmed fault${S.masked.length > 1 ? "s are" : " is"} left out of the soil models' training.` : ""}</p>
    ${S.recent.length ? `<div class="tablewrap"><table class="data events"><caption class="sr-only">The latest unusual readings with the fault model's chance of a sensor fault</caption>
      <thead><tr><th scope="col">When (AKST)</th><th scope="col">Sensor</th><th scope="col">What</th><th scope="col">Chance of a fault</th><th scope="col">Status</th></tr></thead>
      <tbody>${S.recent
        .map((e) => {
          const [lab, cls] = CLASS[e.label ? e.label.answer : e.class] || ["–", "info"];
          return `<tr><td>${esc(e.when.replace(" AKST", ""))}</td><td>${esc(e.sensor)}</td><td title="${esc(e.text)}">${esc(TYPE[e.type] || e.type)}</td><td>${e.label ? "–" : chance(e.p_fault)}</td><td><span class="lv lv-${cls}">${esc(lab)}</span>${e.label?.url ? ` <a href="${esc(e.label.url)}" target="_blank" rel="noopener">answer ↗</a>` : ""}</td></tr>`;
        })
        .join("")}</tbody></table></div>` : ""}
    <p class="note">The fault model is shared by all six stations: ${L.model.answers_used ? `${L.model.answers_used} expert answer${L.model.answers_used > 1 ? "s" : ""} so far${acc?.n >= 3 ? `; on those, the expert rules alone were right ${Math.round(acc.rules * 100)}% of the time and the updated model ${Math.round(acc.learned * 100)}% (each answer predicted without itself)` : ""}.` : "no expert answers yet, so it still runs on the expert rules it started from."}</p>`;

  // ---------------------------------------------------------------- sensor behaviour (learned air coupling)
  const B = (S.behaviour || []).filter((b) => b.coupling != null);
  if (!B.length) senBox.innerHTML = `<div class="muted">Not enough hours yet to learn how the sensors follow the air.</div>`;
  else {
    const pct = (v) => `${Math.round(100 * Math.max(0, v))}%`;
    const flagged = B.filter((b) => b.notes.length);
    const serious = flagged.filter((b) => b.notes.some((n) => n.includes("swapped")) || (b.surface_like && b.depth_cm > 0));
    senBox.innerHTML = `<p class="note">Learned from each sensor's own record: how much of an hour's air temperature change it shows within two hours, how big its hourly swings are next to the air's, and its normal hour-to-hour noise once the air is accounted for. A sensor feels the air less the deeper it is buried and under snow; changes this response does not explain are what the fault model looks at.</p>
      <div class="tablewrap"><table class="data sensors"><caption class="sr-only">Learned response of each soil sensor to the air</caption>
      <thead><tr><th scope="col">Sensor</th><th scope="col">Air change felt within 2 h</th><th scope="col">Hourly swing, air = 1</th><th scope="col">Normal noise</th><th scope="col">Check</th></tr></thead>
      <tbody>${B.map(
        (b) => `<tr><th scope="row"><i class="sw" style="background:${DEPTH_COLOURS[b.depth_cm]}" aria-hidden="true"></i>${b.depth_cm} cm</th><td>${pct(b.coupling)}</td><td>${fmt(b.swing, 2)}</td><td>${fmt(b.noise_c, 2)} °C</td>
          <td>${b.notes.some((n) => n.includes("swapped")) ? `<span class="lv lv-watch">Labels swapped?</span>` : b.surface_like && b.depth_cm > 0 ? `<span class="lv lv-watch">Depth?</span>` : b.damped ? `<span class="lv lv-info">Damped</span>` : `<span class="lv lv-ok">As expected</span>`}</td></tr>`
      ).join("")}</tbody></table></div>
      ${flagged.length ? `<ul class="sensor-notes">${flagged.map((b) => b.notes.map((n) => `<li><b>${b.depth_cm} cm:</b> ${esc(n)}</li>`).join("")).join("")}</ul>` : ""}
      <p class="note">Hours over the whole record after each sensor's first three days, snow-free and snow-covered together. The heat-flow check below says where each sensor sits.</p>`;
    report.sections.learning.sensors = B;
    if (serious.length) {
      const swapped = serious.find((b) => b.notes.some((n) => n.includes("swapped")));
      brief("sensors", {
        level: "watch",
        text: swapped
          ? `The ${swapped.depth_cm} cm sensor swings far more than the one labelled above it, so the depth labels may be swapped.`
          : `The ${serious[0].depth_cm} cm sensor follows the air like a surface sensor; its depth, or whether it is exposed, needs checking.`,
        href: "#sensors",
      });
    }
  }

  // ---------------------------------------------------------------- how
  const w = L.model.weights;
  const prior = L.model.prior;
  howBox.innerHTML = `<div class="how-grid">
    <div><h4 class="sub">1. Learn every hour</h4><p>Each soil sensor's model is refitted on the whole record at every hourly update, with recent days counting more (30-day half-life), and replaced by persistence wherever it does not beat it on the last three weeks.</p></div>
    <div><h4 class="sub">2. Keep score</h4><p>${esc(L.method.verification)}</p></div>
    <div><h4 class="sub">3. Flag and weigh</h4><p>${esc(L.method.faults)}</p></div>
    <div><h4 class="sub">4. Ask</h4><p>${esc(L.method.active_learning)}</p></div>
  </div>
  <details class="weights"><summary>The fault model's weights now, against the expert rules it started from</summary>
    <table class="data"><caption class="sr-only">Logistic regression weights</caption><thead><tr><th scope="col">Feature</th><th scope="col">Rule</th><th scope="col">Now</th></tr></thead>
    <tbody>${L.model.features.map((F, j) => `<tr><td>${esc(F.text)}</td><td>${signedW(prior[j])}</td><td>${signedW(w[j])}${Math.abs(w[j] - prior[j]) >= 0.05 ? " <span class=\"moved\">moved</span>" : ""}</td></tr>`).join("")}</tbody></table>
    <p class="note">Positive weights push towards "sensor fault", negative ones towards "real ground signal" (logit scale). Updated ${esc(L.written.slice(0, 16).replace("T", " "))} UTC.</p>
  </details>`;
}

const signedW = (v) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(2)}`;

function questionHtml(q, i) {
  const W = q.window;
  const t0 = Date.parse(W.start);
  const x = (n) => Array.from({ length: n }, (_, k) => t0 + k * W.step_ms);
  const keys = Object.keys(W.values).filter((k) => k === q.key || k === "air" || /^soil_/.test(k));
  const series = keys.map((k) => ({ name: nameOf(k), colour: colourOf(k), x: x(W.values[k].length), y: W.values[k], width: k === q.key ? 2.6 : 1.2, dash: k === q.key ? null : k === "air" ? "4 3" : null }));
  const vals = keys.flatMap((k) => W.values[k]).filter((v) => v != null && Number.isFinite(v));
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  const pad = Math.max(0.2, (hi - lo) * 0.08);
  const lean = q.p_fault >= 0.5 ? "a sensor fault" : "a real ground signal";
  const why = [
    q.why.towards_fault.length ? `Towards a fault: ${q.why.towards_fault.join("; ")}.` : "",
    q.why.towards_real.length ? `Towards real: ${q.why.towards_real.join("; ")}.` : "",
  ].join(" ");
  return `<li class="question">
    <div class="q-head"><span class="q-n" aria-hidden="true">${i + 1}</span><span class="q-type">${esc(TYPE[q.type] || q.type)} · ${esc(q.sensor)}</span><span class="q-when">${esc(q.when)}</span></div>
    <p class="q-text">${esc(q.text)}</p>
    <div class="q-body">
      <div class="q-chart">${timeChart({ title: `Hourly values around the reading (${q.sensor} drawn thicker)`, series, yUnit: "°C", width: 420, height: 190, tzOffsetH: -9, digits: 2, xMin: t0, xMax: t0 + (W.values[keys[0]].length - 1) * W.step_ms, yMin: lo - pad, yMax: hi + pad, bands: [{ name: "The reading", colour: "#ff8ab0", x: [Date.parse(q.start), Date.parse(q.end) + W.step_ms], lo: [lo - pad, lo - pad], hi: [hi + pad, hi + pad], opacity: 0.16 }] })}</div>
      <div class="q-side">
        <div class="meter" role="img" aria-label="Chance of a sensor fault: ${Math.round(q.p_fault * 100)}%"><span style="width:${(q.p_fault * 100).toFixed(0)}%"></span></div>
        <div class="q-p">Model: <b>${Math.round(q.p_fault * 100)}%</b> chance of a sensor fault, leaning to ${lean}, but not sure.</div>
        <div class="q-why">${esc(why)}</div>
        <div class="q-ask">
          <a class="primary ask-fault" href="${esc(q.ask.fault)}" target="_blank" rel="noopener">Sensor fault ↗</a>
          <a class="ghost ask-real" href="${esc(q.ask.real)}" target="_blank" rel="noopener">Real ground signal ↗</a>
        </div>
      </div>
    </div>
  </li>`;
}

// ---------------------------------------------------------------- sensor depths from heat flow (worker/depth.js)
const STATE_WORD = { thawed: "thawed", frozen: "frozen" };
async function depthsBlock(box, st) {
  const all = await getDecisions();
  const sd = all?.stations?.[st.id]?.sensor_depths;
  if (!sd) {
    box.innerHTML = `<div class="muted">The depth check has not run for this station yet; it runs with the hourly update.</div>`;
    return;
  }
  report.sections.depths = sd;
  addSource({ id: "horton1983", name: "Horton, Wierenga & Nielsen (1983), Evaluation of methods for determining the apparent thermal diffusivity of soil near the surface, Soil Science Society of America Journal 47: 25–32", what: "Damping and delay of temperature waves between buried sensors (the method the depth check generalises)", url: "https://scilit.com/publications/d42d1c5812e5be9e8bdbadb0f779b59c", licence: "Journal article" });
  addSource({ id: "farouki1981", name: "Farouki (1981), Thermal properties of soils, CRREL Monograph 81-1 (DTIC ADA111734)", what: "Ranges of heat diffusivity for thawed and frozen soils, peat and moss (the depth check's priors)", url: "https://apps.dtic.mil/sti/html/tr/ADA111734/index.html", licence: "Public report via DTIC" });
  // drawn at the width it is shown at, so the labels keep their size on a phone
  const figW = Math.round(Math.max(280, Math.min(560, (box.clientWidth || 560) - 20)));
  const tests = Object.values(all.stations || {}).flatMap((x) => x.sensor_depths?.holdout?.tests || []);
  const abs = tests.map((t) => Math.abs(t.error_cm)).sort((a, b) => a - b);
  const netLine = tests.length ? ` Across the network, ${tests.length} labels have been hidden this way: median error ${fmt(abs[Math.floor((abs.length - 1) / 2)], 1)} cm, ${tests.filter((t) => t.inside).length} of ${tests.length} inside the 80% range.` : "";
  const here = sd.holdout ? `Tested on this station: hiding each label that came out right, one at a time, the method put that sensor back within ${fmt(sd.holdout.median_abs_error_cm, 1)} cm of its label (median), ${sd.holdout.inside} of ${sd.holdout.n} inside its 80% range.` : "";
  const pairRows = (sd.pairs || [])
    .map((p) => `<tr><td>${esc(p.upper.replace("soil_", ""))} → ${esc(p.lower.replace("soil_", ""))} cm</td><td>${esc(STATE_WORD[p.state] || p.state)}</td><td>${p.hours}</td><td>${fmt(p.sqrt_tau.p50, 2)} (${fmt(p.sqrt_tau.p10, 2)}–${fmt(p.sqrt_tau.p90, 2)})</td><td>${fmt(p.r2, 2)} / ${fmt(p.r2_reverse, 2)}</td><td>${p.r2 >= 0.8 ? (p.directed ? "yes" : "yes, order open") : "no"}</td></tr>`)
    .join("");
  const how = `<details class="method"><summary>How the check works</summary>
    <p>Below any sensor, the soil turns that sensor's temperature swings into smaller, later ones, and by how much depends only on the distance and on how fast heat diffuses through the soil. For each pair of sensors, the hours when both were thawed (above +0.3 °C) or both frozen (below −1 °C) are fitted with the heat equation's own response to the upper sensor's record. Near 0 °C, freezing water carries the heat instead, so those hours are left out. The fit gives the damping distance between the two (√τ, in √hours) and which one the heat reaches first.</p>
    <p>Damping distances add up along a column, so the pairs place every sensor on one line. A Bayesian step then draws the soil's heat diffusivity (a top layer of moss and peat, and the soil below it, from the ranges measured in such soils) and the top sensor's depth, places the sensors in centimetres, and weighs each draw by the labels: each label is taken as right (±3 cm) with 85% chance and otherwise says nothing. A label that the air-response check above already doubts counts for nothing. When the delays don't add up, or the sensors' order differs between the thawed and frozen months, heat is not moving straight down and no depth is claimed.</p>
    <div class="tablewrap" tabindex="0"><table class="data"><caption class="sr-only">Fits for each pair of sensors</caption><thead><tr><th scope="col">Pair (upper → lower)</th><th scope="col">Months</th><th scope="col">Hours</th><th scope="col">Damping distance √τ (80%)</th><th scope="col">Fit R², this way / reversed</th><th scope="col">Used</th></tr></thead><tbody>${pairRows || `<tr><td colspan="6">No pair has 10 days in a row both thawed or both frozen yet.</td></tr>`}</tbody></table></div>
    <p class="note">${esc(here)}${esc(netLine)} Sources: Horton et al. (1983) for the damping-and-delay method; Farouki (1981, CRREL Monograph 81-1) for soil heat diffusivity.</p></details>`;
  if (sd.status !== "checked") {
    box.innerHTML = `<p class="dc-lead">${esc(sd.summary)}</p>${how}`;
    return;
  }
  const rows = sd.sensors
    .map((s) => {
      const L = depthLine(s);
      const lv = VERDICT_LEVEL[s.verdict] || "info";
      return `<tr><th scope="row"><i class="sw" style="background:${DEPTH_COLOURS[s.label_cm] || "#9aa6b8"}" aria-hidden="true"></i>${s.label_cm} cm</th><td>${esc(L.est)}</td><td>${s.p_label_right == null ? "–" : chance(s.p_label_right)}</td><td><span class="lv lv-${lv}">${esc(L.word[0].toUpperCase() + L.word.slice(1))}</span></td></tr>`;
    })
    .join("");
  box.innerHTML = `<p class="dc-lead"><b>${esc(sd.summary)}</b></p>
    <figure class="dc-box">${depthCore(sd, { width: figW, height: figW < 480 ? 280 : 300 })}<figcaption>${esc(depthCaption(sd))}</figcaption></figure>
    <div class="tablewrap" tabindex="0"><table class="data depths"><caption class="sr-only">Labelled depth and depth from heat flow of each soil sensor</caption>
      <thead><tr><th scope="col">Label</th><th scope="col">From heat flow (80% range)</th><th scope="col">Label right (±4 cm)</th><th scope="col">Check</th></tr></thead>
      <tbody>${rows}</tbody></table></div>
    <p class="note">${esc(here)}</p>${how}`;
  const bad = sd.sensors.filter((x) => ["swapped", "shallower", "deeper", "surface"].includes(x.verdict));
  if (bad.length) brief("depths", { level: "watch", text: sd.summary, href: "#depths" });
}

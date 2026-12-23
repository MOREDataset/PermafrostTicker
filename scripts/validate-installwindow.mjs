// Check of the install-window model (worker/thawwindow.js) against the station records, written to
// web/public/data/installwindow_validation.json for the site report.
//
// Usage: node scripts/validate-installwindow.mjs <snapshot folder>   (the data-snapshot branch's snap/)
//
// What can be checked so far. The stations were installed in August to October 2026, so no record yet
// holds a whole thaw season: the date of deepest thaw cannot be checked until autumn 2027. What can be
// checked is (1) whether the model had the ground thawed below 50 cm on the installation day, where all
// four sensors read above 0 °C, and (2) the autumn end of the window: when each depth cooled into the
// zero curtain (≤ 0.5 °C) and when it froze hard (below −0.5 °C for 7 days running). Each station is
// run with the prior pooled from the OTHER stations (leave one out), as for a place with no station.
import fs from "fs";
import path from "path";
import { hindcast, networkPrior, learnedFrom, NOT_REPRESENTATIVE, simulate, summarise } from "../worker/thawwindow.js";

const S = process.argv[2];
if (!S) throw new Error("give the snapshot folder (snap/ of the data-snapshot branch)");
const read = (f) => JSON.parse(fs.readFileSync(path.join(S, f)));
const dec = read("live/decisions.json");
const SWAP = { DYTF20: { soil_0: 15, soil_15: 0 } }; // heat-flow check (worker/depth.js): labels 0 and 15 cm swapped
const run7 = (dates, v, test) => {
  for (let i = 0; i + 6 < v.length; i++) {
    let ok = true;
    for (let j = i; j < i + 7; j++) if (v[j] == null || !test(v[j])) { ok = false; break; }
    if (ok) return dates[i];
  }
  return null;
};
const first = (dates, v, test) => dates[v.findIndex((x) => x != null && test(x))] ?? null;
const days = (a, b) => (a && b ? Math.round((Date.parse(b) - Date.parse(a)) / 864e5) : null);
const median = (a) => {
  const s = a.filter((v) => v != null).sort((x, y) => x - y);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null;
};

const autumn = [];
const thawDay = [];
for (const id of ["DYTF20", "DBSF10", "DBSF27", "DBNF23"]) {
  const e = read(`live/${id}_era5.json`);
  const rec = read(`live/${id}_record.json`);
  const D = rec.daily;
  const prior = networkPrior(learnedFrom(dec.stations, [id]), e.lat);
  const from = D.date[Math.min(5, D.date.length - 1)]; // skip the first days: backfilled soil is still warm
  const to = [e.time.at(-1), D.date.at(-1)].sort()[0];
  const hc = hindcast(e, { lat: e.lat, prior, spin_from: "2024-01-01", from: "2026-06-01", to, depths_cm: [0, 15, 30, 50] });
  const at = new Map(hc.date.map((d, i) => [d, i]));
  // (1) thaw on the third day of record, where the sensors say every depth to 50 cm was above 0 °C
  if (D.soil_50) {
    const k = 3;
    const obs = [0, 15, 30, 50].map((d) => D[`soil_${d}`]?.mean?.[k] ?? null);
    thawDay.push({ station: id, date: D.date[k], observed_c: obs, observed: obs.every((v) => v > 0) ? "thawed below 50 cm" : "not all thawed", model_thaw_cm: Math.round(hc.thaw[at.get(D.date[k])]) });
  }
  // (2) autumn transitions per sensor
  for (const k of Object.keys(D).filter((x) => /^soil_\d+$/.test(x))) {
    const depth = SWAP[id]?.[k] ?? Number(k.split("_")[1]);
    const i0 = D.date.indexOf(from);
    const i1 = D.date.indexOf(to);
    const od = D.date.slice(i0, i1 + 1);
    const ov = D[k].mean.slice(i0, i1 + 1);
    if (ov.every((v) => v == null)) continue;
    const mv = od.map((d) => (at.has(d) ? hc.T[depth][at.get(d)] : null));
    const oC = first(od, ov, (v) => v <= 0.5);
    const mC = first(od, mv, (v) => v <= 0.5);
    const oF = run7(od, ov, (v) => v < -0.5);
    const mF = run7(od, mv, (v) => v < -0.5);
    if (oC === od[0]) continue; // already in the zero curtain when the comparison starts: nothing to time
    autumn.push({ station: id, depth_cm: depth, observed_curtain: oC, model_curtain: mC, curtain_error_days: days(oC, mC), observed_hard_frozen: oF, model_hard_frozen: mF, frozen_error_days: oF ? days(oF, mF) : null });
  }
}
// (3) Twin experiment for the probe update: a column the ensemble has never seen (other seed) plays the
// true ground; one thaw-probe reading on 1 August of a past season (true thaw + 5 cm noise) reweights the
// ensemble. Scored on the true column's deepest thaw over all seasons and its date: error of the median
// and whether the 10–90% range holds it, before and after the reading.
const twin = [];
for (const id of ["DYTF20", "DBSF10", "DBNF23"]) {
  const e = read(`live/${id}_era5.json`);
  const prior = networkPrior(learnedFrom(dec.stations, [id]), e.lat);
  const sim = simulate(e, { lat: e.lat, prior, members: 48, seed: 7 });
  const truths = simulate(e, { lat: e.lat, prior, members: 12, seed: 99 });
  let k = 0;
  for (const tc of truths.cols.keys()) {
    const tr = truths.runs.filter((s) => s.col === tc);
    const altT = tr.map((s) => Math.max(...s.thaw));
    const trueAlt = median(altT);
    const year = tr.at(-2 - (k++ % 5)).year; // a probe in one of the last few seasons
    const si = sim.seasonDates.indexOf("08-01");
    const probeCm = tr.find((s) => s.year === year).thaw[si] + 5 * Math.sin(17 * (k + tc)); // deterministic noise within ±5 cm
    const before = summarise(sim, { depth_cm: 50 });
    const after = summarise(sim, { depth_cm: 50, probes: [{ date: `${year}-08-01`, cm: probeCm, sd: 5 }] });
    const score = (r) => ({ err: Math.abs(r.max_thaw_cm.p50 - trueAlt), width: r.max_thaw_cm.p90 - r.max_thaw_cm.p10 });
    twin.push({ station: id, truth_alt_cm: Math.round(trueAlt), before: score(before), after: score(after), ess: after.probes.effective_columns });
  }
}
const surf = autumn.filter((a) => a.depth_cm === 0 && a.frozen_error_days != null && a.station !== "DBSF27");
const out = {
  model: "installwindow-1",
  computed: new Date().toISOString(),
  data_until: dec.computed || null,
  method:
    "Each station run as if it were a new place: soil properties pooled from the other stations' ground models (leave one out), daily ERA5 air temperature and snowfall, spun up from January 2024, compared with the station's daily mean soil temperatures. Stations left out: " +
    Object.entries(NOT_REPRESENTATIVE).map(([k, v]) => `${k} (${v})`).join(", ") + ".",
  thaw_on_install_day: thawDay,
  autumn,
  summary: {
    curtain_median_abs_error_days: median(autumn.filter((a) => a.depth_cm < 50 && a.curtain_error_days != null).map((a) => Math.abs(a.curtain_error_days))),
    surface_hard_freeze_median_error_days: median(surf.map((a) => a.frozen_error_days)),
    surface_hard_freeze_events: surf.length,
  },
  probe_twin: {
    method: "Perfect-model twin experiment (the true soil is drawn from the same model, so real-world gains will be smaller): 12 unseen columns per station (DYTF20, DBSF10, DBNF23) as the true ground; one probe reading on 1 August (±5 cm); 48-column ensemble reweighted.",
    cases: twin.length,
    median_error_before_cm: Math.round(median(twin.map((t) => t.before.err))),
    median_error_after_cm: Math.round(median(twin.map((t) => t.after.err))),
    median_width_before_cm: Math.round(median(twin.map((t) => t.before.width))),
    median_width_after_cm: Math.round(median(twin.map((t) => t.after.width))),
    median_effective_columns: Math.round(median(twin.map((t) => t.ess))),
  },
  not_checkable_yet: "The date of deepest thaw: no station record holds a whole thaw season until autumn 2027.",
};
const file = new URL("../web/public/data/installwindow_validation.json", import.meta.url);
fs.writeFileSync(file, JSON.stringify(out, null, 1) + "\n");
console.log(JSON.stringify(out.summary), "\n", thawDay.map((t) => `${t.station} ${t.date}: ${t.observed}, model ${t.model_thaw_cm} cm`).join("\n "));
console.table(autumn);
console.log(JSON.stringify(out.probe_twin));

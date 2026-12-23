// Test the install-window ground model against 31 years of measured thaw depth at the Toolik
// CALM grid (U12A, 1 km x 1 km, ~100 probe nodes, 1995-2025), a few km from DBNF22 and DBNF23.
//
//   node scripts/validate-toolik.mjs <snap folder>
//
// Inputs: data/calm/toolik_u12a_grid_means.csv (grid mean of each survey date, made from the CALM
// workbook U12A_alt_1995_2025.xlsx), the ERA5 series of the Toolik cell (live/DBNF22_era5.json: air
// temperature and snowfall only, not the station's soil) and the network prior from decisions.json.
// Writes web/public/data/toolik_validation.json.
//
// What it checks:
//  1. The model as the site runs it anywhere (network prior, no local data): bias, error, 10-90% cover.
//  2. Leave-one-year-out calibration: the columns are weighted by how well they match the survey
//     dates of the other 30 years, then year Y is predicted. Benchmarks: the other years' mean
//     (climatology), and a Stefan fit (thaw = a * sqrt(thawing degree-days)) fitted the same way.
//  3. How much the model says thaw still deepens after the mid-August survey, and when it peaks.
import fs from "fs";
import path from "path";
import { networkPrior, learnedFrom, simulate, ERROR_CM } from "../worker/thawwindow.js";

const S = process.argv[2];
if (!S) throw new Error("usage: node scripts/validate-toolik.mjs <snap folder>");
const read = (f) => JSON.parse(fs.readFileSync(path.join(S, f)));
const dec = read("live/decisions.json");
const era5 = read("live/DBNF22_era5.json");
const LAT = 68.627;
const MODEL_SD = 10; // cm, set before looking at the result (same value as the site's probe update)
const MEMBERS = 96;

const calm = fs
  .readFileSync("data/calm/toolik_u12a_grid_means.csv", "utf8")
  .trim()
  .split("\n")
  .slice(1)
  .map((l) => {
    const [date, n, mean, sd] = l.split(",");
    return { date, year: Number(date.slice(0, 4)), n: Number(n), cm: Number(mean), se: Number(sd) / Math.sqrt(Number(n)) };
  });
const spread = fs.readFileSync("data/calm/toolik_u12a_grid_means.csv", "utf8").trim().split("\n").slice(1).map((l) => l.split(",")).filter((f) => f[0].slice(5) >= "08-01").map((f) => Number(f[5]) - Number(f[4]));
const years = [...new Set(calm.map((c) => c.year))];
// the season's last survey (mid-August in every year but 1997, whose last survey was 14 July)
const endSurvey = years.map((y) => calm.filter((c) => c.year === y).at(-1)).filter((c) => c.date.slice(5) >= "08-01");

const prior = networkPrior(learnedFrom(dec.stations), LAT);
const t0 = Date.now();
const sim = simulate(era5, { prior, lat: LAT, members: MEMBERS, years: Number(era5.time.at(-1).slice(0, 4)) - 1995 + 1 }) // back to 1995 whatever the record's last year;
if (sim.skipped) throw new Error(sim.skipped);
console.error(`simulated ${sim.cols.length} columns, ${sim.firstYear}-${sim.lastYear}, ${Math.round((Date.now() - t0) / 1000)} s`);
const N = sim.cols.length;

const thawAt = (date) => {
  // thaw depth of every column on that date
  const si = sim.seasonDates.indexOf(date.slice(5));
  const out = new Float64Array(N);
  for (const s of sim.runs) if (s.year === Number(date.slice(0, 4))) out[s.col] = s.thaw[si];
  return out;
};
for (const c of calm) c.model = thawAt(c.date);

const wq = (v, w, p) => {
  const o = Array.from(v, (x, i) => [x, w[i]]).sort((a, b) => a[0] - b[0]);
  let acc = 0;
  for (const [x, wi] of o) if ((acc += wi) >= p) return x;
  return o.at(-1)[0];
};
const flat = new Array(N).fill(1 / N);
const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const r1 = (x) => Math.round(x * 10) / 10;

function scores(rows, pred) {
  // pred(row) -> {p50, p10, p90}
  const e = rows.map((c) => ({ c, ...pred(c) }));
  const err = e.map((x) => x.p50 - x.c.cm);
  return {
    n: rows.length,
    bias_cm: r1(err.reduce((a, b) => a + b, 0) / err.length),
    mae_cm: r1(err.reduce((a, b) => a + Math.abs(b), 0) / err.length),
    rmse_cm: r1(Math.sqrt(err.reduce((a, b) => a + b * b, 0) / err.length)),
    cover_10_90: e[0].p10 == null ? null : Math.round((100 * e.filter((x) => x.c.cm >= x.p10 && x.c.cm <= x.p90).length) / e.length),
    width_10_90_cm: e[0].p10 == null ? null : r1(median(e.map((x) => x.p90 - x.p10))),
    corr: r1(10 * corr(e.map((x) => x.p50), e.map((x) => x.c.cm))) / 10,
  };
}
function corr(a, b) {
  const ma = a.reduce((x, y) => x + y, 0) / a.length;
  const mb = b.reduce((x, y) => x + y, 0) / b.length;
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < a.length; i++) {
    sab += (a[i] - ma) * (b[i] - mb);
    saa += (a[i] - ma) ** 2;
    sbb += (b[i] - mb) ** 2;
  }
  return Math.round((100 * sab) / Math.sqrt(saa * sbb)) / 100;
}

// ---------------------------------------------------------------- 1. as run anywhere (prior only)
const band = (c, w) => ({ p10: wq(c.model, w, 0.1), p50: wq(c.model, w, 0.5), p90: wq(c.model, w, 0.9) });
// the same band with each column dressed by the model's own error (as summarise() does on the site)
const Zs = [-1.2816, -0.5244, 0, 0.5244, 1.2816];
const dressed = (c, w) => {
  const v = [], ww = [];
  for (let j = 0; j < N; j++) for (const z of Zs) { v.push(c.model[j] + z * ERROR_CM); ww.push(w[j] / Zs.length); }
  return { p10: wq(v, ww, 0.1), p50: wq(c.model, w, 0.5), p90: wq(v, ww, 0.9) };
};
const priorAll = scores(calm, (c) => dressed(c, flat));
const priorEnd = scores(endSurvey, (c) => dressed(c, flat));

// ---------------------------------------------------------------- 2. leave one year out
function weightsFrom(rows) {
  const lw = new Float64Array(N);
  for (const c of rows) {
    const sd = Math.hypot(c.se, MODEL_SD);
    for (let j = 0; j < N; j++) lw[j] += -0.5 * ((c.model[j] - c.cm) / sd) ** 2;
  }
  const m = Math.max(...lw);
  const w = Array.from(lw, (v) => Math.exp(v - m));
  const t = w.reduce((a, b) => a + b, 0);
  return w.map((v) => v / t);
}
// thawing degree-days of air since 1 April, to each date (Stefan benchmark)
const tdd = new Map();
{
  let acc = 0;
  era5.time.forEach((d, i) => {
    if (d.slice(5) === "04-01") acc = 0;
    acc += Math.max(0, era5.t[i] ?? 0);
    tdd.set(d, acc);
  });
}
const ess = [];
const loyo = { cal: [], dressed: [], clim: [], stefan: [] };
const calW = new Map();
for (const y of years) {
  const train = calm.filter((c) => c.year !== y);
  const w = weightsFrom(train);
  calW.set(y, w);
  ess.push(1 / w.reduce((a, b) => a + b * b, 0));
  // Stefan: cm = a * sqrt(TDD), least squares through the origin on the training dates
  const x = train.map((c) => Math.sqrt(tdd.get(c.date)));
  const a = train.reduce((s, c, i) => s + c.cm * x[i], 0) / x.reduce((s, v) => s + v * v, 0);
  for (const c of calm.filter((c) => c.year === y)) {
    loyo.cal.push({ c, ...band(c, w) });
    loyo.dressed.push({ c, ...dressed(c, w) });
    loyo.stefan.push({ c, p50: a * Math.sqrt(tdd.get(c.date)) });
    // climatology: other years' surveys within 5 days of the same calendar date
    const doy = (d) => Date.parse(`2001-${d.slice(5)}`);
    const near = train.filter((t) => Math.abs(doy(t.date) - doy(c.date)) <= 5 * 864e5);
    if (near.length >= 3) loyo.clim.push({ c, p50: near.reduce((s, t) => s + t.cm, 0) / near.length });
  }
}
const sc = (list, rows) => {
  const want = new Set(rows.map((r) => r.date));
  const l = list.filter((e) => want.has(e.c.date));
  return scores(l.map((e) => e.c), (c) => l.find((e) => e.c === c));
};
const end = endSurvey;
const early = calm.filter((c) => c.date.slice(5) < "08-01");

// ---------------------------------------------------------------- 3. after the survey: peak date and depth
const afterSurvey = [];
for (const y of years) {
  const w = calW.get(y);
  const last = end.find((c) => c.year === y);
  if (!last) continue;
  const si = sim.seasonDates.indexOf(last.date.slice(5));
  const peaks = [];
  const gains = [];
  const ww = [];
  for (const s of sim.runs.filter((s) => s.year === y)) {
    let max = 0, imax = 0;
    for (let i = 0; i < s.days; i++) if (s.thaw[i] > max) [max, imax] = [s.thaw[i], i];
    // the date the column first comes within 2 cm of its deepest (the site's "best day" rule)
    let ibest = imax;
    for (let i = 0; i <= imax; i++) if (s.thaw[i] >= max - 2) { ibest = i; break; }
    peaks.push(ibest);
    gains.push(max - s.thaw[si]);
    ww.push(w[s.col]);
  }
  afterSurvey.push({ year: y, survey: last.date, peak_day: Math.round(wq(peaks, ww, 0.5)), gain_cm: wq(gains, ww, 0.5) });
}
const md = (i) => sim.seasonDates[i];
const peakDays = afterSurvey.map((a) => a.peak_day).sort((a, b) => a - b);

const out = {
  site: "Toolik CALM grid U12A (68.63 N, 149.60 W), 1 km x 1 km, about 100 probe nodes",
  source: "CALM program, U12A_alt_1995_2025.xlsx (grid mean of numeric nodes per survey date; 'g' and 'w' nodes left out)",
  era5_cell: { lat: era5.lat, lon: era5.lon, elevation_m: era5.elevation },
  surveys: calm.length,
  seasons: years.length,
  members: N,
  prior: prior.source,
  model_sd_cm: MODEL_SD,
  observed: {
    end_of_season_mean_cm: r1(end.reduce((a, c) => a + c.cm, 0) / end.length),
    spread_across_grid_10_90_cm_median: r1(median(spread)),
    end_of_season_sd_between_years_cm: r1(Math.sqrt(end.reduce((a, c, _, A) => a + (c.cm - A.reduce((s, x) => s + x.cm, 0) / A.length) ** 2, 0) / (end.length - 1))),
  },
  as_run_anywhere: { end_of_season: priorEnd, all_surveys: priorAll },
  leave_one_year_out: {
    note: "each year predicted from the other 30 years only",
    calibrated_model: { end_of_season: sc(loyo.cal, end), early_season: sc(loyo.cal, early), all_surveys: sc(loyo.cal, calm), effective_columns_median: r1(median(ess)) },
    calibrated_with_model_error: { error_cm: ERROR_CM, end_of_season: sc(loyo.dressed, end), all_surveys: sc(loyo.dressed, calm) },
    climatology: { end_of_season: sc(loyo.clim, end), early_season: sc(loyo.clim, early.filter((c) => loyo.clim.some((e) => e.c === c))) },
    stefan_sqrt_tdd: { end_of_season: sc(loyo.stefan, end), early_season: sc(loyo.stefan, early), all_surveys: sc(loyo.stefan, calm) },
  },
  after_survey: {
    note: "calibrated model (leave one year out): thaw still to come after the mid-August survey, and the day thaw first comes within 2 cm of the season's deepest",
    gain_after_survey_cm_median: r1(median(afterSurvey.map((a) => a.gain_cm))),
    best_day_median: md(peakDays[Math.floor(peakDays.length / 2)]),
    best_day_10_90: [md(peakDays[Math.floor(0.1 * peakDays.length)]), md(peakDays[Math.floor(0.9 * peakDays.length)])],
    by_year: afterSurvey.map((a) => ({ year: a.year, survey: a.survey, best_day: md(a.peak_day), gain_cm: r1(a.gain_cm) })),
  },
  by_survey: calm.map((c) => {
    const lc = loyo.cal.find((e) => e.c === c);
    const ld = loyo.dressed.find((e) => e.c === c);
    const an = dressed(c, flat);
    return { date: c.date, observed_cm: c.cm, anywhere_cm: r1(an.p50), anywhere_10_90: [r1(an.p10), r1(an.p90)], calibrated_cm: r1(lc.p50), calibrated_10_90: [r1(ld.p10), r1(ld.p90)] };
  }),
};
fs.writeFileSync("web/public/data/toolik_validation.json", JSON.stringify(out, null, 1));
const { by_survey, ...head } = out;
head.after_survey = { ...head.after_survey, by_year: undefined };
console.log(JSON.stringify(head, null, 1));

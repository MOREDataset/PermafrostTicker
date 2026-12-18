// Decision-support tools computed by the hourly GitHub Actions job from each station's record:
//   * a learned ground-temperature forecast for every soil sensor (statistical learning),
//   * a winter ground-access indicator after the Alaska DNR tundra-opening criteria,
//   * a battery outlook (robust trend and days to thresholds, with the return of the Sun),
//   * automated sensor checks, and a maintenance priority that combines all of the above.
// Plain JavaScript without dependencies, so the same code can run in Node and in a browser.
// Tested in tests/decide.test.js.
//
// The ground-temperature model is not a physical heat-flow model. For each sensor a ridge regression
// learns how the day-to-day change of the soil temperature follows the gap between the soil and
// exponentially weighted means of the station's own air temperature (1, 3, 7 and 15 days), with one
// extra term that lets the change slow down near 0 °C, where freezing and thawing absorb latent heat
// (the "zero curtain"). Driven by the 51 members of the ECMWF ensemble forecast of air temperature,
// with the model's own error added, it gives soil temperatures for two weeks as probabilities.

import { sunDay, polarPeriods } from "../web/src/lib/sun.js";

const DAY = 86400000;
export const TAUS = [1, 3, 7, 15]; // days
export const FEATURES = [
  "air (same day) − soil",
  "air, 3-day mean − soil",
  "air, 7-day mean − soil",
  "air, 15-day mean − soil",
  "soil, day before",
  "near 0 °C: air (same day) − soil",
  "near 0 °C: air, 3-day mean − soil",
  "near 0 °C: air, 7-day mean − soil",
  "near 0 °C: air, 15-day mean − soil",
];
export const LAMBDAS = [0.001, 0.01, 0.03, 0.1, 0.3, 1];
export const ACCESS = { soil_c: -5, depth_cm: 30, snow_cm: { foothills: 23, coastal: 15 } }; // 23 °F at 12 in; 9 in / 6 in of snow
export const BATTERY = { warn_v: 12.2, cutoff_v: 11.0 };

// ---------------------------------------------------------------- small numerics
const finite = (v) => v != null && Number.isFinite(v);
const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : null);
const median = (a) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
export function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}
const r2 = (v, d = 2) => (finite(v) ? Math.round(v * 10 ** d) / 10 ** d : null);
const addDays = (ymd, n) => new Date(Date.parse(ymd + "T00:00:00Z") + n * DAY).toISOString().slice(0, 10);

/** Seeded pseudo-random numbers (mulberry32) and standard normal draws, so runs are repeatable. */
export function rng(seed = 1) {
  let a = seed >>> 0;
  const uniform = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let spare = null;
  const normal = () => {
    if (spare != null) {
      const s = spare;
      spare = null;
      return s;
    }
    let u = 0;
    while (u === 0) u = uniform();
    const v = uniform();
    const r = Math.sqrt(-2 * Math.log(u));
    spare = r * Math.sin(2 * Math.PI * v);
    return r * Math.cos(2 * Math.PI * v);
  };
  return { uniform, normal };
}

/** Solve A x = b (small dense system) by Gaussian elimination with partial pivoting. */
export function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) throw new Error("singular system");
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k];
    x[r] = s / M[r][r];
  }
  return x;
}

/**
 * Ridge regression with an unpenalised intercept and optional sample weights. Features are
 * standardised first, so one penalty suits all of them; lambda is per unit weight (the penalty is
 * lambda·Σw·|β|² on the standardised coefficients).
 */
export function ridgeFit(X, y, lambda, weights = null) {
  const n = X.length;
  const p = X[0].length;
  const w = weights || new Array(n).fill(1);
  const W = w.reduce((s, v) => s + v, 0);
  const mu = new Array(p).fill(0);
  const sd = new Array(p).fill(0);
  X.forEach((row, i) => row.forEach((v, j) => (mu[j] += (w[i] * v) / W)));
  X.forEach((row, i) => row.forEach((v, j) => (sd[j] += (w[i] * (v - mu[j]) ** 2) / W)));
  for (let j = 0; j < p; j++) sd[j] = Math.sqrt(sd[j]) || 1;
  const ym = y.reduce((s, v, i) => s + w[i] * v, 0) / W;
  const A = Array.from({ length: p }, () => new Array(p).fill(0));
  const b = new Array(p).fill(0);
  for (let i = 0; i < n; i++) {
    const z = X[i].map((v, j) => (v - mu[j]) / sd[j]);
    for (let j = 0; j < p; j++) {
      b[j] += w[i] * z[j] * (y[i] - ym);
      for (let k = 0; k < p; k++) A[j][k] += w[i] * z[j] * z[k];
    }
  }
  for (let j = 0; j < p; j++) A[j][j] += lambda * W;
  const beta = solve(A, b);
  const coef = beta.map((v, j) => v / sd[j]);
  return { coef, intercept: ym - coef.reduce((s, c, j) => s + c * mu[j], 0), lambda };
}
export const predict = (m, x) => m.intercept + x.reduce((s, v, j) => s + v * m.coef[j], 0);

/** Theil–Sen slope with an approximate 90% interval (Sen 1968), and the matching intercept. */
export function theilSen(x, y) {
  const s = [];
  for (let i = 0; i < x.length; i++) for (let j = i + 1; j < x.length; j++) if (x[j] !== x[i]) s.push((y[j] - y[i]) / (x[j] - x[i]));
  if (!s.length) return null;
  s.sort((a, b) => a - b);
  const slope = median(s);
  const n = x.length;
  const c = 1.645 * Math.sqrt((n * (n - 1) * (2 * n + 5)) / 18);
  const lo = Math.max(0, Math.round((s.length - c) / 2) - 1);
  const hi = Math.min(s.length - 1, Math.round((s.length + c) / 2));
  return { slope, lo: s[lo], hi: s[hi], intercept: median(x.map((xi, i) => y[i] - slope * xi)), n };
}

// ---------------------------------------------------------------- daily series from the record
/** One value per calendar day (AKST) from the record's daily table; days without data are null. */
export function dailySeries(record) {
  const D = record?.daily;
  if (!D?.date?.length) return null;
  const first = Date.parse(D.date[0] + "T00:00:00Z");
  const n = Math.round((Date.parse(D.date.at(-1) + "T00:00:00Z") - first) / DAY) + 1;
  const dates = Array.from({ length: n }, (_, i) => new Date(first + i * DAY).toISOString().slice(0, 10));
  const at = new Map(D.date.map((d, i) => [d, i]));
  const pick = (key, stat) => dates.map((d) => (at.has(d) ? (D[key]?.[stat]?.[at.get(d)] ?? null) : null));
  const out = { dates, air: pick("air", "mean"), soil: {}, soilMin: {}, soilMax: {}, depths: [] };
  for (const v of record.variables || []) {
    if (v.depth_cm == null || !D[v.key]) continue;
    out.depths.push(v.depth_cm);
    out.soil[v.depth_cm] = pick(v.key, "mean");
    out.soilMin[v.depth_cm] = pick(v.key, "min");
    out.soilMax[v.depth_cm] = pick(v.key, "max");
  }
  return out;
}

/** Exponentially weighted mean with a time constant of `tau` days; a missing day keeps the last value. */
export function ewma(x, tau) {
  const a = 1 / tau;
  let e = null;
  return x.map((v) => {
    if (finite(v)) e = e == null ? v : e + a * (v - e);
    return e;
  });
}

const zeroCurtain = (s) => Math.exp(-((s / 0.6) ** 2));
function featureRow(E, sPrev, use) {
  const g = E.map((e) => e - sPrev);
  const w = zeroCurtain(sPrev);
  const all = [...g, sPrev, ...g.map((v) => w * v)];
  return use.map((k) => all[k]);
}

// ---------------------------------------------------------------- the soil temperature model
export const CANDIDATES = [
  { name: "full", use: [0, 1, 2, 3, 4, 5, 6, 7, 8] },
  { name: "simple", use: [2, 4] }, // the 7-day air mean and the soil's own level only
];
const HALF_LIFE_DAYS = 30; // recent days count more: the soil's coupling to the air changes as snow builds up

/** Training rows for one sensor: features at day t from air up to t and soil at t-1; target soil(t) - soil(t-1). */
function trainingRows(series, depth, use, upTo = Infinity) {
  const S = series.soil[depth];
  const E = TAUS.map((tau) => ewma(series.air, tau));
  const X = [];
  const y = [];
  const days = [];
  const burn = 7;
  for (let t = burn; t < Math.min(series.dates.length, upTo); t++) {
    if (!finite(series.air[t]) || !finite(S[t]) || !finite(S[t - 1])) continue;
    X.push(featureRow(E.map((e) => e[t]), S[t - 1], use));
    y.push(S[t] - S[t - 1]);
    days.push(t);
  }
  const last = days.at(-1);
  const weights = days.map((t) => 0.5 ** ((last - t) / HALF_LIFE_DAYS));
  return { X, y, days, weights };
}

/**
 * With the air held constant the learned update is ds = c·(E - s) + d·s + b. The soil must follow
 * the air (coupling c >= 0) and settle towards a fixed point without overshooting: the rate
 * r = c - d must lie between 0 and 2. Near 0 °C (the zero curtain) it may slow down to about zero.
 */
export function responseRates(m) {
  let coupling = 0;
  let self = 0;
  let zc = 0;
  m.use.forEach((k, j) => {
    if (k < 4) coupling += m.coef[j];
    else if (k === 4) self += m.coef[j];
    else zc += m.coef[j];
  });
  return { coupling, far: coupling - self, near: coupling - self + zc, nearCoupling: coupling + zc };
}
function stable(m) {
  const r = responseRates(m);
  return r.far > 0 && r.far < 1.6 && r.near > -0.02 && r.near < 1.6 && r.coupling > -0.01 && r.nearCoupling > -0.05;
}

/**
 * Fit one feature set for one sensor with time-decaying weights (half-life 30 days). Lambda is chosen
 * on the latest 30% of the rows (one-day-ahead error), then the model is refitted on all rows.
 */
export function fitSoilModel(series, depth, { upTo = Infinity, minRows = 21, use = CANDIDATES[0].use } = {}) {
  const { X, y, days, weights } = trainingRows(series, depth, use, upTo);
  if (X.length < minRows) return { ok: false, reason: `only ${X.length} usable days (need ${minRows})`, n_train: X.length };
  const cut = Math.floor(X.length * 0.7);
  let best = null;
  for (const lambda of LAMBDAS) {
    try {
      const m = ridgeFit(X.slice(0, cut), y.slice(0, cut), lambda, weights.slice(0, cut));
      const err = Math.sqrt(mean(X.slice(cut).map((x, i) => (predict(m, x) - y[cut + i]) ** 2)));
      if (!best || err < best.err) best = { lambda, err };
    } catch {
      /* singular for this lambda: try the next */
    }
  }
  if (!best) return { ok: false, reason: "no solvable fit", n_train: X.length };
  const m = { ...ridgeFit(X, y, best.lambda, weights), use };
  if (!stable(m)) return { ok: false, reason: "the fitted response was not physically stable", n_train: X.length };
  // error of the latest 30 days, which is what the forecast inherits
  const k = Math.max(0, X.length - 30);
  const resid = X.slice(k).map((x, i) => y[k + i] - predict(m, x));
  const p = use.length + 1;
  const sigma = Math.max(0.01, Math.sqrt(resid.reduce((s, r) => s + r * r, 0) / Math.max(1, resid.length - Math.min(p, resid.length - 1))));
  const r = responseRates(m);
  return {
    ok: true,
    depth_cm: depth,
    use,
    features: use.map((i) => FEATURES[i]),
    coef: m.coef,
    intercept: m.intercept,
    lambda: best.lambda,
    validation_rmse_c: best.err,
    sigma_c: sigma,
    n_train: X.length,
    first_day: series.dates[days[0]],
    last_day: series.dates[days.at(-1)],
    rates: { far: r2(r.far, 3), near: r2(r.near, 3), coupling: r2(r.coupling, 3) },
  };
}

/** One step of the learned update: E holds the air means for the new day, s the soil of the day before. */
function step(model, E, s) {
  const x = featureRow(E, s, model.use);
  return Math.max(-50, Math.min(30, s + predict(model, x)));
}
const nextE = (E, air) => E.map((e, k) => e + (air - e) / TAUS[k]);
export { step as modelStep };

/**
 * Hindcast skill: refit on the record before the last `window` days, then forecast 1-7 days ahead
 * from every day in the window with the OBSERVED air (a perfect air forecast), against persistence
 * (tomorrow = today). `score` is the mean absolute error over all leads.
 */
export function hindcast(series, depth, { use = CANDIDATES[0].use, window = 21, report = [1, 3, 7] } = {}) {
  const n = series.dates.length;
  const start = n - window;
  if (start < 30) return null;
  const model = fitSoilModel(series, depth, { upTo: start, use });
  if (!model.ok) return null;
  const S = series.soil[depth];
  const E = TAUS.map((tau) => ewma(series.air, tau));
  const maxLead = 7;
  const errM = Array.from({ length: maxLead + 1 }, () => []);
  const errP = Array.from({ length: maxLead + 1 }, () => []);
  for (let t0 = start - 1; t0 < n - 1; t0++) {
    if (!finite(S[t0])) continue;
    let s = S[t0];
    let e = E.map((x) => x[t0]);
    for (let L = 1; L <= maxLead && t0 + L < n; L++) {
      const a = series.air[t0 + L];
      if (!finite(a)) break;
      e = nextE(e, a);
      s = step(model, e, s);
      if (finite(S[t0 + L])) {
        errM[L].push(Math.abs(s - S[t0 + L]));
        errP[L].push(Math.abs(S[t0] - S[t0 + L]));
      }
    }
  }
  const leadsWith = [];
  for (let L = 1; L <= maxLead; L++) if (errM[L].length) leadsWith.push(L);
  if (!leadsWith.length) return null;
  const rows = report.map((L) => {
    const mae = mean(errM[L]);
    const per = mean(errP[L]);
    return { lead_days: L, n: errM[L].length, mae_c: r2(mae, 3), persistence_mae_c: r2(per, 3), skill: mae != null && per > 0.02 ? r2(1 - mae / per, 2) : null };
  });
  return {
    window_days: window,
    trained_to: series.dates[start - 1],
    rows,
    score: r2(mean(leadsWith.map((L) => mean(errM[L]))), 4),
    persistence_score: r2(mean(leadsWith.map((L) => mean(errP[L]))), 4),
  };
}

/**
 * Choose between the candidate feature sets by hindcast error, then refit the winner on the whole
 * record. `beats_persistence` says whether it did better than "tomorrow = today" in the hindcast.
 */
export function selectSoilModel(series, depth) {
  const tried = CANDIDATES.map((c) => ({ name: c.name, fit: fitSoilModel(series, depth, { use: c.use }), hc: hindcast(series, depth, { use: c.use }) }));
  const ok = tried.filter((t) => t.fit.ok);
  const candidates = tried.map((t) => ({ name: t.name, ok: t.fit.ok, reason: t.fit.ok ? null : t.fit.reason, hindcast_mae_c: t.hc?.score ?? null }));
  if (!ok.length) return { ok: false, reason: tried.map((t) => `${t.name}: ${t.fit.reason}`).join("; "), candidates };
  const scored = ok.filter((t) => t.hc).sort((a, b) => a.hc.score - b.hc.score);
  const best = scored[0] || ok[0];
  return {
    ...best.fit,
    name: best.name,
    hindcast: best.hc,
    beats_persistence: best.hc ? best.hc.score < best.hc.persistence_score : null,
    candidates,
  };
}

const forecastDays = (start, horizon) => Array.from({ length: horizon }, (_, k) => addDays(start, k + 1));
function lastSoil(series, depth) {
  const S = series.soil[depth];
  for (let t = S.length - 1; t >= 0; t--) if (finite(S[t])) return t;
  return -1;
}

/**
 * The zero curtain at the end of the record: the latest run of daily means within ±0.5 °C of 0 °C,
 * at least 3 days long (the same rule as the site's zero-curtain spells). The soil is held there
 * while its water freezes or thaws, so recent day-to-day changes say nothing about when it ends.
 */
export function curtainAtEnd(series, depth, { tol = 0.5, minDays = 3 } = {}) {
  const S = series?.soil?.[depth];
  if (!S) return null;
  const T = lastSoil(series, depth);
  if (T < 0) return null;
  let n = 0;
  for (let t = T; t >= 0 && finite(S[t]) && Math.abs(S[t]) <= tol; t--) n++;
  return n >= minDays ? { days: n, since: series.dates[T - n + 1], to: series.dates[T], tol_c: tol } : null;
}
/**
 * Calibrate the spread of an outlook: move every trajectory away from (scale > 1) or towards
 * (scale < 1) the day's median. The scale comes from how often past outlooks' 80% ranges held the
 * observed value (worker/learn.js); 1 leaves the outlook as the model made it.
 */
export function scaleSpread(paths, scale = 1) {
  if (!(scale > 0) || scale === 1 || !paths.length) return paths;
  const days = paths[0].length;
  const med = Array.from({ length: days }, (_, i) => quantile(paths.map((p) => p[i]).sort((a, b) => a - b), 0.5));
  return paths.map((p) => p.map((v, i) => med[i] + scale * (v - med[i])));
}
function summarise(paths, dates, thresholds) {
  return dates.map((date, i) => {
    const v = paths.map((p) => p[i]).sort((a, b) => a - b);
    const row = { date, p10: r2(quantile(v, 0.1)), p50: r2(quantile(v, 0.5)), p90: r2(quantile(v, 0.9)) };
    for (const th of thresholds) {
      row[`p_le_${th}`] = r2(v.filter((x) => x <= th).length / v.length, 3);
      // probability of having been at or below the threshold on any day up to this one
      row[`p_reach_le_${th}`] = r2(paths.filter((p) => p.slice(0, i + 1).some((x) => x <= th)).length / paths.length, 3);
    }
    row.p_gt_0 = r2(v.filter((x) => x > 0).length / v.length, 3);
    return row;
  });
}

/**
 * Probabilistic forecast for one sensor from the learned model.
 * @param {object} series  from dailySeries
 * @param {object} model   from selectSoilModel or fitSoilModel (ok)
 * @param {{dates:string[], members:number[][]}} ens  daily air temperature per member on the station's scale
 */
export function soilForecast(series, depth, model, ens, { horizon = 14, draws = 4, seed = 7, thresholds = [-5, 0], scale = 1 } = {}) {
  const S = series.soil[depth];
  const T = lastSoil(series, depth);
  if (T < 0) return null;
  const E0 = TAUS.map((tau) => ewma(series.air, tau)[T]);
  if (E0.some((e) => !finite(e))) return null;
  const start = series.dates[T];
  // the days to forecast: after the last soil value, as far as the ensemble reaches
  const days = [];
  for (const d of forecastDays(start, horizon)) {
    const k = series.dates.indexOf(d);
    const obs = k >= 0 && finite(series.air[k]) ? series.air[k] : null;
    const ei = ens.dates.indexOf(d);
    const memberVals = ei >= 0 ? ens.members.map((m) => m[ei]) : null;
    if (obs == null && (!memberVals || memberVals.some((v) => !finite(v)))) break;
    days.push({ date: d, obs, memberVals });
  }
  if (!days.length) return null;
  const R = rng(seed + depth);
  const paths = [];
  for (let m = 0; m < ens.members.length; m++) {
    for (let k = 0; k < draws; k++) {
      let e = [...E0];
      let s = S[T];
      const path = [];
      for (const d of days) {
        e = nextE(e, d.obs ?? d.memberVals[m]);
        s = step(model, e, s) + model.sigma_c * R.normal();
        path.push(s);
      }
      paths.push(path);
    }
  }
  return {
    method: "learned model driven by the ensemble air-temperature forecast",
    depth_cm: depth,
    from: start,
    last_obs_c: S[T],
    trajectories: paths.length,
    spread_scale: r2(scale, 2),
    days: summarise(scaleSpread(paths, scale), days.map((d) => d.date), thresholds),
  };
}

/**
 * Fallback when the learned model is not better than persistence, or there is no air forecast:
 * today's value carried forward with the day-to-day changes of the latest 30 days, resampled in
 * blocks so that runs of cooling or warming days stay together.
 */
export function persistenceForecast(series, depth, { horizon = 14, n = 204, seed = 7, thresholds = [-5, 0], scale = 1 } = {}) {
  const S = series.soil[depth];
  const T = lastSoil(series, depth);
  if (T < 0) return null;
  const lo = Math.max(1, T - 30);
  const changes = [];
  for (let t = lo; t <= T; t++) changes.push(finite(S[t]) && finite(S[t - 1]) ? S[t] - S[t - 1] : null);
  const usable = changes.filter(finite);
  if (usable.length < 10) return null;
  const R = rng(seed + depth + 1000);
  const paths = [];
  for (let i = 0; i < n; i++) {
    let s = S[T];
    let j = Math.floor(R.uniform() * changes.length);
    const path = [];
    for (let k = 0; k < horizon; k++) {
      if (j >= changes.length || k % 5 === 0) j = Math.floor(R.uniform() * changes.length); // blocks of 5 days
      const c = changes[j++];
      s += finite(c) ? c : usable[Math.floor(R.uniform() * usable.length)];
      path.push(s);
    }
    paths.push(path);
  }
  const start = series.dates[T];
  return {
    method: "persistence with the day-to-day changes of the latest 30 days",
    depth_cm: depth,
    from: start,
    last_obs_c: S[T],
    trajectories: n,
    spread_scale: r2(scale, 2),
    days: summarise(scaleSpread(paths, scale), forecastDays(start, horizon), thresholds),
  };
}

// ---------------------------------------------------------------- forecast input
/** Ensemble members (control first) from an Open-Meteo ensemble response with daily temperature_2m_mean. */
export function ensembleMembers(j) {
  const d = j?.daily;
  if (!d?.time) return null;
  const keys = Object.keys(d).filter((k) => /^temperature_2m_mean(_member\d+)?$/.test(k)).sort();
  if (!keys.length) return null;
  return { dates: d.time, members: keys.map((k) => d[k]) };
}

/**
 * Put the ensemble on the station's scale: the mean difference station minus ensemble mean over the
 * days both have (up to 10), shrunk towards zero when there are few days.
 */
export function biasCorrect(ens, series) {
  const diffs = [];
  ens.dates.forEach((d, i) => {
    const t = series.dates.indexOf(d);
    if (t < 0 || !finite(series.air[t])) return;
    const vals = ens.members.map((m) => m[i]).filter(finite);
    if (vals.length) diffs.push(series.air[t] - mean(vals));
  });
  const recent = diffs.slice(-10);
  const n = recent.length;
  const bias = n ? (mean(recent) * n) / (n + 3) : 0;
  return {
    bias_c: r2(bias),
    overlap_days: n,
    ens: { dates: ens.dates, members: ens.members.map((m) => m.map((v) => (finite(v) ? v + bias : null))) },
  };
}

// ---------------------------------------------------------------- winter ground access
/**
 * Indicator after the Alaska DNR North Slope tundra-opening criteria: soil at 30 cm (12 in) at or
 * below −5 °C (23 °F), and an average of 23 cm (9 in) of snow in the foothills, 15 cm (6 in) on the
 * coastal plain. DNR decides openings from its own stations; this is guidance only.
 */
export function accessIndicator(st, series, fc30, snowCm, zc30 = null) {
  const area = /coast/i.test(st.region || "") ? "coastal" : "foothills";
  const snowNeed = ACCESS.snow_cm[area];
  const out = { criteria: { soil_c: ACCESS.soil_c, depth_cm: ACCESS.depth_cm, snow_cm: snowNeed, area }, applies: /northern foothills|north slope|coast/i.test(st.region || "") };
  const S = series?.soil?.[ACCESS.depth_cm];
  if (!S) return { ...out, soil: { available: false } };
  let last = null;
  for (let t = S.length - 1; t >= 0; t--) if (finite(S[t])) {
    last = { date: series.dates[t], c: S[t] };
    break;
  }
  const soil = { available: !!last, latest_c: last?.c ?? null, date: last?.date ?? null, met: last ? last.c <= ACCESS.soil_c : null };
  if (zc30) soil.zero_curtain_days = zc30.days;
  // Inside the zero curtain no outlook here can time the curtain's end (the latent heat left is not
  // known), and their ranges collapse to almost nothing, so no chance of reaching the criterion is given.
  if (fc30?.days?.length && last && !soil.met && !zc30) {
    const k = `p_reach_le_${ACCESS.soil_c}`;
    const end = fc30.days.at(-1);
    soil.p_by_end = end[k];
    soil.end_date = end.date;
    const likely = fc30.days.find((d) => d[k] >= 0.5);
    soil.likely_date = likely?.date ?? null;
  }
  const snow = { model_cm: finite(snowCm) ? r2(snowCm, 0) : null, met: finite(snowCm) ? snowCm >= snowNeed : null, source: "Open-Meteo model snow depth (no snow sensor reporting)" };
  return { ...out, soil, snow, both_met: soil.met === true && snow.met === true };
}

// ---------------------------------------------------------------- battery
/** Daily minimum voltage per AKST day (hours ending in that day), from the record's battery table. */
export function dailyMinVolts(battery, minHours = 12) {
  if (!battery?.t?.length) return [];
  const by = new Map();
  battery.t.forEach((t, i) => {
    const v = battery.volts[i];
    if (!finite(v)) return;
    const day = new Date(t - 60000 - 9 * 3600000).toISOString().slice(0, 10);
    if (!by.has(day)) by.set(day, []);
    by.get(day).push(v);
  });
  return [...by.entries()].filter(([, v]) => v.length >= minHours).map(([day, v]) => ({ day, min: Math.min(...v), n: v.length }));
}

/**
 * Robust trend of the daily minimum battery voltage over the last two weeks and the days left to the
 * low-battery flag (12.2 V) and to the voltage at which a station has gone silent (11.0 V; DBSF10
 * stopped at 11.05 V on 15 Dec 2026). Cold lowers a lead-acid battery's voltage too, so this is a
 * trend, not a state-of-charge model.
 */
export function batteryOutlook(battery, { now = Date.now(), days = 14, sun = null } = {}) {
  const all = dailyMinVolts(battery);
  const recent = all.slice(-days);
  const latest = battery?.volts?.length ? battery.volts.findLast(finite) : null;
  const out = { latest_v: latest ?? null, thresholds: BATTERY, days_used: recent.length, sun };
  if (recent.length < 6) return { ...out, status: "unknown", text: "Not enough battery history for a trend." };
  const x = recent.map((r) => Date.parse(r.day + "T12:00:00Z") / DAY);
  const ts = theilSen(x, recent.map((r) => r.min));
  const today = now / DAY;
  const level = ts.intercept + ts.slope * today; // trend value now
  const until = (v, slope) => (slope < -1e-4 ? Math.max(0, (v - level) / slope) : null);
  out.slope_v_per_day = r2(ts.slope, 4);
  out.slope_ci = [r2(ts.lo, 4), r2(ts.hi, 4)];
  out.trend_now_v = r2(level, 2);
  out.window = [recent[0].day, recent.at(-1).day];
  if (ts.hi >= 0 && ts.slope > -0.005) {
    out.status = ts.slope >= 0 ? "stable or charging" : "no clear decline";
    out.days_to_warn = null;
    out.days_to_cutoff = null;
    // no decline, but the level still counts: a steady battery at 11.2 V is nearly empty
    if (level <= BATTERY.warn_v) out.to_warn = { days: 0, range: [0, 0], date: null, already: true };
    if (level <= BATTERY.cutoff_v) out.to_cutoff = { days: 0, range: [0, 0], date: null, already: true };
    return out;
  }
  out.status = "declining";
  const d = (v) => {
    const mid = until(v, ts.slope);
    const early = until(v, ts.lo);
    const late = ts.hi < -1e-4 ? until(v, ts.hi) : null;
    return { days: mid == null ? null : Math.round(mid), range: [early == null ? null : Math.round(early), late == null ? null : Math.round(late)], date: mid == null ? null : new Date(now + mid * DAY).toISOString().slice(0, 10) };
  };
  out.to_warn = level <= BATTERY.warn_v ? { days: 0, range: [0, 0], date: null, already: true } : d(BATTERY.warn_v);
  out.to_cutoff = level <= BATTERY.cutoff_v ? { days: 0, range: [0, 0], date: null, already: true } : d(BATTERY.cutoff_v);
  return out;
}

// ---------------------------------------------------------------- sensor checks
/**
 * Automated checks on the latest weeks of the record. Each check returns {level, code, text};
 * level is "warn" (look at it), "info" (context) or "ok".
 */
export function sensorChecks(record, st, { now = Date.now(), models = {} } = {}) {
  const out = [];
  const H = record?.hourly;
  if (!H) return [{ level: "warn", code: "no-record", text: "No hourly record yet." }];
  const nH = H.values.air.length;
  const lastMs = Date.parse(H.start) + (nH - 1) * H.step_ms;
  const lastWeek = (arr) => arr.slice(Math.max(0, nH - 168));

  // completeness in the last 7 days of record
  const air7 = lastWeek(H.values.air);
  const comp = air7.filter(finite).length / Math.max(1, air7.length);
  if (comp < 0.9) out.push({ level: "warn", code: "gaps", text: `Only ${Math.round(comp * 100)}% of hourly air values in the last 7 days of record.` });

  // flat lines: air values that do not change for 6 h or more
  const runs = (arr, tol) => {
    let best = 1;
    let cur = 1;
    for (let i = 1; i < arr.length; i++) {
      if (finite(arr[i]) && finite(arr[i - 1]) && Math.abs(arr[i] - arr[i - 1]) <= tol) cur++;
      else cur = 1;
      best = Math.max(best, cur);
    }
    return best;
  };
  const airRun = runs(air7, 0.001);
  if (airRun >= 6) out.push({ level: "warn", code: "air-flat", text: `Air temperature stayed exactly constant for ${airRun} hours in the last week (stuck sensor or logger?).` });

  // jumps in air temperature. Winter inversions can change the air by several degrees in an hour,
  // so where the station has a second air sensor a jump counts only if the two sensors disagree.
  const step1 = (arr, i) => (finite(arr[i]) && finite(arr[i - 1]) ? arr[i] - arr[i - 1] : null);
  const air2w = H.values.air2 ? lastWeek(H.values.air2) : null;
  if (air2w) {
    let odd = 0;
    for (let i = 1; i < air7.length; i++) {
      const a = step1(air7, i);
      const b = step1(air2w, i);
      if (a != null && b != null && Math.abs(a - b) > 3) odd++;
    }
    if (odd) out.push({ level: "warn", code: "air-spikes", text: `Air temperature: ${odd} hour-to-hour change${odd > 1 ? "s" : ""} in the last week that the second air sensor did not see (sensor or wiring?).` });
  } else {
    const diffs = [];
    for (let i = 1; i < air7.length; i++) if (step1(air7, i) != null) diffs.push(step1(air7, i));
    if (diffs.length > 48) {
      const med = median(diffs);
      const mad = median(diffs.map((d) => Math.abs(d - med))) || 0.05;
      const spikes = diffs.filter((d) => Math.abs(d - med) / (1.4826 * mad) > 10 && Math.abs(d) > 6).length;
      if (spikes) out.push({ level: "info", code: "air-spikes", text: `${spikes} sudden air-temperature change${spikes > 1 ? "s" : ""} (more than 6 °C in an hour) in the last week. Inversions can do this; with no second sensor here it cannot be checked.` });
    }
  }
  // jumps in soil temperature: below the surface the ground damps changes, so more than 1 °C in an
  // hour points at a connection or sensor fault. The 0 cm sensor sits at the surface and can follow
  // the air: it counts only jumps of more than 3 °C that the air did not make in the same direction.
  const depths = (record.variables || []).filter((v) => v.depth_cm != null).map((v) => v.depth_cm).sort((a, b) => a - b);
  for (const d of depths) {
    const s7 = lastWeek(H.values[`soil_${d}`] || []);
    let jumps = 0;
    for (let i = 1; i < s7.length; i++) {
      const ds = step1(s7, i);
      if (ds == null) continue;
      if (d === 0) {
        const da = step1(air7, i);
        if (Math.abs(ds) > 3 && !(da != null && Math.sign(da) === Math.sign(ds) && Math.abs(da) >= Math.abs(ds) * 0.5)) jumps++;
      } else if (Math.abs(ds) > 1) jumps++;
    }
    if (jumps)
      out.push({ level: "warn", code: `soil-${d}-jumps`, text: `Soil ${d} cm: ${jumps} hour-to-hour jump${jumps > 1 ? "s" : ""} larger than ${d === 0 ? "3 °C that the air did not make" : "1 °C"} in the last week (connection or sensor fault?).` });
  }

  // depth order: in the freezing season the ground warms with depth, and daily swings shrink with depth
  const series = dailySeries(record);
  if (series && depths.length >= 2) {
    const k = series.dates.length;
    const win = (arr) => arr.slice(Math.max(0, k - 14)).filter(finite);
    const month = Number(series.dates.at(-1).slice(5, 7));
    const freezing = month >= 10 || month <= 3;
    const m = Object.fromEntries(depths.map((d) => [d, mean(win(series.soil[d]))]));
    const amp = Object.fromEntries(
      depths.map((d) => {
        const lo = series.soilMin[d].slice(Math.max(0, k - 14));
        const hi = series.soilMax[d].slice(Math.max(0, k - 14));
        const a = lo.map((v, i) => (finite(v) && finite(hi[i]) ? hi[i] - v : null)).filter(finite);
        return [d, mean(a)];
      }),
    );
    // Daily swings must shrink with depth in the same ground, so a deeper sensor swinging more is a
    // strong sign of mixed-up depths or channels (a check). A deeper sensor being colder can be real
    // after freeze-back: the active layer freezes from the surface and from the permafrost below,
    // and the middle freezes last; so that is a note for the next visit, not a fault.
    const swing = [];
    const order = [];
    for (let i = 0; i + 1 < depths.length; i++) {
      const a = depths[i];
      const b = depths[i + 1];
      if (freezing && finite(m[a]) && finite(m[b]) && m[a] > m[b] + 0.3) order.push(`${a} cm is warmer than ${b} cm on average (${m[a].toFixed(1)} vs ${m[b].toFixed(1)} °C)`);
      if (finite(amp[a]) && finite(amp[b]) && amp[b] > 1.5 * amp[a] + 0.1) swing.push(`the ${b} cm sensor swings more each day than the ${a} cm one (${amp[b].toFixed(2)} vs ${amp[a].toFixed(2)} °C)`);
    }
    if (swing.length) out.push({ level: "warn", code: "depth-swing", text: `Over the last 14 days ${swing.join("; ")}, which the ground cannot do if the depths are right. Check depths or channel wiring.` });
    if (order.length)
      out.push({ level: "info", code: "depth-order", text: `Over the last 14 days ${order.join("; ")}. This can be real after freeze-back (the active layer freezes from the top and from the permafrost below, so the middle freezes last), or the depths may be mixed up: confirm at the next visit.` });
    // learned model: has the sensor left its usual behaviour in the last 3 days?
    for (const d of depths) {
      const mdl = models[d];
      if (!mdl?.ok) continue;
      const S = series.soil[d];
      const E = TAUS.map((tau) => ewma(series.air, tau));
      const z = [];
      for (let t = Math.max(1, k - 3); t < k; t++) {
        if (!finite(S[t]) || !finite(S[t - 1]) || !finite(series.air[t])) continue;
        z.push((S[t] - step(mdl, E.map((e) => e[t]), S[t - 1])) / Math.max(mdl.sigma_c, 0.02));
      }
      if (z.length && Math.max(...z.map(Math.abs)) > 5)
        out.push({ level: "warn", code: `soil-${d}-departs`, text: `Soil ${d} cm departed from its learned behaviour in the last 3 days (${Math.max(...z.map(Math.abs)).toFixed(0)} standard errors).` });
    }
  }

  // the two air sensors, where the record has the second one
  if (H.values.air2) {
    const a = lastWeek(H.values.air);
    const b = lastWeek(H.values.air2);
    const dd = a.map((v, i) => (finite(v) && finite(b[i]) ? b[i] - v : null)).filter(finite);
    if (dd.length > 48) {
      const md = median(dd);
      out.push({
        level: Math.abs(md) > 1 ? "warn" : "ok",
        code: "air-pair",
        text: `Second air sensor reads ${md >= 0 ? "+" : "−"}${Math.abs(md).toFixed(2)} °C against the primary (median, last 7 days)${Math.abs(md) > 1 ? ": check its radiation shield" : ""}.`,
      });
    }
  }
  if (st.depth_unverified) out.push({ level: "info", code: "depth-note", text: `Field note: ${st.depth_unverified}.` });
  if (!out.some((c) => c.level === "warn")) out.unshift({ level: "ok", code: "all-ok", text: `No automated check flagged anything in the week to ${new Date(lastMs - 9 * 3600000).toISOString().slice(0, 16).replace("T", " ")} AKST.` });
  return out;
}

// ---------------------------------------------------------------- maintenance priority
/** A few words naming a flagged check, for the priority reasons. */
function checkLabel(c) {
  const m = /^soil-(\d+)-(jumps|departs)$/.exec(c.code);
  if (m) return m[2] === "jumps" ? `soil ${m[1]} cm jumps` : `soil ${m[1]} cm off its usual behaviour`;
  return (
    { gaps: "missing records", "air-flat": "air sensor stuck", "air-spikes": "air sensor jumps", "depth-swing": "soil depths or wiring", "air-pair": "second air sensor offset", "no-record": "no record" }[c.code] ||
    c.code
  );
}
const RANK = { critical: 3, high: 2, medium: 1, low: 0 };
/** The lower of the latest reading and the trend level now, in volts (Infinity when unknown). */
const lowNow = (b) => Math.min(...[b?.latest_v, b?.trend_now_v].filter((v) => v != null && Number.isFinite(v)));
/** Combine status, battery outlook and checks into one maintenance priority with reasons. */
export function maintenancePriority(live, battery, checks) {
  const reasons = [];
  let level = "low";
  const raise = (l, why) => {
    if (RANK[l] > RANK[level]) level = l;
    reasons.push(why);
  };
  const silent = live?.time && live.age_min > 24 * 60;
  if (!live?.time) raise("critical", "no data received");
  else if (silent) raise("critical", `silent for ${(live.age_min / 1440).toFixed(1)} days`);
  // files arrive about hourly: late after 3 h, a visit-worthy gap after 6 h (the same rule as health in data.js)
  else if (live.age_min > 360) raise("high", `no new record for ${(live.age_min / 60).toFixed(1)} h`);
  else if (live.age_min > 180) raise("medium", `no new record for ${(live.age_min / 60).toFixed(1)} h`);
  const cut = battery?.to_cutoff;
  // a silent station's battery trend is an extrapolation past its last reading: leave it out
  if (silent || !live?.time) {
    /* nothing more to add */
  } else if (cut?.already) raise("critical", `battery at or below ${BATTERY.cutoff_v} V`);
  else if (cut?.days != null && cut.days <= 14) raise("critical", `battery trend reaches ${BATTERY.cutoff_v} V in about ${cut.days} days`);
  else if (cut?.days != null && cut.days <= 30) raise("high", `battery trend reaches ${BATTERY.cutoff_v} V in about ${cut.days} days`);
  else if (lowNow(battery) <= BATTERY.cutoff_v + 0.3) raise("high", `battery daily low ${lowNow(battery).toFixed(2)} V, within 0.3 V of the ${BATTERY.cutoff_v} V at which a station went silent`);
  else if (battery?.to_warn?.already) raise("medium", `battery below ${BATTERY.warn_v} V`);
  else if (battery?.to_warn?.days != null && battery.to_warn.days <= 14) raise("medium", `battery trend falls below ${BATTERY.warn_v} V in about ${battery.to_warn.days} days`);
  const warns = (checks || []).filter((c) => c.level === "warn");
  if (warns.length) raise(warns.length >= 2 ? "medium" : "low", `sensor check${warns.length > 1 ? "s" : ""}: ${warns.map(checkLabel).join(", ")}`);
  return { level, rank: RANK[level], reasons };
}

// ---------------------------------------------------------------- everything for one station
export const METHOD = {
  soil_forecast:
    "Per sensor, a ridge regression learns the daily change of soil temperature from the gap between the soil and 1-, 3-, 7- and 15-day " +
    "exponentially weighted means of the station's air temperature, each also weighted towards 0 °C (latent-heat slow-down). The penalty is " +
    "chosen on the last 30% of days (one-day-ahead error). Forecast: the 51 ECMWF IFS ensemble members' daily mean air temperature, shifted " +
    "by the recent station-minus-ensemble difference, with 4 draws of the model's own error each (204 trajectories). Skill: refit without " +
    "the last 21 days, then 1-7 day forecasts from each of those days with the observed air, compared with persistence.",
  access:
    "Alaska DNR North Slope tundra-opening criteria: soil at 30 cm (12 in) at or below −5 °C (23 °F); an average of 23 cm (9 in) of snow in " +
    "the foothills, 15 cm (6 in) on the coastal plain. Guidance only: DNR opens each area from its own monitoring stations.",
  battery:
    "Theil–Sen trend of the daily minimum battery voltage over the last 14 days, with an approximate 90% interval; days until 12.2 V " +
    "(low-battery flag) and 11.0 V (DBSF10 went silent at 11.05 V on 15 Dec 2026). Cold lowers voltage too: a trend, not a state-of-charge model.",
  checks: "Completeness, flat lines, implausible jumps, depth order (winter profile and daily swing), departures from the learned model, second air sensor.",
  sources: [
    { name: "Open-Meteo Ensemble API (ECMWF IFS 0.25° ensemble)", url: "https://open-meteo.com/en/docs/ensemble-api" },
    { name: "Alaska DNR, Off-road travel on the North Slope on State land (fact sheet)", url: "https://dnr.alaska.gov/mlw/cdn/pdf/factsheets/off-road-travel-on-the-north-slope-on-state-land.pdf" },
  ],
};

/** Daylight context for solar charging: today's hours, the polar night if any, and the first day with 6 h of daylight. */
export function sunContext(lat, lon, todayYmd) {
  const pp = polarPeriods(todayYmd, lat, lon);
  let sixHours = null;
  for (let k = 0; k < 200; k++) {
    const day = addDays(todayYmd, k);
    if (sunDay(day, lat, lon).hours >= 6) {
      sixHours = day;
      break;
    }
  }
  return { today_hours: r2(sunDay(todayYmd, lat, lon).hours, 1), polar_night: pp.night && pp.night.end >= todayYmd ? pp.night : null, six_hour_days_from: sixHours };
}

/**
 * All decision tools for one station.
 * @param {{st:object, record:object, live?:object, ensJ?:object, snowJ?:object, now?:number}} a
 */
export function stationDecisions({ st, record, live = null, ensJ = null, snowJ = null, now = Date.now(), masks = [], calibration = {} }) {
  const series = maskSeries(dailySeries(record), masks);
  const ens = ensembleMembers(ensJ);
  const bc = ens && series ? biasCorrect(ens, series) : null;
  const models = {};
  const soil = [];
  for (const depth of series?.depths || []) {
    const m = selectSoilModel(series, depth);
    models[depth] = m;
    const scale = calibration[depth]?.scale ?? 1;
    const learned = m.ok && m.beats_persistence !== false && bc ? soilForecast(series, depth, m, bc.ens, { scale }) : null;
    const fc = learned || persistenceForecast(series, depth, { scale });
    soil.push({
      depth_cm: depth,
      zero_curtain: curtainAtEnd(series, depth),
      model: m.ok
        ? {
            ok: true,
            name: m.name,
            features: m.features,
            coef: m.coef.map((c) => r2(c, 4)),
            intercept: r2(m.intercept, 4),
            lambda: m.lambda,
            sigma_c: r2(m.sigma_c, 3),
            validation_rmse_c: r2(m.validation_rmse_c, 3),
            n_train: m.n_train,
            first_day: m.first_day,
            last_day: m.last_day,
            rates: m.rates,
            beats_persistence: m.beats_persistence,
            candidates: m.candidates,
          }
        : { ok: false, reason: m.reason, candidates: m.candidates },
      hindcast: m.ok ? m.hindcast : null,
      forecast: fc,
    });
  }
  const snowCm = snowJ?.snow_depth_m == null ? null : snowJ.snow_depth_m * 100;
  const s30 = soil.find((x) => x.depth_cm === ACCESS.depth_cm);
  const access = accessIndicator(st, series, s30?.forecast, snowCm, s30?.zero_curtain);
  const todayYmd = new Date(now - 9 * 3600000).toISOString().slice(0, 10);
  const battery = batteryOutlook(record.battery, { now, sun: sunContext(st.lat, st.lon, todayYmd) });
  const checks = sensorChecks(record, st, { now, models });
  const out = {
    priority: maintenancePriority(live, battery, checks),
    battery,
    access,
    checks,
    soil,
    forecast_input: bc
      ? { source: "ECMWF IFS 0.25° ensemble via Open-Meteo", url: ensJ.url || null, fetched: ensJ.fetched || null, members: bc.ens.members.length, bias_c: bc.bias_c, overlap_days: bc.overlap_days }
      : null,
    snow: snowJ ? { cm: r2(snowCm, 0), time: snowJ.time || null, url: snowJ.url || null, fetched: snowJ.fetched || null } : null,
    masked_days: masks.length ? countMasked(masks) : 0,
  };
  // for the learning step (worker/learn.js); not written to decisions.json
  Object.defineProperty(out, "models", { value: models, enumerable: false });
  Object.defineProperty(out, "series", { value: series, enumerable: false });
  return out;
}

/**
 * Leave sensor faults an expert has confirmed out of the daily series the models learn from: every
 * day a masked event touches loses that sensor's daily mean, minimum and maximum.
 * @param {{key:string, depth_cm:number|null, days:string[]}[]} masks
 */
export function maskSeries(series, masks = []) {
  if (!series || !masks.length) return series;
  const out = { ...series, air: [...series.air], soil: {}, soilMin: {}, soilMax: {} };
  for (const d of series.depths) {
    out.soil[d] = [...series.soil[d]];
    out.soilMin[d] = [...series.soilMin[d]];
    out.soilMax[d] = [...series.soilMax[d]];
  }
  const at = new Map(series.dates.map((d, i) => [d, i]));
  for (const m of masks) {
    for (const day of m.days || []) {
      const i = at.get(day);
      if (i == null) continue;
      if (m.key === "air") out.air[i] = null;
      else if (m.depth_cm != null && out.soil[m.depth_cm]) {
        out.soil[m.depth_cm][i] = null;
        out.soilMin[m.depth_cm][i] = null;
        out.soilMax[m.depth_cm][i] = null;
      }
    }
  }
  return out;
}
const countMasked = (masks) => new Set(masks.flatMap((m) => (m.days || []).map((d) => `${m.key}/${d}`))).size;

/** One log line for the Actions log. */
export function summaryLine(id, d) {
  const b = d.battery;
  const s30 = d.soil.find((x) => x.depth_cm === ACCESS.depth_cm)?.forecast?.days?.at(-1);
  return (
    `${id} decisions: priority ${d.priority.level} (${d.priority.reasons.join("; ") || "-"}); battery ${b.status}` +
    `${b.slope_v_per_day != null ? ` ${b.slope_v_per_day} V/day` : ""}${b.to_cutoff?.days != null ? `, ${b.to_cutoff.days} d to ${BATTERY.cutoff_v} V` : ""}; ` +
    `models ${d.soil.map((x) => `${x.depth_cm}cm:${!x.model.ok ? "none" : x.model.name}${x.hindcast ? `/skill7d ${x.hindcast.rows.at(-1).skill}` : ""}${x.forecast?.method.startsWith("persistence") ? "/persist" : ""}`).join(" ")}` +
    `${s30 ? `; 30 cm on ${s30.date}: ${s30.p50} °C (${s30.p10} to ${s30.p90})` : ""}; ` +
    `checks ${d.checks.filter((c) => c.level === "warn").map((c) => c.code).join(",") || "ok"}`
  );
}

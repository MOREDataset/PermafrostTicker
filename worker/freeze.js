// Freeze-back and tundra-opening outlook from a physics model of the ground that learns from the
// station.
//
// The model: heat flow with freezing and thawing in a 5 m soil column (heat1d.js), under a thermal
// resistance for snow and the surface mat, R = R_mat + a·h, where h is the model snow depth
// (ERA5-Land, then the ECMWF ensemble) and a carries what the station's own temperatures say about
// the local snow (drifting, wind scour, density). Summer air above 0 °C over bare ground is scaled by
// a thawing n-factor (the CRREL n-factor method, Lunardini 1978), standing in for the sun's warming.
//
// Learning: 48 columns with different soil properties are spun up through the previous year on ERA5
// weather and run through the station record. An ensemble smoother with multiple data assimilation
// (ES-MDA, Emerick and Reynolds 2013) moves their properties four times towards values that
// reproduce the soil sensors over the whole record: water content (latent heat), conductivity, the
// freezing curve, permafrost temperature at 5 m, the surface mat, the snow insulation and the
// n-factor. Over the last week an ensemble Kalman filter (Evensen 1994) also corrects each column's
// temperatures and snow insulation every day, so the outlook starts from today's measured ground.
//
// Outlook: each learned column runs on with the 51 ECMWF members for 15 days and then with past
// winters (ERA5, 1991 onwards) for the rest of the season: a chance, by date, that each depth has
// frozen (−0.5 °C, the end of the zero curtain) and that 30 cm has reached −5 °C (the Alaska DNR
// tundra-travel threshold).
//
// Skill: an offline check (learning stopped 7 and 14 days before each of 8 observed ends of the zero
// curtain, run on with the weather that happened) found no timing skill yet: median error 7 and 14
// days, about what "it ends now" scores. web/public/data/freeze_validation.json keeps that check; the
// site shows the outlook as experimental research output only, never in field decisions. A per-station
// hindcast can be switched on with hindcastDays.

import { column, step, GRID, liquidFraction, atDepth } from "./heat1d.js";
import { rng, quantile } from "./decide.js";

const DAY = 86400000;
const HOUR = 3600000;
const AKST = 9 * HOUR; // logger clocks: UTC−9 all year
export const FREEZE = { frozen_c: -0.5, access_c: -5, access_depth_cm: 30, horizon_days: 120, top_m: 1.0 };
const finite = (v) => v != null && Number.isFinite(v);
const r = (v, d = 2) => (finite(v) ? Math.round(v * 10 ** d) / 10 ** d : null);
const ymdOf = (ms) => new Date(ms - AKST).toISOString().slice(0, 10); // AKST calendar day of a UTC time
const dayStart = (ymd) => Date.parse(ymd + "T00:00:00Z") + AKST; // UTC ms of AKST midnight
const addDays = (ymd, n) => new Date(Date.parse(ymd + "T00:00:00Z") + n * DAY).toISOString().slice(0, 10);

// ---------------------------------------------------------------- parameters
// unbounded working values u; decode() turns them into properties
export const NAMES = ["water_content", "k_thawed", "freezing_scale", "permafrost_5m", "mat_resistance", "snow_resistance_per_m", "thaw_n_factor", "freeze_n_factor"];
const NP = NAMES.length;
const sig = (x) => 1 / (1 + Math.exp(-x));
const logit = (p) => Math.log(p / (1 - p));
export const FIXED = { kf_ratio: 1.5, b: 0.7 }; // frozen/thawed conductivity; freezing-curve shape
export function decode(u, delta = 0) {
  const k_t = Math.exp(u[1]);
  return { theta: 0.05 + 0.75 * sig(u[0]), k_t, k_f: k_t * FIXED.kf_ratio, w: Math.exp(u[2]), b: FIXED.b, T_b: u[3], R_mat: Math.exp(u[4]), a: Math.exp(u[5]), n_t: Math.exp(u[6]), n_f: Math.exp(u[7]), delta };
}
/**
 * Prior means and spreads (working units). Permafrost at 5 m is colder further north on the Dalton
 * Highway: continuous in the foothills, discontinuous south of the Brooks Range. Snow resistance per
 * metre of model snow: 4 m²K/W (snow conductivity about 0.25 W/mK if the model depth is right).
 */
export function priors(lat) {
  const Tb = lat >= 68 ? -3.5 : lat >= 67 ? -1.5 : -0.7;
  return {
    mean: [logit((0.35 - 0.05) / 0.75), Math.log(1.0), Math.log(0.05), Tb, Math.log(0.15), Math.log(2), 0, 0],
    sd: [0.8, 0.35, 0.8, 1.5, 0.6, 1.2, 0.25, 0.15],
  };
}
const resistance = (p, h) => (p.R_mat + p.a * Math.max(0, h)) * Math.exp(p.delta || 0);
const effectiveAir = (p, Ta, h) => (Ta > 0 ? (h < 0.02 ? p.n_t * Ta : Ta) : p.n_f * Ta);

// ---------------------------------------------------------------- inputs
/** Daily series as a Map ymd -> value. */
const dailyMap = (dates, values) => new Map(dates.map((d, i) => [d, values[i]]).filter(([, v]) => finite(v)));

/** Snow depth (m) on an AKST day from ERA5-Land, held at the last value after the series ends. */
function snowAt(snow, ymd) {
  if (!snow) return 0;
  if (snow.map.has(ymd)) return snow.map.get(ymd);
  return ymd > snow.last ? snow.map.get(snow.last) : 0;
}
function snowInput(soilJ) {
  const d = soilJ?.daily;
  if (!d?.time?.length || !d.snow_depth_mean) return null;
  const map = dailyMap(d.time, d.snow_depth_mean);
  const keys = [...map.keys()].sort();
  return keys.length ? { map, first: keys[0], last: keys.at(-1) } : null;
}

/**
 * Daily mean air temperature for every AKST day of the record (the record's daily means, which need
 * 80% of the day), gaps of two days or less bridged, longer ones filled with ERA5 (bias-corrected).
 */
export function airDays(record, era5Map = null, bias = 0) {
  const D = record.daily;
  const at = new Map(D.date.map((d, i) => [d, D.air?.mean?.[i]]).filter(([, v]) => finite(v)));
  const known = [...at.keys()].sort();
  if (!known.length) return null;
  const dates = [];
  for (let d = known[0]; d <= known.at(-1); d = addDays(d, 1)) dates.push(d);
  const vals = dates.map((d) => (at.has(d) ? at.get(d) : null));
  for (let k = 0; k < vals.length; k++) {
    if (vals[k] != null) continue;
    let e = k;
    while (e < vals.length && vals[e] == null) e++;
    const before = k > 0 ? vals[k - 1] : null;
    const after = e < vals.length ? vals[e] : null;
    for (let j = k; j < e; j++) {
      if (e - k <= 2 && before != null && after != null) vals[j] = before + ((after - before) * (j - k + 1)) / (e - k + 1);
      else if (era5Map?.has(dates[j])) vals[j] = era5Map.get(dates[j]) + bias;
      else vals[j] = before ?? after ?? 0;
    }
    k = e - 1;
  }
  return { dates, vals };
}

/**
 * Which sensors the filter learns from, at what depth. A sensor below the surface that follows the air
 * like a surface one is left out, unless the 0 cm sensor is the damped one: then the two labels are
 * taken as swapped (as at DYTF20). `behaviour` is learn.js sensorBehaviour().
 */
export function sensorMap(record, behaviour = []) {
  const keys = Object.keys(record.hourly.values).filter((k) => /^soil_\d+$/.test(k));
  const depth = (k) => Number(k.split("_")[1]);
  const b = new Map((behaviour || []).map((s) => [s.key, s]));
  const zero = b.get("soil_0");
  const used = [];
  const notes = [];
  for (const k of keys.sort((x, y) => depth(x) - depth(y))) {
    const s = b.get(k);
    const d = depth(k);
    if (d > 0 && s?.surface_like) {
      if (zero && !zero.surface_like && zero.damped && (s.notes || []).some((n) => /swapped/i.test(n))) {
        used.push({ key: k, depth_cm: 0, label_cm: d });
        const z = used.find((u) => u.key === "soil_0");
        if (z) z.depth_cm = d;
        notes.push(`Labels 0 and ${d} cm taken as swapped: the ${d} cm sensor follows the air and the 0 cm one is damped.`);
      } else notes.push(`${d} cm sensor left out: it follows the air like a surface sensor.`);
      continue;
    }
    used.push({ key: k, depth_cm: d, label_cm: d });
  }
  // a swap found after soil_0 was added: fix its depth
  const swap = used.find((u) => u.label_cm > 0 && u.depth_cm === 0);
  if (swap) {
    const z = used.find((u) => u.key === "soil_0");
    if (z) z.depth_cm = swap.label_cm;
  }
  return { used: used.sort((x, y) => x.depth_cm - y.depth_cm), notes };
}

/**
 * This winter's freezing n-factor measured at the station: the surface freezing index over the air
 * freezing index (°C·days below 0 °C, daily means, days with both), the ratio the modified Berggren
 * method (UFC 3-130-01) uses to turn an air index into a surface one. The surface sensor is the one the
 * sensor map puts at 0 cm (swapped labels taken into account). From the first day after 1 August with
 * the air below 0 °C; null before the air has 100 °C·days.
 */
export function nFactor(record, behaviour = []) {
  const D = record?.daily;
  if (!D?.date?.length || !D.air?.mean) return null;
  const { used } = sensorMap(record, behaviour);
  const surf = used.find((u) => u.depth_cm === 0);
  if (!surf) return null;
  const S = D[surf.key]?.mean;
  if (!S) return null;
  const last = D.date.at(-1);
  const season = `${Number(last.slice(0, 4)) - (last.slice(5) < "08-01" ? 1 : 0)}-08-01`;
  let start = -1;
  let fa = 0;
  let fs = 0;
  let n = 0;
  for (let i = 0; i < D.date.length; i++) {
    if (D.date[i] < season) continue;
    const a = D.air.mean[i];
    if (start < 0 && finite(a) && a < 0) start = i;
    if (start < 0 || !finite(a) || !finite(S[i])) continue;
    fa += Math.max(0, -a);
    fs += Math.max(0, -S[i]);
    n++;
  }
  if (start < 0 || fa < 100) return null;
  return { freezing: r(fs / fa, 2), air_fi_cd: r(fa, 0), surface_fi_cd: r(fs, 0), from: D.date[start], to: last, days: n, sensor: { key: surf.key, label_cm: surf.label_cm } };
}

/** Observations: each used sensor's daily mean, by day index of `days`. */
function dailyObs(record, used, days) {
  const D = record.daily;
  const idx = new Map(D.date.map((d, i) => [d, i]));
  const out = new Map();
  days.dates.forEach((ymd, k) => {
    const i = idx.get(ymd);
    if (i == null) return;
    const obs = [];
    for (const u of used) {
      const v = D[u.key]?.mean?.[i];
      if (finite(v)) obs.push({ depth_cm: u.depth_cm, y: v });
    }
    if (obs.length) out.set(k, obs);
  });
  return out;
}

// ---------------------------------------------------------------- model pieces
const COL = column(GRID);
const NODE = (cm) => GRID.findIndex((z) => Math.abs(z * 100 - cm) < 1e-6);
const initialColumn = (p) => new Float64Array(COL.n).fill(p.T_b);

/** Run one column through daily ERA5 weather (spin-up); returns its temperatures. */
function spinUp(p, startYmd, endYmd, era5Map, bias, snow) {
  let T = initialColumn(p);
  let lastT = 0;
  for (let ymd = startYmd; ymd < endYmd; ymd = addDays(ymd, 1)) {
    const Ta = era5Map.has(ymd) ? era5Map.get(ymd) + bias : lastT;
    lastT = Ta;
    const h = snowAt(snow, ymd);
    T = step(COL, T, effectiveAir(p, Ta, h), resistance(p, h), DAY / 1000, p);
  }
  return T;
}

/**
 * One column from the spin-up through the record up to `untilBlock`, with its value at every listed
 * observation (sorted by block).
 */
function runMember(p, ctx, untilDay, obsList = []) {
  const { days, snow, era5Map, era5Bias } = ctx;
  const first = days.dates[0];
  let T = era5Map?.size ? spinUp(p, addDays(first, -365), first, era5Map, era5Bias, snow) : initialColumn(p);
  const preds = new Float64Array(obsList.length);
  let q = 0;
  for (let k = 0; k < untilDay; k++) {
    const h = snowAt(snow, days.dates[k]);
    T = step(COL, T, effectiveAir(p, days.vals[k], h), resistance(p, h), DAY / 1000, p);
    while (q < obsList.length && obsList[q].day === k) {
      preds[q] = T[NODE(obsList[q].depth_cm)];
      q++;
    }
  }
  return { T, preds };
}

// small dense inverse by Gauss-Jordan with partial pivoting
function inverse(M) {
  const n = M.length;
  const A = M.map((row, i) => [...row, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let i = c + 1; i < n; i++) if (Math.abs(A[i][c]) > Math.abs(A[p][c])) p = i;
    [A[c], A[p]] = [A[p], A[c]];
    const v = A[c][c];
    for (let j = 0; j < 2 * n; j++) A[c][j] /= v;
    for (let i = 0; i < n; i++) {
      if (i === c) continue;
      const f = A[i][c];
      if (f !== 0) for (let j = 0; j < 2 * n; j++) A[i][j] -= f * A[c][j];
    }
  }
  return A.map((row) => row.slice(n));
}

/**
 * Observations every `everyDays` days before `untilDay`, sorted by day, for the smoother. The errors
 * stand for the model's own shortcomings, which last for days, more than for the sensors (±0.1 °C).
 */
function smootherObs(obsByDay, untilDay, everyDays = 3, snowOn = () => true) {
  const list = [];
  const dayList = [...obsByDay.keys()].filter((k) => k < untilDay).sort((a, b) => a - b);
  dayList.forEach((k, i) => {
    if ((dayList.length - 1 - i) % everyDays) return;
    // older days count less: a forecast for the cold season should rest most on the cold season
    const age = Math.max(0, untilDay - 1 - k - 30) / 30;
    for (const o of obsByDay.get(k)) {
      // the surface sensor tells about the snow only once it has left the zero curtain
      const sd = o.depth_cm === 0 ? (snowOn(k) && o.y < FREEZE.frozen_c ? 0.4 : 1.0) : 0.4;
      list.push({ day: k, depth_cm: o.depth_cm, y: o.y, sd: sd * (1 + age) });
    }
  });
  return list;
}

/**
 * ES-MDA: the ensemble's properties moved `iterations` times towards the observations (with the
 * observation error inflated by √iterations each time), using the ensemble-space form
 * Δu_j = A (I + SᵀS)⁻¹ Sᵀ d_j with S the whitened anomalies of the predictions.
 */
function smoother(ctx, untilDay, N, seed, iterations = 4) {
  const R = rng(seed);
  const pr = priors(ctx.lat);
  const U = Array.from({ length: N }, () => pr.mean.map((m, k) => m + pr.sd[k] * R.normal()));
  const obsList = smootherObs(ctx.obsByDay, untilDay, 3, (k) => snowAt(ctx.snow, ctx.days.dates[k]) >= 0.02);
  const m = obsList.length;
  if (!m) return { U, obsList, fit: null };
  const alpha = iterations;
  const runAll = () =>
    U.map((u, j) => {
      for (let tries = 0; tries < 3; tries++) {
        try {
          return runMember(decode(U[j]), ctx, untilDay, obsList);
        } catch {
          U[j] = pr.mean.map((mu, k) => mu + 0.5 * pr.sd[k] * R.normal()); // a column that would not settle: draw again
        }
      }
      return null;
    });
  let runs = runAll();
  for (let it = 0; it < iterations; it++) {
    const ok = runs.map((x, j) => (x ? j : -1)).filter((j) => j >= 0);
    const n = ok.length;
    const gm = new Float64Array(m);
    const um = new Array(NP).fill(0);
    for (const j of ok) {
      for (let i = 0; i < m; i++) gm[i] += runs[j].preds[i] / n;
      for (let k = 0; k < NP; k++) um[k] += U[j][k] / n;
    }
    const scale = obsList.map((o) => o.sd * Math.sqrt(alpha));
    const S = ok.map((j) => Array.from({ length: m }, (_, i) => (runs[j].preds[i] - gm[i]) / scale[i] / Math.sqrt(n - 1)));
    const M = ok.map((_, a) => ok.map((__, b) => {
      let s = a === b ? 1 : 0;
      for (let i = 0; i < m; i++) s += S[a][i] * S[b][i];
      return s;
    }));
    const Mi = inverse(M);
    const A = ok.map((j) => U[j].map((v, k) => (v - um[k]) / Math.sqrt(n - 1)));
    const next = U.map((u) => [...u]);
    for (const j of ok) {
      const d = obsList.map((o, i) => (o.y + scale[i] * R.normal() - runs[j].preds[i]) / scale[i]);
      const Std = ok.map((_, a) => S[a].reduce((s, v, i) => s + v * d[i], 0));
      const z = Mi.map((row) => row.reduce((s, v, b) => s + v * Std[b], 0));
      for (let k = 0; k < NP; k++) next[j][k] = U[j][k] + ok.reduce((s, _, a) => s + A[a][k] * z[a], 0);
      next[j][3] = Math.max(-12, Math.min(6, next[j][3]));
    }
    for (let j = 0; j < N; j++) U[j] = next[j];
    runs = runAll();
  }
  // how well the learned columns reproduce the record, by depth
  const fit = {};
  for (const [i, o] of obsList.entries()) {
    const vals = runs.filter(Boolean).map((x) => x.preds[i]).sort((a, b) => a - b);
    const e = quantile(vals, 0.5) - o.y;
    (fit[o.depth_cm] ||= { n: 0, se: 0 }).n++;
    fit[o.depth_cm].se += e * e;
  }
  return { U, obsList, runs, fit: Object.entries(fit).map(([cm, f]) => ({ depth_cm: Number(cm), rmse_c: r(Math.sqrt(f.se / f.n)), n: f.n })) };
}

/**
 * Learn the properties from the days before `untilDay`, then filter the last `filterDays` of them: a daily
 * ensemble Kalman update of each column's temperatures and of its snow-insulation multiplier e^δ.
 */
function learn(ctx, untilDay, N, seed, filterDays = 7) {
  const sm = smoother(ctx, untilDay - filterDays, N, seed);
  const R = rng(seed + 100);
  const fromDay = Math.max(0, untilDay - filterDays);
  const members = sm.U.map((u) => ({ u, delta: 0, T: null }));
  for (const mb of members) {
    try {
      mb.T = runMember(decode(mb.u), ctx, fromDay).T;
    } catch {
      mb.T = null;
    }
  }
  const live = members.filter((mb) => mb.T);
  let analyses = 0;
  for (let k = fromDay; k < untilDay; k++) {
    const h = snowAt(ctx.snow, ctx.days.dates[k]);
    for (const mb of live) {
      mb.delta += 0.05 * R.normal();
      const p = decode(mb.u, mb.delta);
      mb.T = step(COL, mb.T, effectiveAir(p, ctx.days.vals[k], h), resistance(p, h), DAY / 1000, p);
      // model error: small daily disturbances of the top metre, so the filter can still move columns in the zero curtain
      for (let i = 0; i < COL.n - 1 && GRID[i] <= 1.0; i++) mb.T[i] += 0.03 * R.normal();
    }
    const obs = ctx.obsByDay.get(k);
    if (obs) {
      enkfState(live, obs.map((o) => ({ ...o, sd: o.depth_cm === 0 ? (o.y < FREEZE.frozen_c ? 0.3 : 1.0) : 0.15 })), R);
      analyses++;
    }
  }
  return { members: live, startYmd: addDays(ctx.days.dates[untilDay - 1], 1), analyses, fit: sm.fit, observations: sm.obsList.length };
}

/** Stochastic EnKF update of temperatures and δ (the properties stay as learned). */
function enkfState(members, obs, R) {
  const N = members.length;
  const nT = COL.n - 1;
  const d = nT + 1;
  const X = members.map((mb) => [...mb.T.slice(0, nT), mb.delta]);
  const nodes = obs.map((o) => NODE(o.depth_cm));
  const HX = members.map((mb) => nodes.map((i) => mb.T[i]));
  const m = obs.length;
  const xm = new Array(d).fill(0);
  const ym = new Array(m).fill(0);
  for (let j = 0; j < N; j++) {
    for (let k = 0; k < d; k++) xm[k] += X[j][k] / N;
    for (let a = 0; a < m; a++) ym[a] += HX[j][a] / N;
  }
  const Pyy = Array.from({ length: m }, () => new Array(m).fill(0));
  const Pxy = Array.from({ length: d }, () => new Array(m).fill(0));
  for (let j = 0; j < N; j++) {
    const dy = HX[j].map((v, a) => v - ym[a]);
    for (let a = 0; a < m; a++) {
      for (let b = 0; b < m; b++) Pyy[a][b] += (dy[a] * dy[b]) / (N - 1);
      for (let k = 0; k < d; k++) Pxy[k][a] += ((X[j][k] - xm[k]) * dy[a]) / (N - 1);
    }
  }
  for (let a = 0; a < m; a++) Pyy[a][a] += obs[a].sd ** 2;
  const Pi = inverse(Pyy);
  const K = Pxy.map((row) => Pi[0].map((_, b) => row.reduce((s, v, a) => s + v * Pi[a][b], 0)));
  for (let j = 0; j < N; j++) {
    const innov = obs.map((o, a) => o.y + o.sd * R.normal() - HX[j][a]);
    const T = members[j].T;
    for (let k = 0; k < d; k++) {
      let inc = 0;
      for (let a = 0; a < m; a++) inc += K[k][a] * innov[a];
      if (k < nT) T[k] = Math.max(-60, Math.min(40, T[k] + inc));
      else members[j].delta = Math.max(-2, Math.min(2, members[j].delta + inc));
    }
  }
}

// ---------------------------------------------------------------- the outlook
/**
 * Daily air temperature scenarios: ECMWF members (bias-corrected) while they last, then past winters.
 * @returns {(run:number, ymd:string) => number}
 */
function airScenarios({ ens, ensBias, era5Map, era5Bias, startYmd, seed }) {
  const R = rng(seed);
  const years = [];
  if (era5Map?.size) {
    const y0 = Number([...era5Map.keys()][0].slice(0, 4));
    const y1 = Number(startYmd.slice(0, 4));
    for (let y = y0 + 1; y < y1; y++) years.push(y);
  }
  const ensIdx = ens ? new Map(ens.dates.map((d, i) => [d, i])) : new Map();
  const analog = new Map();
  return (run, ymd, member) => {
    if (ens && ensIdx.has(ymd)) {
      const v = ens.members[member % ens.members.length][ensIdx.get(ymd)];
      if (finite(v)) return v + ensBias;
    }
    if (!years.length) return null;
    if (!analog.has(run)) analog.set(run, years[Math.floor(R.uniform() * years.length)]);
    const shift = Number(startYmd.slice(0, 4)) - analog.get(run);
    const [y, mo, d] = ymd.split("-").map(Number);
    const key = new Date(Date.UTC(y - shift, mo - 1, mo === 2 && d === 29 ? 28 : d)).toISOString().slice(0, 10);
    return era5Map.has(key) ? era5Map.get(key) + era5Bias : null;
  };
}

/** Model snow ahead: the last ERA5-Land value plus each ECMWF member's change, then held. */
function snowScenarios({ snow, ensh, startYmd }) {
  const base = snow ? snowAt(snow, startYmd) : 0;
  if (!ensh?.vars?.snow_depth?.length) return () => base;
  const days = new Map();
  ensh.time.forEach((t, i) => {
    const ymd = ymdOf(Date.parse(t));
    if (!days.has(ymd)) days.set(ymd, []);
    days.get(ymd).push(i);
  });
  const order = [...days.keys()].sort();
  const dayMean = (m, ymd) => {
    const s = ensh.vars.snow_depth[m];
    const v = days.get(ymd).map((i) => s[i]).filter(finite);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
  };
  return (member, ymd) => {
    const m = member % ensh.vars.snow_depth.length;
    const first = dayMean(m, order[0]);
    const at = ymd <= order[0] ? order[0] : ymd > order.at(-1) ? order.at(-1) : ymd;
    const v = days.has(at) ? dayMean(m, at) : null;
    return Math.max(0, base + (finite(v) && finite(first) ? v - first : 0));
  };
}

const OUT_DEPTHS_CM = [0, 15, 30, 50, 100];

function runOutlook({ members, startYmd, horizon, air, snowAhead, runsPer, seed, recordDepths, knownAir = null, knownSnow = null }) {
  const R = rng(seed);
  const depths = [...new Set([...recordDepths, 30, 100])].sort((a, b) => a - b);
  const runs = [];
  let runId = 0;
  for (let j = 0; j < members.length; j++) {
    for (let k = 0; k < runsPer; k++, runId++) {
      const member = Math.floor(R.uniform() * 51);
      const p = decode(members[j].u, members[j].delta);
      let T = Float64Array.from(members[j].T);
      let delta = members[j].delta;
      const path = depths.map(() => []);
      const top = [];
      let lastTa = null;
      for (let dIdx = 0; dIdx < horizon; dIdx++) {
        const ymd = addDays(startYmd, dIdx);
        let Ta = knownAir ? knownAir(ymd) : air(runId, ymd, member);
        if (!finite(Ta)) Ta = lastTa ?? T[0];
        lastTa = Ta;
        const h = knownSnow ? knownSnow(ymd) : snowAhead(member, ymd);
        delta += 0.06 * R.normal(); // the station's snow drifts, settles and packs in ways the model snow does not
        p.delta = delta;
        T = step(COL, T, effectiveAir(p, Ta, h), resistance(p, h), DAY / 1000, p);
        depths.forEach((cm, q) => path[q].push(atDepth(COL, T, cm / 100)));
        let maxTop = -Infinity;
        for (let i = 0; i < COL.n && GRID[i] <= FREEZE.top_m + 1e-9; i++) maxTop = Math.max(maxTop, T[i]);
        top.push(maxTop);
      }
      runs.push({ path, top });
    }
  }
  return { depths, runs, startYmd };
}

const firstBelow = (series, thr) => {
  const i = series.findIndex((v) => v <= thr);
  return i < 0 ? null : i;
};

function crossingSummary(idxs, startYmd, horizon) {
  const n = idxs.length;
  const hit = idxs.filter((i) => i != null).sort((a, b) => a - b);
  const pBy = [];
  for (let d = 7; d <= horizon; d += 7) pBy.push({ date: addDays(startYmd, d), p: r(hit.filter((i) => i < d).length / n, 3) });
  const q = (x) => {
    const k = Math.ceil(x * n) - 1;
    return k < hit.length ? addDays(startYmd, hit[Math.max(0, k)]) : null;
  };
  return { p_by: pBy, p_within: r(hit.length / n, 3), p10_date: q(0.1), median_date: q(0.5), p90_date: q(0.9) };
}

function bandsOf(values) {
  const s = values.filter(finite).sort((a, b) => a - b);
  return { p10: r(quantile(s, 0.1)), p50: r(quantile(s, 0.5)), p90: r(quantile(s, 0.9)) };
}

const stateOf = (Tmed) => (Tmed > 0.5 ? "thawed" : Tmed > FREEZE.frozen_c ? "zero curtain" : "frozen");

/**
 * The whole freeze-back analysis for one station.
 * @param {object} a
 * @param {object} a.st          station (lat, id, region)
 * @param {object} a.record      worker/record.js buildRecord() output
 * @param {object[]} [a.behaviour] learn.js sensorBehaviour() for the station
 * @param {object} [a.era5]      merged ERA5 daily climate ({time, t}) for spin-up and past winters
 * @param {object} [a.soilJ]     ERA5-Land daily answer with snow_depth_mean
 * @param {{dates:string[], members:number[][]}} [a.ens]  daily ECMWF members (decide.js ensembleMembers)
 * @param {number} [a.ensBias]   station minus ensemble, °C (decide.js biasCorrect)
 * @param {object} [a.ensh]      packed hourly ensemble (worker/ensemble.js) for snow ahead
 */
export function freezeOutlook({ st, record, behaviour = [], era5 = null, soilJ = null, ens = null, ensBias = 0, ensh = null, N = 48, runsPer = 5, horizon = FREEZE.horizon_days, seed = 11, hindcastDays = 0 }) {
  const t0 = Date.now();
  if (!record?.hourly?.values?.air) return null;
  const { used, notes } = sensorMap(record, behaviour);
  if (!used.length) return null;
  // with no working sensor below the surface the ground below cannot be learned: say so, run nothing
  if (!used.some((u) => u.depth_cm > 0)) return { skipped: "no working soil sensor below the surface", sensors: used, notes };
  const era5Map = era5?.time ? dailyMap(era5.time, era5.t) : null;
  // station minus ERA5 air temperature over the days both have
  const daily = record.daily;
  const diffs = [];
  if (era5Map && daily?.air?.mean) daily.date.forEach((d, i) => finite(daily.air.mean[i]) && era5Map.has(d) && diffs.push(daily.air.mean[i] - era5Map.get(d)));
  const era5Bias = diffs.length >= 10 ? diffs.reduce((s, v) => s + v, 0) / diffs.length : 0;
  const snow = snowInput(soilJ);
  const days = airDays(record, era5Map, era5Bias);
  if (!days || days.dates.length < 21) return null;
  const obsByDay = dailyObs(record, used, days);
  const ctx = { days, obsByDay, era5Map, era5Bias, snow, lat: st.lat };
  const end = days.dates.length;

  // ---- learn from the whole record, then the outlook from its end
  const fit = learn(ctx, end, N, seed);
  const startYmd = fit.startYmd;
  const air = airScenarios({ ens, ensBias, era5Map, era5Bias, startYmd, seed: seed + 1 });
  const snowAhead = snowScenarios({ snow, ensh, startYmd });
  const recordDepths = used.map((u) => u.depth_cm);
  const out = runOutlook({ members: fit.members, startYmd, horizon, air, snowAhead, runsPer, seed: seed + 2, recordDepths });

  // ---- what was learned
  const P = fit.members.map((m) => decode(m.u, m.delta));
  const hNow = snowAt(snow, startYmd);
  const Rnow = P.map((p) => resistance(p, hNow));
  // snow depth that would give the learned insulation: (R − mat) × snow conductivity, the conductivity drawn
  // from Sturm et al. (1997) for loose to wind-packed snow (0.07–0.32 W/mK, median 0.15)
  const R2 = rng(seed + 3);
  const snowCm = P.flatMap((p, j) => Array.from({ length: 8 }, () => 100 * Math.max(0, Rnow[j] - p.R_mat * Math.exp(p.delta)) * Math.exp(Math.log(0.15) + 0.47 * R2.normal())));
  const profile = GRID.map((z, i) => bandsOf(fit.members.map((m) => m.T[i])));
  const depths = out.depths.map((cm, q) => {
    const now = bandsOf(fit.members.map((m) => atDepth(COL, m.T, cm / 100)));
    const frozenIdx = out.runs.map((run) => firstBelow(run.path[q], FREEZE.frozen_c));
    const row = {
      depth_cm: cm,
      observed: used.some((u) => u.depth_cm === cm),
      label_cm: used.find((u) => u.depth_cm === cm)?.label_cm ?? null,
      now_c: now,
      state: stateOf(now.p50),
      frozen: now.p50 <= FREEZE.frozen_c ? { already: true } : { already: false, ...crossingSummary(frozenIdx, startYmd, horizon) },
      daily: Array.from({ length: Math.min(15, horizon) }, (_, d) => ({ date: addDays(startYmd, d), ...bandsOf(out.runs.map((run) => run.path[q][d])) })),
    };
    if (cm === FREEZE.access_depth_cm) {
      const idx = out.runs.map((run) => firstBelow(run.path[q], FREEZE.access_c));
      row.below_access = now.p50 <= FREEZE.access_c ? { already: true } : { already: false, ...crossingSummary(idx, startYmd, horizon) };
    }
    return row;
  });
  const topNow = Math.max(...profile.filter((_, i) => GRID[i] <= FREEZE.top_m + 1e-9).map((b) => b.p50));
  const topIdx = out.runs.map((run) => firstBelow(run.top, FREEZE.frozen_c));
  const result = {
    start_date: startYmd,
    horizon_days: horizon,
    members: fit.members.length,
    runs: out.runs.length,
    observations: fit.observations,
    filter_days: fit.analyses,
    sensors: used,
    notes,
    era5_bias_c: r(era5Bias),
    fit: fit.fit,
    learned: {
      water_content: bandsOf(P.map((p) => p.theta)),
      k_thawed_w_mk: bandsOf(P.map((p) => p.k_t)),
      k_frozen_w_mk: bandsOf(P.map((p) => p.k_f)),
      permafrost_5m_c: bandsOf(P.map((p) => p.T_b)),
      thaw_n_factor: bandsOf(P.map((p) => p.n_t)),
      unfrozen_at_minus2: bandsOf(P.map((p) => liquidFraction(-2, p.w, p.b))),
    },
    snow: {
      resistance_m2k_w: bandsOf(Rnow),
      depth_cm: bandsOf(snowCm),
      model_cm: finite(hNow) ? r(100 * hNow, 0) : null,
      model_source: snow ? `ERA5-Land, ${snow.last}` : null,
    },
    profile: { z_m: GRID, ...Object.fromEntries(["p10", "p50", "p90"].map((k) => [k, profile.map((b) => b[k])])) },
    depths,
    top_metre: topNow <= FREEZE.frozen_c ? { already: true } : { already: false, ...crossingSummary(topIdx, startYmd, horizon) },
  };

  // ---- hindcast: learning stopped `hindcastDays` early, then run on with the weather that happened
  const cut = end - hindcastDays;
  if (hindcastDays > 0 && cut >= 30) {
    const early = learn(ctx, cut, N, seed + 5);
    const cutYmd = early.startYmd;
    const dayAir = new Map(days.dates.map((d, i) => [d, days.vals[i]]));
    const hc = runOutlook({
      members: early.members,
      startYmd: cutYmd,
      horizon: hindcastDays,
      runsPer: 1,
      seed: seed + 6,
      recordDepths,
      knownAir: (ymd) => dayAir.get(ymd) ?? null,
      knownSnow: (ymd) => snowAt(snow, ymd),
    });
    const obsDaily = (cm) => {
      const u = used.find((x) => x.depth_cm === cm);
      const D = record.daily?.[u.key]?.mean;
      return new Map(record.daily.date.map((d, i) => [d, D?.[i]]).filter(([, v]) => finite(v)));
    };
    const scores = [];
    const events = [];
    hc.depths.forEach((cm, q) => {
      if (!used.some((u) => u.depth_cm === cm)) return;
      const ob = obsDaily(cm);
      const first = ob.get(addDays(cutYmd, -1));
      let e = 0;
      let ep = 0;
      let inside = 0;
      let n = 0;
      const med = [];
      for (let d = 0; d < hindcastDays; d++) {
        const ymd = addDays(cutYmd, d);
        const b = bandsOf(hc.runs.map((run) => run.path[q][d]));
        med.push(b.p50);
        if (!ob.has(ymd) || !finite(first)) continue;
        const y = ob.get(ymd);
        e += Math.abs(b.p50 - y);
        ep += Math.abs(first - y);
        inside += y >= b.p10 - 0.05 && y <= b.p90 + 0.05 ? 1 : 0;
        n++;
      }
      if (n >= 10) scores.push({ depth_cm: cm, days: n, mae_c: r(e / n), persistence_mae_c: r(ep / n), inside_band: r(inside / n, 2) });
      // the end of the zero curtain, where it happened inside the window
      const days = [...Array(hindcastDays).keys()].map((d) => addDays(cutYmd, d));
      const obsIdx = days.findIndex((ymd) => ob.has(ymd) && ob.get(ymd) <= FREEZE.frozen_c);
      if (finite(first) && first > FREEZE.frozen_c && obsIdx >= 0) {
        const pIdx = med.findIndex((v) => v <= FREEZE.frozen_c);
        events.push({ depth_cm: cm, observed: days[obsIdx], predicted: pIdx >= 0 ? days[pIdx] : null, error_days: pIdx >= 0 ? pIdx - obsIdx : null });
      }
    });
    result.hindcast = { from: cutYmd, days: hindcastDays, depths: scores, curtain_end: events };
  }
  result.run_ms = Date.now() - t0;
  return result;
}

// ---------------------------------------------------------------- for checks
export const _internals = { runOutlook, sensorMap, priors, airDays, dailyObs, snowInput, snowAt, spinUp, runMember, smoother, learn, COL, ymdOf, addDays, dailyMap, resistance, effectiveAir };

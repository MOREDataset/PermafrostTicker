// When will a station's battery run flat? A Bayesian structural time series (local linear trend with
// sunshine and cold as regressors, solved exactly by a Kalman filter) on the day's median voltage,
// which is close to the resting voltage, then Monte Carlo runs of the weeks ahead.
//
// A station does not stop at its resting voltage: it stops when a load (a modem call) pulls the
// voltage down past what the logger can stand. DBSF10 rested near 11.5 V and dipped about 0.35 V once
// a day (0.65 V on its worst days); it kept logging through dips to 11.00 V and went silent on
// 15 Dec 2026 after a dip to 11.05 V. So every run adds the station's own recent dips (resampled,
// with their trend) to its resting voltage, and a run counts as silent when a dip reaches 10.9 V.
// The run's air temperature comes from the ECMWF members (then past winters), and the sun's return
// from the top-of-atmosphere insolation at the station's latitude.

import { rng, quantile } from "./decide.js";

const DAY = 86400000;
const finite = (v) => v != null && Number.isFinite(v);
const r = (v, d = 2) => (finite(v) ? Math.round(v * 10 ** d) / 10 ** d : null);
const addDays = (ymd, n) => new Date(Date.parse(ymd + "T00:00:00Z") + n * DAY).toISOString().slice(0, 10);
export const BATT = { cutoff_v: 11.0, brownout_v: 10.9, warn_v: 12.2 };

/**
 * Daily solar index: top-of-atmosphere daily insolation on a level surface at the latitude, as a
 * fraction of its equinox value there (0 in the polar night). Spencer declination.
 */
export function sunIndex(ymd, lat) {
  const [y, m, d] = ymd.split("-").map(Number);
  const n = Math.round((Date.UTC(y, m - 1, d) - Date.UTC(y, 0, 1)) / DAY) + 1;
  const toa = (doy) => {
    const g = (2 * Math.PI * (doy - 1)) / 365;
    const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g);
    const phi = (lat * Math.PI) / 180;
    const x = -Math.tan(phi) * Math.tan(decl);
    const ws = x >= 1 ? 0 : x <= -1 ? Math.PI : Math.acos(x);
    return (1 + 0.033 * Math.cos((2 * Math.PI * doy) / 365)) * (Math.cos(phi) * Math.cos(decl) * Math.sin(ws) + ws * Math.sin(phi) * Math.sin(decl));
  };
  return Math.max(0, toa(n) / toa(80));
}

/**
 * The station's days: lowest voltage, mean net current (A, negative = discharging) and mean air
 * temperature, AKST days with at least 12 hourly battery readings.
 */
export function batteryDays(record) {
  const b = record?.battery;
  if (!b?.t?.length) return [];
  const by = new Map();
  b.t.forEach((t, i) => {
    const v = b.volts[i];
    if (!finite(v)) return;
    const day = new Date(t - 60000 - 9 * 3600000).toISOString().slice(0, 10);
    if (!by.has(day)) by.set(day, { v: [], a: [] });
    by.get(day).v.push(v);
    if (finite(b.amps?.[i])) by.get(day).a.push(b.amps[i]);
  });
  const air = new Map((record.daily?.date || []).map((d, i) => [d, record.daily.air?.mean?.[i]]));
  return [...by.entries()]
    .filter(([, x]) => x.v.length >= 12)
    .sort((x, y) => (x[0] < y[0] ? -1 : 1))
    .map(([day, x]) => {
      const v = [...x.v].sort((a, b) => a - b);
      const med = v[Math.floor(v.length / 2)];
      return {
        day,
        vmin: v[0],
        vmed: med,
        dip: med - v[0],
        amps: x.a.length >= 12 ? x.a.reduce((s, q) => s + q, 0) / x.a.length : null,
        air: finite(air.get(day)) ? air.get(day) : null,
      };
    });
}

/**
 * Where a new battery (or a charge) starts: the last day the lowest voltage jumped up by 0.35 V or more
 * from one day to the next while the sun was too weak to do that.
 */
export function lastSwap(days, lat) {
  let start = 0;
  for (let i = 1; i < days.length; i++) if (days[i].vmin - days[i - 1].vmin >= 0.35 && sunIndex(days[i].day, lat) < 0.15) start = i;
  return start;
}

const finiteDays = (days) => days.filter((d) => finite(d.vmed));

// 4x4 helpers for the Kalman filter
const matMul = (A, B) => A.map((row) => B[0].map((_, j) => row.reduce((s, v, k) => s + v * B[k][j], 0)));
const transpose = (A) => A[0].map((_, j) => A.map((row) => row[j]));
const add = (A, B) => A.map((row, i) => row.map((v, j) => v + B[i][j]));

/**
 * Kalman filter on [level, slope, sun gain, cold gain]: median voltage = level + cold gain × air;
 * level grows by the slope plus sun gain × sun index each day; the slope wanders slowly.
 */
export function batteryKalman(days, lat) {
  const d0 = days[0];
  let x = [d0.vmed, 0, 0.02, 0.004];
  let P = [
    [0.3 ** 2, 0, 0, 0],
    [0, 0.02 ** 2, 0, 0],
    [0, 0, 0.02 ** 2, 0],
    [0, 0, 0, 0.004 ** 2],
  ];
  const Q = [
    [0.01 ** 2, 0, 0, 0],
    [0, 0.0015 ** 2, 0, 0],
    [0, 0, 1e-12, 0],
    [0, 0, 0, 1e-12],
  ];
  const sig2 = 0.03 ** 2;
  let ll = 0;
  for (const [i, d] of days.entries()) {
    if (i > 0) {
      const sun = sunIndex(d.day, lat);
      const F = [
        [1, 1, sun, 0],
        [0, 1, 0, 0],
        [0, 0, 1, 0],
        [0, 0, 0, 1],
      ];
      x = F.map((row) => row.reduce((s, v, k) => s + v * x[k], 0));
      P = add(matMul(matMul(F, P), transpose(F)), Q);
    }
    if (!finite(d.vmed)) continue;
    const air = finite(d.air) ? d.air : 0;
    const H = [1, 0, 0, air];
    const PH = P.map((row) => row.reduce((s, v, k) => s + v * H[k], 0));
    const S = H.reduce((s, v, k) => s + v * PH[k], 0) + sig2;
    const innov = d.vmed - H.reduce((s, v, k) => s + v * x[k], 0);
    // a day far off the trend (a charge, a heater) counts less: Huber-like weight on the innovation
    const z = innov / Math.sqrt(S);
    const wgt = Math.abs(z) > 3 ? 3 / Math.abs(z) : 1;
    const K = PH.map((v) => (v / S) * wgt);
    x = x.map((v, k) => v + K[k] * innov);
    P = P.map((row, a) => row.map((v, b) => v - K[a] * PH[b]));
    ll += -0.5 * (Math.log(2 * Math.PI * S) + z * z);
  }
  return { x, P, ll };
}

// draw from N(x, P) by Cholesky
function mvn(x, P, R) {
  const n = x.length;
  const L = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let i = 0; i < n; i++)
    for (let j = 0; j <= i; j++) {
      let s = P[i][j];
      for (let k = 0; k < j; k++) s -= L[i][k] * L[j][k];
      L[i][j] = i === j ? Math.sqrt(Math.max(s, 1e-14)) : s / L[j][j];
    }
  const z = x.map(() => R.normal());
  return x.map((v, i) => v + L[i].reduce((s, l, k) => s + l * z[k], 0));
}

/**
 * Filter a station's battery days and run the outlook.
 * @param {object} a
 * @param {object} a.record   worker/record.js output (battery hourly volts/amps, daily air)
 * @param {number} a.lat
 * @param {(day:string, member:number) => number|null} [a.airAhead]  daily mean air temperature ahead
 * @param {string} [a.until]  last day to learn from (for replays)
 */
export function batteryFilter({ record, lat, airAhead = null, until = null, N = 2000, horizon = 90, seed = 5 }) {
  const all = batteryDays(record);
  if (all.length < 10) return null;
  const recent = all.filter((d) => !until || d.day <= until);
  if (recent.length < 10) return null;
  if (Math.min(...recent.slice(-7).map((d) => d.vmin)) >= 13.6)
    return { external_power: true, text: "On an outside charger or mains power: the battery stays full." };
  const start = lastSwap(recent, lat);
  const days = finiteDays(recent.slice(start));
  if (days.length < 7) return { since: days[0]?.day ?? null, too_short: true };
  const kf = batteryKalman(days, lat);
  const last = days.at(-1);
  const R = rng(seed);
  // ---- the station's dips under load over the last three weeks, and how fast they grow
  const window = days.slice(-21);
  const recentDips = window.map((d) => d.dip).filter(finite);
  const xs = window.map((d, i) => [i, d.dip]).filter(([, v]) => finite(v));
  const sl = [];
  for (let a = 0; a < xs.length; a++) for (let b = a + 1; b < xs.length; b++) sl.push((xs[b][1] - xs[a][1]) / (xs[b][0] - xs[a][0]));
  sl.sort((p, q) => p - q);
  const dipTrend = sl.length ? Math.max(0, sl[Math.floor(sl.length / 2)]) : 0;
  // ---- the outlook
  const hitCut = new Array(N).fill(null);
  const hitWarn = new Array(N).fill(null);
  const restPaths = [];
  const lowPaths = [];
  for (let j = 0; j < N; j++) {
    let [level, slope, beta, cT] = mvn(kf.x, kf.P, R);
    const member = j % 51;
    let lastAir = last.air ?? -15;
    for (let k = 1; k <= horizon; k++) {
      const day = addDays(last.day, k);
      slope += 0.0015 * R.normal();
      level += slope + beta * sunIndex(day, lat) + 0.01 * R.normal();
      const air = airAhead ? airAhead(day, member) : null;
      if (finite(air)) lastAir = air;
      const rest = Math.min(13.2, level + cT * lastAir);
      const dip = recentDips.length ? recentDips[Math.floor(R.uniform() * recentDips.length)] + dipTrend * k : 0.3;
      const low = rest - dip;
      if (hitCut[j] == null && low <= BATT.brownout_v) hitCut[j] = k;
      if (hitWarn[j] == null && low <= BATT.warn_v) hitWarn[j] = k;
      if (k <= 30) {
        (restPaths[k - 1] ||= []).push(rest);
        (lowPaths[k - 1] ||= []).push(low);
      }
    }
  }
  const summary = (hits) => {
    const s = hits.map((h) => (h == null ? Infinity : h)).sort((a, b) => a - b);
    const q = (x) => {
      const v = s[Math.min(N - 1, Math.floor(x * N))];
      return Number.isFinite(v) ? addDays(last.day, v) : null;
    };
    const pBy = [];
    for (let k = 7; k <= horizon; k += 7) pBy.push({ date: addDays(last.day, k), p: r(s.filter((v) => v <= k).length / N, 3) });
    return { p_within: r(s.filter(Number.isFinite).length / N, 3), p10_date: q(0.1), median_date: q(0.5), p90_date: q(0.9), p_by: pBy };
  };
  const band = (v) => {
    const s = [...v].sort((a, b) => a - b);
    return { p10: r(quantile(s, 0.1)), p50: r(quantile(s, 0.5)), p90: r(quantile(s, 0.9)) };
  };
  const sd = (k) => Math.sqrt(kf.P[k][k]);
  return {
    method:
      "Bayesian structural time series on the day's median voltage (local linear trend, sun and cold as regressors, Kalman filter), " +
      `then ${N} Monte Carlo runs with the ECMWF members' temperatures, the sun's return and the station's own dips under load; ` +
      `a run counts as silent when a dip reaches ${BATT.brownout_v} V.`,
    since: days[0].day,
    swap_or_charge_on: start > 0 ? days[0].day : null,
    last_day: last.day,
    last_low_v: last.vmin,
    last_median_v: last.vmed,
    trend_v_per_week: { p50: r(7 * kf.x[1], 3), sd: r(7 * sd(1), 3) },
    cold_v_per_c: { p50: r(kf.x[3], 4), sd: r(sd(3), 4) },
    dips_v: { median: r([...recentDips].sort((a, b) => a - b)[Math.floor(recentDips.length / 2)] ?? null), max: r(Math.max(...recentDips, 0)), growth_v_per_week: r(7 * dipTrend, 3) },
    amps_now: finite(last.amps) ? r(last.amps, 3) : null,
    silent: summary(hitCut),
    warn: summary(hitWarn),
    ahead: restPaths.map((v, k) => ({ date: addDays(last.day, k + 1), rest: band(v), low: band(lowPaths[k]) })),
  };
}

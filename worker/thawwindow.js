// Install-window outlook: when is the ground at a place thawed deep enough, and soft enough at the
// surface, to dig soil temperature sensors in by hand, and when does it reach its deepest thaw?
//
// Why it matters in the field. In permafrost the active layer is the only ground a crew can dig with a
// shovel and a digging bar. It thaws from the top after snowmelt, the thaw front goes deepest in late
// summer or early autumn, and then the ground refreezes from the top (a hard crust within days of
// steady frost) and from the permafrost below. Digging at the deepest thaw gives the deepest pit for
// the least work, puts the bottom sensor in thawed soil instead of chipping frozen ground, and the
// sensors then record the whole freeze-back from the first winter. Too early and the pit hits frozen
// ground above the target depth; too late and a frozen crust has formed (and snow and short days
// arrive).
//
// The model. The same heat-flow column as the freeze-back outlook (heat1d.js: enthalpy form, a
// freezing curve, 5 m deep), driven by daily ERA5 air temperature for the point. Summer air above
// 0 °C over bare ground is scaled by a thawing n-factor; in winter the snow insulates (resistance of the
// surface mat plus snow depth from a degree-day snow model on ERA5 snowfall). Soil properties are not
// known at a new place, so an ensemble of columns is drawn from what the stations' own ground models
// learned (or from wide priors) and each column runs through the last 20 seasons. The answer is a
// climatology: for each day, the share of column-seasons in which the ground could be dug.
//
// Definitions (choices, stated on the page):
//  * hard frozen: below −0.5 °C (the end of the zero curtain, the project's frozen threshold);
//  * diggable to a target depth D: hard-frozen crust at the surface no thicker than 5 cm (a digging bar
//    breaks it) and no hard-frozen ground from there to D + 10 cm (room for the pit floor);
//  * thaw depth: the deepest point of the unfrozen (above 0 °C) layer; its season maximum is the
//    model active-layer thickness, and the first day within 2 cm of it the date of deepest thaw.
//
// Plain JavaScript with no browser APIs, so it runs in a Web Worker, in Node for the tests, and in the
// hourly job.

import { column, step, GRID } from "./heat1d.js";
import { rng, quantile } from "./decide.js";

const DAY_MS = 86400000;
export const WINDOW = {
  hard_c: -0.5,
  crust_cm: 5,
  margin_cm: 10,
  plateau_cm: 2,
  season_from: "05-01",
  season_to: "11-30",
  years: 20,
  members: 24,
  p_good: 0.8,
};
export const SNOW = { ddf_mm_per_cd: 4, density_kg_m3: 200, mm_per_cm_snowfall: 1 / 0.7 };

const finite = (v) => v != null && Number.isFinite(v);
const addDays = (ymd, n) => new Date(Date.parse(ymd + "T00:00:00Z") + n * DAY_MS).toISOString().slice(0, 10);
const r = (v, d = 1) => (finite(v) ? Math.round(v * 10 ** d) / 10 ** d : null);

/**
 * Snow depth (m) each day from ERA5 snowfall (cm of new snow, Open-Meteo's 0.7 cm per mm of water) and
 * air temperature: water equivalent builds with snowfall and melts at 4 mm per °C·day above 0 °C;
 * depth = water equivalent ÷ 200 kg/m³. Fitted to ERA5-Land snow depth at the six stations, 2023–2026
 * (snow on or off agrees on 95% of days; depth error about 18 cm, most of it in deep late-winter snow).
 */
export function snowDepth(t, s, o = SNOW) {
  let swe = 0;
  const out = new Float64Array(t.length);
  for (let i = 0; i < t.length; i++) {
    const ti = finite(t[i]) ? t[i] : 0;
    swe += (finite(s[i]) ? s[i] : 0) * o.mm_per_cm_snowfall;
    if (ti > 0) swe = Math.max(0, swe - o.ddf_mm_per_cd * ti);
    out[i] = swe / o.density_kg_m3;
  }
  return out;
}

// ---------------------------------------------------------------- soil properties
/**
 * Prior for a place without its own sensors. Where the stations' ground models have learned (their
 * median and 10–90% range per property), the prior is the spread of the stations' values, widened by
 * each station's own uncertainty: what the network says the ground along the corridor is like. A
 * station with a poor fit, a gravel pad or a building nearby should be left out by the caller.
 * Without learned stations, wide priors by latitude (the freeze-back model's).
 */
export function networkPrior(learned = [], lat = 67) {
  const Tb = lat >= 68 ? -3.5 : lat >= 67 ? -1.5 : -0.7;
  const wide = {
    theta: { m: 0.35, s: 0.1, lo: 0.08, hi: 0.75 },
    lnk_t: { m: Math.log(1.0), s: 0.35 },
    lnw: { m: Math.log(0.05), s: 0.8 },
    T_b: { m: Tb, s: 1.5 },
    lnn_t: { m: Math.log(0.8), s: 0.2 },
  };
  const pick = (f) => learned.map(f).filter((v) => v && finite(v.p50));
  const pool = (bands, log) => {
    // pooled mean and spread of the stations' medians, plus each station's own 10–90% width
    const tf = (v) => (log ? Math.log(Math.max(v, 1e-6)) : v);
    const meds = bands.map((b) => tf(b.p50));
    const own = bands.map((b) => (tf(b.p90) - tf(b.p10)) / 2.563);
    const m = meds.reduce((a, b) => a + b, 0) / meds.length;
    const between = meds.length > 1 ? meds.reduce((a, b) => a + (b - m) ** 2, 0) / (meds.length - 1) : 0;
    const within = own.reduce((a, b) => a + b * b, 0) / own.length;
    return { m, s: Math.sqrt(between + within) };
  };
  const out = { ...wide, source: "wide priors by latitude", stations: [] };
  const th = pick((l) => l.water_content);
  if (th.length >= 1) {
    out.theta = { ...pool(th, false), lo: 0.08, hi: 0.75 };
    out.lnk_t = pool(pick((l) => l.k_thawed_w_mk), true);
    out.lnn_t = pool(pick((l) => l.thaw_n_factor), true);
    // deep ground temperature still follows latitude: the stations span 66–69° N
    const tb = pick((l) => l.permafrost_5m_c);
    const tbPool = pool(tb, false);
    out.T_b = { m: Tb, s: Math.max(1.0, tbPool.s) };
    out.source = learned.length === 1 ? `this station's own ground model` : `the ground models of ${learned.length} stations`;
    out.stations = learned.map((l) => l.id).filter(Boolean);
  }
  return out;
}

/**
 * Stations whose learned ground can stand for undisturbed ground elsewhere. DBNF22 sits on a gravel
 * pad beside a building (its model learned gravel), DBNF26 has no sound sensor below the surface.
 */
export const NOT_REPRESENTATIVE = { DBNF22: "gravel pad beside a building", DBNF26: "no sound sensor below the surface" };

/** The learned properties to pool, from decisions.json's stations (freeze.learned), leaving out `skip`. */
export function learnedFrom(stations = {}, skip = []) {
  return Object.entries(stations)
    .filter(([id, d]) => d?.freeze?.learned?.water_content && !NOT_REPRESENTATIVE[id] && !skip.includes(id))
    .map(([id, d]) => ({ id, ...d.freeze.learned }));
}

/** n soil columns drawn from a prior (seeded, so the page shows the same answer each time). */
export function drawColumns(prior, n, seed = 7) {
  const R = rng(seed);
  const cols = [];
  for (let j = 0; j < n; j++) {
    const theta = Math.min(prior.theta.hi, Math.max(prior.theta.lo, prior.theta.m + prior.theta.s * R.normal()));
    const k_t = Math.exp(prior.lnk_t.m + prior.lnk_t.s * R.normal());
    cols.push({
      theta,
      k_t: Math.min(2.5, Math.max(0.3, k_t)),
      k_f: Math.min(2.5, Math.max(0.3, k_t)) * 1.5,
      w: Math.min(1, Math.max(0.01, Math.exp(prior.lnw.m + prior.lnw.s * R.normal()))),
      b: 0.7,
      T_b: Math.min(-0.2, prior.T_b.m + prior.T_b.s * R.normal()),
      R_mat: Math.exp(Math.log(0.15) + 0.4 * R.normal()),
      a: Math.exp(Math.log(2) + 0.6 * R.normal()),
      n_t: Math.min(1.3, Math.max(0.35, Math.exp(prior.lnn_t.m + prior.lnn_t.s * R.normal()))),
      n_f: Math.exp(0.1 * R.normal()),
    });
  }
  return cols;
}

// ---------------------------------------------------------------- profile reading
const COL = column(GRID);
const Z = GRID.map((z) => z * 100); // cm

/** Depth (cm) where the profile first crosses `thr` going down from node i (T[i] on the given side). */
function crossing(T, i, thr) {
  const t1 = T[i];
  const t2 = T[i + 1];
  return Z[i] + ((thr - t1) * (Z[i + 1] - Z[i])) / (t2 - t1);
}

/**
 * What a crew would find in the ground on one day: the hard-frozen crust at the surface (cm), the
 * bottom of the soft (not hard-frozen) layer under it (cm), and the thaw depth (bottom of the above-0 °C
 * layer under any crust, cm).
 */
export function readProfile(T, hard = WINDOW.hard_c) {
  const n = T.length;
  let i = 0;
  let crust = 0;
  if (T[0] < hard) {
    while (i < n - 1 && T[i + 1] < hard) i++;
    if (i >= n - 1) return { crust: Z[n - 1], soft: 0, thaw: 0 };
    crust = crossing(T, i, hard);
    i++;
  }
  let soft = crust;
  let j = i;
  while (j < n - 1 && T[j + 1] >= hard) j++;
  soft = j >= n - 1 ? Z[n - 1] : crossing(T, j, hard);
  // thaw: deepest above-0 °C point in the soft layer
  let thaw = 0;
  for (let k = i; k <= j; k++) {
    if (T[k] > 0) thaw = k < n - 1 && T[k + 1] <= 0 ? crossing(T, k, 0) : Z[k];
  }
  return { crust, soft, thaw };
}

// ---------------------------------------------------------------- the outlook
/**
 * @param {{time:string[], t:number[], s:number[]}} era5  daily ERA5 air temperature (°C) and snowfall (cm)
 * @param {object} o  lat, depth_cm (target depth of the deepest sensor), prior (networkPrior), and
 *   optionally members, years, crust_cm, margin_cm, seed, onSeason(progress) for a progress bar
 */
export function installWindow(era5, o = {}) {
  const t0 = Date.now();
  const W = { ...WINDOW, ...o };
  const depth = o.depth_cm ?? 50;
  const need = depth + W.margin_cm;
  const dates = era5.time;
  const tAir = era5.t;
  const snow = snowDepth(tAir, era5.s || []);
  const idx = new Map(dates.map((d, i) => [d, i]));
  // seasons whose window end is in the record, most recent W.years
  const lastYear = Number(dates.at(-1).slice(0, 4)) - (dates.at(-1).slice(5) < W.season_to ? 1 : 0);
  const firstData = Number(dates[0].slice(0, 4));
  const firstYear = Math.max(firstData + 2, lastYear - W.years + 1);
  if (lastYear < firstYear) return { skipped: "not enough ERA5 years for a climatology" };
  const nSeason = Math.round((Date.parse(`2001-${W.season_to}`) - Date.parse(`2001-${W.season_from}`)) / DAY_MS) + 1;
  const seasonDates = Array.from({ length: nSeason }, (_, k) => addDays(`2001-${W.season_from}`, k).slice(5));
  const prior = o.prior || networkPrior([], o.lat);
  const cols = drawColumns(prior, o.members ?? W.members, o.seed ?? 7);
  const startYmd = `${firstYear - 2}-01-01`;
  const endYmd = `${lastYear}-${W.season_to}`;
  let k0 = idx.get(startYmd) ?? 0;
  const k1 = idx.get(endYmd);
  const runs = []; // one per column and season
  const diggableCount = new Float64Array(nSeason);
  const crustCount = new Float64Array(nSeason);
  const thawSum = [];
  for (let c = 0; c < cols.length; c++) {
    const p = cols[c];
    let T = new Float64Array(COL.n).fill(p.T_b);
    let season = null;
    let lastT = 0;
    for (let k = k0; k <= k1; k++) {
      const ymd = dates[k];
      const Ta = finite(tAir[k]) ? tAir[k] : lastT;
      lastT = Ta;
      const h = snow[k];
      const Teff = Ta > 0 ? (h < 0.02 ? p.n_t * Ta : Ta) : p.n_f * Ta;
      T = step(COL, T, Teff, (p.R_mat + p.a * Math.max(0, h)) || 0.05, DAY_MS / 1000, p);
      const year = Number(ymd.slice(0, 4));
      if (year < firstYear) continue;
      const md = ymd.slice(5);
      if (md === W.season_from) season = { year, col: c, thaw: new Float32Array(nSeason), dig: new Uint8Array(nSeason), crust: new Float32Array(nSeason), snow: new Float32Array(nSeason) };
      if (!season || md < W.season_from || md > W.season_to) continue;
      const si = seasonDates.indexOf(md);
      if (si < 0) continue; // 29 February cannot fall in May to November, kept for safety
      const pr = readProfile(T, W.hard_c);
      season.thaw[si] = pr.thaw;
      season.crust[si] = pr.crust;
      season.snow[si] = h * 100;
      season.dig[si] = pr.crust <= W.crust_cm && pr.soft >= need ? 1 : 0;
      if (md === W.season_to) {
        runs.push(season);
        season = null;
      }
    }
    if (o.onColumn) o.onColumn((c + 1) / cols.length);
  }
  if (!runs.length) return { skipped: "the model did not complete a season" };
  for (const s of runs) for (let i = 0; i < nSeason; i++) {
    diggableCount[i] += s.dig[i];
    crustCount[i] += s.crust[i] > W.crust_cm ? 1 : 0;
  }
  const N = runs.length;
  const pDig = Array.from(diggableCount, (v) => v / N);
  const pCrust = Array.from(crustCount, (v) => v / N);
  // thaw depth percentiles per day
  const thawBand = seasonDates.map((_, i) => {
    const v = runs.map((s) => s.thaw[i]).sort((a, b) => a - b);
    return [quantile(v, 0.1), quantile(v, 0.5), quantile(v, 0.9)].map((x) => r(x, 0));
  });
  // each column-season: deepest thaw, its date, first and last diggable days
  const per = runs.map((s) => {
    let max = 0;
    for (let i = 0; i < nSeason; i++) max = Math.max(max, s.thaw[i]);
    let at = 0;
    while (at < nSeason - 1 && s.thaw[at] < max - W.plateau_cm) at++;
    const first = s.dig.indexOf(1);
    let last = -1;
    for (let i = nSeason - 1; i >= 0; i--) if (s.dig[i]) { last = i; break; }
    // crust: first day after the deepest thaw with a crust over the limit
    let crustAt = -1;
    for (let i = at; i < nSeason; i++) if (s.crust[i] > W.crust_cm) { crustAt = i; break; }
    const deepest = s.thaw.indexOf(max);
    return { year: s.year, col: s.col, alt: max, at, deepest, first, last, crustAt };
  });
  const q = (arr, p) => (arr.length ? quantile([...arr].sort((a, b) => a - b), p) : null);
  const dayOf = (i) => (i == null || i < 0 ? null : seasonDates[Math.round(i)]);
  const band = (arr) => ({ p10: q(arr, 0.1), p50: q(arr, 0.5), p90: q(arr, 0.9) });
  const altB = band(per.map((x) => x.alt));
  const atB = band(per.map((x) => x.at));
  const deepB = band(per.map((x) => x.deepest));
  const reach = per.filter((x) => x.first >= 0);
  const pReach = reach.length / N;
  const firstB = band(reach.map((x) => x.first));
  const lastB = band(reach.map((x) => x.last));
  const crustB = band(per.filter((x) => x.crustAt >= 0).map((x) => x.crustAt));

  // recommended window: the run of days with P(diggable) ≥ p_good around the best day
  let best = atB.p50 == null ? null : Math.round(atB.p50);
  let win = null;
  const good = (i) => pDig[i] >= W.p_good;
  const span = (i) => {
    let a = i;
    let b = i;
    while (a > 0 && good(a - 1)) a--;
    while (b < nSeason - 1 && good(b + 1)) b++;
    return [a, b];
  };
  if (best != null && good(best)) win = span(best);
  else {
    // the best day is not reliably diggable: take the good run nearest to it, else the day of highest chance
    let nearest = -1;
    for (let d = 0; d < nSeason && nearest < 0; d++) {
      if (best - d >= 0 && good(best - d)) nearest = best - d;
      else if (best + d < nSeason && good(best + d)) nearest = best + d;
    }
    if (nearest >= 0) {
      win = span(nearest);
      best = Math.min(Math.max(best, win[0]), win[1]);
    }
  }
  const pMax = Math.max(...pDig);
  const iMax = pDig.indexOf(pMax);
  // snow on the ground (model, > 10 cm) and the deepest thaw on the best day
  const snowChance = (i) => runs.filter((s) => s.snow[i] > 10).length / N;
  const verdict = !win
    ? pReach < 0.5
      ? "too_deep"
      : "no_reliable_window"
    : "window";
  return {
    model: "installwindow-1",
    computed: new Date().toISOString(),
    target_depth_cm: depth,
    rules: { hard_c: W.hard_c, crust_cm: W.crust_cm, margin_cm: W.margin_cm, p_good: W.p_good },
    seasons: { first: firstYear, last: lastYear },
    members: cols.length,
    runs: N,
    prior_source: prior.source,
    prior_stations: prior.stations || [],
    verdict,
    p_reach_depth: r(pReach, 2),
    // the deepest sensor that can go into soft ground in 4 seasons out of 5 (thaw reached in 80%, less the pit margin)
    reach80_cm: Math.max(0, Math.floor((q(per.map((x) => x.alt), 0.2) - W.margin_cm) / 5) * 5),
    max_thaw_cm: { p10: r(altB.p10, 0), p50: r(altB.p50, 0), p90: r(altB.p90, 0) },
    max_thaw_date: { p10: dayOf(atB.p10), p50: dayOf(atB.p50), p90: dayOf(atB.p90) },
    deepest_date: { p10: dayOf(deepB.p10), p50: dayOf(deepB.p50), p90: dayOf(deepB.p90) },
    first_diggable: { p10: dayOf(firstB.p10), p50: dayOf(firstB.p50), p90: dayOf(firstB.p90) },
    last_diggable: { p10: dayOf(lastB.p10), p50: dayOf(lastB.p50), p90: dayOf(lastB.p90) },
    crust_date: { p10: dayOf(crustB.p10), p50: dayOf(crustB.p50), p90: dayOf(crustB.p90) },
    window: win ? { from: seasonDates[win[0]], to: seasonDates[win[1]], days: win[1] - win[0] + 1 } : null,
    best_day: best != null && win ? { date: seasonDates[best], p_diggable: r(pDig[best], 2), thaw_cm: thawBand[best], snow_chance: r(snowChance(best), 2) } : null,
    best_chance: { date: seasonDates[iMax], p: r(pMax, 2) },
    daily: { date: seasonDates, p_diggable: pDig.map((v) => r(v, 3)), p_crust: pCrust.map((v) => r(v, 3)), thaw_cm: thawBand },
    by_year: [...new Set(per.map((x) => x.year))].map((y) => {
      const xs = per.filter((x) => x.year === y);
      return { year: y, max_thaw_cm: r(q(xs.map((x) => x.alt), 0.5), 0), max_thaw_date: dayOf(q(xs.map((x) => x.at), 0.5)) };
    }),
    run_ms: Date.now() - t0,
  };
}

/**
 * One column-ensemble run through a given period with daily readings, for checking the model against a
 * station record (the hindcast in tests and the validation script): per day the median crust, soft
 * bottom and thaw depth, and the median temperature at the requested depths.
 */
export function hindcast(era5, o = {}) {
  const dates = era5.time;
  const snow = snowDepth(era5.t, era5.s || []);
  const prior = o.prior || networkPrior([], o.lat);
  const cols = drawColumns(prior, o.members ?? WINDOW.members, o.seed ?? 7);
  const iFrom = dates.indexOf(o.spin_from);
  const iTo = dates.indexOf(o.to);
  const iOut = dates.indexOf(o.from);
  const depths = o.depths_cm || [0, 15, 30, 50];
  const nodeT = (T, cm) => {
    for (let i = 1; i < Z.length; i++) if (cm <= Z[i]) return T[i - 1] + ((T[i] - T[i - 1]) * (cm - Z[i - 1])) / (Z[i] - Z[i - 1]);
    return T.at(-1);
  };
  const per = cols.map((p) => {
    let T = new Float64Array(COL.n).fill(p.T_b);
    const rows = [];
    for (let k = iFrom; k <= iTo; k++) {
      const Ta = finite(era5.t[k]) ? era5.t[k] : 0;
      const h = snow[k];
      const Teff = Ta > 0 ? (h < 0.02 ? p.n_t * Ta : Ta) : p.n_f * Ta;
      T = step(COL, T, Teff, p.R_mat + p.a * Math.max(0, h), DAY_MS / 1000, p);
      if (k >= iOut) rows.push({ ...readProfile(T), T: depths.map((d) => nodeT(T, d)) });
    }
    return rows;
  });
  const med = (f) => per[0].map((_, i) => quantile(per.map((rows) => f(rows[i])).sort((a, b) => a - b), 0.5));
  return {
    date: dates.slice(iOut, iTo + 1),
    crust: med((x) => x.crust),
    soft: med((x) => x.soft),
    thaw: med((x) => x.thaw),
    T: Object.fromEntries(depths.map((d, j) => [d, med((x) => x.T[j])])),
  };
}

// Sensor depths from heat physics.
//
// A soil sensor's label says how deep it was buried, but labels get swapped, sensors get pushed up
// by frost or dug out by animals, and a cable can be lying on the surface. Heat itself can check the
// labels: below any sensor, the soil turns that sensor's temperature swings into slower, smaller ones,
// and by how much depends only on the distance travelled and the soil's heat diffusivity κ. For a
// uniform soil below the upper sensor, the lower one's temperature is the upper one's history passed
// through the heat equation's own response, erfc(Δz / 2√(κt)) for a step. That response depends on one
// number, τ = Δz² / κ (hours), fitted here for every pair of sensors from the hours when both were
// thawed (above +0.3 °C) or both frozen (below −1 °C); near 0 °C, freezing water moves heat instead of
// conduction, so those hours are left out. The fit also tells which sensor of a pair is on top: only
// that direction can be explained by damping and delay.
//
// √τ adds up along a column (√τ from A to C = √τ from A to B + B to C, for any layering), so the pairs
// place every sensor on one line, in "damping distance". Turning that into centimetres needs κ, which
// varies with the soil: a Bayesian step draws κ for a top layer (often moss and peat) and the soil
// below it from the ranges measured in such soils, places the sensors, and weighs each draw by how
// well the labels fit, where each label is taken as right (±3 cm) with 85% chance and otherwise says
// nothing. The result: each sensor's likely depth with an 80% range, the chance its label is right,
// and the soil's diffusivity. When the order of the sensors differs between summer and winter, heat
// is not moving straight down (a building or flowing water nearby) and nothing is claimed.
//
// Methods: the amplitude and phase methods for soil heat diffusivity (Horton, Wierenga & Nielsen 1983,
// Soil Sci. Soc. Am. J. 47: 25–32) generalised to the whole hourly record by the heat equation's
// impulse response (Carslaw & Jaeger 1959, §2.4); soil diffusivity ranges from Farouki (1981, CRREL
// Monograph 81-1); importance sampling for the depths.

import { rng } from "./decide.js";

export const DEPTH = {
  thawed_c: 0.3, // both sensors above this: thawed
  frozen_c: -1, // both below this: frozen
  kernel_h: 144, // hours of a sensor's past used to explain the one below it
  highpass_h: 97, // a centred 4-day mean is removed from both series first (the seasons, the geothermal drift)
  trim_h: 48,
  min_r2: 0.8, // a pair counts when damping and delay explain this share of the lower sensor's swings
  direction_margin: 0.05, // ... and the other direction explains this much less (otherwise the order is open)
  label_right: 0.85, // prior chance that a label is right
  label_sd_cm: 3,
  tolerance_cm: 4, // a label counts as right when the sensor is within this of it
  max_cm: 80,
  draws: 30000,
  // diffusivity priors, cm²/h (1 mm²/s = 36 cm²/h): log-normal median, log sd, hard range. Thawed peat
  // and moss 0.1–0.3 mm²/s, thawed mineral soil 0.4–1.0, frozen soils up to about 2 (Farouki 1981).
  kappa: {
    thawed: { top: [10, 0.6], below: [25, 0.5], range: [2.5, 45], top_max: 30 },
    frozen: { top: [20, 0.6], below: [40, 0.5], range: [4, 80], top_max: 60 },
  },
  top_layer_cm: [2, 30], // thickness of the top layer, drawn uniformly
  stretch_sd: 0.7, // log sd of each stretch's diffusivity around its layer's; set so that hidden labels land in the 80% range about 80% of the time (16 of 20 on 18 Dec 2026)
};

const finite = (x) => x != null && Number.isFinite(x);
const depthOf = (k) => Number(String(k).split("_")[1]);
const r2d = (v, d = 1) => (finite(v) ? Math.round(v * 10 ** d) / 10 ** d : null);

/** Complementary error function (Numerical Recipes, Chebyshev fit, fractional error under 1.2e-7). */
export function erfc(x) {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return x >= 0 ? r : 2 - r;
}

// τ from 0.01 h to about 2,000 h, 121 values evenly spaced in log τ
export const TAUS = Array.from({ length: 121 }, (_, i) => 10 ** (-2 + (i * 5.3) / 120));
let KERNELS = null;
/**
 * The lower sensor's response to one hour of the upper sensor's temperature, for every τ: the step
 * response S(t) = erfc(√(τ / 4t)) differenced over hours centred on each lag.
 */
function kernels() {
  if (KERNELS) return KERNELS;
  const K = DEPTH.kernel_h;
  KERNELS = TAUS.map((tau) => {
    const S = (t) => (t <= 0 ? 0 : erfc(Math.sqrt(tau / (4 * t))));
    const g = new Float64Array(K + 1);
    g[0] = S(0.5);
    for (let k = 1; k <= K; k++) g[k] = S(k + 0.5) - S(k - 0.5);
    return g;
  });
  return KERNELS;
}

/** Stretches of hours when both sensors read and are in the same state, long enough to fit. */
export function stateRuns(u, l, state) {
  const ok = state === "thawed" ? (x) => finite(x) && x > DEPTH.thawed_c : (x) => finite(x) && x < DEPTH.frozen_c;
  const minLen = 2 * DEPTH.trim_h + DEPTH.kernel_h + 48;
  const out = [];
  let s = -1;
  for (let i = 0; i <= u.length; i++) {
    const good = i < u.length && ok(u[i]) && ok(l[i]);
    if (good && s < 0) s = i;
    if (!good && s >= 0) {
      if (i - s >= minLen) out.push([s, i]);
      s = -1;
    }
  }
  return out;
}

function highPass(x) {
  const W = DEPTH.highpass_h;
  const h = (W - 1) / 2;
  const n = x.length;
  const cs = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) cs[i + 1] = cs[i] + x[i];
  const out = new Float64Array(n).fill(NaN);
  for (let i = h; i < n - h; i++) out[i] = x[i] - (cs[i + h + 1] - cs[i - h]) / W;
  return out;
}

/**
 * Fit τ for "l lies below u" over the given stretches. The spread of √τ comes from the profile of the
 * misfit, with hourly residuals counted as one independent value a day.
 * @returns {{hours:number, n:number, r2:number, s:{p10:number,p50:number,p90:number}, sd_c:number}}
 */
export function pairFit(u, l, runs) {
  const { trim_h: T, kernel_h: K } = DEPTH;
  const segs = runs.map(([s, e]) => ({ U: highPass(u.slice(s, e)), L: highPass(l.slice(s, e)) }));
  let n = 0;
  let ss = 0;
  for (const { L } of segs)
    for (let i = T + K; i < L.length - T; i++) {
      n++;
      ss += L[i] * L[i];
    }
  const G = kernels();
  const rss = G.map((g) => {
    let r = 0;
    for (const { U, L } of segs)
      for (let i = T + K; i < L.length - T; i++) {
        let p = 0;
        for (let k = 0; k <= K; k++) p += g[k] * U[i - k];
        const d = L[i] - p;
        r += d * d;
      }
    return r;
  });
  let b = 0;
  rss.forEach((r, i) => {
    if (r < rss[b]) b = i;
  });
  const s2 = rss[b] / Math.max(1, n / 24);
  const w = rss.map((r) => Math.exp(-(r - rss[b]) / (2 * s2)));
  const W = w.reduce((a, c) => a + c, 0);
  const q = (p) => {
    let c = 0;
    for (let i = 0; i < w.length; i++) {
      c += w[i] / W;
      if (c >= p) return Math.sqrt(TAUS[i]);
    }
    return Math.sqrt(TAUS.at(-1));
  };
  return { hours: runs.reduce((a, [s, e]) => a + e - s, 0), n, r2: ss > 0 ? 1 - rss[b] / ss : 0, s: { p10: q(0.1), p50: q(0.5), p90: q(0.9) }, sd_c: Math.sqrt(ss / Math.max(1, n)) };
}

/**
 * Every pair of soil sensors in both states: which one the heat reaches first, and the damping
 * distance √τ between them.
 */
export function pairFits(record) {
  const V = record?.hourly?.values || {};
  const keys = Object.keys(V).filter((k) => /^soil_\d+$/.test(k)).sort((a, b) => depthOf(a) - depthOf(b));
  const out = { thawed: [], frozen: [] };
  for (const state of ["thawed", "frozen"])
    for (let i = 0; i < keys.length; i++)
      for (let j = i + 1; j < keys.length; j++) {
        const R = stateRuns(V[keys[i]], V[keys[j]], state);
        if (!R.length) continue;
        const f1 = pairFit(V[keys[i]], V[keys[j]], R);
        const f2 = pairFit(V[keys[j]], V[keys[i]], R);
        const [upper, lower, f, g] = f1.r2 >= f2.r2 ? [keys[i], keys[j], f1, f2] : [keys[j], keys[i], f2, f1];
        out[state].push({
          upper,
          lower,
          hours: f.hours,
          r2: r2d(f.r2, 3),
          r2_reverse: r2d(g.r2, 3),
          directed: f.r2 - g.r2 >= DEPTH.direction_margin,
          sqrt_tau: { p10: r2d(f.s.p10, 2), p50: r2d(f.s.p50, 2), p90: r2d(f.s.p90, 2) },
          swing_c: { upper: r2d(f === f1 ? f2.sd_c : f1.sd_c, 3), lower: r2d(f.sd_c, 3) },
        });
      }
  return out;
}

// ---------------------------------------------------------------- the sensors on one line
function solve(A, b) {
  // Gaussian elimination with partial pivoting; A is n×n (array of arrays), b length n
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

/**
 * Place the sensors of one state on a line of damping distance ζ (√hours), from the pairs whose fit
 * is good. Pairs with an open order may go either way: every choice is tried. Returns the largest
 * connected group of sensors, their ζ (shallowest at 0), the misfit of √τ adding up along the line
 * (relative, root mean square) and the linear map from the pairs' √τ to ζ (for the draws).
 */
export function embed(pairs) {
  const good = pairs.filter((p) => p.r2 >= DEPTH.min_r2);
  if (!good.length) return null;
  // connected groups
  const nodes = [...new Set(good.flatMap((p) => [p.upper, p.lower]))];
  const parent = new Map(nodes.map((k) => [k, k]));
  const find = (k) => (parent.get(k) === k ? k : find(parent.get(k)));
  for (const p of good) parent.set(find(p.upper), find(p.lower));
  const groups = new Map();
  for (const k of nodes) groups.set(find(k), [...(groups.get(find(k)) || []), k]);
  const group = [...groups.values()].sort((a, b) => b.length - a.length || depthOf(a[0]) - depthOf(b[0]))[0].sort((a, b) => depthOf(a) - depthOf(b));
  const edges = good.filter((p) => group.includes(p.upper));
  const idx = new Map(group.map((k, i) => [k, i]));
  const sdOf = (p) => (p.sqrt_tau.p90 - p.sqrt_tau.p10) / 2.56 + 0.05 * p.sqrt_tau.p50 + 0.05;
  if (group.length < 2) return null;
  const open = edges.map((p, i) => (p.directed ? -1 : i)).filter((i) => i >= 0);
  const m = group.length - 1; // unknowns: ζ of every sensor but the first (fixed at 0)
  let best = null;
  for (let mask = 0; mask < 1 << open.length; mask++) {
    const sign = edges.map((p, i) => (p.directed ? 1 : mask & (1 << open.indexOf(i)) ? -1 : 1));
    const A = Array.from({ length: m }, () => new Array(m).fill(0));
    const AtW = Array.from({ length: m }, () => new Array(edges.length).fill(0));
    edges.forEach((p, e) => {
      const w = 1 / sdOf(p) ** 2;
      const a = new Array(m).fill(0);
      const iu = idx.get(p.upper);
      const il = idx.get(p.lower);
      if (il > 0) a[il - 1] += 1;
      if (iu > 0) a[iu - 1] -= 1;
      for (let r = 0; r < m; r++) {
        for (let c = 0; c < m; c++) A[r][c] += w * a[r] * a[c];
        AtW[r][e] += w * a[r] * sign[e];
      }
    });
    // map: ζ = inv(A) · AtW · s  (s = the pairs' √τ)
    const map = [];
    let ok = true;
    for (let e = 0; e < edges.length; e++) {
      const col = solve(A, AtW.map((row) => row[e]));
      if (!col) {
        ok = false;
        break;
      }
      map.push(col);
    }
    if (!ok) continue;
    const s = edges.map((p) => p.sqrt_tau.p50);
    const zeta = [0, ...Array.from({ length: m }, (_, r) => map.reduce((acc, col, e) => acc + col[r] * s[e], 0))];
    const res = Math.sqrt(edges.reduce((acc, p, e) => acc + ((zeta[idx.get(p.lower)] - zeta[idx.get(p.upper)] - sign[e] * p.sqrt_tau.p50) / Math.max(p.sqrt_tau.p50, 0.5)) ** 2, 0) / edges.length);
    if (!best || res < best.residual) best = { sign, map, zeta, residual: res };
  }
  if (!best) return null;
  const min = Math.min(...best.zeta);
  const zeta = Object.fromEntries(group.map((k, i) => [k, r2d(best.zeta[i] - min, 2)]));
  return { sensors: group, zeta, residual: r2d(best.residual, 3), edges, sign: best.sign, map: best.map, sd: edges.map(sdOf) };
}

/** Do the two states put the sensors in the same order (where both separate them clearly)? */
export function sameOrder(a, b, clear = 0.6) {
  if (!a || !b) return true;
  const common = a.sensors.filter((k) => b.sensors.includes(k));
  for (let i = 0; i < common.length; i++)
    for (let j = i + 1; j < common.length; j++) {
      const da = a.zeta[common[j]] - a.zeta[common[i]];
      const db = b.zeta[common[j]] - b.zeta[common[i]];
      if (Math.abs(da) >= clear && Math.abs(db) >= clear && Math.sign(da) !== Math.sign(db)) return false;
    }
  return true;
}

// ---------------------------------------------------------------- from damping distance to centimetres
const normPdf = (x, m, s) => Math.exp(-0.5 * ((x - m) / s) ** 2) / (s * Math.sqrt(2 * Math.PI));
const labelPrior = (z, L) => (z < 0 || z > DEPTH.max_cm ? 0 : DEPTH.label_right * normPdf(z, L, DEPTH.label_sd_cm) + (1 - DEPTH.label_right) / DEPTH.max_cm);
const labelRight = (z, L) => (Math.abs(z - L) <= DEPTH.tolerance_cm ? 1 : 0);

function wQuantile(vals, w, p) {
  const ix = vals.map((v, i) => i).sort((a, b) => vals[a] - vals[b]);
  const W = w.reduce((a, c) => a + c, 0);
  let c = 0;
  for (const i of ix) {
    c += w[i] / W;
    if (c >= p) return vals[i];
  }
  return vals[ix.at(-1)];
}

/**
 * Draw the soil's diffusivity profile and the top sensor's depth, place every sensor from its damping
 * distance, and weigh each draw by the labels. `unknown`: keys whose label is ignored (hold-out tests).
 * @param {object} e  embed() result for the state used
 * @param {string} state  "thawed" | "frozen"
 * @param {Map<string, object>} beh  sensorBehaviour by key (a top sensor that follows the air sits at the surface)
 */
export function placeSensors(e, state, beh = new Map(), { draws = DEPTH.draws, seed = 7, unknown = [] } = {}) {
  const R = rng(seed);
  const P = DEPTH.kappa[state];
  const [lo, hi] = P.range;
  const logn = ([med, sd], max = hi) => {
    for (let t = 0; t < 20; t++) {
      const k = med * Math.exp(sd * R.normal());
      if (k >= lo && k <= max) return k;
    }
    return Math.min(max, Math.max(lo, med));
  };
  const keys = e.sensors;
  const top = keys.reduce((a, k) => (e.zeta[k] < e.zeta[a] ? k : a), keys[0]);
  const topSurface = !!beh.get(top)?.surface_like;
  const Z = keys.map(() => new Float64Array(draws));
  const KS = new Float64Array(draws);
  const KD = new Float64Array(draws);
  const ZB = new Float64Array(draws);
  const logw = new Float64Array(draws);
  const s0 = e.edges.map((p) => p.sqrt_tau.p50);
  for (let d = 0; d < draws; d++) {
    const s = s0.map((v, i) => Math.max(0, v + e.sd[i] * R.normal())); // the map carries each pair's sign
    const zeta = [0, ...e.map[0].map((_, r) => e.map.reduce((acc, col, i) => acc + col[r] * s[i], 0))];
    const order = keys.map((_, i) => i).sort((a, b) => zeta[a] - zeta[b]);
    const zb = DEPTH.top_layer_cm[0] + R.uniform() * (DEPTH.top_layer_cm[1] - DEPTH.top_layer_cm[0]);
    const ks = logn(P.top, P.top_max); // a top layer of moss and peat conducts less than the soil below
    const kd = logn(P.below);
    // the shallowest sensor's depth: at the surface when it follows the air, otherwise anywhere in the top 40 cm
    let z = topSurface ? R.uniform() * 2.5 : R.uniform() * 40;
    Z[order[0]][d] = z;
    for (let j = 1; j < order.length; j++) {
      // each stretch between two sensors gets its own share of the layer's diffusivity (soils vary within a layer)
      const m = Math.exp(DEPTH.stretch_sd * R.normal());
      const dz = zeta[order[j]] - zeta[order[j - 1]];
      const a = Math.sqrt(ks * m);
      const b = Math.sqrt(kd * m);
      if (z < zb) {
        const cap = (zb - z) / a;
        z = dz <= cap ? z + dz * a : zb + (dz - cap) * b;
      } else z += dz * b;
      Z[order[j]][d] = z;
    }
    let lw = 0;
    keys.forEach((k, i) => {
      const zi = Z[i][d];
      if (zi > DEPTH.max_cm) lw = -Infinity;
      else if (!unknown.includes(k) && !(k === top && topSurface)) lw += Math.log(labelPrior(zi, depthOf(k)) || 1e-300);
    });
    KS[d] = ks;
    KD[d] = kd;
    ZB[d] = zb;
    logw[d] = lw;
  }
  const mx = Math.max(...logw);
  const w = Array.from(logw, (v) => Math.exp(v - mx));
  const W = w.reduce((a, c) => a + c, 0);
  const ess = W ** 2 / w.reduce((a, c) => a + c * c, 0);
  const q3 = (arr) => ({ p10: r2d(wQuantile(Array.from(arr), w, 0.1)), p50: r2d(wQuantile(Array.from(arr), w, 0.5)), p90: r2d(wQuantile(Array.from(arr), w, 0.9)) });
  const sensors = {};
  keys.forEach((k, i) => {
    const L = depthOf(k);
    const pr = Array.from(Z[i]).reduce((acc, z, d) => acc + w[d] * labelRight(z, L), 0) / W;
    sensors[k] = { depth_cm: q3(Z[i]), p_label_right: r2d(pr, 2) };
  });
  const toMm = (q) => ({ p10: r2d(q.p10 / 36, 2), p50: r2d(q.p50 / 36, 2), p90: r2d(q.p90 / 36, 2) });
  return { state, top, top_at_surface: topSurface, sensors, kappa_mm2_s: { top_layer: toMm(q3(KS)), below: toMm(q3(KD)) }, top_layer_cm: q3(ZB), ess: Math.round(ess) };
}

// ---------------------------------------------------------------- the whole check for one station
const VERDICT = {
  as_labelled: "As labelled",
  shallower: "Shallower than labelled",
  deeper: "Deeper than labelled",
  swapped: "Labels swapped",
  surface: "Reads like the surface",
  uncertain: "Not clear yet",
  unplaced: "Not placed",
};
export { VERDICT };

/**
 * Check every soil sensor's depth label from the heat flow between the sensors.
 * @param {object} record  station record (hourly soil temperatures)
 * @param {object[]} behaviour  learn.js sensorBehaviour() (how each sensor follows the air)
 * @param {{seed?:number, draws?:number, holdout?:boolean}} [o]
 * @returns {object} status "checked" | "not_1d" | "too_few", per-sensor depths and verdicts, the soil's
 *   diffusivity, the pairs, a one-sentence summary and a hold-out test of the method on this station.
 */
export function sensorDepths(record, behaviour = [], { seed = 7, draws = DEPTH.draws, holdout = true } = {}) {
  const V = record?.hourly?.values || {};
  const keys = Object.keys(V).filter((k) => /^soil_\d+$/.test(k)).sort((a, b) => depthOf(a) - depthOf(b));
  if (keys.length < 2) return null;
  const beh = new Map((behaviour || []).map((b) => [b.key, b]));
  const pairs = pairFits(record);
  const E = { thawed: embed(pairs.thawed), frozen: embed(pairs.frozen) };
  const hours = (st) => Math.max(0, ...pairs[st].map((p) => p.hours));
  const base = {
    method: "heat-pairs-1",
    pairs: [...pairs.thawed.map((p) => ({ state: "thawed", ...p })), ...pairs.frozen.map((p) => ({ state: "frozen", ...p }))],
    hours: { thawed: hours("thawed"), frozen: hours("frozen") },
  };
  const n = (st) => E[st]?.sensors.length || 0;
  const state = n("thawed") >= 2 && (n("thawed") >= n("frozen") || !E.frozen) ? "thawed" : n("frozen") >= 2 ? "frozen" : null;
  const sensorsOut = (fn) => keys.map((k) => ({ key: k, label_cm: depthOf(k), ...fn(k) }));
  if (!state) {
    const zc = keys.filter((k) => {
      const v = V[k].filter(finite);
      return v.length && v.filter((x) => Math.abs(x) <= 0.5).length > 0.6 * v.length;
    });
    return {
      ...base,
      status: "too_few",
      summary: zc.length
        ? `Not yet: the ${zc.map(depthOf).join(" and ")} cm sensor${zc.length > 1 ? "s have" : " has"} sat near 0 °C most of the time since installation, when freezing water carries the heat instead of conduction. The check runs once both sensors of a pair are thawed or frozen for 10 days.`
        : "Not yet: no pair of sensors has 10 days in a row both thawed or both frozen.",
      sensors: sensorsOut((k) => ({ verdict: "unplaced", text: "" })),
    };
  }
  const e = E[state];
  const other = E[state === "thawed" ? "frozen" : "thawed"];
  const consistent = e.residual <= 0.25 && sameOrder(e, other);
  if (!consistent) {
    return {
      ...base,
      status: "not_1d",
      state,
      residual: e.residual,
      summary:
        e.residual > 0.25
          ? "Can't check from heat flow here: the delays between the sensors do not add up the way heat moving straight down would (heat from the side, or water moving through the ground)."
          : "Can't check from heat flow here: the sensors' order differs between the thawed and frozen months, so heat is not moving straight down (a heated building nearby, or water moving through a gravel pad).",
      sensors: sensorsOut(() => ({ verdict: "unplaced", text: "" })),
    };
  }
  // labels the air-response check already doubts (learn.js: swapped, or a buried sensor that follows the
  // air) count for nothing here: heat flow alone places those sensors
  const doubted = new Set();
  for (const b of behaviour || []) {
    const swapNote = (b.notes || []).some((t) => /swapped/i.test(t));
    if ((b.surface_like && b.depth_cm > 0) || swapNote) doubted.add(b.key);
    if (swapNote) {
      const above = (behaviour || []).filter((x) => x.depth_cm < b.depth_cm && x.swing != null).sort((x, y) => (x.swing ?? 0) - (y.swing ?? 0))[0];
      if (above) doubted.add(above.key);
    }
  }
  const place = placeSensors(e, state, beh, { seed, draws, unknown: [...doubted] });
  // verdicts
  const out = keys.map((k) => {
    const L = depthOf(k);
    const s = place.sensors[k];
    const b = beh.get(k);
    if (!s) {
      const surface = !!(b && (b.surface_like || (b.swing ?? 0) >= 0.5));
      return { key: k, label_cm: L, verdict: surface ? "surface" : "unplaced", text: surface ? "Swings with the air and does not follow the soil below it: it reads like the ground surface or open air." : "Too few clean hours to place it." };
    }
    const { p10, p50, p90 } = s.depth_cm;
    const v = s.p_label_right >= 0.6 ? "as_labelled" : s.p_label_right < 0.2 && Math.abs(p50 - L) > DEPTH.tolerance_cm ? (p50 < L ? "shallower" : "deeper") : "uncertain";
    return { key: k, label_cm: L, depth_cm: s.depth_cm, p_label_right: s.p_label_right, verdict: v, range_text: `${Math.round(p10)}–${Math.round(p90)} cm` };
  });
  // swapped labels: A sits where B's label says, and B sits where A's label says (or reads like the surface when A says 0 cm)
  for (const a of out)
    for (const b of out) {
      if (a === b || !["shallower", "deeper"].includes(a.verdict) || a.swapped_with != null) continue;
      const aHoldsB = a.depth_cm && a.depth_cm.p10 - 3 <= b.label_cm && b.label_cm <= a.depth_cm.p90 + 3;
      const bHoldsA = b.depth_cm ? b.depth_cm.p10 - 3 <= a.label_cm && a.label_cm <= b.depth_cm.p90 + 3 && ["shallower", "deeper"].includes(b.verdict) : b.verdict === "surface" && a.label_cm === 0;
      if (aHoldsB && bHoldsA) {
        a.verdict = "swapped";
        b.verdict = "swapped";
        a.swapped_with = b.label_cm;
        b.swapped_with = a.label_cm;
      }
    }
  for (const s of out) {
    if (s.text) continue;
    const at = s.depth_cm ? `about ${Math.round(s.depth_cm.p50)} cm (${s.range_text})` : "";
    s.text =
      s.verdict === "as_labelled"
        ? `Sits where its label says: ${at}.`
        : s.verdict === "swapped"
          ? s.depth_cm
            ? `Sits at ${at}, where the ${s.swapped_with} cm label belongs: the two labels look swapped.`
            : `Reads like the ground surface, where the ${s.swapped_with} cm label belongs: the two labels look swapped.`
          : s.verdict === "shallower" || s.verdict === "deeper"
            ? `Sits at ${at}, ${s.verdict === "shallower" ? "shallower" : "deeper"} than its ${s.label_cm} cm label.`
            : `Probably near ${at}; the ${s.label_cm} cm label can't be confirmed or ruled out yet.`;
  }
  const swapped = out.filter((s) => s.verdict === "swapped");
  const off = out.filter((s) => s.verdict === "shallower" || s.verdict === "deeper");
  const surface = out.filter((s) => s.verdict === "surface" && !s.swapped_with);
  const placed = out.filter((s) => s.depth_cm);
  const parts = [];
  if (swapped.length >= 2) {
    const [a, b] = swapped.sort((x, y) => x.label_cm - y.label_cm);
    const deep = [a, b].find((s) => s.depth_cm && s.depth_cm.p50 > s.label_cm) || b;
    const top = [a, b].find((s) => s !== deep);
    if (deep.depth_cm) parts.push(
      `The ${a.label_cm} and ${b.label_cm} cm labels look swapped: the sensor labelled ${deep.label_cm} cm sits about ${Math.round(deep.depth_cm.p50)} cm deep (${deep.range_text})` +
        (top.depth_cm ? ` and the one labelled ${top.label_cm} cm about ${Math.round(top.depth_cm.p50)} cm (${top.range_text}).` : `, and the one labelled ${top.label_cm} cm reads like the ground surface.`)
    );
  }
  for (const s of off) parts.push(`The sensor labelled ${s.label_cm} cm sits about ${Math.round(s.depth_cm.p50)} cm deep (${s.range_text}).`);
  for (const s of surface) parts.push(`The sensor labelled ${s.label_cm} cm reads like the ground surface or open air.`);
  if (!parts.length) {
    const ok = placed.filter((s) => s.verdict === "as_labelled");
    parts.push(ok.length === placed.length ? `${placed.length === keys.length ? `All ${keys.length}` : `${placed.length} of ${keys.length}`} soil sensors sit where their labels say.` : `No label is clearly wrong; ${placed.length - ok.length} can't be confirmed yet.`);
  }
  // hold-out: hide each label that came out right, and see where the method puts that sensor
  let test = null;
  if (holdout) {
    const errs = [];
    for (const s of out.filter((x) => x.verdict === "as_labelled" && !(x.key === place.top && place.top_at_surface))) {
      const h = placeSensors(e, state, beh, { seed: seed + 1, draws: Math.round(draws / 3), unknown: [...doubted, s.key] });
      const z = h.sensors[s.key]?.depth_cm;
      if (z) errs.push({ key: s.key, label_cm: s.label_cm, estimate_cm: z.p50, range: [z.p10, z.p90], error_cm: r2d(z.p50 - s.label_cm), inside: z.p10 <= s.label_cm && s.label_cm <= z.p90 });
    }
    if (errs.length) {
      const abs = errs.map((x) => Math.abs(x.error_cm)).sort((a, b) => a - b);
      test = { n: errs.length, median_abs_error_cm: r2d(abs[Math.floor((abs.length - 1) / 2)]), inside: errs.filter((x) => x.inside).length, tests: errs };
    }
  }
  return {
    ...base,
    status: "checked",
    state,
    residual: e.residual,
    zeta: e.zeta,
    summary: parts.join(" "),
    sensors: out,
    kappa_mm2_s: place.kappa_mm2_s,
    top_layer_cm: place.top_layer_cm,
    top: { key: place.top, at_surface: place.top_at_surface },
    doubted: [...doubted],
    ess: place.ess,
    holdout: test,
  };
}

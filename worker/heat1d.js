// One-dimensional heat flow in the ground with freezing and thawing, for the freeze-back and
// tundra-opening forecasts (worker/freeze.js).
//
// Physics: conduction in a soil column, with the latent heat of the soil water released over a
// freezing curve (unfrozen water keeps part of it liquid below 0 °C). Solved in enthalpy form,
// implicit in time (backward Euler), with the energy-conserving modified Picard iteration of
// Celia et al. (1990): at convergence the change in enthalpy of every layer equals the heat that
// flowed in, so the zero curtain (weeks at about 0 °C while the water freezes) comes out of the
// physics rather than being imposed.
// Top: air temperature above a thermal resistance R (m²K/W): snow plus the moss/vegetation mat, the
// usual way to carry snow insulation in permafrost models. Bottom: fixed temperature T_b at 5 m
// (the mean ground temperature near the depth of zero annual amplitude).

export const L_VOL = 3.34e8; // latent heat of fusion per m³ of water, J/m³
export const C_DRY = 1.0e6; // dry soil (mineral-organic mix), J/m³K
export const C_WATER_ICE = 3.0e6; // between water (4.18e6) and ice (1.93e6), J/m³K
export const GRID = [0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.5, 0.6, 0.7, 0.85, 1.0, 1.25, 1.5, 2.0, 2.5, 3.0, 4.0, 5.0];

/**
 * Liquid fraction of the soil water at T (°C): 1 above 0 °C, then (1 − T/w)^−b. w (°C) sets how
 * quickly most of the water freezes (small in sand and gravel, larger in silt); b sets how much stays
 * liquid well below 0 °C.
 */
export const liquidFraction = (T, w, b) => (T >= 0 ? 1 : Math.pow(1 - T / w, -b));
const dLiquid = (T, w, b) => (T >= 0 ? 0 : (b / w) * Math.pow(1 - T / w, -b - 1));

/** Volumetric enthalpy (J/m³) relative to frozen-free water at 0 °C, its derivative, and conductivity. */
export const enthalpy = (T, p) => (C_DRY + p.theta * C_WATER_ICE) * T + L_VOL * p.theta * liquidFraction(T, p.w, p.b);
export const capacity = (T, p) => C_DRY + p.theta * C_WATER_ICE + L_VOL * p.theta * dLiquid(T, p.w, p.b);
export const conductivity = (T, p) => {
  const f = liquidFraction(T, p.w, p.b);
  return Math.pow(p.k_t, f) * Math.pow(p.k_f, 1 - f);
};

/** Control volumes of the grid: dz[i] is the layer thickness that node i stands for, h[i] the gap to node i+1. */
export function column(grid = GRID) {
  const n = grid.length;
  const h = grid.slice(1).map((z, i) => z - grid[i]);
  const dz = grid.map((_, i) => (i === 0 ? h[0] / 2 : i === n - 1 ? h[n - 2] / 2 : (h[i - 1] + h[i]) / 2));
  return { z: grid, h, dz, n };
}

// Thomas algorithm: a lower, b diagonal, c upper, d right side (all length m); overwrites nothing given
function tridiag(a, b, c, d) {
  const m = d.length;
  const cp = new Float64Array(m);
  const dp = new Float64Array(m);
  cp[0] = c[0] / b[0];
  dp[0] = d[0] / b[0];
  for (let i = 1; i < m; i++) {
    const den = b[i] - a[i] * cp[i - 1];
    cp[i] = c[i] / den;
    dp[i] = (d[i] - a[i] * dp[i - 1]) / den;
  }
  const x = new Float64Array(m);
  x[m - 1] = dp[m - 1];
  for (let i = m - 2; i >= 0; i--) x[i] = dp[i] - cp[i] * x[i + 1];
  return x;
}

// Enthalpy, its derivative (the apparent heat capacity) and the conductivity at T, from one power.
// p.lnK = ln(k_t/k_f) and p.Cs = C_DRY + θ·C_WATER_ICE are cached on the parameter object.
function prep(p) {
  if (p._prep) return p;
  p.Cs = C_DRY + p.theta * C_WATER_ICE;
  p.LT = L_VOL * p.theta;
  p.lnK = Math.log(p.k_t / p.k_f);
  p._prep = true;
  return p;
}
function props(T, p, out) {
  if (T >= 0) {
    out.H = p.Cs * T + p.LT;
    out.C = p.Cs;
    out.k = p.k_t;
    return out;
  }
  const x = 1 - T / p.w;
  const f = Math.pow(x, -p.b);
  out.H = p.Cs * T + p.LT * f;
  out.C = p.Cs + (p.LT * p.b * f) / (p.w * x);
  out.k = p.k_f * Math.exp(f * p.lnK);
  return out;
}

/** Temperature for a given enthalpy (the inverse of enthalpy(), which rises with T): safeguarded Newton from a guess. */
export function temperatureOf(H, p, guess = 0) {
  prep(p);
  if (H >= p.LT) return (H - p.LT) / p.Cs;
  const o = { H: 0, C: 0, k: 0 };
  let hi = 0;
  let lo = Math.min(-1e-9, (H - p.LT) / p.Cs); // enthalpy(lo) <= H since the latent part is at most LT
  let T = guess < 0 && guess > lo ? guess : 0.5 * lo;
  for (let i = 0; i < 60; i++) {
    props(T, p, o);
    const res = o.H - H;
    if (res > 0) hi = T;
    else lo = T;
    if (Math.abs(res) < 1e-4 * p.Cs * 1e-3 || hi - lo < 1e-9) return T;
    const Tn = T - res / o.C;
    T = Tn > lo && Tn < hi ? Tn : 0.5 * (lo + hi);
  }
  return T;
}

// One implicit step. The linear system is the energy-conserving form of Celia et al. (1990); its answer
// is taken as an enthalpy update and turned back into temperature, which keeps the iteration from
// jumping through the zero curtain when freezing is sharp.
function stepOnce(col, Told, Ta, R, dt, p, maxIter) {
  prep(p);
  const { h, dz, n } = col;
  const m = n - 1; // unknowns: every node but the bottom one
  const Tm = Float64Array.from(Told);
  Tm[n - 1] = p.T_b;
  const a = new Float64Array(m);
  const b = new Float64Array(m);
  const c = new Float64Array(m);
  const d = new Float64Array(m);
  const Hold = new Float64Array(m);
  const Hm = new Float64Array(m);
  const Cm = new Float64Array(m);
  const km = new Float64Array(n);
  const o = { H: 0, C: 0, k: 0 };
  for (let i = 0; i < m; i++) Hold[i] = props(Told[i], p, o).H;
  for (let it = 0; it < maxIter; it++) {
    for (let i = 0; i < n; i++) {
      props(Tm[i], p, o);
      km[i] = o.k;
      if (i < m) {
        Hm[i] = o.H;
        Cm[i] = o.C;
      }
    }
    for (let i = 0; i < m; i++) {
      const cap = dz[i] / dt;
      let diag = cap * Cm[i];
      let rhs = cap * (Cm[i] * Tm[i] - Hm[i] + Hold[i]);
      if (i === 0) {
        diag += 1 / R;
        rhs += Ta / R;
        a[i] = 0;
      } else {
        const g = (0.5 * (km[i - 1] + km[i])) / h[i - 1];
        diag += g;
        a[i] = -g;
      }
      const g2 = (0.5 * (km[i] + km[i + 1])) / h[i];
      diag += g2;
      if (i + 1 === n - 1) {
        rhs += g2 * p.T_b;
        c[i] = 0;
      } else c[i] = -g2;
      b[i] = diag;
      d[i] = rhs;
    }
    const x = tridiag(a, b, c, d);
    let change = 0;
    for (let i = 0; i < m; i++) {
      const Tn = temperatureOf(Hm[i] + Cm[i] * (x[i] - Tm[i]), p, x[i]);
      change = Math.max(change, Math.abs(x[i] - Tm[i]));
      Tm[i] = Tn;
    }
    if (!Number.isFinite(change)) return null;
    if (change < 1e-4) return Tm;
  }
  return null;
}

/**
 * Advance the column by dt seconds with air temperature Ta (°C) above resistance R (m²K/W).
 * Halves the step where the iteration does not settle (sharp freezing fronts), down to dt/16.
 * @param {{z,h,dz,n}} col  from column()
 * @param {Float64Array|number[]} T  node temperatures, °C (the last one is the bottom, held at p.T_b)
 * @param {{theta,k_t,k_f,w,b,T_b}} p  soil water content (m³/m³), thawed and frozen conductivity
 *   (W/mK), freezing-curve scale (°C) and shape, and bottom temperature (°C)
 */
export function step(col, T, Ta, R, dt, p, depth = 0) {
  const out = stepOnce(col, T, Ta, R, dt, p, 30);
  if (out) return out;
  if (depth >= 4) {
    const last = stepOnce(col, T, Ta, R, dt, p, 200);
    if (last) return last;
    throw new Error("heat1d: the freezing iteration did not settle");
  }
  const half = step(col, T, Ta, R, dt / 2, p, depth + 1);
  return step(col, half, Ta, R, dt / 2, p, depth + 1);
}

/** Heat stored in the column (J/m²) relative to 0 °C water, for energy checks. */
export const storedHeat = (col, T, p) => col.dz.reduce((s, dz, i) => s + dz * enthalpy(T[i], p), 0);

/** Temperature at depth z (m) by linear interpolation between nodes. */
export function atDepth(col, T, z) {
  const g = col.z;
  if (z <= g[0]) return T[0];
  for (let i = 1; i < g.length; i++) if (z <= g[i]) return T[i - 1] + ((T[i] - T[i - 1]) * (z - g[i - 1])) / (g[i] - g[i - 1]);
  return T[g.length - 1];
}

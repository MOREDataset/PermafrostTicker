// Frozen-ground calculations for the site report: Kersten soil thermal conductivity, the Stefan
// thaw/frost depth estimate, n-factors, the 0 °C depth in a measured profile and zero-curtain spells.
// Plain JavaScript with no browser APIs, so the unit tests can run it in Node.

export const LATENT_HEAT_ICE = 333.7e3; // J/kg
const BTU_IN = 0.1442; // 1 Btu·in/(ft²·h·°F) in W/(m·K)
const LB_FT3 = 0.062428; // 1 kg/m³ in lb/ft³

/**
 * Kersten (1949) empirical thermal conductivity, W/(m·K).
 * @param {"silt-clay"|"sand"} soil  Kersten's two groups (sand: roughly >50% sand)
 * @param {"frozen"|"unfrozen"} state
 * @param {number} w  gravimetric water content, % of dry mass
 * @param {number} rhoD  dry density, kg/m³
 * Fitted to mineral soils at Minnesota; not valid for peat/organic soils, and silt-clay needs w ≥ 7 %,
 * sand w ≥ 1 %. Field values are often higher (Farouki 1981, CRREL Monograph 81-1).
 */
export function kersten(soil, state, w, rhoD) {
  const g = rhoD * LB_FT3; // lb/ft³
  let k;
  if (soil === "sand") {
    k = state === "frozen" ? 0.076 * 10 ** (0.013 * g) + 0.032 * 10 ** (0.0146 * g) * w : (0.7 * Math.log10(w) + 0.4) * 10 ** (0.01 * g);
  } else {
    k = state === "frozen" ? 0.01 * 10 ** (0.022 * g) + 0.085 * 10 ** (0.008 * g) * w : (0.9 * Math.log10(w) - 0.2) * 10 ** (0.01 * g);
  }
  const minW = soil === "sand" ? 1 : 7;
  return { k: k * BTU_IN, valid: w >= minW && rhoD >= 1000 && rhoD <= 2200, minW };
}

/** Volumetric latent heat of the soil water, J/m³. */
export const latentHeat = (rhoD, w) => LATENT_HEAT_ICE * rhoD * (w / 100);

/**
 * Stefan solution for the depth of thaw (or frost) penetration, in metres:
 *   Z = sqrt(2 · k · n · I · 86400 / L)
 * with I the air thawing (or freezing) index in °C·days, n the n-factor that converts it to a surface
 * index, k the thawed (or frozen) conductivity and L the volumetric latent heat. Ignores sensible heat,
 * so it overestimates; TM 5-852-6's modified Berggren method applies a correction λ < 1.
 */
export function stefanDepth({ index, n = 1, k, rhoD, w }) {
  const L = latentHeat(rhoD, w);
  if (!(index > 0 && n > 0 && k > 0 && L > 0)) return null;
  return Math.sqrt((2 * k * n * index * 86400) / L);
}

/** n-factor: surface (or shallow soil) degree-days over air degree-days for the same period. */
export const nFactor = (surfaceDD, airDD) => (airDD > 0 && surfaceDD != null ? surfaceDD / airDD : null);

/**
 * Depth of the 0 °C isotherm in a measured profile, by linear interpolation between sensors.
 * Returns {depth_cm, note}: the first crossing from the top, or a note when the whole profile is on
 * one side of 0 °C.
 */
export function zeroDepth(depths, temps) {
  const pts = depths.map((d, i) => [d, temps[i]]).filter(([, t]) => t != null && Number.isFinite(t)).sort((a, b) => a[0] - b[0]);
  if (pts.length < 2) return { depth_cm: null, note: "not enough sensors reporting" };
  for (let i = 0; i < pts.length - 1; i++) {
    const [d1, t1] = pts[i];
    const [d2, t2] = pts[i + 1];
    if (t1 === 0) return { depth_cm: d1, note: "" };
    if ((t1 < 0 && t2 > 0) || (t1 > 0 && t2 < 0)) {
      return { depth_cm: d1 + ((0 - t1) * (d2 - d1)) / (t2 - t1), note: t1 < 0 ? "frozen above, unfrozen below" : "thawed above, frozen below" };
    }
  }
  const deepest = pts.at(-1)[0];
  if (pts.every(([, t]) => t < 0)) return { depth_cm: null, note: `whole profile below 0 °C (frozen to at least ${deepest} cm)` };
  if (pts.every(([, t]) => t > 0)) return { depth_cm: null, note: `whole profile above 0 °C (no frost above ${deepest} cm)` };
  return { depth_cm: pts.at(-1)[1] === 0 ? deepest : null, note: "" };
}

/**
 * Zero-curtain spells: at least `minDays` consecutive daily means within ±`tol` °C of 0.
 * @param {string[]} dates
 * @param {(number|null)[]} means
 */
export function zeroCurtains(dates, means, { tol = 0.5, minDays = 3 } = {}) {
  const out = [];
  let run = null;
  const close = () => {
    if (run && run.days >= minDays) out.push(run);
    run = null;
  };
  for (let i = 0; i < dates.length; i++) {
    const v = means[i];
    if (v != null && Math.abs(v) <= tol) {
      if (!run) run = { start: dates[i], end: dates[i], days: 0 };
      run.end = dates[i];
      run.days += 1;
    } else close();
  }
  close();
  return out;
}

/** Sums of freezing and thawing degree-days of daily means (°C·days), and how many days counted. */
export function degreeDays(means) {
  let fdd = 0;
  let tdd = 0;
  let n = 0;
  for (const v of means) {
    if (v == null || Number.isNaN(v)) continue;
    n++;
    if (v < 0) fdd -= v;
    else tdd += v;
  }
  return { fdd, tdd, n };
}

/** USDA soil texture class from sand, silt and clay percentages (normalised to 100). */
export function usdaTexture(sand, silt, clay) {
  if (![sand, silt, clay].every((v) => v != null && Number.isFinite(v))) return null;
  const tot = sand + silt + clay;
  if (tot <= 0) return null;
  const [sa, si, cl] = [sand, silt, clay].map((v) => (100 * v) / tot);
  if (si + 1.5 * cl < 15) return "sand";
  if (si + 1.5 * cl >= 15 && si + 2 * cl < 30) return "loamy sand";
  if ((cl >= 7 && cl < 20 && sa > 52 && si + 2 * cl >= 30) || (cl < 7 && si < 50 && si + 2 * cl >= 30)) return "sandy loam";
  if (cl >= 7 && cl < 27 && si >= 28 && si < 50 && sa <= 52) return "loam";
  if ((si >= 50 && cl >= 12 && cl < 27) || (si >= 50 && si < 80 && cl < 12)) return "silt loam";
  if (si >= 80 && cl < 12) return "silt";
  if (cl >= 20 && cl < 35 && si < 28 && sa > 45) return "sandy clay loam";
  if (cl >= 27 && cl < 40 && sa > 20 && sa <= 45) return "clay loam";
  if (cl >= 27 && cl < 40 && sa <= 20) return "silty clay loam";
  if (cl >= 35 && sa > 45) return "sandy clay";
  if (cl >= 40 && si >= 40) return "silty clay";
  if (cl >= 40 && sa <= 45 && si < 40) return "clay";
  return null;
}

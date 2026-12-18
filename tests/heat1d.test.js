import { test } from "node:test";
import assert from "node:assert/strict";
import { column, step, storedHeat, liquidFraction, temperatureOf, enthalpy, L_VOL, C_DRY, C_WATER_ICE } from "../worker/heat1d.js";

const fine = () => {
  const grid = [];
  for (let z = 0; z <= 2.0001; z += 0.02) grid.push(+z.toFixed(3));
  return column(grid);
};

test("heat1d: a freezing front follows the Neumann solution and energy is conserved", () => {
  const col = fine();
  const p = { theta: 0.4, k_t: 2, k_f: 2, w: 0.01, b: 3, T_b: 0 };
  let T = new Float64Array(col.n).fill(0);
  const dt = 6 * 3600;
  const R = 1e-4; // surface held at the air temperature
  const H0 = storedHeat(col, T, p);
  let energyIn = 0;
  for (let s = 0; s < 4 * 10; s++) {
    const Tn = step(col, T, -10, R, dt, p);
    energyIn += ((-10 - Tn[0]) / R) * dt + ((2 * (p.T_b - Tn[col.n - 2])) / col.h[col.n - 2]) * dt;
    T = Tn;
  }
  const dH = storedHeat(col, T, p) - H0;
  assert.ok(Math.abs(energyIn - dH) / Math.abs(dH) < 1e-6, `energy in ${energyIn} vs stored ${dH}`);
  let front = 0;
  for (let i = 0; i < col.n; i++) if (liquidFraction(T[i], p.w, p.b) < 0.5) front = col.z[i];
  // Neumann: X = 2λ√(κt) with λ from the transcendental equation; Stefan number here is 0.165,
  // which puts the front 2-3% short of the quasi-steady √(2kΔT t / Lθ) = 0.508 m after 10 days
  const quasi = Math.sqrt((2 * 2 * 10 * 10 * 86400) / (L_VOL * 0.4));
  assert.ok(front > 0.9 * quasi && front < 1.01 * quasi, `front ${front} m vs ${quasi.toFixed(3)} m`);
});

test("heat1d: a column at the air temperature stays there; temperature and enthalpy invert", () => {
  const col = column();
  const p = { theta: 0.3, k_t: 1.2, k_f: 1.8, w: 0.05, b: 0.7, T_b: -2 };
  const T = new Float64Array(col.n).fill(-2);
  const Tn = step(col, T, -2, 0.2, 86400, p);
  Tn.forEach((v) => assert.ok(Math.abs(v + 2) < 1e-6));
  for (const t of [-15, -2, -0.3, -0.01, 0, 3]) assert.ok(Math.abs(temperatureOf(enthalpy(t, p), p, 0) - t) < 1e-5, `T ${t}`);
  assert.equal(C_DRY + 0.3 * C_WATER_ICE > 0, true);
});

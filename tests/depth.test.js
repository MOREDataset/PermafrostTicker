import test from "node:test";
import assert from "node:assert/strict";
import { erfc, sensorDepths, embed } from "../worker/depth.js";

// A column of uniform soil (diffusivity kappa, cm²/h) under a surface whose temperature is a sum of
// daily and weather-length waves: each wave reaches depth z damped by e^(−z/d) and delayed by z/d,
// d = √(2κ/ω). Exact heat-equation temperatures, rounded to 0.001 °C like a logger.
function column({ depths, kappa = 20, hours = 1400, mean = 15, amp = 1, seed = 5, start = 0 }) {
  let a = seed;
  const rnd = () => ((a = (a * 16807) % 2147483647) / 2147483647);
  const waves = [[24, 5], [80, 3], [170, 2], [40, 1.5], [120, 1.5], [60, 1]].map(([P, A]) => ({ w: (2 * Math.PI) / P, A: A * amp, ph: rnd() * 2 * Math.PI }));
  const at = (z, t) => mean + waves.reduce((s, h) => {
    const d = Math.sqrt((2 * kappa) / h.w);
    return s + h.A * Math.exp(-z / d) * Math.cos(h.w * (t + start) - z / d + h.ph);
  }, 0);
  const values = {};
  for (const [key, z] of depths) values[key] = Array.from({ length: hours }, (_, t) => Math.round(at(z, t) * 1000) / 1000);
  return values;
}
const record = (values) => ({ hourly: { start: "2026-08-01T00:00:00Z", step_ms: 3600000, values } });
const LABELLED = [["soil_0", 0], ["soil_15", 15], ["soil_30", 30], ["soil_50", 50]];

test("depths: erfc matches its table values", () => {
  assert.ok(Math.abs(erfc(0) - 1) < 1e-6);
  assert.ok(Math.abs(erfc(0.5) - 0.4795) < 1e-4);
  assert.ok(Math.abs(erfc(1) - 0.1573) < 1e-4);
  assert.ok(Math.abs(erfc(-1) - 1.8427) < 1e-4);
});

test("depths: √τ adds up along a column and the sensors fall in place", () => {
  const p = (upper, lower, s) => ({ upper, lower, r2: 0.95, r2_reverse: 0.2, directed: true, sqrt_tau: { p10: s * 0.97, p50: s, p90: s * 1.03 } });
  const e = embed([p("soil_0", "soil_15", 3), p("soil_15", "soil_30", 2), p("soil_0", "soil_30", 5)]);
  assert.deepEqual(e.sensors, ["soil_0", "soil_15", "soil_30"]);
  assert.ok(Math.abs(e.zeta.soil_15 - 3) < 0.05 && Math.abs(e.zeta.soil_30 - 5) < 0.05);
  assert.ok(e.residual < 0.02);
});

test("depths: a column buried as labelled comes out as labelled", () => {
  const d = sensorDepths(record(column({ depths: LABELLED })), [], { draws: 8000 });
  assert.equal(d.status, "checked");
  for (const s of d.sensors) {
    assert.equal(s.verdict, "as_labelled", `${s.key}: ${s.text}`);
    assert.ok(Math.abs(s.depth_cm.p50 - s.label_cm) <= 5, `${s.key} at ${s.depth_cm.p50}`);
  }
  // the true diffusivity, 20 cm²/h = 0.56 mm²/s, lies in the learned range below the top layer
  assert.ok(d.kappa_mm2_s.below.p10 <= 0.56 && 0.56 <= d.kappa_mm2_s.below.p90 * 1.15);
  assert.ok(d.holdout && d.holdout.median_abs_error_cm <= 6);
});

test("depths: swapped 0 and 15 cm labels are found, and the buried one is placed near 15 cm", () => {
  // the logger's soil_0 channel is really at 15 cm, soil_15 really at the surface
  const v = column({ depths: [["soil_0", 15], ["soil_15", 0], ["soil_30", 30], ["soil_50", 50]] });
  const behaviour = [
    { key: "soil_0", depth_cm: 0, swing: 0.1, surface_like: false, notes: [] },
    { key: "soil_15", depth_cm: 15, swing: 0.9, surface_like: true, notes: ["Swings 9 times more than the sensor labelled 0 cm above it: the two labels may be swapped."] },
  ];
  const d = sensorDepths(record(v), behaviour, { draws: 8000 });
  const by = Object.fromEntries(d.sensors.map((s) => [s.key, s]));
  assert.equal(by.soil_0.verdict, "swapped");
  assert.equal(by.soil_15.verdict, "swapped");
  assert.ok(by.soil_0.depth_cm.p50 >= 9 && by.soil_0.depth_cm.p50 <= 21, `soil_0 at ${by.soil_0.depth_cm.p50}`);
  assert.equal(by.soil_30.verdict, "as_labelled");
  assert.match(d.summary, /0 and 15 cm labels look swapped/);
});

test("depths: no check while a sensor sits in the zero curtain, none when heat does not flow straight down", () => {
  const v = column({ depths: LABELLED.slice(0, 2), hours: 900 });
  v.soil_15 = v.soil_15.map((x) => 0.05 * Math.sin(x)); // stuck near 0 °C
  const d = sensorDepths(record(v), [], { draws: 2000 });
  assert.equal(d.status, "too_few");
  assert.match(d.summary, /15 cm sensor has sat near 0 °C/);

  // thawed months in label order, frozen months with the 15 and 30 cm channels exchanged
  const th = column({ depths: LABELLED, hours: 1000 });
  const fr = column({ depths: [["soil_0", 0], ["soil_15", 30], ["soil_30", 15], ["soil_50", 50]], hours: 1000, mean: -12, kappa: 35, start: 1000 });
  const both = Object.fromEntries(Object.keys(th).map((k) => [k, [...th[k], ...fr[k]]]));
  const n = sensorDepths(record(both), [], { draws: 2000 });
  assert.equal(n.status, "not_1d");
  assert.match(n.summary, /order differs between the thawed and frozen months/);
});

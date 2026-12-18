import { test } from "node:test";
import assert from "node:assert/strict";
import { batteryFilter, batteryDays, lastSwap, sunIndex } from "../worker/battery.js";

const HOUR = 3600000;
// hourly readings: a resting voltage that falls `slope` V a day, one dip a day under load
function record({ days = 40, v0 = 12.0, slope = -0.01, dip = 0.4, start = "2026-11-01", external = false, jumpOn = null }) {
  const t = [];
  const volts = [];
  const t0 = Date.parse(start + "T00:00:00Z") + 9 * HOUR + 2 * 60000;
  for (let d = 0; d < days; d++)
    for (let h = 0; h < 24; h++) {
      t.push(t0 + (d * 24 + h) * HOUR);
      const rest = (jumpOn != null && d >= jumpOn ? 0.8 : 0) + v0 + slope * d;
      volts.push(external ? 14.6 : h === 6 ? rest - dip : rest);
    }
  const date = Array.from({ length: days }, (_, d) => new Date(Date.parse(start) + d * 86400000).toISOString().slice(0, 10));
  return { battery: { t, volts, amps: volts.map(() => -0.2) }, daily: { date, air: { mean: date.map(() => -20) } } };
}

test("battery: the Kalman trend finds a steady fall and the runs put the dip at 10.9 V on time", () => {
  const out = batteryFilter({ record: record({}), lat: 66.1, N: 800, seed: 3 });
  assert.ok(Math.abs(out.trend_v_per_week.p50 + 0.07) < 0.02, `trend ${out.trend_v_per_week.p50}`);
  assert.ok(Math.abs(out.dips_v.median - 0.4) < 0.01);
  // 12.0 − 0.01 d − 0.4 = 10.9 on day 70, 30 days after the last day (10 Dec)
  const err = (Date.parse(out.silent.median_date) - Date.parse("2027-01-09")) / 86400000;
  assert.ok(Math.abs(err) <= 12, `median ${out.silent.median_date}`);
  // the slope may wander and the sun returns: some runs last past the 90 days (no 90% date then)
  assert.ok(out.silent.p10_date <= out.silent.median_date && (out.silent.p90_date == null || out.silent.median_date <= out.silent.p90_date));
  assert.ok(out.silent.p_within > 0.6 && out.silent.p_within < 0.95, `p ${out.silent.p_within}`);
  assert.equal(out.ahead.length, 30);
});

test("battery: a charger is named, a swap restarts the record, the sun index has a polar night", () => {
  assert.equal(batteryFilter({ record: record({ external: true }), lat: 68.6 }).external_power, true);
  const days = batteryDays(record({ jumpOn: 20 }));
  assert.equal(days[lastSwap(days, 67.7)].day, "2026-11-21");
  assert.equal(sunIndex("2026-12-21", 71.3), 0);
  assert.ok(Math.abs(sunIndex("2026-03-21", 65) - 1) < 0.03);
});

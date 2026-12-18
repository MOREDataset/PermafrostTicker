import test from "node:test";
import assert from "node:assert/strict";
import { buildRecord } from "../worker/record.js";
import {
  ridgeFit,
  predict,
  theilSen,
  dailySeries,
  fitSoilModel,
  hindcast,
  selectSoilModel,
  soilForecast,
  persistenceForecast,
  biasCorrect,
  ensembleMembers,
  accessIndicator,
  batteryOutlook,
  sensorChecks,
  maintenancePriority,
  rng,
} from "../worker/decide.js";

const st = {
  id: "TEST02",
  region: "Northern Foothills, Brooks Range",
  soil_channels: [
    { channel: 1, depth_cm: 0 },
    { channel: 2, depth_cm: 15 },
    { channel: 3, depth_cm: 30 },
    { channel: 4, depth_cm: 50 },
  ],
};

/**
 * A synthetic station: air cools through the autumn with weather swings, and each soil depth relaxes
 * towards a running mean of the air, more slowly with depth and much more slowly near 0 °C.
 */
function synthetic({ days = 80, swap = false } = {}) {
  const R = rng(3);
  const t0 = Date.parse("2026-09-25T00:15:00-09:00");
  const K = { 0: [0.5, 1], 15: [0.25, 3], 30: [0.12, 7], 50: [0.06, 15] };
  const air = [];
  for (let d = 0; d < days; d++) air.push(5 - 0.45 * d + 6 * Math.sin((2 * Math.PI * d) / 9) + R.normal());
  const soil = {};
  for (const [depth, [k, tau]] of Object.entries(K)) {
    let e = air[0];
    let s = 4;
    soil[depth] = air.map((a) => {
      e += (a - e) / tau;
      const kEff = k * (1 - 0.85 * Math.exp(-((s / 0.6) ** 2)));
      s = s + kEff * (e - s) + 0.02 * R.normal();
      return s;
    });
  }
  const rows = [];
  for (let d = 0; d < days; d++) {
    for (let q = 0; q < 96; q++) {
      const ms = t0 + (d * 96 + q) * 15 * 60000;
      const ts = new Date(ms - 9 * 3600000).toISOString().slice(0, 19).replace("T", " ");
      const diurnal = Math.sin((2 * Math.PI * q) / 96);
      const row = { TIMESTAMP: ts, AirT_Primary_C: +(air[d] + 2 * diurnal).toFixed(3), RH: 80 };
      const amp = { 0: 0.8, 15: 0.2, 30: 0.05, 50: 0.01 };
      for (const c of st.soil_channels) {
        const a = swap && c.depth_cm === 15 ? 1.6 : swap && c.depth_cm === 0 ? 0.2 : amp[c.depth_cm];
        row[`SoilT_${c.channel}_C`] = +(soil[c.depth_cm][d] + a * diurnal).toFixed(3);
      }
      rows.push(row);
    }
  }
  return { rows, air, soil };
}

test("ridge regression recovers a linear relation", () => {
  const R = rng(1);
  const X = [];
  const y = [];
  for (let i = 0; i < 200; i++) {
    const x = [R.normal(), R.normal() * 3, R.normal()];
    X.push(x);
    y.push(2 + 0.5 * x[0] - 0.2 * x[1] + 0.01 * R.normal());
  }
  const m = ridgeFit(X, y, 1e-6);
  assert.ok(Math.abs(m.intercept - 2) < 0.01);
  assert.ok(Math.abs(m.coef[0] - 0.5) < 0.01);
  assert.ok(Math.abs(m.coef[1] + 0.2) < 0.01);
  assert.ok(Math.abs(m.coef[2]) < 0.01);
  assert.ok(Math.abs(predict(m, [1, 1, 1]) - 2.3) < 0.02);
});

test("Theil-Sen ignores outliers", () => {
  const x = Array.from({ length: 14 }, (_, i) => i);
  const y = x.map((v) => 12.8 - 0.03 * v);
  y[5] = 9; // one bad day
  const ts = theilSen(x, y);
  assert.ok(Math.abs(ts.slope + 0.03) < 0.002, `slope ${ts.slope}`);
  assert.ok(ts.lo <= ts.slope && ts.slope <= ts.hi);
});

test("learned soil model beats persistence and forecasts from an ensemble", () => {
  const { rows } = synthetic();
  const rec = buildRecord(st, rows);
  const s = dailySeries(rec);
  assert.equal(s.depths.length, 4);
  for (const d of [15, 30]) {
    const m = fitSoilModel(s, d);
    assert.ok(m.ok, `fit at ${d} cm: ${m.reason}`);
    assert.ok(m.sigma_c < 0.3, `sigma ${m.sigma_c}`);
    const h = hindcast(s, d);
    const week = h.rows.find((r) => r.lead_days === 7);
    assert.ok(week.n > 5);
    assert.ok(week.mae_c < week.persistence_mae_c, `7-day MAE ${week.mae_c} vs persistence ${week.persistence_mae_c}`);
  }
  // a cold ensemble: every member near -30 °C for two weeks
  const R = rng(5);
  const last = s.dates.at(-1);
  const dates = Array.from({ length: 16 }, (_, k) => new Date(Date.parse(last + "T00:00:00Z") + (k - 2) * 86400000).toISOString().slice(0, 10));
  const j = { daily: { time: dates, temperature_2m_mean: dates.map(() => -30) } };
  for (let m = 1; m <= 10; m++) j.daily[`temperature_2m_mean_member${String(m).padStart(2, "0")}`] = dates.map(() => -30 + 2 * R.normal());
  const ens = ensembleMembers(j);
  assert.equal(ens.members.length, 11);
  const bc = biasCorrect(ens, s);
  assert.ok(bc.overlap_days >= 1);
  const m30 = fitSoilModel(s, 30);
  const fc = soilForecast(s, 30, m30, bc.ens, { horizon: 14 });
  assert.equal(fc.days.length, 13); // ensemble ends 13 days after the last soil value
  assert.equal(fc.trajectories, 44);
  for (const d of fc.days) assert.ok(d.p10 <= d.p50 && d.p50 <= d.p90);
  assert.ok(fc.days.at(-1).p50 < fc.last_obs_c, "cooling under a cold forecast");
  for (let i = 1; i < fc.days.length; i++) assert.ok(fc.days[i].p_reach_le_0 >= fc.days[i - 1].p_reach_le_0);
  const sel = selectSoilModel(s, 30);
  assert.ok(sel.ok && sel.hindcast && typeof sel.beats_persistence === "boolean");
  assert.equal(sel.candidates.length, 2);
  const pf = persistenceForecast(s, 30, { horizon: 10 });
  assert.equal(pf.days.length, 10);
  assert.ok(pf.method.startsWith("persistence"));
  const acc = accessIndicator(st, s, fc, 30);
  assert.equal(acc.applies, true);
  assert.equal(acc.criteria.snow_cm, 23);
  assert.equal(acc.snow.met, true);
  assert.equal(typeof acc.soil.met, "boolean");
});

test("battery outlook projects days to the thresholds", () => {
  const t = [];
  const volts = [];
  const start = Date.parse("2026-12-01T01:00:00-09:00");
  for (let h = 0; h < 16 * 24; h++) {
    t.push(start + h * 3600000);
    volts.push(12.7 - (0.03 * h) / 24 + 0.15 * Math.sin((2 * Math.PI * h) / 24));
  }
  const now = start + 16 * 86400000;
  const b = batteryOutlook({ t, volts }, { now });
  assert.equal(b.status, "declining");
  assert.ok(Math.abs(b.slope_v_per_day + 0.03) < 0.005, `slope ${b.slope_v_per_day}`);
  // trend now ~12.7-0.15-0.03*16 = 12.07, already below 12.2
  assert.equal(b.to_warn.already, true);
  assert.ok(b.to_cutoff.days > 25 && b.to_cutoff.days < 45, `cutoff in ${b.to_cutoff.days} days`);
  const flat = batteryOutlook({ t, volts: t.map(() => 13.1) }, { now });
  assert.notEqual(flat.status, "declining");
  assert.equal(flat.to_warn, undefined);
  // steady but nearly empty (DYTF20 on 17 Dec 2026: 11.21 V, no clear decline): the level still counts
  const low = batteryOutlook({ t, volts: t.map((x, h) => 11.25 + 0.05 * Math.sin((2 * Math.PI * h) / 24)) }, { now });
  assert.notEqual(low.status, "declining");
  assert.equal(low.to_warn.already, true);
  assert.equal(maintenancePriority({ time: "x", age_min: 20 }, low, []).level, "high");
  assert.match(maintenancePriority({ time: "x", age_min: 20 }, low, []).reasons[0], /^battery daily low 11\.\d\d V, near the 11\.0 V cutoff$/);
  assert.equal(maintenancePriority({ time: "x", age_min: 20 }, { latest_v: 11.9, trend_now_v: 11.95, to_warn: { already: true } }, []).level, "medium");
});

test("sensor checks flag swapped depths, and priority ranks a silent station first", () => {
  const { rows } = synthetic({ swap: true });
  const rec = buildRecord(st, rows);
  const checks = sensorChecks(rec, st);
  assert.ok(checks.some((c) => c.code === "depth-order" || c.code === "depth-swing"), JSON.stringify(checks));
  // swapped channels also invert the daily swing, which only a wiring or depth error can do: a warning
  assert.ok(checks.some((c) => c.code === "depth-swing" && c.level === "warn"), JSON.stringify(checks));
  const ok = sensorChecks(buildRecord(st, synthetic().rows), st);
  assert.ok(!ok.some((c) => c.code === "depth-order" || c.code === "depth-swing"), JSON.stringify(ok));
  assert.equal(maintenancePriority({ time: "2026-12-15T14:00:00-09:00", age_min: 3000 }, null, []).level, "critical");
  assert.equal(maintenancePriority({ time: "x", age_min: 20 }, { to_cutoff: { days: 20 }, to_warn: { already: true } }, []).level, "high");
  assert.equal(maintenancePriority({ time: "x", age_min: 20 }, { to_cutoff: { days: null }, to_warn: { days: null } }, [{ level: "ok" }]).level, "low");
});

test("air jumps count only when the second air sensor does not see them", () => {
  const { rows } = synthetic();
  // a real weather change: both sensors drop 8 °C for a few hours; a fault: only the primary jumps
  const n = rows.length;
  const both = rows.map((r, i) => {
    const drop = i > n - 40 && i < n - 30 ? -8 : 0;
    return { ...r, AirT_Primary_C: r.AirT_Primary_C + drop, AirT_Secondary_C: r.AirT_Primary_C + 0.4 + drop };
  });
  const recBoth = buildRecord(st, both);
  assert.ok(recBoth.hourly.values.air2, "second air sensor read");
  assert.ok(!sensorChecks(recBoth, st).some((c) => c.code === "air-spikes"), "a change both sensors saw is weather");
  const one = both.map((r, i) => (i > n - 20 && i < n - 15 ? { ...r, AirT_Primary_C: r.AirT_Primary_C + 9 } : r));
  const flagged = sensorChecks(buildRecord(st, one), st).find((c) => c.code === "air-spikes");
  assert.ok(flagged && flagged.level === "warn", "a jump only the primary made is flagged");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { snowDepth, readProfile, networkPrior, learnedFrom, installWindow, wquantile, senTrend, simulate, summarise } from "../worker/thawwindow.js";

// a synthetic interior-Alaska climate: mean −5 °C, ±18 °C seasonal swing peaking mid-July, snow in winter
function climate(years = 6, mean = -5, amp = 18) {
  const time = [];
  const t = [];
  const s = [];
  for (let d = Date.UTC(2015, 0, 1); d <= Date.UTC(2015 + years - 1, 11, 31); d += 864e5) {
    const ymd = new Date(d).toISOString().slice(0, 10);
    const doy = (d - Date.UTC(new Date(d).getUTCFullYear(), 0, 1)) / 864e5;
    const T = mean + amp * Math.sin((2 * Math.PI * (doy - 105)) / 365);
    time.push(ymd);
    t.push(T);
    s.push(T < 0 ? 0.5 : 0);
  }
  return { time, t, s };
}

test("snow builds below 0 °C and melts above", () => {
  const h = snowDepth([-5, -5, -5, 10, 10], [7, 7, 0, 0, 0]);
  assert.ok(h[1] > h[0] && h[2] === h[1]);
  assert.ok(Math.abs(h[1] - 0.1) < 1e-9); // 14 cm of new snow = 20 mm water = 10 cm at 200 kg/m³
  assert.equal(h[4], 0);
});

test("profile reading: crust, soft layer and thaw depth", () => {
  // nodes at 0, 5, 10, 15, 20, 25, 30, 35, 40, 50, 60, 70, 85, 100 cm ... 500 cm
  const summer = [6, 5, 4, 3, 2.5, 2, 1.5, 1, 0.5, -0.5, -1.5, -2, -2.5, -3, -3, -3, -3, -3, -3, -3, -3];
  const p = readProfile(summer);
  assert.equal(p.crust, 0);
  assert.ok(Math.abs(p.thaw - 45) < 1e-9); // 0 °C halfway between 40 and 50 cm
  assert.ok(Math.abs(p.soft - 50) < 1e-9); // −0.5 °C at 50 cm
  const autumn = [-3, -1, -0.2, -0.1, -0.1, 0.2, 0.3, 0.2, 0.1, -0.1, -0.6, -1, -2, -3, -3, -3, -3, -3, -3, -3, -3];
  const q = readProfile(autumn);
  assert.ok(q.crust > 5 && q.crust < 10, `crust ${q.crust}`);
  assert.ok(q.thaw > 40 && q.thaw < 50, `thaw ${q.thaw}`);
  assert.ok(q.soft > 50 && q.soft < 60);
});

test("network prior pools the representative stations only", () => {
  const stations = {
    A: { freeze: { learned: { water_content: { p10: 0.3, p50: 0.4, p90: 0.5 }, k_thawed_w_mk: { p10: 0.8, p50: 1, p90: 1.2 }, thaw_n_factor: { p10: 0.6, p50: 0.7, p90: 0.8 }, permafrost_5m_c: { p10: -3, p50: -2, p90: -1 } } } },
    B: { freeze: { learned: { water_content: { p10: 0.4, p50: 0.5, p90: 0.6 }, k_thawed_w_mk: { p10: 1, p50: 1.2, p90: 1.4 }, thaw_n_factor: { p10: 0.8, p50: 0.9, p90: 1 }, permafrost_5m_c: { p10: -3, p50: -2, p90: -1 } } } },
    DBNF22: { freeze: { learned: { water_content: { p10: 0.6, p50: 0.7, p90: 0.75 } } } },
  };
  const L = learnedFrom(stations);
  assert.deepEqual(L.map((l) => l.id), ["A", "B"]);
  const p = networkPrior(L, 66);
  assert.ok(Math.abs(p.theta.m - 0.45) < 1e-9);
  assert.ok(p.theta.s > 0.05);
  assert.match(p.source, /2 stations/);
  assert.match(networkPrior([L[0]], 66).source, /own/);
  assert.match(networkPrior([], 66).source, /wide/);
});

test("install window: thaw peaks after midsummer, a window exists for 30 cm, a colder place thaws less", { timeout: 60000 }, () => {
  const warm = installWindow(climate(), { lat: 66, depth_cm: 30, members: 4, years: 3 });
  assert.equal(warm.verdict, "window");
  assert.ok(warm.max_thaw_date.p50 > "07-20" && warm.max_thaw_date.p50 < "10-15", warm.max_thaw_date.p50);
  assert.ok(warm.window.from <= warm.best_day.date && warm.best_day.date <= warm.window.to);
  assert.ok(warm.crust_date.p50 > warm.max_thaw_date.p50);
  assert.equal(warm.daily.date.length, 214);
  const cold = installWindow(climate(6, -10, 16), { lat: 66, depth_cm: 30, members: 4, years: 3 });
  assert.ok(cold.max_thaw_cm.p50 < warm.max_thaw_cm.p50);
  const deep = installWindow(climate(6, -10, 16), { lat: 66, depth_cm: 150, members: 4, years: 3 });
  assert.equal(deep.verdict, "too_deep");
});

test("weighted quantile and Theil–Sen / Mann–Kendall trend", () => {
  assert.equal(wquantile([1, 2, 3], [1, 1, 1], 0.5), 2);
  assert.ok(wquantile([1, 2, 3], [0, 0, 1], 0.5) === 3);
  const xs = Array.from({ length: 20 }, (_, i) => 2006 + i);
  const t = senTrend(xs, xs.map((x, i) => 0.5 * (x - 2006) + (i % 3) - 1));
  assert.ok(Math.abs(t.slope - 0.5) < 0.1 && t.p < 0.001);
  const flat = senTrend(xs, xs.map((_, i) => [3, 1, 4, 1, 5, 9, 2, 6, 5, 3][i % 10]));
  assert.ok(flat.p > 0.1);
});

test("a probe reading pulls the ensemble towards the column it matches", { timeout: 60000 }, () => {
  const sim = simulate(climate(), { lat: 66, members: 8, years: 3 });
  const y = sim.runs[0].year + 1;
  const si = sim.seasonDates.indexOf("08-01");
  const thaws = sim.cols.map((_, c) => sim.runs.find((s) => s.col === c && s.year === y).thaw[si]);
  const deepest = thaws.indexOf(Math.max(...thaws));
  const before = summarise(sim, { depth_cm: 30 });
  const after = summarise(sim, { depth_cm: 30, probes: [{ date: `${y}-08-01`, cm: thaws[deepest], sd: 2 }] });
  assert.ok(after.probes.readings[0].used);
  assert.ok(after.max_thaw_cm.p50 >= before.max_thaw_cm.p50);
  assert.ok(after.probes.effective_columns < 8);
  const outside = summarise(sim, { depth_cm: 30, probes: [{ date: "1990-08-01", cm: 50 }] });
  assert.equal(outside.probes.readings[0].used, false);
});

import test from "node:test";
import assert from "node:assert/strict";
import { maxDrawdown, maxRise, climateSummary, olsTrend } from "../web/src/lib/climate.js";

test("freezing index is the drop between the high and low points of the cumulative curve", () => {
  // cum: 1, 3, -2, 1, -3, -5, -4 -> high 3 (day 1), low -5 (day 5)
  assert.deepEqual(maxDrawdown([1, 2, -5, 3, -4, -2, 1]), { value: 8, start: 2, end: 5 });
  assert.deepEqual(maxRise([-1, -2, 5, -3, 4, 2, -1]), { value: 8, start: 2, end: 5 });
  assert.equal(maxDrawdown([1, 2, 3]).value, 0);
});

test("trend", () => {
  const t = olsTrend([1, 2, 3, 4], [2, 4, 6, 8]);
  assert.ok(Math.abs(t.b - 2) < 1e-12 && t.se < 1e-9);
});

// A sinusoidal climate: mean -5 °C, amplitude 20 °C, coldest mid-January, warming 0.2 °C a year
// (strong enough that the extra day of leap years cannot reorder the winters).
function synthetic(fromYear, toDate) {
  const time = [];
  const temp = [];
  for (let t = Date.UTC(fromYear, 0, 1); t <= Date.parse(toDate); t += 86400000) {
    const d = new Date(t);
    const y = d.getUTCFullYear() + (t - Date.UTC(d.getUTCFullYear(), 0, 1)) / (365.25 * 86400000);
    time.push(d.toISOString().slice(0, 10));
    temp.push(-5 + 0.2 * (y - 1991) - 20 * Math.cos((2 * Math.PI * (y - Math.floor(y) - 15 / 365.25))));
  }
  return { time, temp };
}

test("indices of a sinusoidal climate match the analytic values", () => {
  const { time, temp } = synthetic(1991, "2026-12-10");
  temp.push(null, null); // reanalysis not yet available for the last days
  time.push("2026-12-11", "2026-12-12");
  const c = climateSummary(time, temp);
  assert.equal(c.last, "2026-12-10");
  // analytic for mean -5, amplitude 20: FI = (2A sin θ0 - 2Mθ0)·P/2π with θ0 = acos(M/A)
  const P = 365.25;
  const fi = (M) => {
    const th = Math.acos(M / 20);
    return ((2 * 20 * Math.sin(th) - 2 * M * th) * P) / (2 * Math.PI);
  };
  const w1991 = c.winters.find((w) => w.label === "1991/92");
  assert.ok(Math.abs(w1991.freezingIndex - fi(-5 + 0.2 * 1.04)) / fi(-5) < 0.02, `${w1991.freezingIndex} vs ${fi(-5)}`);
  // warming: later winters have smaller freezing indices, so the design (3 coldest of the latest 30)
  // comes from the oldest of those winters
  assert.equal(c.freezing.n, 30);
  assert.deepEqual(c.freezing.designSeasons.sort(), ["1996/97", "1997/98", "1998/99"]);
  assert.ok(c.freezing.design > c.freezing.mean);
  // UFC 3-130-01 (2024) modern design freezing index: mean + 1.5 × the sample SD of the same winters
  const fis = c.winters.filter((w) => w.complete).slice(-30).map((w) => w.freezingIndex);
  const m = fis.reduce((a, b) => a + b, 0) / fis.length;
  const sd = Math.sqrt(fis.reduce((a, b) => a + (b - m) ** 2, 0) / (fis.length - 1));
  assert.ok(Math.abs(c.freezing.designModern - (m + 1.5 * sd)) < 1e-9);
  assert.ok(c.freezing.designModern > c.freezing.mean);
  assert.deepEqual(c.thawing.designSeasons.sort(), ["2023", "2024", "2025"]);
  assert.ok(Math.abs(c.trend.perDecade - 2) < 0.02, `${c.trend.perDecade}`);
  assert.equal(c.trend.to, 2025);
  // normals: January coldest
  assert.ok(c.normalsComplete);
  assert.equal(c.normals.reduce((b, m) => (m.temp_c < b.temp_c ? m : b)).month, 1);
  // the current winter is partial and compared with the latest 30
  assert.equal(c.current.label, "2026/27");
  assert.equal(c.current.comparedWith, 30);
  assert.ok(c.current.fddToDate > 0);
  // the freezing season starts in autumn
  assert.match(c.freezing.meanOnset, /^\d{1,2} (Sep|Oct)$/); // day-month, as everywhere on the site
});

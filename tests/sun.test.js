import test from "node:test";
import assert from "node:assert/strict";
import { sunDay, polarPeriods } from "../web/src/lib/sun.js";

test("day length is about 12 h at the equator at the equinox", () => {
  const s = sunDay("2026-03-20", 0, 0);
  assert.ok(s.hours > 12 && s.hours < 12.2, `${s.hours}`);
});

test("polar night at the Brooks Range stations in mid December", () => {
  assert.equal(sunDay("2026-12-16", 68.628, -149.593).state, "polar night");
  assert.equal(sunDay("2026-11-20", 68.628, -149.593).state, "normal");
  const p = polarPeriods("2026-12-16", 68.628, -149.593);
  assert.ok(p.night && p.night.start < "2026-12-16" && p.night.end > "2026-12-21", JSON.stringify(p.night));
  assert.ok(p.night.days > 20 && p.night.days < 50, `${p.night.days}`);
  assert.ok(p.day && p.day.start.startsWith("2027-0"), JSON.stringify(p.day));
  // Fairbanks has neither
  const f = polarPeriods("2026-12-16", 64.84, -147.72);
  assert.equal(f.night, null);
  assert.equal(f.day, null);
});

test("sunrise before sunset on an ordinary day", () => {
  const s = sunDay("2026-09-01", 64.84, -147.72);
  assert.equal(s.state, "normal");
  assert.ok(s.sunrise < s.solarNoon && s.solarNoon < s.sunset);
  assert.ok(s.hours > 13 && s.hours < 15, `${s.hours}`);
});

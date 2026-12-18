import { test } from "node:test";
import assert from "node:assert/strict";
import { windChill, bandOf, workHours, visitWindows } from "../worker/fieldwx.js";

test("wind chill: the 2001 index, calm air left alone, TB MED 508 bands", () => {
  assert.equal(Math.round(windChill(-30, 20) * 10) / 10, -43.1);
  assert.equal(Math.round(windChill(-20, 40) * 10) / 10, -34.1);
  assert.equal(windChill(-20, 3), -20);
  assert.equal(windChill(15, 30), 15);
  assert.deepEqual([-10, -30, -45, -50, -60].map((v) => bandOf(v).key), ["low", "high", "very_high", "severe", "extreme"]);
});

test("work window: civil twilight in the Interior, the four brightest hours in the polar night", () => {
  const fairbanks = workHours("2026-12-21", 64.8, -147.7);
  assert.equal(fairbanks.dark, false);
  assert.ok(fairbanks.light >= 5 && fairbanks.light <= 8, `light ${fairbanks.light}`);
  const north = workHours("2026-12-21", 71.3, -156.8);
  assert.equal(north.dark, true);
  assert.equal(north.hours.length, 4);
});

test("visit windows: chance of a workable day from the members", () => {
  const time = [];
  const t0 = Date.parse("2026-12-20T09:00:00Z"); // 00:00 AKST
  for (let h = 0; h < 48; h++) time.push(new Date(t0 + h * 3600000).toISOString());
  const member = (T, W, G) => time.map(() => T);
  const vars = {
    temperature_2m: [member(-15), member(-20), member(-35), member(-15)],
    wind_speed_10m: [member(10), member(10), member(10), member(10)],
    wind_gusts_10m: [member(20), member(20), member(20), member(60)],
  };
  const out = visitWindows({ ensh: { time, vars }, lat: 66.1, lon: -150.2 });
  const d = out.days.find((x) => x.date === "2026-12-20");
  // −15 and −20 °C at 10 km/h stay above −28 (−21.6, −27.2); −35 does not; the fourth member gusts past 50 km/h
  assert.equal(d.p_workable, 0.5);
  assert.equal(d.p_windy, 0.25);
  assert.equal(d.members, 4);
});

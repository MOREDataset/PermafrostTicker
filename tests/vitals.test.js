import { test } from "node:test";
import assert from "node:assert/strict";
import { stateOf, tempColour, CURTAIN_COLOUR, sparkline, reception, stripeData, stripeSummary, thermalStripes } from "../web/src/lib/vitals.js";
import { vitals, linkLevel } from "../web/src/lib/vitals-view.js";

const st = { id: "TEST", connectivity: "Starlink", soil_channels: [{ channel: 1, depth_cm: 0 }, { channel: 2, depth_cm: 15 }] };
/** 7 days of quarter-hours ending 2026-12-17 12:00 AKST: air swings ±5 around −20, 0 cm at −2, 15 cm held at −0.1. */
function rows(days = 7) {
  const end = Date.parse("2026-12-17T12:00:00-09:00");
  const out = [];
  for (let t = end - days * 86400e3 + 900e3; t <= end; t += 900e3) {
    const ak = new Date(t - 9 * 3600e3).toISOString().slice(0, 19);
    out.push({ t: `${ak}-09:00`, AirT_Primary_C: -20 + 5 * Math.sin(t / 86400e3 * 2 * Math.PI), SoilT_1_C: -2, SoilT_2_C: -0.1 });
  }
  return out;
}

test("ground state uses the ±0.5 °C zero curtain", () => {
  assert.equal(stateOf(-0.6), "frozen");
  assert.equal(stateOf(-0.5), "curtain");
  assert.equal(stateOf(0.4), "curtain");
  assert.equal(stateOf(0.6), "thawed");
  assert.equal(stateOf(null), null);
});

test("colours: curtain is its own colour, cold and warm differ", () => {
  assert.equal(tempColour(0.2), CURTAIN_COLOUR);
  assert.notEqual(tempColour(-10), tempColour(10));
  assert.equal(tempColour(-60), tempColour(-30)); // clamped
  assert.equal(tempColour(null), null);
});

test("sparkline needs two points and labels itself", () => {
  assert.equal(sparkline([1], [2], { label: "x" }), "");
  const s = sparkline([1, 2, 3], [1, null, 3], { label: "Battery & more" });
  assert.match(s, /aria-label="Battery &amp; more"/);
  assert.match(s, /<path d="M/);
});

test("reception counts the newest day up to the newest record only", () => {
  const r = reception(rows(), 7);
  assert.equal(r.length, 7);
  assert.equal(r.at(-1).date, "2026-12-17");
  assert.ok(r.every((d) => d.share > 0.95), JSON.stringify(r));
});

test("stripe data: hourly means, latest values, states and damping", () => {
  const d = stripeData(st, rows(), 168);
  assert.equal(d.tracks.length, 3);
  assert.equal(d.tracks[0].values.length, 168);
  assert.equal(d.tracks[1].state, "frozen");
  assert.equal(d.tracks[2].state, "curtain");
  assert.ok(d.tracks[1].damping < 0.01);
  assert.match(stripeSummary(d), /15 cm zero curtain at −0\.1 °C/);
  assert.match(thermalStripes(d), /<svg class="tstripes"/);
});

test("vitals: tiles in decision order, link level from the record age", () => {
  const v = vitals({ st, l: { air_c: -21, batt_v: 12.6, age_min: 70, soil_c: { 0: -2, 15: -0.1 } }, rows: rows() });
  const labels = [...v.now.matchAll(/class="t-label">([^<]+)</g)].map((m) => m[1]);
  assert.deepEqual(labels, ["Power · 14 d", "Data link", "Air · 3 d", "Ground now"]);
  assert.equal(linkLevel(70), "ok");
  assert.equal(linkLevel(200), "watch");
  assert.equal(linkLevel(7 * 60), "act");
});

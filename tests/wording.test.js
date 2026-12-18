import test from "node:test";
import assert from "node:assert/strict";
import { groundNowText, soilOutlookText, accessText, batteryText, curtainHeld, chance } from "../web/src/lib/decision-text.js";
import { curtainAtEnd, accessIndicator, persistenceForecast } from "../worker/decide.js";

const st = { id: "T1", region: "Northern Foothills, Brooks Range", soil_channels: [0, 15, 30, 50].map((d) => ({ depth_cm: d })) };

test("ground near 0 °C is the zero curtain, not frozen", () => {
  // DYTF20 on 17 Dec 2026: 0 cm −0.09, 15 cm −1.16, 30 cm −0.09, 50 cm −0.14
  const t = groundNowText(st, { 0: -0.09, 15: -1.16, 30: -0.09, 50: -0.14 });
  assert.match(t, /^Frozen at 15 cm \(−1\.2 °C at 15 cm\); near 0 °C at 0, 30 and 50 cm \(−0\.1 °C at 50 cm\), where the soil water is still (freezing|thawing)\.$/);
  assert.match(groundNowText(st, { 0: -0.2, 15: -0.1, 30: 0.1, 50: -0.3 }), /^Near 0 °C at every sensor, down to 50 cm \(−0\.3 to 0\.1 °C\): the zero curtain/);
  assert.equal(groundNowText(st, { 0: -29.2, 15: -8.2, 30: -9.2, 50: -8.6 }), "Frozen at every sensor, down to 50 cm (−8.6 °C there).");
  assert.match(groundNowText(st, { 0: -3, 15: -1, 30: 1, 50: 2 }), /^0 °C at about 23 cm \(frozen above, unfrozen below\)/);
  // a silent station: the sentence says it is the last record
  assert.match(groundNowText(st, { 0: -30, 15: -9, 30: -9, 50: -8 }, 43 * 60), /^At the last record, 43 hours ago: frozen at every sensor/);
});

/** A daily series whose 30 cm sensor sits in the zero curtain for its last `n` days. */
function curtainSeries(n) {
  const days = 40;
  const dates = Array.from({ length: days }, (_, i) => new Date(Date.UTC(2026, 10, 8 + i)).toISOString().slice(0, 10));
  const S = dates.map((_, i) => (i < days - n ? 2 - 0.1 * i : -0.1 + 0.02 * Math.sin(i)));
  return { dates, depths: [30], soil: { 30: S } };
}

test("zero curtain at the end of the record, and no access chance from persistence inside it", () => {
  const s = curtainSeries(12);
  const zc = curtainAtEnd(s, 30);
  assert.equal(zc.days, 12);
  assert.equal(zc.to, s.dates.at(-1));
  assert.equal(curtainAtEnd(curtainSeries(2), 30), null); // shorter than 3 days
  const fc = persistenceForecast(s, 30);
  assert.ok(fc, "persistence outlook exists");
  const a = accessIndicator(st, s, fc, 30, zc);
  assert.equal(a.soil.zero_curtain_days, 12);
  assert.equal(a.soil.p_by_end, undefined);
  assert.match(accessText(a), /stayed within 0\.5 °C of 0 °C for 12 days \(the zero curtain\), so no chance is given/);
  // the same for a learned model: its range also collapses inside the curtain
  const learnedFc = { ...fc, method: "ridge regression" };
  assert.equal(accessIndicator(st, s, learnedFc, 30, zc).soil.p_by_end, undefined);
  // the outlook sentence gives no range inside the curtain
  const sensor = { depth_cm: 30, zero_curtain: zc, forecast: fc };
  assert.ok(curtainHeld(sensor));
  const txt = soilOutlookText(sensor);
  assert.match(txt, /within 0\.5 °C of 0 °C for 12 days: the zero curtain/);
  assert.doesNotMatch(txt, /80% range/);
});

test("a silent station's battery sentence does not cite itself", () => {
  const b = { status: "declining", latest_v: 11.05 };
  assert.match(batteryText(b, 11.05, 43 * 60, "DBSF10"), /about the level at which a station stops reporting\./);
  assert.doesNotMatch(batteryText(b, 11.05, 43 * 60, "DBSF10"), /DBSF10 went silent/);
  assert.match(batteryText(b, 11.1, 43 * 60, "DBNF23"), /DBSF10 went silent at 11\.05 V/);
});

test("chances never read 0% or 100%", () => {
  assert.equal(chance(0), "under 5%");
  assert.equal(chance(0.03), "under 5%");
  assert.equal(chance(1), "over 95%");
  assert.equal(chance(0.97), "over 95%");
  assert.equal(chance(0.52), "50%");
  assert.equal(chance(0.88), "90%");
  assert.equal(chance(null), "–");
});

test("glance tiles say a lot in few words, and flag a silent station", async () => {
  const { glanceTiles } = await import("../web/src/lib/decision-text.js");
  const st = { soil_channels: [{ depth_cm: 0 }, { depth_cm: 15 }, { depth_cm: 30 }] };
  const d = {
    battery: { status: "declining", slope_v_per_day: -0.025, latest_v: 11.9, to_cutoff: { days: 9, range: [7, 12], date: "2026-12-26" }, thresholds: { warn_v: 12.2, cutoff_v: 11 } },
    soil: [{ depth_cm: 30, zero_curtain: null, forecast: { method: "learned", from: "2026-12-16", last_obs_c: -2.1, days: [{ date: "2026-12-30", p10: -4.0, p50: -3.2, p90: -2.6 }] } }],
    access: { criteria: { soil_c: -5, depth_cm: 30, snow_cm: 23, area: "foothills" }, applies: true, soil: { available: true, latest_c: -2.1, met: false }, snow: { model_cm: 18, met: false }, both_met: false },
  };
  const tiles = glanceTiles(st, d, { batt_v: 11.9, age_min: 30, soil_c: { 0: -6, 15: -3, 30: -2.1 } });
  const by = Object.fromEntries(tiles.map((t) => [t.key, t]));
  assert.equal(by.power.level, "act");
  assert.match(by.power.sub, /11 V in about 9 days/);
  assert.equal(by.ground.value, "Frozen to 30 cm");
  assert.equal(by.outlook.value, "−3.2 °C by 30 Dec");
  assert.equal(by.access.value, "Not yet");
  assert.match(by.access.sub, /needs −5 °C/);
  // with the day of the mean, the tile says which day it describes (the hourly stripes may differ)
  const dated = { ...d, access: { ...d.access, soil: { ...d.access.soil, date: "2026-12-16" } } };
  const acc = glanceTiles(st, dated, { batt_v: 11.9, age_min: 30, soil_c: {} }).find((t) => t.key === "access");
  assert.equal(acc.sub, "30 cm daily mean −2.1 °C on 16 Dec, needs −5 °C");
  const { accessText } = await import("../web/src/lib/decision-text.js");
  assert.match(accessText(dated.access), /^Soil at 30 cm averaged −2\.1 °C on 16 Dec \(criterion −5 °C, 23 °F\)\./);
  const silent = glanceTiles(st, d, { batt_v: 11.05, age_min: 50 * 60, soil_c: { 0: -0.2, 15: -0.1, 30: 0.1 } });
  assert.equal(silent[0].level, "act");
  assert.match(silent[0].sub, /silent for 2\.1 days/);
  assert.equal(silent[1].value, "Near 0 °C");
  assert.equal(silent[1].label, "Ground (last record)");
});

test("date-time group: DDHHMMZ MON YY in UTC", async () => {
  const { dtg } = await import("../web/src/lib/decision-text.js");
  assert.equal(dtg("2026-12-18T06:00:00-09:00"), "181500Z DEC 26");
  assert.equal(dtg(Date.UTC(2027, 0, 1, 0, 5)), "010005Z JAN 27");
});

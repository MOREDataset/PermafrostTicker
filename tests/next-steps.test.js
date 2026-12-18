import { test } from "node:test";
import assert from "node:assert/strict";
import { nextSteps, nextStepsHtml } from "../web/src/lib/next-steps.js";
import { glanceTiles, silentAge } from "../web/src/lib/decision-text.js";
import { health } from "../worker/data.js";
import { maintenancePriority } from "../worker/decide.js";
import { vitals } from "../web/src/lib/vitals-view.js";

const st = { id: "DYTF20", connectivity: "Starlink", position: { status: "listed" }, soil_channels: [{ channel: 1, depth_cm: 0 }, { channel: 2, depth_cm: 15 }, { channel: 3, depth_cm: 30 }] };
const steady = { status: "steady", latest_v: 11.21, thresholds: { warn_v: 12.2, cutoff_v: 11 }, to_cutoff: { days: null }, to_warn: { already: true } };
const d = { battery: steady, access: { applies: false, soil: { available: true, met: false }, both_met: false } };
const learnSt = {
  behaviour: [
    { depth_cm: 0, swing: 0.04, notes: [] },
    { depth_cm: 15, swing: 0.99, surface_like: true, notes: ["labels look swapped with 0 cm"] },
  ],
  questions: [{}, {}],
};

test("silence is judged when the files were copied, not by the reader's clock", () => {
  assert.equal(silentAge({ age_min: 500, lag_min: 40 }), null); // a late copy, the station was fine
  assert.equal(silentAge({ age_min: 3000, lag_min: 2900 }), 3000); // silent: the age shown counts to now
  assert.equal(silentAge({ age_min: 500 }), 500); // live reading: no lag known, the age is the lag
  assert.equal(silentAge(null), null);
});

test("next steps: power first, then sensors, then the questions, each linked to its evidence", () => {
  const s = nextSteps(st, d, { batt_v: 11.21, age_min: 50, lag_min: 20 }, learnSt, { max: 5 });
  assert.deepEqual(s.map((x) => x.key), ["power", "sensors", "questions"]);
  assert.equal(s[0].level, "act");
  assert.match(s[0].text, /voltage is 11\.21 V, 0\.21 V above the 11\.0 V cutoff/);
  assert.match(s[1].text, /0 and 15 cm soil sensor labels are swapped/);
  assert.match(s[2].text, /Answer 2 quick questions/);
  assert.equal(nextSteps(st, d, { batt_v: 11.21, age_min: 50 }, learnSt, { max: 2 }).length, 2);
  const html = nextStepsHtml(s, { reportHref: "site.html?station=DYTF20" });
  assert.match(html, /href="site\.html\?station=DYTF20#power" target="_blank"/);
  assert.match(html, /<span class="sr-only">Act: <\/span>/);
  assert.doesNotMatch(nextStepsHtml(s), /target=/); // inside the report the links stay on the page
});

test("next steps: a silent station, a proposed position, and nothing to do", () => {
  const silent = nextSteps(st, d, { batt_v: 11.05, age_min: 3000, lag_min: 2950 }, null);
  assert.match(silent[0].text, /Check power and the Starlink link: no data for 2\.1 days/);
  const late = nextSteps(st, { battery: { ...steady, latest_v: 12.6 } }, { batt_v: 12.6, age_min: 600, lag_min: 30 }, null);
  assert.equal(late.length, 0); // a late copy of the files is not a reason to visit
  const p = nextSteps({ ...st, position: { status: "proposed" } }, null, null, null);
  assert.equal(p[0].key, "position");
  assert.equal(p[0].anchor, "position");
  assert.equal(nextStepsHtml([]), "");
});

test("the power tile has the same level as the visit priority", () => {
  const tile = (v, b = steady, l = {}) => glanceTiles(st, { battery: { ...b, latest_v: v } }, { batt_v: v, age_min: 30, lag_min: 10, ...l })[0];
  assert.equal(tile(11.21).level, "act");
  assert.match(tile(11.21).sub, /0\.21 V above the 11\.0 V cutoff/);
  assert.equal(tile(11.9).level, "watch");
  assert.equal(tile(12.6).level, "ok");
  assert.equal(tile(12.6, steady, { age_min: 700, lag_min: 20 }).level, "ok"); // late copy
  assert.equal(tile(12.6, steady, { age_min: 700, lag_min: 650 }).level, "act"); // silent
});

test("health and priority: late after 3 h, silent after 6 h, battery near the cutoff is red", () => {
  assert.equal(health(150, 12.6)[0], "green");
  assert.equal(health(200, 12.6)[0], "orange");
  assert.equal(health(400, 12.6)[0], "red");
  assert.equal(health(30, 12.0)[0], "orange");
  assert.equal(health(30, 11.25)[0], "red");
  assert.equal(health(null, 12.6)[0], "red");
  const ok = { to_cutoff: { days: null }, to_warn: { days: null } };
  assert.equal(maintenancePriority({ time: "x", age_min: 150 }, ok, []).level, "low");
  assert.equal(maintenancePriority({ time: "x", age_min: 200 }, ok, []).level, "medium");
  assert.equal(maintenancePriority({ time: "x", age_min: 400 }, ok, []).level, "high");
});

test("the data-link tile reads the copy time: a late copy is not a silent station", () => {
  const link = (l) => [...vitals({ st, l: { air_c: -20, batt_v: 12.6, soil_c: {}, ...l } }).now.matchAll(/<li class="tile lv-(\w+)[^"]*">\s*<span class="t-label">([^<]+)<\/span>\s*<span class="t-value">(?:<span[^>]*>[^<]*<\/span>)?([^<]+)<\/span>[\s\S]*?<span class="t-sub">([^<]*)<\/span>/g)].find((m) => m[2] === "Data link");
  const late = link({ age_min: 420, lag_min: 25 });
  assert.equal(late[1], "ok");
  assert.match(late[4], /site data copied 6\.6\sh ago/); // number and unit kept together (no-break space)
  const silent = link({ age_min: 3000, lag_min: 2950 });
  assert.equal(silent[1], "act");
  assert.match(silent[3], /Silent 2\.1\sdays/);
});

test("power goes by the daily low, like the visit priority, and shows the reading now", () => {
  // DYTF20 on 17 Dec: 11.51 V in the afternoon, 11.21 V overnight
  const b = { ...steady, latest_v: 11.21, trend_now_v: 11.24 };
  const t = glanceTiles(st, { battery: b }, { batt_v: 11.51, age_min: 40, lag_min: 20 })[0];
  assert.equal(t.value, "11.51 V");
  assert.equal(t.level, "act");
  assert.match(t.sub, /daily low 11\.21 V, 0\.21 V above the 11\.0 V cutoff/);
  const s = nextSteps(st, { battery: b }, { batt_v: 11.51, age_min: 40, lag_min: 20 }, null);
  assert.match(s[0].text, /daily low is 11\.21 V/);
  // in the dark months the step says why the visit cannot wait for the Sun
  const dark = { ...b, sun: { today_hours: 3, polar_night: null, six_hour_days_from: "2027-01-28" } };
  assert.equal(nextSteps(st, { battery: dark }, { batt_v: 11.51, age_min: 40, lag_min: 20 }, null)[0].text, "Plan a power visit soon: little solar charging before days reach 6 hours on 28 Jan.");
  const night = { ...b, sun: { today_hours: 0, polar_night: { start: "2026-12-05", end: "2027-01-08", days: 35 }, six_hour_days_from: "2027-02-05" } };
  assert.equal(nextSteps(st, { battery: night }, { batt_v: 11.51, age_min: 40, lag_min: 20 }, null)[0].text, "Plan a power visit soon: no sun until 8 Jan, and little solar charging before 5 Feb.");
});

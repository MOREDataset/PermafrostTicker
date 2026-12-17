import test from "node:test";
import assert from "node:assert/strict";
import { buildRecord } from "../worker/record.js";
import { dailySeries, maskSeries, scaleSpread, rng } from "../worker/decide.js";
import {
  detectEvents,
  airCoupling,
  sensorBehaviour,
  fitFaultModel,
  faultChance,
  parseLabels,
  answerUrl,
  archiveForecasts,
  verifyForecasts,
  calibrationScale,
  faultMasks,
  learnFaults,
  eventOut,
  newArchive,
  PRIOR,
  FEATURES,
} from "../worker/learn.js";

const st = {
  id: "TEST02",
  soil_channels: [
    { channel: 1, depth_cm: 0 },
    { channel: 2, depth_cm: 15 },
    { channel: 3, depth_cm: 30 },
  ],
};
const T0 = Date.parse("2026-11-01T00:15:00-09:00");
const ts = (ms) => new Date(ms - 9 * 3600000).toISOString().slice(0, 19).replace("T", " ");

/** 20 days of quarter-hours: cooling air with a daily cycle, damped soil; `edit` changes rows in place. */
function station(edit = () => {}) {
  const R = rng(5);
  const rows = [];
  for (let q = 0; q < 20 * 96; q++) {
    const ms = T0 + q * 15 * 60000;
    const day = q / 96;
    const air = -2 - 0.6 * day + 3 * Math.sin((2 * Math.PI * q) / 96) + 0.2 * R.normal();
    rows.push({
      TIMESTAMP: ts(ms),
      AirT_Primary_C: +air.toFixed(3),
      RH: 85,
      SoilT_1_C: +(-1.5 - 0.3 * day + 0.8 * Math.sin((2 * Math.PI * q) / 96) + 0.02 * R.normal()).toFixed(3),
      SoilT_2_C: +(-1.2 - 0.15 * day + 0.1 * Math.sin((2 * Math.PI * q) / 96) + 0.01 * R.normal()).toFixed(3),
      SoilT_3_C: +(-2 - 0.08 * day + 0.01 * R.normal()).toFixed(3),
    });
  }
  edit(rows);
  return buildRecord(st, rows);
}

test("finds an isolated spike and a stuck sensor, and nothing in clean data", () => {
  assert.deepEqual(detectEvents("TEST02", station()), []);
  const rec = station((rows) => {
    // 15 cm jumps 2.5 °C for one hour on day 10 (the 4 quarter-hours of one hour)
    for (let q = 10 * 96 + 40; q < 10 * 96 + 44; q++) rows[q].SoilT_2_C += 2.5;
    // 30 cm repeats one value for 60 hours from day 14 (away from 0 °C)
    for (let q = 14 * 96; q < 14 * 96 + 240; q++) rows[q].SoilT_3_C = -3.21;
  });
  const ev = detectEvents("TEST02", rec);
  const spike = ev.find((e) => e.key === "soil_15");
  assert.ok(spike, "spike found");
  assert.equal(spike.type, "spike");
  assert.equal(spike.f.isolated, 1);
  assert.match(spike.text, /rose 2\.5 °C in one hour .* came back/);
  const flat = ev.find((e) => e.key === "soil_30" && e.type === "flat");
  assert.ok(flat, "flat line found");
  assert.ok(flat.hours >= 55, `flat hours ${flat.hours}`);
  assert.match(flat.id, /^TEST02\/soil_30\/2026-11-15T\d\d$/);
  // the rules alone call the isolated spike a likely fault
  assert.ok(faultChance(FEATURES.map((F) => PRIOR[F.key] ?? 0), spike.f) > 0.9);
});

test("a sensor that follows the air is learned, not flagged, and its depth label is questioned", () => {
  // the "15 cm" sensor swings 1.5 times the air's daily cycle (as if at the surface) and the
  // "0 cm" sensor is damped: the labels look swapped
  const rec = station((rows) => {
    rows.forEach((r, q) => {
      const day = q / 96;
      r.SoilT_2_C = +(-1 + 1.5 * (r.AirT_Primary_C + 2 + 0.6 * day)).toFixed(3);
      r.SoilT_1_C = +(-1.5 - 0.1 * day + 0.05 * Math.sin((2 * Math.PI * (q - 12)) / 96)).toFixed(3);
    });
  });
  const raw = rec.hourly.values.soil_15;
  const bigHours = raw.filter((v, i) => i > 0 && Math.abs(v - raw[i - 1]) > 1).length;
  assert.ok(bigHours > 20, `the old 1 °C rule would flag ${bigHours} hours`);
  const C = airCoupling(rec);
  assert.ok(C.soil_15.coupling > 1.2 && C.soil_15.coupling < 1.8, `coupling ${C.soil_15.coupling}`);
  assert.ok(C.soil_30.coupling < 0.1, `deep coupling ${C.soil_30.coupling}`);
  assert.equal(detectEvents("TEST02", rec).filter((e) => e.key === "soil_15").length, 0);
  const B = sensorBehaviour(C);
  const b15 = B.find((b) => b.key === "soil_15");
  assert.equal(b15.surface_like, true);
  assert.ok(b15.notes.some((n) => /surface sensor/.test(n)));
  assert.ok(b15.notes.some((n) => /labelled 0 cm .* swapped/.test(n)));
  assert.equal(B.find((b) => b.key === "soil_30").notes.length, 0);
  // a real 4 °C spike on top of the air response is still found, and the text says how much the air does not explain
  const rec2 = station((rows) => {
    rows.forEach((r, q) => {
      const day = q / 96;
      r.SoilT_2_C = +(-1 + 1.5 * (r.AirT_Primary_C + 2 + 0.6 * day)).toFixed(3);
    });
    for (let q = 12 * 96 + 40; q < 12 * 96 + 44; q++) rows[q].SoilT_2_C += 4;
  });
  const ev = detectEvents("TEST02", rec2).filter((e) => e.key === "soil_15");
  assert.equal(ev.length, 1);
  assert.equal(ev[0].type, "spike");
  assert.match(ev[0].text, /more than its learned response to the air/);
});

test("a flat line within 0.5 °C of 0 °C is the zero curtain, not an event", () => {
  const rec = station((rows) => {
    for (let q = 5 * 96; q < 5 * 96 + 300; q++) rows[q].SoilT_3_C = -0.12;
  });
  assert.equal(detectEvents("TEST02", rec).filter((e) => e.type === "flat").length, 0);
});

test("expert answers move the fault model away from the rules", () => {
  const prior = FEATURES.map((F) => PRIOR[F.key] ?? 0);
  assert.deepEqual(fitFaultModel([]), prior);
  // experts keep saying isolated deep flats are real
  const x = FEATURES.map((F) => ({ bias: 1, flat: 1, isolated: 1, deep: 1 })[F.key] ?? 0);
  const before = faultChance(prior, { bias: 1, flat: 1, isolated: 1, deep: 1 });
  const w = fitFaultModel(Array.from({ length: 6 }, () => ({ x, y: 0 })));
  const after = faultChance(w, { bias: 1, flat: 1, isolated: 1, deep: 1 });
  assert.ok(before > 0.9, `before ${before}`);
  assert.ok(after < before - 0.3, `after ${after}`);
  // a spike, which the answers said nothing about, is still a likely fault
  assert.ok(faultChance(w, { bias: 1, spike: 1, isolated: 1, size: 1 }) > 0.7);
});

test("answers are read only from trusted GitHub issues, the latest one winning", () => {
  const q = { id: "DBNF26/soil_15/2026-12-14T06", station: "DBNF26", key: "soil_15", when: "14 Dec 06:00 AKST", text: "Soil 15 cm rose 2.4 °C.", p_fault: 0.55 };
  const url = new URL(answerUrl("https://github.com/o/r", q, "fault", "https://example.org/site.html?station=DBNF26"));
  assert.equal(url.pathname, "/o/r/issues/new");
  const issue = (n, title, body, assoc, at, extra = {}) => ({ number: n, title, body, author_association: assoc, created_at: at, user: { login: "u" + n }, html_url: `https://github.com/o/r/issues/${n}`, ...extra });
  const t = url.searchParams.get("title");
  const b = url.searchParams.get("body");
  assert.ok(t.startsWith("[QC label] DBNF26 soil 15 cm"));
  const labels = parseLabels([
    issue(3, t, b.replace("answer: fault", "answer: real"), "OWNER", "2026-12-18T02:00:00Z"),
    issue(1, t, b, "COLLABORATOR", "2026-12-17T20:00:00Z"),
    issue(2, t, b, "NONE", "2026-12-18T05:00:00Z"), // not a member: ignored
    issue(4, t, b, "OWNER", "2026-12-18T06:00:00Z", { pull_request: {} }), // a pull request: ignored
    issue(5, "Something else", b, "OWNER", "2026-12-18T07:00:00Z"),
    issue(6, t, "event: ../../etc\nanswer: fault", "OWNER", "2026-12-18T08:00:00Z"), // malformed id
  ]);
  assert.equal(labels.size, 1);
  assert.equal(labels.get(q.id).answer, "real");
  assert.equal(labels.get(q.id).issue, 3);
});

test("outlooks are archived once per start day and scored against the measurements", () => {
  const soil = (from, p50) => [{ depth_cm: 30, zero_curtain: null, forecast: { method: "learned model", from, last_obs_c: -2, spread_scale: 1, days: [1, 2, 3].map((k) => ({ date: `2026-12-1${k}`, p10: p50 - 0.5, p50, p90: p50 + 0.5 })) } }];
  let a = archiveForecasts(null, "S1", soil("2026-12-10", -2.2), "2026-12-11T03:00:00Z");
  a = archiveForecasts(a, "S1", soil("2026-12-10", -9), "2026-12-11T04:00:00Z"); // same start day: kept the first
  assert.equal(a.forecasts.length, 1);
  assert.equal(a.forecasts[0].days[0][2], -2.2);
  const series = { dates: ["2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13"], soil: { 30: [-2, -2.3, -2.0, -3.0] } };
  const v = verifyForecasts(a, "S1", series);
  assert.equal(v.all.n_scored, 3);
  const L1 = v.all.by_lead.find((r) => r.lead_days === 1);
  assert.equal(L1.mae_c, 0.1);
  assert.equal(L1.persistence_mae_c, 0.3);
  assert.equal(v.all.coverage80, 0.67); // 13 Dec at −3.0 is outside −2.7 to −1.7
  assert.equal(v.all.calibration.scale, 1); // too few scores to recalibrate
});

test("calibration widens ranges that were too narrow and leaves them alone with few scores", () => {
  const pairs = (n, r) => Array.from({ length: n }, () => ({ r, zero_curtain: false }));
  assert.equal(calibrationScale(pairs(10, 2)).scale, 1);
  const c = calibrationScale(pairs(60, 2));
  assert.ok(c.scale > 1.5 && c.scale < 2, `scale ${c.scale}`);
  assert.ok(c.applied);
  assert.equal(calibrationScale([...pairs(60, 2).map((p) => ({ ...p, zero_curtain: true }))]).scale, 1);
  // scaleSpread doubles the distance of every path from the daily median
  const paths = [[0, 0], [1, 2], [2, 4]];
  assert.deepEqual(scaleSpread(paths, 2), [[-1, -2], [1, 2], [3, 6]]);
});

test("answered faults are masked out of the daily series", () => {
  const rec = station((rows) => {
    for (let q = 10 * 96 + 40; q < 10 * 96 + 44; q++) rows[q].SoilT_2_C += 2.5;
  });
  const ev = detectEvents("TEST02", rec);
  const spike = ev.find((e) => e.key === "soil_15");
  const labels = new Map([[spike.id, { answer: "fault" }]]);
  const masks = faultMasks("TEST02", ev, labels);
  assert.equal(masks.length, 1);
  assert.deepEqual(masks[0].days, ["2026-11-11"]);
  const s = maskSeries(dailySeries(rec), masks);
  const i = s.dates.indexOf("2026-11-11");
  assert.equal(s.soil[15][i], null);
  assert.notEqual(s.soil[30][i], null);
  assert.notEqual(dailySeries(rec).soil[15][i], null, "the original series is not changed");
});

test("active learning asks about the most uncertain events, a few per station", () => {
  const ev = (station, key, f, hours = 1, start = Date.parse("2026-12-15T00:00:00Z")) => ({ id: `${station}/${key}/2026-12-15T0${hours}`, station, key, depth_cm: 15, type: "jump", start, end: start + (hours - 1) * 3600000, hours, value_c: -1, text: "x", f: { bias: 1, ...f } });
  const events = {
    A: [ev("A", "soil_15", { isolated: 1, size: 0.2 }), ev("A", "soil_30", { size: 0.3 }), ev("A", "soil_50", { spike: 1, isolated: 1, size: 2 }), ev("A", "air", { flat: 1, isolated: 1 })],
    B: [ev("B", "soil_15", { size: 0.1 }, 3)],
  };
  const now = Date.parse("2026-12-17T00:00:00Z");
  const r = learnFaults(events, new Map(), { now });
  assert.ok(r.questions.length >= 2 && r.questions.length <= 3);
  assert.ok(r.questions.filter((q) => q.station === "A").length <= 2);
  assert.ok(!r.questions.some((q) => q.key === "soil_50"), "the obvious spike is not asked about");
  // once answered, an event is not asked again and the model has data
  const answered = new Map([[r.questions[0].id, { answer: "real" }]]);
  const r2 = learnFaults(events, answered, { now });
  assert.ok(!r2.questions.some((q) => q.id === r.questions[0].id));
  assert.equal(r2.data.length, 1);
  const out = eventOut(r2.scored.find((e) => e.label), r2.weights);
  assert.equal(out.label.answer, "real");
  assert.ok(Array.isArray(out.why.towards_fault));
});

test("a new archive starts empty", () => {
  assert.deepEqual(newArchive("2026-12-17"), { version: 1, started: "2026-12-17", forecasts: [] });
});

import test from "node:test";
import assert from "node:assert/strict";
import { needsOf, pickDays, planTrips, planText, groupText, bringList, tripBoard, boardTable, holidayName, addDays, pctText } from "../web/src/lib/trip.js";

const TODAY = "2026-12-18";
const DAYS = Array.from({ length: 15 }, (_, i) => addDays(TODAY, i));
/** A station's visit windows from a list of chances (one per day from TODAY). */
const visits = (ps) => ({
  days: ps.map((p, i) => ({ date: DAYS[i], p_workable: p, window_akst: ["10:00", "16:00"], wind_chill: { p10: -30, p50: -25, p90: -20 }, gust_kmh_p50: 10, polar_night: false })),
});
const st = (id, lat, extra = {}) => ({ id, lat, lon: -149.5, region: "test", position: { status: "listed" }, ...extra });

test("holidays: fixed and floating US federal days, Alaska's two, and observed dates", () => {
  assert.equal(holidayName("2026-12-25"), "Christmas Day");
  assert.equal(holidayName("2027-01-01"), "New Year's Day");
  assert.equal(holidayName("2027-01-18"), "Martin Luther King Jr. Day"); // third Monday
  assert.equal(holidayName("2027-03-29"), "Seward's Day (Alaska)"); // last Monday of March
  assert.equal(holidayName("2026-11-26"), "Thanksgiving Day"); // fourth Thursday
  assert.equal(holidayName("2026-10-19"), "Alaska Day"); // 18 Oct 2026 is a Sunday: kept on the Monday
  assert.equal(holidayName("2027-12-31"), "New Year's Day (observed)"); // 1 Jan 2028 is a Saturday
  assert.equal(holidayName("2026-12-24"), null);
});

test("needs: silent and near-flat batteries are urgent, a far one waits, tasks ride along", () => {
  const silent = needsOf(st("A", 66), { battery_outlook: { silent_now: { since: "2026-12-15T23:00:00Z" } } }, TODAY);
  assert.equal(silent.level, "act");
  assert.equal(silent.before, TODAY);
  assert.match(silent.items[0].text, /No data since 15 Dec/);
  const soon = needsOf(st("B", 66), { battery_outlook: { silent: { p10_date: "2026-12-29", median_date: "2027-01-05" } } }, TODAY);
  assert.equal(soon.level, "act");
  assert.equal(soon.before, "2026-12-29");
  assert.match(soon.items[0].text, /1 in 10 chance it runs flat by 29 Dec, even odds by 5 Jan/);
  const later = needsOf(st("C", 68), { battery_outlook: { silent: { p10_date: "2027-01-27", median_date: null } } }, TODAY);
  assert.equal(later.level, "watch");
  assert.ok(later.trip);
  const far = needsOf(st("D", 68), { battery_outlook: { silent: { p10_date: "2027-03-27" } } }, TODAY);
  assert.equal(far.level, "none");
  const mains = needsOf(st("E", 68), { battery_outlook: { external_power: true }, priority: { level: "high", reasons: ["battery below 12.2 V"] } }, TODAY);
  assert.equal(mains.level, "none");
  // a live record six hours old counts as silent even before the next decisions run
  const late = needsOf(st("F", 66), {}, TODAY, { id: "F", lag_min: 400, age_min: 400, time: "2026-12-18T01:00:00-09:00" });
  assert.equal(late.level, "act");
  const tasks = needsOf(st("G", 68, { position: { status: "proposed" } }), {
    sensor_depths: { status: "checked", sensors: [{ label_cm: 15, verdict: "shallower", depth_cm: { p50: 6 } }] },
    checks: [{ level: "warn", code: "air-flat", text: "Air temperature stayed exactly constant for 8 hours." }, { level: "warn", code: "gaps", text: "Only 80% of hourly air values." }],
  }, TODAY);
  assert.equal(tasks.level, "task");
  assert.equal(tasks.trip, false);
  assert.deepEqual(tasks.items.map((i) => i.short), ["check sensors", "check sensors", "GPS fix"]); // data gaps are not a field task
  assert.match(tasks.items[0].text, /^Check the 15 cm soil sensor: heat flow puts it at about 6 cm/);
});

test("days: road order, the deadline, at most two stops a day, and the earliest good day when urgent", () => {
  const mk = (id, ps, before = null) => ({ st: { id }, d: { visits: visits(ps) }, needs: { before } });
  // two stops, same day: the first day both are at least 60%
  const a = mk("A", [0.9, 0.9, 0.2, 0.7, 0.95, 0.95, ...Array(9).fill(0.95)]);
  const b = mk("B", [0.9, 0.5, 0.1, 0.65, 0.95, 0.95, ...Array(9).fill(0.95)]);
  const pick = pickDays([a, b], DAYS.slice(1), { span: 0, mode: "first" });
  assert.deepEqual(pick.dates, [DAYS[3], DAYS[3]]);
  assert.equal(pick.weak, false);
  // "best" takes the best product instead
  assert.deepEqual(pickDays([a, b], DAYS.slice(1), { span: 0, mode: "best" }).dates, [DAYS[4], DAYS[4]]);
  // a deadline before the good days: the best day before it, marked weak
  const c = mk("C", [0.9, 0.5, 0.1, 0.3, 0.95, ...Array(10).fill(0.95)], DAYS[4]);
  const w = pickDays([c], DAYS.slice(1), { mode: "first" });
  assert.equal(w.dates[0], DAYS[1]);
  assert.equal(w.weak, true);
  // three stops north within three days, never going back south, at most two on a day
  const n1 = mk("N1", Array(15).fill(0.9));
  const n2 = mk("N2", Array(15).fill(0.9));
  const n3 = mk("N3", Array(15).fill(0.9));
  const n = pickDays([n1, n2, n3], DAYS.slice(1), { span: 2, mode: "best" });
  assert.ok(n.dates[0] <= n.dates[1] && n.dates[1] <= n.dates[2]);
  assert.ok(new Set(n.dates).size >= 2);
  // only allowed days (e.g. weekdays) are used
  const allowed = new Set(DAYS.slice(1).filter((x) => ![0, 6].includes(new Date(`${x}T12:00:00Z`).getUTCDay())));
  const wk = pickDays([a, b], DAYS.slice(1), { span: 0, mode: "best", allowed });
  assert.ok(allowed.has(wk.dates[0]));
  // a 59% day prints as 60% and counts as good
  assert.equal(pctText(0.59), "60");
  const g = pickDays([mk("H", [0.59, ...Array(14).fill(0.1)])], DAYS, { mode: "first" });
  assert.equal(g.weak, false);
});

test("plan: a silent station and a near-flat battery on one day trip, a sooner day for the silent one", () => {
  const stations = [st("DYTF20", 65.83), st("DBSF10", 66.14), st("DBSF27", 67.69, { position: { status: "proposed" } }), st("DBNF23", 68.64)];
  const decisions = {
    stations: {
      DYTF20: { battery_outlook: { silent: { p10_date: "2026-12-29", median_date: "2027-01-05" } }, visits: visits([0.9, 0.49, 0.02, 0, 0.02, 0.27, 0.78, 0.86, 0.73, 0.39, 0.31, 0.27, 0.16, 0.27, 0.45]) },
      DBSF10: { battery_outlook: { silent_now: { since: "2026-12-15T23:00:00Z" } }, priority: { level: "critical", reasons: ["silent for 3.1 days"] }, visits: visits([0.98, 0.94, 0, 0, 0.02, 0.69, 0.76, 0.94, 0.84, 0.75, 0.63, 0.49, 0.55, 0.69, 0.75]) },
      DBSF27: { visits: visits(Array(15).fill(0.8)) },
      DBNF23: { battery_outlook: { silent: { p10_date: "2027-03-27" } }, visits: visits(Array(15).fill(0.5)) },
    },
  };
  const plan = planTrips(stations, decisions, { today: TODAY });
  const [south, north] = plan.groups;
  assert.deepEqual(south.stops, ["DYTF20", "DBSF10"]);
  assert.deepEqual(south.pick.dates, ["2026-12-24", "2026-12-24"]);
  assert.equal(south.sooner.dates[0], "2026-12-19");
  const t = groupText(south);
  assert.equal(t.when, "Thu 24 Dec");
  assert.match(t.why, /^DBSF10 has sent no data since 15 Dec; DYTF20's battery has a 1 in 10 chance of running flat by 29 Dec\./);
  assert.match(t.alt, /Sooner for DBSF10 alone: Sat 19 Dec \(95% there; DYTF20 50%\)/);
  assert.deepEqual(bringList(south), ["2 charged batteries (DYTF20 and DBSF10)"]);
  // the north has only a GPS fix: no trip, and the job waits for the next one
  assert.equal(north.trip, false);
  assert.equal(groupText(north).when, "No visit needed");
  assert.match(groupText(north).why, /Small jobs wait for the next trip that passes \(DBSF27\)/);
  assert.equal(planText(plan).length, 2);
  // work days only: no weekend or holiday is suggested
  const wk = planTrips(stations, decisions, { today: TODAY, workdays: true });
  for (const d of wk.groups[0].pick.dates) assert.ok(![0, 6].includes(new Date(`${d}T12:00:00Z`).getUTCDay()) && !holidayName(d));
  // the board: one cell per station and day, the route, the deadline; on a phone, days down the side
  const svg = tripBoard(plan, { width: 760 });
  assert.equal((svg.match(/class="tb-c /g) || []).length, 4 * 15);
  assert.equal((svg.match(/class="tb-pick"/g) || []).length, 2);
  assert.equal((svg.match(/class="tb-route"/g) || []).length, 1);
  assert.equal((svg.match(/class="tb-dead"/g) || []).length, 1);
  assert.equal((svg.match(/class="tb-alt"/g) || []).length, 1);
  assert.match(svg, /aria-label="Field trip plan for the next 15 days\. Day trip from Fairbanks: Thu 24 Dec\./);
  // the row labels never run into the first column, whatever the font's widths
  const wide = (t, px) => t.length * px * 0.9;
  const svgW = tripBoard(plan, { width: 760, measure: wide });
  const firstX = Number(svgW.match(/class="tb-c [^"]*" x="([\d.]+)"/)[1]);
  const labels = [...svgW.matchAll(/class="tb-need [^"]*" x="21"[^>]*>([^<]*)</g)].map((x) => x[1]);
  assert.ok(labels.length === 4);
  for (const l of labels) assert.ok(21 + wide(l, 11) < firstX, `label "${l}" fits before x=${firstX}`);
  const phone = tripBoard(plan, { width: 358 });
  assert.match(phone, /class="tboard tb-cols"/);
  assert.match(phone, /Today/);
  const table = boardTable(plan);
  assert.equal((table.match(/<tr>/g) || []).length, 16);
  assert.match(table, /<b>✓ 80%<\/b>/);
  assert.match(table, /\(battery deadline\)/);
});

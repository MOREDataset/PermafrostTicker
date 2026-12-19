import test from "node:test";
import assert from "node:assert/strict";
import { snapshot, rotate, changes, grouped, since, VISIT_GAP_MS } from "../web/src/lib/changes.js";

const LABEL = { critical: "Act now", high: "Act soon", medium: "Watch", low: "OK" };
const at = (t, s) => snapshot(Object.entries(s).map(([id, [level, silent]]) => ({ id, level, silent })), t);

test("visits: a reload keeps the baseline, a new visit after 30 minutes moves it on", () => {
  const H = 3_600_000;
  const v1 = at(0, { A: ["low", false] });
  let r = rotate(null, 0, v1);
  assert.equal(r.base, null); // first visit: nothing to compare
  const v1b = at(10 * 60_000, { A: ["low", false] });
  r = rotate(r.store, 10 * 60_000, v1b);
  assert.equal(r.base, null); // a reload within the visit
  const v2 = at(6 * H, { A: ["high", true] });
  r = rotate(r.store, 6 * H, v2);
  assert.equal(r.base, v1b); // the previous visit's last state
  const v2b = at(6 * H + 5 * 60_000, { A: ["high", true] });
  const r2 = rotate(r.store, 6 * H + 5 * 60_000, v2b);
  assert.equal(r2.base, v1b); // reloading keeps the same baseline
  assert.ok(VISIT_GAP_MS === 30 * 60_000);
});

test("changes: one line per station, worse news first, null without a baseline", () => {
  assert.equal(changes(null, at(0, { A: ["low", false] }), LABEL), null);
  const base = at(0, { A: ["medium", false], B: ["low", false], C: ["high", true], D: ["low", false] });
  const cur = at(1, { A: ["critical", true], B: ["medium", false], C: ["low", false], D: ["low", false], E: ["low", false] });
  assert.deepEqual(changes(base, cur, LABEL), [
    { id: "A", what: "went silent, Watch → Act now", text: "A went silent, Watch → Act now", worse: true },
    { id: "B", what: "OK → Watch", text: "B OK → Watch", worse: true },
    { id: "C", what: "is reporting again, Act soon → OK", text: "C is reporting again, Act soon → OK", worse: false },
  ]);
  assert.deepEqual(changes(base, base, LABEL), []);
});

test("grouped: stations with the same change share one line", () => {
  const base = at(0, { A: ["low", false], B: ["low", false], C: ["low", false], D: ["medium", false] });
  const cur = at(1, { A: ["critical", true], B: ["critical", true], C: ["critical", true], D: ["low", false] });
  assert.deepEqual(grouped(changes(base, cur, LABEL)), [
    { text: "A, B and C went silent, OK → Act now", worse: true },
    { text: "D Watch → OK", worse: false },
  ]);
  assert.deepEqual(grouped([]), []);
});

test("since: minutes, hours, days", () => {
  assert.equal(since(40 * 60_000), "40 min");
  assert.equal(since(6 * 3_600_000), "6 h");
  assert.equal(since(3 * 86_400_000), "3 days");
});

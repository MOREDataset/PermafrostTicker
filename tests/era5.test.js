import { test } from "node:test";
import assert from "node:assert/strict";
import { climateUrl, historyUrl, fetchRecent, mergeClimate, packClimate } from "../web/src/lib/era5.js";

const answer = (start, end) => {
  const time = [];
  for (let t = Date.parse(start); t <= Date.parse(end); t += 86400000) time.push(new Date(t).toISOString().slice(0, 10));
  return { latitude: 68.6, longitude: -149.6, elevation: 719, timezone: "America/Anchorage", daily: { time, temperature_2m_mean: time.map(() => -20.04), precipitation_sum: time.map(() => 0.26), snowfall_sum: time.map(() => null) } };
};
const range = (url) => {
  const u = new URL(url);
  return [u.searchParams.get("start_date"), u.searchParams.get("end_date")];
};

test("history ends last 31 December and uses era5_seamless", () => {
  const u = new URL(historyUrl(68.628139, -149.592644, Date.parse("2026-12-17T00:00:00Z")));
  assert.equal(u.searchParams.get("start_date"), "1991-01-01");
  assert.equal(u.searchParams.get("end_date"), "2025-12-31");
  assert.equal(u.searchParams.get("models"), "era5_seamless");
  assert.equal(u.searchParams.get("latitude"), "68.6281");
});

test("current year falls back to eight days back, and is empty in early January", async () => {
  const now = Date.parse("2026-12-17T00:00:00Z");
  let calls = 0;
  const flaky = async (url) => {
    calls++;
    const [s, e] = range(url);
    if (e === "2026-12-15") throw new Error("HTTP 400");
    return answer(s, e);
  };
  const rec = await fetchRecent(flaky, 68.6, -149.6, now);
  assert.equal(calls, 2);
  assert.equal(rec.end, "2026-12-09");
  assert.equal(rec.time[0], "2026-01-01");
  assert.equal(rec.time.at(-1), "2026-12-09");
  const jan = await fetchRecent(async () => assert.fail("no request expected"), 68.6, -149.6, Date.parse("2026-01-01T12:00:00Z"));
  assert.deepEqual(jan.time, []);
  // a quota error is not retried
  await assert.rejects(fetchRecent(async () => { throw new Error("Daily API request limit exceeded"); }, 68.6, -149.6, now), /limit/);
});

test("merge joins history and current year and rounds to 0.1", () => {
  const hist = packClimate(answer("2025-12-30", "2025-12-31"));
  const rec = { ...packClimate(answer("2026-01-01", "2026-01-02")), end: "2026-01-02" };
  const m = mergeClimate(hist, rec, 68.6, -149.6);
  assert.deepEqual(m.time, ["2025-12-30", "2025-12-31", "2026-01-01", "2026-01-02"]);
  assert.deepEqual(m.t, [-20, -20, -20, -20]);
  assert.deepEqual(m.p, [0.3, 0.3, 0.3, 0.3]);
  assert.deepEqual(m.s, [null, null, null, null]);
  assert.deepEqual(range(m.url), ["1991-01-01", "2026-01-02"]);
  assert.equal(m.url, climateUrl(68.6, -149.6, "1991-01-01", "2026-01-02"));
});

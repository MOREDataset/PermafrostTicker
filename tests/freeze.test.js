import { test } from "node:test";
import assert from "node:assert/strict";
import { sensorMap, freezeOutlook, nFactor } from "../worker/freeze.js";

const rec = (keys) => ({ hourly: { values: Object.fromEntries(["air", ...keys].map((k) => [k, []])) } });
const beh = (key, o = {}) => ({ key, surface_like: false, damped: false, notes: [], ...o });

test("freeze: swapped labels are taken as swapped, a surface-like deep sensor is left out", () => {
  const swap = sensorMap(rec(["soil_0", "soil_15", "soil_30"]), [
    beh("soil_0", { damped: true }),
    beh("soil_15", { surface_like: true, notes: ["… the two labels may be swapped."] }),
    beh("soil_30"),
  ]);
  assert.deepEqual(swap.used.map((u) => [u.key, u.depth_cm]).sort(), [["soil_0", 15], ["soil_15", 0], ["soil_30", 30]]);
  assert.match(swap.notes[0], /swapped/);
  const drop = sensorMap(rec(["soil_0", "soil_15"]), [beh("soil_0"), beh("soil_15", { surface_like: true })]);
  assert.deepEqual(drop.used.map((u) => u.key), ["soil_0"]);
  assert.match(drop.notes[0], /left out/);
});

test("freeze: no outlook without a working sensor below the surface", () => {
  const out = freezeOutlook({ st: { lat: 68.2 }, record: rec(["soil_0", "soil_15"]), behaviour: [beh("soil_0"), beh("soil_15", { surface_like: true })] });
  assert.equal(out.skipped, "no working soil sensor below the surface");
});

test("freeze: the measured freezing n-factor is the surface index over the air index", () => {
  const date = ["2026-09-30", "2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04"];
  const record = {
    hourly: { values: { air: [], soil_0: [], soil_15: [] } },
    daily: { date, air: { mean: [2, -20, -40, -30, -20] }, soil_0: { mean: [1, -2, -4, -3, -1] }, soil_15: { mean: [1, 0, -1, -1, -1] } },
  };
  const nf = nFactor(record, []);
  assert.equal(nf.from, "2026-10-01");
  assert.equal(nf.air_fi_cd, 110);
  assert.equal(nf.surface_fi_cd, 10);
  assert.equal(nf.freezing, 0.09);
  assert.equal(nFactor({ ...record, daily: { ...record.daily, air: { mean: [2, -20, -40, -1, -1] } } }, []), null); // under 100 °C·d
});

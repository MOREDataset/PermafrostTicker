import { test } from "node:test";
import assert from "node:assert/strict";
import { packHourlyEnsemble, ensHourlyUrl, ENS_HOURLY_VARS } from "../worker/ensemble.js";

test("hourly ensemble: members in order, control first, rounded, missing variables empty", () => {
  const time = ["2026-12-18T00:00", "2026-12-18T01:00"];
  const hourly = { time, temperature_2m: [-20.04, -21.06], temperature_2m_member10: [-19, -18], temperature_2m_member02: [-22.26, null] };
  hourly.wind_speed_10m = [3.14, 2.0];
  hourly.snow_depth = [null, null]; // a variable the model does not have
  const p = packHourlyEnsemble({ hourly });
  assert.deepEqual(p.time, ["2026-12-18T00:00Z", "2026-12-18T01:00Z"]);
  assert.deepEqual(p.vars.temperature_2m, [[-20, -21.1], [-22.3, null], [-19, -18]]);
  assert.equal(p.members, 3);
  assert.deepEqual(p.vars.snow_depth, []);
  assert.deepEqual(p.vars.shortwave_radiation, []);
  assert.match(ensHourlyUrl({ lat: 68.6, lon: -149.6 }), new RegExp(`hourly=${ENS_HOURLY_VARS.join(",")}&models=ecmwf_ifs025`));
});

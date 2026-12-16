import test from "node:test";
import assert from "node:assert/strict";
import { buildRecord, recordCsv, batteryColumn } from "../worker/record.js";

const st = { id: "TEST01", soil_channels: [{ channel: 1, depth_cm: 0 }, { channel: 2, depth_cm: 15 }] };

function rows(from, n, drop = new Set()) {
  const out = [];
  const t0 = Date.parse(from + "-09:00");
  for (let i = 0; i < n; i++) {
    if (drop.has(i)) continue;
    const t = new Date(t0 + i * 15 * 60000 - 9 * 3600000).toISOString().slice(0, 19).replace("T", " ");
    out.push({ TIMESTAMP: t, AirT_Primary_C: -10 + (i % 4), RH: 80, SoilT_1_C: -1, SoilT_2_C: i % 2 ? null : -0.5 });
  }
  return out;
}

test("hourly and daily values with completeness rules", () => {
  // two full days of quarter-hours starting 00:15 AKST, minus 30 records on day two
  const drop = new Set(Array.from({ length: 30 }, (_, k) => 100 + k));
  const q = rows("2026-12-01T00:15:00", 192, drop);
  const r = buildRecord(st, q, [], []);
  assert.equal(r.completeness.expected, 192);
  assert.equal(r.completeness.received, 162);
  assert.equal(r.daily.date[0], "2026-12-01");
  assert.equal(r.daily.date[1], "2026-12-02");
  assert.equal(r.daily.air.mean[0], -8.5);
  assert.equal(r.daily.air.mean[1], null); // only 66 of 96 records
  assert.equal(r.daily.soil_15.mean[0], null); // half the records missing for this sensor
  assert.equal(r.hourly.values.air[0], -8.5);
  assert.equal(r.hourly.start, "2026-12-01T09:00:00.000Z");
  assert.equal(r.hourly.values.air.length, 48);
});

test("battery column detection and CSV", () => {
  assert.equal(batteryColumn(["TIMESTAMP", "RECORD", "Batt_V_Avg", "IBatt_A_Avg"]), "Batt_V_Avg");
  assert.equal(batteryColumn(["TIMESTAMP", "BattV_Min", "BattV"]), "BattV");
  assert.equal(batteryColumn(["TIMESTAMP", "PTemp"]), null);
  const csv = recordCsv(st, rows("2026-12-01T00:15:00", 2));
  const lines = csv.trim().split("\n");
  assert.equal(lines[0], "timestamp_akst,timestamp_utc,AirT_Primary_C,RH,SoilT_1_C_0cm,SoilT_2_C_15cm");
  assert.equal(lines[1], "2026-12-01 00:15:00,2026-12-01T09:15:00Z,-10,80,-1,-0.5");
});

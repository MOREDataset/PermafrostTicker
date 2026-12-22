import test from "node:test";
import assert from "node:assert/strict";
import * as F from "../worker/feeds.js";

const SITE = "https://moredataset.github.io/PermafrostTicker/";
const stations = [
  { id: "DYTF20", region: "Yukon Tanana Uplands", lat: 65.8259, lon: -149.5346, elev_ft: 1924, connectivity: "Starlink", position: { status: "listed" } },
  { id: "DBSF10", region: "Ray Mountains", lat: 66.138, lon: -150.173, elev_ft: 811, position: { status: "approximate" } },
  { id: "DBNF22", region: "Northern Foothills & <Brooks>", lat: 68.628, lon: -149.593, elev_ft: 2392 },
];
const live = [
  { id: "DYTF20", time: "2026-12-18T16:00:00-09:00", age_min: 2, air_c: -19.55, rh_pct: 89.8, soil_c: { 0: -0.107, 15: -1.354 }, batt_v: 11.52, health: "orange" },
  { id: "DBSF10", time: "2026-12-15T14:00:00-09:00", age_min: 4442, air_c: -24.26, soil_c: {}, batt_v: 11.05, health: "red", health_reason: "no new record for 74.0 h" },
  { id: "DBNF22", time: "2026-12-18T16:00:00-09:00", age_min: 2, air_c: -29.35, soil_c: { 0: -22.86 }, batt_v: 14.97, health: "green" },
];
const dec = (levels) => ({ stations: Object.fromEntries(Object.entries(levels).map(([id, [level, ...reasons]]) => [id, { priority: { level, reasons } }])) });
const rowsFor = (levels) => F.statusRows({ stations, live, decisions: dec(levels), siteUrl: SITE });
const T1 = "2026-12-22T15:00:00.000Z";
const T2 = "2026-12-22T16:00:00.000Z";

test("status rows: most urgent first, with the site report link and rounded values", () => {
  const rows = rowsFor({ DYTF20: ["high", "battery daily low 11.23 V"], DBSF10: ["critical", "silent for 3.1 days"], DBNF22: ["low"] });
  assert.deepEqual(rows.map((r) => r.id), ["DBSF10", "DYTF20", "DBNF22"]);
  assert.equal(rows[1].priority, "Act soon");
  assert.equal(rows[1].elev_m, 586);
  assert.equal(rows[1].soil_c["15"], -1.35);
  assert.equal(rows[1].report, `${SITE}site.html?station=DYTF20`);
});

test("status rows: without the decision tools, the live health colour sets the level", () => {
  const rows = F.statusRows({ stations, live, decisions: null, siteUrl: SITE });
  assert.equal(rows.find((r) => r.id === "DBSF10").level, "high");
  assert.deepEqual(rows.find((r) => r.id === "DBSF10").reasons, ["no new record for 74.0 h"]);
  assert.equal(rows.find((r) => r.id === "DBNF22").level, "low");
});

test("GeoJSON: RFC 7946 order (lon, lat, metres), flat properties", () => {
  const g = F.stationsGeoJSON({ rows: rowsFor({ DYTF20: ["high", "x"], DBSF10: ["critical", "y"], DBNF22: ["low"] }), written: T1, siteUrl: SITE });
  assert.equal(g.type, "FeatureCollection");
  const f = g.features.find((x) => x.id === "DYTF20");
  assert.deepEqual(f.geometry.coordinates, [-149.5346, 65.8259, 586]);
  assert.equal(f.properties.soil_15cm_c, -1.35);
  assert.equal(typeof f.properties.reasons, "string");
  assert.equal(f.properties.lat, undefined);
});

test("KML: well-formed text, escaped names, one style per level", () => {
  const k = F.stationsKml({ rows: rowsFor({ DYTF20: ["high", "battery < 11.3 V & falling"], DBSF10: ["critical", "y"], DBNF22: ["low"] }), written: T1, siteUrl: SITE });
  assert.match(k, /^<\?xml version="1.0"/);
  assert.match(k, /<coordinates>-149.5346,65.8259,586<\/coordinates>/);
  assert.match(k, /<styleUrl>#high<\/styleUrl>/);
  assert.match(k, /battery &lt; 11.3 V &amp; falling/);
  assert.match(k, /Northern Foothills &amp; &lt;Brooks&gt;/);
  assert.doesNotMatch(k, /& </);
  assert.equal((k.match(/<Placemark /g) || []).length, 3);
});

test("alerts: the first build lists only stations that are not OK", () => {
  const a = F.updateAlerts({ rows: rowsFor({ DYTF20: ["high", "battery daily low 11.23 V"], DBSF10: ["critical", "silent for 3.1 days"], DBNF22: ["low"] }), previous: null, written: T1, siteUrl: SITE });
  assert.deepEqual(a.entries.map((e) => e.station).sort(), ["DBSF10", "DYTF20"]);
  assert.equal(a.levels.DBNF22.level, "low");
});

test("alerts: a number changing inside the same reason is not a new alert", () => {
  const a1 = F.updateAlerts({ rows: rowsFor({ DYTF20: ["high", "battery daily low 11.23 V"], DBSF10: ["low"], DBNF22: ["low"] }), previous: null, written: T1, siteUrl: SITE });
  const a2 = F.updateAlerts({ rows: rowsFor({ DYTF20: ["high", "battery daily low 11.18 V"], DBSF10: ["low"], DBNF22: ["low"] }), previous: a1, written: T2, siteUrl: SITE });
  assert.equal(a2.entries.length, a1.entries.length);
});

test("alerts: worse, better, cleared and new-reason changes each add one entry, newest first", () => {
  const a1 = F.updateAlerts({ rows: rowsFor({ DYTF20: ["medium", "battery below 12.2 V"], DBSF10: ["high", "no new record for 7 h"], DBNF22: ["low"] }), previous: null, written: T1, siteUrl: SITE });
  const a2 = F.updateAlerts({ rows: rowsFor({ DYTF20: ["high", "battery daily low 11.2 V"], DBSF10: ["low"], DBNF22: ["medium", "sensor check: 0 cm reads like air"] }), previous: a1, written: T2, siteUrl: SITE });
  const fresh = a2.entries.filter((e) => e.time === T2);
  const kind = Object.fromEntries(fresh.map((e) => [e.station, e.kind]));
  assert.deepEqual(kind, { DYTF20: "worse", DBSF10: "cleared", DBNF22: "worse" });
  assert.equal(a2.entries[0].time, T2);
  assert.match(fresh.find((e) => e.station === "DBSF10").title, /back to OK/);
  assert.match(fresh.find((e) => e.station === "DYTF20").summary, /Act soon \(was Watch\)/);
});

test("alerts: the feed keeps at most MAX_ENTRIES entries", () => {
  let a = null;
  for (let i = 0; i < F.MAX_ENTRIES + 10; i++) {
    a = F.updateAlerts({ rows: rowsFor({ DYTF20: [i % 2 ? "high" : "low", "x"], DBSF10: ["low"], DBNF22: ["low"] }), previous: a, written: new Date(Date.parse(T1) + i * 3600e3).toISOString(), siteUrl: SITE });
  }
  assert.equal(a.entries.length, F.MAX_ENTRIES);
});

test("Atom: valid shape with stable tag ids and self link", () => {
  const a = F.updateAlerts({ rows: rowsFor({ DYTF20: ["high", "battery < 11.3 V"], DBSF10: ["low"], DBNF22: ["low"] }), previous: null, written: T1, siteUrl: SITE });
  const x = F.alertsAtom({ alerts: a, siteUrl: SITE });
  assert.match(x, /<feed xmlns="http:\/\/www.w3.org\/2005\/Atom">/);
  assert.match(x, /<link rel="self" type="application\/atom\+xml" href="https:\/\/moredataset.github.io\/PermafrostTicker\/data\/live\/alerts.xml"\/>/);
  assert.match(x, /<id>tag:moredataset.github.io,2026:geotitan\/DYTF20-2026-12-22T15%3A00%3A00.000Z<\/id>/);
  assert.match(x, /battery &lt; 11.3 V/);
  assert.equal((x.match(/<entry>/g) || []).length, 1);
});

test("alerts: within one build the most urgent change comes first", () => {
  const a = F.updateAlerts({ rows: rowsFor({ DYTF20: ["medium", "a"], DBSF10: ["critical", "b"], DBNF22: ["high", "c"] }), previous: null, written: T1, siteUrl: SITE });
  assert.deepEqual(a.entries.map((e) => e.station), ["DBSF10", "DBNF22", "DYTF20"]);
});

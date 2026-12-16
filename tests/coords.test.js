import test from "node:test";
import assert from "node:assert/strict";
import { formatDMS, formatDD, toUTM, toMGRS, parseLocation, bearing, compass, distanceKm, utmZone } from "../web/src/lib/coords.js";

test("degrees-minutes-seconds", () => {
  assert.equal(formatDMS(68.628139, -149.592644), "68°37′41.30″ N, 149°35′33.52″ W");
  assert.equal(formatDD(68.628139, -149.592644, 4), "68.6281° N, 149.5926° W");
});

test("UTM agrees with the independent MGRS library", () => {
  for (const [lat, lon] of [[68.628139, -149.592644], [65.8259, -149.5346], [61.2, -149.9], [45.5, 6.9], [-33.9, 18.4], [78.2, 15.6], [60.4, 5.3], [0.1, 0.1]]) {
    const u = toUTM(lat, lon);
    const m = toMGRS(lat, lon, 5).split(" ");
    assert.equal(`${u.zone}${u.band}`, m[0], `zone/band at ${lat},${lon}`);
    assert.equal(Number(m[2]), Math.floor(u.easting) % 100000, `easting at ${lat},${lon}`);
    assert.equal(Number(m[3]), Math.floor(u.northing) % 100000, `northing at ${lat},${lon}`);
  }
  assert.equal(utmZone(78.2, 15.6), 33); // Svalbard exception
  assert.equal(utmZone(60.4, 5.3), 32); // Norway exception
  const eq = toUTM(0, 3);
  assert.ok(Math.abs(eq.easting - 500000) < 0.001 && Math.abs(eq.northing) < 0.001);
  assert.equal(toUTM(85, 0), null);
  assert.equal(toMGRS(85, 0), null);
});

test("parse what people type", () => {
  const near = (r, lat, lon, tol = 1e-4) => r && Math.abs(r.lat - lat) < tol && Math.abs(r.lon - lon) < tol;
  assert.ok(near(parseLocation("68.6281, -149.5926"), 68.6281, -149.5926));
  assert.ok(near(parseLocation("68.6281 -149.5926"), 68.6281, -149.5926));
  assert.ok(near(parseLocation("68.6281 N 149.5926 W"), 68.6281, -149.5926));
  assert.ok(near(parseLocation("N68.6281 W149.5926"), 68.6281, -149.5926));
  assert.ok(near(parseLocation("68°37'41.30\"N 149°35'33.52\"W"), 68.628139, -149.592644));
  assert.ok(near(parseLocation("68°37′41.30″ N, 149°35′33.52″ W"), 68.628139, -149.592644));
  assert.ok(near(parseLocation("N68 37.6883 W149 35.5586"), 68.628139, -149.592644));
  assert.ok(near(parseLocation("149.5926 W 68.6281 N"), 68.6281, -149.5926));
  const mg = toMGRS(68.628139, -149.592644, 5);
  assert.ok(near(parseLocation(mg), 68.628139, -149.592644, 2e-4), `MGRS ${mg}`);
  assert.ok(near(parseLocation(mg.replace(/ /g, "")), 68.628139, -149.592644, 2e-4));
  assert.equal(parseLocation("DBNF22"), null);
  assert.equal(parseLocation("Deadhorse"), null);
  assert.equal(parseLocation("95, 10"), null);
});

test("bearing and distance", () => {
  assert.equal(compass(bearing(68, -150, 69, -150)), "N");
  assert.equal(compass(bearing(68, -150, 68, -149)), "E");
  assert.ok(Math.abs(distanceKm(68, -150, 69, -150) - 111.2) < 0.5);
});

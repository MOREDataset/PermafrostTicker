import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as sat from "satellite.js";
import { SATELLITES } from "../web/src/satellite-catalog.js";

const text = readFileSync(new URL("../web/public/data/tle_fallback.txt", import.meta.url), "utf8");
const lines = text.trim().split("\n");

test("fallback has a TLE for every catalogue satellite", () => {
  const names = lines.filter((_, i) => i % 3 === 0);
  for (const s of SATELLITES) assert.ok(names.includes(s.name), `missing ${s.name}`);
});

test("every satellite propagates to a low-Earth-orbit altitude", () => {
  const when = new Date("2026-12-17T00:00:00Z");
  for (let i = 0; i < lines.length; i += 3) {
    const rec = sat.twoline2satrec(lines[i + 1], lines[i + 2]);
    const pv = sat.propagate(rec, when);
    assert.ok(pv && pv.position, `${lines[i]} did not propagate`);
    const h = sat.eciToGeodetic(pv.position, sat.gstime(when)).height;
    assert.ok(h > 400 && h < 1000, `${lines[i]} altitude ${h.toFixed(0)} km`);
  }
});

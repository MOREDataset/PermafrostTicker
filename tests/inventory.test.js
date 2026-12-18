import { test } from "node:test";
import assert from "node:assert/strict";
import { baseSources, byLayer, inventoryLine, inAlaska } from "../web/src/lib/inventory.js";

test("a station in Alaska holds its own sensors, the Alaska maps and the global products", () => {
  const st = { id: "DYTF20" };
  const s = baseSources({ lat: 65.8259, lon: -149.5346, st, soilDepths: [0, 15, 30, 50] });
  const ids = s.map((x) => x.id);
  for (const id of ["station", "soil", "pf_extent", "ground_ice", "ipa", "ifsar", "era5", "ensemble", "viirs"]) assert.ok(ids.includes(id), id);
  assert.match(s.find((x) => x.id === "soil").name, /0, 15, 30 and 50 cm/);
  const g = byLayer(s);
  assert.deepEqual(g.map((x) => x.layer), ["orbital", "airborne", "surface", "subsurface"]);
  assert.equal(g.reduce((n, x) => n + x.n, 0), s.length);
});

test("a point outside Alaska gets no Alaska-only maps and no station", () => {
  assert.equal(inAlaska(69.4, 88.2), false); // Norilsk
  const s = baseSources({ lat: 69.4, lon: 88.2 });
  const ids = s.map((x) => x.id);
  assert.ok(!ids.includes("pf_extent") && !ids.includes("ifsar") && !ids.includes("station") && !ids.includes("ensemble"));
  assert.ok(ids.includes("ipa")); // circum-Arctic map
  assert.equal(inventoryLine(s), `${s.length} sources: 3 satellite, 1 map, 3 model`);
});

// The pre-cut map tiles must give the same answer as the full layers at any point.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildTiles, clipRing } from "../scripts/tile-layers.mjs";
import { MAP_LAYERS, featureAt, tileOf } from "../web/src/site/maplayers.js";

test("clipRing keeps the part of a square inside the rectangle", () => {
  const ring = [[0, 0], [4, 0], [4, 4], [0, 4]];
  const c = clipRing(ring, [1, 1, 2, 3]);
  const xs = c.map((p) => p[0]);
  const ys = c.map((p) => p[1]);
  assert.deepEqual([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)], [1, 2, 1, 3]);
  assert.equal(clipRing(ring, [5, 5, 6, 6]), null);
});

test("tiles answer like the full layer at 400 random points", () => {
  const layers = MAP_LAYERS.filter((L) => ["ecoregions_level2", "jorgenson_permafrost_extent"].includes(L.file));
  const full = Object.fromEntries(layers.map((L) => [L.file, JSON.parse(readFileSync(`web/public/layers/${L.file}.geo.json`, "utf8"))]));
  const tiles = buildTiles((file) => full[file], layers);
  let seed = 3;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  let checked = 0;
  let differ = 0;
  for (let k = 0; k < 400; k++) {
    const lat = 55 + rand() * 16;
    const lon = -165 + rand() * 24;
    const t = tiles.get(tileOf(lat, lon)) || {};
    for (const L of layers) {
      const a = featureAt(full[L.file], lon, lat)?.properties[L.prop] ?? null;
      const b = featureAt({ features: t[L.file] || [] }, lon, lat)?.properties[L.prop] ?? null;
      checked++;
      if (a !== b) differ++;
    }
  }
  // rounding to 4 decimals (about 10 m) may flip a point that sits right on a boundary
  assert.ok(differ <= 2, `${differ} of ${checked} look-ups differ`);
});

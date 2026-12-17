// Cut the reference map layers into small tiles for point look-ups.
//
// A site report only needs to know which polygon of each map contains one point, but the full
// layers are 7.8 MB (2.1 MB compressed). This script clips every layer to a grid of 2° x 1°
// cells and writes one file per cell holding all eight layers, each feature reduced to the one
// property the report reads, with coordinates rounded to 4 decimals (about 10 m). A report then
// fetches one tile of a few kilobytes. The full layers stay in place for the globe and as a fallback.
//
// Usage: node scripts/tile-layers.mjs [source dir] [output dir]
//   defaults: web/public/layers  dist/layers/tiles
import { readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { MAP_LAYERS, TILE } from "../web/src/site/maplayers.js";

const SRC = process.argv[2] || "web/public/layers";
const OUT = process.argv[3] || "dist/layers/tiles";

/** Sutherland-Hodgman clip of one ring against an axis-aligned rectangle. */
export function clipRing(ring, [x0, y0, x1, y1]) {
  let pts = ring;
  const edges = [
    [(p) => p[0] >= x0, (a, b) => [x0, a[1] + ((b[1] - a[1]) * (x0 - a[0])) / (b[0] - a[0])]],
    [(p) => p[0] <= x1, (a, b) => [x1, a[1] + ((b[1] - a[1]) * (x1 - a[0])) / (b[0] - a[0])]],
    [(p) => p[1] >= y0, (a, b) => [a[0] + ((b[0] - a[0]) * (y0 - a[1])) / (b[1] - a[1]), y0]],
    [(p) => p[1] <= y1, (a, b) => [a[0] + ((b[0] - a[0]) * (y1 - a[1])) / (b[1] - a[1]), y1]],
  ];
  for (const [inside, cut] of edges) {
    if (!pts.length) break;
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const cur = pts[i];
      const prev = pts[(i + pts.length - 1) % pts.length];
      if (inside(cur)) {
        if (!inside(prev)) out.push(cut(prev, cur));
        out.push(cur);
      } else if (inside(prev)) out.push(cut(prev, cur));
    }
    pts = out;
  }
  return pts.length >= 3 ? pts : null;
}

// 4 decimals is about 10 m: finer than the 1:250,000 and coarser maps can place a boundary.
const r4 = (v) => Math.round(v * 1e4) / 1e4;

function bbox(ring) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of ring) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
}

/**
 * Clip every layer to the tile grid.
 * @param {(file:string)=>object} read  returns the GeoJSON of a layer file
 * @returns {Map<string, Record<string, object[]>>} "i_j" -> { layer file: [features] }
 */
export function buildTiles(read, layers = MAP_LAYERS) {
  const { lon0, lat0, dLon, dLat, nx, ny } = TILE;
  const tiles = new Map();
  for (const L of layers) {
    const gj = read(L.file);
    for (const f of gj.features) {
      const g = f.geometry;
      if (!g) continue;
      const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
      for (const poly of polys) {
        const [bx0, by0, bx1, by1] = bbox(poly[0]);
        const i0 = Math.max(0, Math.floor((bx0 - lon0) / dLon));
        const i1 = Math.min(nx - 1, Math.floor((bx1 - lon0) / dLon));
        const j0 = Math.max(0, Math.floor((by0 - lat0) / dLat));
        const j1 = Math.min(ny - 1, Math.floor((by1 - lat0) / dLat));
        for (let i = i0; i <= i1; i++)
          for (let j = j0; j <= j1; j++) {
            const rect = [lon0 + i * dLon, lat0 + j * dLat, lon0 + (i + 1) * dLon, lat0 + (j + 1) * dLat];
            const outer = clipRing(poly[0], rect);
            if (!outer) continue;
            const holes = poly.slice(1).map((h) => clipRing(h, rect)).filter(Boolean);
            const rings = [outer, ...holes].map((r) => r.map(([x, y]) => [r4(x), r4(y)]));
            const key = `${i}_${j}`;
            if (!tiles.has(key)) tiles.set(key, {});
            (tiles.get(key)[L.file] ??= []).push({ type: "Feature", properties: { [L.prop]: f.properties[L.prop] }, geometry: { type: "Polygon", coordinates: rings } });
          }
      }
    }
  }
  // every cell gets a file, empty ones too, so a missing file can only mean "no tiles built"
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) if (!tiles.has(`${i}_${j}`)) tiles.set(`${i}_${j}`, {});
  return tiles;
}

export const tileJson = (key, t) =>
  JSON.stringify({ tile: key, layers: Object.fromEntries(Object.entries(t).map(([k, feats]) => [k, { type: "FeatureCollection", features: feats }])) });

function main() {
  let inBytes = 0;
  const tiles = buildTiles((file) => {
    const text = readFileSync(join(SRC, `${file}.geo.json`), "utf8");
    inBytes += text.length;
    return JSON.parse(text);
  });
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  let outBytes = 0;
  let biggest = 0;
  for (const [key, t] of tiles) {
    const body = tileJson(key, t);
    writeFileSync(join(OUT, `${key}.json`), body);
    outBytes += body.length;
    biggest = Math.max(biggest, body.length);
  }
  console.log(`tiles: ${tiles.size} files, ${(outBytes / 1e6).toFixed(1)} MB in all (layers ${(inBytes / 1e6).toFixed(1)} MB), largest ${(biggest / 1e3).toFixed(0)} kB`);
}

if (import.meta.url === `file://${process.argv[1]}`) main();

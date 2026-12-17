import test from "node:test";
import assert from "node:assert/strict";
import { worldPx, fitZoom, mosaic, aerialHtml, metresPerPixel } from "../web/src/lib/aerial.js";

test("the centre point sits in the middle of the view, on the right tile", () => {
  const m = mosaic({ lat: 68.17793, lon: -149.42887, z: 16, w: 640, h: 360, markers: [{ lat: 68.17793, lon: -149.42887, kind: "site" }] });
  assert.ok(Math.abs(m.marks[0].left - 320) < 1e-6 && Math.abs(m.marks[0].top - 180) < 1e-6);
  const [x, y] = worldPx(68.17793, -149.42887, 16);
  const tile = m.tiles.find((t) => t.left <= 320 && t.left + 256 > 320 && t.top <= 180 && t.top + 256 > 180);
  assert.ok(tile.url.endsWith(`/16/${Math.floor(y / 256)}/${Math.floor(x / 256)}`));
  // tiles cover the whole view
  assert.ok(Math.min(...m.tiles.map((t) => t.left)) <= 0 && Math.max(...m.tiles.map((t) => t.left + 256)) >= 640);
  assert.ok(m.scale.px > 80 && m.scale.px < 320, `scale bar ${m.scale.px}px for ${m.scale.label}`);
});

test("the zoom fits the field position and the listed one 8.8 km apart", () => {
  const pts = [{ lat: 68.17793, lon: -149.42887 }, { lat: 68.108451, lon: -149.532086 }];
  const z = fitZoom(pts, 640, 360);
  assert.ok(z >= 10 && z <= 12, `zoom ${z}`);
  const mid = { lat: (pts[0].lat + pts[1].lat) / 2, lon: (pts[0].lon + pts[1].lon) / 2 };
  const m = mosaic({ ...mid, z, w: 640, h: 360, markers: pts });
  for (const k of m.marks) assert.ok(k.left > 0 && k.left < 640 && k.top > 0 && k.top < 360);
  assert.ok(metresPerPixel(68, 16) > 0.8 && metresPerPixel(68, 16) < 1);
});

test("the HTML escapes labels and wraps tiles across the antimeridian", () => {
  const html = aerialHtml({ lat: 65, lon: 179.999, z: 12, markers: [{ lat: 65, lon: 179.999, label: '<b>"x"</b>' }], alt: "a & b" });
  assert.ok(!html.includes("<b>"));
  assert.ok(html.includes("a &amp; b"));
  assert.ok(/\/12\/\d+\/0"/.test(html), "a tile from the other side of the antimeridian");
});

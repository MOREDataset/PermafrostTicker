import { test } from "node:test";
import assert from "node:assert/strict";
import { polarStereo, EPSG_5936, EPSG_3413, polarHalfWidth, mercatorLat, fourier, capPixels, POLAR } from "../web/src/lib/polar.js";

// reference coordinates from PROJ (pyproj 3, EPSG:4326 -> EPSG:5936 / EPSG:3413)
const REF = {
  5936: [
    [90, 0, 2000000.0, 2000000.0],
    [84, -150, 2000000.0, 1333272.296],
    [84, 30, 2000000.0, 2666727.704],
    [85, -45, 2536530.64, 2143762.952],
    [70, -45, 4165982.19, 2580373.179],
    [88.5, 100, 1843499.032, 2056961.694],
  ],
  3413: [
    [90, 0, 0, 0],
    [84, -150, -628368.105, 168370.726],
    [85, -45, 0, -541966.701],
    [70, -45, 0, -2187927.649],
    [88.5, 100, 93206.106, 133112.115],
  ],
};

test("polar stereographic matches PROJ for EPSG:5936 and EPSG:3413 to the millimetre", () => {
  for (const [epsg, proj] of [[5936, EPSG_5936], [3413, EPSG_3413]]) {
    const P = polarStereo(proj);
    for (const [lat, lon, x, y] of REF[epsg]) {
      const [gx, gy] = P.forward(lat, lon);
      assert.ok(Math.abs(gx - x) < 0.01 && Math.abs(gy - y) < 0.01, `${epsg} ${lat},${lon}: ${gx},${gy} vs ${x},${y}`);
    }
  }
});

test("the polar image reaches the cap's southern edge", () => {
  const half = polarHalfWidth(EPSG_5936);
  assert.ok(half > polarStereo(EPSG_5936).rho(POLAR.south) && half < 800_000);
});

test("Web Mercator rows: the top of the map is 85.05° N, the middle the equator", () => {
  assert.ok(Math.abs(mercatorLat(0, 2048) - 85.0511) < 1e-3);
  assert.ok(Math.abs(mercatorLat(1024, 2048)) < 1e-9);
});

test("fourier recovers a mean and a first harmonic", () => {
  const N = 180;
  const v = Float64Array.from({ length: N }, (_, i) => 10 + 3 * Math.cos((((i + 0.5) / N) * 360 - 180) * (Math.PI / 180)));
  const { A, B } = fourier(v, 4);
  assert.ok(Math.abs(A[0] - 10) < 1e-9 && Math.abs(A[1] - 3) < 1e-9 && Math.abs(B[1]) < 1e-9 && Math.abs(A[2]) < 1e-9);
});

// a synthetic Web Mercator top row (zoom 1: 512 x 256) and polar image of uniform colours
const ringOf = (rgbAt) => {
  const width = 512;
  const height = 256;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const [r, g, b] = rgbAt(-180 + ((x + 0.5) / width) * 360);
      data.set([r, g, b, 255], (y * width + x) * 4);
    }
  return { data, width, height };
};
const polarOf = (rgbAt, size = 256) => {
  const proj = EPSG_5936;
  const half = polarHalfWidth(proj);
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const ex = -half + ((x + 0.5) / size) * 2 * half;
      const ny = half - ((y + 0.5) / size) * 2 * half;
      // longitude of this pixel (EPSG:5936: lon0 = -150, x east, y "north" pointing away from 30° E)
      const lon = ((Math.atan2(ex, -ny) * 180) / Math.PI - 150 + 540) % 360 - 180;
      data.set([...rgbAt(lon, Math.hypot(ex, ny)), 255], (y * size + x) * 4);
    }
  return { data, size, half, proj };
};

test("a cap of one colour takes the base map's colour all the way to the pole, with no seam", () => {
  const { pixels, width, height } = capPixels({ W: 256, H: 64, src: polarOf(() => [20, 40, 120]), ring: ringOf(() => [30, 90, 110]) });
  for (const r of [0, 20, height - 1])
    for (const c of [0, 100, 200]) {
      const p = (r * width + c) * 4;
      assert.deepEqual([...pixels.slice(p, p + 3)], [30, 90, 110], `row ${r} col ${c}`);
    }
});

test("the colour match follows the base map round the edge and averages it at the pole", () => {
  // base map: red rises with longitude (a smooth first harmonic), cap image flat grey
  const ring = ringOf((lon) => [100 + 60 * Math.sin((lon * Math.PI) / 180), 80, 80]);
  const { pixels, width, height, south } = capPixels({ W: 360, H: 96, src: polarOf(() => [80, 80, 80]), ring });
  const rowAt = (lat) => Math.round(((90 - lat) / (90 - south)) * height - 0.5);
  const red = (r, lon) => pixels[(r * width + Math.round(lon + 180 - 0.5)) * 4];
  const e = rowAt(POLAR.edge);
  assert.ok(Math.abs(red(e, 90) - 160) <= 2 && Math.abs(red(e, -90) - 40) <= 2, `edge ${red(e, 90)} ${red(e, -90)}`);
  assert.ok(Math.abs(red(0, 90) - 100) <= 2 && Math.abs(red(0, -90) - 100) <= 2, "pole = mean of the edge");
});

test("the fade: transparent at 83.4° N, opaque from 84.4° N to the pole", () => {
  const { pixels, width, height, south } = capPixels({ W: 64, H: 134, src: null, ring: ringOf(() => [10, 20, 30]) });
  const alphaAt = (lat) => pixels[(Math.round(((90 - lat) / (90 - south)) * height - 0.5) * width) * 4 + 3];
  assert.equal(alphaAt(83.35), 0);
  assert.equal(alphaAt(84.5), 255);
  assert.equal(alphaAt(89.9), 255);
  const mid = alphaAt(83.9);
  assert.ok(mid > 60 && mid < 200, `mid ${mid}`);
});

test("streaks that converge on the pole are softened away", () => {
  // the classic pole smear: colour set by longitude in narrow wedges
  const src = polarOf((lon) => (Math.floor((lon + 180) / 3) % 2 ? [200, 200, 200] : [0, 0, 0]), 512);
  const { pixels, width, height, south } = capPixels({ W: 720, H: 192, src, ring: null });
  const spread = (lat) => {
    const r = Math.round(((90 - lat) / (90 - south)) * height - 0.5);
    let lo = 255;
    let hi = 0;
    for (let c = 0; c < width; c++) {
      const v = pixels[(r * width + c) * 4];
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
    return hi - lo;
  };
  assert.ok(spread(89.5) < 30, `near the pole ${spread(89.5)}`);
  assert.ok(spread(84.5) > 150, `away from the pole the image is untouched (${spread(84.5)})`);
});

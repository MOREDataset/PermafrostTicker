// The globe's North Pole, without the smear.
//
// Web Mercator base maps stop at 85.05° N, and CesiumJS stretches the edge pixels of the bottom
// (base) imagery layer over the rest of the globe: that drew the streaks around the pole. The globe
// now keeps an empty floor layer at the bottom, so no base map is ever stretched, and lays this cap
// over the base map from 83.4° N to the pole:
//   1. a polar stereographic image of the same base-map family (Esri Arctic Imagery for Esri,
//      NASA Blue Marble in EPSG:3413 for Blue Marble), reprojected to latitude and longitude;
//   2. softened within about 3° of the pole, where those images are themselves streaked (their
//      sources are latitude/longitude mosaics, whose pixels converge on the pole);
//   3. colour-matched to the base map along 84° N by adding a harmonic field (a Fourier series in
//      longitude, damped towards the pole), so the colours agree all round the seam and change
//      smoothly inside; with no polar image at all, the field alone fills the cap smoothly;
//   4. faded in over 83.4-84.4° N, where the base map still has its own pixels.
// Plain JavaScript on typed arrays, so it runs (and is tested) in Node as well as in the browser.

export const POLAR = {
  south: 83.3, // the cap texture covers south..90° N
  edge: 84, // latitude where the colours are matched to the base map
  band: 0.5, // half-width (degrees) of the band averaged on each side of the edge
  fade: [83.4, 84.4], // transparent at fade[0], opaque from fade[1] to the pole
  blurKm: 40, // softening near the pole: Gaussian sigma, km
  blurFull: 88.6, // fully softened north of this latitude...
  blurNone: 86.8, // ...not at all south of this one
  harmonics: 16, // Fourier terms of the colour match (16: features down to about 22° of longitude)
  bins: 180, // longitude bins along the edge
};

const RAD = Math.PI / 180;

/**
 * North polar stereographic projection on the WGS 84 ellipsoid: variant A (scale k0 at the pole) or
 * variant B (true scale at latTs). Returns rho(lat) in metres and forward(lat, lon) -> [x, y].
 */
export function polarStereo({ lon0, k0 = null, latTs = null, fe = 0, fn = 0, a = 6378137, invF = 298.257223563 }) {
  const f = 1 / invF;
  const e = Math.sqrt(2 * f - f * f);
  const t = (phi) => {
    const s = Math.sin(phi);
    return Math.tan(Math.PI / 4 - phi / 2) / Math.pow((1 - e * s) / (1 + e * s), e / 2);
  };
  let K;
  if (k0 != null) K = (2 * a * k0) / Math.sqrt(Math.pow(1 + e, 1 + e) * Math.pow(1 - e, 1 - e));
  else {
    const pc = latTs * RAD;
    K = (a * Math.cos(pc)) / Math.sqrt(1 - e * e * Math.sin(pc) ** 2) / t(pc);
  }
  const l0 = lon0 * RAD;
  const rho = (latDeg) => K * t(latDeg * RAD);
  return {
    rho,
    lon0: l0,
    fe,
    fn,
    forward(latDeg, lonDeg) {
      const r = rho(latDeg);
      const d = lonDeg * RAD - l0;
      return [fe + r * Math.sin(d), fn - r * Math.cos(d)];
    },
  };
}

/** EPSG:5936, WGS 84 / EPSG Alaska Polar Stereographic (Esri's Arctic basemaps). */
export const EPSG_5936 = { lon0: -150, k0: 0.994, fe: 2e6, fn: 2e6 };
/** EPSG:3413, WGS 84 / NSIDC Sea Ice Polar Stereographic North (NASA GIBS Arctic layers). */
export const EPSG_3413 = { lon0: -45, latTs: 70, fe: 0, fn: 0 };

/** Half-width (m) of a square polar image, centred on the pole, that reaches `south`. */
export const polarHalfWidth = (proj, south = POLAR.south) => Math.ceil(polarStereo(proj).rho(south) / 1000) * 1000 + 4000;

/** Latitude (degrees) of global pixel row Y of a Web Mercator map `worldPx` pixels tall. */
export const mercatorLat = (Y, worldPx) => Math.atan(Math.sinh(Math.PI * (1 - (2 * Y) / worldPx))) / RAD;

const smooth = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

/** In-place Gaussian-like blur (three box passes) of an RGB float image, wrapping nothing. */
function boxBlur3(img, w, h, sigmaPx) {
  // box width giving the requested sigma after three passes
  const r = Math.max(1, Math.round((Math.sqrt((12 * sigmaPx * sigmaPx) / 3 + 1) - 1) / 2));
  const line = new Float32Array(Math.max(w, h));
  const pass = (n, get, set) => {
    let s = 0;
    for (let i = -r; i <= r; i++) s += get(Math.min(n - 1, Math.max(0, i)));
    for (let i = 0; i < n; i++) {
      line[i] = s / (2 * r + 1);
      s += get(Math.min(n - 1, i + r + 1)) - get(Math.max(0, i - r));
    }
    for (let i = 0; i < n; i++) set(i, line[i]);
  };
  for (let k = 0; k < 3; k++) {
    for (let it = 0; it < 3; it++) {
      for (let y = 0; y < h; y++) pass(w, (x) => img[(y * w + x) * 3 + k], (x, v) => (img[(y * w + x) * 3 + k] = v));
      for (let x = 0; x < w; x++) pass(h, (y) => img[(y * w + x) * 3 + k], (y, v) => (img[(y * w + x) * 3 + k] = v));
    }
  }
}

/**
 * The polar image with its centre softened: RGB floats, blurred by sigma `blurKm` within `blurFull`
 * of the pole and blended back to the original by `blurNone`.
 */
export function softenPole({ data, size, half, proj }, opts = POLAR) {
  const P = polarStereo(proj);
  const px = (2 * half) / size;
  const out = new Float32Array(size * size * 3);
  for (let i = 0, j = 0; i < out.length; i += 3, j += 4) {
    out[i] = data[j];
    out[i + 1] = data[j + 1];
    out[i + 2] = data[j + 2];
  }
  const r1 = P.rho(opts.blurFull) / px;
  const r2 = P.rho(opts.blurNone) / px;
  const c = size / 2;
  const x0 = Math.max(0, Math.floor(c - r2 - 2));
  const x1 = Math.min(size, Math.ceil(c + r2 + 2));
  const n = x1 - x0;
  if (n < 4) return out;
  const crop = new Float32Array(n * n * 3);
  for (let y = 0; y < n; y++) crop.set(out.subarray(((y + x0) * size + x0) * 3, ((y + x0) * size + x1) * 3), y * n * 3);
  boxBlur3(crop, n, n, (opts.blurKm * 1000) / px);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const d = Math.hypot(x + x0 + 0.5 - c, y + x0 + 0.5 - c);
      if (d >= r2) continue;
      const w = 1 - smooth((d - r1) / (r2 - r1));
      const o = ((y + x0) * size + x + x0) * 3;
      const b = (y * n + x) * 3;
      for (let k = 0; k < 3; k++) out[o + k] = w * crop[b + k] + (1 - w) * out[o + k];
    }
  }
  return out;
}

/** Fourier coefficients (a_m, b_m for m = 0..M) of values sampled in equal longitude bins from 180° W. */
export function fourier(values, M) {
  const N = values.length;
  const A = new Float64Array(M + 1);
  const B = new Float64Array(M + 1);
  for (let i = 0; i < N; i++) {
    const th = (((i + 0.5) / N) * 360 - 180) * RAD;
    for (let m = 0; m <= M; m++) {
      A[m] += values[i] * Math.cos(m * th);
      B[m] += values[i] * Math.sin(m * th);
    }
  }
  for (let m = 0; m <= M; m++) {
    A[m] *= (m === 0 ? 1 : 2) / N;
    B[m] *= 2 / N;
  }
  return { A, B };
}

/**
 * The cap: RGBA pixels, W x H, rows from 90° N (top) down to opts.south, columns from 180° W eastwards.
 * @param {object|null} src   polar stereographic image centred on the pole: { data (RGBA), size, half (m), proj }
 *                            (null: no texture, the colour field alone)
 * @param {object|null} ring  the base map's top row of Web Mercator tiles: { data (RGBA), width, height },
 *                            width = height x 2^zoom (null: no colour match)
 */
export function capPixels({ W = 2048, H = 448, src = null, ring = null, opts = POLAR }) {
  const latOf = (r) => 90 - ((r + 0.5) * (90 - opts.south)) / H;
  const lonOf = (c) => -180 + ((c + 0.5) * 360) / W;
  const pol = new Float32Array(W * H * 3);

  // 1-2. the polar image, softened at the pole and resampled (bilinear) to latitude/longitude
  if (src) {
    const P = polarStereo(src.proj);
    const img = softenPole(src, opts);
    const S = src.size;
    const scale = S / (2 * src.half);
    const sinL = new Float64Array(W);
    const cosL = new Float64Array(W);
    for (let c = 0; c < W; c++) {
      const d = lonOf(c) * RAD - P.lon0;
      sinL[c] = Math.sin(d);
      cosL[c] = Math.cos(d);
    }
    for (let r = 0; r < H; r++) {
      const p = P.rho(latOf(r));
      for (let c = 0; c < W; c++) {
        const x = (p * sinL[c] + src.half) * scale - 0.5;
        const y = (src.half + p * cosL[c]) * scale - 0.5;
        const xi = Math.max(0, Math.min(S - 2, Math.floor(x)));
        const yi = Math.max(0, Math.min(S - 2, Math.floor(y)));
        const fx = Math.min(1, Math.max(0, x - xi));
        const fy = Math.min(1, Math.max(0, y - yi));
        const o = (r * W + c) * 3;
        const i00 = (yi * S + xi) * 3;
        const i01 = i00 + S * 3;
        for (let k = 0; k < 3; k++) {
          pol[o + k] = (img[i00 + k] * (1 - fx) + img[i00 + 3 + k] * fx) * (1 - fy) + (img[i01 + k] * (1 - fx) + img[i01 + 3 + k] * fx) * fy;
        }
      }
    }
  }

  // 3. colour match along the edge: mean colour per longitude bin, base map minus cap
  const NB = opts.bins;
  const stats = { matched: false, edge: [] };
  const coef = [];
  if (ring) {
    const base = new Float64Array(NB * 3);
    const nBase = new Float64Array(NB);
    const cap = new Float64Array(NB * 3);
    const nCap = new Float64Array(NB);
    const worldPx = ring.width; // a square world map: width = height of the whole Mercator map
    for (let y = 0; y < ring.height; y++) {
      if (Math.abs(mercatorLat(y + 0.5, worldPx) - opts.edge) > opts.band) continue;
      for (let x = 0; x < ring.width; x++) {
        const b = Math.min(NB - 1, Math.floor(((x + 0.5) / ring.width) * NB));
        const i = (y * ring.width + x) * 4;
        for (let k = 0; k < 3; k++) base[b * 3 + k] += ring.data[i + k];
        nBase[b]++;
      }
    }
    for (let r = 0; r < H; r++) {
      if (Math.abs(latOf(r) - opts.edge) > opts.band) continue;
      for (let c = 0; c < W; c++) {
        const b = Math.min(NB - 1, Math.floor(((c + 0.5) / W) * NB));
        for (let k = 0; k < 3; k++) cap[b * 3 + k] += pol[(r * W + c) * 3 + k];
        nCap[b]++;
      }
    }
    if (nBase.every((n) => n > 0) && nCap.every((n) => n > 0)) {
      for (let k = 0; k < 3; k++) {
        const diff = new Float64Array(NB);
        for (let b = 0; b < NB; b++) diff[b] = base[b * 3 + k] / nBase[b] - (src ? cap[b * 3 + k] / nCap[b] : 0);
        coef.push(fourier(diff, opts.harmonics));
      }
      stats.matched = true;
      stats.edge = [0, 1, 2].map((k) => Math.round(coef[k].A[0]));
    }
  }

  // the harmonic field is smooth: evaluate it on a coarse grid and interpolate
  const GW = 256;
  const GH = 64;
  const field = new Float32Array((GW + 1) * (GH + 1) * 3);
  if (coef.length) {
    const rE = polarStereo(src?.proj || EPSG_5936).rho(opts.edge);
    const rho = polarStereo(src?.proj || EPSG_5936).rho;
    for (let gy = 0; gy <= GH; gy++) {
      const lat = 90 - (gy / GH) * (90 - opts.south);
      const q = Math.min(1, rho(lat) / rE); // conformal radius: r^m cos(m theta) is harmonic
      for (let gx = 0; gx <= GW; gx++) {
        const th = (-180 + (gx / GW) * 360) * RAD;
        for (let k = 0; k < 3; k++) {
          const { A, B } = coef[k];
          let s = A[0];
          let qm = 1;
          for (let m = 1; m < A.length; m++) {
            qm *= q;
            s += qm * (A[m] * Math.cos(m * th) + B[m] * Math.sin(m * th));
          }
          field[(gy * (GW + 1) + gx) * 3 + k] = s;
        }
      }
    }
  }

  // 4. compose with the fade
  const pixels = new Uint8ClampedArray(W * H * 4);
  for (let r = 0; r < H; r++) {
    const lat = latOf(r);
    const alpha = Math.round(255 * smooth((lat - opts.fade[0]) / (opts.fade[1] - opts.fade[0])));
    const gyf = ((90 - lat) / (90 - opts.south)) * GH;
    const gy = Math.min(GH - 1, Math.floor(gyf));
    const fy = gyf - gy;
    for (let c = 0; c < W; c++) {
      const gxf = ((c + 0.5) / W) * GW;
      const gx = Math.min(GW - 1, Math.floor(gxf));
      const fx = gxf - gx;
      const o = (r * W + c) * 3;
      const p = (r * W + c) * 4;
      for (let k = 0; k < 3; k++) {
        const f00 = field[(gy * (GW + 1) + gx) * 3 + k];
        const f10 = field[(gy * (GW + 1) + gx + 1) * 3 + k];
        const f01 = field[((gy + 1) * (GW + 1) + gx) * 3 + k];
        const f11 = field[((gy + 1) * (GW + 1) + gx + 1) * 3 + k];
        pixels[p + k] = pol[o + k] + (f00 * (1 - fx) + f10 * fx) * (1 - fy) + (f01 * (1 - fx) + f11 * fx) * fy;
      }
      pixels[p + 3] = alpha;
    }
  }
  return { pixels, width: W, height: H, south: opts.south, stats };
}

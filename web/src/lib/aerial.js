// "The site from above": a small mosaic of Esri World Imagery tiles around a point, laid out with
// plain <img> tiles (no canvas, so nothing is read back across origins), with markers and a scale bar.
// Layout maths only, no browser imports, so it is tested in Node (tests/aerial.test.js).
export const ESRI_IMAGERY = "https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
export const ESRI_CREDIT = "Imagery: Esri, Maxar, Earthstar Geographics, and the GIS User Community";
const TILE = 256;

/** Web Mercator pixel position of a point at zoom z (256-pixel tiles). */
export function worldPx(lat, lon, z) {
  const n = TILE * 2 ** z;
  const s = Math.sin((Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180);
  return [((lon + 180) / 360) * n, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n];
}
/** Ground metres per pixel at a latitude and zoom. */
export const metresPerPixel = (lat, z) => (156543.03392 * Math.cos((lat * Math.PI) / 180)) / 2 ** z;

/** The largest zoom (at most maxZ) at which all points fit in w x h with `pad` pixels to spare. */
export function fitZoom(points, w, h, { maxZ = 17, minZ = 2, pad = 36 } = {}) {
  for (let z = maxZ; z > minZ; z--) {
    const px = points.map((p) => worldPx(p.lat, p.lon, z));
    const xs = px.map((p) => p[0]);
    const ys = px.map((p) => p[1]);
    if (Math.max(...xs) - Math.min(...xs) <= w - 2 * pad && Math.max(...ys) - Math.min(...ys) <= h - 2 * pad) return z;
  }
  return minZ;
}

const NICE = [5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000];

/**
 * Tiles, marker positions and a scale bar for a w x h view centred on (lat, lon) at zoom z.
 * Positions are pixels from the view's top-left corner.
 */
export function mosaic({ lat, lon, z, w, h, markers = [] }) {
  const [cx, cy] = worldPx(lat, lon, z);
  const x0 = cx - w / 2;
  const y0 = cy - h / 2;
  const n = 2 ** z;
  const tiles = [];
  for (let ty = Math.floor(y0 / TILE); ty <= Math.floor((y0 + h - 1) / TILE); ty++) {
    if (ty < 0 || ty >= n) continue;
    for (let tx = Math.floor(x0 / TILE); tx <= Math.floor((x0 + w - 1) / TILE); tx++) {
      const wx = ((tx % n) + n) % n; // wrap across the antimeridian
      tiles.push({ url: ESRI_IMAGERY.replace("{z}", z).replace("{y}", ty).replace("{x}", wx), left: tx * TILE - x0, top: ty * TILE - y0 });
    }
  }
  const marks = markers.map((m) => {
    const [mx, my] = worldPx(m.lat, m.lon, z);
    return { ...m, left: mx - x0, top: my - y0 };
  });
  const mpp = metresPerPixel(lat, z);
  const want = (w / 4) * mpp;
  const metres = NICE.reduce((best, v) => (Math.abs(Math.log(v / want)) < Math.abs(Math.log(best / want)) ? v : best));
  return { tiles, marks, scale: { metres, px: metres / mpp, label: metres >= 1000 ? `${metres / 1000} km` : `${metres} m` } };
}

const escAttr = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const pct = (v, of) => `${((100 * v) / of).toFixed(3)}%`;

/**
 * The view as HTML: a box with the aspect ratio of w x h that scales with its container. Markers
 * have kind "site" (filled), "listed" (hollow ring) or "point"; `label` is shown beside them.
 * `alt` describes the view for screen readers (the tiles themselves are decorative).
 */
export function aerialHtml({ lat, lon, z, w = 640, h = 360, markers = [], alt = "" }) {
  const m = mosaic({ lat, lon, z, w, h, markers });
  return `<div class="aerial" role="img" aria-label="${escAttr(alt)}" style="aspect-ratio:${w} / ${h}">
    ${m.tiles.map((t) => `<img src="${t.url}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" style="left:${pct(t.left, w)};top:${pct(t.top, h)};width:${pct(TILE, w)};height:${pct(TILE, h)}">`).join("")}
    ${m.marks.map((k) => `<span class="mk mk-${escAttr(k.kind || "site")}" style="left:${pct(k.left, w)};top:${pct(k.top, h)}" aria-hidden="true">${k.label ? `<span class="mk-l">${escAttr(k.label)}</span>` : ""}</span>`).join("")}
    <span class="aerial-scale" aria-hidden="true"><span style="width:${pct(m.scale.px, w)}"></span>${m.scale.label}</span>
  </div>`;
}

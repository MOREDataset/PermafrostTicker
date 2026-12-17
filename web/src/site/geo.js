// What the published reference maps say at a point (point-in-polygon on the GeoJSON layers that
// the globe also draws). The layers cover Alaska only.
import { asset } from "../data.js";

import { MAP_LAYERS, inAlaskaBox, tileOf, featureAt } from "./maplayers.js";
export { MAP_LAYERS, inAlaskaBox, featureAt };

/**
 * The pre-cut tile around a point (all eight layers clipped to a 3° x 1.5° cell, a few kB), or
 * null where the build has no tiles; then the full layers are read instead.
 */
async function tileAt(lat, lon) {
  try {
    const r = await fetch(asset(`layers/tiles/${tileOf(lat, lon)}.json`));
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}
const EMPTY = { type: "FeatureCollection", features: [] };

/** [{label, value, source}] for every layer, in the order of MAP_LAYERS. */
export async function mappedClasses(lat, lon) {
  if (!inAlaskaBox(lat, lon)) return [];
  const tile = await tileAt(lat, lon);
  return Promise.all(
    MAP_LAYERS.map(async (L) => {
      try {
        const gj = tile ? tile.layers[L.file] || EMPTY : await (await fetch(asset(`layers/${L.file}.geo.json`))).json();
        const f = featureAt(gj, lon, lat);
        return { label: L.label, value: f ? f.properties[L.prop] : null, source: L.source };
      } catch (e) {
        return { label: L.label, value: null, error: String(e.message || e), source: L.source };
      }
    }),
  );
}

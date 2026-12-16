// What the published reference maps say at a point (point-in-polygon on the GeoJSON layers that
// the globe also draws). The layers cover Alaska only.
import { asset } from "../data.js";

const JORGENSON = "Jorgenson et al. (2008), Permafrost Characteristics of Alaska";
export const MAP_LAYERS = [
  { file: "jorgenson_permafrost_extent", prop: "pf_extent", label: "Permafrost extent", source: JORGENSON },
  { file: "jorgenson_ground_ice", prop: "ICECLOWASS", label: "Ground ice content", source: JORGENSON },
  { file: "jorgenson_soil_texture", prop: "TEXTURE", label: "Soil texture", source: JORGENSON },
  { file: "jorgenson_surficial_deposits", prop: "AGGRDEPOS", label: "Surficial deposits", source: JORGENSON },
  { file: "jorgenson_mean_annual_air_temp", prop: "MAAT_NUMB", label: "Mapped mean annual air temperature (°C)", source: JORGENSON },
  { file: "jorgenson_ecoregions", prop: "ECOREGION", label: "Ecoregion", source: `${JORGENSON}, after Nowacki et al. (2001)` },
  { file: "ecoregions_level2", prop: "LEVEL_2", label: "Ecoregion, level 2", source: "Nowacki et al. (2001), Unified Ecoregions of Alaska" },
  { file: "brown_ipa_permafrost_ground_ice", prop: "ipa_class", label: "IPA permafrost and ground ice", source: "Brown et al. (2002), Circum-Arctic Map of Permafrost and Ground-Ice Conditions v2" },
];
// The reference layers were clipped to 179.9° W - 129° W and Alaska's latitudes.
export const inAlaskaBox = (lat, lon) => lat > 51 && lat < 72 && lon > -180 && lon < -129;

function ringContains(ring, x, y) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function polygonContains(poly, x, y) {
  if (!ringContains(poly[0], x, y)) return false;
  for (let h = 1; h < poly.length; h++) if (ringContains(poly[h], x, y)) return false;
  return true;
}

export function featureAt(geojson, lon, lat) {
  for (const f of geojson.features) {
    const g = f.geometry;
    if (!g) continue;
    const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
    for (const p of polys) if (polygonContains(p, lon, lat)) return f;
  }
  return null;
}

/** [{label, value, source}] for every layer, in the order above. */
export async function mappedClasses(lat, lon) {
  if (!inAlaskaBox(lat, lon)) return [];
  return Promise.all(
    MAP_LAYERS.map(async (L) => {
      try {
        const gj = await (await fetch(asset(`layers/${L.file}.geo.json`))).json();
        const f = featureAt(gj, lon, lat);
        return { label: L.label, value: f ? f.properties[L.prop] : null, source: L.source };
      } catch (e) {
        return { label: L.label, value: null, error: String(e.message || e), source: L.source };
      }
    }),
  );
}

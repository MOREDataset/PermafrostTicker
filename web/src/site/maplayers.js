// The reference map layers the site report reads at a point, and the tile grid that
// scripts/tile-layers.mjs cuts them into. Plain data, so Node scripts can import it too.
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
// 2° x 1° cells over that box: 26 x 21 tiles.
export const TILE = { lon0: -180, lat0: 51, dLon: 2, dLat: 1, nx: 26, ny: 21 };
export const tileOf = (lat, lon) => `${Math.floor((lon - TILE.lon0) / TILE.dLon)}_${Math.floor((lat - TILE.lat0) / TILE.dLat)}`;

// ---- point in polygon (even-odd rule; holes are the rings after the first)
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

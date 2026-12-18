// What data one point of the globe holds: every source behind the four layers of its data column
// (orbital, airborne, surface, subsurface), with its kind and its newest item. The rules here give
// the sources known from the point alone (coverage of the maps and models); the column adds the
// ones it has to search for (radar scenes, airborne lines, the soil database) as each answer arrives.
// Plain module, tested in tests/inventory.test.js.

export const LAYER_ORDER = ["orbital", "airborne", "surface", "subsurface"];

/** Kinds of source, each drawn with its own mark so the meaning never rests on colour alone. */
export const KINDS = {
  obs: { label: "measured", mark: "■" },
  sat: { label: "satellite", mark: "◆" },
  air: { label: "airborne survey", mark: "●" },
  map: { label: "map", mark: "▲" },
  model: { label: "model", mark: "□" },
};

/** Mainland Alaska and the near islands, where the Alaska-only maps and the IfSAR elevation exist. */
export const inAlaska = (lat, lon) => lat >= 51 && lat <= 71.6 && lon >= -170 && lon <= -129.9;

/**
 * Sources known from the point alone.
 * @param {{lat:number, lon:number, st?:object|null, soilDepths?:number[]}} p
 * @returns {{layer:string, id:string, name:string, kind:string, newest:string}[]}
 */
export function baseSources({ lat, lon, st = null, soilDepths = [] }) {
  const ak = inAlaska(lat, lon);
  const out = [];
  const add = (layer, id, name, kind, newest = "") => out.push({ layer, id, name, kind, newest });
  // orbital: global daily products shown as map layers
  add("orbital", "viirs", "True-colour image (VIIRS, NASA GIBS)", "sat", "daily");
  add("orbital", "lst", "Land surface temperature at night (MODIS Aqua)", "sat", "daily");
  add("orbital", "smap", "Surface soil moisture (SMAP Level 4)", "sat", "daily");
  // airborne
  if (ak) add("airborne", "ifsar", "Elevation from airborne radar (Alaska IfSAR, USGS 3DEP)", "air");
  // surface
  if (st) add("surface", "station", `Station ${st.id}: air temperature, humidity, power and link`, "obs");
  add("surface", "era5", "Climate since 1991 (ERA5 reanalysis)", "model", "daily, about 5 days behind");
  add("surface", "forecast", "Weather forecast (Open-Meteo models)", "model", "7 days ahead");
  if (st) add("surface", "ensemble", "Forecast ensemble for the decision tools, 51 members (ECMWF)", "model", "15 days ahead");
  // subsurface
  if (st && soilDepths.length) add("subsurface", "soil", `Soil temperature at ${listDepths(soilDepths)} (station)`, "obs");
  if (ak) {
    add("subsurface", "pf_extent", "Permafrost extent (Jorgenson et al. 2008)", "map", "2008");
    add("subsurface", "ground_ice", "Ground ice content (Jorgenson et al. 2008)", "map", "2008");
  }
  if (lat >= 45) add("subsurface", "ipa", "Permafrost zones (IPA, Brown et al. 2002)", "map", "2002");
  add("subsurface", "era5land", "Soil temperature to 2.55 m (ERA5-Land model)", "model");
  return out;
}

const listDepths = (d) => {
  const s = d.map((x) => `${x}`);
  return s.length > 1 ? `${s.slice(0, -1).join(", ")} and ${s.at(-1)} cm` : `${s[0]} cm`;
};

/** Sources grouped by layer, in the column's order, with counts. */
export function byLayer(sources) {
  return LAYER_ORDER.map((layer) => {
    const items = sources.filter((s) => s.layer === layer);
    return { layer, n: items.length, items };
  });
}

/** One line for the whole point: "17 sources: 3 measured, 5 satellite, 4 map, 5 model". */
export function inventoryLine(sources) {
  const n = sources.length;
  const parts = Object.keys(KINDS)
    .map((k) => [k, sources.filter((s) => s.kind === k).length])
    .filter(([, c]) => c)
    .map(([k, c]) => `${c} ${KINDS[k].label}`);
  return `${n} source${n === 1 ? "" : "s"}${parts.length ? `: ${parts.join(", ")}` : ""}`;
}

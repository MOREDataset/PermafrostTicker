// Map layers for each stratum of the data column. One layer per stratum is shown at a time.
// Every layer is a public product with no key, except the internal active-layer raster,
// which the Worker only serves to signed-in users.
import {
  ImageryLayer,
  WebMapTileServiceImageryProvider,
  WebMapServiceImageryProvider,
  SingleTileImageryProvider,
  WebMercatorTilingScheme,
  GeoJsonDataSource,
  Rectangle,
  Credit,
  Color,
  ColorMaterialProperty,
} from "cesium";
import { api } from "./auth.js";

const GIBS = "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best";
const JORGENSON =
  "Jorgenson et al. (2008), Permafrost Characteristics of Alaska, UAF Institute of Northern Engineering. Alaska only.";

/** Date string (YYYY-MM-DD, UTC) `days` before today. */
export function daysAgo(days) {
  return new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10);
}

function gibs(layer, level, ext, date, credit) {
  return new WebMapTileServiceImageryProvider({
    url: `${GIBS}/${layer}/default/${date}/GoogleMapsCompatible_Level${level}/{TileMatrix}/{TileRow}/{TileCol}.${ext}`,
    layer,
    style: "default",
    tileMatrixSetID: `GoogleMapsCompatible_Level${level}`,
    tilingScheme: new WebMercatorTilingScheme(),
    maximumLevel: level,
    credit: new Credit(credit),
  });
}

function wms(url, layers, credit, extra = {}) {
  return new WebMapServiceImageryProvider({
    url,
    layers,
    parameters: { transparent: true, format: "image/png", ...extra },
    credit: new Credit(credit),
  });
}

const PF_EXTENT = {
  "Continuous (>90%)": "#2b4c8c", "Discontinuous (50-90%)": "#5b8fd6", "Sporadic (10-50%)": "#a8c8f0",
  "Isolated (>0-10%)": "#dcebfa", "Unfrozen": "#f2e6c9", "Glacier": "#ffffff", "Large waterbodies (unfrozen below)": "#9ecae1",
};
const GROUND_ICE = {
  High: "#08306b", Moderate: "#4292c6", Low: "#c6dbef", Variable: "#9e9ac8", Unfrozen: "#f2e6c9", Glacier: "#ffffff",
};
const IPA_EXTENT = { Continuous: "#2b4c8c", Discontinuous: "#5b8fd6", Sporadic: "#a8c8f0", Isolated: "#dcebfa" };
const ipaColour = (cls) => IPA_EXTENT[cls.split(" ")[0]] || "#cccccc";

async function geojsonLayer(viewer, url, prop, colourOf) {
  const ds = await GeoJsonDataSource.load(url, { clampToGround: false });
  for (const e of ds.entities.values) {
    if (!e.polygon) continue;
    const cls = e.properties?.[prop]?.getValue();
    e.polygon.material = new ColorMaterialProperty(Color.fromCssColorString(colourOf(cls)).withAlpha(0.62));
    e.polygon.outline = false;
    e.polygon.height = 0;
  }
  await viewer.dataSources.add(ds);
  return { remove: () => viewer.dataSources.remove(ds, true) };
}

function imagery(viewer, provider, alpha = 0.8) {
  const layer = new ImageryLayer(provider, { alpha });
  viewer.imageryLayers.add(layer);
  return { remove: () => viewer.imageryLayers.remove(layer, true) };
}

const classLegend = (map) => ({ classes: Object.entries(map) });

// stratum -> layers
export const LAYERS = {
  orbital: [
    {
      id: "viirs",
      name: "True colour, yesterday",
      meta: "NOAA-20 VIIRS, daily, ~375 m. Polar night leaves the high Arctic dark in winter.",
      source: "NASA GIBS / Worldview, VIIRS_NOAA20_CorrectedReflectance_TrueColor",
      link: "https://worldview.earthdata.nasa.gov/",
      add: (v) => imagery(v, gibs("VIIRS_NOAA20_CorrectedReflectance_TrueColor", 9, "jpg", daysAgo(1), "NASA GIBS, NOAA-20 VIIRS"), 1),
    },
    {
      id: "lst",
      name: "Land surface temperature, night",
      meta: "Aqua MODIS, daily, 1 km, a few days behind. Cloud gaps stay empty.",
      source: "NASA GIBS, MODIS_Aqua_Land_Surface_Temp_Night (MYD11A1)",
      link: "https://lpdaac.usgs.gov/products/myd11a1v061/",
      legend: { ramp: "linear-gradient(90deg,#1b1bb0,#1fa3ff,#3ff0c0,#d8ff3a,#ffb000,#ff3000)", ends: ["colder", "warmer"] },
      add: (v) => imagery(v, gibs("MODIS_Aqua_Land_Surface_Temp_Night", 7, "png", daysAgo(6), "NASA GIBS, Aqua MODIS LST")),
    },
    {
      id: "smap",
      name: "Surface soil moisture",
      meta: "SMAP Level 4 analysis, 9 km, 0-5 cm, a few days behind. Frozen ground reads as dry.",
      source: "NASA GIBS, SMAP_L4_Analyzed_Surface_Soil_Moisture (SPL4SMAU)",
      link: "https://nsidc.org/data/spl4smau",
      legend: { ramp: "linear-gradient(90deg,#8c510a,#d8b365,#c7eae5,#5ab4ac,#01665e,#1a1aa0)", ends: ["dry", "wet"] },
      add: (v) => imagery(v, gibs("SMAP_L4_Analyzed_Surface_Soil_Moisture", 6, "png", daysAgo(6), "NASA GIBS, SMAP L4")),
    },
  ],
  airborne: [
    {
      id: "3dep",
      name: "Elevation hillshade (Alaska IfSAR)",
      meta: "USGS 3DEP; in Alaska built mostly from airborne IfSAR radar, 5 m. US only.",
      source: "USGS National Map, 3DEP Elevation (Hillshade Gray)",
      link: "https://www.usgs.gov/3d-elevation-program",
      add: (v) =>
        imagery(
          v,
          wms("https://elevation.nationalmap.gov/arcgis/services/3DEPElevation/ImageServer/WMSServer", "3DEPElevation:Hillshade Gray", "USGS 3DEP"),
          0.75,
        ),
    },
  ],
  surface: [
    {
      id: "stations",
      name: "GEOTITAN monitoring stations",
      meta: "Six weather and soil stations on the Dalton Highway corridor, online through Starlink. Always shown as pins.",
      source: "UND Alaska Permafrost Network, live files on gwscientific.com",
      fixed: true,
    },
  ],
  subsurface: [
    {
      id: "pf_extent",
      name: "Permafrost extent",
      meta: "Share of ground underlain by permafrost. Alaska only, 1:250,000.",
      source: JORGENSON,
      legend: classLegend(PF_EXTENT),
      add: (v) => geojsonLayer(v, "/layers/jorgenson_permafrost_extent.geojson", "pf_extent", (c) => PF_EXTENT[c] || "#ccc"),
    },
    {
      id: "ground_ice",
      name: "Ground ice content",
      meta: "Excess ice in the upper permafrost; high-ice ground settles when it thaws. Alaska only.",
      source: JORGENSON,
      legend: classLegend(GROUND_ICE),
      add: (v) => geojsonLayer(v, "/layers/jorgenson_ground_ice.geojson", "ICECLOWASS", (c) => GROUND_ICE[c] || "#ccc"),
    },
    {
      id: "ipa",
      name: "IPA permafrost zones",
      meta: "Circum-Arctic map, shown here for Alaska (full Arctic version to come). 1:10,000,000.",
      source: "Brown et al. (2002), Circum-Arctic Map of Permafrost and Ground-Ice Conditions v2, NSIDC GGD318",
      link: "https://nsidc.org/data/ggd318",
      legend: classLegend(IPA_EXTENT),
      add: (v) => geojsonLayer(v, "/layers/brown_ipa_permafrost_ground_ice.geojson", "ipa_class", ipaColour),
    },
    {
      id: "clay",
      name: "Clay content, 0-5 cm",
      meta: "SoilGrids 2.0 machine-learning soil map, 250 m, global.",
      source: "ISRIC SoilGrids 2.0 (CC-BY 4.0)",
      link: "https://www.isric.org/explore/soilgrids",
      legend: { ramp: "linear-gradient(90deg,#fdf0dc,#e8b77d,#c4823e,#8a4f1d)", ends: ["low", "high"] },
      add: (v) => imagery(v, wms("https://maps.isric.org/mapserv?map=/map/clay.map", "clay_0-5cm_mean", "ISRIC SoilGrids"), 0.75),
    },
    {
      id: "soc",
      name: "Soil organic carbon, 0-5 cm",
      meta: "SoilGrids 2.0, 250 m, global. Arctic peat soils stand out.",
      source: "ISRIC SoilGrids 2.0 (CC-BY 4.0)",
      link: "https://www.isric.org/explore/soilgrids",
      legend: { ramp: "linear-gradient(90deg,#fff7bc,#fec44f,#d95f0e,#662506)", ends: ["low", "high"] },
      add: (v) => imagery(v, wms("https://maps.isric.org/mapserv?map=/map/soc.map", "soc_0-5cm_mean", "ISRIC SoilGrids"), 0.75),
    },
    {
      id: "alt",
      name: "Modelled active-layer thickness",
      meta: "Internal HighwayStability model, 1 km, Dalton Highway corridor. Signed-in users only.",
      source: "HighwayStability project, baseline v3 (internal, not peer-reviewed)",
      private: true,
      add: async (v) => {
        const [info, blob] = await Promise.all([api("/api/private/alt.json"), api("/api/private/alt", { as: "blob" })]);
        const [[s, w], [n, e]] = info.bounds;
        const url = URL.createObjectURL(blob);
        const provider = await SingleTileImageryProvider.fromUrl(url, {
          rectangle: Rectangle.fromDegrees(w, s, e, n),
          credit: new Credit("Internal model (HighwayStability)"),
        });
        const h = imagery(v, provider, 0.8);
        return { remove: () => (h.remove(), URL.revokeObjectURL(url)) };
      },
      legendFrom: async () => {
        const info = await api("/api/private/alt.json");
        return {
          ramp: "linear-gradient(90deg,#440154,#3b528b,#21918c,#5ec962,#fde725)",
          ends: [`${info.vmin.toFixed(0)} cm`, `${info.vmax.toFixed(0)} cm`],
        };
      },
    },
  ],
};

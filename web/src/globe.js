// The Cesium globe, set up without Cesium ion: no ion imagery, terrain, geocoder or token.
import {
  Viewer,
  Ion,
  ImageryLayer,
  UrlTemplateImageryProvider,
  WebMapTileServiceImageryProvider,
  WebMapServiceImageryProvider,
  WebMercatorTilingScheme,
  GeographicTilingScheme,
  EllipsoidTerrainProvider,
  Rectangle,
  Credit,
  Cartesian2,
  Cartesian3,
  Math as CesiumMath,
  Color,
  ScreenSpaceEventType,
  CustomDataSource,
  ArcType,
  PolylineDashMaterialProperty,
  LabelStyle,
  HorizontalOrigin,
  VerticalOrigin,
  NearFarScalar,
} from "cesium";

// Make sure nothing can fall back to the default ion token.
Ion.defaultAccessToken = "";

export const ARCTIC_VIEW = {
  destination: Cartesian3.fromDegrees(-150, 84, 11_000_000),
  orientation: { heading: 0, pitch: -CesiumMath.PI_OVER_TWO, roll: 0 },
};

export function esriImagery() {
  return new UrlTemplateImageryProvider({
    url: "https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    maximumLevel: 17,
    credit: new Credit("Imagery: Esri, Maxar, Earthstar Geographics, and the GIS User Community"),
  });
}

export function esriTopo() {
  return new UrlTemplateImageryProvider({
    url: "https://services.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}",
    maximumLevel: 18,
    credit: new Credit("Topographic map: Esri, HERE, Garmin, USGS, NGA, and the GIS User Community"),
  });
}

/**
 * Web Mercator tiles stop at 85.05° N, so on their own they leave a hole (or a smear) at the pole.
 * This cap fills 85-90° N with NASA Blue Marble from the GIBS geographic (EPSG:4326) WMS.
 */
export function polarCap() {
  return new WebMapServiceImageryProvider({
    url: "https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi",
    layers: "BlueMarble_ShadedRelief_Bathymetry",
    parameters: { format: "image/jpeg", transparent: false },
    tilingScheme: new GeographicTilingScheme(),
    rectangle: Rectangle.fromDegrees(-180, 85, 180, 90),
    maximumLevel: 7,
    credit: new Credit("Polar cap: NASA Blue Marble via NASA GIBS"),
  });
}

export function blueMarble() {
  return new WebMapTileServiceImageryProvider({
    url: "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/default/GoogleMapsCompatible_Level8/{TileMatrix}/{TileRow}/{TileCol}.jpeg",
    layer: "BlueMarble_ShadedRelief_Bathymetry",
    style: "default",
    tileMatrixSetID: "GoogleMapsCompatible_Level8",
    tilingScheme: new WebMercatorTilingScheme(),
    maximumLevel: 8,
    credit: new Credit("NASA Blue Marble via NASA GIBS"),
  });
}

export function createGlobe(container) {
  const viewer = new Viewer(container, {
    baseLayer: new ImageryLayer(esriImagery()),
    terrainProvider: new EllipsoidTerrainProvider(),
    baseLayerPicker: false,
    geocoder: false,
    homeButton: false,
    sceneModePicker: false,
    navigationHelpButton: false,
    animation: false,
    timeline: false,
    fullscreenButton: false,
    infoBox: false,
    selectionIndicator: false,
    // Draw only when something changes (the clock, the camera, a tile): with motion paused the globe
    // stops using the GPU, which matters on field laptops running on battery.
    requestRenderMode: true,
    maximumRenderTimeChange: 0,
  });
  // 30 frames a second is smooth enough for slow satellites and halves the GPU work of 60 Hz screens.
  viewer.targetFrameRate = 30;
  // A dark ocean shows through while tiles load or if a tile server is down.
  viewer.scene.globe.baseColor = Color.fromCssColorString("#0b1d3a");
  viewer.scene.globe.enableLighting = false;
  viewer.scene.screenSpaceCameraController.minimumZoomDistance = 2_000;
  viewer.screenSpaceEventHandler.removeInputAction(ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
  const cap = new ImageryLayer(polarCap());
  viewer.imageryLayers.add(cap); // stays just above the base map
  caps.set(viewer, cap);
  styleCap(viewer, "esri");
  viewer.camera.setView(ARCTIC_VIEW);
  return viewer;
}

const BASES = { esri: esriImagery, topo: esriTopo, bluemarble: blueMarble };

// How the polar cap blends with each base map: Blue Marble is tinted towards the lighter Esri ocean,
// and the pale topographic map gets a matching flat ocean colour instead of imagery.
const caps = new WeakMap();
const CAP_STYLE = {
  esri: { show: true, hue: 0.14, brightness: 1.6, saturation: 1, contrast: 0.75, ocean: "#0b1d3a" },
  topo: { show: false, ocean: "#c9dfee" },
  bluemarble: { show: true, hue: 0, brightness: 1, saturation: 1, contrast: 1, ocean: "#0b1d3a" },
};
function styleCap(viewer, which) {
  const st = CAP_STYLE[which] || CAP_STYLE.esri;
  const cap = caps.get(viewer);
  if (cap) {
    cap.show = st.show;
    if (st.show) Object.assign(cap, { hue: st.hue, brightness: st.brightness, saturation: st.saturation, contrast: st.contrast });
  }
  viewer.scene.globe.baseColor = Color.fromCssColorString(st.ocean);
}

export function setBase(viewer, which) {
  const layers = viewer.imageryLayers;
  const base = layers.get(0);
  const next = new ImageryLayer((BASES[which] || esriImagery)());
  layers.add(next, 0);
  layers.remove(base, true);
  styleCap(viewer, which);
}

/**
 * Latitude and longitude lines for the polar view: parallels every 10° from 50° N, the Arctic
 * Circle dashed, meridians every 30°. Returns a data source whose `show` toggles it.
 */
export function addGraticule(viewer) {
  const ds = new CustomDataSource("graticule");
  const line = Color.WHITE.withAlpha(0.28);
  const parallel = (lat, material, width = 1) => {
    const pts = [];
    for (let lon = -180; lon <= 180; lon += 2) pts.push(lon, lat);
    ds.entities.add({ polyline: { positions: Cartesian3.fromDegreesArray(pts), width, material, arcType: ArcType.RHUMB } });
  };
  const label = (lon, lat, text, colour = "rgba(255,255,255,0.75)") =>
    ds.entities.add({
      position: Cartesian3.fromDegrees(lon, lat),
      label: {
        text,
        font: "11px system-ui, sans-serif",
        fillColor: Color.fromCssColorString(colour),
        outlineColor: Color.BLACK.withAlpha(0.8),
        outlineWidth: 3,
        style: LabelStyle.FILL_AND_OUTLINE,
        horizontalOrigin: HorizontalOrigin.LEFT,
        verticalOrigin: VerticalOrigin.BOTTOM,
        pixelOffset: new Cartesian2(3, -2),
        scaleByDistance: new NearFarScalar(1e6, 1, 1.2e7, 0.8),
      },
    });
  for (const lat of [50, 60, 70, 80]) {
    parallel(lat, line);
    label(-170, lat, `${lat}° N`);
  }
  const ac = 66.5642; // Arctic Circle: 90° minus the obliquity of the ecliptic (23.4358° in 2026)
  parallel(ac, new PolylineDashMaterialProperty({ color: Color.fromCssColorString("#ffd166").withAlpha(0.7), dashLength: 12 }), 1.5);
  label(-172, ac, "Arctic Circle", "rgba(255,209,102,0.95)");
  for (let lon = -180; lon < 180; lon += 30) {
    ds.entities.add({ polyline: { positions: Cartesian3.fromDegreesArray([lon, 45, lon, 89.5]), width: 1, material: line, arcType: ArcType.GEODESIC } });
    const name = lon === 0 ? "0°" : lon === -180 ? "180°" : `${Math.abs(lon)}° ${lon < 0 ? "W" : "E"}`;
    label(lon, 51, name);
  }
  viewer.dataSources.add(ds);
  return ds;
}

/**
 * Slowly turn the globe around the pole until the user touches it. `enabled` is false when the
 * user paused motion or asked the system for reduced motion; then start() does nothing.
 */
export function idleSpin(viewer, { enabled = true } = {}) {
  let allowed = enabled;
  let spinning = enabled;
  const stop = () => (spinning = false);
  const canvas = viewer.scene.canvas;
  for (const ev of ["pointerdown", "wheel", "touchstart"]) canvas.addEventListener(ev, stop, { passive: true });
  viewer.scene.preRender.addEventListener(() => {
    if (!spinning) return;
    viewer.camera.rotate(Cartesian3.UNIT_Z, -0.0006);
    viewer.scene.requestRender(); // keep drawing while the camera turns
  });
  return {
    start: () => {
      spinning = allowed;
      viewer.scene.requestRender();
    },
    stop,
    allow: (on) => {
      allowed = on;
      if (!on) spinning = false;
    },
  };
}

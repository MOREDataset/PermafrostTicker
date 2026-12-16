// The Cesium globe, set up without Cesium ion: no ion imagery, terrain, geocoder or token.
import {
  Viewer,
  Ion,
  ImageryLayer,
  UrlTemplateImageryProvider,
  WebMapTileServiceImageryProvider,
  WebMercatorTilingScheme,
  EllipsoidTerrainProvider,
  Credit,
  Cartesian3,
  Math as CesiumMath,
  Color,
  ScreenSpaceEventType,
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
    requestRenderMode: false,
  });
  // A dark ocean shows through while tiles load or if a tile server is down.
  viewer.scene.globe.baseColor = Color.fromCssColorString("#0b1d3a");
  viewer.scene.globe.enableLighting = false;
  viewer.scene.screenSpaceCameraController.minimumZoomDistance = 2_000;
  viewer.screenSpaceEventHandler.removeInputAction(ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
  viewer.camera.setView(ARCTIC_VIEW);
  return viewer;
}

export function setBase(viewer, which) {
  const layers = viewer.imageryLayers;
  const base = layers.get(0);
  const next = new ImageryLayer(which === "bluemarble" ? blueMarble() : esriImagery());
  layers.add(next, 0);
  layers.remove(base, true);
}

/** Slowly turn the globe around the pole until the user touches it. */
export function idleSpin(viewer) {
  let spinning = true;
  const stop = () => (spinning = false);
  const canvas = viewer.scene.canvas;
  for (const ev of ["pointerdown", "wheel", "touchstart"]) canvas.addEventListener(ev, stop, { passive: true });
  viewer.scene.preRender.addEventListener(() => {
    if (spinning) viewer.camera.rotate(Cartesian3.UNIT_Z, -0.0006);
  });
  return {
    start: () => (spinning = true),
    stop,
  };
}

// The North Pole on the globe: an empty floor layer under the base map, and a seamless polar cap
// over it. The pixels are made by lib/polar.js; this file fetches the images and hands the result to
// CesiumJS as an imagery layer.
import { ImageryLayer, Rectangle, GeographicTilingScheme, Event, Credit } from "cesium";
import { capPixels, polarHalfWidth, EPSG_5936, EPSG_3413, POLAR } from "./lib/polar.js";

/** An imagery provider with one canvas for its single tile (the same contract as SingleTileImageryProvider). */
class CanvasImageryProvider {
  constructor({ canvas, rectangle, credit }) {
    this._canvas = canvas;
    this._rectangle = rectangle;
    this._tilingScheme = new GeographicTilingScheme({ rectangle, numberOfLevelZeroTilesX: 1, numberOfLevelZeroTilesY: 1 });
    this._errorEvent = new Event();
    this._credit = credit ? new Credit(credit) : undefined;
  }
  get tilingScheme() { return this._tilingScheme; }
  get rectangle() { return this._rectangle; }
  get tileWidth() { return this._canvas.width; }
  get tileHeight() { return this._canvas.height; }
  get minimumLevel() { return 0; }
  get maximumLevel() { return 0; }
  get tileDiscardPolicy() { return undefined; }
  get errorEvent() { return this._errorEvent; }
  get credit() { return this._credit; }
  get proxy() { return undefined; }
  get hasAlphaChannel() { return true; }
  getTileCredits() { return []; }
  requestImage() { return Promise.resolve(this._canvas); }
  pickFeatures() { return undefined; }
}

const canvasOf = (w, h) => Object.assign(document.createElement("canvas"), { width: w, height: h });

/**
 * The bottom layer of the globe: transparent everywhere. CesiumJS stretches the edge pixels of the
 * bottom layer over the parts of the globe it does not cover, so with a Web Mercator base map at the
 * bottom the area north of 85° N filled with streaks. With this floor there, the globe's own colour
 * shows wherever no map has pixels.
 */
export function floorLayer() {
  return new ImageryLayer(new CanvasImageryProvider({ canvas: canvasOf(2, 1), rectangle: Rectangle.MAX_VALUE }));
}

const ESRI = "https://services.arcgisonline.com/arcgis/rest/services";
const GIBS_WMS_3413 = "https://gibs.earthdata.nasa.gov/wms/epsg3413/best/wms.cgi";
const SIZE = 1024; // polar image, pixels square (about 1.5 km a pixel)

const esriPolar = (service) => (half) =>
  `${ESRI}/Polar/${service}/MapServer/export?bbox=${2e6 - half},${2e6 - half},${2e6 + half},${2e6 + half}&bboxSR=5936&imageSR=5936&size=${SIZE},${SIZE}&format=jpg&f=image`;

/** For each base map: a polar image of the same family, and the base map's own top row of tiles at zoom 3. */
const SOURCES = {
  esri: {
    proj: EPSG_5936,
    polar: esriPolar("Arctic_Imagery"),
    ring: (x) => `${ESRI}/World_Imagery/MapServer/tile/3/0/${x}`,
    credit: "North of 84° N: Esri Arctic Imagery (Earthstar Geographics), colour-matched to the base map",
  },
  topo: {
    proj: EPSG_5936,
    polar: esriPolar("Arctic_Ocean_Base"),
    ring: (x) => `${ESRI}/World_Topo_Map/MapServer/tile/3/0/${x}`,
    credit: "North of 84° N: Esri Arctic Ocean Base, colour-matched to the base map",
  },
  bluemarble: {
    proj: EPSG_3413,
    polar: (half) =>
      `${GIBS_WMS_3413}?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0&LAYERS=BlueMarble_ShadedRelief_Bathymetry&STYLES=&CRS=EPSG:3413&BBOX=${-half},${-half},${half},${half}&WIDTH=${SIZE}&HEIGHT=${SIZE}&FORMAT=image/jpeg`,
    ring: (x) => `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/default/GoogleMapsCompatible_Level8/3/0/${x}.jpeg`,
    credit: "North of 84° N: NASA Blue Marble (GIBS, EPSG:3413)",
  },
};

async function bitmap(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`${new URL(url).host}: HTTP ${r.status}`);
  return createImageBitmap(await r.blob());
}

function pixelsOf(images, w, h) {
  const c = canvasOf(w, h);
  const ctx = c.getContext("2d", { willReadFrequently: true });
  images.forEach((img, i) => ctx.drawImage(img, i * img.width, 0));
  return ctx.getImageData(0, 0, w, h).data;
}

const built = new Map();

/** The cap canvas for one base map (cached). Without its polar image it is a smooth colour field. */
function capCanvas(which) {
  if (built.has(which)) return built.get(which);
  const s = SOURCES[which] || SOURCES.esri;
  const job = (async () => {
    const half = polarHalfWidth(s.proj);
    const [polar, ...tiles] = await Promise.allSettled([bitmap(s.polar(half)), ...[...Array(8).keys()].map((x) => bitmap(s.ring(x)))]);
    const ringOk = tiles.every((t) => t.status === "fulfilled");
    if (polar.status !== "fulfilled" && !ringOk) throw new Error("no polar image and no base-map tiles");
    const src = polar.status === "fulfilled" ? { data: pixelsOf([polar.value], SIZE, SIZE), size: SIZE, half, proj: s.proj } : null;
    const ring = ringOk ? { data: pixelsOf(tiles.map((t) => t.value), 8 * 256, 256), width: 8 * 256, height: 256 } : null;
    const cap = capPixels({ src, ring });
    const canvas = canvasOf(cap.width, cap.height);
    canvas.getContext("2d").putImageData(new ImageData(cap.pixels, cap.width, cap.height), 0, 0);
    return { canvas, south: cap.south, credit: src ? s.credit : "North of 84° N: colour of the base map at 84° N" };
  })();
  built.set(which, job);
  job.catch(() => built.delete(which)); // try again next time
  return job;
}

/** The cap for `which` base map as an imagery layer, or null if nothing could be fetched. */
export async function capLayer(which) {
  try {
    const cap = await capCanvas(which);
    return new ImageryLayer(
      new CanvasImageryProvider({ canvas: cap.canvas, rectangle: Rectangle.fromDegrees(-180, cap.south, 180, 90), credit: cap.credit }),
    );
  } catch (e) {
    console.warn(`Polar cap not drawn (${e.message}); the pole shows the globe colour.`);
    return null;
  }
}

export { POLAR };

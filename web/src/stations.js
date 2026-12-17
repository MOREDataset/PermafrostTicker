// The GEOTITAN stations: pins on the globe and their live values from the Worker.
import { Cartesian2, Cartesian3, Color, LabelStyle, VerticalOrigin, HorizontalOrigin, HeightReference, NearFarScalar, DistanceDisplayCondition } from "cesium";
import { asset, getLive, getSeries } from "./data.js";

import { DEPTH_COLOURS, HEALTH_COLOURS as HEALTH } from "./lib/palette.js";
export { DEPTH_COLOURS };

let meta = null;
let live = new Map();

export async function loadStationList() {
  if (!meta) meta = (await (await fetch(asset("data/stations.json"))).json()).stations;
  return meta;
}

/** Which side of the pin the name goes: stations closer than 25 km put their names apart. */
function labelSide(s, stations) {
  let near = null;
  for (const o of stations) {
    if (o === s) continue;
    const d = distanceKm(s.lat, s.lon, o.lat, o.lon);
    if (d < 25 && (!near || d < near.d)) near = { o, d };
  }
  if (!near) return "top";
  return s.lon < near.o.lon ? "left" : "right";
}

export function addStationPins(viewer, stations) {
  for (const s of stations) {
    const side = labelSide(s, stations);
    viewer.entities.add({
      id: `station:${s.id}`,
      name: s.id,
      position: Cartesian3.fromDegrees(s.lon, s.lat, 0),
      point: {
        pixelSize: 11,
        color: Color.fromCssColorString(s.colour),
        outlineColor: Color.WHITE,
        outlineWidth: 2,
        heightReference: HeightReference.NONE,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
      label: {
        text: s.id,
        font: "600 12px system-ui, sans-serif",
        fillColor: Color.WHITE,
        outlineColor: Color.BLACK,
        outlineWidth: 3,
        style: LabelStyle.FILL_AND_OUTLINE,
        verticalOrigin: side === "top" ? VerticalOrigin.BOTTOM : VerticalOrigin.CENTER,
        horizontalOrigin: side === "left" ? HorizontalOrigin.RIGHT : side === "right" ? HorizontalOrigin.LEFT : HorizontalOrigin.CENTER,
        pixelOffset: side === "top" ? new Cartesian2(0, -12) : new Cartesian2(side === "left" ? -10 : 10, 0),
        scaleByDistance: new NearFarScalar(5e5, 1, 8e6, 0.55),
        distanceDisplayCondition: new DistanceDisplayCondition(0, 9e6),
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
      properties: { kind: "station", id: s.id },
    });
  }
}

/** Colour each pin by health once live values arrive. */
export function paintHealth(viewer) {
  for (const [id, l] of live) {
    const e = viewer.entities.getById(`station:${id}`);
    if (e && l.health) e.point.outlineColor = Color.fromCssColorString(HEALTH[l.health]);
  }
}

export async function refreshLive() {
  live = new Map((await getLive()).map((l) => [l.id, l]));
  return live;
}

export const liveFor = (id) => live.get(id);
export const allLive = () => [...live.values()];
export const stationById = (id) => meta?.find((s) => s.id === id);

export async function series(id, days = 3) {
  return getSeries(id, days);
}

/** Great-circle distance in km. */
export function distanceKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const r = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * r) / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export function nearestStation(lat, lon) {
  if (!meta) return null;
  let best = null;
  for (const s of meta) {
    const d = distanceKm(lat, lon, s.lat, s.lon);
    if (!best || d < best.km) best = { station: s, km: d };
  }
  return best;
}

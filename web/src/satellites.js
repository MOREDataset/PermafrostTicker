// Earth-observation satellites on their real orbits (public CelesTrak elements + SGP4 via
// satellite.js). Positions are sampled for ±6 hours around the clock and re-sampled as the
// clock moves, so the animation can run at 60x speed or in real time.
import * as sat from "satellite.js";
import {
  Cartesian2,
  Cartesian3,
  Color,
  JulianDate,
  SampledPositionProperty,
  LagrangePolynomialApproximation,
  ReferenceFrame,
  LabelStyle,
  VerticalOrigin,
  NearFarScalar,
  DistanceDisplayCondition,
  ClockRange,
} from "cesium";
import { SATELLITES } from "./satellite-catalog.js";

const STEP_S = 60;
const HALF_WINDOW_S = 6 * 3600;

export function parseTle(text) {
  const lines = text.split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean);
  const out = new Map();
  for (let i = 0; i + 2 < lines.length; i++) {
    if (lines[i + 1]?.startsWith("1 ") && lines[i + 2]?.startsWith("2 ")) {
      out.set(lines[i].trim(), sat.twoline2satrec(lines[i + 1], lines[i + 2]));
      i += 2;
    }
  }
  return out;
}

/** Earth-fixed position (metres) of a satellite at a JS Date, or null. */
export function ecef(satrec, date) {
  const pv = sat.propagate(satrec, date);
  if (!pv || !pv.position || typeof pv.position === "boolean") return null;
  const f = sat.eciToEcf(pv.position, sat.gstime(date));
  return new Cartesian3(f.x * 1000, f.y * 1000, f.z * 1000);
}

export function altitudeKm(satrec, date) {
  const pv = sat.propagate(satrec, date);
  if (!pv || !pv.position || typeof pv.position === "boolean") return null;
  const gd = sat.eciToGeodetic(pv.position, sat.gstime(date));
  return gd.height;
}

function sample(prop, satrec, centre) {
  const start = JulianDate.addSeconds(centre, -HALF_WINDOW_S, new JulianDate());
  for (let s = 0; s <= 2 * HALF_WINDOW_S; s += STEP_S) {
    const t = JulianDate.addSeconds(start, s, new JulianDate());
    const p = ecef(satrec, JulianDate.toDate(t));
    if (p) prop.addSample(t, p);
  }
}

export async function loadSatellites(viewer, onStatus = () => {}) {
  let text;
  let source = "CelesTrak (live)";
  try {
    const r = await fetch("/api/tle");
    if (!r.ok) throw new Error();
    text = await r.text();
    if (r.headers.get("x-tle-source") !== "celestrak") source = "bundled snapshot (16 Dec 2026)";
  } catch {
    text = await (await fetch("/data/tle_fallback.txt")).text();
    source = "bundled snapshot (16 Dec 2026)";
  }
  const recs = parseTle(text);

  const clock = viewer.clock;
  clock.currentTime = JulianDate.now();
  clock.clockRange = ClockRange.UNBOUNDED;
  clock.multiplier = 60;
  clock.shouldAnimate = true;

  const items = [];
  for (const meta of SATELLITES) {
    const satrec = recs.get(meta.name);
    if (!satrec) continue;
    const colour = Color.fromCssColorString(meta.colour);
    const position = new SampledPositionProperty(ReferenceFrame.FIXED);
    position.setInterpolationOptions({ interpolationDegree: 5, interpolationAlgorithm: LagrangePolynomialApproximation });
    sample(position, satrec, clock.currentTime);
    const periodS = (2 * Math.PI) / satrec.no * 60; // satrec.no is rad/min
    const entity = viewer.entities.add({
      id: `sat:${meta.name}`,
      name: meta.label,
      position,
      point: { pixelSize: 8, color: colour, outlineColor: Color.WHITE, outlineWidth: 1.5 },
      label: {
        text: meta.label,
        font: "12px system-ui, sans-serif",
        fillColor: Color.WHITE,
        outlineColor: Color.BLACK,
        outlineWidth: 3,
        style: LabelStyle.FILL_AND_OUTLINE,
        verticalOrigin: VerticalOrigin.BOTTOM,
        pixelOffset: new Cartesian2(0, -10),
        scaleByDistance: new NearFarScalar(2e6, 1.0, 3e7, 0.6),
        distanceDisplayCondition: new DistanceDisplayCondition(0, 4e7),
      },
      path: {
        leadTime: periodS * 0.15,
        trailTime: periodS * 0.85,
        width: 1.4,
        resolution: 120,
        material: colour.withAlpha(0.55),
      },
      properties: { kind: "satellite", ...meta },
    });
    items.push({ meta, satrec, position, entity, centre: JulianDate.clone(clock.currentTime) });
  }

  // re-sample when the clock gets close to the edge of a satellite's window
  clock.onTick.addEventListener((c) => {
    for (const it of items) {
      const off = Math.abs(JulianDate.secondsDifference(c.currentTime, it.centre));
      if (off > HALF_WINDOW_S * 0.6) {
        it.position = new SampledPositionProperty(ReferenceFrame.FIXED);
        it.position.setInterpolationOptions({ interpolationDegree: 5, interpolationAlgorithm: LagrangePolynomialApproximation });
        sample(it.position, it.satrec, c.currentTime);
        it.entity.position = it.position;
        it.centre = JulianDate.clone(c.currentTime);
      }
    }
  });

  onStatus(`${items.length} satellites · orbits from ${source}`);
  return { items, source };
}

/**
 * Upcoming passes over a point: first time in the next `hours` that each satellite rises
 * above `minElevDeg`, and its maximum elevation in that pass.
 */
export function nextPasses(items, lat, lon, from = new Date(), hours = 24, minElevDeg = 20) {
  const observer = { latitude: sat.degreesToRadians(lat), longitude: sat.degreesToRadians(lon), height: 0.3 };
  const out = [];
  for (const it of items) {
    let start = null;
    let maxEl = 0;
    for (let s = 0; s <= hours * 3600; s += 30) {
      const d = new Date(from.getTime() + s * 1000);
      const pv = sat.propagate(it.satrec, d);
      if (!pv || !pv.position || typeof pv.position === "boolean") continue;
      const look = sat.ecfToLookAngles(observer, sat.eciToEcf(pv.position, sat.gstime(d)));
      const el = sat.radiansToDegrees(look.elevation);
      if (el >= minElevDeg) {
        if (!start) start = d;
        maxEl = Math.max(maxEl, el);
      } else if (start) {
        break;
      }
    }
    if (start) out.push({ meta: it.meta, time: start, maxEl });
  }
  return out.sort((a, b) => a.time - b.time);
}

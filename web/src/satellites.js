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
import { getTle } from "./data.js";
import { parseTle, nextPasses } from "./lib/orbits.js";

export { parseTle, nextPasses };

const STEP_S = 60;
const HALF_WINDOW_S = 6 * 3600;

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
  const { text, source } = await getTle();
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

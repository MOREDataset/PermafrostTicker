// Orbit maths without Cesium, shared by the globe and the site report: read TLEs and find when
// satellites are in view of a point (SGP4 via satellite.js).
import * as sat from "satellite.js";

/** Map of satellite name -> satrec from TLE text (name line + two element lines). */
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

/** Epoch of a satrec's element set as a Date. */
export function tleEpoch(satrec) {
  return new Date((satrec.jdsatepoch + (satrec.jdsatepochF || 0) - 2440587.5) * 86400000);
}

function look(satrec, observer, d) {
  const pv = sat.propagate(satrec, d);
  if (!pv || !pv.position || typeof pv.position === "boolean") return null;
  const l = sat.ecfToLookAngles(observer, sat.eciToEcf(pv.position, sat.gstime(d)));
  return { el: sat.radiansToDegrees(l.elevation), az: (sat.radiansToDegrees(l.azimuth) + 360) % 360 };
}

/**
 * Every pass of each satellite above `minElevDeg` in the next `hours`, sorted by rise time.
 * @param {Array<{meta:object, satrec:object}>} items
 * @returns {Array<{meta:object, rise:Date, set:Date, peak:Date, maxEl:number, azAtPeak:number}>}
 */
export function passes(items, lat, lon, from = new Date(), hours = 24, minElevDeg = 20, stepS = 30) {
  const observer = { latitude: sat.degreesToRadians(lat), longitude: sat.degreesToRadians(lon), height: 0.3 };
  const out = [];
  for (const it of items) {
    let cur = null;
    for (let s = 0; s <= hours * 3600; s += stepS) {
      const d = new Date(from.getTime() + s * 1000);
      const l = look(it.satrec, observer, d);
      if (!l) continue;
      if (l.el >= minElevDeg) {
        if (!cur) cur = { meta: it.meta, rise: d, set: d, peak: d, maxEl: l.el, azAtPeak: l.az };
        cur.set = d;
        if (l.el > cur.maxEl) Object.assign(cur, { peak: d, maxEl: l.el, azAtPeak: l.az });
      } else if (cur) {
        out.push(cur);
        cur = null;
      }
    }
    if (cur) out.push(cur);
  }
  return out.sort((a, b) => a.rise - b.rise);
}

/** The first pass of each satellite (the globe's compact list). */
export function nextPasses(items, lat, lon, from = new Date(), hours = 24, minElevDeg = 20) {
  const seen = new Set();
  return passes(items, lat, lon, from, hours, minElevDeg)
    .filter((p) => (seen.has(p.meta.name) ? false : seen.add(p.meta.name)))
    .map((p) => ({ meta: p.meta, time: p.rise, maxEl: p.maxEl }));
}

// Coordinate formats used by field teams and in reports: decimal degrees, degrees-minutes-seconds,
// UTM and MGRS (WGS84). Also parses what people type into the search box.
// Plain JavaScript with no browser APIs, so the unit tests can run it in Node.
import * as mgrsLib from "mgrs";

const mgrsForward = mgrsLib.forward || mgrsLib.default?.forward;
const mgrsToPoint = mgrsLib.toPoint || mgrsLib.default?.toPoint;

const RAD = Math.PI / 180;

/** "68.62814° N, 149.59264° W" */
export function formatDD(lat, lon, digits = 5) {
  return `${Math.abs(lat).toFixed(digits)}° ${lat >= 0 ? "N" : "S"}, ${Math.abs(lon).toFixed(digits)}° ${lon >= 0 ? "E" : "W"}`;
}

/** Signed decimal degrees, the form most software accepts: "68.62814, -149.59264" */
export const formatSigned = (lat, lon, digits = 5) => `${lat.toFixed(digits)}, ${lon.toFixed(digits)}`;

function dms(value, pos, neg) {
  const a = Math.abs(value);
  let d = Math.floor(a);
  let m = Math.floor((a - d) * 60);
  let s = (a - d - m / 60) * 3600;
  if (s >= 59.995) {
    s = 0;
    m += 1;
  }
  if (m === 60) {
    m = 0;
    d += 1;
  }
  return `${d}°${String(m).padStart(2, "0")}′${s.toFixed(2).padStart(5, "0")}″ ${value >= 0 ? pos : neg}`;
}

/** "68°37′41.30″ N, 149°35′33.52″ W" */
export const formatDMS = (lat, lon) => `${dms(lat, "N", "S")}, ${dms(lon, "E", "W")}`;

const BANDS = "CDEFGHJKLMNPQRSTUVWX";
export function latitudeBand(lat) {
  if (lat < -80 || lat > 84) return null;
  return BANDS[Math.min(19, Math.floor((lat + 80) / 8))];
}

/** UTM zone number including the Norway and Svalbard exceptions. */
export function utmZone(lat, lon) {
  let zone = Math.floor((lon + 180) / 6) + 1;
  if (lon >= 180) zone = 60;
  if (lat >= 56 && lat < 64 && lon >= 3 && lon < 12) zone = 32;
  if (lat >= 72 && lat < 84) {
    if (lon >= 0 && lon < 9) zone = 31;
    else if (lon >= 9 && lon < 21) zone = 33;
    else if (lon >= 21 && lon < 33) zone = 35;
    else if (lon >= 33 && lon < 42) zone = 37;
  }
  return zone;
}

/**
 * WGS84 lat/lon to UTM (Krüger series to n³, millimetre accuracy inside a zone).
 * Returns null outside 80° S to 84° N, where UPS applies instead.
 */
export function toUTM(lat, lon) {
  if (lat < -80 || lat > 84) return null;
  const a = 6378137;
  const f = 1 / 298.257223563;
  const k0 = 0.9996;
  const zone = utmZone(lat, lon);
  const lon0 = (zone - 1) * 6 - 180 + 3;
  const n = f / (2 - f);
  const A = (a / (1 + n)) * (1 + (n * n) / 4 + n ** 4 / 64);
  const alpha = [0, n / 2 - (2 * n * n) / 3 + (5 * n ** 3) / 16, (13 * n * n) / 48 - (3 * n ** 3) / 5, (61 * n ** 3) / 240];
  const e = Math.sqrt(f * (2 - f));
  const phi = lat * RAD;
  let dl = lon - lon0;
  if (dl > 180) dl -= 360;
  if (dl < -180) dl += 360;
  const lam = dl * RAD;
  const t = Math.sinh(Math.atanh(Math.sin(phi)) - e * Math.atanh(e * Math.sin(phi)));
  const xi = Math.atan2(t, Math.cos(lam));
  const eta = Math.atanh(Math.sin(lam) / Math.sqrt(1 + t * t));
  let E = eta;
  let N = xi;
  for (let j = 1; j <= 3; j++) {
    E += alpha[j] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
    N += alpha[j] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
  }
  const easting = 500000 + k0 * A * E;
  let northing = k0 * A * N;
  if (lat < 0) northing += 10_000_000;
  return { zone, band: latitudeBand(lat), hemisphere: lat >= 0 ? "N" : "S", easting, northing };
}

/** "6W 412345E 7612345N" */
export function formatUTM(u) {
  return u ? `${u.zone}${u.band} ${Math.round(u.easting)}E ${Math.round(u.northing)}N` : "n/a (polar UPS zone)";
}

/** MGRS with spaces, e.g. "6W VC 12345 67890" (5 digits = 1 m). Null near the poles. */
export function toMGRS(lat, lon, digits = 5) {
  if (lat < -80 || lat > 84 || !mgrsForward) return null;
  const s = mgrsForward([lon, lat], digits);
  const m = s.match(/^(\d{1,2}[C-X])([A-Z]{2})(\d*)$/);
  if (!m) return s;
  const nums = m[3];
  const h = nums.length / 2;
  return [m[1], m[2], nums.slice(0, h), nums.slice(h)].filter(Boolean).join(" ");
}

/** Initial great-circle bearing in degrees (0 = north). */
export function bearing(lat1, lon1, lat2, lon2) {
  const p1 = lat1 * RAD;
  const p2 = lat2 * RAD;
  const dl = (lon2 - lon1) * RAD;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}

const COMPASS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
export const compass = (deg) => COMPASS[Math.round(deg / 22.5) % 16];

/** Great-circle distance in km. */
export function distanceKm(lat1, lon1, lat2, lon2) {
  const R = 6371.0088;
  const a = Math.sin(((lat2 - lat1) * RAD) / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(((lon2 - lon1) * RAD) / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

// ---------------------------------------------------------------- parsing what people type

const valid = (lat, lon) => Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

function groupToDegrees(nums) {
  if (!nums.length || nums.length > 3) return NaN;
  const [d, m = 0, s = 0] = nums;
  if (m < 0 || m >= 60 || s < 0 || s >= 60) return NaN;
  const sign = d < 0 || Object.is(d, -0) ? -1 : 1;
  return sign * (Math.abs(d) + m / 60 + s / 3600);
}

/**
 * Read a location typed in any common form. Returns {lat, lon} or null.
 *   68.6281, -149.5926 · 68.6281 N 149.5926 W · N68 37.69 W149 35.56
 *   68°37'41.3"N 149°35'33.5"W · 6W VC 12345 67890 (MGRS)
 */
export function parseLocation(text) {
  const raw = String(text || "").trim();
  if (!raw) return null;

  // MGRS: zone, band, 100 km square, then an even number of digits
  const compact = raw.toUpperCase().replace(/\s+/g, "");
  const mg = compact.match(/^(\d{1,2})([C-HJ-NP-X])([A-HJ-NP-Z]{2})(\d*)$/);
  if (mg && mg[4].length % 2 === 0 && mgrsToPoint) {
    try {
      const [lon, lat] = mgrsToPoint(compact);
      if (valid(lat, lon)) return { lat, lon, kind: "MGRS" };
    } catch {
      /* not MGRS after all */
    }
  }

  const s = raw
    .toUpperCase()
    .replace(/[°º˚]/g, " ")
    .replace(/[′’']/g, " ")
    .replace(/[″”"]/g, " ")
    .replace(/(\d)-(?=\d)/g, "$1 ") // "68-37-41" style separators (a minus after a space is a sign)
    .replace(/([NSEW])/g, " $1 ")
    .replace(/[;,]/g, " , ");
  const tokens = s.split(/\s+/).filter(Boolean);
  if (!tokens.every((t) => /^[NSEW,]$/.test(t) || /^[+-]?\d+(\.\d+)?$/.test(t))) return null;

  const letters = tokens.filter((t) => /^[NSEW]$/.test(t));
  const groups = [];
  if (letters.length === 2) {
    const prefix = /^[NSEW]$/.test(tokens[0]);
    let cur = { h: null, nums: [] };
    for (const t of tokens) {
      if (t === ",") continue;
      if (/^[NSEW]$/.test(t)) {
        if (prefix) {
          if (cur.h || cur.nums.length) groups.push(cur);
          cur = { h: t, nums: [] };
        } else {
          cur.h = t;
          groups.push(cur);
          cur = { h: null, nums: [] };
        }
      } else cur.nums.push(Number(t));
    }
    if (prefix && (cur.h || cur.nums.length)) groups.push(cur);
  } else if (letters.length === 0) {
    const nums = [];
    const parts = [[]];
    for (const t of tokens) {
      if (t === ",") parts.push([]);
      else {
        parts.at(-1).push(Number(t));
        nums.push(Number(t));
      }
    }
    const filled = parts.filter((p) => p.length);
    if (filled.length === 2) groups.push({ h: null, nums: filled[0] }, { h: null, nums: filled[1] });
    else if (nums.length % 2 === 0 && nums.length <= 6) {
      const h = nums.length / 2;
      groups.push({ h: null, nums: nums.slice(0, h) }, { h: null, nums: nums.slice(h) });
    }
  }
  if (groups.length !== 2) return null;

  let [g1, g2] = groups;
  if (g1.h && "EW".includes(g1.h) && g2.h && "NS".includes(g2.h)) [g1, g2] = [g2, g1];
  if ((g1.h && !"NS".includes(g1.h)) || (g2.h && !"EW".includes(g2.h))) return null;
  let lat = groupToDegrees(g1.nums);
  let lon = groupToDegrees(g2.nums);
  if (g1.h === "S") lat = -Math.abs(lat);
  if (g1.h === "N") lat = Math.abs(lat);
  if (g2.h === "W") lon = -Math.abs(lon);
  if (g2.h === "E") lon = Math.abs(lon);
  return valid(lat, lon) ? { lat, lon, kind: "coordinates" } : null;
}

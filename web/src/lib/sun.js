// Sunrise, sunset, day length and the polar night / midnight sun season for any point.
// NOAA "General Solar Position Calculations" (Spencer series); sunrise and sunset use the
// standard -0.833° altitude (refraction plus the Sun's half-diameter). Good to a minute or two,
// which is plenty for field planning.
const RAD = Math.PI / 180;

function isLeap(y) {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

function solarTerms(y, dayOfYear, hourUtc) {
  const g = ((2 * Math.PI) / (isLeap(y) ? 366 : 365)) * (dayOfYear - 1 + (hourUtc - 12) / 24);
  const decl =
    0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) -
    0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const eqtime = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  return { decl, eqtime };
}

const dayOfYear = (date) => Math.floor((Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) - Date.UTC(date.getUTCFullYear(), 0, 1)) / 86400000) + 1;

/**
 * Sun times for the calendar day `ymd` ("YYYY-MM-DD", the date at the point's solar noon).
 * Returns times as Date objects (UTC instants), day length in hours, and the polar state.
 */
export function sunDay(ymd, lat, lon) {
  const [y, m, d] = ymd.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  const doy = dayOfYear(date);
  // evaluate the declination near the point's local solar noon
  const noonGuessUtc = 12 - lon / 15;
  const { decl, eqtime } = solarTerms(y, doy, noonGuessUtc);
  const phi = lat * RAD;
  const cosH = Math.cos(90.833 * RAD) / (Math.cos(phi) * Math.cos(decl)) - Math.tan(phi) * Math.tan(decl);
  const noonMin = 720 - 4 * lon - eqtime; // minutes after 00:00 UTC
  const at = (min) => new Date(Date.UTC(y, m - 1, d) + min * 60000);
  const out = { solarNoon: at(noonMin), declination: decl / RAD };
  if (cosH > 1) return { ...out, state: "polar night", hours: 0, sunrise: null, sunset: null };
  if (cosH < -1) return { ...out, state: "midnight sun", hours: 24, sunrise: null, sunset: null };
  const H = Math.acos(cosH) / RAD; // degrees
  return { ...out, state: "normal", hours: (2 * H) / 15, sunrise: at(noonMin - 4 * H), sunset: at(noonMin + 4 * H) };
}

/** Solar elevation at noon in degrees (negative in polar night). */
export function noonElevation(ymd, lat, lon) {
  const s = sunDay(ymd, lat, lon);
  return 90 - Math.abs(lat - s.declination);
}

function addDays(ymd, n) {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/**
 * The polar night (Sun never rises) and midnight sun (never sets) periods nearest to `ymd`.
 * Returns {night:{start,end}|null, day:{start,end}|null} as "YYYY-MM-DD" strings.
 */
export function polarPeriods(ymd, lat, lon) {
  const y = Number(ymd.slice(0, 4));
  const month = Number(ymd.slice(5, 7));
  // the December solstice of this winter (Jan-Apr belong to last December's winter) and the
  // June solstice of the coming or current summer (from October on, next year's)
  const dec = month <= 4 ? `${y - 1}-12-21` : `${y}-12-21`;
  const jun = month >= 10 ? `${y + 1}-06-21` : `${y}-06-21`;
  const find = (state, centre) => {
    if (sunDay(centre, lat, lon).state !== state) return null;
    let a = centre;
    let b = centre;
    for (let i = 0; i < 200 && sunDay(addDays(a, -1), lat, lon).state === state; i++) a = addDays(a, -1);
    for (let i = 0; i < 200 && sunDay(addDays(b, 1), lat, lon).state === state; i++) b = addDays(b, 1);
    return { start: a, end: b, days: Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1 };
  };
  const north = lat >= 0;
  return {
    night: find("polar night", north ? dec : jun),
    day: find("midnight sun", north ? jun : dec),
  };
}

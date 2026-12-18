// Field-visit weather windows for the next 15 days, from the hourly ECMWF ensemble (51 members).
//
// For each day: the work window (daylight and civil twilight between 08:00 and 18:00 AKST; at least the
// four hours around solar noon in the polar night), the coldest wind chill in it for every member, and
// the strongest gust. Wind chill is the 2001 US/Canada index (the NWS and Environment Canada formula,
// wind at 10 m in km/h). Risk bands follow the Army's cold-injury guidance (TB MED 508) as tabled by
// Environment and Climate Change Canada:
//   above −28 °C  low risk
//   −28 to −39    high: exposed skin can freeze in 10–30 minutes
//   −40 to −47    very high: 5–10 minutes
//   −48 to −54    severe: 2–5 minutes
//   −55 or below  extreme: under 2 minutes
// A day counts as workable when the coldest wind chill in the work window stays above −28 °C and gusts
// stay under 50 km/h (frostbite comes faster in winds over 50 km/h; tripod and mast work is unsafe).

const DAY = 86400000;
const HOUR = 3600000;
const AKST = 9 * HOUR;
const RAD = Math.PI / 180;
const finite = (v) => v != null && Number.isFinite(v);
const r = (v, d = 1) => (finite(v) ? Math.round(v * 10 ** d) / 10 ** d : null);

export const BANDS = [
  { key: "low", label: "Low risk", above: -28 },
  { key: "high", label: "High risk", above: -40, minutes: "10–30" },
  { key: "very_high", label: "Very high risk", above: -48, minutes: "5–10" },
  { key: "severe", label: "Severe risk", above: -55, minutes: "2–5" },
  { key: "extreme", label: "Extreme risk", above: -Infinity, minutes: "under 2" },
];
export const WORK = { gust_kmh: 50, from_h: 8, to_h: 18, min_hours: 4 };

/** Wind chill (°C) from air temperature (°C) and 10 m wind (km/h); the air temperature where the index does not apply. */
export function windChill(T, V) {
  if (!finite(T)) return null;
  if (!finite(V) || T > 10 || V <= 4.8) return T;
  const v = Math.pow(V, 0.16);
  return 13.12 + 0.6215 * T - 11.37 * v + 0.3965 * T * v;
}
export const bandOf = (wc) => BANDS.find((b) => wc > b.above) || BANDS.at(-1);

/** Solar elevation (degrees) at a UTC instant (NOAA general solar position, Spencer series). */
export function solarElevation(ms, lat, lon) {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const doy = Math.floor((Date.UTC(y, d.getUTCMonth(), d.getUTCDate()) - Date.UTC(y, 0, 1)) / DAY) + 1;
  const hour = d.getUTCHours() + d.getUTCMinutes() / 60;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const g = ((2 * Math.PI) / (leap ? 366 : 365)) * (doy - 1 + (hour - 12) / 24);
  const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const eqt = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const tst = hour * 60 + eqt + 4 * lon; // true solar time, minutes
  const ha = (tst / 4 - 180) * RAD;
  const phi = lat * RAD;
  const cosZ = Math.sin(phi) * Math.sin(decl) + Math.cos(phi) * Math.cos(decl) * Math.cos(ha);
  return 90 - Math.acos(Math.max(-1, Math.min(1, cosZ))) / RAD;
}

/** The hours (UTC ms) of the work window on an AKST day. */
export function workHours(ymd, lat, lon) {
  const start = Date.parse(ymd + "T00:00:00Z") + AKST;
  const hours = [];
  const elev = [];
  for (let h = WORK.from_h; h < WORK.to_h; h++) {
    const t = start + h * HOUR;
    const e = solarElevation(t + HOUR / 2, lat, lon);
    elev.push([t, e]);
    if (e >= -6) hours.push(t);
  }
  if (hours.length >= WORK.min_hours) return { hours, light: hours.length, dark: false };
  // polar night: the four hours around the highest sun
  const best = [...elev].sort((a, b) => b[1] - a[1]).slice(0, WORK.min_hours).map(([t]) => t).sort((a, b) => a - b);
  return { hours: best, light: hours.length, dark: true };
}

/**
 * Visit windows for the days the ensemble covers.
 * @param {object} a
 * @param {object} a.ensh   packed hourly ensemble (worker/ensemble.js)
 * @param {number} a.lat
 * @param {number} a.lon
 * @param {number} [a.bias] station minus ensemble air temperature, °C (decide.js biasCorrect)
 */
export function visitWindows({ ensh, lat, lon, bias = 0, today = null }) {
  const T = ensh?.vars?.temperature_2m;
  const W = ensh?.vars?.wind_speed_10m;
  const G = ensh?.vars?.wind_gusts_10m;
  if (!T?.length) return null;
  const times = ensh.time.map((t) => Date.parse(t));
  const at = new Map(times.map((t, i) => [t, i]));
  const firstDay = new Date(times[0] - AKST).toISOString().slice(0, 10);
  const lastDay = new Date(times.at(-1) - AKST).toISOString().slice(0, 10);
  const days = [];
  for (let ymd = today && today > firstDay ? today : firstDay; ymd <= lastDay; ymd = new Date(Date.parse(ymd) + DAY).toISOString().slice(0, 10)) {
    const wh = workHours(ymd, lat, lon);
    const idx = wh.hours.map((t) => at.get(t)).filter((i) => i != null);
    if (idx.length < Math.min(3, wh.hours.length)) continue;
    const perMember = T.map((tm, m) => {
      let worst = Infinity;
      let gust = 0;
      let tmin = Infinity;
      for (const i of idx) {
        const t = finite(tm[i]) ? tm[i] + bias : null;
        const wc = windChill(t, W?.[m]?.[i]);
        if (finite(wc)) worst = Math.min(worst, wc);
        if (finite(t)) tmin = Math.min(tmin, t);
        const g = G?.[m]?.[i];
        if (finite(g)) gust = Math.max(gust, g);
      }
      return { worst, gust, tmin };
    }).filter((x) => Number.isFinite(x.worst));
    if (!perMember.length) continue;
    const n = perMember.length;
    const sorted = perMember.map((x) => x.worst).sort((a, b) => a - b);
    const q = (p) => sorted[Math.min(n - 1, Math.floor(p * n))];
    const ok = perMember.filter((x) => x.worst > -28 && x.gust < WORK.gust_kmh).length / n;
    const windy = perMember.filter((x) => x.gust >= WORK.gust_kmh).length / n;
    const bands = Object.fromEntries(BANDS.map((b) => [b.key, r(perMember.filter((x) => bandOf(x.worst).key === b.key).length / n, 2)]));
    const gusts = perMember.map((x) => x.gust).sort((a, b) => a - b);
    days.push({
      date: ymd,
      light_hours: wh.light,
      polar_night: wh.dark,
      window_akst: [new Date(wh.hours[0] - AKST).toISOString().slice(11, 16), new Date(wh.hours.at(-1) + HOUR - AKST).toISOString().slice(11, 16)],
      wind_chill: { p10: r(q(0.1)), p50: r(q(0.5)), p90: r(q(0.9)) },
      band: bandOf(q(0.5)).key,
      bands,
      gust_kmh_p50: r(gusts[Math.floor(n / 2)], 0),
      p_workable: r(ok, 2),
      p_windy: r(windy, 2),
      members: n,
    });
  }
  const best = [...days].sort((a, b) => b.p_workable - a.p_workable || (a.date < b.date ? -1 : 1)).slice(0, 3).filter((d) => d.p_workable >= 0.3);
  return {
    method:
      "Hourly ECMWF ensemble (51 members), bias-corrected to the station; coldest wind chill (2001 US/Canada index) and strongest gust in the day's work window; " +
      "risk bands from TB MED 508 as tabled by Environment and Climate Change Canada.",
    bias_c: r(bias, 2),
    days,
    best: best.map((d) => d.date),
  };
}

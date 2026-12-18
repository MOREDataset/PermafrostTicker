// The hourly ECMWF ensemble (51 members, Open-Meteo Ensemble API) for the field-weather, battery and
// ground-freezing models: air temperature, wind, gusts, sunshine and model snow depth, 15 days ahead.
// IFS 0.25° runs every 6 hours with 3-hourly output (6-hourly after day 6); Open-Meteo interpolates it to
// hourly values. Times are UTC.

export const ENS_HOURLY_VARS = ["temperature_2m", "wind_speed_10m", "wind_gusts_10m", "shortwave_radiation", "snow_depth"];

export const ensHourlyUrl = (st) =>
  `https://ensemble-api.open-meteo.com/v1/ensemble?latitude=${st.lat}&longitude=${st.lon}` +
  `&hourly=${ENS_HOURLY_VARS.join(",")}&models=ecmwf_ifs025&forecast_days=15&timezone=GMT`;

const ROUND = { temperature_2m: 10, wind_speed_10m: 10, wind_gusts_10m: 10, shortwave_radiation: 1, snow_depth: 100 };

/**
 * Keep what the models use from an Open-Meteo ensemble answer: for each variable, one array of hourly
 * values per member (control first), rounded. Variables the model does not provide come back empty.
 * @returns {{time:string[], step_h:number, members:number, vars:Object<string, (number|null)[][]>}}
 */
export function packHourlyEnsemble(j) {
  const h = j?.hourly;
  if (!h?.time?.length) throw new Error("no hourly ensemble in the answer");
  const vars = {};
  let members = 0;
  for (const v of ENS_HOURLY_VARS) {
    const re = new RegExp(`^${v}(_member(\\d+))?$`);
    const keys = Object.keys(h)
      .filter((k) => re.test(k))
      .sort((a, b) => Number(a.match(re)[2] || 0) - Number(b.match(re)[2] || 0));
    const f = ROUND[v] || 10;
    vars[v] = keys
      .map((k) => h[k].map((x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * f) / f)))
      .filter((m) => m.some((x) => x != null));
    members = Math.max(members, vars[v].length);
  }
  return { time: h.time.map((t) => (t.endsWith("Z") ? t : `${t}Z`)), step_h: 1, members, vars };
}

/** Times in ms and one member's series of a packed ensemble, or null when the variable is missing. */
export const ensTimes = (p) => p.time.map((t) => Date.parse(t));
export const memberSeries = (p, v, m) => p?.vars?.[v]?.[m] ?? null;

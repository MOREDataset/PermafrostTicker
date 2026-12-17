// ERA5 requests to the Open-Meteo Historical Weather API, shared by the site report (browser) and
// the hourly GitHub Actions job (which saves the series for the six stations).
// Open-Meteo counts one call per two weeks of data, so the long history and the current year are
// asked for separately and the history is kept for months.

export const ARCHIVE = "https://archive-api.open-meteo.com/v1/archive";
export const CLIMATE_VARS = ["temperature_2m_mean", "precipitation_sum", "snowfall_sum"];
export const SOIL_VARS = [
  "soil_temperature_0_to_7cm_mean",
  "soil_temperature_7_to_28cm_mean",
  "soil_temperature_28_to_100cm_mean",
  "soil_temperature_100_to_255cm_mean",
  "snow_depth_mean",
];
export const HISTORY_START = "1991-01-01";

const DAY = 86400000;
export const ymd = (ms) => new Date(ms).toISOString().slice(0, 10);

/** Air temperature (ERA5-Land) with precipitation and snowfall (ERA5): era5_land alone has no precipitation. */
export const climateUrl = (lat, lon, start, end) =>
  `${ARCHIVE}?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}&start_date=${start}&end_date=${end}` +
  `&daily=${CLIMATE_VARS.join(",")}&models=era5_seamless&timezone=auto`;

/** ERA5-Land soil layers and snow depth over the last three years (ending eight days ago, past the ERA5 lag). */
export function soilUrl(lat, lon, now = Date.now()) {
  const start = ymd(now - 3 * 365.25 * DAY);
  const end = ymd(now - 8 * DAY);
  return `${ARCHIVE}?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}&start_date=${start}&end_date=${end}&daily=${SOIL_VARS.join(",")}&models=era5_land&timezone=auto`;
}

const r1 = (a) => (a || []).map((v) => (v == null ? null : Math.round(v * 10) / 10));

/** The parts of an Open-Meteo climate answer the report uses, rounded to 0.1. */
export const packClimate = (j) => ({
  lat: j.latitude,
  lon: j.longitude,
  elevation: j.elevation,
  timezone: j.timezone,
  time: j.daily.time,
  t: r1(j.daily.temperature_2m_mean),
  p: r1(j.daily.precipitation_sum),
  s: r1(j.daily.snowfall_sum),
});

/** History (1991 to last 31 December) plus the current year, as one series. */
export const mergeClimate = (hist, rec, lat, lon) => ({
  ...hist,
  url: climateUrl(lat, lon, HISTORY_START, rec.end), // one request that reproduces the whole series
  time: [...hist.time, ...rec.time],
  t: [...hist.t, ...rec.t],
  p: [...hist.p, ...rec.p],
  s: [...hist.s, ...rec.s],
});

/**
 * Fetch the current year (1 January to two days ago, or eight days ago when the newest days are
 * not in yet). `getJSON(url)` must throw on errors, with "limit" in the message for quota errors.
 */
export async function fetchRecent(getJSON, lat, lon, now = Date.now()) {
  const year = new Date(now).getUTCFullYear();
  const split = `${year}-01-01`;
  const empty = (end) => ({ time: [], t: [], p: [], s: [], end });
  let end = ymd(now - 2 * DAY);
  try {
    return end < split ? empty(end) : { ...packClimate(await getJSON(climateUrl(lat, lon, split, end))), end };
  } catch (e) {
    if (/limit/i.test(e.message)) throw e;
    end = ymd(now - 8 * DAY);
    return end < split ? empty(end) : { ...packClimate(await getJSON(climateUrl(lat, lon, split, end))), end };
  }
}

export const historyUrl = (lat, lon, now = Date.now()) => climateUrl(lat, lon, HISTORY_START, `${new Date(now).getUTCFullYear() - 1}-12-31`);

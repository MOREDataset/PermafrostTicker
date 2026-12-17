// Prepare the data files the GitHub Pages build reads instead of the Worker API.
// Run by .github/workflows/pages.yml (hourly once the refresh workflow is on main); also runnable by
// hand: node scripts/build-static-data.mjs
// Writes into dist/data/live/:
//   stations.json          latest values of every station
//   <ID>.json              last 7 days, quarter-hourly (globe station card)
//   <ID>_record.json       whole record: hourly and daily values, completeness, battery (site report)
//   <ID>_qtrhrly.csv       whole record, quality-controlled, quarter-hourly (download)
//   tle.txt                satellite orbit elements
//   <ID>_era5.json         ERA5 daily air temperature, precipitation and snowfall since 1991 (site report)
//   <ID>_era5soil.json     ERA5-Land soil temperature and snow depth, last 3 years (site report)
//   decisions.json         decision tools for every station: learned ground-temperature forecast from the
//                          ECMWF ensemble, winter-access indicator, battery outlook, sensor checks, priority
// The ERA5 downloads are kept between runs in .era5-cache/ (restored by actions/cache): the history
// once a year, the current year every 6 hours and the soil series daily, to stay well inside
// Open-Meteo's free limits (one call counted per two weeks of data).
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { latest, fetchTle, readFullTable, STATION_BASE } from "../worker/data.js";
import { buildRecord, recordCsv, loggerMs } from "../worker/record.js";
import { SATELLITES } from "../web/src/satellite-catalog.js";
import { historyUrl, soilUrl, packClimate, mergeClimate, fetchRecent } from "../web/src/lib/era5.js";
import * as D from "../worker/decide.js";

const out = new URL("../dist/data/live/", import.meta.url);
mkdirSync(out, { recursive: true });
const { stations } = JSON.parse(readFileSync(new URL("../web/public/data/stations.json", import.meta.url)));
const written = new Date().toISOString();

const live = await Promise.all(stations.map(latest));
writeFileSync(new URL("stations.json", out), JSON.stringify({ written, live }));
for (const l of live) console.log(`${l.id}: ${l.time ?? "no data"} air ${l.air_c ?? "-"} C, batt ${l.batt_v ?? "-"} V ${l.error ?? ""}`);

const records = new Map();
for (const st of stations) {
  try {
    const [q, d] = await Promise.all([readFullTable(st.id, "QtrHrly"), readFullTable(st.id, "HrlyDiag")]);
    const record = buildRecord(st, q.rows, d.rows, d.names);
    records.set(st.id, record);
    if (st === stations[0]) console.log(`QtrHrly columns: ${q.names.join(", ")}`);
    record.written = written;
    record.source = { directory: `${STATION_BASE}${st.id}/data/`, files: [q.file, d.file].filter(Boolean) };
    writeFileSync(new URL(`${st.id}_record.json`, out), JSON.stringify(record));
    writeFileSync(new URL(`${st.id}_qtrhrly.csv`, out), recordCsv(st, q.rows));

    // last 7 days for the station card on the globe
    const since = Date.now() - 7 * 86400_000;
    const keep = ["AirT_Primary_C", "RH", ...st.soil_channels.map((c) => `SoilT_${c.channel}_C`)];
    const rows = q.rows
      .filter((r) => loggerMs(r.TIMESTAMP) >= since)
      .map((r) => ({ t: r.TIMESTAMP.replace(" ", "T") + "-09:00", ...Object.fromEntries(keep.map((k) => [k, r[k] ?? null])) }));
    writeFileSync(new URL(`${st.id}.json`, out), JSON.stringify({ id: st.id, file: q.file, timezone: "AKST (UTC-9)", columns: keep, rows }));

    const c = record.completeness;
    console.log(
      `${st.id}: ${q.rows.length} quarter-hours ${record.first} to ${record.last} (${c ? ((100 * c.received) / c.expected).toFixed(1) : "-"}% complete), ` +
        `${rows.length} in the last 7 days; battery column ${record.battery?.column ?? "none"} (HrlyDiag has ${d.names.filter((n) => /batt/i.test(n)).join(", ") || "no Batt* columns"})`,
    );
  } catch (e) {
    console.warn(`${st.id}: record failed: ${e.message}`);
  }
}

// ---------------------------------------------------------------- downloads kept between runs
const CACHE = new URL("../.era5-cache/", import.meta.url);
mkdirSync(CACHE, { recursive: true });
const HOUR = 3600_000;
// age from the time saved inside the file (file times do not survive the cache reliably)
const fresh = (file, maxAgeMs) => {
  try {
    return Date.now() - Date.parse(JSON.parse(readFileSync(file)).fetched) < maxAgeMs;
  } catch {
    return false;
  }
};

// Satellite orbits: CelesTrak updates them every 2 hours and asks for one download per update.
const tleCache = new URL("tle.json", CACHE);
try {
  if (!fresh(tleCache, 2 * HOUR)) writeFileSync(tleCache, JSON.stringify({ text: await fetchTle(SATELLITES), fetched: new Date().toISOString() }));
  const { text, fetched } = JSON.parse(readFileSync(tleCache, "utf8"));
  writeFileSync(new URL("tle.txt", out), text);
  console.log(`TLE: CelesTrak, downloaded ${fetched}`);
} catch (e) {
  console.warn(`TLE: ${e.message}; the site falls back to the bundled snapshot`);
}

// ---------------------------------------------------------------- ERA5 for the stations
async function getJSON(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(45_000) });
  const j = await r.json().catch(() => null);
  if (!r.ok || j?.error) throw new Error(j?.reason || `HTTP ${r.status}`);
  return j;
}
// Open-Meteo's free tier allows 600 calls a minute, 5,000 an hour and 10,000 a day, and one 35-year
// history counts as about 900 calls. So: the cheap current-year and soil series first, then at most
// one history per minute. Stop when Open-Meteo refuses for the hour or day or does not answer, and
// never spend more than four minutes here; whatever is missing is tried again next hour.
const deadline = Date.now() + 4 * 60_000;
let stopped = null;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function attempt(label, fn) {
  if (stopped || Date.now() > deadline) return false;
  for (let tries = 0; tries < 2; tries++) {
    try {
      await fn();
      return true;
    } catch (e) {
      console.warn(`${label}: ${e.message}`);
      if (/minutely/i.test(e.message) && tries === 0 && Date.now() + 61_000 < deadline) {
        await pause(61_000); // the per-minute cap: wait it out once
        continue;
      }
      if (/limit|timeout|aborted/i.test(`${e.name} ${e.message}`)) stopped = e.message;
      return false;
    }
  }
  return false;
}
const year = new Date().getUTCFullYear();
const files = (st) => ({
  hist: new URL(`${st.id}_hist_${year}.json`, CACHE),
  rec: new URL(`${st.id}_recent.json`, CACHE),
  soil: new URL(`${st.id}_soil.json`, CACHE),
  ens: new URL(`${st.id}_ens.json`, CACHE),
  snow: new URL(`${st.id}_snow.json`, CACHE),
});
// the decision tools' forecast input: the 51-member ECMWF ensemble (daily mean air temperature,
// 15 days ahead and 10 days back for the bias against the station; about 5 calls) every 3 hours,
// and the model snow depth now every hour
const ensUrl = (st) =>
  `https://ensemble-api.open-meteo.com/v1/ensemble?latitude=${st.lat}&longitude=${st.lon}&daily=temperature_2m_mean&models=ecmwf_ifs025&forecast_days=15&past_days=10&timezone=America%2FAnchorage`;
const snowUrl = (st) => `https://api.open-meteo.com/v1/forecast?latitude=${st.lat}&longitude=${st.lon}&hourly=snow_depth&past_days=1&forecast_days=1&timezone=GMT`;
for (const st of stations) {
  const f = files(st);
  if (!fresh(f.ens, 3 * HOUR))
    await attempt(`${st.id}: ECMWF ensemble`, async () => writeFileSync(f.ens, JSON.stringify({ url: ensUrl(st), ...(await getJSON(ensUrl(st))), fetched: new Date().toISOString() })));
  if (!fresh(f.snow, HOUR))
    await attempt(`${st.id}: model snow depth`, async () => {
      const j = await getJSON(snowUrl(st));
      const h = j.hourly;
      let best = 0;
      h.time.forEach((t, i) => {
        if (Math.abs(Date.parse(t + "Z") - Date.now()) < Math.abs(Date.parse(h.time[best] + "Z") - Date.now())) best = i;
      });
      writeFileSync(f.snow, JSON.stringify({ url: snowUrl(st), time: h.time[best] + "Z", snow_depth_m: h.snow_depth[best], fetched: new Date().toISOString() }));
    });
}
for (const st of stations) {
  const f = files(st);
  if (!fresh(f.rec, 6 * HOUR))
    await attempt(`${st.id}: ERA5 current year`, async () =>
      writeFileSync(f.rec, JSON.stringify({ ...(await fetchRecent(getJSON, st.lat, st.lon)), fetched: new Date().toISOString() })),
    );
  if (!fresh(f.soil, 24 * HOUR))
    await attempt(`${st.id}: ERA5-Land soil`, async () => {
      const url = soilUrl(st.lat, st.lon);
      const j = await getJSON(url);
      writeFileSync(f.soil, JSON.stringify({ url, daily: j.daily, fetched: new Date().toISOString() }));
    });
}
let histories = 0;
for (const st of stations) {
  const f = files(st);
  if (existsSync(f.hist)) continue;
  if (histories > 0) await pause(61_000); // one ~900-call history per minute
  const ok = await attempt(`${st.id}: ERA5 history`, async () => writeFileSync(f.hist, JSON.stringify(packClimate(await getJSON(historyUrl(st.lat, st.lon))))));
  if (ok) console.log(`${st.id}: ERA5 history downloaded`);
  histories++;
}
if (stopped) console.warn(`ERA5: stopped early (${stopped}); the rest is tried next hour`);
for (const st of stations) {
  const f = files(st);
  try {
    if (existsSync(f.hist) && existsSync(f.rec)) {
      const hist = JSON.parse(readFileSync(f.hist));
      const { fetched, ...recent } = JSON.parse(readFileSync(f.rec));
      const merged = { ...mergeClimate(hist, recent, st.lat, st.lon), fetched };
      writeFileSync(new URL(`${st.id}_era5.json`, out), JSON.stringify(merged));
      console.log(`${st.id}: ERA5 ${merged.time[0]} to ${merged.time.at(-1)} (${merged.time.length} days)`);
    } else console.warn(`${st.id}: no ERA5 file yet (the site report asks Open-Meteo from the browser)`);
    if (existsSync(f.soil)) writeFileSync(new URL(`${st.id}_era5soil.json`, out), readFileSync(f.soil));
  } catch (e) {
    console.warn(`${st.id}: ERA5 files not written: ${e.message}`);
  }
}

// ---------------------------------------------------------------- decision tools
const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file));
  } catch {
    return null;
  }
};
const decisions = { written, method: D.METHOD, stations: {} };
for (const st of stations) {
  const record = records.get(st.id);
  if (!record) continue;
  try {
    const f = files(st);
    const out = D.stationDecisions({ st, record, live: live.find((x) => x.id === st.id), ensJ: readJson(f.ens), snowJ: readJson(f.snow) });
    decisions.stations[st.id] = out;
    console.log(D.summaryLine(st.id, out));
  } catch (e) {
    console.warn(`${st.id}: decision tools failed: ${e.stack || e.message}`);
  }
}
writeFileSync(new URL("decisions.json", out), JSON.stringify(decisions));

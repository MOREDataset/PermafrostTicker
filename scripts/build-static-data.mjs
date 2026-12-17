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
// The ERA5 downloads are kept between runs in .era5-cache/ (restored by actions/cache): the history
// once a year, the current year every 6 hours and the soil series daily, to stay well inside
// Open-Meteo's free limits (one call counted per two weeks of data).
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { latest, fetchTle, readFullTable, STATION_BASE } from "../worker/data.js";
import { buildRecord, recordCsv, loggerMs } from "../worker/record.js";
import { SATELLITES } from "../web/src/satellite-catalog.js";
import { historyUrl, soilUrl, packClimate, mergeClimate, fetchRecent } from "../web/src/lib/era5.js";

const out = new URL("../dist/data/live/", import.meta.url);
mkdirSync(out, { recursive: true });
const { stations } = JSON.parse(readFileSync(new URL("../web/public/data/stations.json", import.meta.url)));
const written = new Date().toISOString();

const live = await Promise.all(stations.map(latest));
writeFileSync(new URL("stations.json", out), JSON.stringify({ written, live }));
for (const l of live) console.log(`${l.id}: ${l.time ?? "no data"} air ${l.air_c ?? "-"} C, batt ${l.batt_v ?? "-"} V ${l.error ?? ""}`);

for (const st of stations) {
  try {
    const [q, d] = await Promise.all([readFullTable(st.id, "QtrHrly"), readFullTable(st.id, "HrlyDiag")]);
    const record = buildRecord(st, q.rows, d.rows, d.names);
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

try {
  writeFileSync(new URL("tle.txt", out), await fetchTle(SATELLITES));
  console.log("TLE: CelesTrak ok");
} catch (e) {
  console.warn(`TLE: ${e.message}; the site falls back to the bundled snapshot`);
}

// ---------------------------------------------------------------- ERA5 for the stations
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
async function getJSON(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(45_000) });
  const j = await r.json().catch(() => null);
  if (!r.ok || j?.error) throw new Error(j?.reason || `HTTP ${r.status}`);
  return j;
}
// Stop early when Open-Meteo refuses (quota) or does not answer, and never spend more than
// four minutes here: whatever is missing is tried again next hour.
let limited = false;
const deadline = Date.now() + 4 * 60_000;
for (const st of stations) {
  if (limited || Date.now() > deadline) {
    console.warn(`${st.id}: ERA5 download skipped this run (${limited ? "Open-Meteo refused or did not answer" : "time budget used"})`);
  }
  const year = new Date().getUTCFullYear();
  const histFile = new URL(`${st.id}_hist_${year}.json`, CACHE);
  const recFile = new URL(`${st.id}_recent.json`, CACHE);
  const soilFile = new URL(`${st.id}_soil.json`, CACHE);
  if (!limited && Date.now() <= deadline) try {
    if (!existsSync(histFile)) {
      writeFileSync(histFile, JSON.stringify(packClimate(await getJSON(historyUrl(st.lat, st.lon)))));
      console.log(`${st.id}: ERA5 history downloaded`);
    }
    if (!fresh(recFile, 6 * HOUR)) writeFileSync(recFile, JSON.stringify({ ...(await fetchRecent(getJSON, st.lat, st.lon)), fetched: new Date().toISOString() }));
    if (!fresh(soilFile, 24 * HOUR)) {
      const url = soilUrl(st.lat, st.lon);
      const j = await getJSON(url);
      writeFileSync(soilFile, JSON.stringify({ url, daily: j.daily, fetched: new Date().toISOString() }));
    }
  } catch (e) {
    console.warn(`${st.id}: ERA5 download failed: ${e.message}`);
    if (/minutely/i.test(e.message)) await new Promise((r) => setTimeout(r, 61_000)); // Open-Meteo's per-minute cap: wait it out once
    else if (/limit|timeout|aborted/i.test(`${e.name} ${e.message}`)) limited = true;
  }
  try {
    if (existsSync(histFile) && existsSync(recFile)) {
      const hist = JSON.parse(readFileSync(histFile));
      const rec = JSON.parse(readFileSync(recFile));
      const { fetched, ...recent } = rec;
      const merged = { ...mergeClimate(hist, recent, st.lat, st.lon), fetched };
      writeFileSync(new URL(`${st.id}_era5.json`, out), JSON.stringify(merged));
      console.log(`${st.id}: ERA5 ${merged.time[0]} to ${merged.time.at(-1)} (${merged.time.length} days)`);
    }
    if (existsSync(soilFile)) writeFileSync(new URL(`${st.id}_era5soil.json`, out), readFileSync(soilFile));
  } catch (e) {
    console.warn(`${st.id}: ERA5 files not written: ${e.message}`);
  }
}

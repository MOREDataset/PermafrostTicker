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
//                          ECMWF ensemble, winter-access indicator, battery outlook, sensor checks, priority;
//                          battery_outlook (when the battery runs flat, worker/battery.js), visits (field-visit
//                          wind-chill windows, worker/fieldwx.js), freeze (experimental freeze-back model,
//                          worker/freeze.js, kept 6 hours in .era5-cache/)
//   learning.json          active learning: how past outlooks verified, the fault model, questions for experts
//   forecast_archive.json  every outlook issued (rolling 120 days), also kept in .era5-cache/
//   stations.geojson, stations.kml  station status for GIS, ATAK and Google Earth (worker/feeds.js)
//   alerts.xml, alerts.json  Atom feed of priority changes, and its memory between builds
// and into dist/data/release/ the research download of the data page (worker/dataset.js): cleaned daily,
// hourly and quarter-hourly CSV per station, stations.csv, datapackage.json, README.md (methods and
// citation), SHA256SUMS.txt, all of it in GEOTITAN_station_data.zip, and release.json for data.html.
// The ERA5 downloads are kept between runs in .era5-cache/ (restored by actions/cache): the history
// once a year, the current year every 6 hours and the soil series daily, to stay well inside
// Open-Meteo's free limits (one call counted per two weeks of data).
import { mkdirSync, writeFileSync, readFileSync, existsSync, renameSync, rmSync } from "node:fs";
import { latest, fetchTle, readFullTable, STATION_BASE } from "../worker/data.js";
import { buildRecord, recordCsv, loggerMs } from "../worker/record.js";
import { SATELLITES } from "../web/src/satellite-catalog.js";
import { historyUrl, soilUrl, packClimate, mergeClimate, fetchRecent } from "../web/src/lib/era5.js";
import * as D from "../worker/decide.js";
import * as L from "../worker/learn.js";
import { ensHourlyUrl, packHourlyEnsemble } from "../worker/ensemble.js";
import { batteryFilter } from "../worker/battery.js";
import { visitWindows } from "../worker/fieldwx.js";
import { freezeOutlook, nFactor } from "../worker/freeze.js";
import { sensorDepths } from "../worker/depth.js";
import { assembleRelease } from "../worker/release.js";
import { ATTRIBUTION } from "../web/src/config.js";
import * as F from "../worker/feeds.js";

const out = new URL("../dist/data/live/", import.meta.url);
mkdirSync(out, { recursive: true });
const { stations } = JSON.parse(readFileSync(new URL("../web/public/data/stations.json", import.meta.url)));
const written = new Date().toISOString();

const live = await Promise.all(stations.map(latest));
writeFileSync(new URL("stations.json", out), JSON.stringify({ written, live }));
for (const l of live) console.log(`${l.id}: ${l.time ?? "no data"} air ${l.air_c ?? "-"} C, batt ${l.batt_v ?? "-"} V ${l.error ?? ""}`);

const records = new Map();
const quarterCsv = new Map(); // station id -> the quarter-hour CSV, again for the research download
for (const st of stations) {
  try {
    const [q, d] = await Promise.all([readFullTable(st.id, "QtrHrly"), readFullTable(st.id, "HrlyDiag")]);
    const record = buildRecord(st, q.rows, d.rows, d.names);
    records.set(st.id, record);
    if (st === stations[0]) console.log(`QtrHrly columns: ${q.names.join(", ")}`);
    record.written = written;
    record.source = { directory: `${STATION_BASE}${st.id}/data/`, files: [q.file, d.file].filter(Boolean) };
    writeFileSync(new URL(`${st.id}_record.json`, out), JSON.stringify(record));
    quarterCsv.set(st.id, recordCsv(st, q.rows));
    writeFileSync(new URL(`${st.id}_qtrhrly.csv`, out), quarterCsv.get(st.id));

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
// Downloads are named after the station and its position, so a station whose position changes gets
// fresh ones. Older files carried the station id only and were made at the listed position: they are
// renamed where the position has not changed and dropped where it has.
const tag = (st) => `${st.id}_${st.lat.toFixed(4)}_${st.lon.toFixed(4)}`;
const names = (st) => ({ hist: `hist_${year}`, rec: "recent", soil: "soil", ens: "ens", ensh: "ensh", snow: "snow" });
const files = (st) => Object.fromEntries(Object.entries(names(st)).map(([k, n]) => [k, new URL(`${tag(st)}_${n}.json`, CACHE)]));
for (const st of stations) {
  for (const [k, n] of Object.entries(names(st))) {
    const old = new URL(`${st.id}_${n}.json`, CACHE);
    if (!existsSync(old)) continue;
    if (!st.position?.listed && !existsSync(files(st)[k])) renameSync(old, files(st)[k]);
    else rmSync(old);
    console.log(`${st.id}: cache ${n} ${st.position?.listed ? "dropped (position changed)" : "renamed"}`);
  }
}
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
  // hourly members (air, wind, gusts, sunshine, snow) for field-visit weather, charging and freezing: every 6 hours,
  // when ECMWF has a new run
  if (!fresh(f.ensh, 6 * HOUR))
    await attempt(`${st.id}: ECMWF ensemble, hourly`, async () =>
      writeFileSync(f.ensh, JSON.stringify({ url: ensHourlyUrl(st), ...packHourlyEnsemble(await getJSON(ensHourlyUrl(st))), fetched: new Date().toISOString() })),
    );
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
// ---------------------------------------------------------------- active learning, part 1: what is known
// the forecast archive: from the cache, or else from the published site (the cache can be evicted)
const REPO = process.env.GITHUB_REPOSITORY || "MOREDataset/PermafrostTicker";
const REPO_URL = `https://github.com/${REPO}`;
const SITE_URL = `https://${REPO.split("/")[0].toLowerCase()}.github.io/${REPO.split("/")[1]}/`;
const archiveFile = new URL("forecast_archive.json", CACHE);
let archive = readJson(archiveFile);
if (!archive) {
  try {
    const r = await fetch(`${SITE_URL}data/live/forecast_archive.json`, { signal: AbortSignal.timeout(20_000) });
    if (r.ok) archive = await r.json();
    console.log(`Forecast archive: restored from the site (${archive?.forecasts?.length ?? 0} outlooks)`);
  } catch (e) {
    console.warn(`Forecast archive: none in the cache and none on the site (${e.message}); starting a new one`);
  }
}
archive ||= L.newArchive(written.slice(0, 10));
// expert answers: GitHub issues titled [QC label] by repository members (needs issues: read)
let labels = new Map();
let labelNote = "no GITHUB_TOKEN: answers not read";
if (process.env.GITHUB_TOKEN) {
  try {
    const issues = [];
    for (let page = 1; page <= 5; page++) {
      const r = await fetch(`https://api.github.com/repos/${REPO}/issues?state=all&per_page=100&page=${page}`, {
        headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
        signal: AbortSignal.timeout(20_000),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const batch = await r.json();
      issues.push(...batch);
      if (batch.length < 100) break;
    }
    labels = L.parseLabels(issues);
    labelNote = `${labels.size} answer${labels.size === 1 ? "" : "s"} from ${issues.length} issues`;
  } catch (e) {
    labelNote = `answers not read (${e.message})`;
  }
}
console.log(`Expert answers: ${labelNote}`);

// ---------------------------------------------------------------- predictions
// Each runs on its own: one that fails leaves the others and the decisions in place.
const FREEZE_MODEL = "freeze-1";
const akstToday = () => new Date(Date.now() - 9 * HOUR).toISOString().slice(0, 10);
function predictions({ st, record, f, behaviour }) {
  const res = {};
  const series = D.dailySeries(record);
  const ens = D.ensembleMembers(readJson(f.ens));
  const bc = ens && series ? D.biasCorrect(ens, series) : null;
  const era5 = readJson(new URL(`${st.id}_era5.json`, out));
  const e5 = era5?.time ? new Map(era5.time.map((d, i) => [d, era5.t[i]])) : new Map();
  const ensh = readJson(f.ensh);
  try {
    // air ahead: the bias-corrected ECMWF members for 15 days, then the same dates in ten past winters
    const at = bc ? new Map(bc.ens.dates.map((d, i) => [d, i])) : new Map();
    const airAhead = (day, m) => {
      if (at.has(day)) return bc.ens.members[m % bc.ens.members.length][at.get(day)];
      return e5.get(`${Number(day.slice(0, 4)) - 1 - (m % 10)}${day.slice(4)}`) ?? null;
    };
    const b = batteryFilter({ record, lat: st.lat, airAhead });
    // a station silent for over 6 hours (the late/silent rule) has no outlook ahead of it: say since when
    const lastMs = record.battery?.t?.at(-1);
    if (b && !b.external_power && lastMs && Date.now() - lastMs > 6 * HOUR) b.silent_now = { since: new Date(lastMs).toISOString() };
    if (b) {
      res.battery_outlook = b;
      const s = b.silent;
      console.log(`${st.id} battery outlook: ${b.silent_now ? `silent since ${b.silent_now.since}; ` : ""}${b.external_power ? "outside power" : b.too_short ? `too short since ${b.since}` : `low ${b.last_low_v} V, median ${b.last_median_v} V, trend ${b.trend_v_per_week.p50} V/week; silent ${s.median_date ?? "not within 90 days"} (10–90%: ${s.p10_date ?? "–"} to ${s.p90_date ?? "later"}), chance within 90 days ${s.p_within}`}`);
    }
  } catch (e) {
    console.warn(`${st.id}: battery outlook failed: ${e.stack || e.message}`);
  }
  try {
    const v = ensh && visitWindows({ ensh, lat: st.lat, lon: st.lon, bias: bc?.bias_c ?? 0, today: akstToday() });
    if (v) {
      res.visits = v;
      console.log(`${st.id} visit windows: ${v.days.length} days, best ${v.best.join(", ") || "none"}; ` + v.days.slice(0, 5).map((d) => `${d.date.slice(5)} ${Math.round(100 * d.p_workable)}% (wind chill ${d.wind_chill.p50})`).join(", "));
    }
  } catch (e) {
    console.warn(`${st.id}: visit windows failed: ${e.stack || e.message}`);
  }
  try {
    const nf = nFactor(record, behaviour);
    if (nf) {
      res.n_factor = nf;
      console.log(`${st.id} freezing n-factor this winter: ${nf.freezing} (surface ${nf.surface_fi_cd} / air ${nf.air_fi_cd} °C·d since ${nf.from}, ${nf.sensor.key})`);
    }
  } catch (e) {
    console.warn(`${st.id}: n-factor failed: ${e.stack || e.message}`);
  }
  try {
    // where each soil sensor really sits, from how heat moves between them (worker/depth.js)
    const t0 = Date.now();
    const sd = sensorDepths(record, behaviour, { seed: [...st.id].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) });
    if (sd) {
      res.sensor_depths = sd;
      const ho = sd.holdout ? `; hold-out ${sd.holdout.inside}/${sd.holdout.n} labels inside the 80% range, median error ${sd.holdout.median_abs_error_cm} cm` : "";
      console.log(`${st.id} sensor depths (${Date.now() - t0} ms, ${sd.status}${sd.state ? `, ${sd.state} hours` : ""}): ${sd.summary}` + (sd.sensors.some((x) => x.depth_cm) ? ` [${sd.sensors.map((x) => `${x.label_cm}→${x.depth_cm ? x.depth_cm.p50 : x.verdict}`).join(", ")}]` : "") + ho);
    }
  } catch (e) {
    console.warn(`${st.id}: sensor depths failed: ${e.stack || e.message}`);
  }
  try {
    const cacheFile = new URL(`${tag(st)}_freeze.json`, CACHE);
    let fz = fresh(cacheFile, 6 * HOUR) ? readJson(cacheFile) : null;
    const cached = fz?.model === FREEZE_MODEL;
    if (!cached) {
      fz = freezeOutlook({ st, record, behaviour, era5, soilJ: readJson(f.soil), ens, ensBias: bc?.bias_c ?? 0, ensh });
      if (fz) {
        fz = { model: FREEZE_MODEL, computed: new Date().toISOString(), ...fz };
        writeFileSync(cacheFile, JSON.stringify(fz));
      }
    }
    if (fz) {
      res.freeze = fz;
      console.log(`${st.id} freeze-back (experimental${cached ? `, kept from ${fz.computed}` : fz.run_ms != null ? `, ${fz.run_ms} ms` : ""}): ` + (fz.skipped || fz.depths.map((d) => `${d.depth_cm} cm ${d.frozen.already ? "frozen" : `${d.frozen.median_date ?? "not by " + fz.horizon_days + " d"}`}`).join(", ")));
    }
  } catch (e) {
    console.warn(`${st.id}: freeze-back model failed: ${e.stack || e.message}`);
  }
  return res;
}

// ---------------------------------------------------------------- decisions, with what was learned
const decisions = { written, method: D.METHOD, stations: {} };
const eventsBy = {};
const verification = {};
const masksBy = {};
for (const st of stations) {
  const record = records.get(st.id);
  if (!record) continue;
  try {
    const f = files(st);
    const events = L.detectEvents(st.id, record);
    const masks = L.faultMasks(st.id, events, labels);
    const ver = L.verifyForecasts(archive, st.id, D.dailySeries(record));
    const calibration = Object.fromEntries(ver.depths.map((d) => [d.depth_cm, d.calibration]));
    const out = D.stationDecisions({ st, record, live: live.find((x) => x.id === st.id), ensJ: readJson(f.ens), snowJ: readJson(f.snow), masks, calibration });
    decisions.stations[st.id] = out;
    eventsBy[st.id] = [...events, ...L.detectDepartures(st.id, out.series, out.models)];
    verification[st.id] = ver;
    masksBy[st.id] = masks;
    archive = L.archiveForecasts(archive, st.id, out.soil, written);
    console.log(D.summaryLine(st.id, out));
    console.log(`${st.id} learning: ${eventsBy[st.id].length} events, ${masks.length} answered faults masked, ${ver.all.n_scored} outlook days scored` + `${ver.depths.some((d) => d.calibration.applied) ? `, ranges recalibrated (${ver.depths.map((d) => `${d.depth_cm} cm ×${d.calibration.scale}`).join(", ")})` : ""}`);
    const behaviour = L.sensorBehaviour(L.airCoupling(record));
    console.log(`${st.id} sensors vs air: ` + behaviour.map((b) => `${b.depth_cm} cm coupling ${b.coupling} swing ${b.swing} noise ${b.noise_c} °C${b.notes.length ? ` [${b.surface_like ? "surface-like" : ""}${b.notes.some((n) => n.includes("swapped")) ? " swapped?" : ""}]` : ""}`).join("; "));
    Object.assign(out, predictions({ st, record, f, behaviour }));
  } catch (e) {
    console.warn(`${st.id}: decision tools failed: ${e.stack || e.message}`);
  }
}
writeFileSync(new URL("decisions.json", out), JSON.stringify(decisions));

// ---------------------------------------------------------------- active learning, part 2: what to ask
try {
  const learning = L.learningReport({ stations, records, decisions, eventsBy, verification, masksBy, labels, labelNote, archive, repoUrl: REPO_URL, siteUrl: SITE_URL, written });
  writeFileSync(new URL("learning.json", out), JSON.stringify(learning));
  writeFileSync(archiveFile, JSON.stringify(archive));
  writeFileSync(new URL("forecast_archive.json", out), JSON.stringify(archive));
  const n = learning.network;
  console.log(`Learning: ${n.events} events, ${n.questions} questions, ${learning.model.answers_used} answers used; archive ${n.outlooks_archived} outlooks since ${n.archive_started}`);
} catch (e) {
  console.warn(`Learning step failed: ${e.stack || e.message}`);
}

// ---------------------------------------------------------------- the research download (data.html)
try {
  const relDir = new URL("../release/", out);
  mkdirSync(relDir, { recursive: true });
  const { files, archive, release } = assembleRelease({ stations, records, decisions, masksBy, quarterCsv, written, homepage: `${SITE_URL}data.html`, cite: ATTRIBUTION.citation });
  for (const f of files) writeFileSync(new URL(f.path, relDir), f.buf);
  writeFileSync(new URL(release.zip.path, relDir), archive);
  writeFileSync(new URL("release.json", relDir), JSON.stringify(release));
  console.log(`Data release ${release.version}: ${files.length} files, ZIP ${(archive.length / 1e6).toFixed(2)} MB, ${release.masked} masked fault${release.masked === 1 ? "" : "s"}`);
} catch (e) {
  console.warn(`Data release failed: ${e.stack || e.message}`);
}

// ---------------------------------------------------------------- status for other tools (worker/feeds.js)
// stations.geojson / stations.kml for GIS, ATAK and Google Earth; alerts.xml, an Atom feed of priority changes.
// The feed remembers the last build's levels in alerts.json: from the published site (what readers last saw),
// else from the cache.
try {
  const rows = F.statusRows({ stations, live, decisions, siteUrl: SITE_URL });
  writeFileSync(new URL("stations.geojson", out), JSON.stringify(F.stationsGeoJSON({ rows, written, siteUrl: SITE_URL })));
  writeFileSync(new URL("stations.kml", out), F.stationsKml({ rows, written, siteUrl: SITE_URL }));
  const alertsCache = new URL("alerts.json", CACHE);
  let previous = null;
  try {
    const r = await fetch(`${SITE_URL}data/live/alerts.json`, { signal: AbortSignal.timeout(20_000) });
    if (r.ok) previous = await r.json();
  } catch (e) {
    console.warn(`Alerts: last build's state not on the site (${e.message})`);
  }
  previous ||= readJson(alertsCache);
  const alerts = F.updateAlerts({ rows, previous, written, siteUrl: SITE_URL });
  writeFileSync(new URL("alerts.json", out), JSON.stringify(alerts));
  writeFileSync(alertsCache, JSON.stringify(alerts));
  writeFileSync(new URL("alerts.xml", out), F.alertsAtom({ alerts, siteUrl: SITE_URL }));
  const fresh = alerts.entries.filter((e) => e.time === written);
  console.log(`Feeds: GeoJSON + KML for ${rows.length} stations; alerts ${previous ? "compared with the last build" : "started"}, ${fresh.length} new: ${fresh.map((e) => e.title).join(" | ") || "no change"}`);
} catch (e) {
  console.warn(`Feeds failed: ${e.stack || e.message}`);
}

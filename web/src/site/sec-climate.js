// Climate section of the site report: ERA5-Land air temperature since 1991, cold-regions indices
// (freezing and thawing, mean and design), this winter against the last 30, monthly normals, and the
// reanalysis ground temperature and snow of the last three years.
import { climateSummary } from "../lib/climate.js";
import { timeChart, barChart, attachHover } from "../lib/svgchart.js";
import { esc, fmt, fmtInt, signed, block, failed, getJSON, cacheGet, cacheSet, addSource, report, download, toCsv, dmy } from "./util.js";
import { getDecisions } from "../lib/decisions.js";
import { STATIC, asset } from "../data.js";
import { brief, briefSkip } from "./brief.js";
import { SOIL_VARS, soilUrl, packClimate, mergeClimate, fetchRecent, historyUrl } from "../lib/era5.js";
const F = (cd) => cd * 1.8; // °C·days to °F·days
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Daily ERA5 air temperature, precipitation and snowfall since 1991. For the six stations the hourly
 * GitHub Actions job saves this series next to the site; anywhere else the browser asks Open-Meteo,
 * keeping the years up to last 31 December for 120 days and the current year for 12 hours.
 */
async function era5Daily(lat, lon, stationId) {
  if (stationId && STATIC) {
    try {
      const j = await getJSON(asset(`data/live/${stationId}_era5.json`), { timeout: 20000 });
      if (j?.time?.length) return j;
    } catch {
      /* not saved yet: ask Open-Meteo from the browser */
    }
  }
  const DAY = 86400000;
  const where = `${lat.toFixed(3)},${lon.toFixed(3)}`;
  const year = new Date().getUTCFullYear();
  // the small current-year request goes first: Open-Meteo admits a request while the minute's count
  // is under 600 calls, and the 35-year history alone counts about 900
  const recKey = `era5r:${where}`;
  let rec = cacheGet(recKey, DAY / 2);
  if (!rec) {
    rec = await fetchRecent((url) => getJSON(url, { timeout: 30000 }), lat, lon);
    cacheSet(recKey, rec);
  }
  const histKey = `era5h:${where}:${year}`;
  let hist = cacheGet(histKey, 120 * DAY);
  if (!hist) {
    hist = packClimate(await getJSON(historyUrl(lat, lon), { timeout: 60000 }));
    cacheSet(histKey, hist);
  }
  return mergeClimate(hist, rec, lat, lon);
}

export async function climateSection(root, ctx) {
  const { lat, lon } = ctx;
  root.insertAdjacentHTML(
    "beforeend",
    `<p class="lead">Daily mean air temperature from the ERA5-Land reanalysis (about 9 km grid, adjusted to this point's elevation), with precipitation and snowfall from ERA5.
     Indices follow the US Army / DoD cold-regions definitions (UFC 3-130-01, TM 5-852-6): the freezing index is the drop of the cumulative degree-day curve over a winter (July–June),
     the traditional design freezing index the mean of the three coldest winters in the latest 30, and the modern design freezing index (UFC 3-130-01, 3 Dec 2024, §2-5.3, required there for pavement and foundation design) the mean plus 1.5 standard deviations of those 30 winters; thawing indices likewise for summers (three warmest).</p>`,
  );
  const kpiBox = block(root, "Key numbers", ["model", "calc"], { wide: true });
  const maatBox = block(root, "Mean annual air temperature", ["model", "calc"], { wide: true });
  const fiBox = block(root, "Freezing index per winter", ["model", "calc"]);
  const tiBox = block(root, "Thawing index per summer", ["model", "calc"]);
  const curBox = block(root, "This winter so far", ["model", "calc"], { wide: true });
  const normBox = block(root, "Monthly normals, 1991–2020", ["model", "calc"], { fold: true });
  const dlBox = block(root, "Data", [], { fold: true });
  const soilBox = block(root, "Model ground temperature and snow depth, last 3 years", ["model"], { wide: true, fold: true });
  soilSection(soilBox, lat, lon, ctx.st?.id);

  let d;
  try {
    d = await era5Daily(lat, lon, ctx.st?.id);
  } catch (e) {
    const why = /timed out|limit/i.test(e.message)
      ? `${e.message}. Open-Meteo's free service allows about ten new 35-year requests per internet connection per day; the six station reports do not use it. Try again later.`
      : e.message;
    for (const b of [kpiBox, maatBox, fiBox, tiBox, curBox, normBox, dlBox]) b.innerHTML = failed("The ERA5 climate record", why);
    briefSkip("winter");
    briefSkip("design");
    return null;
  }
  addSource({
    id: "era5",
    name: "ERA5-Land and ERA5 reanalyses (ECMWF / Copernicus Climate Change Service) via the Open-Meteo Historical Weather API",
    what: "Daily air temperature since 1991 (ERA5-Land), precipitation and snowfall (ERA5)",
    url: "https://open-meteo.com/en/docs/historical-weather-api",
    doi: "10.24381/cds.e2161bac (ERA5-Land); 10.24381/cds.adbb2d47 (ERA5); 10.5281/zenodo.7970649 (Open-Meteo)",
    licence: "Copernicus licence; Open-Meteo output CC BY 4.0",
    query: d.url,
  });
  const c = climateSummary(d.time, d.t, { snow: d.s, precip: d.p });
  if (!c) {
    kpiBox.innerHTML = `<div class="muted">No reanalysis data here (open water or ice?).</div>`;
    briefSkip("winter");
    briefSkip("design");
    return null;
  }
  const fz = c.freezing;
  const th = c.thawing;
  const tr = c.trend;
  brief("design", {
    level: "info",
    text:
      `Design freezing index ${fz.designModern != null ? `${fmtInt(fz.designModern)} °C·d (${fmtInt(F(fz.designModern))} °F·d, UFC 3-130-01 (2024) modern: mean + 1.5 SD; traditional 3-coldest ${fmtInt(fz.design)} °C·d)` : `${fmtInt(fz.design)} °C·d (${fmtInt(F(fz.design))} °F·d)`} and design thawing index ${fmtInt(th.design)} °C·d (${fmtInt(F(th.design))} °F·d), ` +
      `from ERA5 over ${fz.span}; mean annual air temperature ${fmt(c.maatRecent, 1, " °C")}${tr ? `, changing ${signed(tr.perDecade, 2)} °C per decade since 1991 (±${tr.se2PerDecade.toFixed(2)})` : ""}.`,
    href: "#climate",
  });
  if (c.current) {
    const cur = c.current;
    const more = cur.fddToDate > cur.medianToDate;
    brief("winter", {
      level: "info",
      text: `${fmtInt(cur.fddToDate)} °C·d of frost since 1 July (to ${cur.asOf}), ${more ? "more" : "less"} than the median of ${fmtInt(cur.medianToDate)} for the date: ${more ? "a colder" : "a milder"} start than usual. ${cur.colderCount} of the last ${cur.comparedWith} winters had more frost by this date.`,
      href: "#climate",
    });
  } else briefSkip("winter");
  const kpi = (v, k, sub = "") => `<div class="kpi"><div class="v">${v}</div><div class="k">${k}</div>${sub ? `<div class="s">${sub}</div>` : ""}</div>`;
  kpiBox.innerHTML = `<div class="kpis">
      ${kpi(fmt(c.maatRecent, 1, " °C"), `Mean annual air temperature`, `latest ${th.n} years, ${esc(th.span)}`)}
      ${tr ? kpi(`${signed(tr.perDecade, 2)} °C`, "per decade, 1991–" + tr.to, `±${tr.se2PerDecade.toFixed(2)} (2 SE, OLS on annual means)`) : ""}
      ${kpi(`${fmtInt(fz.mean)} °C·d`, "Mean freezing index", `${fmtInt(F(fz.mean))} °F·d · ${fz.n} winters ${esc(fz.span)}`)}
      ${fz.designModern != null ? kpi(`${fmtInt(fz.designModern)} °C·d`, "Design freezing index, modern (UFC 2024)", `${fmtInt(F(fz.designModern))} °F·d · mean + 1.5 SD (SD ${fmtInt(fz.sd)} °C·d) of ${fz.n} winters; for pavements and foundations`) : ""}
      ${kpi(`${fmtInt(fz.design)} °C·d`, fz.designModern != null ? "Design freezing index, traditional" : "Design freezing index", `${fmtInt(F(fz.design))} °F·d · mean of the 3 coldest: ${esc(fz.designSeasons.join(", "))}`)}
      ${kpi(`${fmtInt(th.mean)} °C·d`, "Mean thawing index", `${fmtInt(F(th.mean))} °F·d · ${th.n} summers ${esc(th.span)}`)}
      ${kpi(`${fmtInt(th.design)} °C·d`, "Design thawing index", `${fmtInt(F(th.design))} °F·d · ${esc(th.designSeasons.join(", "))}`)}
      ${kpi(`${esc(fz.meanOnset || "–")} → ${esc(fz.meanEnd || "–")}`, "Freezing season (mean)", "from the high to the low point of the curve")}
      ${kpi(`${esc(th.meanOnset || "–")} → ${esc(th.meanEnd || "–")}`, "Thawing season (mean)", "")}
      ${c.snowfallRecent != null ? kpi(`${fmtInt(c.snowfallRecent)} cm`, "Snowfall per winter", "mean, ERA5 (fresh-snow depth)") : ""}
    </div>
    <div class="note">Reanalysis grid cell centred at ${fmt(d.lat, 2)}°, ${fmt(d.lon, 2)}°; values downscaled by Open-Meteo to ${fmtInt(d.elevation)} m.
    Data ${esc(c.first)} to ${esc(c.last)} (the reanalysis runs about 5 days behind). Reanalysis is not a measurement: it can be biased by a few degrees in mountain valleys and inversions.</div>`;

  // ---- this winter's freezing n-factor measured at the station (worker/freeze.js nFactor)
  if (ctx.st)
    getDecisions()
      .then((all) => {
        const nf = all?.stations?.[ctx.st.id]?.n_factor;
        const box = kpiBox.querySelector(".kpis");
        if (!nf || !box) return;
        const lab = nf.sensor.label_cm !== 0 ? `the sensor labelled ${nf.sensor.label_cm} cm (taken as the surface one)` : "the 0 cm sensor";
        const read = nf.freezing >= 0.9 ? "close to the air: a cleared surface or an exposed sensor" : nf.freezing <= 0.3 ? "snow keeps most of the cold out" : "partly insulated";
        box.insertAdjacentHTML(
          "beforeend",
          kpi(fmt(nf.freezing, 2), "Freezing n-factor this winter (station)", `surface ${fmtInt(nf.surface_fi_cd)} ÷ air ${fmtInt(nf.air_fi_cd)} °C·d since ${esc(dmy(nf.from))}, ${esc(lab)}: ${read}`),
        );
        report.sections.climate = { ...(report.sections.climate || {}), n_factor_station: nf };
      })
      .catch(() => {});

  // ---- MAAT bars with trend
  const done = c.years.filter((y) => y.complete);
  const normal = c.normalsAnnual;
  maatBox.innerHTML =
    barChart({
      title: "Mean annual air temperature per year against the 1991–2020 mean (ERA5)",
      labels: done.map((y) => String(y.year)),
      values: done.map((y) => y.maat),
      colour: (v) => (normal == null ? "#7aa2ff" : v > normal ? "#e9785d" : "#5b8fd6"),
      refLines: normal != null ? [{ y: normal, label: `1991–2020 mean ${normal.toFixed(1)} °C`, colour: "#ffffff" }] : [],
      trend: tr ? { a: tr.a, b: tr.b, x: done.map((y) => y.year) } : null,
      yUnit: "°C",
      zeroBased: false,
      base: normal ?? undefined,
      height: 230,
    }) +
    `<div class="note">Bars start at the 1991–2020 mean: red years were warmer, blue colder. Yellow line: least-squares trend${tr ? ` (${signed(tr.perDecade, 2)} ± ${tr.se2PerDecade.toFixed(2)} °C per decade, R² ${tr.r2.toFixed(2)}; serial correlation not accounted for)` : ""}.</div>`;

  // ---- freezing and thawing indices
  const wDone = c.winters.filter((w) => w.complete);
  fiBox.innerHTML =
    barChart({
      title: "Air freezing index per winter, July to June (ERA5)",
      labels: wDone.map((w) => w.label.slice(2)),
      values: wDone.map((w) => w.freezingIndex),
      colour: "#5b8fd6",
      refLines: [
        { y: fz.mean, label: `mean ${fmtInt(fz.mean)}`, colour: "#ffffff" },
        { y: fz.design, label: `design ${fmtInt(fz.design)}`, colour: "#ffd166" },
      ],
      yUnit: "°C·d",
      height: 220,
    }) + `<div class="note">Winters July–June. Mean and design values use the latest ${fz.n} complete winters.</div>`;
  tiBox.innerHTML =
    barChart({
      title: "Air thawing index per calendar year (ERA5)",
      labels: done.map((y) => String(y.year).slice(2)),
      values: done.map((y) => y.thawingIndex),
      colour: "#e9785d",
      refLines: [
        { y: th.mean, label: `mean ${fmtInt(th.mean)}`, colour: "#ffffff" },
        { y: th.design, label: `design ${fmtInt(th.design)}`, colour: "#ffd166" },
      ],
      yUnit: "°C·d",
      height: 220,
    }) + `<div class="note">Calendar years. Mean and design values use the latest ${th.n} complete years.</div>`;

  // ---- this winter against the last 30
  if (c.current && c.currentCurve) {
    const start = Date.parse(`${c.current.startYear}-07-01T12:00:00Z`);
    const xs = c.envelope.p50.map((_, k) => start + k * 86400000);
    const cur = c.current;
    curBox.innerHTML =
      timeChart({
        title: "Freezing degree-days since 1 July this winter against the last 30 winters",
        series: [
          { name: "Median of the last 30 winters", colour: "#ffffff", x: xs, y: c.envelope.p50, dash: "5 4", width: 1.4 },
          { name: `${cur.label}`, colour: "#ffd166", x: xs.slice(0, c.currentCurve.length), y: c.currentCurve, width: 2.4 },
        ],
        bands: [
          { name: "10–90%", colour: "#7aa2ff", x: xs, lo: c.envelope.p10, hi: c.envelope.p90, opacity: 0.3 },
          { colour: "#7aa2ff", x: xs, lo: c.envelope.min, hi: c.envelope.max, opacity: 0.12 },
        ],
        yUnit: "°C·d",
        height: 240,
        dateOnly: true,
        digits: 0,
      }) +
      `<div class="note">Freezing degree-days since 1 July (sum of daily means below 0 °C). By ${esc(cur.asOf)}: <b>${fmtInt(cur.fddToDate)} °C·d</b>
      against a median of ${fmtInt(cur.medianToDate)} for the date; ${cur.colderCount} of the last ${cur.comparedWith} winters had more frost by this date.
      Light band: the coldest and warmest of those winters.</div>`;
  } else curBox.innerHTML = `<div class="muted">No winter in progress in the record.</div>`;

  // ---- monthly normals
  const n = c.normals;
  normBox.innerHTML = c.normalsComplete
    ? `<table class="data"><thead><tr><th>Month</th><th>Mean °C</th><th>Precip. mm</th><th>Snowfall cm</th></tr></thead><tbody>
      ${n.map((m) => `<tr><td>${MONTHS[m.month - 1]}</td><td>${fmt(m.temp_c, 1)}</td><td>${fmt(m.precip_mm, 0)}</td><td>${fmt(m.snowfall_cm, 0)}</td></tr>`).join("")}
      <tr class="total"><td>Year</td><td>${fmt(c.normalsAnnual, 1)}</td><td>${fmtInt(n.reduce((s, m) => s + (m.precip_mm || 0), 0))}</td><td>${fmtInt(n.reduce((s, m) => s + (m.snowfall_cm || 0), 0))}</td></tr>
      </tbody></table><div class="note">Means of monthly values, 1991–2020. Reanalysis precipitation in the Arctic is uncertain, especially snowfall.</div>`
    : `<div class="muted">Not enough years for 1991–2020 normals.</div>`;

  // ---- downloads
  dlBox.innerHTML = `<div class="downloads col">
    <button class="ghost" data-dl="daily">Daily series since 1991 (CSV)</button>
    <button class="ghost" data-dl="seasons">Indices per winter and year (CSV)</button></div>
    <div class="note">Query used: <a href="${esc(d.url)}" target="_blank" rel="noopener">Open-Meteo request ↗</a></div>`;
  dlBox.querySelector('[data-dl="daily"]').addEventListener("click", () =>
    download(`era5_daily_${lat.toFixed(4)}_${lon.toFixed(4)}.csv`, toCsv(["date_local", "t2m_mean_c", "precip_mm", "snowfall_cm"], d.time.map((t, i) => [t, d.t[i], d.p[i], d.s[i]]))),
  );
  dlBox.querySelector('[data-dl="seasons"]').addEventListener("click", () => {
    const rows = [
      ...c.winters.map((w) => ["winter Jul-Jun", w.label, w.complete ? "complete" : "partial", w.freezingIndex.toFixed(1), w.onset, w.end, w.fdd.toFixed(1), "", "", "", "", "", w.snowfall_cm?.toFixed(1), ""]),
      ...c.years.map((y) => ["calendar year", y.year, y.complete ? "complete" : "partial", "", "", "", "", y.thawingIndex.toFixed(1), y.onset, y.end, y.tdd.toFixed(1), y.maat?.toFixed(2), "", y.precip_mm?.toFixed(0)]),
    ];
    download(
      `era5_indices_${lat.toFixed(4)}_${lon.toFixed(4)}.csv`,
      toCsv(["period", "season", "status", "freezing_index_cd", "freezing_start", "freezing_end", "fdd_cd", "thawing_index_cd", "thawing_start", "thawing_end", "tdd_cd", "maat_c", "snowfall_cm", "precip_mm"], rows),
    );
  });
  attachHover(root);

  report.sections.climate = {
    source: "ERA5-Land (temperature) and ERA5 (precipitation, snowfall) via Open-Meteo",
    grid_cell: { latitude: d.lat, longitude: d.lon, elevation_used_m: d.elevation },
    period: [c.first, c.last],
    maat_recent_c: c.maatRecent,
    trend_c_per_decade: tr ? { value: tr.perDecade, two_se: tr.se2PerDecade, years: [tr.from, tr.to] } : null,
    freezing_index: fz,
    thawing_index: th,
    snowfall_per_winter_cm: c.snowfallRecent,
    normals_1991_2020: c.normals,
    current_winter: c.current,
    winters: c.winters,
    years: c.years,
  };
  c.era5 = d; // the daily series itself, for the install-window model (sec-install.js)
  return c;
}

async function soilSection(box, lat, lon, stationId) {
  const vars = SOIL_VARS;
  let url = soilUrl(lat, lon);
  try {
    let j = null;
    if (stationId && STATIC) {
      try {
        j = await getJSON(asset(`data/live/${stationId}_era5soil.json`), { timeout: 20000 });
        url = j.url || url;
      } catch {
        j = null; // not saved yet: ask Open-Meteo from the browser
      }
    }
    const key = `era5soil:${lat.toFixed(3)},${lon.toFixed(3)}`;
    if (!j) j = cacheGet(key, 3 * 86400000);
    if (!j) {
      j = await getJSON(url, { timeout: 60000 });
      cacheSet(key, { daily: j.daily });
    }
    const t = j.daily.time.map((x) => Date.parse(x + "T12:00:00Z"));
    const layers = [
      ["0–7 cm", vars[0], "#d7301f"],
      ["7–28 cm", vars[1], "#fc8d59"],
      ["28–100 cm", vars[2], "#74add1"],
      ["100–255 cm", vars[3], "#4c6fd6"],
    ];
    const deep = j.daily[vars[3]];
    const lastYear = new Date().getUTCFullYear() - 1;
    const ly = j.daily.time.map((x, i) => (x.startsWith(String(lastYear)) ? deep[i] : null)).filter((v) => v != null);
    const deepMean = ly.length > 330 ? ly.reduce((s, v) => s + v, 0) / ly.length : null;
    box.innerHTML =
      timeChart({ title: "Model (ERA5-Land) soil temperature by layer, daily means", series: layers.map(([name, k, colour]) => ({ name, colour, x: t, y: j.daily[k] })), yUnit: "°C", height: 230, dateOnly: true, digits: 1 }) +
      timeChart({ title: "Model (ERA5-Land) snow depth, daily mean", series: [{ name: "Snow depth", colour: "#e8f1ff", x: t, y: j.daily[vars[4]].map((v) => (v == null ? null : v * 100)) }], yUnit: "cm", height: 150, dateOnly: true, digits: 0 }) +
      `<div class="note">ERA5-Land soil layers, daily means.${deepMean != null ? ` Mean ${lastYear} temperature of the 100–255 cm layer: <b>${deepMean.toFixed(1)} °C</b>.` : ""}
      This is a coarse land-surface model without peat or excess ground ice; use it for context and for comparison with the station, not to map permafrost.</div>`;
    attachHover(box);
    report.sections.model_ground = { source: "ERA5-Land via Open-Meteo", query: url, mean_100_255cm_last_year_c: deepMean };
  } catch (e) {
    box.innerHTML = failed("Model ground temperature", e);
  }
}

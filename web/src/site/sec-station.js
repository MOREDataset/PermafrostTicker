// Surface section of the site report: the station's whole record, or the nearest station.
import { getLive, getRecord, recordCsvUrl, snapshotTime, STATIC, asset } from "../data.js";
import { STATION_BASE } from "../../../worker/data.js";
import { QC } from "../../../worker/toa5.js";
import { fileNames } from "../../../worker/dataset.js";
import { DEPTH_COLOURS } from "../lib/palette.js";
import { timeChart, profileChart, attachHover } from "../lib/svgchart.js";
import { degreeDays, nFactor, zeroDepth, zeroCurtains } from "../lib/frozen.js";
import { esc, fmt, fmtInt, block, failed, addSource, report, download, toCsv, inOffset, dayTime } from "./util.js";
import { brief } from "./brief.js";
import { distanceKm, bearing, compass } from "../lib/coords.js";

const AKST = -9;
const ago = (min) => (min == null ? "–" : min < 90 ? `${min} min ago` : min < 48 * 60 ? `${(min / 60).toFixed(1)} h ago` : `${(min / 1440).toFixed(1)} days ago`);

export async function stationSection(root, ctx) {
  const { st, near } = ctx;
  if (!st) {
    root.innerHTML = `<p>No GEOTITAN station stands at this point. The nearest is <b>${esc(near.s.id)}</b>,
      ${near.km.toFixed(1)} km ${near.dir}, in the ${esc(near.s.region)}. <a href="site.html?station=${esc(near.s.id)}">Open its site report</a>.</p>
      <p class="muted">Everything below for this point comes from models, maps and satellites; it is marked as such.</p>`;
    report.sections.station = { nearest: { id: near.s.id, km: +near.km.toFixed(2), direction: near.dir } };
    return;
  }
  addSource({
    id: "stations",
    name: "UND Alaska Permafrost Network station files (Campbell Scientific TOA5)",
    what: "Station air, humidity and soil temperatures, battery",
    url: `${STATION_BASE}${st.id}/data/`,
    licence: "GEOTITAN / UND project data",
    query: `${STATION_BASE}${st.id}/data/`,
  });

  const now = block(root, "Latest values", ["obs"], { wide: true });
  const chartBox = block(root, "Air and soil temperature", ["obs"], { wide: true });
  const profBox = block(root, "Ground temperature profile", ["obs", "calc"]);
  const seasonBox = block(root, "This freezing season so far", ["obs", "calc"]);
  const battBox = block(root, "Power", ["obs"], { wide: true });
  const posBox = block(root, "Position and how it was checked", ["obs", "map"], { wide: true, id: "position", fold: true });
  position(posBox, st);
  const metaBox = block(root, "Station metadata and downloads", [], { wide: true, fold: true });
  metadata(metaBox, st);

  // ---- latest values
  getLive()
    .then((all) => {
      const l = all.find((x) => x.id === st.id);
      if (!l) throw new Error("no live values");
      const soil = st.soil_channels
        .map((c) => `<div class="kpi"><div class="v">${fmt(l.soil_c?.[c.depth_cm], 2, " °C")}</div><div class="k"><i class="sw" style="background:${DEPTH_COLOURS[c.depth_cm]}" aria-hidden="true"></i>soil ${c.depth_cm} cm</div></div>`)
        .join("");
      const snap = snapshotTime();
      now.innerHTML = `<div class="kpis">
          <div class="kpi"><div class="v">${fmt(l.air_c, 1, " °C")}</div><div class="k">air, 2 m</div></div>${soil}
          <div class="kpi"><div class="v">${fmt(l.rh_pct, 0, " %")}</div><div class="k">relative humidity</div></div>
          <div class="kpi"><div class="v">${fmt(l.batt_v, 2, " V")}</div><div class="k">battery</div></div>
        </div>
        <div><span class="pill ${esc(l.health)}">${esc(l.health_reason)}</span>
        Last record ${esc(l.time ? inOffset(l.time, AKST, "AKST") : "–")} (${ago(l.age_min)}).
        ${STATIC && snap ? `<span class="muted">This copy of the station files was made ${esc(inOffset(snap, AKST, "AKST"))}.</span>` : ""}</div>`;
      report.sections.station = { ...(report.sections.station || {}), id: st.id, latest: l };
      brief("status", {
        level: l.health === "green" ? "ok" : l.health === "orange" ? "watch" : "act",
        text: `${l.health_reason[0].toUpperCase()}${l.health_reason.slice(1)}; last record ${l.time ? dayTime(l.time, AKST, "AKST") : "–"} (${ago(l.age_min)}), air ${fmt(l.air_c, 1, " °C")}.`,
        href: "#station",
      });
    })
    .catch((e) => {
      now.innerHTML = failed("Live station data", e);
      brief("status", { level: "watch", text: `Live station data unavailable (${e.message}).`, href: "#station" });
    });

  // ---- whole record
  let rec;
  try {
    rec = await getRecord(st);
  } catch (e) {
    for (const b of [chartBox, profBox, seasonBox, battBox]) b.innerHTML = failed("The station record", e);
    return;
  }
  if (!rec.hourly) {
    for (const b of [chartBox, profBox, seasonBox, battBox]) b.innerHTML = `<div class="muted">No records yet.</div>`;
    return;
  }
  const depths = st.soil_channels.map((c) => c.depth_cm);
  const H = rec.hourly;
  const t0 = Date.parse(H.start);
  const hx = H.values.air.map((_, i) => t0 + i * H.step_ms);
  const c = rec.completeness;
  const pct = c ? (100 * c.received) / c.expected : null;

  // ---- chart with a window picker
  const draw = (days) => {
    const xMin = days ? hx.at(-1) - days * 86400000 : hx[0];
    const series = [{ name: "Air", colour: DEPTH_COLOURS.air, x: hx, y: H.values.air }];
    for (const d of depths) series.push({ name: `Soil ${d} cm`, colour: DEPTH_COLOURS[d], x: hx, y: H.values[`soil_${d}`] });
    chartBox.querySelector(".chart-slot").innerHTML = timeChart({ title: `${st.id} air and soil temperature, hourly means`, series, xMin, yUnit: "°C", tzOffsetH: AKST, tzLabel: "AKST", height: 260, refLines: [], digits: 2 });
    attachHover(chartBox);
    chartBox.querySelectorAll(".tabs button").forEach((b) => b.classList.toggle("on", Number(b.dataset.days) === days));
  };
  chartBox.innerHTML = `<div class="tabs"><button data-days="7">7 days</button><button data-days="30">30 days</button><button data-days="0">Whole record</button></div>
    <div class="chart-slot"></div>
    <div class="note">Hourly means (at least 3 of 4 quarter-hours). Record ${esc(rec.first?.slice(0, 10))} to ${esc(rec.last?.slice(0, 16).replace("T", " "))} AKST,
    ${pct == null ? "" : `${pct.toFixed(1)}% of quarter-hours received`}${rec.partial ? ` (${esc(rec.partial)})` : ""}. Logger clock: Alaska Standard Time all year.
    Values outside ${QC.air[0]} to ${QC.air[1]} °C (air), ${QC.soil[0]} to ${QC.soil[1]} °C (soil) and RH of 0 are blanked.</div>`;
  chartBox.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => draw(Number(b.dataset.days))));
  draw(rec.hourly.values.air.length > 24 * 40 ? 30 : 0);

  // ---- profile: latest complete day and the envelope of daily means
  const D = rec.daily;
  const lastIdx = (() => {
    for (let i = D.date.length - 1; i >= 0; i--) if (depths.some((d) => D[`soil_${d}`].mean[i] != null)) return i;
    return -1;
  })();
  if (lastIdx >= 0) {
    const pts = (fn) => depths.map((d) => [fn(d), d]);
    const minOf = (d) => Math.min(...D[`soil_${d}`].mean.filter((v) => v != null));
    const maxOf = (d) => Math.max(...D[`soil_${d}`].mean.filter((v) => v != null));
    const latest = depths.map((d) => D[`soil_${d}`].mean[lastIdx]);
    const z = zeroDepth(depths, latest);
    profBox.innerHTML =
      profileChart({
        title: `${st.id} ground temperature profile`,
        series: [
          { name: `Mean ${D.date[lastIdx]}`, colour: "#ffd166", points: pts((d) => D[`soil_${d}`].mean[lastIdx]), width: 2.4 },
          { name: "Coldest day", colour: "#74add1", points: pts(minOf), dash: "4 3", width: 1.4 },
          { name: "Warmest day", colour: "#fc8d59", points: pts(maxOf), dash: "4 3", width: 1.4 },
        ],
        maxDepth: Math.max(...depths) + 10,
      }) +
      `<div class="note">0 °C depth on ${esc(D.date[lastIdx])}: ${z.depth_cm == null ? esc(z.note) : `<b>${z.depth_cm.toFixed(0)} cm</b> (${esc(z.note)}, linear between sensors)`}.
      Envelope: coldest and warmest daily means per depth since ${esc(D.date[0])}.${st.depth_unverified ? ` <span class="flagtext">Depths unverified: ${esc(st.depth_unverified)}.</span>` : ""}</div>`;
    report.sections.station = { ...(report.sections.station || {}), zero_c_depth: { date: D.date[lastIdx], ...z } };
  } else profBox.innerHTML = `<div class="muted">No complete day of soil temperatures yet.</div>`;

  // ---- degree-days since 1 July (or the first record), n-factor and zero curtains
  const today = D.date.at(-1);
  const y = Number(today.slice(0, 4));
  const seasonStart = today.slice(5) >= "07-01" ? `${y}-07-01` : `${y - 1}-07-01`;
  const from = D.date[0] > seasonStart ? D.date[0] : seasonStart;
  const idx = D.date.map((d, i) => (d >= from ? i : -1)).filter((i) => i >= 0);
  const paired = (key) => idx.filter((i) => D.air.mean[i] != null && D[key].mean[i] != null);
  const rows = [];
  const season = { from, to: today, sensors: {} };
  const airAll = degreeDays(idx.map((i) => D.air.mean[i]));
  rows.push(`<tr><td>Air</td><td>${fmtInt(airAll.fdd)}</td><td>${fmtInt(airAll.tdd)}</td><td>${airAll.n}</td><td>–</td></tr>`);
  season.sensors.air = airAll;
  for (const d of depths) {
    const key = `soil_${d}`;
    const p = paired(key);
    const s = degreeDays(p.map((i) => D[key].mean[i]));
    const a = degreeDays(p.map((i) => D.air.mean[i]));
    const nf = nFactor(s.fdd, a.fdd);
    season.sensors[key] = { ...s, n_factor_freezing: nf == null ? null : +nf.toFixed(2), paired_days: p.length };
    rows.push(`<tr><td>Soil ${d} cm</td><td>${fmtInt(s.fdd)}</td><td>${fmtInt(s.tdd)}</td><td>${s.n}</td><td>${nf == null ? "–" : nf.toFixed(2)}</td></tr>`);
  }
  const zc = depths.flatMap((d) => zeroCurtains(D.date, D[`soil_${d}`].mean).map((z) => ({ depth_cm: d, ...z })));
  season.zero_curtains = zc;
  seasonBox.innerHTML = `<table class="data"><thead><tr><th>Sensor</th><th>FDD °C·d</th><th>TDD °C·d</th><th>Days</th><th>n<sub>f</sub> vs air</th></tr></thead><tbody>${rows.join("")}</tbody></table>
    <div class="note">Sums of complete daily means from ${esc(from)} to ${esc(today)}${from > seasonStart ? " (first record; the station started after 1 July)" : ""}.
    Freezing n-factor n<sub>f</sub> = soil FDD / air FDD over the same days; the season is not complete, so treat it as provisional${st.depth_unverified ? ", and sensor depths are unverified" : ""}.</div>
    <h4 class="sub">Zero-curtain spells (≥3 days within ±0.5 °C)</h4>
    ${zc.length ? `<ul class="plain">${zc.map((z) => `<li>${z.depth_cm} cm: ${esc(z.start)} to ${esc(z.end)} (${z.days} days)</li>`).join("")}</ul>` : `<div class="muted">None in the record.</div>`}`;
  report.sections.station = { ...(report.sections.station || {}), completeness: c, season };

  // ---- power
  if (rec.battery?.t?.length) {
    const B = rec.battery;
    const lowV = 12.2;
    const cutV = 11.0;
    let html = timeChart({
      title: `${st.id} battery voltage, hourly`,
      series: [{ name: `Battery (${B.column})`, colour: "#9fdc6a", x: B.t, y: B.volts }],
      refLines: [{ y: lowV, label: `${lowV} V low`, colour: "#f0a53a" }, { y: cutV, label: `${cutV.toFixed(1)} V cutoff`, colour: "#e5534b" }],
      yUnit: "V", tzOffsetH: AKST, tzLabel: "AKST", height: 200, digits: 2,
    });
    if (B.amps) {
      // daily net charge in amp-hours (hourly mean current x 1 h)
      const byDay = new Map();
      B.t.forEach((t, i) => {
        if (B.amps[i] == null) return;
        const day = new Date(t - 60000 + AKST * 3600000).toISOString().slice(0, 10);
        byDay.set(day, (byDay.get(day) || 0) + B.amps[i]);
      });
      const days = [...byDay.keys()].slice(-60);
      html += timeChart({
        title: `${st.id} net battery charge per day`,
        series: [{ name: "Net battery charge per day (Ah)", colour: "#7aa2ff", x: days.map((d) => Date.parse(d + "T12:00:00Z")), y: days.map((d) => byDay.get(d)), gapMs: 2.5 * 86400000 }],
        refLines: [{ y: 0, colour: "#ffffff", dash: "2 3" }],
        yUnit: "Ah/day", height: 170, dateOnly: true, digits: 1,
      });
    }
    battBox.innerHTML = html + `<div class="note">Hourly diagnostics table (HrlyDiag). Below ${lowV} V the battery is flagged low (orange); within 0.3 V of the ${cutV.toFixed(1)} V cutoff, where DBSF10 went silent, red. ${B.amps ? "Net charge below zero on most days means the battery is draining." : ""}</div>`;
  } else battBox.innerHTML = `<div class="muted">No battery history in the record.</div>`;
  attachHover(root);

  // ---- downloads
  const csvUrl = recordCsvUrl(st.id);
  const dl = metaBox.querySelector(".downloads");
  if (STATIC) {
    // the research download, rebuilt every hour with the methods note and checksums (data.html)
    const f = fileNames(st.id);
    const rel = (p) => asset(`data/release/${p}`);
    dl.innerHTML = `<a class="ghost" href="${rel(f.daily)}" download>Daily (CSV)</a><a class="ghost" href="${rel(f.hourly)}" download>Hourly (CSV)</a>
      <a class="ghost" href="${rel(f.quarter)}" download>Quarter-hourly (CSV)</a><a class="ghost" href="${asset("data.html")}">All stations, methods and citation</a>
      <a class="ghost" href="${STATION_BASE}${st.id}/data/" target="_blank" rel="noopener">Raw logger files ↗</a>`;
    return;
  }
  dl.innerHTML = `${csvUrl ? `<a class="ghost" href="${csvUrl}" download>Whole record, quarter-hourly (CSV)</a>` : ""}
    <button class="ghost" data-dl="daily">Daily means (CSV)</button><button class="ghost" data-dl="hourly">Hourly means (CSV)</button>
    <a class="ghost" href="${STATION_BASE}${st.id}/data/" target="_blank" rel="noopener">Raw logger files ↗</a>`;
  dl.querySelector('[data-dl="daily"]').addEventListener("click", () => {
    const keys = ["air", "rh", ...depths.map((d) => `soil_${d}`)];
    const head = ["date_akst", "records", ...keys.flatMap((k) => [`${k}_mean`, `${k}_min`, `${k}_max`])];
    const rows = D.date.map((d, i) => [d, D.n[i], ...keys.flatMap((k) => [D[k].mean[i], D[k].min[i], D[k].max[i]])]);
    download(`${st.id}_daily_means.csv`, toCsv(head, rows));
  });
  dl.querySelector('[data-dl="hourly"]').addEventListener("click", () => {
    const keys = ["air", "rh", ...depths.map((d) => `soil_${d}`)];
    const rows = hx.map((t, i) => [inOffset(t, AKST, "").trim(), new Date(t).toISOString().slice(0, 16) + "Z", ...keys.map((k) => H.values[k][i])]);
    download(`${st.id}_hourly_means.csv`, toCsv(["hour_start_akst", "hour_start_utc", ...keys], rows));
  });
}

const POS_STATUS = { listed: "station list", proposed: "proposed from the field GPS", approximate: "approximate" };

/** Where the station stands, where that comes from, and the evidence when the sources disagree. */
function position(box, st) {
  const p = st.position || { status: "listed", source: "Station list", evidence: [] };
  const L = p.listed;
  const km = L ? distanceKm(L.lat, L.lon, st.lat, st.lon) : null;
  report.sections.position = { used: { lat: st.lat, lon: st.lon, elev_ft: st.elev_ft }, status: p.status, source: p.source, elevation_source: p.elev_source, listed: L || null, evidence: p.evidence || [] };
  box.innerHTML = `<div class="pos ${esc(p.status)}">
    <dl class="kv wide">
      <dt>Used on this site</dt><dd><span class="mono">${st.lat.toFixed(5)}, ${st.lon.toFixed(5)}</span> · ${fmtInt(st.elev_ft)} ft (${fmtInt(st.elev_ft * 0.3048)} m) · <span class="pos-status s-${esc(p.status)}">${esc(POS_STATUS[p.status] || p.status)}</span></dd>
      <dt>Source</dt><dd>${esc(p.source)}${p.elev_source ? `; elevation: ${esc(p.elev_source)}` : ""}</dd>
      ${L ? `<dt>Station list</dt><dd><span class="mono">${L.lat.toFixed(6)}, ${L.lon.toFixed(6)}</span> · ${fmtInt(L.elev_ft)} ft · ${km.toFixed(1)} km ${compass(bearing(st.lat, st.lon, L.lat, L.lon))} of the position used</dd>` : ""}
    </dl>
    ${(p.evidence || []).length ? `<h4 class="sub">${L ? "Why the field GPS is proposed" : "What is known"}</h4><ul class="evidence">${p.evidence.map((e) => `<li>${esc(e)}</li>`).join("")}</ul>` : ""}
    ${L ? `<p class="note">Checked on 17 Dec 2026 against the camera GPS of the field photos, USGS 3DEP elevation and OpenStreetMap roads. The picture at the top of the page shows both positions (<b>Position check</b>). A GPS fix at the mast, or the installation record, settles it.</p>` : ""}
  </div>`;
}

function metadata(box, st) {
  const sensors = st.soil_channels.map((c) => `channel ${c.channel} at ${c.depth_cm} cm`).join(", ");
  box.innerHTML = `<dl class="kv wide">
    <dt>Station</dt><dd>${esc(st.id)}, ${esc(st.name)}</dd>
    <dt>Region</dt><dd>${esc(st.region)}</dd>
    <dt>Position</dt><dd>${st.lat}, ${st.lon} · ${fmtInt(st.elev_ft)} ft (${esc(POS_STATUS[st.position?.status] || "station list")}; <a href="#position">how it was checked</a>)</dd>
    <dt>Soil temperature sensors</dt><dd>${esc(sensors)}${st.depth_unverified ? ` · <span class="flagtext">unverified: ${esc(st.depth_unverified)}</span>` : ""}</dd>
    <dt>Other sensors</dt><dd>Air temperature (2 sensors; the primary is shown), relative humidity, dew point. Wind, snow depth, rain and soil water are not reporting yet and are hidden.</dd>
    <dt>Logger and link</dt><dd>Campbell Scientific CR1000X, ${esc(st.connectivity)}; files uploaded about hourly</dd>
    <dt>Notes</dt><dd>${esc(st.note || "–")}</dd>
  </dl>
  <div class="downloads"></div>
  <div class="note">Health rule on the globe and in the visit priority: late when the last record was over 3 hours old when the files were copied, silent over 6 hours; battery low below 12.2 V and close to the cutoff within 0.3 V of 11.0 V.</div>`;
}

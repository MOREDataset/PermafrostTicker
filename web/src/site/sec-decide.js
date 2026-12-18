// Decision support section of the site report: the station's maintenance priority and power outlook,
// the learned ground-temperature outlook for the next two weeks, the winter-access indicator, the
// automated sensor checks, and a model card saying how each tool works and how well it did.
import { getRecord } from "../data.js";
import { dailyMinVolts } from "../../../worker/decide.js";
import { DEPTH_COLOURS } from "../lib/palette.js";
import { timeChart, attachHover } from "../lib/svgchart.js";
import { getDecisions, PRIORITY, batteryText, accessText, accessLevel, soilOutlookText, headlineSoil, groundNowText, curtainHeld, dayMonth, chance, silentAge } from "../lib/decisions.js";
import { esc, fmt, block, addSource, report } from "./util.js";
import { brief, briefSkip } from "./brief.js";

const DAY = 86400000;
const noonAkst = (ymd) => Date.parse(`${ymd}T12:00:00-09:00`);

export async function decisionSection(root, ctx) {
  const { st, near } = ctx;
  if (!st) {
    root.innerHTML = `<p>The decision tools learn from a station's own record, so they run for the six GEOTITAN stations only.
      The nearest is <b>${esc(near.s.id)}</b>, ${near.km.toFixed(1)} km ${near.dir}: <a href="site.html?station=${esc(near.s.id)}#decide">open its decision support</a>.</p>`;
    for (const k of ["priority", "outlook", "access"]) briefSkip(k);
    getDecisions().then((all) => {
      const d = all?.stations?.[near.s.id];
      if (!d) return;
      const p = PRIORITY[d.priority.level];
      brief("status", {
        level: "info",
        text: `No station at this point. Nearest: ${esc(near.s.id)}, ${near.km.toFixed(1)} km ${near.dir} (maintenance: ${p.label.toLowerCase()}). Values below come from models, maps and satellites.`,
        href: "#station",
        html: true,
      });
    });
    return;
  }
  const prioBox = block(root, "Maintenance priority and power", ["calc"], { id: "power" });
  const accessBox = block(root, "Winter ground access (tundra-travel criteria)", ["obs", "model", "calc"], { id: "access" });
  const outBox = block(root, "Ground temperature outlook, next 14 days", ["obs", "model", "calc"], { wide: true, id: "outlook" });
  const checkBox = block(root, "Automated sensor checks", ["calc"]);
  const cardBox = block(root, "How these tools work, and how well", [], { id: "model-card", fold: true });

  const all = await getDecisions();
  const d = all?.stations?.[st.id];
  if (!d) {
    const msg = `<div class="muted">The decision tools have not run for this station yet (they are computed every hour with the station files).</div>`;
    for (const b of [prioBox, accessBox, outBox, checkBox, cardBox]) b.innerHTML = msg;
    for (const k of ["priority", "outlook", "access"]) briefSkip(k);
    return;
  }
  addSource({ id: "ens", name: "ECMWF IFS 0.25° ensemble forecast (51 members) via the Open-Meteo Ensemble API", what: "Daily mean air temperature, 15 days ahead, driving the ground-temperature outlook", url: "https://open-meteo.com/en/docs/ensemble-api", doi: "10.5281/zenodo.7970649", licence: "ECMWF open data (CC BY 4.0); Open-Meteo CC BY 4.0", query: d.forecast_input?.url || undefined });
  addSource({ id: "dnr", name: "Alaska DNR Division of Mining, Land and Water: Off-road travel on the North Slope on State land (fact sheet)", what: "Tundra-opening criteria used by the access indicator", url: "https://dnr.alaska.gov/mlw/cdn/pdf/factsheets/off-road-travel-on-the-north-slope-on-state-land.pdf" });
  report.sections.decision_support = { computed: all.written, method: all.method, ...d };

  // ---- priority and power
  const p = PRIORITY[d.priority.level];
  const live = ctx.live;
  prioBox.innerHTML = `<div class="prio prio-${p.cls}"><span class="prio-mark" aria-hidden="true">${p.mark}</span> <b>${p.label}</b>${d.priority.reasons.length ? `: ${esc(d.priority.reasons.join("; "))}` : ": nothing needs a visit now"}.</div>
    <p>${esc(batteryText(d.battery, live?.batt_v ?? null, silentAge(live), st.id))}</p>
    <div class="chart-slot"></div>
    <div class="note">Robust (Theil–Sen) trend of each day's lowest voltage over the last 14 days, with an approximate 90% range for the dates.
    Thresholds: 12.2 V (low-battery flag) and 11.0 V (DBSF10 went silent at 11.05 V on 15 Dec 2026). Cold lowers a lead-acid battery's voltage too, so read this as a trend, not a state of charge.</div>`;
  brief("priority", { level: p.cls, text: `${d.priority.reasons.length ? `${p.label}: ${d.priority.reasons.join("; ")}.` : "Nothing needs a visit now."} ${batteryText(d.battery, live?.batt_v ?? null, silentAge(live), st.id)}`, href: "#decide" });
  getRecord(st)
    .then((rec) => {
      const days = dailyMinVolts(rec.battery).slice(-30);
      if (days.length < 3) return;
      const x = days.map((r) => noonAkst(r.day));
      const series = [{ name: "Daily lowest voltage", colour: "#9fdc6a", x, y: days.map((r) => r.min) }];
      const b = d.battery;
      if (b.status === "declining" && b.trend_now_v != null) {
        const now = Date.now();
        const end = Math.min(now + 30 * DAY, b.to_cutoff?.date ? noonAkst(b.to_cutoff.date) + DAY : now + 30 * DAY);
        const tx = [x[0], now, end];
        series.push({ name: "Trend and projection", colour: "#ffd166", x: tx, y: tx.map((t) => b.trend_now_v + (b.slope_v_per_day * (t - now)) / DAY), dash: "6 4", width: 1.6, gapMs: 1e12 });
      }
      prioBox.querySelector(".chart-slot").innerHTML = timeChart({
        title: `Daily lowest battery voltage at ${st.id} with its trend`,
        series,
        refLines: [{ y: 12.2, label: "12.2 V low", colour: "#f0a53a" }, { y: 11.0, label: "11.0 V silent", colour: "#e5534b" }],
        yUnit: "V",
        width: 520,
        height: 220,
        dateOnly: true,
        tzOffsetH: -9,
        digits: 2,
      });
      attachHover(prioBox);
    })
    .catch(() => {});

  // ---- access
  const a = d.access;
  const c = a.criteria;
  accessBox.innerHTML = `<p>${esc(accessText(a))}</p>
    <table class="data"><thead><tr><th>Criterion (DNR)</th><th class="nw">Needed</th><th>Now</th><th>Met?</th></tr></thead><tbody>
      <tr><td>Soil temperature at ${c.depth_cm} cm (12 in)</td><td class="nw">≤ ${minus(c.soil_c)} °C (23 °F)</td><td>${a.soil?.available ? `${fmt(a.soil.latest_c, 1, " °C")} <span class="muted">(${esc(dayMonth(a.soil.date))}, station)</span>` : "no sensor"}</td><td>${yes(a.soil?.met)}</td></tr>
      <tr><td>Average snow depth (${c.area})</td><td class="nw">≥ ${c.snow_cm} cm (${c.area === "coastal" ? 6 : 9} in)</td><td>${a.snow?.model_cm != null ? `${Math.round(a.snow.model_cm)} cm <span class="muted">(model)</span>` : "–"}</td><td>${yes(a.snow?.met)}</td></tr>
    </tbody></table>
    <div class="note">After the Alaska DNR North Slope tundra-opening criteria. Guidance only: DNR opens each area from its own monitoring stations, sometimes conditionally.
    ${a.applies ? "" : "This station is outside the North Slope opening areas, so the criteria are a reference here. "}The soil chance comes from the 14-day outlook below.</div>`;
  const lvl = accessLevel(a);
  if (a.soil?.available) brief("access", { level: lvl, text: accessText(a), href: "#decide" });
  else briefSkip("access");

  // ---- outlook per sensor
  const rec = await getRecord(st).catch(() => null);
  const D = rec?.daily;
  const rows = [];
  let charts = "";
  for (const s of d.soil) {
    const f = s.forecast;
    if (!f?.days?.length) continue;
    const key = `soil_${s.depth_cm}`;
    const obsDays = D ? D.date.map((dd, i) => [dd, D[key]?.mean?.[i]]).filter(([dd, v]) => v != null && noonAkst(dd) >= Date.now() - 35 * DAY) : [];
    const fx = f.days.map((r) => noonAkst(r.date));
    const colour = DEPTH_COLOURS[s.depth_cm] || "#7aa2ff";
    const ref = [{ y: 0, label: "0 °C", colour: "#ffffff", dash: "2 3" }];
    if (s.depth_cm === 30) ref.push({ y: -5, label: "−5 °C access", colour: "#ffd166" });
    charts += `<div class="mini"><h4 class="sub">${s.depth_cm} cm</h4>${timeChart({
      title: `Soil temperature at ${s.depth_cm} cm: last 5 weeks observed and the 14-day outlook with its 80% range`,
      series: [
        { name: "Observed (daily mean)", colour, x: obsDays.map(([dd]) => noonAkst(dd)), y: obsDays.map(([, v]) => v), width: 2 },
        { name: "Outlook (median)", colour: "#ffffff", x: [obsDays.length ? noonAkst(obsDays.at(-1)[0]) : fx[0], ...fx], y: [obsDays.length ? obsDays.at(-1)[1] : f.days[0].p50, ...f.days.map((r) => r.p50)], dash: "5 3", width: 1.6 },
      ],
      // inside the zero curtain a persistence range has no width worth drawing
      bands: curtainHeld(s) ? [] : [{ name: "80% range", colour, x: fx, lo: f.days.map((r) => r.p10), hi: f.days.map((r) => r.p90), opacity: 0.3 }],
      refLines: ref,
      yUnit: "°C",
      width: 420,
      height: 230,
      legend: false,
      dateOnly: true,
      tzOffsetH: -9,
      digits: 2,
    })}</div>`;
    const wk = f.days[Math.min(6, f.days.length - 1)];
    const end = f.days.at(-1);
    const hc = s.hindcast?.rows?.find((r) => r.lead_days === 7);
    const held = curtainHeld(s);
    rows.push(`<tr><td>${s.depth_cm} cm</td><td class="nw">${fmt(f.last_obs_c, 1)} <span class="muted">${esc(dayMonth(f.from))}</span></td>
      ${held
        ? `<td colspan="3">Held within 0.5 °C of 0 °C for ${s.zero_curtain.days} days (zero curtain): no outlook range or chance, because the outlooks here cannot time its end</td>`
        : `<td>${fmt(wk.p50, 1)} <span class="muted">(${fmt(wk.p10, 1)} to ${fmt(wk.p90, 1)})</span></td>
      <td>${fmt(end.p50, 1)} <span class="muted">(${fmt(end.p10, 1)} to ${fmt(end.p90, 1)})</span></td>
      <td>${chance(end.p_le_0)}</td>`}
      <td>${f.method.startsWith("persistence") ? "Persistence" : `Learned (${esc(s.model.name)})`}</td>
      <td>${hc ? `${fmt(hc.mae_c, 2)} vs ${fmt(hc.persistence_mae_c, 2)}` : "–"}</td></tr>`);
  }
  outBox.innerHTML = rows.length
    ? `<p class="mini-legend" aria-hidden="true"><span><i></i>Observed daily mean (colour = depth)</span><span><i class="dash"></i>Outlook, median</span><span><i class="band"></i>80% range</span><span class="crit"><i style="border-top-style:dashed"></i>−5 °C access criterion (30 cm)</span></p>
      <div class="minis">${charts}</div>
      <div class="scroll" tabindex="0"><table class="data"><thead><tr><th>Sensor</th><th>Last day °C</th><th>In 7 days, median (80% range)</th><th>In 14 days, median (80% range)</th><th>Chance ≤ 0 °C at day 14</th><th>Method</th><th>7-day error vs persistence, °C</th></tr></thead><tbody>${rows.join("")}</tbody></table></div>
      <div class="note">${d.forecast_input ? `Air temperature from the ${d.forecast_input.members}-member ECMWF ensemble (fetched ${esc(new Date(d.forecast_input.fetched).toISOString().slice(0, 16).replace("T", " "))} UTC), shifted by ${fmt(d.forecast_input.bias_c, 1)} °C, the station-minus-forecast difference over the last ${d.forecast_input.overlap_days} days.` : "No ensemble forecast was available, so every sensor uses persistence."}
      The 80% range covers both the weather forecast and the model's own error. "Error vs persistence" is the mean absolute error of 7-day hindcasts with observed air, against assuming no change: lower than persistence means the model adds information.
      ${st.depth_unverified ? `<span class="flagtext">Sensor depths are unverified at this station (${esc(st.depth_unverified)}).</span>` : ""}</div>`
    : `<div class="muted">Not enough record yet for an outlook.</div>`;
  attachHover(outBox);
  const head = headlineSoil(d.soil);
  if (head) brief("outlook", { level: "info", text: soilOutlookText(head), href: "#outlook" });
  else briefSkip("outlook");

  // ---- checks
  const icon = { warn: ["◆", "Check"], info: ["i", "Note"], ok: ["●", "OK"] };
  checkBox.innerHTML = `<ul class="checks">${d.checks
    .map((k) => `<li class="ck ck-${esc(k.level)}"><span class="ck-mark" aria-hidden="true">${icon[k.level]?.[0] || "i"}</span><span class="ck-level">${icon[k.level]?.[1] || "Note"}<span class="sr-only">:</span></span> ${esc(k.text)}</li>`)
    .join("")}</ul>
    <div class="note">Completeness, flat lines, implausible jumps, depth order (winter profile and daily swing), departures from the learned model and, where recorded, the second air sensor. Automated checks point at things to look at; they do not edit the data.</div>`;

  // ---- model card
  cardBox.innerHTML = `<details class="methods" open><summary>Ground-temperature outlook</summary>
      <p>${esc(all.method.soil_forecast)}</p>
      <div class="scroll" tabindex="0"><table class="data"><thead><tr><th>Sensor</th><th>Model</th><th>Training days (period)</th><th>Penalty λ</th><th>Daily error σ, °C</th><th>Response far from / near 0 °C</th><th>Hindcast MAE 1 / 3 / 7 days, °C</th></tr></thead><tbody>
      ${d.soil
        .map((s) => {
          const m = s.model;
          if (!m.ok) return `<tr><td>${s.depth_cm} cm</td><td colspan="6">No model: ${esc(m.reason)}</td></tr>`;
          const h = s.hindcast?.rows || [];
          return `<tr><td>${s.depth_cm} cm</td><td>${esc(m.name)}${m.beats_persistence === false ? " <span class='muted'>(not used: persistence did better)</span>" : ""}</td><td class="nw">${m.n_train} <span class="muted">(${esc(dayMonth(m.first_day))}–${esc(dayMonth(m.last_day))})</span></td><td>${m.lambda}</td><td>${fmt(m.sigma_c, 3)}</td><td>${fmt(m.rates?.far, 3)} / ${fmt(m.rates?.near, 3)}</td><td>${h.length ? h.map((r) => fmt(r.mae_c, 2)).join(" / ") : "–"}</td></tr>`;
        })
        .join("")}</tbody></table></div>
      <p class="note">"Response" is the share of the gap between soil and air (weighted means) that the model closes in a day: small numbers mean a well-insulated sensor (deep, or under snow); a smaller number near 0 °C is the latent-heat slow-down.
      Limits: two to four months of record, one winter regime; no snow, soil water or radiation inputs; the outlook assumes the sensor depth and the station's air sensor are right.</p>
    </details>
    <details class="methods"><summary>Winter access, battery and checks</summary><ul>
      <li>${esc(all.method.access)}</li><li>${esc(all.method.battery)}</li><li>${esc(all.method.checks)}</li></ul></details>
    <div class="note">Computed ${esc(new Date(all.written).toISOString().slice(0, 16).replace("T", " "))} UTC by the hourly job. The full inputs and outputs are in the JSON download.</div>`;

  // ---- ground now (from the latest values)
  if (live?.soil_c) {
    const g = groundNowText(st, live.soil_c, live.age_min ?? null);
    if (g) brief("ground", { level: "info", text: g, href: "#station" });
  }
}

const yes = (v) => (v == null ? "–" : v ? "Yes" : "No");
const minus = (v) => String(v).replace(/^-/, "−");

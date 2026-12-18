// The station's vital signs as one block of HTML, shared by the data column on the globe and the
// top of the site report. Order follows what a field user needs first: is it alive and powered,
// what is the air doing, what state is the ground in, then what comes next.
import { glanceTiles, LEVEL, silentAge, batteryOutlookTile, visitText, dayMonth } from "./decision-text.js";
import { sparkline, reception, receptionStrip, stripeData, thermalStripes, stripeSummary, dampingText, f1, f2, visitStrip, visitLegend, chanceCurve } from "./vitals.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const ago = (min) => (min == null ? "–" : min < 90 ? `${Math.round(min)} min ago` : min < 48 * 60 ? `${(min / 60).toFixed(1)} h ago` : `${(min / 1440).toFixed(1)} days ago`);

/** Level of the data link from the age of the last record when the files were copied (files arrive about hourly). */
export const linkLevel = (ageMin) => (ageMin == null ? "info" : ageMin > 6 * 60 ? "act" : ageMin > 3 * 60 ? "watch" : "ok");

/** A phone-width page: the SVG figures keep their text readable by drawing narrower, not by scaling down. */
const phone = () => typeof window !== "undefined" && window.innerWidth <= 640;

/** Keep a number with its unit on one line ("−5 °C", "11.21 V"). */
const nb = (x) => String(x ?? "").replace(/(\d) (°C|V\b|mV\b|cm\b|%|days\b|h\b)/g, "$1\u00a0$2");

/** Lowest battery voltage of each day (AKST), the measure the visit priority goes by. */
function dailyLows(t, volts, days = 14) {
  const by = new Map();
  t.forEach((ms, i) => {
    const v = volts[i];
    if (v == null || !Number.isFinite(v)) return;
    const day = new Date(ms - 9 * 3600e3).toISOString().slice(0, 10);
    if (!by.has(day) || v < by.get(day)) by.set(day, v);
  });
  const keys = [...by.keys()].sort().slice(-days);
  return { x: keys.map((k) => Date.parse(`${k}T12:00:00-09:00`)), y: keys.map((k) => by.get(k)) };
}

function tile(t) {
  t = { ...t, value: nb(t.value), sub: nb(t.sub) };
  const flagged = t.level === "act" || t.level === "watch";
  return `<li class="tile lv-${esc(t.level)}${t.spark ? " has-spark" : ""}">
    <span class="t-label">${esc(t.label)}</span>
    <span class="t-value">${flagged ? `<span class="t-mark" aria-hidden="true">${LEVEL[t.level].mark}</span>` : ""}${esc(t.value)}</span>
    ${t.spark ? `<span class="t-spark">${t.spark}</span>` : ""}
    <span class="t-sub">${t.subHtml ?? esc(t.sub)}</span>${flagged ? `<span class="sr-only"> (${LEVEL[t.level].label})</span>` : ""}
  </li>`;
}

/**
 * @param {object} p
 * @param {object} p.st    station
 * @param {object} [p.d]   this station's decisions (decisions.json)
 * @param {object} [p.l]   latest values (live)
 * @param {object[]} [p.rows]  quarter-hour rows, last 7 days
 * @param {{t:number[],volts:number[]}} [p.battery]  hourly battery from the record
 * @param {"column"|"report"} [p.mode]
 * @returns {{now:string, next:string, stripes:string, summary:string, damping:string}}
 */
export function vitals({ st, d = null, l = null, rows = null, battery = null, mode = "column" }) {
  const g = Object.fromEntries(glanceTiles(st, d, l).map((t) => [t.key, t]));
  const narrow = mode === "column";
  const sw = narrow ? 150 : 210;
  const tiles = [];

  // ---- power, with the lowest voltage of each of the last 14 days (the visit priority's measure)
  if (g.power) {
    let spark = "";
    if (battery?.t?.length) {
      const lows = dailyLows(battery.t, battery.volts, 14);
      if (lows.y.length >= 2)
        spark = sparkline(lows.x, lows.y, {
          w: sw, h: 30, colour: "var(--spark-power)", minSpan: 0.6,
          refs: [{ y: 12.2, colour: "#f0a53a" }, { y: 11, colour: "#e5534b" }],
          label: `Lowest battery voltage of each day, last ${lows.y.length} days, from ${f2(Math.min(...lows.y))} to ${f2(Math.max(...lows.y))} V. Dashed lines at 12.2 V (low) and 11 V (a station went silent).`,
        });
    }
    tiles.push({ ...g.power, label: "Power · 14 d", spark });
  }

  // ---- data link: age of the last record and the share of records received each day. The level comes
  // from the record's age when the site copied the files (lag_min), so a late copy is not a silent station.
  if (l) {
    const lag = l.lag_min ?? l.age_min;
    const silent = silentAge(l);
    const copyAge = l.age_min != null && lag != null ? l.age_min - lag : 0;
    // the 7 days end at the newest record while the station reports, and at the copy of the files once
    // it is silent, so the days without records show as empty
    const rx = rows?.length ? reception(rows, 7, silent != null ? Date.now() - copyAge * 60000 : undefined) : null;
    const share = rx ? rx.reduce((a, x) => a + x.share, 0) / rx.length : null;
    tiles.push({
      key: "link",
      label: "Data link",
      value: silent != null ? `Silent ${ago(silent).replace(" ago", "")}` : `Last ${ago(l.age_min)}`,
      level: linkLevel(lag),
      spark: rx ? receptionStrip(rx) : "",
      sub: [share != null ? `${Math.round(share * 100)}% of records, last 7 days` : null, copyAge > 120 ? `site data copied ${ago(copyAge)}` : st.connectivity].filter(Boolean).join(" · "),
    });
  }

  // ---- air now, with the last 3 days
  if (l?.air_c != null || rows?.length) {
    const recent = (rows || []).filter((r) => Date.parse(r.t) >= Date.parse(rows.at(-1).t) - 3 * 86400e3);
    const ys = recent.map((r) => r.AirT_Primary_C).filter((v) => v != null && Number.isFinite(v));
    tiles.push({
      key: "air",
      label: "Air · 3 d",
      value: `${f1(l?.air_c ?? ys.at(-1))} °C`,
      level: "info",
      spark: recent.length > 2 ? sparkline(recent.map((r) => Date.parse(r.t)), recent.map((r) => r.AirT_Primary_C), { w: sw, h: 30, colour: "var(--spark-air)", minSpan: 2, refs: [{ y: 0, colour: "#8593b0" }], label: `Air temperature, last 3 days, ${f1(Math.min(...ys))} to ${f1(Math.max(...ys))} °C.` }) : "",
      sub: ys.length ? `range ${f1(Math.min(...ys))} to ${f1(Math.max(...ys))} °C` : "",
    });
  }

  if (g.ground) tiles.push(g.ground);

  // the DNR tundra-travel criteria are set for the North Slope: elsewhere the report keeps them as a reference
  const next = [g.outlook, d?.access?.applies === false ? null : g.access].filter(Boolean);
  // ---- when the battery runs flat (worker/battery.js), with the rising chance by date
  const bt = batteryOutlookTile(d?.battery_outlook);
  if (bt) {
    const s = d.battery_outlook.silent;
    bt.spark = chanceCurve(s.p_by.slice(0, 9), {
      from: d.battery_outlook.last_day, w: sw, h: 30, colour: "var(--spark-power)",
      label: `Chance the station has gone silent, by date: ${s.p_by.slice(0, 9).map((x) => `${dayMonth(x.date)} ${Math.round(x.p * 100)}%`).join(", ")}. Dashed line at 1 in 2.`,
    });
    next.unshift(bt);
  }
  // ---- field days: the work-window wind chill from the ECMWF members (worker/fieldwx.js)
  const vt = visitText(d?.visits);
  const visits = d?.visits?.days?.length
    ? `<figure class="vw-box">${visitStrip(d.visits, { width: narrow || phone() ? 392 : 600, plotH: narrow || phone() ? 70 : 92 })}<figcaption>${esc(vt.text)}</figcaption>${visitLegend()}</figure>`
    : "";
  const sd = rows?.length ? stripeData(st, rows, 168) : null;
  return {
    visits,
    visitSummary: vt.text,
    now: `<ul class="glance vit">${tiles.map(tile).join("")}</ul>`,
    next: next.length ? `<ul class="glance vit-next">${next.map(tile).join("")}</ul>` : "",
    stripes: sd ? thermalStripes(sd, { width: narrow ? 392 : 600, rowH: narrow ? 18 : 22 }) : "",
    summary: stripeSummary(sd),
    damping: dampingText(sd),
    stripeData: sd,
  };
}

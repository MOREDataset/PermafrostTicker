// Vital signs of a station for quick decisions: small sparklines, a data-reception strip and the
// "thermal stripes", a depth-by-time heat strip of air and soil temperature that shows at a glance
// where the ground is frozen, where it sits in the zero curtain and how far the air signal reaches
// down. Plain SVG strings, no browser imports, so the globe and the site report share them and
// tests can run them in Node.

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const minus = (s) => (/^-0(\.0*)?$/.test(s) ? s.slice(1) : s.replace(/^-/, "−"));
export const f1 = (v) => (v == null || !Number.isFinite(v) ? "–" : minus(v.toFixed(1)));
const f2 = (v) => (v == null || !Number.isFinite(v) ? "–" : minus(v.toFixed(2)));
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const HOUR = 3600e3;
/** Within this many degrees of 0 °C the soil water is changing phase: the zero curtain. */
export const CURTAIN_C = 0.5;

/** Ground state of one temperature. */
export const stateOf = (t) => (t == null || !Number.isFinite(t) ? null : t < -CURTAIN_C ? "frozen" : t > CURTAIN_C ? "thawed" : "curtain");
export const STATE = {
  frozen: { label: "frozen", mark: "❄" },
  curtain: { label: "zero curtain", mark: "≈" },
  thawed: { label: "thawed", mark: "○" }, // not ▲: that is the "Act" mark everywhere else
};

// Diverging scale on absolute temperature, the same for air and soil so rows compare directly.
// Blues below the zero curtain, reds above, and a pale sand colour for the curtain itself (±0.5 °C),
// so the band where soil water is freezing or thawing stands out from both. ColorBrewer RdBu stops.
const COLD = [[-30, "#053061"], [-15, "#2166ac"], [-6, "#4393c3"], [-2, "#92c5de"], [-CURTAIN_C, "#d1e5f0"]];
const WARM = [[CURTAIN_C, "#fddbc7"], [2, "#f4a582"], [6, "#d6604d"], [15, "#b2182b"], [30, "#67001f"]];
export const CURTAIN_COLOUR = "#efe3b4";
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const mix = (a, b, f) => `rgb(${hex(a).map((v, i) => Math.round(v + (hex(b)[i] - v) * f)).join(",")})`;
function ramp(stops, t) {
  if (t <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    const [t1, c1] = stops[i];
    const [t0, c0] = stops[i - 1];
    if (t <= t1) return mix(c0, c1, (t - t0) / (t1 - t0));
  }
  return stops.at(-1)[1];
}
/** Fill colour for a temperature (°C). */
export function tempColour(t) {
  if (t == null || !Number.isFinite(t)) return null;
  if (Math.abs(t) <= CURTAIN_C) return CURTAIN_COLOUR;
  return t < 0 ? ramp(COLD, t) : ramp(WARM, t);
}

/**
 * A sparkline as an SVG string.
 * @param {number[]} x  times (ms) or indices
 * @param {(number|null)[]} y
 * @param {{w?:number,h?:number,colour?:string,refs?:{y:number,colour:string}[],label:string,yPad?:number}} o
 */
export function sparkline(x, y, o) {
  const w = o.w ?? 120;
  const h = o.h ?? 30;
  const pts = x.map((t, i) => [t, y[i]]).filter(([, v]) => v != null && Number.isFinite(v));
  if (pts.length < 2) return "";
  const refs = o.refs || [];
  const ys = [...pts.map((p) => p[1]), ...refs.map((r) => r.y)];
  let lo = Math.min(...ys);
  let hi = Math.max(...ys);
  if (hi - lo < (o.minSpan ?? 0.1)) {
    const m = (hi + lo) / 2;
    lo = m - (o.minSpan ?? 0.1) / 2;
    hi = m + (o.minSpan ?? 0.1) / 2;
  }
  const x0 = pts[0][0];
  const x1 = pts.at(-1)[0];
  const X = (t) => 2 + ((t - x0) / (x1 - x0 || 1)) * (w - 6);
  const Y = (v) => 3 + (1 - (v - lo) / (hi - lo)) * (h - 6);
  // break the line across gaps longer than 3 steps
  const step = (x1 - x0) / Math.max(1, pts.length - 1);
  let d = "";
  pts.forEach(([t, v], i) => {
    const gap = i && t - pts[i - 1][0] > 3 * step;
    d += `${i === 0 || gap ? "M" : "L"}${X(t).toFixed(1)},${Y(v).toFixed(1)}`;
  });
  const last = pts.at(-1);
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${esc(o.label)}" preserveAspectRatio="none">
    ${refs.map((r) => (r.y >= lo && r.y <= hi ? `<line x1="0" x2="${w}" y1="${Y(r.y).toFixed(1)}" y2="${Y(r.y).toFixed(1)}" stroke="${r.colour}" stroke-width="1" stroke-dasharray="3 2"/>` : "")).join("")}
    <path d="${d}" fill="none" stroke="${o.colour || "currentColor"}" stroke-width="1.6" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
    <circle cx="${X(last[0]).toFixed(1)}" cy="${Y(last[1]).toFixed(1)}" r="2.4" fill="${o.colour || "currentColor"}"/></svg>`;
}

/**
 * Data reception per day over the `days` days up to the newest record: share of the expected quarter-hour records.
 * @param {{t:string}[]} rows  quarter-hour rows with ISO times
 * @returns {{date:string,share:number}[]}  oldest first, dates in logger time (AKST)
 */
export function reception(rows, days = 7, now = rows.length ? Date.parse(rows.at(-1).t) : Date.now()) {
  const byDay = new Map();
  for (const r of rows) {
    const day = String(r.t).slice(0, 10); // logger time, as written
    byDay.set(day, (byDay.get(day) || 0) + 1);
  }
  const out = [];
  const akNow = new Date(now - 9 * HOUR);
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(akNow.getTime() - i * 86400e3).toISOString().slice(0, 10);
      // the newest day counts only the quarter-hours up to the newest record (the silence is the link tile's age)
    const expected = i === 0 ? Math.floor((akNow.getUTCHours() * 60 + akNow.getUTCMinutes()) / 15) + 1 : 96;
    out.push({ date: d, share: Math.min(1, (byDay.get(d) || 0) / expected) });
  }
  return out;
}

/** Seven small blocks, one per day, filled by the share of records received. */
export function receptionStrip(days) {
  const lvl = (s) => (s >= 0.95 ? "full" : s >= 0.5 ? "part" : s > 0 ? "low" : "none");
  return `<span class="rx" role="img" aria-label="Records received per day, last ${days.length} days: ${days.map((d) => `${Math.round(d.share * 100)}%`).join(", ")}">${days
    .map((d) => `<i class="rx-${lvl(d.share)}" title="${esc(d.date)}: ${Math.round(d.share * 100)}% of records"></i>`)
    .join("")}</span>`;
}

/**
 * Hourly means of each track over the last `hours` hours before the newest row.
 * @param {object} st  station (soil_channels)
 * @param {object[]} rows  quarter-hour rows: t, AirT_Primary_C, SoilT_<channel>_C
 */
export function stripeData(st, rows, hours = 168) {
  const tracks = [{ key: "air", label: "Air", col: "AirT_Primary_C" }, ...(st.soil_channels || []).map((c) => ({ key: `soil_${c.depth_cm}`, label: `${c.depth_cm} cm`, depth: c.depth_cm, col: `SoilT_${c.channel}_C` }))];
  const times = rows.map((r) => Date.parse(r.t));
  const end = Math.max(...times.filter(Number.isFinite));
  if (!Number.isFinite(end)) return null;
  const start = end - hours * HOUR;
  const sums = tracks.map(() => Array.from({ length: hours }, () => [0, 0]));
  rows.forEach((r, i) => {
    const k = Math.floor((times[i] - start - 1) / HOUR);
    if (k < 0 || k >= hours) return;
    tracks.forEach((tr, j) => {
      const v = r[tr.col];
      if (v != null && Number.isFinite(v)) {
        sums[j][k][0] += v;
        sums[j][k][1]++;
      }
    });
  });
  const out = tracks.map((tr, j) => {
    const values = sums[j].map(([s, n]) => (n ? s / n : null));
    const ok = values.filter((v) => v != null);
    const now = [...values].reverse().find((v) => v != null) ?? null;
    return { ...tr, values, now, min: ok.length ? Math.min(...ok) : null, max: ok.length ? Math.max(...ok) : null, state: stateOf(now) };
  });
  // damping: how much of the air's range reaches each sensor (range ratio), a quick signal of snow insulation and depth
  const air = out[0];
  const airRange = air.max != null ? air.max - air.min : null;
  for (const tr of out.slice(1)) tr.damping = airRange > 1 && tr.max != null ? (tr.max - tr.min) / airRange : null;
  return { start, end, hours, tracks: out };
}

/** One-sentence description of the stripes, for screen readers and the page text. */
export function stripeSummary(d) {
  if (!d) return "";
  const [air, ...soil] = d.tracks;
  const s = soil.map((t) => (t.now == null ? `${t.label} no data` : `${t.label} ${STATE[t.state].label} at ${f1(t.now)} °C`)).join("; ");
  return `Last ${Math.round(d.hours / 24)} days: air ${f1(air.min)} to ${f1(air.max)} °C, now ${f1(air.now)} °C; ${s}.`;
}

/**
 * The thermal stripes as an SVG string with a legend.
 * @param {ReturnType<typeof stripeData>} d
 * @param {{width?:number, rowH?:number, tzOffsetH?:number}} o
 */
export function thermalStripes(d, o = {}) {
  if (!d) return "";
  const W = o.width ?? 392;
  const rowH = o.rowH ?? 20;
  const labW = 44;
  const valW = 70;
  const plotW = W - labW - valW;
  const tz = (o.tzOffsetH ?? -9) * HOUR;
  const n = d.hours;
  const cw = plotW / n;
  const top = 4;
  const H = top + d.tracks.length * (rowH + 3) + 16;
  let g = "";
  d.tracks.forEach((tr, r) => {
    const y = top + r * (rowH + 3);
    g += `<text x="${labW - 6}" y="${y + rowH / 2 + 4}" text-anchor="end" class="ts-lab">${esc(tr.label)}</text>`;
    g += `<rect x="${labW}" y="${y}" width="${plotW}" height="${rowH}" class="ts-bg"/>`;
    // merge runs of equal colour to keep the SVG small
    let run = null;
    const flush = () => run && (g += `<rect x="${(labW + run.i * cw).toFixed(2)}" y="${y}" width="${(run.n * cw + 0.3).toFixed(2)}" height="${rowH}" fill="${run.c}"/>`);
    tr.values.forEach((v, i) => {
      const c = tempColour(v == null ? null : Math.round(v * 4) / 4);
      if (run && run.c === c) run.n++;
      else {
        flush();
        run = c ? { i, n: 1, c } : null;
      }
    });
    flush();
    const st = tr.state ? STATE[tr.state] : null;
    g += `<text x="${labW + plotW + 6}" y="${y + rowH / 2 + 4}" class="ts-now">${st ? `<tspan class="ts-mk ts-${tr.state}">${st.mark}</tspan> ` : ""}${f1(tr.now)}°</text>`;
  });
  // day ticks at local midnight
  const yAxis = top + d.tracks.length * (rowH + 3) + 1;
  for (let t = Math.ceil((d.start + tz) / 86400e3) * 86400e3 - tz; t < d.end; t += 86400e3) {
    const x = labW + ((t - d.start) / (d.end - d.start)) * plotW;
    const dt = new Date(t + tz);
    g += `<line x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${top}" y2="${yAxis + 3}" class="ts-tick"/>`;
    g += `<text x="${(x + 2).toFixed(1)}" y="${yAxis + 12}" class="ts-day">${dt.getUTCDate()} ${MON[dt.getUTCMonth()]}</text>`;
  }
  const svg = `<svg class="tstripes" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(stripeSummary(d))}">${g}</svg>`;
  const legend = `<div class="ts-legend" aria-hidden="true">
    <span class="ts-ramp"><i style="background:${tempColour(-20)}"></i><i style="background:${tempColour(-8)}"></i><i style="background:${tempColour(-3)}"></i><i style="background:${tempColour(-1)}"></i><i style="background:${CURTAIN_COLOUR}"></i><i style="background:${tempColour(1)}"></i><i style="background:${tempColour(3)}"></i><i style="background:${tempColour(8)}"></i></span>
    <span>❄ frozen · <b>≈</b> zero curtain (±${CURTAIN_C} °C) · ○ thawed</span></div>`;
  return svg + legend;
}

/** Damping line: share of the air's 7-day range seen at each depth. */
export function dampingText(d) {
  const parts = (d?.tracks || []).slice(1).filter((t) => t.damping != null).map((t) => `${t.label} ${Math.round(t.damping * 100)}%`);
  return parts.length ? `Share of the air's ${Math.round(d.hours / 24)}-day temperature range reaching each sensor: ${parts.join(", ")}. Small shares mean snow or depth insulate the ground well; 0 cm sensors under deep snow read close to 0%.` : "";
}

export { f2 };

// ---------------------------------------------------------------- visit weather and battery outlook
/** Cold-injury risk zones for wind chill (TB MED 508, as tabled by Environment and Climate Change Canada). */
export const RISK_ZONES = [
  { key: "low", label: "Low risk", top: 50, bottom: -28 },
  { key: "high", label: "High: frostbite in 10–30 min", top: -28, bottom: -40 },
  { key: "very_high", label: "Very high: 5–10 min", top: -40, bottom: -48 },
  { key: "severe", label: "Severe: 2–5 min", top: -48, bottom: -55 },
  { key: "extreme", label: "Extreme: under 2 min", top: -55, bottom: -99 },
];
const WD = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
const pctText = (p) => (p == null ? "–" : p < 0.05 ? "<5" : p > 0.95 ? ">95" : String(Math.round(p * 20) * 5));

/**
 * Field days ahead as one SVG: for each day, the chance that the work window is workable (top row), and
 * the coldest wind chill in the window across the 51 members (bar: 10–90%, dot: median) over the
 * cold-injury risk zones. Best days carry a filled chance cell.
 * @param {{days:object[], best:string[]}} v  worker/fieldwx.js visitWindows()
 * @param {{width?:number, plotH?:number, days?:number}} o
 */
export function visitStrip(v, o = {}) {
  const days = (v?.days || []).slice(0, o.days ?? 15);
  if (!days.length) return "";
  const W = o.width ?? 392;
  const labW = 30;
  const n = days.length;
  const cw = (W - labW - 2) / n;
  const goH = 18;
  const top = goH + 5;
  const plotH = o.plotH ?? 76;
  const bottom = top + plotH;
  const H = bottom + 24;
  const wc = days.map((d) => d.wind_chill);
  const hi = Math.min(10, Math.max(-12, ...wc.map((w) => w.p90 ?? -12)) + 3);
  const lo = Math.min(-50, ...wc.map((w) => w.p10 ?? -50)) - 2;
  const Y = (t) => top + ((hi - Math.max(lo, Math.min(hi, t))) / (hi - lo)) * plotH;
  const best = new Set(v.best || []);
  let g = "";
  for (const z of RISK_ZONES) {
    const y0 = Y(Math.min(hi, z.top));
    const y1 = Y(Math.max(lo, z.bottom));
    if (y1 - y0 >= 0.5) g += `<rect x="${labW}" y="${y0.toFixed(1)}" width="${(W - labW - 2).toFixed(1)}" height="${(y1 - y0).toFixed(1)}" class="vw-z vw-${z.key}"/>`;
  }
  for (const t of [-28, -40, -48, -55]) if (t < hi && t > lo) g += `<text x="${labW - 4}" y="${(Y(t) + 3.5).toFixed(1)}" text-anchor="end" class="vw-tick">${minus(String(t))}</text>`;
  days.forEach((d, i) => {
    const x = labW + i * cw;
    const cx = x + cw / 2;
    const isBest = best.has(d.date);
    const tip = `${d.date}: ${pctText(d.p_workable)}% chance the work window (${d.window_akst.join("–")} AKST${d.polar_night ? ", polar night" : ""}) is workable; coldest wind chill ${f1(d.wind_chill.p50)} °C (10–90%: ${f1(d.wind_chill.p10)} to ${f1(d.wind_chill.p90)}); gusts about ${d.gust_kmh_p50} km/h`;
    g += `<g><title>${esc(tip)}</title>`;
    g += `<rect x="${(x + 1).toFixed(1)}" y="1" width="${(cw - 2).toFixed(1)}" height="${goH - 2}" rx="3" class="vw-go${isBest ? " vw-best" : ""}"/>`;
    g += `<text x="${cx.toFixed(1)}" y="${goH - 5}" text-anchor="middle" class="vw-p${isBest ? " vw-pb" : ""}">${pctText(d.p_workable)}</text>`;
    const w = Math.max(3, Math.min(8, cw * 0.36));
    const y90 = Y(d.wind_chill.p90);
    const y10 = Y(d.wind_chill.p10);
    g += `<rect x="${(cx - w / 2).toFixed(1)}" y="${y90.toFixed(1)}" width="${w.toFixed(1)}" height="${Math.max(1.5, y10 - y90).toFixed(1)}" rx="${(w / 2).toFixed(1)}" class="vw-bar"/>`;
    g += `<circle cx="${cx.toFixed(1)}" cy="${Y(d.wind_chill.p50).toFixed(1)}" r="${Math.min(3.6, w / 2 + 1).toFixed(1)}" class="vw-dot"/>`;
    if (d.p_windy >= 0.3) g += `<text x="${cx.toFixed(1)}" y="${(y90 - 3).toFixed(1)}" text-anchor="middle" class="vw-wind">≋</text>`;
    const dt = new Date(`${d.date}T12:00:00Z`);
    g += `<text x="${cx.toFixed(1)}" y="${bottom + 10}" text-anchor="middle" class="vw-wd${dt.getUTCDay() === 0 || dt.getUTCDay() === 6 ? " vw-we" : ""}">${WD[dt.getUTCDay()]}</text>`;
    g += `<text x="${cx.toFixed(1)}" y="${bottom + 21}" text-anchor="middle" class="vw-dd">${dt.getUTCDate()}</text></g>`;
  });
  g += `<text x="${labW - 4}" y="${goH - 5}" text-anchor="end" class="vw-tick">%</text>`;
  const label = `Field days, next ${n}: chance of a workable day, ${days.map((d) => `${d.date.slice(5)} ${pctText(d.p_workable)}%`).join(", ")}. Best: ${(v.best || []).join(", ") || "none"}.`;
  return `<svg class="vwin" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(label)}">${g}</svg>`;
}

/** Legend for the visit strip (the zones and the marks). */
export function visitLegend() {
  return `<div class="vw-legend" aria-hidden="true"><span><i class="vw-k vw-best"></i>% chance the day is workable (best days filled)</span><span><i class="vw-k vw-barkey"></i>coldest wind chill in the work window, 10–90% and median</span><span>≋ gusts ≥ 50 km/h likely</span>
    <span class="vw-zones">${RISK_ZONES.map((z) => `<i class="vw-k vw-z vw-${z.key}" title="${esc(z.label)}"></i>${esc(z.label.split(":")[0])}`).join(" ")}</span></div>`;
}

/**
 * The chance that a station has gone silent, by date: a rising curve (worker/battery.js p_by).
 * @param {{date:string,p:number}[]} pBy
 */
export function chanceCurve(pBy, o = {}) {
  if (!pBy?.length) return "";
  const W = o.w ?? 150;
  const H = o.h ?? 30;
  const pts = [{ date: o.from, p: 0 }, ...pBy].filter((x) => x.date);
  const t0 = Date.parse(pts[0].date);
  const t1 = Date.parse(pts.at(-1).date);
  const X = (d) => 2 + ((Date.parse(d) - t0) / (t1 - t0 || 1)) * (W - 6);
  const Y = (p) => 3 + (1 - p) * (H - 6);
  const d = pts.map((x, i) => `${i ? "L" : "M"}${X(x.date).toFixed(1)},${Y(x.p).toFixed(1)}`).join("");
  const half = pts.find((x) => x.p >= 0.5);
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(o.label || "")}" preserveAspectRatio="none">
    <line x1="0" x2="${W}" y1="${Y(0.5).toFixed(1)}" y2="${Y(0.5).toFixed(1)}" stroke="#8593b0" stroke-width="1" stroke-dasharray="3 2"/>
    <path d="${d}" fill="none" stroke="${o.colour || "currentColor"}" stroke-width="1.6" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
    ${half ? `<circle cx="${X(half.date).toFixed(1)}" cy="${Y(half.p).toFixed(1)}" r="2.6" fill="${o.colour || "currentColor"}"/>` : ""}</svg>`;
}

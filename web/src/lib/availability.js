// Data availability at a glance: one row per station, one column per day, shaded by how much of the
// day's record arrived. Blank before a station's first record; the pale track marks days with none.
// Pure: returns an SVG string and the geometry the page needs to answer a pointer (tested in Node).
import { esc } from "./escape.js";

const DAY_MS = 86_400_000;
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const PER_DAY = 96;
export const FULL = Math.ceil(0.8 * PER_DAY); // 77: a complete day, as the daily files count it

export const level = (n) => (n >= FULL ? "full" : n > 0 ? "part" : "none");
export const LEVELS = [
  { key: "full", label: "complete day (80% of records or more)" },
  { key: "part", label: "some records" },
  { key: "none", label: "no records" },
];

const ms = (day) => Date.parse(`${day}T00:00:00Z`);
const iso = (t) => new Date(t).toISOString().slice(0, 10);

/**
 * @param {{id:string, first_day:string, n:number[]}[]} rows  quarter-hours per day from first_day
 * @returns {{svg:string, first:string, days:number, x0:number, cellW:number, top:number, rowH:number, pitch:number, height:number}}
 */
export function availabilityChart(rows, { width = 900, labelW = 64, rowH = 16, rowGap = 8, top = 20, title = "Data availability" } = {}) {
  const used = rows.filter((r) => r.first_day && r.n?.length);
  if (!used.length) return { svg: "", first: null, days: 0 };
  const t0 = Math.min(...used.map((r) => ms(r.first_day)));
  const t1 = Math.max(...used.map((r) => ms(r.first_day) + (r.n.length - 1) * DAY_MS));
  const days = Math.round((t1 - t0) / DAY_MS) + 1;
  const plotW = width - labelW - 2;
  const cellW = plotW / days;
  const gap = cellW >= 3 ? 1 : 0; // a hairline of card between runs, where there is room
  const pitch = rowH + rowGap;
  const height = top + used.length * pitch - rowGap + 2;
  const X = (k) => labelW + k * cellW;
  const parts = [];

  // month ticks along the top: the first of each month, and the first day when there is room for its label
  const CHAR = 6.2; // about the width of one character of the 11 px labels
  let yearShown = false;
  for (let k = 0; k < days; k++) {
    const d = new Date(t0 + k * DAY_MS);
    if (d.getUTCDate() !== 1 && k !== 0) continue;
    const x = X(k);
    parts.push(`<line class="av-tick" x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${top - 6}" y2="${height}"/>`);
    const withYear = !yearShown || d.getUTCMonth() === 0;
    const label = `${MON[d.getUTCMonth()]}${withYear ? ` ${d.getUTCFullYear()}` : ""}`;
    const room = k === 0 ? (Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) - d.getTime()) / DAY_MS * cellW : Infinity;
    if (room < label.length * CHAR + 10) continue; // no room before the next month's label
    if (withYear) yearShown = true;
    parts.push(`<text class="av-month" x="${(x + 3).toFixed(1)}" y="${top - 8}">${label}</text>`);
  }

  used.forEach((r, i) => {
    const y = top + i * pitch;
    const off = Math.round((ms(r.first_day) - t0) / DAY_MS);
    const complete = r.n.filter((n) => n >= FULL).length;
    const silent = r.n.filter((n) => n === 0).length;
    parts.push(`<g class="av-row"><title>${esc(r.id)}: ${complete} complete days of ${r.n.length} from ${esc(r.first_day)}${silent ? `, ${silent} without records` : ""}</title>`);
    parts.push(`<text class="av-lab" x="${labelW - 8}" y="${(y + rowH / 2 + 4).toFixed(1)}">${esc(r.id)}</text>`);
    parts.push(`<rect class="av-none" x="${X(off).toFixed(2)}" y="${y}" width="${(r.n.length * cellW).toFixed(2)}" height="${rowH}" rx="2"/>`);
    // runs of the same level, drawn as one bar each
    let k = 0;
    while (k < r.n.length) {
      const lv = level(r.n[k]);
      let e = k;
      while (e + 1 < r.n.length && level(r.n[e + 1]) === lv) e++;
      if (lv !== "none") {
        const x = X(off + k);
        const w = (e - k + 1) * cellW - (e + 1 < r.n.length ? gap : 0);
        parts.push(`<rect class="av-${lv}" x="${x.toFixed(2)}" y="${y}" width="${Math.max(0.8, w).toFixed(2)}" height="${rowH}"/>`);
      }
      k = e + 1;
    }
    parts.push(`</g>`);
  });

  const summary = used
    .map((r) => `${r.id}: ${r.n.filter((n) => n >= FULL).length} complete days of ${r.n.length}, ${r.n.filter((n) => n === 0).length} without records`)
    .join("; ");
  const svg = `<svg class="av" viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="${esc(`${title}, ${iso(t0)} to ${iso(t1)}. ${summary}.`)}">${parts.join("")}</svg>`;
  return { svg, first: iso(t0), days, x0: labelW, cellW, top, rowH, pitch, height, width, rows: used };
}

/** What sits under a point of the chart (viewBox units): { row, day, n } or null. */
export function cellAt(chart, x, y) {
  if (!chart?.days) return null;
  const i = Math.floor((y - chart.top) / chart.pitch);
  if (i < 0 || i >= chart.rows.length || y - chart.top - i * chart.pitch > chart.rowH) return null;
  const k = Math.floor((x - chart.x0) / chart.cellW);
  if (k < 0 || k >= chart.days) return null;
  const r = chart.rows[i];
  const day = iso(ms(chart.first) + k * DAY_MS);
  const j = Math.round((ms(day) - ms(r.first_day)) / DAY_MS);
  if (j < 0 || j >= r.n.length) return { row: r.id, day, n: null };
  return { row: r.id, day, n: r.n[j] };
}

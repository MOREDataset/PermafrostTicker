// Small dependency-free SVG charts for the site report: time series (with gaps, bands, reference
// lines and a hover read-out), bar charts (with an optional trend line) and depth profiles.
// The functions return markup; `attachHover` adds the read-out once the markup is in the page.

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

function niceStep(raw) {
  const p = 10 ** Math.floor(Math.log10(raw || 1));
  const f = raw / p;
  return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p;
}

function yTicks(lo, hi, n = 5) {
  const step = niceStep((hi - lo) / n);
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(+v.toFixed(10));
  return out;
}

function extent(arrs, pad = 0.04) {
  let lo = Infinity;
  let hi = -Infinity;
  for (const a of arrs) for (const v of a) if (v != null && Number.isFinite(v)) (lo = Math.min(lo, v)), (hi = Math.max(hi, v));
  if (!Number.isFinite(lo)) return null;
  if (lo === hi) return [lo - 1, hi + 1];
  const p = (hi - lo) * pad;
  return [lo - p, hi + p];
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Time ticks for [x0, x1] (epoch ms) in a clock `offsetH` hours from UTC. */
function timeTicks(x0, x1, offsetH, target = 7) {
  const span = x1 - x0;
  const steps = [
    [HOUR, "h"], [3 * HOUR, "h"], [6 * HOUR, "h"], [12 * HOUR, "h"], [DAY, "d"], [2 * DAY, "d"], [7 * DAY, "d"], [14 * DAY, "d"],
    [30 * DAY, "m", 1], [91 * DAY, "m", 3], [182 * DAY, "m", 6], [365 * DAY, "y", 1], [730 * DAY, "y", 2], [1826 * DAY, "y", 5], [3652 * DAY, "y", 10],
  ];
  const [step, unit, k = 1] = steps.find(([s]) => span / s <= target) || steps.at(-1);
  const off = offsetH * HOUR;
  const ticks = [];
  if (unit === "h" || unit === "d") {
    let t = Math.ceil((x0 + off) / step) * step - off;
    if (unit === "d") t = Math.ceil((x0 + off) / DAY) * DAY - off;
    for (; t <= x1; t += step) ticks.push(t);
  } else {
    const d = new Date(x0 + off);
    let y = d.getUTCFullYear();
    let m = unit === "y" ? 0 : d.getUTCMonth();
    if (unit === "y") y = Math.ceil(y / k) * k;
    for (let i = 0; i < 400; i++) {
      const t = Date.UTC(y, m, 1) - off;
      if (t > x1) break;
      if (t >= x0) ticks.push(t);
      if (unit === "y") y += k;
      else {
        m += k;
        if (m >= 12) (y += Math.floor(m / 12)), (m %= 12);
      }
    }
  }
  const label = (t) => {
    const d = new Date(t + off);
    if (unit === "h") return `${String(d.getUTCHours()).padStart(2, "0")}:00`;
    if (unit === "d") return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
    if (unit === "m") return d.getUTCMonth() === 0 ? String(d.getUTCFullYear()) : MONTHS[d.getUTCMonth()];
    return String(d.getUTCFullYear());
  };
  return ticks.map((t) => [t, label(t)]);
}

const hoverModels = new Map();
let hoverId = 0;

/**
 * @param {object} o
 * @param {Array<{name:string, colour:string, x:number[], y:(number|null)[], width?:number, dash?:string, gapMs?:number}>} o.series
 * @param {Array<{name?:string, colour:string, x:number[], lo:(number|null)[], hi:(number|null)[]}>} [o.bands]
 * @param {Array<{y:number, label?:string, colour?:string, dash?:string}>} [o.refLines]
 */
export function timeChart(o) {
  const W = o.width || 760;
  const H = o.height || 240;
  const m = { l: 46, r: 12, t: 22, b: o.legend === false ? 26 : 44 };
  const series = (o.series || []).filter((s) => s.x?.length);
  const bands = o.bands || [];
  const xs = [...series.flatMap((s) => [s.x[0], s.x.at(-1)]), ...bands.flatMap((b) => [b.x[0], b.x.at(-1)])];
  if (!xs.length) return `<div class="muted">No data for this period.</div>`;
  const x0 = o.xMin ?? Math.min(...xs);
  const x1 = o.xMax ?? Math.max(...xs);
  const within = (s, arr) => arr.filter((_, i) => s.x[i] >= x0 && s.x[i] <= x1);
  const yr = extent([...series.map((s) => within(s, s.y)), ...bands.flatMap((b) => [within(b, b.lo), within(b, b.hi)]), (o.refLines || []).map((r) => r.y)]);
  if (!yr) return `<div class="muted">No data for this period.</div>`;
  const y0 = o.yMin ?? yr[0];
  const y1 = o.yMax ?? yr[1];
  const X = (x) => m.l + ((x - x0) / (x1 - x0 || 1)) * (W - m.l - m.r);
  const Y = (y) => H - m.b - ((y - y0) / (y1 - y0 || 1)) * (H - m.t - m.b);

  let g = "";
  for (const v of yTicks(y0, y1)) {
    g += `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}" class="grid${v === 0 ? " zero" : ""}"/>`;
    g += `<text class="lbl" x="${m.l - 5}" y="${(Y(v) + 3).toFixed(1)}" text-anchor="end">${+v.toFixed(2)}</text>`;
  }
  for (const [t, lab] of timeTicks(x0, x1, o.tzOffsetH ?? 0)) {
    g += `<line x1="${X(t).toFixed(1)}" x2="${X(t).toFixed(1)}" y1="${m.t}" y2="${H - m.b}" class="grid v"/>`;
    g += `<text class="lbl" x="${X(t).toFixed(1)}" y="${H - m.b + 13}" text-anchor="middle">${esc(lab)}</text>`;
  }
  for (const b of bands) {
    let top = "";
    let bot = "";
    b.x.forEach((x, i) => {
      if (x < x0 || x > x1 || b.lo[i] == null || b.hi[i] == null) return;
      top += `${top ? "L" : "M"}${X(x).toFixed(1)},${Y(b.hi[i]).toFixed(1)}`;
      bot = `L${X(x).toFixed(1)},${Y(b.lo[i]).toFixed(1)}` + bot;
    });
    if (top) g += `<path d="${top}${bot}Z" fill="${b.colour}" opacity="${b.opacity ?? 0.22}" stroke="none"/>`;
  }
  let refLabels = "";
  for (const r of o.refLines || []) {
    g += `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(r.y).toFixed(1)}" y2="${Y(r.y).toFixed(1)}" stroke="${r.colour || "#ffd166"}" stroke-dasharray="${r.dash || "5 4"}" stroke-width="1.2"/>`;
    if (r.label) refLabels += `<text class="lbl ref" x="${W - m.r - 4}" y="${(Y(r.y) - 4).toFixed(1)}" text-anchor="end" fill="${r.colour || "#ffd166"}">${esc(r.label)}</text>`;
  }
  for (const s of series) {
    const steps = s.x.slice(1).map((x, i) => x - s.x[i]).filter((d) => d > 0).sort((a, b) => a - b);
    const gap = s.gapMs ?? (steps.length ? steps[Math.floor(steps.length / 2)] * 2.5 : Infinity);
    let d = "";
    let pen = false;
    let prev = null;
    s.x.forEach((x, i) => {
      const y = s.y[i];
      if (x < x0 || x > x1) return;
      if (y == null || (prev != null && x - prev > gap)) pen = false;
      if (y != null) {
        d += `${pen ? "L" : "M"}${X(x).toFixed(1)},${Y(y).toFixed(1)}`;
        pen = true;
      }
      prev = x;
    });
    g += `<path d="${d}" fill="none" stroke="${s.colour}" stroke-width="${s.width || 1.6}"${s.dash ? ` stroke-dasharray="${s.dash}"` : ""}/>`;
  }
  g += refLabels;
  if (o.legend !== false) {
    let lx = m.l;
    for (const s of [...series.filter((s) => s.name), ...bands.filter((b) => b.name)]) {
      g += `<g transform="translate(${lx},${H - 10})"><rect width="12" height="${s.lo ? 8 : 3}" y="${s.lo ? -7 : -4}" fill="${s.colour}" opacity="${s.lo ? 0.5 : 1}"/><text class="lbl" x="16" y="0">${esc(s.name)}</text></g>`;
      lx += 22 + s.name.length * 6.2;
    }
  }
  const id = ++hoverId;
  hoverModels.set(id, { series, x0, x1, X, m, W, H, unit: o.yUnit || "", tz: o.tzOffsetH ?? 0, tzLabel: o.tzLabel || "UTC", dateOnly: !!o.dateOnly, digits: o.digits ?? 1 });
  return `<div class="svgchart" data-hover="${id}"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(o.title || "Time series")}">` +
    `${g}<text class="lbl" x="4" y="12">${esc(o.yUnit || "")}</text><line class="cursor" x1="0" x2="0" y1="${m.t}" y2="${H - m.b}" visibility="hidden"/></svg>` +
    `<div class="hovertip" hidden></div></div>`;
}

/** Wire up the hover read-out of every chart inside `root`. */
export function attachHover(root) {
  root.querySelectorAll(".svgchart[data-hover]").forEach((el) => {
    const model = hoverModels.get(Number(el.dataset.hover));
    if (!model || el.dataset.wired) return;
    el.dataset.wired = "1";
    const svg = el.querySelector("svg");
    const tip = el.querySelector(".hovertip");
    const cursor = el.querySelector(".cursor");
    const move = (ev) => {
      const r = svg.getBoundingClientRect();
      const px = ((ev.clientX - r.left) / r.width) * model.W;
      if (px < model.m.l || px > model.W - model.m.r) return leave();
      const t = model.x0 + ((px - model.m.l) / (model.W - model.m.l - model.m.r)) * (model.x1 - model.x0);
      const rows = [];
      let at = null;
      for (const s of model.series) {
        let best = -1;
        let bd = Infinity;
        // binary search for the nearest x
        let lo = 0;
        let hi = s.x.length - 1;
        while (hi - lo > 1) {
          const mid = (lo + hi) >> 1;
          if (s.x[mid] < t) lo = mid;
          else hi = mid;
        }
        for (const i of [lo, hi]) if (Math.abs(s.x[i] - t) < bd) (bd = Math.abs(s.x[i] - t)), (best = i);
        if (best < 0 || s.y[best] == null) continue;
        at ??= s.x[best];
        if (s.name) rows.push(`<span style="color:${s.colour}">■</span> ${esc(s.name)}: <b>${s.y[best].toFixed(model.digits)}</b> ${esc(model.unit)}`);
      }
      if (at == null) return leave();
      const d = new Date(at + model.tz * HOUR);
      const when = model.dateOnly ? d.toISOString().slice(0, 10) : `${d.toISOString().slice(0, 16).replace("T", " ")} ${model.tzLabel}`;
      tip.innerHTML = `<div class="when">${esc(when)}</div>${rows.join("<br>")}`;
      tip.hidden = false;
      const left = ev.clientX - r.left;
      tip.style.left = `${Math.min(left + 12, r.width - 190)}px`;
      cursor.setAttribute("x1", model.X(at));
      cursor.setAttribute("x2", model.X(at));
      cursor.setAttribute("visibility", "visible");
    };
    const leave = () => {
      tip.hidden = true;
      cursor.setAttribute("visibility", "hidden");
    };
    svg.addEventListener("mousemove", move);
    svg.addEventListener("mouseleave", leave);
  });
}

/**
 * Bars for categories (years, seasons) with optional reference lines and a fitted trend.
 * @param {{labels:string[], values:(number|null)[], colour?:string|((v:number,i:number)=>string), refLines?:Array, trend?:{a:number,b:number,x:number[]}, yUnit?:string, height?:number, zeroBased?:boolean}} o
 */
export function barChart(o) {
  const W = o.width || 760;
  const H = o.height || 220;
  const m = { l: 50, r: 12, t: 22, b: 30 };
  const vals = o.values;
  const ext = extent([vals.filter((v) => v != null), (o.refLines || []).map((r) => r.y)], 0.06);
  if (!ext) return `<div class="muted">No data.</div>`;
  let [y0, y1] = ext;
  if (o.zeroBased !== false) {
    y0 = Math.min(0, y0);
    y1 = Math.max(0, y1);
  }
  const n = vals.length;
  const bw = (W - m.l - m.r) / n;
  const X = (i) => m.l + i * bw;
  const Y = (y) => H - m.b - ((y - y0) / (y1 - y0 || 1)) * (H - m.t - m.b);
  let g = "";
  for (const v of yTicks(y0, y1)) {
    g += `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}" class="grid${v === 0 ? " zero" : ""}"/>`;
    g += `<text class="lbl" x="${m.l - 5}" y="${(Y(v) + 3).toFixed(1)}" text-anchor="end">${+v.toFixed(1)}</text>`;
  }
  const every = Math.max(1, Math.ceil(n / 12));
  vals.forEach((v, i) => {
    if (v != null) {
      const c = typeof o.colour === "function" ? o.colour(v, i) : o.colour || "#7aa2ff";
      // bars grow from `base` when given (e.g. a climate normal, so warmer years point up and colder down)
      const base = Y(o.base != null ? o.base : o.zeroBased === false ? y0 : 0);
      g += `<rect x="${(X(i) + bw * 0.12).toFixed(1)}" width="${(bw * 0.76).toFixed(1)}" y="${Math.min(Y(v), base).toFixed(1)}" height="${Math.abs(base - Y(v)).toFixed(1)}" fill="${c}"><title>${esc(o.labels[i])}: ${v.toFixed(1)} ${esc(o.yUnit || "")}</title></rect>`;
    }
    if (i % every === 0) g += `<text class="lbl" x="${(X(i) + bw / 2).toFixed(1)}" y="${H - m.b + 13}" text-anchor="middle">${esc(o.labels[i])}</text>`;
  });
  for (const r of o.refLines || []) {
    g += `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(r.y).toFixed(1)}" y2="${Y(r.y).toFixed(1)}" stroke="${r.colour || "#ffd166"}" stroke-dasharray="${r.dash || "5 4"}" stroke-width="1.3"/>`;
    if (r.label) g += `<text class="lbl ref" x="${W - m.r - 4}" y="${(Y(r.y) - 4).toFixed(1)}" text-anchor="end" fill="${r.colour || "#ffd166"}">${esc(r.label)}</text>`;
  }
  if (o.trend) {
    const { a, b, x } = o.trend; // x: numeric value of each category (e.g. year)
    const i0 = 0;
    const i1 = n - 1;
    g += `<line x1="${(X(i0) + bw / 2).toFixed(1)}" x2="${(X(i1) + bw / 2).toFixed(1)}" y1="${Y(a + b * x[i0]).toFixed(1)}" y2="${Y(a + b * x[i1]).toFixed(1)}" stroke="#ffd166" stroke-width="2"/>`;
  }
  return `<div class="svgchart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(o.title || "Bar chart")}">${g}<text class="lbl" x="4" y="12">${esc(o.yUnit || "")}</text></svg></div>`;
}

/**
 * Temperature against depth (depth increases downward), e.g. a measured ground profile.
 * @param {{series:Array<{name:string, colour:string, points:Array<[number|null, number]>, dash?:string, width?:number}>, maxDepth?:number, xUnit?:string}} o
 */
export function profileChart(o) {
  const W = o.width || 380;
  const H = o.height || 260;
  const m = { l: 44, r: 12, t: 22, b: 40 };
  const temps = o.series.flatMap((s) => s.points.map((p) => p[0]));
  const ext = extent([temps.concat([0])], 0.08);
  if (!ext) return `<div class="muted">No profile.</div>`;
  const [x0, x1] = ext;
  const d1 = o.maxDepth || Math.max(...o.series.flatMap((s) => s.points.map((p) => p[1]))) * 1.1 || 60;
  const X = (x) => m.l + ((x - x0) / (x1 - x0 || 1)) * (W - m.l - m.r);
  const Y = (d) => m.t + (d / d1) * (H - m.t - m.b);
  let g = "";
  for (const v of yTicks(x0, x1, 5)) {
    g += `<line y1="${m.t}" y2="${H - m.b}" x1="${X(v).toFixed(1)}" x2="${X(v).toFixed(1)}" class="grid${v === 0 ? " zero" : ""}"/>`;
    g += `<text class="lbl" x="${X(v).toFixed(1)}" y="${m.t - 6}" text-anchor="middle">${+v.toFixed(1)}</text>`;
  }
  for (const d of yTicks(0, d1, 5)) {
    g += `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(d).toFixed(1)}" y2="${Y(d).toFixed(1)}" class="grid"/>`;
    g += `<text class="lbl" x="${m.l - 5}" y="${(Y(d) + 3).toFixed(1)}" text-anchor="end">${+d.toFixed(0)}</text>`;
  }
  for (const s of o.series) {
    const pts = s.points.filter((p) => p[0] != null);
    if (!pts.length) continue;
    const d = pts.map((p, i) => `${i ? "L" : "M"}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join("");
    g += `<path d="${d}" fill="none" stroke="${s.colour}" stroke-width="${s.width || 2}"${s.dash ? ` stroke-dasharray="${s.dash}"` : ""}/>`;
    for (const p of pts) g += `<circle cx="${X(p[0]).toFixed(1)}" cy="${Y(p[1]).toFixed(1)}" r="2.6" fill="${s.colour}"><title>${esc(s.name)}: ${p[0].toFixed(2)} °C at ${p[1]} cm</title></circle>`;
  }
  let lx = m.l;
  for (const s of o.series) {
    g += `<g transform="translate(${lx},${H - 10})"><rect width="12" height="3" y="-4" fill="${s.colour}"/><text class="lbl" x="16" y="0">${esc(s.name)}</text></g>`;
    lx += 26 + s.name.length * 6;
  }
  return `<div class="svgchart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Ground temperature profile">${g}` +
    `<text class="lbl" x="${W - m.r}" y="${m.t - 6}" text-anchor="end">${esc(o.xUnit || "°C")}</text>` +
    `<text class="lbl" x="6" y="${H - m.b + 14}">cm</text></svg></div>`;
}

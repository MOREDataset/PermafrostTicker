// A small dependency-free SVG line chart for station series (gaps stay gaps).

/**
 * @param {Array<{name:string, colour:string, points:Array<[number, number|null]>}>} lines  x = ms epoch
 * @param {{unit?: string, height?: number}} opts
 */
export function lineChart(lines, { unit = "°C", height = 170 } = {}) {
  const W = 380;
  const H = height;
  const m = { l: 34, r: 8, t: 8, b: 34 };
  const xs = lines.flatMap((l) => l.points.map((p) => p[0]));
  const ys = lines.flatMap((l) => l.points.map((p) => p[1]).filter((v) => v != null));
  if (!xs.length || !ys.length) return `<div class="muted">No data in this window.</div>`;
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs);
  let y0 = Math.floor(Math.min(...ys));
  let y1 = Math.ceil(Math.max(...ys));
  if (y0 === y1) (y0 -= 1), (y1 += 1);
  const X = (x) => m.l + ((x - x0) / (x1 - x0 || 1)) * (W - m.l - m.r);
  const Y = (y) => H - m.b - ((y - y0) / (y1 - y0)) * (H - m.t - m.b);

  const step = niceStep((y1 - y0) / 4);
  const ticks = [];
  for (let v = Math.ceil(y0 / step) * step; v <= y1; v += step) ticks.push(v);
  const grid = ticks
    .map((v) => `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(v)}" y2="${Y(v)}" stroke="rgba(255,255,255,${v === 0 ? 0.45 : 0.12})"/>` +
      `<text class="lbl" x="${m.l - 4}" y="${Y(v) + 3}" text-anchor="end">${+v.toFixed(1)}</text>`)
    .join("");
  const days = [];
  const d = new Date(x0);
  d.setUTCHours(9, 0, 0, 0); // midnight AKST
  for (let t = d.getTime(); t <= x1; t += 86400_000) if (t >= x0) days.push(t);
  const xt = days
    .map((t) => `<line x1="${X(t)}" x2="${X(t)}" y1="${m.t}" y2="${H - m.b}" stroke="rgba(255,255,255,0.08)"/>` +
      `<text class="lbl" x="${X(t)}" y="${H - m.b + 12}" text-anchor="middle">${new Date(t - 9 * 3600_000).toISOString().slice(5, 10)}</text>`)
    .join("");

  const paths = lines
    .map((l) => {
      let dstr = "";
      let pen = false;
      let prevX = null;
      for (const [x, y] of l.points) {
        const gap = prevX != null && x - prevX > 31 * 60_000; // more than two missing records
        if (y == null || gap) pen = false;
        if (y != null) {
          dstr += `${pen ? "L" : "M"}${X(x).toFixed(1)},${Y(y).toFixed(1)}`;
          pen = true;
        }
        prevX = x;
      }
      return `<path d="${dstr}" fill="none" stroke="${l.colour}" stroke-width="1.6"/>`;
    })
    .join("");
  const legend = lines
    .map((l, i) => `<g transform="translate(${m.l + i * 62},${H - 8})"><rect width="10" height="3" y="-4" fill="${l.colour}"/><text class="lbl" x="14" y="0">${l.name}</text></g>`)
    .join("");
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Temperature, last days">${grid}${xt}${paths}${legend}` +
    `<text class="lbl" x="4" y="${m.t + 6}">${unit}</text></svg>`;
}

function niceStep(raw) {
  const p = 10 ** Math.floor(Math.log10(raw || 1));
  const f = raw / p;
  return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p;
}

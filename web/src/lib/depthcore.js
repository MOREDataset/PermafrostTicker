// "Soil core" figure for the sensor-depth check (worker/depth.js): the ground under a station from the
// surface down, with each soil sensor drawn twice: a ring where its label says it is, and a dot with
// its 80% range where heat flow puts it. A dashed arrow joins the two when they disagree. Plain SVG
// strings, no browser imports, so tests can run it in Node.
import { DEPTH_COLOURS } from "./palette.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const colourOf = (cm) => DEPTH_COLOURS[cm] || "#9aa6b8";
const n0 = (v) => Math.round(v);

export const VERDICT_WORD = {
  as_labelled: "as labelled",
  swapped: "labels swapped",
  shallower: "shallower",
  deeper: "deeper",
  surface: "reads like the surface",
  uncertain: "not clear yet",
  unplaced: "not placed",
};
export const VERDICT_LEVEL = { as_labelled: "ok", swapped: "watch", shallower: "watch", deeper: "watch", surface: "watch", uncertain: "info", unplaced: "info" };

/** One line per sensor for the figure, the table and the text. */
export function depthLine(s) {
  const est = s.depth_cm ? `about ${n0(s.depth_cm.p50)} cm (${n0(s.depth_cm.p10)}–${n0(s.depth_cm.p90)})` : s.verdict === "surface" || (s.verdict === "swapped" && !s.depth_cm) ? "at the surface" : "–";
  return { label: `${s.label_cm} cm label`, est, word: VERDICT_WORD[s.verdict] || s.verdict };
}

/**
 * The figure. `sd`: a station's sensor_depths (status "checked"); null otherwise.
 * @param {{width?:number, height?:number}} [o]
 */
export function depthCore(sd, { width = 560, height = 300 } = {}) {
  if (!sd || sd.status !== "checked") return "";
  const S = sd.sensors;
  const narrow = width < 480;
  const x0 = narrow ? 40 : 44;
  const coreW = narrow ? 84 : 150;
  const x1 = x0 + coreW;
  const yAir = 10;
  const yS = 34;
  const deepest = Math.max(50, ...S.map((s) => Math.max(s.label_cm, s.depth_cm?.p90 ?? 0)));
  const zMax = Math.ceil((deepest + 5) / 10) * 10;
  const y = (z) => yS + (Math.max(0, z) * (height - yS - 14)) / zMax;
  const topZ = sd.top_layer_cm?.p50 ?? null;
  const out = [];
  out.push(`<svg class="dcore" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${esc(sd.summary)}"><title>${esc(sd.summary)}</title>`);
  // air, ground, top layer
  out.push(`<rect class="dc-air" x="${x0}" y="${yAir}" width="${coreW}" height="${yS - yAir}" rx="4"/>`);
  out.push(`<text class="dc-h" x="${x0 + 6}" y="${yAir + 15}">Air</text>`);
  out.push(`<rect class="dc-below" x="${x0}" y="${yS}" width="${coreW}" height="${height - yS - 14}"/>`);
  if (topZ != null) out.push(`<rect class="dc-top" x="${x0}" y="${yS}" width="${coreW}" height="${(y(topZ) - yS).toFixed(1)}"/>`);
  out.push(`<line class="dc-surface" x1="${x0 - 4}" x2="${x1 + 4}" y1="${yS}" y2="${yS}"/>`);
  out.push(`<rect class="dc-frame" x="${x0}" y="${yS}" width="${coreW}" height="${height - yS - 14}"/>`);
  for (let z = 0; z <= zMax; z += 10) out.push(`<line class="dc-tick" x1="${x0 - 4}" x2="${x0}" y1="${y(z).toFixed(1)}" y2="${y(z).toFixed(1)}"/><text class="dc-lab" x="${x0 - 7}" y="${(y(z) + 3.5).toFixed(1)}" text-anchor="end">${z === 0 ? "0" : `${z} cm`}</text>`);
  // sensors in lanes, in label order
  const lanes = [...S].sort((a, b) => a.label_cm - b.label_cm);
  const laneX = (i) => x0 + ((i + 1) * coreW) / (lanes.length + 1);
  const notes = [];
  lanes.forEach((s, i) => {
    const x = laneX(i);
    const c = colourOf(s.label_cm);
    const yl = y(s.label_cm);
    const surface = !s.depth_cm && (s.verdict === "surface" || s.verdict === "swapped");
    const ye = s.depth_cm ? y(s.depth_cm.p50) : surface ? yS : yl;
    if (s.depth_cm) {
      out.push(`<line class="dc-range" x1="${x}" x2="${x}" y1="${y(s.depth_cm.p10).toFixed(1)}" y2="${y(s.depth_cm.p90).toFixed(1)}" stroke="${c}"/>`);
    }
    if (Math.abs(ye - yl) > 7) {
      const dir = ye > yl ? 1 : -1;
      out.push(`<line class="dc-move" x1="${x}" x2="${x}" y1="${(yl + dir * 6).toFixed(1)}" y2="${(ye - dir * 9).toFixed(1)}"/><path class="dc-head" d="M${x - 4},${(ye - dir * 13).toFixed(1)} L${x},${(ye - dir * 8).toFixed(1)} L${x + 4},${(ye - dir * 13).toFixed(1)}"/>`);
    }
    out.push(`<circle class="dc-label" cx="${x}" cy="${yl.toFixed(1)}" r="5.5" stroke="${c}"/>`);
    if (s.depth_cm || surface) out.push(`<circle class="dc-est" cx="${x}" cy="${ye.toFixed(1)}" r="6" fill="${c}"/>`);
    notes.push({ s, x, y: ye, c });
  });
  // labels at the right, pushed apart so two lines fit
  const tx = x1 + 14;
  const gap = 27;
  const placed = [...notes].sort((a, b) => a.y - b.y);
  let last = -Infinity;
  for (const n of placed) {
    n.ty = Math.max(n.y, last + gap);
    last = n.ty;
  }
  const over = last - (height - 8);
  if (over > 0) for (const n of placed) n.ty -= over;
  for (const n of placed) {
    const L = depthLine(n.s);
    out.push(`<path class="dc-leader" d="M${n.x + 7},${n.y.toFixed(1)} L${x1 + 2},${n.y.toFixed(1)} L${tx - 4},${(n.ty - 4).toFixed(1)}"/>`);
    out.push(`<rect x="${tx}" y="${(n.ty - 13).toFixed(1)}" width="9" height="9" rx="2" fill="${n.c}"/>`);
    out.push(`<text class="dc-t" x="${tx + 13}" y="${(n.ty - 4.5).toFixed(1)}"><tspan class="dc-b">${esc(L.label)}</tspan>${narrow ? "" : ` · <tspan class="dc-v dc-${esc(VERDICT_LEVEL[n.s.verdict] || "info")}">${esc(L.word)}</tspan>`}</text>`);
    out.push(`<text class="dc-lab" x="${tx + 13}" y="${(n.ty + 8.5).toFixed(1)}">${esc(L.est)}</text>`); // on a phone the table below carries the verdicts
  }
  out.push(`</svg>`);
  return out.join("");
}

/** Caption under the figure: what the marks mean and the soil it learned. */
export function depthCaption(sd) {
  if (!sd || sd.status !== "checked") return "";
  const k = sd.kappa_mm2_s;
  const t = sd.top_layer_cm;
  const f = (v) => v.toFixed(2);
  return `Rings: labelled depths. Dots and bars: depths from heat flow, with their 80% range. Learned from the ${sd.state} months: a top layer about ${n0(t.p50)} cm thick (${n0(t.p10)}–${n0(t.p90)}) with heat diffusivity ${f(k.top_layer.p50)} mm²/s (${f(k.top_layer.p10)}–${f(k.top_layer.p90)}), and ${f(k.below.p50)} mm²/s (${f(k.below.p10)}–${f(k.below.p90)}) below it.`;
}

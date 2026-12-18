// A "living cross-section" of the ground under a station: the soil column the freeze-back model
// (worker/freeze.js) learned from the station, from the snow surface down to 5 m, coloured by the
// modelled temperature now, with the 10–90% temperature profile beside it and the sensors' own
// readings on top. Plain SVG strings, no browser imports, so tests can run it in Node.
import { tempColour, CURTAIN_C, f1 } from "./vitals.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const TICKS = [0, 0.15, 0.3, 0.5, 1, 2, 3, 5];
const tickLabel = (z) => (z === 0 ? "0" : z < 1 ? `${Math.round(z * 100)} cm` : `${z} m`);

/** Linear interpolation of a profile at depth z (m). */
function at(z, zs, ts) {
  if (z <= zs[0]) return ts[0];
  for (let i = 1; i < zs.length; i++) if (z <= zs[i]) return ts[i - 1] + ((ts[i] - ts[i - 1]) * (z - zs[i - 1])) / (zs[i] - zs[i - 1]);
  return ts.at(-1);
}

/**
 * The layers of the median profile: frozen, zero curtain (within ±0.5 °C) or thawed, top to bottom.
 * @returns {{state:string, from:number, to:number}[]} depths in m
 */
export function layers(profile) {
  const zs = profile.z_m;
  const out = [];
  const state = (t) => (t < -CURTAIN_C ? "frozen" : t > CURTAIN_C ? "thawed" : "curtain");
  for (let z = 0; z <= zs.at(-1) + 1e-9; z += 0.01) {
    const s = state(at(z, zs, profile.p50));
    const last = out.at(-1);
    if (last && last.state === s) last.to = +z.toFixed(2);
    else out.push({ state: s, from: +z.toFixed(2), to: +z.toFixed(2) });
  }
  return out;
}

const STATE_WORD = { frozen: "frozen", curtain: "zero curtain", thawed: "thawed" };
/** One sentence on the modelled ground now, for the figure's label and the page. */
export function crossSectionText(f) {
  if (!f?.profile) return "";
  const L = layers(f.profile);
  const part = (l) => `${STATE_WORD[l.state]} ${l.from === 0 ? "at the surface" : `from ${tickLabel(l.from)}`}${l.to < f.profile.z_m.at(-1) ? ` to ${tickLabel(Math.round(l.to * 100) / 100)}` : " down to 5 m"}`;
  const deep = f.learned?.permafrost_5m_c;
  return `Modelled ground now: ${L.map(part).join("; ")}. At 5 m the model learned ${f1(deep?.p50)} °C (10–90%: ${f1(deep?.p10)} to ${f1(deep?.p90)}).`;
}

/**
 * @param {object} f  decisions.json freeze for one station
 * @param {{depth_cm:number, label_cm:number, t:number}[]} obs  sensor readings now, at their depths in the model
 * @param {{width?:number, height?:number}} o
 */
export function crossSection(f, obs = [], o = {}) {
  if (!f?.profile) return "";
  const W = o.width ?? 760;
  const H = o.height ?? 380;
  const zs = f.profile.z_m;
  const zMax = zs.at(-1);
  const snowCm = f.snow?.depth_cm?.p50 ?? null;
  const capH = snowCm != null ? Math.max(6, Math.min(40, snowCm * 0.5)) : 0;
  const top = 26 + capH;
  const bottom = H - 26;
  const Y = (z) => top + Math.sqrt(Math.max(0, z) / zMax) * (bottom - top);
  const small = W < 600;
  const colX = small ? 52 : 64;
  const colW = small ? 96 : 128;
  let g = "";

  // ---- the column, coloured by the median temperature (fine slices so the colours blend)
  for (let i = 0; i < 160; i++) {
    const z0 = (zMax * i * i) / (160 * 160);
    const z1 = (zMax * (i + 1) * (i + 1)) / (160 * 160);
    const t = at((z0 + z1) / 2, zs, f.profile.p50);
    g += `<rect x="${colX}" y="${Y(z0).toFixed(2)}" width="${colW}" height="${(Y(z1) - Y(z0) + 0.4).toFixed(2)}" fill="${tempColour(Math.round(t * 8) / 8)}"/>`;
  }
  g += `<rect x="${colX}" y="${top}" width="${colW}" height="${bottom - top}" class="xs-frame"/>`;
  // snow cap: the snow depth the soil's insulation implies (learned), drawn above the ground
  if (capH) {
    g += `<path d="M${colX},${top} L${colX},${top - capH + 4} Q${colX + colW * 0.25},${top - capH - 2} ${colX + colW * 0.5},${top - capH + 2} T${colX + colW},${top - capH + 3} L${colX + colW},${top} Z" class="xs-snow"/>`;
    g += `<text x="${colX + colW / 2}" y="${top - capH / 2 + 4}" text-anchor="middle" class="xs-snowlab">snow ≈ ${Math.round(snowCm)} cm</text>`;
  }
  g += `<text x="${colX + colW / 2}" y="${top - capH - 8}" text-anchor="middle" class="xs-h">The ground now</text>`;
  // layer labels on the column (where there is room)
  for (const l of layers(f.profile)) {
    const y0 = Y(l.from);
    const y1 = Y(l.to);
    if (y1 - y0 < 15) continue;
    const t = at((l.from + l.to) / 2, zs, f.profile.p50);
    g += `<text x="${colX + colW / 2}" y="${((y0 + y1) / 2 + 4).toFixed(1)}" text-anchor="middle" class="xs-layer ${t < -6 ? "xs-on-dark" : ""}">${STATE_WORD[l.state]}</text>`;
  }
  // depth ticks
  for (const z of TICKS) {
    const y = Y(z).toFixed(1);
    g += `<line x1="${colX - 5}" x2="${colX}" y1="${y}" y2="${y}" class="xs-tick"/><text x="${colX - 8}" y="${(+y + 3.5).toFixed(1)}" text-anchor="end" class="xs-lab">${tickLabel(z)}</text>`;
  }

  // ---- the profile: 10–90% band and median against temperature
  const px0 = colX + colW + (small ? 36 : 64);
  const px1 = W - 16;
  const temps = [...f.profile.p10, ...f.profile.p90, ...obs.map((s) => s.t), -1, 1].filter(Number.isFinite);
  const tLo = Math.floor(Math.min(...temps) - 0.5);
  const tHi = Math.ceil(Math.max(...temps) + 0.5);
  const X = (t) => px0 + ((t - tLo) / (tHi - tLo)) * (px1 - px0);
  g += `<text x="${(px0 + px1) / 2}" y="${top - capH - 8}" text-anchor="middle" class="xs-h">${small ? "Temperature, °C" : "Temperature with depth, °C (model: median and 10–90%; dots: sensors)"}</text>`;
  g += `<rect x="${X(-CURTAIN_C).toFixed(1)}" y="${top}" width="${(X(CURTAIN_C) - X(-CURTAIN_C)).toFixed(1)}" height="${bottom - top}" class="xs-curtain"/>`;
  for (let t = tLo; t <= tHi; t++) {
    if ((tHi - tLo > 12 && t % 2) || t === 0) continue;
    g += `<line x1="${X(t).toFixed(1)}" x2="${X(t).toFixed(1)}" y1="${top}" y2="${bottom}" class="xs-grid"/><text x="${X(t).toFixed(1)}" y="${bottom + 14}" text-anchor="middle" class="xs-lab">${t < 0 ? "−" : ""}${Math.abs(t)}</text>`;
  }
  g += `<line x1="${X(0).toFixed(1)}" x2="${X(0).toFixed(1)}" y1="${top}" y2="${bottom}" class="xs-zero"/><text x="${X(0).toFixed(1)}" y="${bottom + 14}" text-anchor="middle" class="xs-lab xs-b">0</text>`;
  for (const z of TICKS) g += `<line x1="${px0}" x2="${px1}" y1="${Y(z).toFixed(1)}" y2="${Y(z).toFixed(1)}" class="xs-grid"/>`;
  const fine = [];
  for (let i = 0; i <= 120; i++) fine.push((zMax * i * i) / (120 * 120));
  const band = fine.map((z) => `${X(at(z, zs, f.profile.p90)).toFixed(1)},${Y(z).toFixed(1)}`).concat([...fine].reverse().map((z) => `${X(at(z, zs, f.profile.p10)).toFixed(1)},${Y(z).toFixed(1)}`));
  g += `<polygon points="${band.join(" ")}" class="xs-band"/>`;
  g += `<path d="${fine.map((z, i) => `${i ? "L" : "M"}${X(at(z, zs, f.profile.p50)).toFixed(1)},${Y(z).toFixed(1)}`).join("")}" class="xs-med"/>`;
  for (const s of obs) {
    if (!Number.isFinite(s.t)) continue;
    const cx = X(s.t).toFixed(1);
    const cy = Y(s.depth_cm / 100).toFixed(1);
    g += `<circle cx="${cx}" cy="${cy}" r="4.2" class="xs-obs"><title>${esc(`Sensor ${s.label_cm !== s.depth_cm ? `labelled ${s.label_cm} cm, taken as ${s.depth_cm} cm` : `at ${s.depth_cm} cm`}: ${f1(s.t)} °C`)}</title></circle>`;
  }
  const label = `${crossSectionText(f)} Sensors now: ${obs.map((s) => `${s.depth_cm} cm ${f1(s.t)} °C`).join(", ")}.`;
  return `<svg class="xsec" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(label)}">${g}</svg>`;
}

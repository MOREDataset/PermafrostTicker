// Helpers for the site report: formatting, cards, fetching with clear errors, downloads, the list of
// sources used, and a small local cache so repeat visits do not re-query free public APIs.

export const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** A rounded number with a true minus sign, and no sign on a value that rounds to zero ("−3.2", "0.0"). */
export const minus = (s) => (/^-0(\.0*)?$/.test(s) ? s.slice(1) : s.replace(/^-/, "−"));
export const fmt = (v, d = 1, unit = "") => (v == null || !Number.isFinite(Number(v)) ? "–" : `${minus(Number(v).toFixed(d))}${unit}`);
export const fmtInt = (v, unit = "") => (v == null || !Number.isFinite(v) ? "–" : `${Math.round(v).toLocaleString("en-US")}${unit}`);
export const signed = (v, d = 1) => (v == null ? "–" : `${v > 0 ? "+" : v < 0 ? "−" : "±"}${Math.abs(v).toFixed(d)}`);
export const $ = (id) => document.getElementById(id);

const KINDS = {
  obs: ["Observed", "Measured by the station"],
  model: ["Model", "Model or reanalysis output, not a measurement"],
  map: ["Map", "Read from a published map at this point"],
  sat: ["Satellite", "Satellite product or acquisition record"],
  calc: ["Computed", "Calculated on this page from the data shown"],
  air: ["Airborne", "Airborne survey record"],
};
export const badge = (k) => `<span class="badge k-${k}" title="${esc(KINDS[k][1])}">${KINDS[k][0]}</span>`;

/** A titled block inside a section; returns the element whose innerHTML the caller fills. */
export function block(parent, title, kinds = [], { wide = false, id = null, fold = false } = {}) {
  // `fold`: reference and method blocks start folded (one line), so the decisions and data come first
  const el = document.createElement(fold ? "details" : "div");
  el.className = `block${wide ? " wide" : ""}${fold ? " fold" : ""}`;
  if (id) el.id = id;
  const head = `<h3>${esc(title)} ${kinds.map(badge).join("")}</h3>`;
  el.innerHTML = `${fold ? `<summary>${head}</summary>` : head}<div class="block-body"><div class="loading">Loading…</div></div>`;
  parent.appendChild(el);
  return el.querySelector(".block-body");
}

export const failed = (what, e) => `<div class="error">${esc(what)} is unavailable right now (${esc(e?.message || e)}).</div>`;

/** fetch JSON with a timeout and readable errors (including Open-Meteo's {error, reason}). */
export async function getJSON(url, { timeout = 40000 } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  let r;
  try {
    r = await fetch(url, { signal: ctl.signal });
  } catch (e) {
    throw new Error(e.name === "AbortError" ? "timed out" : "network error or blocked by the server");
  } finally {
    clearTimeout(timer);
  }
  let j = null;
  try {
    j = await r.json();
  } catch {
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    throw new Error("unreadable response");
  }
  if (j && j.error && j.reason) throw new Error(j.reason);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return j;
}

// ---------------------------------------------------------------- local cache (best effort)
const PREFIX = "geotitan:";
export function cacheGet(key, maxAgeMs) {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    if (!raw) return null;
    const { t, v } = JSON.parse(raw);
    return Date.now() - t < maxAgeMs ? v : null;
  } catch {
    return null;
  }
}
export function cacheSet(key, v) {
  const value = JSON.stringify({ t: Date.now(), v });
  for (let tries = 0; tries < 6; tries++) {
    try {
      localStorage.setItem(PREFIX + key, value);
      return;
    } catch {
      // full: drop the oldest of our entries and try again
      let oldest = null;
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k?.startsWith(PREFIX)) continue;
        try {
          const t = JSON.parse(localStorage.getItem(k)).t;
          if (!oldest || t < oldest.t) oldest = { k, t };
        } catch {
          localStorage.removeItem(k);
        }
      }
      if (!oldest) return;
      localStorage.removeItem(oldest.k);
    }
  }
}

// ---------------------------------------------------------------- downloads
export function download(name, text, type = "text/csv;charset=utf-8") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function toCsv(header, rows) {
  const cell = (v) => {
    if (v == null || (typeof v === "number" && !Number.isFinite(v))) return "";
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [header, ...rows].map((r) => r.map(cell).join(",")).join("\n") + "\n";
}

// ---------------------------------------------------------------- what the report used
export const report = { generated: new Date().toISOString(), location: null, sections: {}, sources: new Map() };
const sourceListeners = [];
export const onSources = (fn) => sourceListeners.push(fn);

/**
 * Record a data source the report used.
 * @param {{id:string, name:string, what:string, url?:string, doi?:string, licence?:string, query?:string}} s
 */
export function addSource(s) {
  report.sources.set(s.id, { ...report.sources.get(s.id), ...s, retrieved: new Date().toISOString() });
  for (const fn of sourceListeners) fn();
}

/** Copy text and flash the button. */
export async function copy(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
    if (btn) {
      const old = btn.textContent;
      btn.textContent = "Copied";
      setTimeout(() => (btn.textContent = old), 1200);
    }
  } catch {
    window.prompt("Copy this:", text);
  }
}

/** Date-time in a fixed UTC offset, e.g. AKST (-9). */
export function inOffset(date, offsetH, label) {
  const d = new Date(new Date(date).getTime() + offsetH * 3600000);
  return `${d.toISOString().slice(0, 16).replace("T", " ")} ${label}`;
}

// Dates in sentences read day-month-year everywhere ("5 Dec 2026", "Thu 17 Dec"), as in military
// and international use; ISO timestamps stay in tables and files.
export const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** "2026-12-05" as "5 Dec 2026" (or "5 Dec" without the year, "Sat 5 Dec" with the weekday). */
export function dmy(ymd, { year = true, weekday = false } = {}) {
  const d = new Date(`${ymd.slice(0, 10)}T12:00:00Z`);
  return `${weekday ? `${WD[d.getUTCDay()]} ` : ""}${d.getUTCDate()} ${MON[d.getUTCMonth()]}${year ? ` ${d.getUTCFullYear()}` : ""}`;
}
/** A moment as "17 Dec 08:00 AKST" in a fixed UTC offset. */
export function dayTime(date, offsetH, label) {
  const iso = inOffset(date, offsetH, label);
  return `${dmy(iso.slice(0, 10), { year: false })} ${iso.slice(11)}`;
}

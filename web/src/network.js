// "Network status" panel on the globe: every station in one keyboard-reachable list, most urgent
// first, with the latest values and the maintenance priority from the hourly decision tools.
// It is also the accessible way into the globe: each row opens the station's data column.
import { PRIORITY } from "./lib/decisions.js";
import { esc } from "./lib/escape.js";
import { silentAge } from "./lib/decision-text.js";
import { KEY, snapshot, rotate, changes, grouped, since } from "./lib/changes.js";

const HEALTH_LEVEL = { red: "high", orange: "medium", green: "low" };
const RANK = { critical: 0, high: 1, medium: 2, low: 3 };
const span = (min) => (min < 90 ? `${min} min` : min < 48 * 60 ? `${(min / 60).toFixed(1)} h` : `${(min / 1440).toFixed(1)} days`);
const ago = (min) => (min == null ? "no data" : `${span(min)} ago`);
const LABEL = Object.fromEntries(Object.entries(PRIORITY).map(([k, v]) => [k, v.label]));
const num = (v, d, unit) => (v == null || Number.isNaN(v) ? "–" : `${v < 0 ? "−" : ""}${Math.abs(v).toFixed(d)}${unit}`);

/** Priority of a station: the decision tools when they ran, otherwise the live health colour. */
function priorityOf(id, live, decisions) {
  const d = decisions?.stations?.[id];
  if (d?.priority) return { level: d.priority.level, reasons: d.priority.reasons || [], from: "tools" };
  const l = live.get(id);
  if (l?.health) return { level: HEALTH_LEVEL[l.health] || "medium", reasons: l.health === "green" ? [] : [l.health_reason], from: "health" };
  return { level: "medium", reasons: ["no live values yet"], from: "none" };
}

/**
 * @param {object} o
 * @param {HTMLElement} o.list  the <ul>
 * @param {HTMLElement} o.summary  one status line above the list
 * @param {Array} o.stations  station metadata
 * @param {Array} o.live  live values (may be empty)
 * @param {object|null} o.decisions  decisions.json
 * @param {string} [o.opens]  what selecting a row does, for its tooltip
 * @param {(id:string)=>void} o.onOpen
 */
export function renderNetwork({ list, summary, stations, live = [], decisions = null, opens = "open the data column", onOpen }) {
  const L = new Map(live.map((l) => [l.id, l]));
  const rows = stations
    .map((s) => ({ s, l: L.get(s.id), p: priorityOf(s.id, L, decisions) }))
    .sort((a, b) => RANK[a.p.level] - RANK[b.p.level] || a.s.id.localeCompare(b.s.id));
  list.innerHTML = rows
    .map(({ s, l, p }) => {
      const P = PRIORITY[p.level];
      // a late or silent station says so once, with the age counted now rather than at the last hourly run
      const gap = p.reasons.findIndex((r) => /^(silent|no new record)/i.test(r));
      const quiet = l?.age_min != null ? `${silentAge(l) != null ? "silent for" : "no new record for"} ${span(l.age_min)}` : null;
      const reasons = p.reasons.map((r, i) => (i === gap && quiet ? quiet : r));
      const why = reasons.length ? reasons.join("; ") : "nothing needs a visit";
      const vals = l ? `${num(l.air_c, 1, " °C")} air · ${num(l.batt_v, 2, " V")}${gap >= 0 && quiet ? "" : ` · ${ago(l.age_min)}`}` : "no live values";
      return `<li><button type="button" class="net-row prio-${P.cls}" data-id="${esc(s.id)}" title="${esc(`${s.region}: ${opens}`)}">
        <span class="net-mark" aria-hidden="true">${P.mark}</span>
        <span class="net-id">${esc(s.id)}<span class="sr-only">,</span></span>
        <span class="net-level">${esc(P.label)}<span class="sr-only">:</span></span>
        <span class="net-vals">${esc(vals)}</span>
        <span class="net-why">${esc(why)}</span>
      </button></li>`;
    })
    .join("");
  list.querySelectorAll("button[data-id]").forEach((b) => b.addEventListener("click", () => onOpen(b.dataset.id)));

  const act = rows.filter((r) => r.p.level === "critical" || r.p.level === "high").length;
  const watch = rows.filter((r) => r.p.level === "medium").length;
  const ok = rows.length - act - watch;
  const newest = live.map((l) => l.time).filter(Boolean).sort().at(-1);
  const when = newest ? ` Latest record ${akstHm(newest)} AKST.` : "";
  summary.textContent = `${rows.length} stations: ${act} need action, ${watch} to watch, ${ok} OK.${when}`;
  sinceLastVisit(rows, live.length > 0 && decisions != null);
}

// ---------------------------------------------------------------- since your last visit (this browser only)
let visit = null; // this page load's baseline, once the data are in

function sinceLastVisit(rows, ready) {
  const box = document.getElementById("net-changes");
  if (!box || !ready) return;
  const now = Date.now();
  const cur = snapshot(rows.map(({ s, l, p }) => ({ id: s.id, level: p.level, silent: silentAge(l) != null })), now);
  try {
    visit ||= rotate(JSON.parse(localStorage.getItem(KEY) || "null"), now, cur);
    localStorage.setItem(KEY, JSON.stringify({ prev: visit.base, cur }));
  } catch {
    return; // storage blocked: nothing to compare
  }
  const list = changes(visit.base, cur, LABEL);
  if (!list) {
    box.hidden = true;
    return;
  }
  const ago = since(now - visit.base.t);
  box.innerHTML = list.length
    ? `<b>Since your last visit</b> ${ago} ago: ${grouped(list).map((c) => `<span class="${c.worse ? "worse" : "better"}">${esc(c.text)}</span>`).join("; ")}.`
    : `No changes since your last visit ${ago} ago.`;
  box.hidden = false;
}

function akstHm(iso) {
  const d = new Date(Date.parse(iso) - 9 * 3600e3);
  const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()];
  return `${d.getUTCDate()} ${mon} ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

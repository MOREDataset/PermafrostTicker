// "Network status" panel on the globe: every station in one keyboard-reachable list, most urgent
// first, with the latest values and the maintenance priority from the hourly decision tools.
// It is also the accessible way into the globe: each row opens the station's data column.
import { PRIORITY } from "./lib/decisions.js";
import { esc } from "./lib/escape.js";

const HEALTH_LEVEL = { red: "high", orange: "medium", green: "low" };
const RANK = { critical: 0, high: 1, medium: 2, low: 3 };
const ago = (min) => (min == null ? "no data" : min < 90 ? `${min} min ago` : min < 48 * 60 ? `${(min / 60).toFixed(1)} h ago` : `${(min / 1440).toFixed(1)} days ago`);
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
      const why = p.reasons.length ? p.reasons.join("; ") : "nothing needs a visit";
      const vals = l ? `${num(l.air_c, 1, " °C")} air · ${num(l.batt_v, 2, " V")} · ${ago(l.age_min)}` : "no live values";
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
}

function akstHm(iso) {
  const d = new Date(Date.parse(iso) - 9 * 3600e3);
  const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()];
  return `${d.getUTCDate()} ${mon} ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

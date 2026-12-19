// "Since your last visit": what changed in the network between two visits to the globe, so someone who
// checks in from a phone sees at once what is new. Kept in this browser only (localStorage). A visit ends
// after 30 minutes without a page load, so reloading does not lose the comparison.
export const KEY = "geotitan:last-visit";
export const VISIT_GAP_MS = 30 * 60_000;
const RANK = { critical: 0, high: 1, medium: 2, low: 3 };

/** The state worth comparing: each station's priority level and whether it is silent. */
export const snapshot = (rows, t) => ({ t, s: Object.fromEntries(rows.map((r) => [r.id, { level: r.level, silent: !!r.silent }])) });

/**
 * The baseline to compare with, and what to store now. A new visit starts when the stored one is over
 * 30 minutes old: the previous visit's last state becomes the baseline.
 */
export function rotate(stored, now, current) {
  const fresh = stored?.cur && now - stored.cur.t < VISIT_GAP_MS;
  const base = fresh ? stored.prev ?? null : stored?.cur ?? null;
  return { base, store: { prev: base, cur: current } };
}

/**
 * One line per station that changed, worse news first: "DBSF10 went silent, Watch → Act now".
 * @param {object|null} base  snapshot from the last visit
 * @param {object} cur        snapshot now
 * @param {Object<string,string>} label  priority level -> label ("Act now", "Watch", ...)
 * @returns {null|{id:string, text:string, worse:boolean}[]}  null without a baseline
 */
export function changes(base, cur, label) {
  if (!base?.s) return null;
  const out = [];
  for (const [id, c] of Object.entries(cur.s)) {
    const b = base.s[id];
    if (!b) continue; // a station new to the list: nothing to compare
    const parts = [];
    let worse = false;
    if (c.silent !== b.silent) {
      parts.push(c.silent ? "went silent" : "is reporting again");
      worse ||= c.silent;
    }
    if (c.level !== b.level) {
      parts.push(`${label[b.level] || b.level} → ${label[c.level] || c.level}`);
      worse ||= (RANK[c.level] ?? 9) < (RANK[b.level] ?? 9);
    }
    if (parts.length) out.push({ id, what: parts.join(", "), text: `${id} ${parts.join(", ")}`, worse, rank: RANK[c.level] ?? 9 });
  }
  return out.sort((a, b) => Number(b.worse) - Number(a.worse) || a.rank - b.rank || a.id.localeCompare(b.id)).map(({ rank, ...x }) => x);
}

const and = (a) => (a.length < 2 ? a.join("") : `${a.slice(0, -1).join(", ")} and ${a.at(-1)}`);

/**
 * Stations with the same change share one line, so a network-wide outage reads as one sentence:
 * "DBNF22, DBNF23 and DBSF27 went silent, OK → Act now". Keeps the order of `changes`.
 */
export function grouped(list) {
  const by = new Map();
  for (const c of list) {
    const key = `${c.worse}|${c.what}`;
    if (!by.has(key)) by.set(key, { ids: [], what: c.what, worse: c.worse });
    by.get(key).ids.push(c.id);
  }
  return [...by.values()].map((g) => ({ text: `${and(g.ids)} ${g.what}`, worse: g.worse }));
}

/** "40 min", "6 h", "3 days": how long ago the baseline was. */
export function since(ms) {
  const min = Math.max(1, Math.round(ms / 60_000));
  if (min < 90) return `${min} min`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h`;
  return `${Math.round(min / 1440)} days`;
}

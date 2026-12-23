// The "Bottom line" at the top of the site report: a few plain-language takeaways for decision-makers,
// each with a level that is spelled out (not shown by colour alone) and a link to the evidence below.
// Sections add their takeaway when their data arrives; the list keeps a fixed order.
import { LEVEL } from "../lib/decisions.js";
import { esc } from "./util.js";

const ORDER = ["status", "priority", "ground", "mapped", "outlook", "access", "winter", "design", "install", "field", "learn", "learn-cal", "sensors", "position", "confidence"];
const LABELS = {
  status: "Station",
  priority: "Maintenance",
  ground: "Ground now",
  mapped: "Mapped ground",
  outlook: "Next two weeks",
  access: "Winter access",
  winter: "This winter",
  design: "Design values",
  install: "When to install",
  field: "Field conditions",
  learn: "Expert input",
  "learn-cal": "Outlook ranges",
  sensors: "Sensor depths",
  position: "Position",
  confidence: "How sure",
};
const items = new Map();
let root = null;
let expected = new Set();
let covered = new Set(); // shown above the bottom line already (the station's status and next steps)

/** Keys that the page shows above the bottom line: they move to the background notes, so nothing repeats. */
export function briefCovered(keys) {
  covered = new Set(keys);
  render();
}

/** Start the list in `el`, waiting for the given keys. */
export function briefInit(el, keys) {
  root = el;
  expected = new Set(keys);
  render();
}

/**
 * Add or replace one takeaway.
 * @param {string} key  one of ORDER
 * @param {{level:"act"|"watch"|"ok"|"info", text:string, href?:string, html?:boolean}} item
 */
export function brief(key, item) {
  items.set(key, item);
  render();
}
/** Mark a takeaway as not available, so the list stops waiting for it. */
export const briefSkip = (key) => {
  expected.delete(key);
  render();
};

export const briefItems = () => Object.fromEntries([...items].map(([k, v]) => [k, { level: v.level, text: v.html ? v.text.replace(/<[^>]+>/g, "") : v.text }]));

function render() {
  if (!root) return;
  const row = (k) => {
    const it = items.get(k);
    const lv = LEVEL[it.level] || LEVEL.info;
    return `<li class="bl bl-${esc(it.level)}">
      <span class="bl-mark" aria-hidden="true">${lv.mark}</span>
      <span class="bl-level">${lv.label}<span class="sr-only">:</span></span>
      <span class="bl-text"><b>${esc(LABELS[k])}.</b> ${it.html ? it.text : esc(it.text)}${it.href ? ` <a class="bl-ev" href="${esc(it.href)}">Evidence<span class="sr-only"> for ${esc(LABELS[k].toLowerCase())}</span> ↓</a>` : ""}</span>
    </li>`;
  };
  // what needs attention first (Act, then Watch, then OK); background notes fold away
  const rank = { act: 0, watch: 1, ok: 2 };
  const keys = ORDER.filter((k) => items.has(k));
  let top = keys.filter((k) => items.get(k).level in rank && !covered.has(k)).sort((a, b) => rank[items.get(a).level] - rank[items.get(b).level]);
  let notes = keys.filter((k) => !top.includes(k));
  if (!top.length) [top, notes] = [notes, []]; // a point with no station: the notes are the bottom line
  const wasOpen = root.querySelector(".bl-notes")?.open;
  const waiting = [...expected].filter((k) => !items.has(k)).map((k) => LABELS[k].toLowerCase());
  root.innerHTML = `<ul class="bl-list">${top.map(row).join("")}</ul>
    ${notes.length ? `<details class="bl-notes"${wasOpen ? " open" : ""}><summary>${notes.length} background note${notes.length > 1 ? "s" : ""}: ${esc(notes.map((k) => LABELS[k].toLowerCase()).join(", "))}</summary><ul class="bl-list">${notes.map(row).join("")}</ul></details>` : ""}
    ${waiting.length ? `<div class="loading small">Still loading: ${esc(waiting.join(", "))}</div>` : ""}`;
}

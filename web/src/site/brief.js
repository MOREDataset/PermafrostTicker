// The "Bottom line" at the top of the site report: a few plain-language takeaways for decision-makers,
// each with a level that is spelled out (not shown by colour alone) and a link to the evidence below.
// Sections add their takeaway when their data arrives; the list keeps a fixed order.
import { LEVEL } from "../lib/decisions.js";
import { esc } from "./util.js";

const ORDER = ["status", "priority", "ground", "mapped", "outlook", "access", "winter", "design", "field", "learn", "learn-cal", "sensors", "position", "confidence"];
const LABELS = {
  status: "Station",
  priority: "Maintenance",
  ground: "Ground now",
  mapped: "Mapped ground",
  outlook: "Next two weeks",
  access: "Winter access",
  winter: "This winter",
  design: "Design values",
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
  const rows = ORDER.filter((k) => items.has(k)).map((k) => {
    const it = items.get(k);
    const lv = LEVEL[it.level] || LEVEL.info;
    return `<li class="bl bl-${esc(it.level)}">
      <span class="bl-mark" aria-hidden="true">${lv.mark}</span>
      <span class="bl-level">${lv.label}<span class="sr-only">:</span></span>
      <span class="bl-text"><b>${esc(LABELS[k])}.</b> ${it.html ? it.text : esc(it.text)}${it.href ? ` <a class="bl-ev" href="${esc(it.href)}">Evidence<span class="sr-only"> for ${esc(LABELS[k].toLowerCase())}</span> ↓</a>` : ""}</span>
    </li>`;
  });
  const waiting = [...expected].filter((k) => !items.has(k)).map((k) => LABELS[k].toLowerCase());
  root.innerHTML = `<ul class="bl-list">${rows.join("")}</ul>${waiting.length ? `<div class="loading small">Still loading: ${esc(waiting.join(", "))}</div>` : ""}`;
}

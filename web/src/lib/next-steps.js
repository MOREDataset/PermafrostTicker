// "Next steps" for a station: the decision tools and the learning loop turned into a short list of
// things to do, most urgent first, each linked to its evidence in the site report. Shared by the data
// column on the globe and the site report. No browser imports, so the rules are tested in Node.
import { LEVEL, dayMonth, silentAge, batteryLow, silentBy } from "./decision-text.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fin = (v) => v != null && Number.isFinite(v);
const span = (min) => (min < 48 * 60 ? `${Math.round(min / 60)} hours` : `${(min / 1440).toFixed(1)} days`);
const RANK = { act: 0, watch: 1, ok: 2, info: 3 };

/** The power step, if power needs one: a silent station, a battery near the cutoff, or a falling trend. */
function powerStep(st, d, l) {
  const b = d?.battery;
  const cut = b?.thresholds?.cutoff_v ?? 11;
  const now = l?.batt_v ?? b?.latest_v ?? null;
  const v = batteryLow(b, now); // the visit priority's measure: the daily low
  const silent = silentAge(l);
  if (silent != null) return { key: "power", level: "act", text: `Check power and the Starlink link: no data for ${span(silent)}.`, anchor: "power" };
  // the battery outlook (worker/battery.js): when the daily dip is likely to reach the cutoff
  const bo = d?.battery_outlook;
  const s = bo && !bo.external_power && !bo.too_short && !bo.silent_now ? bo.silent : null;
  const sun = b?.sun;
  const dim = sun?.six_hour_days_from && (sun.today_hours ?? 0) < 6 ? dayMonth(sun.six_hour_days_from) : null;
  if (s?.median_date && s.p10_date && (fin(v) && v <= cut + 0.3 || (silentBy(bo, 28)?.p ?? 0) >= 0.25)) {
    const dark = sun?.polar_night ? `; no sun until ${dayMonth(sun.polar_night.end)}` : dim ? `; little solar charging before ${dim}` : "";
    const soon = (silentBy(bo, 14)?.p ?? 0) >= 0.25 || (fin(v) && v <= cut + 0.3);
    return { key: "power", level: soon ? "act" : "watch", text: `Plan a power visit before ${dayMonth(s.p10_date)}: the battery likely runs flat around ${dayMonth(s.median_date)}${dark}.`, anchor: "battery-outlook" };
  }
  if (fin(v) && v <= cut + 0.3) {
    // the status line and the power tile give the voltage; the step says why it cannot wait
    const why = sun?.polar_night && dim
      ? `no sun until ${dayMonth(sun.polar_night.end)}, and little solar charging before ${dim}`
      : dim
        ? `little solar charging before days reach 6 hours on ${dim}`
        : `the battery's ${fin(now) && Math.abs(now - v) >= 0.05 ? "daily low" : "voltage"} is ${v.toFixed(2)} V, ${Math.max(0, v - cut).toFixed(2)} V above the ${cut.toFixed(1)} V cutoff`;
    return { key: "power", level: "act", text: `Plan a power visit soon: ${why}.`, anchor: "power" };
  }
  const c = b?.to_cutoff;
  if (b?.status === "declining" && fin(c?.days) && c.days <= 60)
    return { key: "power", level: c.days <= 14 ? "act" : "watch", text: `Plan a power visit before ${dayMonth(c.date)}: the battery trend reaches ${cut.toFixed(1)} V in about ${c.days} days.`, anchor: "power" };
  return null;
}

/**
 * What the heat-flow depth check asks for: null when it could not run (then the air-response notes
 * decide), {step: null} when every placed sensor sits where its label says.
 */
export function depthStep(sd) {
  if (sd?.status !== "checked") return null;
  const S = sd.sensors || [];
  const sw = S.filter((s) => s.verdict === "swapped").map((s) => s.label_cm).sort((a, b) => a - b);
  if (sw.length >= 2) return { step: { key: "sensors", level: "watch", text: `On the next visit, check the ${sw[0]} and ${sw[1]} cm soil sensors: heat flow says their labels are swapped.`, anchor: "depths" } };
  const off = S.find((s) => (s.verdict === "shallower" || s.verdict === "deeper") && s.depth_cm);
  if (off) return { step: { key: "sensors", level: "watch", text: `On the next visit, check the ${off.label_cm} cm soil sensor: heat flow puts it at about ${Math.round(off.depth_cm.p50)} cm.`, anchor: "depths" } };
  const sur = S.find((s) => s.verdict === "surface");
  if (sur) return { step: { key: "sensors", level: "watch", text: `On the next visit, check the ${sur.label_cm} cm soil sensor: it reads like the ground surface.`, anchor: "depths" } };
  return { step: null };
}

/**
 * Up to `max` next steps, most urgent first.
 * @param {object} st  the station (stations.json)
 * @param {object} d  its decision tools (decisions.json)
 * @param {object} l  its latest values (lag_min: minutes between its last record and the copy of the files)
 * @param {object} learnSt  its entry in learning.json (behaviour of each sensor, questions)
 * @returns {{key:string, level:"act"|"watch"|"info", text:string, anchor:string}[]}
 */
export function nextSteps(st, d, l = null, learnSt = null, { max = 3 } = {}) {
  const out = [];
  const p = powerStep(st, d, l);
  if (p) out.push(p);
  // sensor depths: the heat-flow check (worker/depth.js) when it placed the sensors, otherwise the
  // learned response to the air
  const dep = depthStep(d?.sensor_depths);
  if (dep?.step) out.push(dep.step);
  const beh = dep ? [] : learnSt?.behaviour || [];
  const swapped = beh.find((b) => (b.notes || []).some((n) => n.includes("swapped")));
  const exposed = beh.find((b) => b.surface_like && b.depth_cm > 0);
  if (swapped) {
    const other = beh.filter((b) => b.depth_cm < swapped.depth_cm).sort((a, b) => (a.swing ?? 0) - (b.swing ?? 0))[0];
    out.push({
      key: "sensors",
      level: "watch",
      text: other ? `On the next visit, check whether the ${other.depth_cm} and ${swapped.depth_cm} cm soil sensor labels are swapped.` : `On the next visit, check the ${swapped.depth_cm} cm soil sensor's depth and label.`,
      anchor: "sensors",
    });
  } else if (exposed)
    out.push({ key: "sensors", level: "watch", text: `On the next visit, check the ${exposed.depth_cm} cm soil sensor's depth: it follows the air like a surface sensor.`, anchor: "sensors" });
  if (st?.position?.status === "proposed")
    out.push({ key: "position", level: "info", text: "Confirm the station position with UND: the map uses the field crew's camera GPS.", anchor: "position" });
  const q = learnSt?.questions?.length || 0;
  if (q) out.push({ key: "questions", level: "info", text: `Answer ${q} quick question${q > 1 ? "s" : ""} about unusual readings; each answer retrains the fault model.`, anchor: "questions" });
  const a = d?.access;
  if (a?.applies && a.soil?.available && !a.both_met)
    out.push({ key: "access", level: "info", text: a.soil.met ? "Tundra travel: the soil meets the criterion, the snow does not yet (model snow)." : "Tundra travel: the 30 cm soil does not meet the −5 °C criterion yet.", anchor: "access" });
  return out.sort((x, y) => RANK[x.level] - RANK[y.level]).slice(0, max);
}

/**
 * The steps as an ordered list. `reportHref`: the site report's address (from the globe), or "" for
 * links within the report.
 */
export function nextStepsHtml(steps, { reportHref = "", heading = "Next steps", headingTag = "h3", cls = "" } = {}) {
  if (!steps?.length) return "";
  const outside = reportHref !== "";
  return `<div class="next-steps ${cls}"><${headingTag} class="ns-h">${esc(heading)}</${headingTag}><ol class="ns-list">${steps
    .map((s) => {
      const lv = LEVEL[s.level] || LEVEL.info;
      const href = `${reportHref}#${s.anchor}`;
      return `<li class="ns ns-${esc(s.level)}"><span class="ns-mark" aria-hidden="true">${lv.mark}</span><span class="sr-only">${lv.label}: </span><a href="${esc(href)}"${outside ? ` target="_blank" rel="noopener"` : ""}>${esc(s.text)}</a></li>`;
    })
    .join("")}</ol></div>`;
}

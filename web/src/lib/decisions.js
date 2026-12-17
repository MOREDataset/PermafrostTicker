// The decision tools (computed hourly by GitHub Actions in worker/decide.js) as the globe and the
// site report show them: one fetch, and plain-language sentences for operators, with the numbers a
// researcher needs to check them.
import { asset, STATIC } from "../data.js";
import { zeroDepth } from "./frozen.js";

let pending = null;
/**
 * decisions.json, or null where the build has none (the Worker build, or the job has not run yet).
 * `fresh` asks the server again (the globe does this every 10 minutes; the job writes hourly).
 */
export function getDecisions(fresh = false) {
  if (!STATIC) return Promise.resolve(null);
  if (fresh) pending = null;
  pending ??= fetch(asset("data/live/decisions.json"), fresh ? { cache: "no-cache" } : undefined)
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  return pending;
}

/** Priority levels: label for people, a shape so colour is never the only cue, and a CSS class. */
export const PRIORITY = {
  critical: { label: "Act now", mark: "▲", cls: "act" },
  high: { label: "Act soon", mark: "▲", cls: "act" },
  medium: { label: "Watch", mark: "◆", cls: "watch" },
  low: { label: "OK", mark: "●", cls: "ok" },
};
export const LEVEL = {
  act: { label: "Act", mark: "▲" },
  watch: { label: "Watch", mark: "◆" },
  ok: { label: "OK", mark: "●" },
  info: { label: "Note", mark: "i" },
};

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-12-31" as "31 Dec". */
export const dayMonth = (ymd) => (ymd ? `${Number(ymd.slice(8, 10))} ${MON[Number(ymd.slice(5, 7)) - 1]}` : "–");
const n1 = (v) => (v == null ? "–" : `${v < 0 ? "−" : ""}${Math.abs(v).toFixed(1)}`);
const n0 = (v) => (v == null ? "–" : `${v < 0 ? "−" : ""}${Math.abs(Math.round(v))}`);
const pct = (p) => (p == null ? "–" : `${Math.round(p * 100)}%`);

const ageText = (min) => (min < 48 * 60 ? `${(min / 60).toFixed(0)} hours` : `${(min / 1440).toFixed(1)} days`);

/** Battery outlook as one or two sentences. `ageMin`: minutes since the station's last record. */
export function batteryText(b, latestV = null, ageMin = null) {
  if (!b) return "No battery outlook.";
  const v = latestV ?? b.latest_v;
  // a silent station: the trend no longer says anything, the last reading does
  if (ageMin != null && ageMin > 6 * 60 && v != null)
    return `No reading for ${ageText(ageMin)}; the last was ${v.toFixed(2)} V${v <= 11.3 ? ", near the level at which stations stop reporting (DBSF10 went silent at 11.05 V)" : ""}. A visit or a remote check of power and the link is needed.`;
  const now = v != null ? `${v.toFixed(2)} V now` : "No recent voltage";
  if (b.status === "unknown") return `${now}. Not enough history for a trend yet.`;
  let s = now;
  if (b.status !== "declining") s += `, ${b.status} over the last two weeks`;
  else {
    s += `, falling about ${Math.round(Math.abs(b.slope_v_per_day) * 1000)} mV a day`;
    const c = b.to_cutoff;
    const cut = b.thresholds?.cutoff_v ?? 11;
    if (c?.already) s += `; at or below ${cut.toFixed(1)} V, where DBSF10 went silent`;
    else if (c?.days != null && c.days > 60) s += `; at this rate it stays above ${cut.toFixed(1)} V for at least the next two months`;
    else if (c?.days != null) {
      const [lo, hi] = c.range || [];
      const range = lo != null && hi != null && hi !== lo ? ` (${lo}–${hi})` : lo != null && hi == null ? ` (${lo} or more)` : "";
      s += `; at this rate it reaches ${cut.toFixed(1)} V in about ${c.days} days${range}, around ${dayMonth(c.date)}`;
    }
  }
  s += ".";
  const sun = b.sun;
  if (sun?.polar_night) s += ` The Sun stays below the horizon until ${dayMonth(sun.polar_night.end)}`;
  else if (sun?.today_hours != null) s += ` ${sun.today_hours.toFixed(1)} h of daylight today`;
  if (sun?.six_hour_days_from && sun.today_hours < 6) s += `; days reach 6 hours on ${dayMonth(sun.six_hour_days_from)}, so expect little solar charging before then.`;
  else if (sun) s += ".";
  return s;
}

/** Winter ground-access indicator (after the Alaska DNR tundra-opening criteria). */
export function accessText(a) {
  if (!a) return "No access indicator.";
  const parts = [];
  const c = a.criteria;
  if (!a.soil?.available) parts.push(`No ${c.depth_cm} cm soil sensor at this station, so the soil criterion cannot be checked.`);
  else if (a.soil.met) parts.push(`Soil at ${c.depth_cm} cm is ${n1(a.soil.latest_c)} °C: meets the ${n0(c.soil_c)} °C criterion.`);
  else {
    let s = `Soil at ${c.depth_cm} cm is ${n1(a.soil.latest_c)} °C (criterion ${n0(c.soil_c)} °C, 23 °F).`;
    if (a.soil.p_by_end != null) s += ` Chance of reaching it by ${dayMonth(a.soil.end_date)}: ${pct(a.soil.p_by_end)}${a.soil.likely_date ? `, most likely from about ${dayMonth(a.soil.likely_date)}` : ""}.`;
    parts.push(s);
  }
  if (a.snow?.model_cm != null)
    parts.push(`Model snow depth ${Math.round(a.snow.model_cm)} cm (criterion ${c.snow_cm} cm, ${c.area === "coastal" ? "6" : "9"} in): ${a.snow.met ? "met" : "not met"}. No snow sensor is reporting, so this is model output.`);
  if (!a.applies) parts.push("The DNR criteria are defined for the North Slope; shown here for reference.");
  return parts.join(" ");
}

/** The level an access indicator deserves on the bottom line. */
export const accessLevel = (a) => (!a?.soil?.available ? "info" : a.both_met ? "ok" : a.soil.met ? "watch" : "info");

/** Ground state now from the latest soil temperatures of a station. */
export function groundNowText(st, soilC) {
  const depths = st.soil_channels.map((c) => c.depth_cm);
  const temps = depths.map((d) => soilC?.[d] ?? null);
  if (temps.every((t) => t == null)) return null;
  const z = zeroDepth(depths, temps);
  const deepest = depths.filter((d, i) => temps[i] != null).at(-1);
  const deepT = temps[depths.indexOf(deepest)];
  if (z.depth_cm != null) return `0 °C at about ${Math.round(z.depth_cm)} cm (${z.note}); ${n1(deepT)} °C at ${deepest} cm.`;
  if (temps.every((t) => t == null || t < 0)) return `Frozen at every sensor, down to ${deepest} cm (${n1(deepT)} °C there).`;
  if (temps.every((t) => t == null || t > 0)) return `Unfrozen at every sensor, down to ${deepest} cm (${n1(deepT)} °C there).`;
  return z.note || null;
}

/** The soil outlook of one sensor in one sentence. */
export function soilOutlookText(s) {
  const f = s?.forecast;
  if (!f?.days?.length) return null;
  const end = f.days.at(-1);
  const wk = f.days[Math.min(6, f.days.length - 1)];
  let txt = `${s.depth_cm} cm: ${n1(f.last_obs_c)} °C on ${dayMonth(f.from)}; ${n1(wk.p50)} °C by ${dayMonth(wk.date)} and ${n1(end.p50)} °C by ${dayMonth(end.date)} (80% range ${n1(end.p10)} to ${n1(end.p90)}).`;
  if (f.method.startsWith("persistence")) txt += " The learned model did not beat persistence here yet, so this outlook carries recent day-to-day changes forward.";
  return txt;
}

/** The sensor to headline: 30 cm where there is one (the tundra-travel depth), else the deepest. */
export function headlineSoil(soil) {
  const ok = (soil || []).filter((s) => s.forecast?.days?.length);
  return ok.find((s) => s.depth_cm === 30) || ok.at(-1) || null;
}

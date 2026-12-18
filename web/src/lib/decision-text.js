// Plain-language sentences for the decision tools (see decisions.js), with no browser imports.
import { zeroDepth } from "./frozen.js";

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
/** A chance from the ensemble outlook, to the nearest 5%. Never "0%" or "100%": 51 members
 * and a fitted error cannot rule an outcome in or out, so the ends read "under 5%" and "over 95%". */
export const chance = (p) => (p == null ? "–" : p < 0.05 ? "under 5%" : p > 0.95 ? "over 95%" : `${Math.round(p * 20) * 5}%`);
const pct = chance;

const ageText = (min) => (min < 48 * 60 ? `${(min / 60).toFixed(0)} hours` : `${(min / 1440).toFixed(1)} days`);

/**
 * The battery voltage the visit priority goes by: the lower of the latest daily minimum and its trend now
 * (worker/decide.js lowNow), else the reading now. The daily low, usually overnight, is when a weak
 * battery browns out.
 */
export function batteryLow(b, now = null) {
  const lows = [b?.latest_v, b?.trend_now_v].filter((x) => x != null && Number.isFinite(x));
  return lows.length ? Math.min(...lows) : now;
}

/** A station counts as silent when its last record was more than 6 hours old at the time the files were copied. */
export const SILENT_MIN = 6 * 60;
/**
 * How long a silent station has been quiet (minutes up to now), or null when it is reporting. Silence is
 * judged by `lag_min`, the age of the last record when the station files were copied, so a late copy of
 * the files (the site refreshes about hourly) does not make every station look silent.
 */
export const silentAge = (l) => {
  const lag = l?.lag_min ?? l?.age_min;
  return lag != null && lag > SILENT_MIN ? (l.age_min ?? lag) : null;
};

/** Battery outlook as one or two sentences. `ageMin`: minutes since the station's last record. */
export function batteryText(b, latestV = null, ageMin = null, stationId = null) {
  if (!b) return "No battery outlook.";
  const v = latestV ?? b.latest_v;
  // a silent station: the trend no longer says anything, the last reading does
  if (ageMin != null && ageMin > 6 * 60 && v != null) {
    const low = v > 11.3 ? "" : stationId === "DBSF10" ? ", about the level at which a station stops reporting" : ", near the level at which stations stop reporting (DBSF10 went silent at 11.05 V)";
    return `No reading for ${ageText(ageMin)}; the last was ${v.toFixed(2)} V${low}. A visit or a remote check of power and the link is needed.`;
  }
  const low = b.latest_v;
  const now = v != null ? `${v.toFixed(2)} V now${low != null && Math.abs(low - v) >= 0.05 ? ` (daily low ${low.toFixed(2)} V)` : ""}` : "No recent voltage";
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
  const soilIs = a.soil?.date ? `averaged ${n1(a.soil.latest_c)} °C on ${dayMonth(a.soil.date)}` : `is ${n1(a.soil?.latest_c)} °C`;
  if (!a.soil?.available) parts.push(`No ${c.depth_cm} cm soil sensor at this station, so the soil criterion cannot be checked.`);
  else if (a.soil.met) parts.push(`Soil at ${c.depth_cm} cm ${soilIs}: meets the ${n0(c.soil_c)} °C criterion.`);
  else {
    let s = `Soil at ${c.depth_cm} cm ${soilIs} (criterion ${n0(c.soil_c)} °C, 23 °F).`;
    if (a.soil.p_by_end != null) s += ` Chance of reaching it by ${dayMonth(a.soil.end_date)}: ${pct(a.soil.p_by_end)}${a.soil.likely_date ? `, most likely from about ${dayMonth(a.soil.likely_date)}` : ""}.`;
    else if (a.soil.zero_curtain_days) s += ` It has stayed within 0.5 °C of 0 °C for ${a.soil.zero_curtain_days} days (the zero curtain), so no chance is given: the outlook cannot time when that ends.`;
    parts.push(s);
  }
  if (a.snow?.model_cm != null)
    parts.push(`Model snow depth ${Math.round(a.snow.model_cm)} cm (criterion ${c.snow_cm} cm, ${c.area === "coastal" ? "6" : "9"} in): ${a.snow.met ? "met" : "not met"}. No snow sensor is reporting, so this is model output.`);
  if (!a.applies) parts.push("The DNR criteria are defined for the North Slope; shown here for reference.");
  return parts.join(" ");
}

/** The level an access indicator deserves on the bottom line. */
/** Off the North Slope the DNR criteria are a reference only, so they never raise a level there. */
export const accessLevel = (a) => (!a?.soil?.available || a.applies === false ? "info" : a.both_met ? "ok" : a.soil.met ? "watch" : "info");

/** "0, 30 and 50" */
const andList = (xs) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
/** Freeze-back from August to February, thaw from March to July. */
const phaseWord = (date = new Date()) => (date.getUTCMonth() >= 7 || date.getUTCMonth() <= 1 ? "freezing" : "thawing");

/**
 * Ground state from the latest soil temperatures of a station. Within ±0.5 °C of 0 °C counts as near
 * 0 °C (the zero curtain, while soil water changes phase), not as frozen or thawed.
 * `ageMin`: minutes since the record; a silent station's sentence says it describes the last record.
 */
export function groundNowText(st, soilC, ageMin = null) {
  const pts = st.soil_channels.map((c) => ({ d: c.depth_cm, t: soilC?.[c.depth_cm] ?? null })).filter((p) => p.t != null && Number.isFinite(p.t));
  if (!pts.length) return null;
  const near = (t) => Math.abs(t) <= 0.5;
  const deep = pts.at(-1);
  const phase = phaseWord();
  let txt;
  if (pts.every((p) => near(p.t))) {
    txt = `Near 0 °C at every sensor, down to ${deep.d} cm (${n1(Math.min(...pts.map((p) => p.t)))} to ${n1(Math.max(...pts.map((p) => p.t)))} °C): the zero curtain, while the soil water is still ${phase}.`;
  } else if (pts.every((p) => p.t < 0)) {
    const nearOnes = pts.filter((p) => near(p.t));
    const solid = pts.filter((p) => !near(p.t));
    txt = nearOnes.length
      ? `Frozen at ${andList(solid.map((p) => p.d))} cm (${n1(solid.at(-1).t)} °C at ${solid.at(-1).d} cm); near 0 °C at ${andList(nearOnes.map((p) => p.d))} cm (${n1(nearOnes.at(-1).t)} °C at ${nearOnes.at(-1).d} cm), where the soil water is still ${phase}.`
      : `Frozen at every sensor, down to ${deep.d} cm (${n1(deep.t)} °C there).`;
  } else if (pts.every((p) => p.t > 0)) {
    txt = `Unfrozen at every sensor, down to ${deep.d} cm (${n1(deep.t)} °C there).`;
  } else {
    const z = zeroDepth(pts.map((p) => p.d), pts.map((p) => p.t));
    txt = z.depth_cm != null ? `0 °C at about ${Math.round(z.depth_cm)} cm (${z.note}); ${n1(deep.t)} °C at ${deep.d} cm.` : z.note || null;
  }
  if (txt && ageMin != null && ageMin > 6 * 60) txt = `At the last record, ${ageText(ageMin)} ago: ${txt[0].toLowerCase()}${txt.slice(1)}`;
  return txt;
}

/** True when a sensor sits in the zero curtain: no outlook can time its end, so its range says nothing. */
export const curtainHeld = (s) => !!s?.zero_curtain;

/** The soil outlook of one sensor in one sentence. */
export function soilOutlookText(s) {
  const f = s?.forecast;
  if (!f?.days?.length) return null;
  const end = f.days.at(-1);
  const wk = f.days[Math.min(6, f.days.length - 1)];
  if (curtainHeld(s))
    return `${s.depth_cm} cm: ${n1(f.last_obs_c)} °C on ${dayMonth(f.from)}, within 0.5 °C of 0 °C for ${s.zero_curtain.days} days: the zero curtain, while the soil water ${phaseWord(new Date(f.from)) === "freezing" ? "freezes" : "thaws"}. The outlooks here cannot time its end; after it, the soil follows the air temperature again.`;
  // a range narrower than the sensors' resolution says nothing: leave it out
  const range = end.p90 - end.p10 >= 0.2 ? ` (80% range ${n1(end.p10)} to ${n1(end.p90)})` : "";
  let txt = `${s.depth_cm} cm: ${n1(f.last_obs_c)} °C on ${dayMonth(f.from)}; ${n1(wk.p50)} °C by ${dayMonth(wk.date)} and ${n1(end.p50)} °C by ${dayMonth(end.date)}${range}.`;
  if (f.method.startsWith("persistence")) txt += " The learned model did not beat persistence here yet, so this outlook carries recent day-to-day changes forward.";
  return txt;
}

/** The sensor to headline: 30 cm where there is one (the tundra-travel depth), else the deepest. */
export function headlineSoil(soil) {
  const ok = (soil || []).filter((s) => s.forecast?.days?.length);
  return ok.find((s) => s.depth_cm === 30) || ok.at(-1) || null;
}

/**
 * The station at a glance: four short tiles (power, ground now, next two weeks, winter access), each
 * with a value of a few words, one line of context and a level (act, watch, ok or info) that the
 * tile shows with a symbol as well as a colour. The full sentences above stay in the details.
 */
export function glanceTiles(st, d, l = null) {
  const tiles = [];
  // ---- power: the same rules and the same measure as the visit priority (worker/decide.js): the level
  // comes from the battery's daily low (and its trend), the value is the reading now
  const b = d?.battery;
  const v = l?.batt_v ?? b?.latest_v ?? null;
  const low = batteryLow(b, v);
  const lowTxt = low != null && v != null && Math.abs(low - v) >= 0.05 ? `daily low ${low.toFixed(2)} V, ` : "";
  const silentMin = silentAge(l);
  const silent = silentMin != null;
  const cut = b?.thresholds?.cutoff_v ?? 11;
  const warn = b?.thresholds?.warn_v ?? 12.2;
  let pw = { key: "power", label: "Power", value: v != null ? `${v.toFixed(2)} V` : "–", sub: "no trend yet", level: "info" };
  if (silent) pw = { ...pw, sub: `silent for ${ageText(silentMin)}`, level: "act" };
  else if (low != null && low <= cut) pw = { ...pw, sub: `${lowTxt}at or below the ${cut.toFixed(1)} V cutoff`, level: "act" };
  else if (low != null && low <= cut + 0.3) pw = { ...pw, sub: `${lowTxt}${(low - cut).toFixed(2)} V above the ${cut.toFixed(1)} V cutoff`, level: "act" };
  else if (b?.status === "declining") {
    const c = b.to_cutoff;
    const mv = Math.round(Math.abs(b.slope_v_per_day) * 1000);
    if (c?.already) pw = { ...pw, sub: `at or below ${cut.toFixed(1)} V`, level: "act" };
    else if (c?.days != null && c.days <= 60) pw = { ...pw, sub: `−${mv} mV a day · ${cut.toFixed(0)} V in about ${c.days} days`, level: c.days <= 14 ? "act" : "watch" };
    else pw = { ...pw, sub: `${lowTxt}−${mv} mV a day, slowly`, level: low != null && low < warn ? "watch" : "ok" };
  } else if (b?.status && b.status !== "unknown") pw = { ...pw, sub: low != null && low < warn ? `${lowTxt}${b.status}, below ${warn.toFixed(1)} V` : b.status, level: low != null && low < warn ? "watch" : "ok" };
  else if (low != null && low < warn) pw = { ...pw, sub: `${lowTxt}below ${warn.toFixed(1)} V`, level: "watch" };
  tiles.push(pw);

  // ---- ground now
  const pts = (st.soil_channels || []).map((c) => ({ d: c.depth_cm, t: l?.soil_c?.[c.depth_cm] ?? null })).filter((p) => p.t != null && Number.isFinite(p.t));
  if (pts.length) {
    const near = (t) => Math.abs(t) <= 0.5;
    const deep = pts.at(-1);
    let value;
    if (pts.every((p) => near(p.t))) value = "Near 0 °C";
    else if (pts.every((p) => p.t < 0)) value = pts.some((p) => near(p.t)) ? `Freezing, to ${deep.d} cm` : `Frozen to ${deep.d} cm`;
    else if (pts.every((p) => p.t > 0)) value = `Thawed to ${deep.d} cm`;
    else {
      const z = zeroDepth(pts.map((p) => p.d), pts.map((p) => p.t));
      value = z.depth_cm != null ? `0 °C at ~${Math.round(z.depth_cm)} cm` : "Mixed";
    }
    tiles.push({ key: "ground", label: silent ? "Ground (last record)" : "Ground now", value, sub: `${n1(deep.t)} °C at ${deep.d} cm`, level: "info" });
  }

  // ---- next two weeks at the headline depth
  const h = headlineSoil(d?.soil);
  if (h) {
    const f = h.forecast;
    const end = f.days.at(-1);
    if (curtainHeld(h)) tiles.push({ key: "outlook", label: `${h.depth_cm} cm outlook`, value: "Held near 0 °C", sub: `zero curtain for ${h.zero_curtain.days} days`, level: "info" });
    else
      tiles.push({
        key: "outlook",
        label: `${h.depth_cm} cm, next 2 weeks`,
        value: `${n1(end.p50)} °C by ${dayMonth(end.date)}`,
        sub: end.p90 - end.p10 >= 0.2 ? `80% range ${n1(end.p10)} to ${n1(end.p90)} °C` : `now ${n1(f.last_obs_c)} °C`,
        level: "info",
      });
  }

  // ---- winter access (DNR criteria)
  const a = d?.access;
  if (a?.soil?.available) {
    const c = a.criteria;
    const value = a.both_met ? "Both criteria met" : a.soil.met ? "Soil met, snow not" : "Not yet";
    // the check uses the last complete day's mean, so say which day: the hourly stripes may already differ
    const soilNow = a.soil.date ? `${c.depth_cm} cm daily mean ${n1(a.soil.latest_c)} °C on ${dayMonth(a.soil.date)}` : `${c.depth_cm} cm at ${n1(a.soil.latest_c)} °C`;
    const sub = a.soil.met ? `snow ${a.snow?.model_cm != null ? `${Math.round(a.snow.model_cm)} cm (model)` : "unknown"}, needs ${c.snow_cm} cm` : `${soilNow}, needs ${n0(c.soil_c)} °C`;
    // the DNR criteria are set for the North Slope: elsewhere they are a reference, not a decision
    if (a.applies === false) tiles.push({ key: "access", label: "Tundra access", value, sub: `${sub} · North Slope rule, reference only`, level: "info" });
    else tiles.push({ key: "access", label: "Tundra access", value, sub, level: accessLevel(a) });
  }
  return tiles;
}

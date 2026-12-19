// Field trip planner: which stations need a crew, by when, and which days the weather allows, laid out
// along the Dalton Highway. The "corridor board" puts the stations in road order against the next 15
// days; each cell is the chance that the station's work window is workable (worker/fieldwx.js: wind
// chill above −28 °C and gusts under 50 km/h, 51 ECMWF members). Deadlines come from the battery
// outlook (worker/battery.js), field checks from the sensor-depth check (worker/depth.js), the sensor
// checks (worker/decide.js) and the position status. The suggested days are drawn as the crew's path up
// the road, like a train timetable graph. Plain functions and SVG strings, so tests run them in Node.
import { depthStep } from "./next-steps.js";
import { silentAge } from "./decision-text.js";

const DAY = 86400000;
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const M = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WD2 = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
const WD3 = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const wday = (ymd) => new Date(`${ymd}T12:00:00Z`).getUTCDay();
/** "2026-12-24" as "24 Dec". */
export const dm = (ymd) => (ymd ? `${Number(ymd.slice(8, 10))} ${M[Number(ymd.slice(5, 7)) - 1]}` : "–");
/** "2026-12-24" as "Thu 24 Dec". */
export const dayText = (ymd) => (ymd ? `${WD3[wday(ymd)]} ${dm(ymd)}` : "–");
export const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
/** Today's date in Alaska (AKST, UTC−9), as the loggers keep it. */
export const akstDay = (ms = Date.now()) => new Date(ms - 9 * 3600e3).toISOString().slice(0, 10);
/** A chance as the cells print it, to the nearest 5%, never 0 or 100 (51 members cannot rule a day in or out). */
export const pctText = (p) => (p == null ? "–" : p < 0.05 ? "<5" : p > 0.95 ? ">95" : String(Math.round(p * 20) * 5));
const pctWords = (p) => (p == null ? "no forecast" : p < 0.05 ? "under 5%" : p > 0.95 ? "over 95%" : `${Math.round(p * 20) * 5}%`);
const list = (a) => (a.length < 2 ? a.join("") : `${a.slice(0, -1).join(", ")} and ${a.at(-1)}`);

/** South of this latitude a station is a day trip from Fairbanks; north of it, a Brooks Range trip. */
export const SPLIT_LAT = 66.6;
/** A day counts as good when every stop on it has at least this chance of a workable window. */
export const GOOD = 0.6;
/** A battery with a 1 in 10 chance of running flat within this many days makes the trip urgent... */
export const SOON_DAYS = 14;
/** ...and within this many days puts the station on the next trip north or south. */
export const WATCH_DAYS = 45;
/** Sensor checks (worker/decide.js) that a crew can settle on site. */
const FIELD_CHECKS = new Set(["air-flat", "air-spikes", "air-pair", "depth-swing"]);

/**
 * US federal holidays and the two Alaska state holidays, by name (observed dates: a Saturday holiday is
 * kept on the Friday, a Sunday one on the Monday). Crews may not work them; the board marks them.
 */
export function holidayName(ymd) {
  const y = Number(ymd.slice(0, 4));
  const nth = (m, wd, n) => {
    // the n-th weekday wd of month m (n = -1: the last)
    if (n > 0) {
      const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
      return Date.UTC(y, m - 1, 1 + ((wd - first + 7) % 7) + (n - 1) * 7);
    }
    const lastDay = new Date(Date.UTC(y, m, 0));
    return Date.UTC(y, m - 1, lastDay.getUTCDate() - ((lastDay.getUTCDay() - wd + 7) % 7));
  };
  const fixed = (m, d) => {
    const t = Date.UTC(y, m - 1, d);
    const w = new Date(t).getUTCDay();
    return t + (w === 6 ? -DAY : w === 0 ? DAY : 0);
  };
  const H = [
    [fixed(1, 1), "New Year's Day"],
    [nth(1, 1, 3), "Martin Luther King Jr. Day"],
    [nth(2, 1, 3), "Presidents' Day"],
    [nth(3, 1, -1), "Seward's Day (Alaska)"],
    [nth(5, 1, -1), "Memorial Day"],
    [fixed(6, 19), "Juneteenth"],
    [fixed(7, 4), "Independence Day"],
    [nth(9, 1, 1), "Labor Day"],
    [nth(10, 1, 2), "Indigenous Peoples' Day"],
    [fixed(10, 18), "Alaska Day"],
    [fixed(11, 11), "Veterans Day"],
    [nth(11, 4, 4), "Thanksgiving Day"],
    [fixed(12, 25), "Christmas Day"],
    [new Date(Date.UTC(y + 1, 0, 1)).getUTCDay() === 6 ? Date.UTC(y, 11, 31) : null, "New Year's Day (observed)"], // next 1 Jan on a Saturday
  ];
  const t = Date.parse(`${ymd}T00:00:00Z`);
  return H.find(([d]) => d === t)?.[1] ?? null;
}
const offDay = (ymd) => wday(ymd) === 0 || wday(ymd) === 6 || holidayName(ymd) != null;

/**
 * What a station needs from a field crew. Items: power (act when silent or 1 in 10 flat within 14 days;
 * watch within 45 days), field tasks (sensor depths, sensor checks, GPS fix). `before`: be there before
 * this date (today when it is silent already). `trip`: a reason to go; tasks alone are done on the next
 * trip that passes.
 */
export function needsOf(st, d, today, live = null) {
  const items = [];
  const bo = d?.battery_outlook;
  const pr = d?.priority;
  const reasons = pr?.reasons || [];
  const silent = silentAge(live) != null || !!bo?.silent_now || reasons.some((r) => /silent/i.test(r));
  if (silent) {
    const sinceMs = bo?.silent_now?.since ? Date.parse(bo.silent_now.since) : live?.time ? Date.parse(live.time) : NaN;
    const since = Number.isFinite(sinceMs) ? akstDay(sinceMs) : null;
    items.push({ kind: "power", level: "act", short: since ? `silent since ${dm(since)}` : "silent", text: `No data${since ? ` since ${dm(since)}` : ""}. Bring a charged battery and check the data link.`, before: today, bring: "battery", anchor: "power" });
  } else if (!bo?.external_power && bo?.silent?.p10_date && bo.silent.p10_date <= addDays(today, WATCH_DAYS)) {
    const s = bo.silent;
    const soon = s.p10_date <= addDays(today, SOON_DAYS);
    items.push({
      kind: "power",
      level: soon ? "act" : "watch",
      short: `1 in 10 flat by ${dm(s.p10_date)}`,
      text: `Battery: a 1 in 10 chance it runs flat by ${dm(s.p10_date)}${s.median_date ? `, even odds by ${dm(s.median_date)}` : ""}. Bring a charged battery.`,
      before: s.p10_date > today ? s.p10_date : today,
      bring: "battery",
      anchor: "battery-outlook",
    });
  } else if (!bo?.external_power && ["critical", "high"].includes(pr?.level) && reasons.some((r) => /battery/i.test(r))) {
    const r = reasons.find((x) => /battery/i.test(x));
    items.push({ kind: "power", level: "watch", short: "battery low", text: `${r[0].toUpperCase()}${r.slice(1)}. Bring a charged battery.`, before: null, bring: "battery", anchor: "power" });
  }
  const dep = depthStep(d?.sensor_depths)?.step;
  if (dep) items.push({ kind: "sensors", level: "task", short: "check sensors", text: dep.text.replace(/^On the next visit, c/, "C"), before: null, anchor: "depths" });
  for (const c of d?.checks || []) {
    if (c.level !== "warn" || !FIELD_CHECKS.has(c.code) || (dep && c.code === "depth-swing")) continue;
    items.push({ kind: "sensors", level: "task", short: "check sensors", text: c.text, before: null, anchor: "checks" });
  }
  if (st?.position?.status === "proposed")
    items.push({ kind: "position", level: "task", short: "GPS fix", text: "Take a GPS fix at the mast: the map still uses the camera GPS of the field photos.", before: null, bring: "gps", anchor: "position" });
  const before = items.map((i) => i.before).filter(Boolean).sort()[0] || null;
  return {
    items,
    before,
    silent,
    urgent: items.some((i) => i.level === "act"),
    trip: items.some((i) => i.level === "act" || i.level === "watch"),
    level: items.some((i) => i.level === "act") ? "act" : items.some((i) => i.level === "watch") ? "watch" : items.length ? "task" : "none",
  };
}

/** The chance of a workable window at a station on a date, or null beyond its forecast. */
export const pOf = (d, date) => d?.visits?.days?.find((x) => x.date === date)?.p_workable ?? null;

/** A chance rounded as the page prints it (nearest 5%), so "60%" never fails a 60% test. */
const r5 = (p) => (p == null ? null : Math.round(p * 20) / 20);
const isGood = (p) => p != null && r5(p) >= GOOD;

/**
 * Pick days for one group of stops, in road order: the first stop on the start day, every later stop on
 * or after the one before it (the crew drives north), all within `span` calendar days, at most `perDay`
 * stops a day, only on `allowed` days, each before its deadline when the deadline is inside the days
 * given. Within a start day the assignment with the best chance that every window is workable (the
 * product; a shorter trip wins a tie) is kept. mode "first": the earliest start day that is good (every
 * stop at least GOOD); "best": the best product. Either falls back to the best product, marked weak.
 */
export function pickDays(stops, days, { span = 0, mode = "first", perDay = 2, allowed = null } = {}) {
  if (!stops.length || !days.length) return null;
  const ok = (i) => !allowed || allowed.has(days[i]);
  const P = stops.map((s) => days.map((x) => pOf(s.d, x)));
  // index before which each stop must be visited (Infinity: no deadline inside these days)
  const lim = stops.map((s) => {
    const b = s.needs?.before;
    if (!b || b <= days[0]) return Infinity;
    const i = days.findIndex((x) => x >= b);
    return i < 0 ? Infinity : i;
  });
  let first = null;
  let best = null;
  for (let s0 = 0; s0 < days.length; s0++) {
    if (!ok(s0)) continue;
    let here = null;
    const idx = [];
    const rec = (k, from, run) => {
      if (k === stops.length) {
        let logp = 0;
        let pmin = 1;
        for (let j = 0; j < idx.length; j++) {
          const p = P[j][idx[j]];
          if (p == null) return;
          logp += Math.log(Math.max(p, 0.01));
          pmin = Math.min(pmin, r5(p));
        }
        const score = logp - 0.01 * (idx.at(-1) - idx[0]);
        if (!here || score > here.score + 1e-9) here = { score, pmin, idx: [...idx] };
        return;
      }
      const lo = k === 0 ? 0 : from;
      const hi = k === 0 ? 0 : span;
      for (let o = lo; o <= hi; o++) {
        const same = k > 0 && o === from;
        if (same && run >= perDay) continue;
        const i = s0 + o;
        if (i >= days.length || i >= lim[k]) break;
        if (!ok(i)) continue;
        idx.push(i);
        rec(k + 1, o, same ? run + 1 : 1);
        idx.pop();
      }
    };
    rec(0, 0, 0);
    if (!here) continue;
    if (!first && here.pmin >= GOOD) first = here;
    if (!best || here.score > best.score + 1e-9) best = here;
  }
  const out = (mode === "first" ? first : null) || best;
  if (!out) return null;
  return { dates: out.idx.map((i) => days[i]), p: out.idx.map((i, k) => P[k][i]), pmin: out.pmin, weak: out.pmin < GOOD };
}

/**
 * The whole plan: rows in road order (south to north) with needs and daily chances, the days shown, and
 * a suggestion per group (a day trip for the southern stops, up to three work days for the Brooks Range).
 * Suggestions start tomorrow (a crew needs a day to get ready); `workdays` skips weekends and holidays.
 */
export function planTrips(stations, decisions, { today = akstDay(), live = [], workdays = false, days: nDays = 15 } = {}) {
  const L = new Map((live || []).map((l) => [l.id, l]));
  const rows = stations
    .map((st) => {
      const d = decisions?.stations?.[st.id] || null;
      return { st, d, needs: needsOf(st, d, today, L.get(st.id) || null) };
    })
    .sort((a, b) => a.st.lat - b.st.lat);
  const days = [...new Set(rows.flatMap((r) => (r.d?.visits?.days || []).map((x) => x.date)))].filter((x) => x >= today).sort().slice(0, nDays);
  const pickable = days.filter((x) => x > today && !(workdays && offDay(x)));
  const allowed = new Set(pickable);
  const groups = [
    { key: "south", label: "Day trip from Fairbanks", area: "Southern stations", rows: rows.filter((r) => r.st.lat < SPLIT_LAT), span: 0 },
    { key: "north", label: "Brooks Range trip", area: "Brooks Range stations", rows: rows.filter((r) => r.st.lat >= SPLIT_LAT), span: 2 },
  ];
  for (const g of groups) {
    g.trip = g.rows.some((r) => r.needs.trip);
    g.urgent = g.rows.some((r) => r.needs.urgent);
    g.level = g.urgent ? "act" : g.trip ? "watch" : "none";
    const stops = g.trip ? g.rows.filter((r) => r.needs.items.length) : [];
    g.stops = stops.map((r) => r.st.id);
    g.pick = stops.length ? pickDays(stops, days, { span: g.span, mode: g.urgent ? "first" : "best", allowed }) : null;
    // a silent station may not want to wait for a day that suits every stop
    g.sooner = null;
    const quiet = stops.filter((r) => r.needs.silent);
    if (g.pick && quiet.length && quiet.length < stops.length) {
      const alone = pickDays(quiet, days, { span: g.span, mode: "first", allowed });
      if (alone && !alone.weak && alone.dates[0] < g.pick.dates[0])
        g.sooner = { ...alone, ids: quiet.map((r) => r.st.id), others: stops.filter((r) => !r.needs.silent).map((r) => ({ id: r.st.id, p: pOf(r.d, alone.dates[0]) })) };
    }
    // nothing needs a visit: the best days anyway, by the mean chance over the group's stations
    g.anyway = [];
    if (!g.trip)
      g.anyway = pickable
        .map((x) => {
          const ps = g.rows.map((r) => pOf(r.d, x)).filter((p) => p != null);
          return { date: x, p: ps.length ? ps.reduce((a, c) => a + c, 0) / ps.length : -1 };
        })
        .filter((x) => isGood(x.p))
        .sort((a, b) => b.p - a.p)
        .slice(0, 3)
        .sort((a, b) => (a.date < b.date ? -1 : 1));
  }
  return { today, days, pickable, workdays, rows, groups };
}

/** What a group's crew should bring, from the needs of its stops. */
export function bringList(g) {
  const stops = g.rows.filter((r) => g.stops.includes(r.st.id));
  const bat = stops.filter((r) => r.needs.items.some((i) => i.bring === "battery")).map((r) => r.st.id);
  const gps = stops.filter((r) => r.needs.items.some((i) => i.bring === "gps")).map((r) => r.st.id);
  const out = [];
  if (bat.length) out.push(`${bat.length === 1 ? "a charged battery" : `${bat.length} charged batteries`} (${list(bat)})`);
  if (gps.length) out.push(`a GPS receiver for the mast position${gps.length > 1 ? "s" : ""} (${list(gps)})`);
  return out;
}

/** One group's plan in a few plain sentences: the headline (when), why, and a sooner option. */
export function groupText(g) {
  const ids = g.rows.map((r) => r.st.id);
  if (!g.trip) {
    const tasks = g.rows.filter((r) => r.needs.items.length).map((r) => r.st.id);
    return {
      when: "No visit needed",
      why: `Nothing at ${list(ids)} needs a crew in the next ${WATCH_DAYS} days.${tasks.length ? ` Small jobs wait for the next trip that passes (${list(tasks)}).` : ""}`,
      alt: g.anyway.length ? `If a crew goes anyway, the best days are ${list(g.anyway.map((x) => dayText(x.date)))}.` : "",
    };
  }
  const stops = g.rows.filter((r) => g.stops.includes(r.st.id));
  const reasons = [];
  const byUrgency = [...stops].sort((a, b) => Number(b.needs.silent) - Number(a.needs.silent) || String(a.needs.before || "9").localeCompare(String(b.needs.before || "9")));
  for (const r of byUrgency) {
    const p = r.needs.items.find((i) => i.kind === "power");
    if (!p) continue;
    if (r.needs.silent) reasons.push(`${r.st.id} has sent no data${p.short.startsWith("silent since") ? ` ${p.short.replace("silent ", "")}` : ""}`);
    else if (p.short.startsWith("1 in 10")) reasons.push(`${r.st.id}'s battery has a 1 in 10 chance of running flat by ${dm(p.before)}`);
    else reasons.push(`${r.st.id}'s battery is low`);
  }
  const because = reasons.length ? `${reasons.join("; ")}.` : "";
  const why = g.urgent ? (because ? `${because[0].toUpperCase()}${because.slice(1)}` : "") : `No rush${because ? `: ${because}` : "."}`;
  if (!g.pick) return { when: "No day to suggest yet", why: `${why} The 15-day forecast has no day before the deadline${stops.length > 1 ? "s" : ""}; check again tomorrow.`, alt: "" };
  const byDate = new Map();
  stops.forEach((r, k) => byDate.set(g.pick.dates[k], [...(byDate.get(g.pick.dates[k]) || []), `${r.st.id} ${pctWords(g.pick.p[k])}`]));
  const dates = [...byDate.keys()];
  const hol = dates.map((x) => holidayName(x)).filter(Boolean);
  const when = `${dates.length === 1 ? dayText(dates[0]) : `${dayText(dates[0])} to ${dayText(dates.at(-1))}`}${hol.length ? ` (${list([...new Set(hol)])})` : ""}`;
  const what = g.pick.weak
    ? "no day in the forecast is good for every stop; this is the best of them"
    : g.urgent
      ? `the first ${dates.length === 1 ? "day" : "days"} workable at every stop`
      : `the best ${dates.length === 1 ? "day" : "days"} in the forecast`;
  const legs = [...byDate.entries()].map(([dt, l]) => (dates.length === 1 ? l.join(", ") : `${dm(dt)}: ${l.join(", ")}`)).join("; ");
  let alt = "";
  if (g.sooner) {
    const sd = g.sooner.dates[0];
    alt = `Sooner for ${list(g.sooner.ids)} alone: ${dayText(sd)} (${g.sooner.ids.map((id, k) => `${pctWords(g.sooner.p[k])} there`).join(", ")}${g.sooner.others.length ? `; ${g.sooner.others.map((o) => `${o.id} ${pctWords(o.p)}`).join(", ")}` : ""}).`;
  }
  return { when, what: `${what[0].toUpperCase()}${what.slice(1)} (${legs}).`, why, alt };
}

/** The plan in a few sentences (for the board's label and the page summary). */
export function planText(plan) {
  return plan.groups.map((g) => {
    const t = groupText(g);
    return `${g.trip ? g.label : g.area}: ${t.when}. ${t.what ? `${t.what} ` : ""}${t.why}${t.alt ? ` ${t.alt}` : ""}`.replace(/\s+/g, " ").trim();
  });
}

const BINS = [0.2, 0.4, 0.6, 0.8];
const MARK = { act: "▲", watch: "◆", task: "•", none: "" };
/** The need a row's label names: the most urgent one. */
const rowNeed = (r) => r.needs.items.find((i) => i.level === "act") || r.needs.items.find((i) => i.level === "watch") || r.needs.items[0];
const needLabel = (r) => {
  const lv = r.needs.level;
  const need = rowNeed(r);
  return `${MARK[lv] ? `${MARK[lv]} ` : ""}${need ? need.short : "no visit needed"}`;
};
/** Text width without a browser to measure it (Node tests): a generous guess, so labels never overrun. */
const estWidth = (text, px, weight = 400) => [...text].length * px * (weight >= 600 ? 0.64 : 0.58);
const binOf = (p) => (p == null ? "na" : String(BINS.filter((b) => r5(p) >= b - 1e-9).length));

/**
 * The corridor board. Wide: stations in road order as rows (north at the top, Fairbanks at the bottom of
 * the road), days as columns. Narrow (phones): days down the side, stations across (Fairbanks at the
 * left). Each cell: the chance of a workable window. Red line: a battery deadline (be there before it).
 * Outlined cells joined by a path: the suggested days. Dashed: sooner, for a silent station alone.
 */
export function tripBoard(plan, { width = 760, measure = estWidth } = {}) {
  const { days, rows } = plan;
  if (!days.length || !rows.length) return "";
  const cols = width < 560;
  const n = days.length;
  const order = cols ? rows : [...rows].reverse();
  const m = order.length;
  let labW, headH, cw, rh, H;
  if (cols) {
    labW = 62;
    headH = 52;
    rh = 30;
    cw = (width - labW - 2) / m;
    H = headH + n * rh + 4;
  } else {
    // wide enough for the longest row label ("▲ 1 in 10 flat by 29 Dec"), measured in the page's font
    const widest = Math.max(...order.map((r) => Math.max(measure(r.st.id, 13, 700), measure(needLabel(r), 11, 600))));
    labW = Math.round(Math.max(150, Math.min(21 + widest + 12, width * 0.34)));
    headH = 36;
    rh = 42;
    cw = (width - labW - 2) / n;
    H = headH + m * rh + 26;
  }
  // cell k (station in display order), i (day)
  const cell = (k, i) => (cols ? { x: labW + k * cw, y: headH + i * rh, w: cw, h: rh } : { x: labW + i * cw, y: headH + k * rh, w: cw, h: rh });
  const picks = new Map(); // id -> date
  const alts = new Map();
  for (const g of plan.groups) {
    if (g.pick) g.rows.filter((r) => g.stops.includes(r.st.id)).forEach((r, k) => picks.set(r.st.id, g.pick.dates[k]));
    if (g.sooner) g.sooner.ids.forEach((id, k) => alts.set(id, g.sooner.dates[k]));
  }
  const o = [];
  const label = `Field trip plan for the next ${n} days. ${planText(plan).join(" ")}`;
  o.push(`<svg class="tboard${cols ? " tb-cols" : ""}" viewBox="0 0 ${width} ${H}" width="${width}" height="${H}" role="img" aria-label="${esc(label)}">`);
  // day labels
  days.forEach((dt, i) => {
    const hol = holidayName(dt);
    const we = wday(dt) === 0 || wday(dt) === 6;
    const isToday = dt === plan.today;
    const cls = `${we || hol ? " tb-off" : ""}${hol ? " tb-hol" : ""}${isToday ? " tb-today" : ""}`;
    const dd = Number(dt.slice(8, 10));
    const mon = dd === 1 || i === 0 ? ` ${M[Number(dt.slice(5, 7)) - 1]}` : "";
    const tip = `${dayText(dt)}${hol ? `: ${hol}` : ""}${isToday ? " (today in Alaska)" : ""}`;
    if (cols) {
      const c = cell(0, i);
      const cy = c.y + rh / 2;
      o.push(`<g data-tip="${esc(tip)}"><text class="tb-wd${cls}" x="4" y="${(cy + 4).toFixed(1)}">${isToday ? "Today" : `${WD2[wday(dt)]} ${dd}${mon}`}${hol ? " ✱" : ""}</text></g>`);
    } else {
      const c = cell(0, i);
      const cx = c.x + cw / 2;
      o.push(`<g data-tip="${esc(tip)}"><text class="tb-wd${cls}" x="${cx.toFixed(1)}" y="13" text-anchor="middle">${isToday ? "Today" : WD2[wday(dt)]}${hol ? "✱" : ""}</text>`);
      o.push(`<text class="tb-dd${cls}" x="${cx.toFixed(1)}" y="28" text-anchor="middle">${dd}${mon}</text></g>`);
    }
  });
  // the road, with a stop per station
  if (cols) {
    const ry = 44;
    const x1 = cell(m - 1, 0).x + cw / 2;
    o.push(`<text class="tb-fbx" x="${labW - 8}" y="${ry + 4}" text-anchor="end">Fairbanks</text>`);
    o.push(`<line class="tb-road" x1="${labW - 4}" x2="${x1.toFixed(1)}" y1="${ry}" y2="${ry}"/>`);
  } else {
    const rx = 9;
    o.push(`<line class="tb-road" x1="${rx}" x2="${rx}" y1="${(headH + rh / 2).toFixed(1)}" y2="${H - 16}"/>`);
    o.push(`<text class="tb-fbx" x="${rx + 9}" y="${H - 7}">Fairbanks</text>`);
  }
  order.forEach((r, k) => {
    const lv = r.needs.level;
    const need = rowNeed(r);
    if (cols) {
      const c = cell(k, 0);
      const cx = c.x + cw / 2;
      o.push(`<g data-tip="${esc(`${r.st.id}: ${need ? r.needs.items.map((i) => i.text).join(" ") : "no visit needed"}`)}">`);
      o.push(`<text class="tb-id" x="${cx.toFixed(1)}" y="13" text-anchor="middle">${esc(r.st.id)}</text>`);
      o.push(`<text class="tb-need tb-n-${lv}" x="${cx.toFixed(1)}" y="29" text-anchor="middle">${MARK[lv]}${lv === "act" ? " act" : lv === "watch" ? " watch" : ""}</text></g>`);
      o.push(`<circle class="tb-stop tb-s-${lv}" cx="${cx.toFixed(1)}" cy="44" r="4.5"/>`);
    } else {
      const c = cell(k, 0);
      const cy = c.y + rh / 2;
      o.push(`<circle class="tb-stop tb-s-${lv}" cx="9" cy="${cy.toFixed(1)}" r="5"/>`);
      o.push(`<g data-tip="${esc(`${r.st.id}: ${need ? r.needs.items.map((i) => i.text).join(" ") : "no visit needed"}`)}"><rect class="tb-hit" x="16" y="${c.y}" width="${labW - 18}" height="${rh}"/>`);
      o.push(`<text class="tb-id" x="21" y="${(cy - 3).toFixed(1)}">${esc(r.st.id)}</text>`);
      o.push(`<text class="tb-need tb-n-${lv}" x="21" y="${(cy + 12).toFixed(1)}">${esc(needLabel(r))}</text></g>`);
    }
    days.forEach((dt, i) => {
      const p = pOf(r.d, dt);
      const c = cell(k, i);
      const day = r.d?.visits?.days?.find((v) => v.date === dt);
      const tip = day
        ? `${r.st.id}, ${dayText(dt)}: ${pctWords(p)} chance the work window (${day.window_akst.join("–")} AKST) is workable; coldest wind chill about ${Math.round(day.wind_chill.p50)} °C, gusts about ${day.gust_kmh_p50} km/h`
        : `${r.st.id}, ${dayText(dt)}: no forecast`;
      o.push(`<g data-tip="${esc(tip.replace(/-(\d)/g, "−$1"))}"><rect class="tb-c tb-b${binOf(p)}" x="${(c.x + 1).toFixed(1)}" y="${(c.y + 2).toFixed(1)}" width="${(c.w - 2).toFixed(1)}" height="${(c.h - 4).toFixed(1)}" rx="3"/>`);
      if (c.w >= 17) o.push(`<text class="tb-p tb-t${binOf(p)}" x="${(c.x + c.w / 2).toFixed(1)}" y="${(c.y + c.h / 2 + 4).toFixed(1)}" text-anchor="middle">${pctText(p)}</text>`);
      o.push(`</g>`);
    });
    // deadline: be there before this line
    const b = r.needs.before;
    if (b && b > plan.today) {
      const i = days.indexOf(b);
      if (i >= 0) {
        const c = cell(k, i);
        if (cols) o.push(`<line class="tb-dead" x1="${c.x.toFixed(1)}" x2="${(c.x + c.w).toFixed(1)}" y1="${c.y.toFixed(1)}" y2="${c.y.toFixed(1)}"/>`);
        else o.push(`<line class="tb-dead" x1="${c.x.toFixed(1)}" x2="${c.x.toFixed(1)}" y1="${(c.y + 1).toFixed(1)}" y2="${(c.y + c.h - 1).toFixed(1)}"/>`);
      }
    }
  });
  // sooner option (dashed), the suggested days and the crew's path up the road, in time order
  order.forEach((r, k) => {
    const dt = alts.get(r.st.id);
    const i = dt ? days.indexOf(dt) : -1;
    if (i < 0) return;
    const c = cell(k, i);
    o.push(`<rect class="tb-alt" x="${(c.x + 0.5).toFixed(1)}" y="${(c.y + 1).toFixed(1)}" width="${(c.w - 1).toFixed(1)}" height="${(c.h - 2).toFixed(1)}" rx="4"/>`);
  });
  for (const g of plan.groups) {
    if (!g.pick) continue;
    const pts = [];
    order.forEach((r, k) => {
      const dt = g.stops.includes(r.st.id) ? picks.get(r.st.id) : null;
      const i = dt ? days.indexOf(dt) : -1;
      if (i >= 0) pts.push({ i, lat: r.st.lat, c: cell(k, i) });
    });
    pts.sort((a, b) => a.i - b.i || a.lat - b.lat);
    // the crew's path runs in the gaps between cells, like a metro line, so it never crosses a number:
    // along the day's edge to the next stop that day, and round the corner to a later day
    if (pts.length >= 2) {
      const anchor = (c) => (cols ? [c.x + c.w / 2, c.y] : [c.x, c.y + c.h / 2]);
      const line = [anchor(pts[0].c)];
      for (let j = 1; j < pts.length; j++) {
        const a = pts[j - 1];
        const b = pts[j];
        const [bx, by] = anchor(b.c);
        if (b.i !== a.i) {
          if (cols) line.push([a.c.x + a.c.w, a.c.y], [a.c.x + a.c.w, by]);
          else line.push([a.c.x, a.c.y], [bx, a.c.y]);
        }
        line.push([bx, by]);
      }
      const pts2 = line.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
      o.push(`<polyline class="tb-route-halo" points="${pts2}"/><polyline class="tb-route" points="${pts2}"/>`);
    }
    for (const p of pts) o.push(`<rect class="tb-pick" x="${(p.c.x + 1).toFixed(1)}" y="${(p.c.y + 2).toFixed(1)}" width="${(p.c.w - 2).toFixed(1)}" height="${(p.c.h - 4).toFixed(1)}" rx="3"/>`);
  }
  o.push(`</svg>`);
  return o.join("");
}

/** Legend for the board, as HTML (the board itself is described by its label and the table). */
export function boardLegend() {
  const bins = [["0", "under 20%"], ["1", "20–40%"], ["2", "40–60%"], ["3", "60–80%"], ["4", "80% or more"]];
  return `<div class="tb-legend" aria-hidden="true"><span class="tb-lh">Chance the work window is workable:</span>${bins.map(([b, t]) => `<span class="tb-k"><i class="tb-sw tb-b${b}"></i>${t}</span>`).join("")}<span class="tb-k"><i class="tb-sw tb-pickk"></i>suggested day</span><span class="tb-k"><i class="tb-sw tb-altk"></i>sooner, for a silent station alone</span><span class="tb-k"><i class="tb-sw tb-deadk"></i>battery deadline: 1 in 10 chance it is flat from that day</span><span class="tb-k">✱ holiday</span></div>`;
}

/** The board as a table: one row per day, one column per station (road order), for screen readers and print. */
export function boardTable(plan) {
  const { days, rows } = plan;
  const picks = new Map();
  for (const g of plan.groups) if (g.pick) g.rows.filter((r) => g.stops.includes(r.st.id)).forEach((r, k) => picks.set(r.st.id, g.pick.dates[k]));
  const head = rows.map((r) => `<th scope="col">${esc(r.st.id)}</th>`).join("");
  const body = days
    .map((dt) => {
      const hol = holidayName(dt);
      const cells = rows
        .map((r) => {
          const p = pOf(r.d, dt);
          const pick = picks.get(r.st.id) === dt;
          const dead = r.needs.before && r.needs.before > plan.today && r.needs.before === dt;
          return `<td class="${pick ? "tb-tpick" : ""}">${pick ? "<b>✓ " : ""}${esc(pctWords(p))}${pick ? "</b>" : ""}${dead ? ` <span class="tb-tdead">(battery deadline)</span>` : ""}</td>`;
        })
        .join("");
      return `<tr><th scope="row">${esc(dayText(dt))}${dt === plan.today ? " (today)" : ""}${hol ? ` <span class="muted">${esc(hol)}</span>` : ""}</th>${cells}</tr>`;
    })
    .join("");
  return `<table class="tb-table"><caption>Chance the work window is workable, by day and station (south to north). ✓ marks a suggested day.</caption><thead><tr><th scope="col">Day</th>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

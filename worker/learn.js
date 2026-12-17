// Active learning for the station network, run every hour by scripts/build-static-data.mjs.
//
// 1. Forecast verification. Every soil outlook the decision tools issue is archived, then scored
//    once the days it covered have been measured: error by lead time, how often the 80% range held
//    the measured value, and the same for persistence ("tomorrow = today"). Where the ranges proved
//    too narrow or too wide, the next outlooks are widened or narrowed to match (calibration).
// 2. A fault model. Unusual readings anywhere in the record (jumps, spikes, flat lines, departures
//    from the learned soil model, the two air sensors disagreeing) become events. A logistic model
//    gives each the chance that it is a sensor fault rather than a real ground signal. It starts from
//    expert rules (the prior) and is updated by every answer an expert gives (Bayesian, MAP).
//    Confirmed faults are left out of the soil models' training data.
// 3. Active learning. The events the model is least sure about, weighted by how much data they touch
//    and how recent they are, become questions for an expert. Answers come back as GitHub issues
//    from repository members and are read at the next hourly run.
//
// Plain JavaScript with no dependencies, tested in tests/learn.test.js.
import { solve, ewma, TAUS, modelStep, quantile } from "./decide.js";

const HOUR = 3_600_000;
const DAY = 86_400_000;
const finite = (v) => v != null && Number.isFinite(v);
const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : null);
const r2 = (v, d = 2) => (finite(v) ? Math.round(v * 10 ** d) / 10 ** d : null);
const ymd = (ms) => new Date(ms).toISOString().slice(0, 10);
const akstHour = (ms) => new Date(ms - 9 * HOUR).toISOString().slice(0, 13); // "2026-12-14T06" (AKST)
const akstDay = (ms) => new Date(ms - 9 * HOUR).toISOString().slice(0, 10);
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "14 Dec 06:00 AKST" */
export const akstText = (ms) => {
  const d = new Date(ms - 9 * HOUR);
  return `${d.getUTCDate()} ${MON[d.getUTCMonth()]} ${String(d.getUTCHours()).padStart(2, "0")}:00 AKST`;
};
const signed = (v, d = 1) => `${v < 0 ? "−" : "+"}${Math.abs(v).toFixed(d)}`;

export const LABEL_PREFIX = "[QC label]";
export const TRUSTED = ["OWNER", "MEMBER", "COLLABORATOR"];

// =================================================================== 1. forecast verification
const KEEP_DAYS = 120;

/** An empty archive. */
export const newArchive = (today) => ({ version: 1, started: today, forecasts: [] });

/**
 * Add this run's outlooks to the archive: one per station, depth and start day (`from`, the last
 * day with a measured daily mean). The first outlook issued from a start day is kept, so that every
 * archived outlook was made before the days it covers had been measured.
 */
export function archiveForecasts(archive, stationId, soil, issuedIso) {
  const a = archive || newArchive(issuedIso.slice(0, 10));
  for (const s of soil || []) {
    const f = s.forecast;
    if (!f?.days?.length) continue;
    if (a.forecasts.some((x) => x.station === stationId && x.depth_cm === s.depth_cm && x.from === f.from)) continue;
    a.forecasts.push({
      station: stationId,
      depth_cm: s.depth_cm,
      issued: issuedIso,
      from: f.from,
      method: f.method.startsWith("persistence") ? "persistence" : "learned",
      zero_curtain: !!s.zero_curtain,
      last_obs_c: r2(f.last_obs_c, 3),
      spread_scale: f.spread_scale ?? 1,
      days: f.days.map((d) => [d.date, d.p10, d.p50, d.p90]),
    });
  }
  const oldest = ymd(Date.parse(issuedIso) - KEEP_DAYS * DAY);
  a.forecasts = a.forecasts.filter((x) => x.from >= oldest);
  return a;
}

/**
 * Score the archived outlooks of one station against its measured daily means.
 * @param {object} archive
 * @param {string} stationId
 * @param {{dates:string[], soil:Object<string, number[]>}} series  dailySeries of the station
 * @returns {{depths: object[], all: object, pairs: object[]}}
 */
export function verifyForecasts(archive, stationId, series) {
  const at = new Map((series?.dates || []).map((d, i) => [d, i]));
  const pairs = [];
  for (const f of archive?.forecasts || []) {
    if (f.station !== stationId) continue;
    const S = series?.soil?.[f.depth_cm];
    if (!S) continue;
    const t0 = Date.parse(f.from + "T00:00:00Z");
    for (const [date, p10, p50, p90] of f.days) {
      const i = at.get(date);
      if (i == null || !finite(S[i]) || !finite(p50)) continue;
      const obs = S[i];
      pairs.push({
        depth_cm: f.depth_cm,
        from: f.from,
        date,
        lead: Math.round((Date.parse(date + "T00:00:00Z") - t0) / DAY),
        method: f.method,
        zero_curtain: f.zero_curtain,
        err: p50 - obs,
        per: finite(f.last_obs_c) ? f.last_obs_c - obs : null,
        inside: obs >= p10 - 1e-9 && obs <= p90 + 1e-9,
        // how far outside the median the value fell, in half-widths of the 80% range
        r: Math.abs(obs - p50) / Math.max((p90 - p10) / 2, 0.05),
      });
    }
  }
  const summary = (ps) => {
    const byLead = [];
    for (let L = 1; L <= 14; L++) {
      const q = ps.filter((p) => p.lead === L);
      if (!q.length) continue;
      const mae = mean(q.map((p) => Math.abs(p.err)));
      const perQ = q.filter((p) => finite(p.per));
      const per = perQ.length ? mean(perQ.map((p) => Math.abs(p.per))) : null;
      byLead.push({
        lead_days: L,
        n: q.length,
        mae_c: r2(mae, 3),
        bias_c: r2(mean(q.map((p) => p.err)), 3),
        coverage80: r2(q.filter((p) => p.inside).length / q.length, 2),
        persistence_mae_c: r2(per, 3),
        skill: per != null && per > 0.02 ? r2(1 - mae / per, 2) : null,
      });
    }
    return {
      n_scored: ps.length,
      n_outlooks: new Set(ps.map((p) => `${p.depth_cm}/${p.from}`)).size,
      mae_c: r2(mean(ps.map((p) => Math.abs(p.err))), 3),
      coverage80: ps.length ? r2(ps.filter((p) => p.inside).length / ps.length, 2) : null,
      by_lead: byLead,
      calibration: calibrationScale(ps),
    };
  };
  const depths = [...new Set(pairs.map((p) => p.depth_cm))].sort((a, b) => a - b).map((d) => ({ depth_cm: d, ...summary(pairs.filter((p) => p.depth_cm === d)) }));
  const issued = (archive?.forecasts || []).filter((f) => f.station === stationId);
  return {
    archived: issued.length,
    first_from: issued.length ? issued.map((f) => f.from).sort()[0] : null,
    depths,
    all: summary(pairs),
  };
}

/**
 * The factor that makes the 80% ranges hold 80% of measured values: the 80th percentile of how far
 * the measurements fell from the median, in half-widths of the range. Zero-curtain outlooks are left
 * out (their ranges say nothing). Shrunk towards 1 while there are few scores, and kept within
 * 0.7 to 3. Below 20 scores the outlooks are left as the model made them.
 */
export function calibrationScale(pairs, { minPairs = 20, prior = 30 } = {}) {
  const r = pairs.filter((p) => !p.zero_curtain && finite(p.r)).map((p) => p.r).sort((a, b) => a - b);
  if (r.length < minPairs) return { scale: 1, n: r.length, raw: null, applied: false };
  const raw = quantile(r, 0.8);
  const w = r.length / (r.length + prior);
  const scale = Math.min(3, Math.max(0.7, 1 + w * (raw - 1)));
  return { scale: r2(scale, 2), n: r.length, raw: r2(raw, 2), applied: Math.abs(scale - 1) >= 0.05 };
}

// =================================================================== 2. events in the record
/** Feature names of the fault model, in order, with a plain description for the site. */
export const FEATURES = [
  { key: "bias", text: "baseline" },
  { key: "spike", text: "came back within 3 hours (a spike)" },
  { key: "isolated", text: "no other sensor at the station changed with it" },
  { key: "size", text: "size of the change (log scale)" },
  { key: "near0", text: "within 0.5 °C of 0 °C (soil water freezing or thawing)" },
  { key: "lowbatt", text: "battery under 12.0 V at the time" },
  { key: "settling", text: "in the first 3 days after the sensor started" },
  { key: "deep", text: "depth below the surface (per 50 cm)" },
  { key: "flat", text: "a flat line (value repeated exactly)" },
  { key: "departure", text: "a departure from the learned soil model" },
  { key: "airpair", text: "the two air sensors disagreed" },
];
/** Expert rules as prior weights (logit of the chance of a sensor fault). */
export const PRIOR = { bias: -0.5, spike: 1.5, isolated: 1.5, size: 0.8, near0: -1.0, lowbatt: 1.2, settling: 0.8, deep: 0.6, flat: 0.6, departure: -0.4, airpair: 0.5 };
export const PRIOR_SD = 1.0; // how far answers may move a weight away from the rule, per unit of evidence

const keyLabel = (key) => (key === "air" ? "air" : key === "air2" ? "second air sensor" : key.replace(/^soil_(\d+)$/, "soil $1 cm"));
const depthOf = (key) => (/^soil_(\d+)$/.test(key) ? Number(key.slice(5)) : null);

/** Battery voltage nearest to a time (within 2 h), or null. */
function voltsAt(battery, ms) {
  if (!battery?.t?.length) return null;
  let lo = 0;
  let hi = battery.t.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (battery.t[mid] < ms) lo = mid;
    else hi = mid;
  }
  const i = Math.abs(battery.t[lo] - ms) < Math.abs(battery.t[hi] - ms) ? lo : hi;
  return Math.abs(battery.t[i] - ms) <= 2 * HOUR && finite(battery.volts[i]) ? battery.volts[i] : null;
}

const median = (a) => quantile([...a].sort((x, y) => x - y), 0.5);
const sdOf = (a) => {
  const m = mean(a);
  return a.length > 1 ? Math.sqrt(a.reduce((t, x) => t + (x - m) ** 2, 0) / (a.length - 1)) : null;
};
/** Standard deviation from the median absolute deviation (robust to the faults it should find). */
const robustSd = (a) => {
  if (a.length < 3) return null;
  const m = median(a);
  return 1.4826 * median(a.map((x) => Math.abs(x - m)));
};

/**
 * How each soil sensor follows the air, learned from its own record. Its hour-to-hour change is
 * fitted as b0 x (the air's change this hour) + b1 x (the air's change the hour before), by least
 * squares over every hour after its first 3 days (changes over 5 °C left out as likely faults).
 * coupling = b0 + b1: the share of an air change the sensor feels within two hours (near 1 at a bare
 * surface, near 0 deep down or under snow). swing = the standard deviation of its hourly changes over the air's. noise_c
 * = the robust spread of what the air does not explain: the sensor's normal hour-to-hour noise.
 * @returns {Record<string, {n:number, b0:number, b1:number, coupling:number|null, swing:number|null, noise_c:number|null}>}
 */
export function airCoupling(record) {
  const H = record?.hourly;
  const air = H?.values?.air;
  if (!air) return {};
  const d1 = (arr, i) => (i > 0 && finite(arr[i]) && finite(arr[i - 1]) ? arr[i] - arr[i - 1] : null);
  const out = {};
  for (const key of Object.keys(H.values).filter((k) => /^soil_\d+$/.test(k))) {
    const v = H.values[key];
    const first = v.findIndex(finite);
    if (first < 0) continue;
    const rows = [];
    for (let i = Math.max(2, first + 72); i < v.length; i++) {
      const ds = d1(v, i);
      const a0 = d1(air, i);
      const a1 = d1(air, i - 1);
      if (ds == null || a0 == null || a1 == null || Math.abs(ds) > 5 || Math.abs(a0) > 10 || Math.abs(a1) > 10) continue;
      rows.push([ds, a0, a1]);
    }
    if (rows.length < 72) {
      out[key] = { n: rows.length, b0: 0, b1: 0, coupling: null, swing: null, noise_c: null };
      continue;
    }
    let s11 = 0, s12 = 0, s22 = 0, t1 = 0, t2 = 0;
    for (const [ds, a0, a1] of rows) {
      s11 += a0 * a0;
      s12 += a0 * a1;
      s22 += a1 * a1;
      t1 += a0 * ds;
      t2 += a1 * ds;
    }
    const det = s11 * s22 - s12 * s12;
    const b0 = det > 1e-9 ? (t1 * s22 - t2 * s12) / det : 0;
    const b1 = det > 1e-9 ? (t2 * s11 - t1 * s12) / det : 0;
    const sa = sdOf(rows.map((r) => r[1]));
    out[key] = {
      n: rows.length,
      b0: r2(b0, 3),
      b1: r2(b1, 3),
      coupling: r2(b0 + b1, 3),
      swing: sa > 0 ? r2(sdOf(rows.map((r) => r[0])) / sa, 3) : null,
      noise_c: r2(robustSd(rows.map(([ds, a0, a1]) => ds - b0 * a0 - b1 * a1)), 3),
    };
  }
  return out;
}

/** A sensor follows the air like a bare surface when it feels half of an air change or swings half as much. */
const surfaceLike = (c) => c != null && ((c.coupling ?? 0) >= 0.5 || (c.swing ?? 0) >= 0.5);

/**
 * What each soil sensor's learned behaviour says about where it sits: a sensor below the surface
 * that follows the air like a surface sensor, or one that swings far more than a shallower one
 * (labels possibly swapped). For the station report and the log.
 */
export function sensorBehaviour(coupling) {
  const keys = Object.keys(coupling || {}).sort((a, b) => depthOf(a) - depthOf(b));
  const out = keys.map((key) => {
    const c = coupling[key];
    return { key, depth_cm: depthOf(key), n_hours: c.n, coupling: c.coupling, swing: c.swing, noise_c: c.noise_c, surface_like: surfaceLike(c), damped: false, notes: [] };
  });
  for (const s of out) {
    if (s.surface_like && s.depth_cm > 0)
      s.notes.push(`Follows the air like a surface sensor (hourly swings ${s.swing?.toFixed(2)} of the air's; ${Math.round(100 * Math.max(0, s.coupling ?? 0))}% of an air change felt within 2 hours). A sensor buried at ${s.depth_cm} cm should be damped: its depth, or whether it is exposed, needs checking.`);
    if (s.depth_cm === 0 && s.coupling != null && s.coupling < 0.05 && s.n_hours >= 720) {
      s.damped = true;
      s.notes.push(`Barely follows the air for a sensor at 0 cm (${Math.round(100 * Math.max(0, s.coupling))}% of an air change within 2 hours over the whole record). Snow, moss or litter over it would do this; so would a sensor buried deeper than labelled.`);
    }
    for (const t of out) {
      if (t.depth_cm >= s.depth_cm || s.swing == null || t.swing == null) continue;
      if (s.swing >= 0.1 && s.swing >= 2 * t.swing)
        s.notes.push(`Swings ${(s.swing / Math.max(t.swing, 0.01)).toFixed(0)} times more than the sensor labelled ${t.depth_cm} cm above it: the two labels may be swapped.`);
    }
  }
  return out;
}

/**
 * Find unusual readings in the whole hourly record: hour-to-hour soil jumps that the sensor's
 * learned response to the air (airCoupling) does not explain, by more than 1 °C (3 °C at the
 * surface or for a sensor that behaves like one) or 5 times its normal noise; flat lines (a value
 * repeated exactly for 6 hours in the air, 48 hours in the soil; not within 0.5 °C of 0 °C, where
 * the zero curtain holds soil still) and hours when the two air sensors' changes differ by more
 * than 3 °C. Flagged hours closer than 3 hours together form one event.
 * @returns {object[]} events with id, key, type, start/end (ms), hours, text and features
 */
export function detectEvents(stationId, record, coupling = airCoupling(record)) {
  const H = record?.hourly;
  if (!H) return [];
  const t0 = Date.parse(H.start);
  const n = H.values.air?.length || 0;
  const tm = (i) => t0 + i * H.step_ms;
  const keys = Object.keys(H.values).filter((k) => k === "air" || /^soil_\d+$/.test(k));
  const firstData = Object.fromEntries(keys.map((k) => [k, H.values[k].findIndex(finite)]));
  const d1 = (arr, i) => (i > 0 && finite(arr[i]) && finite(arr[i - 1]) ? arr[i] - arr[i - 1] : null);
  const events = [];
  const groups = (flags) => {
    const out = [];
    for (const i of flags) {
      const g = out.at(-1);
      if (g && i - g.end <= 3) g.end = i;
      else out.push({ start: i, end: i });
    }
    return out;
  };
  const others = (key) => keys.filter((k) => k !== key);
  // did another sensor move the same way by at least 30% of the change within an hour? The air
  // counts only for sensors that follow it (the 0 cm sensor, or a coupling of 0.2 or more): it
  // cannot move well-buried soil that fast.
  const followsAir = (key) => key === "soil_0" || (coupling[key]?.coupling ?? 0) >= 0.2;
  const neighbours = (key) => others(key).filter((k) => k !== "air" || followsAir(key));
  const sharedMove = (key, i, delta) =>
    neighbours(key).some((k) => {
      for (const j of [i - 1, i, i + 1]) {
        const d = d1(H.values[k], j);
        if (d != null && Math.sign(d) === Math.sign(delta) && Math.abs(d) >= 0.3 * Math.abs(delta)) return true;
      }
      return false;
    });
  const base = (key, type, g, extra) => {
    const depth = depthOf(key);
    const v = H.values[key];
    const val = finite(v[g.end]) ? v[g.end] : v[g.start];
    const volts = voltsAt(record.battery, tm(g.start));
    const f = {
      bias: 1,
      spike: 0,
      isolated: 0,
      size: 0,
      near0: finite(val) && Math.abs(val) <= 0.5 ? 1 : 0,
      lowbatt: volts != null && volts < 12.0 ? 1 : 0,
      settling: firstData[key] >= 0 && g.start - firstData[key] < 72 ? 1 : 0,
      deep: depth != null ? depth / 50 : 0,
      flat: 0,
      departure: 0,
      airpair: 0,
      ...extra.f,
    };
    return {
      id: `${stationId}/${key}/${akstHour(tm(g.start))}`,
      station: stationId,
      key,
      depth_cm: depth,
      type,
      start: tm(g.start),
      end: tm(g.end),
      hours: g.end - g.start + 1,
      value_c: r2(val, 2),
      volts: volts == null ? null : r2(volts, 2),
      text: extra.text,
      f,
    };
  };

  for (const key of keys) {
    const v = H.values[key];
    const depth = depthOf(key);
    if (key !== "air") {
      // ---- jumps and spikes: the part of each hourly change that the learned air response does not explain
      const C = coupling[key] || {};
      const b0 = C.coupling == null ? 0 : C.b0;
      const b1 = C.coupling == null ? 0 : C.b1;
      const coupled = (C.coupling ?? 0) >= 0.2;
      const floor = depth === 0 || surfaceLike(C) ? 3 : 1;
      const thr = Math.max(floor, 5 * (C.noise_c ?? 0));
      const resid = (i) => {
        const ds = d1(v, i);
        if (ds == null) return null;
        const a0 = d1(H.values.air, i);
        const a1 = d1(H.values.air, i - 1);
        if (coupled) return ds - (a0 ?? 0) * b0 - (a1 ?? 0) * b1;
        if (depth === 0 && a0 != null && Math.sign(a0) === Math.sign(ds) && Math.abs(a0) >= Math.abs(ds) * 0.5) return 0;
        return ds;
      };
      const flags = [];
      for (let i = 1; i < n; i++) {
        const r = resid(i);
        if (r != null && Math.abs(r) > thr) flags.push(i);
      }
      for (const g of groups(flags)) {
        // the size is the largest change in the group, the direction that of its first change
        let size = 0;
        let unexplained = 0;
        for (let i = g.start; i <= g.end; i++) {
          const ds = d1(v, i);
          if (ds != null) size = Math.max(size, Math.abs(ds));
          const r = resid(i);
          if (r != null) unexplained = Math.max(unexplained, Math.abs(r));
        }
        const big = Math.sign(d1(v, g.start)) * size;
        // a spike: within 3 hours the change (net of the air response, for a sensor that follows
        // the air) comes back to within 30% of its size
        const tol = 0.3 * (coupled ? unexplained : size);
        let back = null;
        let net = 0;
        for (let i = g.start; i <= Math.min(n - 1, g.end + 3); i++) {
          const r = coupled ? resid(i) : d1(v, i);
          if (r == null) break;
          net += r;
          if (i >= g.end && Math.abs(net) <= tol) {
            back = i;
            break;
          }
        }
        const isolated = !sharedMove(key, g.start, big);
        const spike = back != null;
        const airPart = coupled && size - unexplained >= 0.1 ? `, ${unexplained.toFixed(1)} °C more than its learned response to the air` : "";
        const text =
          `${keyLabel(key)[0].toUpperCase()}${keyLabel(key).slice(1)} ${big > 0 ? "rose" : "fell"} ${Math.abs(big).toFixed(1)} °C in one hour at ${akstText(tm(g.start))}${airPart}` +
          `${spike ? ` and came back within ${Math.max(1, back - g.end)} hour${back - g.end > 1 ? "s" : ""}` : ""}; ` +
          `${isolated ? "no other sensor at the station moved with it" : "another sensor moved the same way"}.`;
        events.push(base(key, spike ? "spike" : "jump", g, { text, f: { spike: spike ? 1 : 0, isolated: isolated ? 1 : 0, size: Math.min(3, Math.max(0, Math.log2(unexplained / thr))) } }));
      }
    }
    // ---- flat lines
    const minRun = key === "air" ? 6 : 48;
    let runStart = null;
    const closeRun = (endIdx) => {
      if (runStart == null) return;
      const len = endIdx - runStart + 1;
      const val = v[runStart];
      if (len >= minRun && !(key !== "air" && Math.abs(val) <= 0.5)) {
        const g = { start: runStart, end: endIdx };
        // other sensors kept changing: the logger was running, so this sensor (or its channel) stuck
        const othersMoved = others(key).some((k) => {
          const w = H.values[k].slice(runStart, endIdx + 1).filter(finite);
          return w.length > 3 && Math.max(...w) - Math.min(...w) > 0.05;
        });
        const text = `${keyLabel(key)[0].toUpperCase()}${keyLabel(key).slice(1)} repeated exactly ${val.toFixed(2)} °C for ${len} hours from ${akstText(tm(runStart))}; ${othersMoved ? "the other sensors kept changing" : "the other sensors were also still"}.`;
        events.push(base(key, "flat", g, { text, f: { flat: 1, isolated: othersMoved ? 1 : 0, size: Math.min(3, Math.max(0, Math.log2(len / minRun))) } }));
      }
      runStart = null;
    };
    for (let i = 1; i < n; i++) {
      const same = finite(v[i]) && finite(v[i - 1]) && Math.abs(v[i] - v[i - 1]) <= 0.001;
      if (same && runStart == null) runStart = i - 1;
      if (!same) closeRun(i - 1);
    }
    closeRun(n - 1);
  }

  // ---- the two air sensors
  const a2 = H.values.air2;
  if (a2) {
    const flags = [];
    for (let i = 1; i < n; i++) {
      const a = d1(H.values.air, i);
      const b = d1(a2, i);
      if (a != null && b != null && Math.abs(a - b) > 3) flags.push(i);
    }
    for (const g of groups(flags)) {
      let worst = 0;
      for (let i = g.start; i <= g.end; i++) {
        const a = d1(H.values.air, i);
        const b = d1(a2, i);
        if (a != null && b != null && Math.abs(a - b) > Math.abs(worst)) worst = a - b;
      }
      const text = `The two air sensors' hour-to-hour changes differed by ${Math.abs(worst).toFixed(1)} °C at ${akstText(tm(g.start))}${g.end > g.start ? ` (${g.end - g.start + 1} hours)` : ""}.`;
      events.push(base("air", "airpair", g, { text, f: { airpair: 1, isolated: 1, size: Math.min(3, Math.max(0, Math.log2(Math.abs(worst) / 3))) } }));
    }
  }
  return events.sort((a, b) => a.start - b.start);
}

/**
 * Days on which a soil sensor left its learned behaviour: the one-day-ahead error of the model was
 * more than 6 of its standard errors. Only for sensors whose model beat persistence, and only in the
 * latest 30 days, which the model (weighted towards recent days) describes best.
 */
export function detectDepartures(stationId, series, models, { days = 30, z: zMax = 6 } = {}) {
  if (!series) return [];
  const out = [];
  const E = TAUS.map((tau) => ewma(series.air, tau));
  for (const d of series.depths) {
    const m = models?.[d];
    if (!m?.ok || m.beats_persistence === false) continue;
    const S = series.soil[d];
    const sd = Math.max(m.sigma_c, 0.02);
    for (let t = Math.max(8, series.dates.length - days); t < series.dates.length; t++) {
      if (!finite(S[t]) || !finite(S[t - 1]) || !finite(series.air[t]) || E.some((e) => !finite(e[t]))) continue;
      const z = (S[t] - modelStep(m, E.map((e) => e[t]), S[t - 1])) / sd;
      if (Math.abs(z) <= zMax) continue;
      const start = Date.parse(series.dates[t] + "T00:00:00-09:00");
      out.push({
        id: `${stationId}/soil_${d}/${series.dates[t]}T00`,
        station: stationId,
        key: `soil_${d}`,
        depth_cm: d,
        type: "departure",
        start,
        end: start + 23 * HOUR,
        hours: 24,
        value_c: r2(S[t], 2),
        volts: null,
        text: `Soil ${d} cm averaged ${S[t].toFixed(1)} °C on ${Number(series.dates[t].slice(8))} ${MON[Number(series.dates[t].slice(5, 7)) - 1]}, ${Math.abs(z).toFixed(0)} standard errors ${z > 0 ? "warmer" : "colder"} than its learned response to the air predicted.`,
        f: { bias: 1, spike: 0, isolated: 0, size: Math.min(3, Math.log2(Math.abs(z) / zMax) + 0.5), near0: Math.abs(S[t]) <= 0.5 ? 1 : 0, lowbatt: 0, settling: t < 10 ? 1 : 0, deep: d / 50, flat: 0, departure: 1, airpair: 0 },
      });
    }
  }
  return out;
}

// =================================================================== 3. the fault model
const vec = (f) => FEATURES.map((F) => f[F.key] ?? 0);
const priorVec = () => FEATURES.map((F) => PRIOR[F.key] ?? 0);
const sigmoid = (z) => 1 / (1 + Math.exp(-z));
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);

/**
 * Bayesian logistic regression, MAP by Newton's method, with the expert rules as a Gaussian prior
 * on the weights. With no answers the weights are the rules.
 * @param {{x:number[], y:0|1}[]} data
 */
export function fitFaultModel(data, { prior = priorVec(), sd = PRIOR_SD, iters = 25 } = {}) {
  let w = [...prior];
  const k = w.length;
  const tau2 = sd * sd;
  for (let it = 0; it < iters && data.length; it++) {
    const g = w.map((wj, j) => (wj - prior[j]) / tau2);
    const Hm = Array.from({ length: k }, (_, i) => Array.from({ length: k }, (_, j) => (i === j ? 1 / tau2 : 0)));
    for (const { x, y } of data) {
      const p = sigmoid(dot(w, x));
      for (let i = 0; i < k; i++) {
        g[i] += (p - y) * x[i];
        for (let j = 0; j < k; j++) Hm[i][j] += p * (1 - p) * x[i] * x[j];
      }
    }
    const step = solve(Hm, g);
    w = w.map((wj, j) => wj - step[j]);
    if (Math.max(...step.map(Math.abs)) < 1e-6) break;
  }
  return w;
}
export const faultChance = (w, f) => sigmoid(dot(w, vec(f)));
const entropy = (p) => (p <= 0 || p >= 1 ? 0 : -(p * Math.log2(p) + (1 - p) * Math.log2(1 - p)));

/** Leave-one-out accuracy of the updated model, and of the rules alone, on the answered events. */
export function answerAccuracy(data) {
  if (!data.length) return { n: 0, rules: null, learned: null };
  const prior = priorVec();
  let rules = 0;
  let learned = 0;
  data.forEach((d, i) => {
    rules += (sigmoid(dot(prior, d.x)) >= 0.5 ? 1 : 0) === d.y ? 1 : 0;
    const w = fitFaultModel(data.filter((_, j) => j !== i));
    learned += (sigmoid(dot(w, d.x)) >= 0.5 ? 1 : 0) === d.y ? 1 : 0;
  });
  return { n: data.length, rules: r2(rules / data.length, 2), learned: r2(learned / data.length, 2) };
}

/** Why the model leans the way it does: the two features that push hardest each way. */
export function explain(w, f) {
  const parts = FEATURES.map((F, j) => ({ text: F.text, c: w[j] * (f[F.key] ?? 0), key: F.key })).filter((p) => p.key !== "bias" && Math.abs(p.c) >= 0.2);
  const pro = parts.filter((p) => p.c > 0).sort((a, b) => b.c - a.c).slice(0, 2).map((p) => p.text);
  const con = parts.filter((p) => p.c < 0).sort((a, b) => a.c - b.c).slice(0, 2).map((p) => p.text);
  return { towards_fault: pro, towards_real: con };
}

// =================================================================== 4. answers from experts
/**
 * Expert answers from GitHub issues: title starting with "[QC label]", opened by an owner, member or
 * collaborator of the repository, with the lines "event: <id>" and "answer: fault|real" in the body.
 * A later answer to the same event replaces an earlier one.
 * @returns {Map<string, {answer:string, by:string, at:string, issue:number, url:string}>}
 */
export function parseLabels(issues, { trusted = TRUSTED } = {}) {
  const out = new Map();
  const list = [...(issues || [])].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  for (const i of list) {
    if (i.pull_request || !String(i.title || "").startsWith(LABEL_PREFIX)) continue;
    if (!trusted.includes(i.author_association)) continue;
    const body = String(i.body || "");
    const ev = /^event:\s*([A-Z0-9]{4,12}\/(?:air|soil_\d{1,3})\/\d{4}-\d{2}-\d{2}T\d{2})\s*$/m.exec(body);
    const ans = /^answer:\s*(fault|real)\b/im.exec(body);
    if (!ev || !ans) continue;
    out.set(ev[1], { answer: ans[1].toLowerCase(), by: String(i.user?.login || ""), at: i.created_at, issue: i.number, url: i.html_url });
  }
  return out;
}

/** Address of a new GitHub issue that answers one question. */
export function answerUrl(repoUrl, q, answer, reportUrl = "") {
  const what = answer === "fault" ? "sensor fault" : "real ground signal";
  const title = `${LABEL_PREFIX} ${q.station} ${keyLabel(q.key)} ${q.when}: ${what}`;
  const body = [
    `event: ${q.id}`,
    `answer: ${answer}`,
    "",
    "<!-- Keep the two lines above (answer: fault or real), add a note below if you like, then press Create. The site reads answers from repository members at its next hourly update. -->",
    "",
    `Question: ${q.text}`,
    `The model's chance of a sensor fault before this answer: ${Math.round(q.p_fault * 100)}%.`,
    reportUrl ? `Station report: ${reportUrl}` : "",
  ].join("\n");
  return `${repoUrl}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
}

// =================================================================== 5. one run for the network
/**
 * The days an answered fault covers, as masks for decide.maskSeries.
 * @param {object[]} events  this run's events of one station
 * @param {Map} labels  from parseLabels
 */
export function faultMasks(stationId, events, labels) {
  const masks = [];
  for (const [id, l] of labels) {
    if (l.answer !== "fault" || !id.startsWith(`${stationId}/`)) continue;
    const e = events.find((x) => x.id === id);
    const [, key, hour] = id.split("/");
    const start = e ? e.start : Date.parse(`${hour}:00:00-09:00`);
    const end = e ? e.end : start;
    const days = [];
    for (let t = start; t <= end + HOUR - 1; t += HOUR) {
      const d = akstDay(t);
      if (days.at(-1) !== d) days.push(d);
    }
    masks.push({ id, key, depth_cm: depthOf(key), days });
  }
  return masks;
}

/**
 * Score every event, update the fault model with the answers, and pick the questions.
 * @param {Object<string, object[]>} eventsBy  station id -> events
 * @param {Map} labels
 * @param {{now?:number, perStation?:number, total?:number}} o
 */
export function learnFaults(eventsBy, labels, { now = Date.now(), perStation = 2, total = 8 } = {}) {
  const all = Object.values(eventsBy).flat();
  const answered = all.filter((e) => labels.has(e.id));
  const data = answered.map((e) => ({ x: vec(e.f), y: labels.get(e.id).answer === "fault" ? 1 : 0 }));
  const w = fitFaultModel(data);
  const scored = all.map((e) => {
    const p = faultChance(w, e.f);
    const label = labels.get(e.id) || null;
    const ageDays = Math.max(0, (now - e.end) / DAY);
    // what an answer is worth: the model's uncertainty, how much data the event touches, how recent it is
    const value = label ? 0 : entropy(p) * (1 + Math.log1p(e.hours) / 4) * (0.4 + 0.6 * Math.exp(-ageDays / 30));
    return { ...e, p_fault: p, label, value, class: label ? label.answer : p >= 0.8 ? "likely fault" : p <= 0.2 ? "likely real" : "uncertain" };
  });
  // active learning: the most valuable unanswered events, at most `perStation` per station and one per sensor
  const ranked = scored.filter((e) => !e.label && e.value > 0.15).sort((a, b) => b.value - a.value);
  const picked = [];
  const perSt = {};
  const perSensor = new Set();
  for (const e of ranked) {
    if (picked.length >= total) break;
    if ((perSt[e.station] || 0) >= perStation || perSensor.has(`${e.station}/${e.key}`)) continue;
    perSt[e.station] = (perSt[e.station] || 0) + 1;
    perSensor.add(`${e.station}/${e.key}`);
    picked.push(e);
  }
  return { weights: w, data, scored, questions: picked, accuracy: answerAccuracy(data) };
}

/** A short window of hourly values around an event, for the chart beside its question. */
export function eventWindow(record, e, pad = 24) {
  const H = record.hourly;
  const t0 = Date.parse(H.start);
  const i0 = Math.max(0, Math.round((e.start - t0) / H.step_ms) - pad);
  const i1 = Math.min(H.values.air.length - 1, Math.round((e.end - t0) / H.step_ms) + pad);
  const keys = Object.keys(H.values).filter((k) => k === "air" || k === "air2" || /^soil_\d+$/.test(k));
  return {
    start: new Date(t0 + i0 * H.step_ms).toISOString(),
    step_ms: H.step_ms,
    values: Object.fromEntries(keys.map((k) => [k, H.values[k].slice(i0, i1 + 1)])),
  };
}

/** The public form of a scored event. */
export function eventOut(e, w) {
  return {
    id: e.id,
    station: e.station,
    key: e.key,
    sensor: keyLabel(e.key),
    depth_cm: e.depth_cm,
    type: e.type,
    start: new Date(e.start).toISOString(),
    end: new Date(e.end).toISOString(),
    when: akstText(e.start),
    hours: e.hours,
    value_c: e.value_c,
    text: e.text,
    p_fault: r2(e.p_fault, 3),
    class: e.class,
    label: e.label ? { answer: e.label.answer, by: e.label.by, at: e.label.at, url: e.label.url } : null,
    why: explain(w, e.f),
  };
}

/**
 * Everything the site shows about learning, for learning.json.
 * @param {object} a  stations, records (Map), decisions, eventsBy, verification, masksBy, labels (Map), labelNote, archive, repoUrl, siteUrl, written
 */
export function learningReport({ stations, records, decisions, eventsBy, verification, masksBy, labels, labelNote, archive, repoUrl, siteUrl, written, now = Date.now() }) {
  const fl = learnFaults(eventsBy, labels, { now });
  const reportUrl = (id) => `${siteUrl}site.html?station=${id}#learn`;
  const out = {
    written,
    method: METHOD,
    repo: repoUrl,
    label_prefix: LABEL_PREFIX,
    labels: { n: labels.size, note: labelNote, faults: [...labels.values()].filter((l) => l.answer === "fault").length },
    model: {
      features: FEATURES,
      prior: priorVec(),
      weights: fl.weights.map((w) => r2(w, 3)),
      answers_used: fl.data.length,
      accuracy: fl.accuracy,
    },
    stations: {},
  };
  for (const st of stations) {
    if (!records.has(st.id)) continue;
    const scored = fl.scored.filter((e) => e.station === st.id);
    const count = (c) => scored.filter((e) => e.class === c).length;
    out.stations[st.id] = {
      events: { n: scored.length, likely_fault: count("likely fault"), likely_real: count("likely real"), uncertain: count("uncertain"), answered: scored.filter((e) => e.label).length },
      questions: fl.questions
        .filter((q) => q.station === st.id)
        .map((q) => {
          const o = eventOut(q, fl.weights);
          return { ...o, window: eventWindow(records.get(st.id), q), ask: { fault: answerUrl(repoUrl, o, "fault", reportUrl(st.id)), real: answerUrl(repoUrl, o, "real", reportUrl(st.id)) } };
        }),
      recent: scored.slice(-12).reverse().map((e) => eventOut(e, fl.weights)),
      verification: verification[st.id] || null,
      masked: masksBy[st.id] || [],
      behaviour: sensorBehaviour(airCoupling(records.get(st.id))),
      models: (decisions.stations[st.id]?.soil || []).map((s) => ({
        depth_cm: s.depth_cm,
        trained_days: s.model?.n_train ?? null,
        last_day: s.model?.last_day ?? null,
        name: s.model?.ok ? s.model.name : null,
        beats_persistence: s.model?.beats_persistence ?? null,
        method: s.forecast?.method?.startsWith("persistence") ? "persistence" : s.forecast ? "learned" : null,
        spread_scale: s.forecast?.spread_scale ?? 1,
      })),
    };
  }
  out.network = {
    events: fl.scored.length,
    questions: fl.questions.length,
    likely_fault: fl.scored.filter((e) => e.class === "likely fault").length,
    uncertain: fl.scored.filter((e) => e.class === "uncertain").length,
    answered: fl.data.length,
    outlooks_archived: archive.forecasts.length,
    archive_started: archive.started,
  };
  return out;
}

export const METHOD = {
  verification:
    "Every soil outlook is archived when it is issued (the first one from each start day) and scored once the days it covered are measured: " +
    "mean absolute error of the median by lead time, how often the 80% range held the measured daily mean, and the same error for persistence. " +
    "The 80th percentile of the misses, in half-widths of the 80% range, sets how much later outlooks are widened or narrowed (shrunk towards no change " +
    "while there are few scores, kept within 0.7 to 3, applied from 20 scores, zero-curtain outlooks left out).",
  faults:
    "Each soil sensor's response to the air is learned from its own record (its hourly change fitted to the air's change this hour and the hour before, least squares; " +
    "the rest is its normal noise). Unusual readings in the whole record become events: soil changes in an hour that this response does not explain by more than 1 °C " +
    "(3 °C at the surface or for a sensor that behaves like one) or 5 times its normal noise, values repeated exactly " +
    "for 6 hours (air) or 48 hours (soil, except within 0.5 °C of 0 °C), the two air sensors' hourly changes differing by more than 3 °C, and days more than 6 standard " +
    "errors from the learned soil model (6, in the latest 30 days). A logistic regression gives each the chance of a sensor fault. Its weights start at expert rules (the prior, standard deviation 1) " +
    "and are updated by Newton's method with every expert answer (maximum a posteriori).",
  active_learning:
    "Questions are the unanswered events with the highest value: the model's uncertainty (binary entropy) times the hours the event touches (log scale) and how recent it is " +
    "(30-day decay), at most two per station and one per sensor. Answers are GitHub issues titled [QC label] from repository owners, members or collaborators. " +
    "Answered faults are left out of the soil models' training days.",
};

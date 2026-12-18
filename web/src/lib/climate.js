// Cold-regions climate indices from a daily mean air temperature series (ERA5-Land here).
//
// Definitions follow US Army / DoD cold-regions criteria (UFC 3-130-01, TM 5-852-6):
//  * Freezing index: the degree-days between the highest and lowest points of the cumulative
//    degree-day curve over a freezing season (here July to June). Thawing index: the same
//    between the lowest and highest points over a thawing season (here the calendar year).
//  * Design freezing index: the mean freezing index of the three coldest winters in the latest
//    30 years of record. Design thawing index: the same for the three warmest summers.
// Degree-days are in °C·days; multiply by 1.8 for °F·days.
// Plain JavaScript with no browser APIs, so the unit tests can run it in Node.

const MS_DAY = 86400000;
const dayNum = (ymd) => Date.parse(ymd + "T00:00:00Z") / MS_DAY;
const ymdOf = (n) => new Date(n * MS_DAY).toISOString().slice(0, 10);

/** Highest-to-lowest drop of the running sum: the freezing index and the dates it spans. */
export function maxDrawdown(values) {
  let cum = 0;
  let peak = 0;
  let peakAt = -1;
  let best = 0;
  let start = null;
  let end = null;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v == null || Number.isNaN(v)) continue;
    cum += v;
    if (cum > peak) {
      peak = cum;
      peakAt = i;
    }
    if (peak - cum > best) {
      best = peak - cum;
      start = peakAt + 1;
      end = i;
    }
  }
  return { value: best, start, end };
}

/** Lowest-to-highest rise of the running sum: the thawing index and the dates it spans. */
export function maxRise(values) {
  const r = maxDrawdown(values.map((v) => (v == null ? v : -v)));
  return r;
}

/** Ordinary least squares y = a + b·x with the standard error of b. */
export function olsTrend(xs, ys) {
  const pts = xs.map((x, i) => [x, ys[i]]).filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
  const n = pts.length;
  if (n < 3) return null;
  const mx = pts.reduce((s, p) => s + p[0], 0) / n;
  const my = pts.reduce((s, p) => s + p[1], 0) / n;
  let sxx = 0;
  let sxy = 0;
  for (const [x, y] of pts) {
    sxx += (x - mx) ** 2;
    sxy += (x - mx) * (y - my);
  }
  const b = sxy / sxx;
  const a = my - b * mx;
  let sse = 0;
  let sst = 0;
  for (const [x, y] of pts) {
    sse += (y - (a + b * x)) ** 2;
    sst += (y - my) ** 2;
  }
  const se = Math.sqrt(sse / (n - 2) / sxx);
  return { a, b, se, r2: sst ? 1 - sse / sst : 0, n };
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : null);

/**
 * Everything the site report shows about the air-temperature climate of a point.
 * @param {string[]} time  daily dates "YYYY-MM-DD", ascending
 * @param {(number|null)[]} temp  daily mean air temperature, °C
 * @param {{snow?: (number|null)[], precip?: (number|null)[], window?: number}} extra
 */
/** Sample standard deviation (n − 1), or null with fewer than 2 values. */
function sampleSd(v) {
  const x = v.filter((a) => a != null && Number.isFinite(a));
  if (x.length < 2) return null;
  const m = x.reduce((s, a) => s + a, 0) / x.length;
  return Math.sqrt(x.reduce((s, a) => s + (a - m) ** 2, 0) / (x.length - 1));
}

export function climateSummary(time, temp, { snow = null, precip = null, window = 30 } = {}) {
  // drop trailing days that are not yet in the reanalysis
  let last = temp.length - 1;
  while (last >= 0 && temp[last] == null) last--;
  const days = [];
  for (let i = 0; i <= last; i++) days.push({ d: time[i], n: dayNum(time[i]), t: temp[i], s: snow?.[i] ?? null, p: precip?.[i] ?? null });
  if (!days.length) return null;
  const lastDay = days.at(-1).d;
  const byDay = new Map(days.map((x) => [x.d, x]));

  const windowDays = (startYmd, endYmd) => {
    const out = [];
    for (let n = dayNum(startYmd); n <= dayNum(endYmd); n++) out.push(byDay.get(ymdOf(n)) || { d: ymdOf(n), n, t: null, s: null, p: null });
    return out;
  };
  const firstYear = Number(days[0].d.slice(0, 4));
  const lastYear = Number(lastDay.slice(0, 4));

  // ---- freezing seasons, 1 July to 30 June
  const winters = [];
  for (let y = firstYear - 1; y <= lastYear; y++) {
    const start = `${y}-07-01`;
    const end = `${y + 1}-06-30`;
    if (end < days[0].d || start > lastDay) continue;
    const w = windowDays(start, end);
    const vals = w.map((x) => x.t);
    const present = vals.filter((v) => v != null).length;
    const finished = end <= lastDay;
    const dd = maxDrawdown(vals);
    winters.push({
      label: `${y}/${String((y + 1) % 100).padStart(2, "0")}`,
      startYear: y,
      complete: finished && present >= w.length - 5,
      partial: !finished,
      days: present,
      freezingIndex: dd.value,
      onset: dd.start == null ? null : w[dd.start].d,
      end: dd.end == null ? null : w[dd.end].d,
      fdd: vals.reduce((s, v) => s + (v != null && v < 0 ? -v : 0), 0),
      snowfall_cm: snow ? w.reduce((s, x) => s + (x.s ?? 0), 0) : null,
    });
  }

  // ---- thawing seasons and annual means, calendar years
  const years = [];
  for (let y = firstYear; y <= lastYear; y++) {
    const w = windowDays(`${y}-01-01`, `${y}-12-31`);
    const vals = w.map((x) => x.t);
    const present = vals.filter((v) => v != null);
    const finished = `${y}-12-31` <= lastDay;
    const r = maxRise(vals);
    years.push({
      year: y,
      complete: finished && present.length >= w.length - 5,
      days: present.length,
      maat: present.length ? mean(present) : null,
      thawingIndex: r.value,
      onset: r.start == null ? null : w[r.start].d,
      end: r.end == null ? null : w[r.end].d,
      tdd: vals.reduce((s, v) => s + (v != null && v > 0 ? v : 0), 0),
      precip_mm: precip ? w.reduce((s, x) => s + (x.p ?? 0), 0) : null,
    });
  }

  // ---- design and mean indices over the latest `window` complete seasons
  const recentWinters = winters.filter((w) => w.complete).slice(-window);
  const recentYears = years.filter((y) => y.complete).slice(-window);
  const top3 = (arr, key) => [...arr].sort((a, b) => b[key] - a[key]).slice(0, 3);
  const coldest = top3(recentWinters, "freezingIndex");
  const warmest = top3(recentYears, "thawingIndex");
  const span = (arr, key) => (arr.length ? `${arr[0][key]}–${arr.at(-1)[key]}` : "");

  // ---- MAAT trend over complete years
  const done = years.filter((y) => y.complete);
  const trend = olsTrend(
    done.map((y) => y.year),
    done.map((y) => y.maat),
  );

  // ---- 1991-2020 monthly normals (only months with at least 80% of their days)
  const monthly = Array.from({ length: 12 }, () => ({ t: [], p: [], s: [] }));
  for (let y = 1991; y <= 2020; y++) {
    for (let m = 0; m < 12; m++) {
      const start = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
      const end = new Date(Date.UTC(y, m + 1, 0)).toISOString().slice(0, 10);
      if (start < days[0].d || end > lastDay) continue;
      const w = windowDays(start, end);
      const t = w.map((x) => x.t).filter((v) => v != null);
      if (t.length < 0.8 * w.length) continue;
      monthly[m].t.push(mean(t));
      if (precip) monthly[m].p.push(w.reduce((s, x) => s + (x.p ?? 0), 0));
      if (snow) monthly[m].s.push(w.reduce((s, x) => s + (x.s ?? 0), 0));
    }
  }
  const normals = monthly.map((m, i) => ({
    month: i + 1,
    years: m.t.length,
    temp_c: mean(m.t),
    precip_mm: precip ? mean(m.p) : null,
    snowfall_cm: snow ? mean(m.s) : null,
  }));
  const normalsComplete = normals.every((m) => m.years >= 25);

  // ---- this winter's freezing degree-days against the latest 30 winters, day by day
  const curves = recentWinters.map((w) => {
    const vals = windowDays(`${w.startYear}-07-01`, `${w.startYear + 1}-06-30`).map((x) => x.t);
    let c = 0;
    return vals.map((v) => (c += v != null && v < 0 ? -v : 0));
  });
  const env = { p10: [], p50: [], p90: [], min: [], max: [] };
  for (let k = 0; k < 366; k++) {
    const col = curves.map((c) => c[Math.min(k, c.length - 1)]).sort((a, b) => a - b);
    env.p10.push(percentile(col, 0.1));
    env.p50.push(percentile(col, 0.5));
    env.p90.push(percentile(col, 0.9));
    env.min.push(col[0] ?? null);
    env.max.push(col.at(-1) ?? null);
  }
  const current = winters.find((w) => w.partial) || null;
  let currentCurve = null;
  if (current) {
    const vals = windowDays(`${current.startYear}-07-01`, lastDay).map((x) => x.t);
    let c = 0;
    currentCurve = vals.map((v) => (c += v != null && v < 0 ? -v : 0));
    const k = currentCurve.length - 1;
    const sameDay = curves.map((cv) => cv[Math.min(k, cv.length - 1)]);
    current.fddToDate = currentCurve[k];
    current.medianToDate = env.p50[k];
    current.colderCount = sameDay.filter((v) => v > current.fddToDate).length; // winters with more FDD by this date
    current.comparedWith = sameDay.length;
    current.asOf = lastDay;
  }

  return {
    first: days[0].d,
    last: lastDay,
    winters,
    years,
    trend: trend && { perDecade: trend.b * 10, se2PerDecade: 2 * trend.se * 10, r2: trend.r2, n: trend.n, a: trend.a, b: trend.b, from: done[0].year, to: done.at(-1).year },
    freezing: {
      mean: mean(recentWinters.map((w) => w.freezingIndex)),
      design: coldest.length === 3 ? mean(coldest.map((w) => w.freezingIndex)) : null,
      // UFC 3-130-01 (2024) §2-5.3: the modern design freezing index, mean + 1.5 standard deviations of the
      // latest 30 winters, which pavement and foundation designs are to use; the traditional index above
      // (mean of the 3 coldest of 30) is kept beside it
      sd: sampleSd(recentWinters.map((w) => w.freezingIndex)),
      designModern: recentWinters.length >= 10 ? mean(recentWinters.map((w) => w.freezingIndex)) + 1.5 * sampleSd(recentWinters.map((w) => w.freezingIndex)) : null,
      designSeasons: coldest.map((w) => w.label),
      n: recentWinters.length,
      span: span(recentWinters, "label"),
      meanOnset: meanDayOfSeason(recentWinters.map((w) => w.onset), 7),
      meanEnd: meanDayOfSeason(recentWinters.map((w) => w.end), 7),
    },
    thawing: {
      mean: mean(recentYears.map((y) => y.thawingIndex)),
      design: warmest.length === 3 ? mean(warmest.map((y) => y.thawingIndex)) : null,
      designSeasons: warmest.map((y) => String(y.year)),
      n: recentYears.length,
      span: span(recentYears, "year"),
      meanOnset: meanDayOfSeason(recentYears.map((y) => y.onset), 1),
      meanEnd: meanDayOfSeason(recentYears.map((y) => y.end), 1),
    },
    maatRecent: mean(recentYears.map((y) => y.maat)),
    snowfallRecent: snow ? mean(recentWinters.map((w) => w.snowfall_cm)) : null,
    normals,
    normalsComplete,
    normalsAnnual: normalsComplete ? mean(normals.map((m) => m.temp_c)) : null,
    envelope: env,
    current,
    currentCurve,
  };
}

/** Mean calendar date ("Mon D") of dates measured from a season that starts in `startMonth`. */
function meanDayOfSeason(dates, startMonth) {
  const offs = dates.filter(Boolean).map((d) => {
    const y = Number(d.slice(0, 4));
    const m = Number(d.slice(5, 7));
    const sy = m >= startMonth ? y : y - 1;
    return dayNum(d) - dayNum(`${sy}-${String(startMonth).padStart(2, "0")}-01`);
  });
  if (!offs.length) return null;
  const k = Math.round(mean(offs));
  const ref = new Date(Date.UTC(2001, startMonth - 1, 1 + k)); // a non-leap reference year
  return `${ref.getUTCDate()} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][ref.getUTCMonth()]}`; // "16 Sep"
}

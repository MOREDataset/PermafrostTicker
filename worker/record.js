// The full record of one station, condensed for the site report: hourly and daily values since the
// first record, data completeness, battery history and a quality-controlled CSV.
// Used by scripts/build-static-data.mjs (GitHub Actions). Plain JavaScript, tested in tests/record.test.js.

const AKST = "-09:00"; // logger clocks run on Alaska Standard Time all year
const QTR_MS = 15 * 60_000;
const HOUR_MS = 3_600_000;

/** Logger time stamp "YYYY-MM-DD HH:MM:SS" (AKST) to epoch ms. */
export const loggerMs = (ts) => Date.parse(ts.replace(" ", "T") + AKST);

/** AKST calendar parts of an epoch, for an interval that ENDS at `ms` (Campbell convention). */
function akstKeyOfIntervalEnding(ms) {
  const d = new Date(ms - 60_000 - 9 * HOUR_MS); // one minute back puts 00:00 into the day it closes
  return { day: d.toISOString().slice(0, 10), hour: d.toISOString().slice(0, 13) };
}

/** The battery voltage column a table uses (they differ between logger programs). */
export function batteryColumn(names) {
  const prefer = ["Batt_V", "Batt_V_Avg", "BattV", "BattV_Avg", "Batt_Volt", "BattVolt", "Batt_Volt_Avg"];
  for (const p of prefer) if (names.includes(p)) return p;
  return names.find((n) => /^batt.*v/i.test(n) && !/min|max/i.test(n)) || null;
}

/** Name of the second air temperature column in quarter-hour rows, if there is one with data. */
export function secondaryAirColumn(rows) {
  const names = Object.keys(rows.at(-1) || {});
  const name = names.find((n) => /^AirT_Secondary_C(_Avg)?$/.test(n)) || names.find((n) => /^AirT_?2(_C)?(_Avg)?$/.test(n));
  return name && rows.some((r) => r[name] != null) ? name : null;
}

const round = (v, d = 2) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d);

function stats(vals) {
  let n = 0;
  let s = 0;
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of vals) {
    if (v == null) continue;
    n++;
    s += v;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return n ? { n, mean: s / n, min: lo, max: hi } : { n: 0, mean: null, min: null, max: null };
}

/**
 * @param {object} st  station metadata (id, soil_channels)
 * @param {object[]} qRows  QC'd QtrHrly rows (TIMESTAMP + numbers)
 * @param {object[]} dRows  QC'd HrlyDiag rows
 * @param {string[]} diagNames  HrlyDiag column names
 */
export function buildRecord(st, qRows, dRows = [], diagNames = []) {
  // the second air sensor, where the logger program records one in this table (used by the sensor checks)
  const air2 = secondaryAirColumn(qRows);
  const vars = [
    { key: "air", col: "AirT_Primary_C" },
    ...(air2 ? [{ key: "air2", col: air2 }] : []),
    { key: "rh", col: "RH" },
    ...st.soil_channels.map((c) => ({ key: `soil_${c.depth_cm}`, col: `SoilT_${c.channel}_C`, depth_cm: c.depth_cm })),
  ];
  const out = {
    id: st.id,
    timezone: "AKST (UTC-9), logger clock",
    variables: vars.map((v) => ({ key: v.key, column: v.col, depth_cm: v.depth_cm ?? null, unit: v.key === "rh" ? "%" : "°C" })),
    first: null,
    last: null,
    hourly: null,
    daily: null,
    completeness: null,
    battery: null,
  };
  if (!qRows.length) return out;
  const t = qRows.map((r) => loggerMs(r.TIMESTAMP));
  out.first = qRows[0].TIMESTAMP.replace(" ", "T") + AKST;
  out.last = qRows.at(-1).TIMESTAMP.replace(" ", "T") + AKST;

  // ---- completeness: quarter-hours expected between the first and last record
  const expected = Math.round((t.at(-1) - t[0]) / QTR_MS) + 1;
  out.completeness = {
    expected,
    received: qRows.length,
    by_variable: Object.fromEntries(vars.map((v) => [v.key, qRows.reduce((s, r) => s + (r[v.col] != null ? 1 : 0), 0)])),
  };

  // ---- hourly means (at least 3 of the 4 quarter-hours), labelled by the start of the hour (AKST)
  const hourBins = new Map();
  const dayBins = new Map();
  qRows.forEach((r, i) => {
    const k = akstKeyOfIntervalEnding(t[i]);
    if (!hourBins.has(k.hour)) hourBins.set(k.hour, []);
    hourBins.get(k.hour).push(r);
    if (!dayBins.has(k.day)) dayBins.set(k.day, []);
    dayBins.get(k.day).push(r);
  });
  const firstHour = Date.parse([...hourBins.keys()][0] + ":00:00" + AKST);
  const lastHour = Date.parse([...hourBins.keys()].at(-1) + ":00:00" + AKST);
  const nHours = Math.round((lastHour - firstHour) / HOUR_MS) + 1;
  const hourly = { start: new Date(firstHour).toISOString(), step_ms: HOUR_MS, values: {} };
  for (const v of vars) hourly.values[v.key] = new Array(nHours).fill(null);
  for (const [key, rows] of hourBins) {
    const idx = Math.round((Date.parse(key + ":00:00" + AKST) - firstHour) / HOUR_MS);
    for (const v of vars) {
      const s = stats(rows.map((r) => r[v.col]));
      if (s.n >= 3) hourly.values[v.key][idx] = round(s.mean, v.key === "rh" ? 1 : 2);
    }
  }
  out.hourly = hourly;

  // ---- daily mean/min/max (at least 80% of the day's 96 quarter-hours)
  const daily = { date: [], n: [] };
  for (const v of vars) daily[v.key] = { mean: [], min: [], max: [] };
  for (const [day, rows] of dayBins) {
    daily.date.push(day);
    daily.n.push(rows.length);
    for (const v of vars) {
      const s = stats(rows.map((r) => r[v.col]));
      const ok = s.n >= 0.8 * 96;
      daily[v.key].mean.push(ok ? round(s.mean) : null);
      daily[v.key].min.push(ok ? round(s.min) : null);
      daily[v.key].max.push(ok ? round(s.max) : null);
    }
  }
  out.daily = daily;

  // ---- battery: voltage and net current, hourly
  const bcol = batteryColumn(diagNames);
  if (dRows.length && bcol) {
    const icol = diagNames.includes("IBatt_A_Avg") ? "IBatt_A_Avg" : null;
    const rows = dRows.filter((r) => r[bcol] != null || (icol && r[icol] != null));
    out.battery = {
      column: bcol,
      current_column: icol,
      t: rows.map((r) => loggerMs(r.TIMESTAMP)),
      volts: rows.map((r) => round(r[bcol])),
      amps: icol ? rows.map((r) => round(r[icol], 3)) : null,
    };
  }
  return out;
}

/** Quality-controlled quarter-hour CSV with both AKST and UTC time stamps. */
export function recordCsv(st, qRows) {
  const cols = ["AirT_Primary_C", "RH", ...st.soil_channels.map((c) => `SoilT_${c.channel}_C`)];
  const head = ["timestamp_akst", "timestamp_utc", ...cols.map((c) => {
    const ch = st.soil_channels.find((x) => `SoilT_${x.channel}_C` === c);
    return ch ? `${c}_${ch.depth_cm}cm` : c;
  })];
  const lines = [head.join(",")];
  for (const r of qRows) {
    const utc = new Date(loggerMs(r.TIMESTAMP)).toISOString().replace(".000Z", "Z");
    lines.push([r.TIMESTAMP, utc, ...cols.map((c) => (r[c] == null ? "" : r[c]))].join(","));
  }
  return lines.join("\n") + "\n";
}

// The research release: the station records as plain files that a paper can cite.
//   GEOTITAN_<ID>_daily.csv           daily mean, minimum and maximum, one row per AKST day
//   GEOTITAN_<ID>_hourly.csv          hourly means, one row per hour
//   GEOTITAN_<ID>_quarter_hourly.csv  every quarter-hour record after the range checks (record.js recordCsv)
//   stations.csv                      position, sensors, record period and sensor-depth check per station
//   datapackage.json                  column names, types, units, sizes and checksums (Frictionless Data Package v1)
//   README.md                         methods note, known issues, suggested citation
//   SHA256SUMS.txt                    checksums, for `sha256sum -c`
//   GEOTITAN_station_data.zip         all of the above in one folder
//   release.json                      summary for the data page (data.html), not in the ZIP
// Plain JavaScript, tested in tests/dataset.test.js; written by scripts/build-static-data.mjs.

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const AKST_MS = 9 * HOUR_MS; // logger clocks run on Alaska Standard Time (UTC-9) all year
const QTR_PER_DAY = 96;
export const MIN_DAY_FRACTION = 0.8; // as worker/record.js: a daily value needs 80% of the 96 quarter-hours

export const PREFIX = "GEOTITAN";
export const ZIP_NAME = `${PREFIX}_station_data.zip`;
export const fileNames = (id) => ({
  daily: `${PREFIX}_${id}_daily.csv`,
  hourly: `${PREFIX}_${id}_hourly.csv`,
  quarter: `${PREFIX}_${id}_quarter_hourly.csv`,
});

/** A file-name-safe version from the build time: 2026-12-19T22:17:03.120Z -> 2026-12-19T2217Z. */
export const versionOf = (iso) => `${iso.slice(0, 10)}T${iso.slice(11, 13)}${iso.slice(14, 16)}Z`;

/** One CSV cell: numbers as they are, blanks for missing values, text quoted when it needs it. */
export function cell(v) {
  if (v == null || (typeof v === "number" && !Number.isFinite(v))) return "";
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const csv = (head, rows) => [head, ...rows].map((r) => r.map(cell).join(",")).join("\n") + "\n";

/**
 * The variables in the release: primary air temperature, relative humidity and soil temperature at each
 * labelled depth. The second air sensor is left out (at DBSF27 it sat outside its radiation shield).
 */
export function releaseVars(st) {
  return [
    { key: "air", name: "air", unit: "°C", suffix: "c", title: "Air temperature (primary sensor)" },
    { key: "rh", name: "rh", unit: "%", suffix: "pct", title: "Relative humidity", meanOnly: true },
    ...st.soil_channels.map((c) => ({
      key: `soil_${c.depth_cm}`,
      name: `soil_${c.depth_cm}cm`,
      unit: "°C",
      suffix: "c",
      title: `Soil temperature, sensor labelled ${c.depth_cm} cm (logger channel ${c.channel})`,
      depth_cm: c.depth_cm,
      channel: c.channel,
    })),
  ];
}

/** day -> Set of variable keys that experts marked as a sensor fault (learn.js faultMasks). */
function maskIndex(masks = []) {
  const byDay = new Map();
  for (const m of masks) {
    for (const d of m.days || []) {
      if (!byDay.has(d)) byDay.set(d, new Set());
      byDay.get(d).add(m.key);
    }
  }
  return byDay;
}

const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const dayCount = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS) + 1;

/** Every AKST day from the first record to the last, with how many quarter-hours arrived (0 on silent days). */
export function calendar(record) {
  const D = record.daily;
  if (!D?.date?.length) return { first: null, last: null, days: [], n: [] };
  const first = D.date[0];
  const last = D.date.at(-1);
  const at = new Map(D.date.map((d, i) => [d, i]));
  const days = [];
  const n = [];
  for (let k = 0, len = dayCount(first, last); k < len; k++) {
    const d = addDays(first, k);
    days.push(d);
    n.push(at.has(d) ? D.n[at.get(d)] : 0);
  }
  return { first, last, days, n, at };
}

/** Daily table: date, quarter-hours received, mean/min/max (relative humidity: mean), masked variables. */
export function dailyTable(st, record, masks = []) {
  const vars = releaseVars(st);
  const D = record.daily;
  const cal = calendar(record);
  const masked = maskIndex(masks);
  const head = ["date_akst", "quarter_hours"];
  for (const v of vars) {
    if (v.meanOnly) head.push(`${v.name}_mean_${v.suffix}`);
    else head.push(`${v.name}_mean_${v.suffix}`, `${v.name}_min_${v.suffix}`, `${v.name}_max_${v.suffix}`);
  }
  head.push("masked");
  let maskedValues = 0;
  const rows = cal.days.map((d, k) => {
    const i = cal.at.get(d);
    const m = masked.get(d);
    const row = [d, cal.n[k]];
    const hit = [];
    for (const v of vars) {
      const s = i == null ? null : D[v.key];
      const off = m?.has(v.key) && s && s.mean[i] != null;
      if (off) {
        hit.push(v.name);
        maskedValues++;
      }
      const get = (stat) => (s && !off ? s[stat][i] : null);
      if (v.meanOnly) row.push(get("mean"));
      else row.push(get("mean"), get("min"), get("max"));
    }
    row.push(hit.join(";"));
    return row;
  });
  return { head, rows, maskedValues };
}

/** Hourly table on a regular grid of hours (labelled by the hour's start), blank where incomplete or masked. */
export function hourlyTable(st, record, masks = []) {
  const vars = releaseVars(st);
  const H = record.hourly;
  const head = ["hour_start_akst", "hour_start_utc", ...vars.map((v) => `${v.name}_${v.suffix}`), "masked"];
  if (!H?.values) return { head, rows: [] };
  const n = Math.max(0, ...Object.values(H.values).map((a) => a.length));
  const start = Date.parse(H.start);
  const masked = maskIndex(masks);
  const rows = [];
  for (let i = 0; i < n; i++) {
    const t = start + i * H.step_ms;
    const akst = new Date(t - AKST_MS).toISOString();
    const m = masked.get(akst.slice(0, 10));
    const hit = [];
    const vals = vars.map((v) => {
      const x = H.values[v.key]?.[i] ?? null;
      if (x != null && m?.has(v.key)) {
        hit.push(v.name);
        return null;
      }
      return x;
    });
    rows.push([`${akst.slice(0, 10)} ${akst.slice(11, 16)}`, `${new Date(t).toISOString().slice(0, 16)}Z`, ...vals, hit.join(";")]);
  }
  return { head, rows };
}

/** How complete a station's record is: days, complete days per variable, quarter-hours per day. */
export function coverage(st, record) {
  const cal = calendar(record);
  const vars = releaseVars(st);
  const D = record.daily;
  const complete = {};
  for (const v of vars) complete[v.name] = D?.[v.key] ? D[v.key].mean.filter((x) => x != null).length : 0;
  const soil = vars.filter((v) => v.depth_cm != null);
  const allSoil = D?.date ? D.date.filter((_, i) => soil.every((v) => D[v.key]?.mean[i] != null)).length : 0;
  return {
    first_day: cal.first,
    last_day: cal.last,
    days: cal.days.length,
    days_with_data: cal.n.filter((x) => x > 0).length,
    complete_days: { ...complete, all_soil: allSoil },
    received: record.completeness?.received ?? 0,
    expected: record.completeness?.expected ?? 0,
    n: cal.n,
  };
}

const POSITION = { listed: "station list", proposed: "field GPS, proposed (awaiting confirmation)", approximate: "approximate" };
const DEPTH_STATUS = {
  checked: "checked",
  too_few: "not yet possible",
  not_1d: "not possible here",
};

/** The depth check in a few words, for tables: "as labelled", "The 0 and 15 cm labels look swapped", ... */
export function depthShort(sd) {
  if (!sd) return "not run";
  if (sd.status !== "checked") return DEPTH_STATUS[sd.status] || sd.status;
  if (sd.sensors?.every((s) => s.verdict === "as_labelled")) return "as labelled";
  return String(sd.summary || "").split(":")[0].replace(/\.$/, "");
}

/** One row per station: where it stands, what it measures, its record period and the depth check. */
export function stationsTable(stations, records, decisions) {
  const head = [
    "station_id", "name", "region", "latitude", "longitude", "position_source", "elevation_m", "elevation_ft",
    "soil_sensors", "first_record_akst", "last_record_akst", "quarter_hours_received", "quarter_hours_expected",
    "depth_check", "depth_check_result", "note",
  ];
  const rows = stations.map((st) => {
    const r = records.get(st.id);
    const sd = decisions?.stations?.[st.id]?.sensor_depths;
    const note = [st.location_note, st.note].filter(Boolean).join(" ");
    return [
      st.id, st.name, st.region, st.lat, st.lon,
      POSITION[st.position?.status] || st.position?.status || "station list",
      st.elev_ft != null ? Math.round(st.elev_ft * 0.3048) : null, st.elev_ft,
      st.soil_channels.map((c) => `channel ${c.channel}: ${c.depth_cm} cm`).join("; "),
      r?.first ?? null, r?.last ?? null, r?.completeness?.received ?? null, r?.completeness?.expected ?? null,
      sd ? DEPTH_STATUS[sd.status] || sd.status : "not run", sd?.summary ?? null, note || null,
    ];
  });
  return { head, rows };
}

// ---------------------------------------------------------------- the data package description
const field = (name, type, description, extra = {}) => ({ name, type, description, ...extra });

function dailySchema(st) {
  const fields = [
    field("date_akst", "date", "Calendar day in Alaska Standard Time (UTC-9): the quarter-hours ending 00:15 to 24:00."),
    field("quarter_hours", "integer", "Quarter-hour records received that day (96 expected; 0 when the station was silent)."),
  ];
  for (const v of releaseVars(st)) {
    const what = `${v.title}, ${v.unit}.`;
    const blank = `Blank when fewer than 77 of the day's 96 quarter-hours (80%) had a valid value, or when masked.`;
    fields.push(field(`${v.name}_mean_${v.suffix}`, "number", `Daily mean. ${what} ${blank}`, { unit: v.unit }));
    if (!v.meanOnly) {
      fields.push(field(`${v.name}_min_${v.suffix}`, "number", `Lowest quarter-hour value of the day. ${what}`, { unit: v.unit }));
      fields.push(field(`${v.name}_max_${v.suffix}`, "number", `Highest quarter-hour value of the day. ${what}`, { unit: v.unit }));
    }
  }
  fields.push(field("masked", "string", "Variables blanked that day because a network member marked the readings as a sensor fault (semicolon-separated)."));
  return { fields, primaryKey: "date_akst", missingValues: [""] };
}

function hourlySchema(st) {
  return {
    fields: [
      field("hour_start_akst", "string", "Start of the hour, Alaska Standard Time (UTC-9), YYYY-MM-DD HH:MM."),
      field("hour_start_utc", "datetime", "Start of the hour, UTC.", { format: "any" }),
      ...releaseVars(st).map((v) => field(`${v.name}_${v.suffix}`, "number", `Hourly mean. ${v.title}, ${v.unit}. Blank unless at least 3 of the 4 quarter-hours had a valid value, or when masked.`, { unit: v.unit })),
      field("masked", "string", "Variables blanked because a network member marked the readings as a sensor fault."),
    ],
    primaryKey: "hour_start_utc",
    missingValues: [""],
  };
}

function quarterSchema(st) {
  return {
    fields: [
      field("timestamp_akst", "string", "End of the quarter-hour, logger clock, Alaska Standard Time (UTC-9)."),
      field("timestamp_utc", "datetime", "End of the quarter-hour, UTC.", { format: "any" }),
      field("AirT_Primary_C", "number", "Air temperature, primary sensor, °C (quarter-hour average as logged).", { unit: "°C" }),
      field("RH", "number", "Relative humidity, %.", { unit: "%" }),
      ...st.soil_channels.map((c) => field(`SoilT_${c.channel}_C_${c.depth_cm}cm`, "number", `Soil temperature, logger channel ${c.channel}, sensor labelled ${c.depth_cm} cm, °C.`, { unit: "°C" })),
    ],
    missingValues: [""],
  };
}

const STATIONS_SCHEMA = {
  fields: [
    field("station_id", "string", "Station identifier."),
    field("name", "string", "Station name."),
    field("region", "string", "Region along the Dalton Highway."),
    field("latitude", "number", "Latitude, WGS 84, degrees.", { unit: "°" }),
    field("longitude", "number", "Longitude, WGS 84, degrees.", { unit: "°" }),
    field("position_source", "string", "Where the position comes from: station list, field GPS (proposed) or approximate."),
    field("elevation_m", "integer", "Elevation, metres.", { unit: "m" }),
    field("elevation_ft", "integer", "Elevation, feet.", { unit: "ft" }),
    field("soil_sensors", "string", "Soil temperature sensors: logger channel and labelled depth."),
    field("first_record_akst", "string", "First record in the files (AKST, ISO 8601 with offset)."),
    field("last_record_akst", "string", "Latest record in the files (AKST, ISO 8601 with offset)."),
    field("quarter_hours_received", "integer", "Quarter-hour records received."),
    field("quarter_hours_expected", "integer", "Quarter-hours between the first and latest record."),
    field("depth_check", "string", "Whether the heat-flow check of the sensor depths could run."),
    field("depth_check_result", "string", "What the heat-flow check found (not yet confirmed in the field)."),
    field("note", "string", "Notes on the station."),
  ],
  primaryKey: "station_id",
  missingValues: [""],
};

/**
 * Frictionless Data Package v1 (https://specs.frictionlessdata.io/data-package/).
 * @param {object[]} files  [{ path, bytes, sha256, kind: daily|hourly|quarter|stations|readme|checksums, station }]
 */
export function dataPackage({ version, written, homepage, stations, files, cite }) {
  const byId = new Map(stations.map((s) => [s.id, s]));
  const schemaOf = (f) =>
    f.kind === "daily" ? dailySchema(byId.get(f.station)) : f.kind === "hourly" ? hourlySchema(byId.get(f.station)) : f.kind === "quarter" ? quarterSchema(byId.get(f.station)) : f.kind === "stations" ? STATIONS_SCHEMA : null;
  const TITLE = { daily: "daily values", hourly: "hourly means", quarter: "quarter-hour records" };
  return {
    profile: "tabular-data-package",
    name: "geotitan-und-alaska-permafrost-stations",
    title: cite.title,
    version,
    created: written,
    homepage,
    description:
      "Air temperature, relative humidity and soil temperature from the permafrost stations of the University of North Dakota (UND) Alaska Permafrost Network along the Dalton Highway, Alaska: range-checked quarter-hour records with hourly and daily values. Provisional; rebuilt every hour. See README.md for the methods.",
    keywords: ["permafrost", "active layer", "soil temperature", "air temperature", "Alaska", "Dalton Highway", "North Slope", "Brooks Range"],
    sources: [{ title: "UND Alaska Permafrost Network logger files (Campbell Scientific TOA5)", path: "https://gwscientific.com/remote/UND_DOT_RWIS/" }],
    resources: files
      .filter((f) => f.path.endsWith(".csv") || f.path.endsWith(".md"))
      .map((f) => {
        const schema = schemaOf(f);
        const base = {
          name: f.path.replace(/\.[a-z]+$/, "").toLowerCase().replace(/[^a-z0-9._-]+/g, "-"),
          path: f.path,
          title: f.kind === "stations" ? "Stations" : f.kind === "readme" ? "Methods note" : `${f.station}, ${TITLE[f.kind]}`,
          bytes: f.bytes,
          hash: `sha256:${f.sha256}`,
        };
        return schema
          ? { ...base, profile: "tabular-data-resource", format: "csv", mediatype: "text/csv", encoding: "utf-8", schema }
          : { ...base, format: "md", mediatype: "text/markdown", encoding: "utf-8" };
      }),
  };
}

// ---------------------------------------------------------------- the methods note and citation
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const humanDate = (iso) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

/** Suggested citation, as text and as a BibTeX entry. `accessed` is an ISO date. */
export function citation({ cite, version, url, accessed }) {
  const year = version.slice(0, 4);
  const text = `${cite.author} (${year}). ${cite.title}. Version ${version}. ${url} (accessed ${humanDate(accessed)}).`;
  const bib = [
    `@misc{geotitan_station_data_${version.slice(0, 10).replace(/-/g, "")},`,
    `  author       = {{${cite.author}}},`,
    `  title        = {${cite.title}},`,
    `  year         = {${year}},`,
    `  version      = {${version}},`,
    `  howpublished = {\\url{${url}}},`,
    `  urldate      = {${accessed.slice(0, 10)}},`,
    `  note         = {${cite.note}}`,
    `}`,
  ].join("\n");
  return { text, bibtex: bib };
}

/**
 * Known issues, from the station list and the hourly checks: [{ station, topic, text, unconfirmed }].
 * `unconfirmed`: a finding of the heat-flow check that nobody has confirmed in the field yet.
 */
export function knownIssues(stations, decisions) {
  const out = [];
  for (const st of stations) {
    const sd = decisions?.stations?.[st.id]?.sensor_depths;
    if (sd?.status === "checked" && sd.sensors?.some((s) => s.verdict && s.verdict !== "as_labelled")) out.push({ station: st.id, topic: "sensor depths", text: sd.summary, unconfirmed: true });
    else if (sd?.status === "not_1d") out.push({ station: st.id, topic: "ground temperatures", text: sd.summary, unconfirmed: false });
    if (st.position?.status === "proposed" || st.position?.status === "approximate") out.push({ station: st.id, topic: "position", text: st.location_note || `Position ${POSITION[st.position.status]}.`, unconfirmed: false });
  }
  return out;
}

const issueLine = (i) => `**${i.station}, ${i.topic}${i.unconfirmed ? " (heat-flow check, not yet confirmed in the field)" : ""}:** ${i.text}`;
const WORDS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];
/** Small counts as words, capitalised for the start of a sentence: "Six permafrost stations ...". */
export const count = (n) => WORDS[n] || String(n);

export function readme({ version, written, homepage, stations, records, decisions, masksBy, cite }) {
  const c = citation({ cite, version, url: homepage, accessed: written });
  const masked = Object.values(masksBy || {}).reduce((s, m) => s + m.length, 0);
  const period = stations
    .map((st) => records.get(st.id))
    .filter((r) => r?.first)
    .map((r) => [r.first.slice(0, 10), r.last.slice(0, 10)]);
  const from = period.length ? period.map((p) => p[0]).sort()[0] : null;
  const to = period.length ? period.map((p) => p[1]).sort().at(-1) : null;
  const lines = [
    `# ${cite.title}`,
    "",
    `Version ${version}, built ${humanDate(written)} ${written.slice(11, 16)} UTC. Provisional: the files are rebuilt every hour as new records arrive, so keep this copy and cite its version.`,
    "",
    `${count(stations.length)} permafrost stations of the University of North Dakota (UND) Alaska Permafrost Network along the Dalton Highway, Alaska, sited with the Alaska Department of Transportation & Public Facilities: air temperature, relative humidity, and soil temperature at two or four labelled depths (0, 15, 30, 50 cm)${from ? `, ${humanDate(from)} to ${humanDate(to)}` : ""}.`,
    "",
    "## Files",
    "",
    "| File | Contents |",
    "| --- | --- |",
    "| `GEOTITAN_<ID>_daily.csv` | One row per day (AKST): daily mean, minimum and maximum |",
    "| `GEOTITAN_<ID>_hourly.csv` | One row per hour: hourly means |",
    "| `GEOTITAN_<ID>_quarter_hourly.csv` | Every quarter-hour record after the range checks |",
    "| `stations.csv` | Position, sensors, record period and the sensor-depth check of each station |",
    "| `datapackage.json` | Column names, types, units, sizes and checksums (Frictionless Data Package) |",
    "| `SHA256SUMS.txt` | Checksums: `sha256sum -c SHA256SUMS.txt` |",
    "",
    "Blank cells are missing values. Times are Alaska Standard Time (UTC−9) unless the column says UTC.",
    "",
    "## Methods",
    "",
    "1. **Source.** Campbell Scientific CR1000X loggers, quarter-hour table (QtrHrly), copied about hourly from https://gwscientific.com/remote/UND_DOT_RWIS/. The logger clocks keep Alaska Standard Time all year; each record closes its quarter-hour.",
    "2. **Range checks.** Values outside these ranges are blanked: air −55 to 70 °C, soil −50 to 70 °C, relative humidity above 0 and up to 100%. A repeated time stamp keeps its last record. DBSF27 records before 11 Oct 2026 (bench tests and installation) are left out.",
    "3. **Hourly means** need at least 3 of the 4 quarter-hours and are labelled by the start of the hour.",
    "4. **Daily values** (mean, minimum and maximum of the quarter-hour values) need at least 80% of the day's 96 quarter-hours. `quarter_hours` says how many arrived; days with none are listed with blanks.",
    `5. **Expert-confirmed faults.** Readings that a network member marked as a sensor fault (GitHub issues titled "[QC label]") are blanked for the whole day in the daily and hourly files, and the \`masked\` column names them. ${masked ? `${masked} fault${masked === 1 ? "" : "s"} masked in this version.` : "None so far."}`,
    "6. **Not done:** no gap filling, smoothing, bias correction or depth correction. Soil columns carry the installation labels. The second air sensor is left out (at DBSF27 it sat outside its radiation shield in October 2026).",
    "",
    "## Known issues",
    "",
    ...knownIssues(stations, decisions).map((i) => `- ${issueLine(i)}`),
    "",
    "## How to cite",
    "",
    c.text,
    "",
    "```bibtex",
    c.bibtex,
    "```",
    "",
    `${cite.acknowledge}`,
    "",
    "## Terms",
    "",
    `${cite.terms} Questions and corrections: ${cite.contact}`,
    "",
  ];
  return lines.join("\n");
}

export const checksums = (files) => files.map((f) => `${f.sha256}  ${f.path}`).join("\n") + "\n";

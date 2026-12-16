// Prepare the data files the GitHub Pages build reads instead of the Worker API.
// Run by .github/workflows/pages.yml (hourly once the refresh workflow is on main); also runnable by
// hand: node scripts/build-static-data.mjs
// Writes into dist/data/live/:
//   stations.json          latest values of every station
//   <ID>.json              last 7 days, quarter-hourly (globe station card)
//   <ID>_record.json       whole record: hourly and daily values, completeness, battery (site report)
//   <ID>_qtrhrly.csv       whole record, quality-controlled, quarter-hourly (download)
//   tle.txt                satellite orbit elements
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { latest, fetchTle, readFullTable, STATION_BASE } from "../worker/data.js";
import { buildRecord, recordCsv, loggerMs } from "../worker/record.js";
import { SATELLITES } from "../web/src/satellite-catalog.js";

const out = new URL("../dist/data/live/", import.meta.url);
mkdirSync(out, { recursive: true });
const { stations } = JSON.parse(readFileSync(new URL("../web/public/data/stations.json", import.meta.url)));
const written = new Date().toISOString();

const live = await Promise.all(stations.map(latest));
writeFileSync(new URL("stations.json", out), JSON.stringify({ written, live }));
for (const l of live) console.log(`${l.id}: ${l.time ?? "no data"} air ${l.air_c ?? "-"} C, batt ${l.batt_v ?? "-"} V ${l.error ?? ""}`);

for (const st of stations) {
  try {
    const [q, d] = await Promise.all([readFullTable(st.id, "QtrHrly"), readFullTable(st.id, "HrlyDiag")]);
    const record = buildRecord(st, q.rows, d.rows, d.names);
    record.written = written;
    record.source = { directory: `${STATION_BASE}${st.id}/data/`, files: [q.file, d.file].filter(Boolean) };
    writeFileSync(new URL(`${st.id}_record.json`, out), JSON.stringify(record));
    writeFileSync(new URL(`${st.id}_qtrhrly.csv`, out), recordCsv(st, q.rows));

    // last 7 days for the station card on the globe
    const since = Date.now() - 7 * 86400_000;
    const keep = ["AirT_Primary_C", "RH", ...st.soil_channels.map((c) => `SoilT_${c.channel}_C`)];
    const rows = q.rows
      .filter((r) => loggerMs(r.TIMESTAMP) >= since)
      .map((r) => ({ t: r.TIMESTAMP.replace(" ", "T") + "-09:00", ...Object.fromEntries(keep.map((k) => [k, r[k] ?? null])) }));
    writeFileSync(new URL(`${st.id}.json`, out), JSON.stringify({ id: st.id, file: q.file, timezone: "AKST (UTC-9)", columns: keep, rows }));

    const c = record.completeness;
    console.log(
      `${st.id}: ${q.rows.length} quarter-hours ${record.first} to ${record.last} (${c ? ((100 * c.received) / c.expected).toFixed(1) : "-"}% complete), ` +
        `${rows.length} in the last 7 days; battery column ${record.battery?.column ?? "none"} (HrlyDiag has ${d.names.filter((n) => /batt/i.test(n)).join(", ") || "no Batt* columns"})`,
    );
  } catch (e) {
    console.warn(`${st.id}: record failed: ${e.message}`);
  }
}

try {
  writeFileSync(new URL("tle.txt", out), await fetchTle(SATELLITES));
  console.log("TLE: CelesTrak ok");
} catch (e) {
  console.warn(`TLE: ${e.message}; the site falls back to the bundled snapshot`);
}

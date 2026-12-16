// Prepare the data files the GitHub Pages build reads instead of the Worker API.
// Run by .github/workflows/pages.yml every hour; also runnable by hand: node scripts/build-static-data.mjs
// Writes into dist/data/live/: stations.json (latest values), <STATION>.json (7 days), tle.txt.
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { latest, series, fetchTle } from "../worker/data.js";
import { SATELLITES } from "../web/src/satellite-catalog.js";

const out = new URL("../dist/data/live/", import.meta.url);
mkdirSync(out, { recursive: true });
const { stations } = JSON.parse(readFileSync(new URL("../web/public/data/stations.json", import.meta.url)));

const live = await Promise.all(stations.map(latest));
writeFileSync(new URL("stations.json", out), JSON.stringify({ written: new Date().toISOString(), live }));
for (const l of live) console.log(`${l.id}: ${l.time ?? "no data"} air ${l.air_c ?? "-"} C, batt ${l.batt_v ?? "-"} V ${l.error ?? ""}`);

for (const st of stations) {
  try {
    const s = await series(st, 7);
    writeFileSync(new URL(`${st.id}.json`, out), JSON.stringify(s));
    console.log(`${st.id}: ${s.rows.length} records over 7 days`);
  } catch (e) {
    console.warn(`${st.id}: series failed: ${e.message}`);
  }
}

try {
  writeFileSync(new URL("tle.txt", out), await fetchTle(SATELLITES));
  console.log("TLE: CelesTrak ok");
} catch (e) {
  console.warn(`TLE: ${e.message}; the site falls back to the bundled snapshot`);
}

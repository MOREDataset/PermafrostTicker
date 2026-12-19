import test from "node:test";
import assert from "node:assert/strict";
import { inflateRawSync } from "node:zlib";
import { createHash } from "node:crypto";
import { buildRecord, recordCsv } from "../worker/record.js";
import * as R from "../worker/dataset.js";
import { zip, crc32 } from "../worker/zip.js";
import { assembleRelease } from "../worker/release.js";
import { ATTRIBUTION } from "../web/src/config.js";

const st = {
  id: "TEST01",
  name: "Test station, one",
  region: "Northern Foothills, Brooks Range",
  lat: 68.1,
  lon: -149.4,
  elev_ft: 1000,
  position: { status: "proposed" },
  location_note: "Field GPS, proposed.",
  note: "A note with a comma, and a \"quote\".",
  soil_channels: [
    { channel: 1, depth_cm: 0 },
    { channel: 2, depth_cm: 15 },
  ],
};

/** n quarter-hours from `from` (AKST, the end of the first quarter-hour), skipping the indices in `drop`. */
function rows(from, n, drop = new Set()) {
  const out = [];
  const t0 = Date.parse(from + "-09:00");
  for (let i = 0; i < n; i++) {
    if (drop.has(i)) continue;
    const t = new Date(t0 + i * 15 * 60000 - 9 * 3600000).toISOString().slice(0, 19).replace("T", " ");
    out.push({ TIMESTAMP: t, AirT_Primary_C: -10 + (i % 4), AirT_Secondary_C: 5, RH: 80, SoilT_1_C: -1, SoilT_2_C: -0.5 });
  }
  return out;
}

// three days: 1 Dec full, 2 Dec silent, 3 Dec full
const day3 = rows("2026-12-01T00:15:00", 96 * 3, new Set(Array.from({ length: 96 }, (_, k) => 96 + k)));
const record = buildRecord(st, day3, [], []);

test("version stamps and CSV cells", () => {
  assert.equal(R.versionOf("2026-12-19T22:17:03.120Z"), "2026-12-19T2217Z");
  assert.equal(R.cell(null), "");
  assert.equal(R.cell(NaN), "");
  assert.equal(R.cell(-1.5), "-1.5");
  assert.equal(R.cell('a, "b"'), '"a, ""b"""');
  assert.equal(R.csv(["x", "y"], [[1, null]]), "x,y\n1,\n");
});

test("daily table: every day listed, silent days blank, second air sensor left out", () => {
  const d = R.dailyTable(st, record);
  assert.deepEqual(d.head.slice(0, 6), ["date_akst", "quarter_hours", "air_mean_c", "air_min_c", "air_max_c", "rh_mean_pct"]);
  assert.ok(!d.head.some((h) => h.startsWith("air2")));
  assert.equal(d.head.at(-1), "masked");
  assert.deepEqual(d.rows.map((r) => r[0]), ["2026-12-01", "2026-12-02", "2026-12-03"]);
  assert.deepEqual(d.rows.map((r) => r[1]), [96, 0, 96]);
  assert.equal(d.rows[0][2], -8.5); // mean of -10, -9, -8, -7
  assert.equal(d.rows[0][3], -10);
  assert.equal(d.rows[0][4], -7);
  assert.equal(d.rows[1][2], null);
  assert.equal(d.rows[0][d.head.indexOf("soil_15cm_mean_c")], -0.5);
});

test("expert-confirmed faults are blanked for the day and named", () => {
  const masks = [{ id: "TEST01/soil_15/2026-12-03T05", key: "soil_15", depth_cm: 15, days: ["2026-12-03"] }];
  const d = R.dailyTable(st, record, masks);
  const i = d.head.indexOf("soil_15cm_mean_c");
  assert.equal(d.rows[2][i], null);
  assert.equal(d.rows[2][i + 1], null);
  assert.equal(d.rows[2].at(-1), "soil_15cm");
  assert.equal(d.rows[0][i], -0.5); // other days untouched
  assert.equal(d.maskedValues, 1);
  const h = R.hourlyTable(st, record, masks);
  const j = h.head.indexOf("soil_15cm_c");
  const on3 = h.rows.filter((r) => r[0].startsWith("2026-12-03"));
  assert.equal(on3.length, 24);
  assert.ok(on3.every((r) => r[j] === null && r.at(-1) === "soil_15cm"));
});

test("hourly table: a regular grid of hours with AKST and UTC labels", () => {
  const h = R.hourlyTable(st, record);
  assert.deepEqual(h.head, ["hour_start_akst", "hour_start_utc", "air_c", "rh_pct", "soil_0cm_c", "soil_15cm_c", "masked"]);
  assert.equal(h.rows.length, 72);
  assert.deepEqual(h.rows[0].slice(0, 3), ["2026-12-01 00:00", "2026-12-01T09:00Z", -8.5]);
  assert.equal(h.rows[30][2], null); // 2 Dec 06:00, silent
});

test("coverage and the station table", () => {
  const c = R.coverage(st, record);
  assert.equal(c.days, 3);
  assert.equal(c.days_with_data, 2);
  assert.deepEqual(c.n, [96, 0, 96]);
  assert.equal(c.complete_days.air, 2);
  assert.equal(c.complete_days.all_soil, 2);
  const decisions = { stations: { TEST01: { sensor_depths: { status: "checked", summary: "The sensor labelled 15 cm sits about 6 cm deep (4–11 cm).", sensors: [{ verdict: "as_labelled" }, { verdict: "shallower" }] } } } };
  const t = R.stationsTable([st], new Map([[st.id, record]]), decisions);
  const line = R.csv(t.head, t.rows).split("\n")[1];
  assert.match(line, /^TEST01,"Test station, one","Northern Foothills, Brooks Range",68\.1,-149\.4,"field GPS, proposed/);
  assert.match(line, /,"Field GPS, proposed\. A note with a comma, and a ""quote""\."$/);
  const issues = R.knownIssues([st], decisions);
  assert.deepEqual(issues.map((i) => i.topic), ["sensor depths", "position"]);
  assert.equal(issues[0].unconfirmed, true);
});

test("citation: text and BibTeX carry the version and the access date", () => {
  const c = R.citation({ cite: ATTRIBUTION.citation, version: "2026-12-19T2217Z", url: "https://example.org/data.html", accessed: "2026-12-20T08:00:00Z" });
  assert.match(c.text, /^GEOTITAN \(2026\)\. .+\. Version 2026-12-19T2217Z\. https:\/\/example\.org\/data\.html \(accessed 20 Dec 2026\)\.$/);
  assert.match(c.bibtex, /^@misc\{geotitan_station_data_20261219,/);
  assert.match(c.bibtex, /urldate {6}= \{2026-12-20\}/);
});

/** Read every entry of a ZIP back: name -> content (stored or deflated). */
function unzip(buf) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  const out = new Map();
  for (let k = 0; k < count; k++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const at = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
    const body = buf.subarray(start, start + size);
    const data = method === 8 ? inflateRawSync(body) : Buffer.from(body);
    assert.equal(crc32(data), crc, name);
    out.set(name, data);
    p += 46 + nameLen;
  }
  return out;
}

test("ZIP: CRC-32 check value and a round trip", () => {
  assert.equal(crc32(Buffer.from("123456789")), 0xcbf43926);
  const files = [
    { name: "folder/a.csv", data: "x,y\n" + "1,2\n".repeat(500) },
    { name: "folder/ü.txt", data: "é" },
  ];
  const back = unzip(zip(files, { mtime: new Date("2026-12-19T22:17:00Z") }));
  assert.deepEqual([...back.keys()], files.map((f) => f.name));
  assert.equal(back.get("folder/a.csv").toString(), files[0].data);
  assert.equal(back.get("folder/ü.txt").toString(), "é");
});

test("the release: checksums, data package and ZIP agree with the files", () => {
  const written = "2026-12-19T22:17:03.000Z";
  const { files, archive, release } = assembleRelease({
    stations: [st],
    records: new Map([[st.id, record]]),
    decisions: { stations: {} },
    quarterCsv: new Map([[st.id, recordCsv(st, day3)]]),
    written,
    homepage: "https://example.org/data.html",
    cite: ATTRIBUTION.citation,
  });
  assert.deepEqual(files.map((f) => f.path), [
    "GEOTITAN_TEST01_daily.csv", "GEOTITAN_TEST01_hourly.csv", "GEOTITAN_TEST01_quarter_hourly.csv",
    "stations.csv", "README.md", "datapackage.json", "SHA256SUMS.txt",
  ]);
  for (const f of files) assert.equal(f.sha256, createHash("sha256").update(f.buf).digest("hex"));
  const sums = files.at(-1).buf.toString().trim().split("\n");
  assert.equal(sums.length, files.length - 1);
  const pkg = JSON.parse(files.find((f) => f.path === "datapackage.json").buf);
  assert.equal(pkg.version, "2026-12-19T2217Z");
  for (const r of pkg.resources) {
    const f = files.find((x) => x.path === r.path);
    assert.equal(r.hash, `sha256:${f.sha256}`);
    assert.equal(r.bytes, f.bytes);
    if (r.schema) assert.deepEqual(r.schema.fields.map((x) => x.name), f.buf.toString().split("\n")[0].split(","));
  }
  const inside = unzip(archive);
  assert.equal(inside.size, files.length);
  for (const f of files) assert.ok(inside.get(`GEOTITAN_station_data_2026-12-19T2217Z/${f.path}`).equals(f.buf));
  assert.equal(release.zip.download_as, "GEOTITAN_station_data_2026-12-19T2217Z.zip");
  assert.deepEqual(release.stations[0].coverage.n, [96, 0, 96]);
  assert.match(files.find((f) => f.path === "README.md").buf.toString(), /Version 2026-12-19T2217Z, built 19 Dec 2026 22:17 UTC/);
});

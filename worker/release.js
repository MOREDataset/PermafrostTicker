// Puts the research download together (Node only: checksums and the ZIP). The tables, the methods note
// and the data package description come from worker/dataset.js; scripts/build-static-data.mjs writes the
// result into dist/data/release/.
import { createHash } from "node:crypto";
import * as R from "./dataset.js";
import { zip } from "./zip.js";

export const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/**
 * @param {object} o
 * @param {object[]} o.stations            web/public/data/stations.json stations
 * @param {Map<string, object>} o.records  station id -> record (worker/record.js buildRecord)
 * @param {object} o.decisions             decisions.json (sensor_depths per station)
 * @param {Object<string, object[]>} o.masksBy  station id -> expert-confirmed fault masks (learn.js faultMasks)
 * @param {Map<string, string>} o.quarterCsv    station id -> quarter-hour CSV (record.js recordCsv)
 * @param {string} o.written               build time, ISO
 * @param {string} o.homepage              URL of the data page
 * @param {object} o.cite                  ATTRIBUTION.citation (web/src/config.js)
 * @returns {{ files: {path, bytes, sha256, kind, station?, buf}[], archive: Buffer, release: object }}
 */
export function assembleRelease({ stations, records, decisions, masksBy = {}, quarterCsv = new Map(), written, homepage, cite }) {
  const version = R.versionOf(written);
  const files = [];
  const put = (path, text, extra) => {
    const buf = Buffer.from(text, "utf8");
    files.push({ path, bytes: buf.length, sha256: sha256(buf), buf, ...extra });
  };
  const withData = stations.filter((st) => records.get(st.id)?.daily);
  for (const st of withData) {
    const record = records.get(st.id);
    const masks = masksBy[st.id] || [];
    const name = R.fileNames(st.id);
    const d = R.dailyTable(st, record, masks);
    put(name.daily, R.csv(d.head, d.rows), { kind: "daily", station: st.id });
    const h = R.hourlyTable(st, record, masks);
    put(name.hourly, R.csv(h.head, h.rows), { kind: "hourly", station: st.id });
    if (quarterCsv.has(st.id)) put(name.quarter, quarterCsv.get(st.id), { kind: "quarter", station: st.id });
  }
  const t = R.stationsTable(stations, records, decisions);
  put("stations.csv", R.csv(t.head, t.rows), { kind: "stations" });
  put("README.md", R.readme({ version, written, homepage, stations, records, decisions, masksBy, cite }), { kind: "readme" });
  put("datapackage.json", JSON.stringify(R.dataPackage({ version, written, homepage, stations, files, cite }), null, 2) + "\n", { kind: "package" });
  put("SHA256SUMS.txt", R.checksums(files), { kind: "checksums" });

  const folder = `${R.PREFIX}_station_data_${version}`;
  const archive = zip(
    files.map((f) => ({ name: `${folder}/${f.path}`, data: f.buf })),
    { mtime: new Date(written) },
  );
  const masked = Object.values(masksBy).reduce((n, m) => n + m.length, 0);
  const release = {
    version,
    written,
    homepage,
    zip: { path: R.ZIP_NAME, bytes: archive.length, sha256: sha256(archive), download_as: `${folder}.zip` },
    files: files.map(({ buf, ...f }) => f),
    stations: stations.map((st) => {
      const sd = decisions?.stations?.[st.id]?.sensor_depths;
      const record = records.get(st.id);
      return {
        id: st.id,
        region: st.region,
        position: st.position?.status || "listed",
        depths: st.soil_channels.map((c) => c.depth_cm),
        coverage: record?.daily ? R.coverage(st, record) : null,
        depth_check: sd ? { status: sd.status, summary: sd.summary, short: R.depthShort(sd) } : null,
      };
    }),
    issues: R.knownIssues(stations, decisions),
    masked,
    citation: cite,
  };
  return { files, archive, release };
}

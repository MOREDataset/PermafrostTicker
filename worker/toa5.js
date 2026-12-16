// Parse Campbell Scientific TOA5 text (the station .dat files) into rows.
//
// A TOA5 file has four header lines:
//   1. file info ("TOA5","station","CR1000X",...)
//   2. field names
//   3. units
//   4. processing ("Smp","Avg",...)
// followed by CSV records. We usually read only the file's head (for the names) and its
// tail (for the latest records), so the tail may start in the middle of a line.

/** Split one CSV line, removing double quotes around fields. */
export function splitCsv(line) {
  const out = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      quoted = !quoted;
    } else if (ch === "," && !quoted) {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

/** Field names and units from the first part of a TOA5 file. */
export function parseHeader(headText) {
  const lines = headText.split(/\r?\n/);
  if (lines.length < 4 || !lines[0].startsWith('"TOA5"')) {
    throw new Error("not a TOA5 file");
  }
  return {
    info: splitCsv(lines[0]),
    names: splitCsv(lines[1]),
    units: splitCsv(lines[2]),
  };
}

const NUMBER = /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/;

/**
 * Records from the tail of a TOA5 file.
 * @param {string} tailText  text from somewhere in the file to its end
 * @param {string[]} names   field names from parseHeader
 * @param {boolean} startsMidLine  true when tailText does not begin at a line start
 * @returns {Array<Object>} one object per record; "NAN" and non-numbers become null,
 *          except TIMESTAMP, which stays a string ("YYYY-MM-DD HH:MM:SS", logger time)
 */
export function parseRecords(tailText, names, startsMidLine = true) {
  const lines = tailText.split(/\r?\n/);
  if (startsMidLine) lines.shift(); // first line is probably cut
  const rows = [];
  for (const line of lines) {
    if (!line || !line.startsWith('"20')) continue; // header lines and partial lines
    const f = splitCsv(line);
    if (f.length !== names.length) continue;
    const row = {};
    for (let i = 0; i < names.length; i++) {
      const v = f[i];
      if (names[i] === "TIMESTAMP") row.TIMESTAMP = v;
      else row[names[i]] = NUMBER.test(v) ? Number(v) : null;
    }
    rows.push(row);
  }
  // drop duplicate time stamps (keep the last) and sort by time
  const byTime = new Map();
  for (const r of rows) byTime.set(r.TIMESTAMP, r);
  return [...byTime.values()].sort((a, b) => (a.TIMESTAMP < b.TIMESTAMP ? -1 : 1));
}

/** Data file names in an Apache directory listing that belong to a station. */
export function listingNames(html, station) {
  const names = new Set();
  for (const m of html.matchAll(/href="([^"?/][^"/]*\.dat)"/g)) {
    const n = decodeURIComponent(m[1]);
    if (n.startsWith(`${station}_`)) names.add(n);
  }
  return [...names].sort();
}

/** Blank values outside plausible ranges (open sensor channels read -110 C, etc.). */
export const QC = { air: [-55, 70], soil: [-50, 70], rh: [0, 100], batt: [10.5, 15] };

export function qc(rows) {
  const inRange = (v, [lo, hi]) => (v == null || v < lo || v > hi ? null : v);
  for (const r of rows) {
    for (const k of Object.keys(r)) {
      if (k.startsWith("AirT") || k.startsWith("DewPoint")) r[k] = k.includes("_F") ? r[k] : inRange(r[k], QC.air);
      else if (k.startsWith("SoilT")) r[k] = k.includes("_F") ? r[k] : inRange(r[k], QC.soil);
      else if (k.startsWith("Batt_V")) r[k] = inRange(r[k], QC.batt);
    }
    // RH = 0 only occurs as a dead-sensor reading
    if ("RH" in r && (r.RH == null || r.RH <= QC.rh[0] || r.RH > QC.rh[1])) r.RH = null;
  }
  return rows;
}

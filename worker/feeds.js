// Station status for other tools, rebuilt with the site every hour (scripts/build-static-data.mjs):
//   stations.geojson  points with the latest values and priority, for ArcGIS, QGIS and web maps
//   stations.kml      the same for Google Earth and ATAK, one coloured pin per priority
//   alerts.xml        an Atom feed of priority changes (a station going to Watch or Act, or back to OK),
//                     so people can follow the network in a feed reader, Outlook, Slack or Teams
//   alerts.json       the feed's memory between builds: each station's last level and recent entries
// Plain JavaScript with no browser or Node APIs, so the unit tests can run it directly.
import { PRIORITY } from "../web/src/lib/decision-text.js";

const RANK = { critical: 0, high: 1, medium: 2, low: 3 };
const HEALTH_LEVEL = { red: "high", orange: "medium", green: "low" };
export const MAX_ENTRIES = 60;
// KML colours are aabbggrr; the same red / amber / green as the globe's Network status
const KML_STYLE = { critical: "ff615fff", high: "ff615fff", medium: "ff3aa5f0", low: "ff6abf3f" };

const round = (v, d) => (v == null || Number.isNaN(v) ? null : Math.round(v * 10 ** d) / 10 ** d);
const xml = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);
const span = (min) => (min < 90 ? `${min} min` : min < 48 * 60 ? `${(min / 60).toFixed(1)} h` : `${(min / 1440).toFixed(1)} days`);

/** A station's priority: the decision tools when they ran, otherwise the live health colour (as on the globe). */
export function priorityOf(id, live, decisions) {
  const d = decisions?.stations?.[id]?.priority;
  if (d?.level) return { level: d.level, reasons: d.reasons || [] };
  if (live?.health) return { level: HEALTH_LEVEL[live.health] || "medium", reasons: live.health === "green" ? [] : [live.health_reason].filter(Boolean) };
  return { level: "medium", reasons: ["no live values yet"] };
}

const reportUrl = (siteUrl, id) => `${siteUrl}site.html?station=${encodeURIComponent(id)}`;

/** One row per station, most urgent first: everything the three files say about it. */
export function statusRows({ stations, live = [], decisions = null, siteUrl }) {
  const L = new Map(live.filter((l) => l?.id).map((l) => [l.id, l]));
  return stations
    .map((s) => {
      const l = L.get(s.id) || null;
      const p = priorityOf(s.id, l, decisions);
      const soil = l?.soil_c ? Object.fromEntries(Object.entries(l.soil_c).map(([k, v]) => [k, round(v, 2)])) : {};
      return {
        id: s.id,
        region: s.region,
        lat: s.lat,
        lon: s.lon,
        elev_m: s.elev_ft != null ? Math.round(s.elev_ft * 0.3048) : null,
        position: s.position?.status || "listed",
        connectivity: s.connectivity || null,
        level: p.level,
        priority: PRIORITY[p.level]?.label || p.level,
        reasons: p.reasons,
        last_record: l?.time || null,
        age_min: l?.age_min ?? null,
        air_c: round(l?.air_c, 2),
        rh_pct: round(l?.rh_pct, 1),
        battery_v: round(l?.batt_v, 2),
        soil_c: soil,
        report: reportUrl(siteUrl, s.id),
      };
    })
    .sort((a, b) => RANK[a.level] - RANK[b.level] || a.id.localeCompare(b.id));
}

/** GeoJSON FeatureCollection (RFC 7946: WGS84 longitude, latitude, metres). */
export function stationsGeoJSON({ rows, written, siteUrl }) {
  return {
    type: "FeatureCollection",
    name: "GEOTITAN station status",
    generated: written,
    source: `${siteUrl}data.html`,
    note: "Provisional data, rebuilt hourly. Logger times are Alaska Standard Time (UTC-9).",
    features: rows.map((r) => {
      const { lat, lon, elev_m, soil_c, reasons, ...props } = r;
      const soil = Object.fromEntries(Object.entries(soil_c).map(([d, v]) => [`soil_${d}cm_c`, v]));
      return {
        type: "Feature",
        id: r.id,
        geometry: { type: "Point", coordinates: elev_m != null ? [lon, lat, elev_m] : [lon, lat] },
        properties: { ...props, reasons: reasons.join("; "), elev_m, ...soil },
      };
    }),
  };
}

const num = (v, d) => `${v < 0 ? "−" : ""}${Math.abs(v).toFixed(d)}`;
function valuesLine(r) {
  const parts = [];
  if (r.air_c != null) parts.push(`air ${num(r.air_c, 1)} °C`);
  for (const [d, v] of Object.entries(r.soil_c)) if (v != null) parts.push(`soil ${d} cm ${num(v, 1)} °C`);
  if (r.battery_v != null) parts.push(`battery ${r.battery_v.toFixed(2)} V`);
  return parts.join(" · ");
}

/** KML 2.2 with one style per priority; descriptions are plain text so ATAK and Google Earth show the same. */
export function stationsKml({ rows, written, siteUrl }) {
  const styles = Object.entries(KML_STYLE)
    .map(([lvl, colour]) => `<Style id="${lvl}"><IconStyle><color>${colour}</color><scale>1.1</scale><Icon><href>https://maps.google.com/mapfiles/kml/shapes/placemark_circle.png</href></Icon></IconStyle><LabelStyle><scale>0.9</scale></LabelStyle></Style>`)
    .join("\n    ");
  const marks = rows
    .map((r) => {
      const desc = [
        `${r.priority}${r.reasons.length ? `: ${r.reasons.join("; ")}` : ""}`,
        valuesLine(r),
        r.last_record ? `Last record ${r.last_record.slice(0, 16).replace("T", " ")} AKST${r.age_min != null ? ` (${span(r.age_min)} before this file)` : ""}` : "No live values",
        r.position !== "listed" ? `Position: ${r.position}` : "",
        `Site report: ${r.report}`,
      ].filter(Boolean);
      const alt = r.elev_m != null ? `,${r.elev_m}` : "";
      return `<Placemark id="${xml(r.id)}">
      <name>${xml(r.id)}</name>
      <Snippet maxLines="1">${xml(r.priority)} · ${xml(r.region)}</Snippet>
      <description>${xml(desc.join("\n"))}</description>
      <styleUrl>#${r.level}</styleUrl>
      <ExtendedData>${["region", "priority", "air_c", "battery_v", "last_record", "report"].map((k) => `<Data name="${k}"><value>${xml(r[k])}</value></Data>`).join("")}</ExtendedData>
      <Point><altitudeMode>clampToGround</altitudeMode><coordinates>${r.lon},${r.lat}${alt}</coordinates></Point>
    </Placemark>`;
    })
    .join("\n    ");
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>GEOTITAN stations</name>
    <description>${xml(`Status of the UND Alaska Permafrost Network stations along the Dalton Highway, built ${written}. Provisional data, rebuilt hourly: ${siteUrl}`)}</description>
    ${styles}
    ${marks}
  </Document>
</kml>
`;
}

/** Stable key of a reason, so "battery daily low 11.23 V" and "... 11.18 V" count as the same alert. */
const reasonKey = (reasons) =>
  reasons
    .map((r) => r.toLowerCase().replace(/[−-]?\d+(\.\d+)?/g, "#").replace(/\s+/g, " ").trim())
    .sort()
    .join("|");

/**
 * Compare this build's priorities with the previous build's (alerts.json) and add an entry for each change.
 * The first build with no memory lists every station that is not OK, so a new subscriber sees the state.
 * @returns {object} the new alerts.json: { updated, levels: {id: {level, key}}, entries: [...] }
 */
export function updateAlerts({ rows, previous = null, written, siteUrl }) {
  const before = previous?.levels || null;
  const fresh = [];
  const levels = {};
  for (const r of rows) {
    const key = reasonKey(r.reasons);
    levels[r.id] = { level: r.level, key };
    const was = before?.[r.id];
    let kind = null;
    if (!before) kind = r.level === "low" ? null : "status";
    else if (!was) kind = r.level === "low" ? null : "status";
    else if (was.level !== r.level) kind = RANK[r.level] < RANK[was.level] ? "worse" : r.level === "low" ? "cleared" : "better";
    else if (r.level !== "low" && was.key !== key) kind = "reason";
    if (!kind) continue;
    const from = was ? PRIORITY[was.level]?.label : null;
    const title =
      kind === "cleared"
        ? `${r.id}: back to OK`
        : `${r.id}: ${r.priority}${r.reasons.length ? `, ${r.reasons[0]}` : ""}`;
    const summary = [
      kind === "cleared" ? `Nothing at ${r.id} needs a visit any more (was ${from}).` : `${r.priority}${from && from !== r.priority ? ` (was ${from})` : ""}: ${r.reasons.join("; ") || "no reason given"}.`,
      valuesLine(r) ? `${valuesLine(r)}.` : "",
      r.last_record ? `Last record ${r.last_record.slice(0, 16).replace("T", " ")} AKST.` : "",
    ]
      .filter(Boolean)
      .join(" ");
    fresh.push({ id: `${r.id}-${written}`, station: r.id, kind, level: r.level, title, summary, link: r.report, time: written });
  }
  // newest first; within one build, most urgent first
  const entries = [...fresh, ...(previous?.entries || [])].slice(0, MAX_ENTRIES);
  return { updated: written, feed: `${siteUrl}data/live/alerts.xml`, levels, entries };
}

/** Atom 1.0 (RFC 4287). Entry ids are tag URIs, so a reader shows each change once. */
export function alertsAtom({ alerts, siteUrl }) {
  const host = new URL(siteUrl).host;
  const tag = (s) => `tag:${host},2026:geotitan/${encodeURIComponent(s)}`;
  const entries = alerts.entries
    .map(
      (e) => `  <entry>
    <id>${xml(tag(e.id))}</id>
    <title>${xml(e.title)}</title>
    <updated>${xml(e.time)}</updated>
    <link rel="alternate" type="text/html" href="${xml(e.link)}"/>
    <category term="${xml(e.level)}" label="${xml(PRIORITY[e.level]?.label || e.level)}"/>
    <summary>${xml(e.summary)}</summary>
  </entry>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <id>${xml(tag("alerts"))}</id>
  <title>GEOTITAN station alerts</title>
  <subtitle>Priority changes at the UND Alaska Permafrost Network stations: a station going to Watch or Act, or back to OK. Checked every hour.</subtitle>
  <updated>${xml(alerts.entries[0]?.time || alerts.updated)}</updated>
  <link rel="self" type="application/atom+xml" href="${xml(alerts.feed)}"/>
  <link rel="alternate" type="text/html" href="${xml(siteUrl)}"/>
  <author><name>GEOTITAN</name></author>
${entries}
</feed>
`;
}

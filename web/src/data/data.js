// GEOTITAN data page: the research download that the hourly build writes into data/release/
// (worker/release.js): what is in it, how complete each station's record is, how to read it in Python
// or MATLAB, the methods (from the README.md inside the ZIP, so the two never differ) and a citation.
import "../shared.css";
import "../site/site.css";
import "./data.css";
import { asset } from "../data.js";
import { initTheme } from "../lib/theme.js";
import { footerHtml } from "../config.js";
import { esc, $, dmy, copy, download } from "../site/util.js";
import { availabilityChart, cellAt, LEVELS, FULL, PER_DAY } from "../lib/availability.js";
import { section, mdToHtml } from "../lib/minimd.js";
import { citation, count, fileNames, humanDate } from "../../../worker/dataset.js";

initTheme($("theme-toggle"));
$("rp-foot").innerHTML = footerHtml();
const main = $("data");
const REL = (p) => asset(`data/release/${p}`);
const abs = (p) => new URL(REL(p), location.href).href;
const DAY_MS = 86_400_000;

const size = (b) => (b == null ? "" : b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);
const POSITION = { listed: "station list", proposed: "field GPS, proposed", approximate: "approximate" };
const localDay = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const span = (a, b) => (a.slice(0, 4) === b.slice(0, 4) ? `${dmy(a, { year: false })} to ${dmy(b)}` : `${dmy(a)} to ${dmy(b)}`);

const LIVE = (p) => new URL(asset(`data/live/${p}`), location.href).href;
function feedItem(file, label, use) {
  const url = LIVE(file);
  return `<li><div class="feed-head"><b>${esc(label)}</b> <a class="mono" href="${esc(url)}">${esc(file)}</a>
    <button class="ghost" type="button" data-copy-url="${esc(url)}" aria-label="${esc(`Copy address of the ${label}`)}">Copy address</button></div>
    <p>${esc(use)}</p></li>`;
}

try {
  const get = (p, as) =>
    fetch(REL(p), { cache: "no-cache" }).then((r) => {
      if (!r.ok) throw new Error(`${p}: HTTP ${r.status}`);
      return r[as]();
    });
  const [rel, md] = await Promise.all([get("release.json", "json"), get("README.md", "text").catch(() => "")]);
  render(rel, md);
  // the page is drawn after the files arrive, so a link to one of its sections (data.html#live) scrolls here
  if (location.hash) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
} catch (e) {
  main.innerHTML = `<section class="card"><h1>Station data for research</h1>
    <p class="error">The data files are not available right now (${esc(e.message)}). They are rebuilt every hour, so try again later.</p></section>`;
}

function render(rel, md) {
  const sts = rel.stations.filter((s) => s.coverage);
  const fileOf = (id, kind) => rel.files.find((f) => f.station === id && f.kind === kind);
  const received = sts.reduce((n, s) => n + s.coverage.received, 0);
  const expected = sts.reduce((n, s) => n + s.coverage.expected, 0);
  const first = sts.map((s) => s.coverage.first_day).sort()[0];
  const last = sts.map((s) => s.coverage.last_day).sort().at(-1);
  const dayCells = sts.reduce((n, s) => n + s.coverage.days, 0);
  const fullDays = sts.reduce((n, s) => n + s.coverage.n.filter((x) => x >= FULL).length, 0);
  const built = `${humanDate(rel.written)} ${rel.written.slice(11, 16)} UTC`;
  const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(a === b ? 0 : 1)}%` : "–");

  main.innerHTML = `
    <section class="card hero data-hero">
      <p class="kicker">Research download</p>
      <h1>Station data for research</h1>
      <p class="hero-sub">Air temperature, relative humidity and soil temperature from ${count(sts.length).toLowerCase()} permafrost stations of the UND Alaska Permafrost Network along the Dalton Highway: quality-checked daily, hourly and quarter-hourly CSV files, with the methods and a suggested citation.</p>
      <div class="dl-main">
        <a class="primary big" href="${esc(REL(rel.zip.path))}" download="${esc(rel.zip.download_as)}">Download all (ZIP, ${size(rel.zip.bytes)})</a>
        <span class="muted">Version <span class="mono">${esc(rel.version)}</span> · built ${esc(built)} · rebuilt every hour</span>
      </div>
      <div class="kpis">
        <div class="kpi"><div class="v">${sts.length}</div><div class="k">stations</div></div>
        <div class="kpi"><div class="v">${esc(span(first, last))}</div><div class="k">record (AKST days)</div></div>
        <div class="kpi"><div class="v">${pct(received, expected)}</div><div class="k">of quarter-hours received</div><div class="s">${received.toLocaleString("en-US")} of ${expected.toLocaleString("en-US")}</div></div>
        <div class="kpi"><div class="v">${pct(fullDays, dayCells)}</div><div class="k">of station-days complete</div><div class="s">${fullDays} of ${dayCells}; 80% of a day's records or more</div></div>
      </div>
      <nav class="toc" aria-label="On this page">
        <a href="#availability">Completeness</a><a href="#stations">Stations and files</a><a href="#use">Python and MATLAB</a><a href="#methods">Methods</a><a href="#live">Maps and alerts</a><a href="#cite">How to cite</a>
      </nav>
    </section>

    <section class="card" id="availability" aria-labelledby="h-av">
      <h2 id="h-av">How complete each record is</h2>
      <p class="lead">One row per station, one column per day (AKST), to the last full day before these files were built.</p>
      <div class="av-wrap" id="av-wrap"></div>
      <p class="av-legend">${LEVELS.map((l) => `<span><i class="sw av-${l.key}"></i>${esc(l.label)}</span>`).join("")}<span class="muted">blank: before the station's first record</span></p>
    </section>

    <section class="card" id="stations" aria-labelledby="h-st">
      <h2 id="h-st">Stations and files</h2>
      <div class="scroll" tabindex="0">
        <table class="data files">
          <thead><tr>
            <th scope="col">Station</th><th scope="col">Record</th><th scope="col">Complete days</th>
            <th scope="col">Soil sensors, labelled</th><th scope="col">Depth check</th><th scope="col">Position</th><th scope="col">CSV files</th>
          </tr></thead>
          <tbody>${sts.map((s) => stationRow(s, fileOf)).join("")}</tbody>
        </table>
      </div>
      <p class="note">Every file is also on its own: ${["README.md", "stations.csv", "datapackage.json", "SHA256SUMS.txt"]
        .map((p) => {
          const f = rel.files.find((x) => x.path === p);
          return f ? `<a href="${esc(REL(p))}" download>${esc(p)}</a> (${size(f.bytes)})` : "";
        })
        .filter(Boolean)
        .join(" · ")}. The depth check reads how temperature changes travel between the sensors; nobody has confirmed its findings in the field yet.</p>
    </section>

    <section class="card" id="use" aria-labelledby="h-use">
      <h2 id="h-use">Read it in Python or MATLAB</h2>
      <p class="lead"><label>Station <select id="snip-st">${sts.map((s) => `<option value="${esc(s.id)}">${esc(s.id)}</option>`).join("")}</select></label>
        The daily file, straight from this site. Blank cells read as missing values.</p>
      <div class="snips">
        <figure class="snip"><figcaption><span>Python (pandas)</span><button class="ghost" type="button" data-copy="py">Copy</button></figcaption><pre class="code" tabindex="0" aria-label="Python code"><code id="snip-py"></code></pre></figure>
        <figure class="snip"><figcaption><span>MATLAB</span><button class="ghost" type="button" data-copy="m">Copy</button></figcaption><pre class="code" tabindex="0" aria-label="MATLAB code"><code id="snip-m"></code></pre></figure>
      </div>
    </section>

    <section class="card md-card" id="methods" aria-labelledby="h-me">
      <h2 id="h-me">Methods</h2>
      ${md ? mdToHtml(section(md, "Methods")) : `<p class="muted">The methods note is in README.md inside the ZIP.</p>`}
      ${md && section(md, "Known issues") ? `<h3>Known issues</h3>${mdToHtml(section(md, "Known issues"))}` : ""}
    </section>

    <section class="card" id="live" aria-labelledby="h-live">
      <h2 id="h-live">Live status for maps and alerts</h2>
      <p class="lead">The same priorities as the globe's Network status, rebuilt every hour, at fixed addresses that other tools can read.</p>
      <ul class="feeds">
        ${feedItem("stations.geojson", "GeoJSON", "ArcGIS Online or Pro (Add layer from URL), QGIS (Add vector layer, protocol HTTP), Leaflet or Mapbox. Points in WGS84 with elevation, priority, reasons, latest air, soil and battery values and a link to each site report.")}
        ${feedItem("stations.kml", "KML", "Google Earth (Add network link, refresh every hour) and ATAK. One pin per station, red for Act, amber for Watch, green for OK.")}
        ${feedItem("alerts.xml", "Alerts feed (Atom)", "A new entry each time a station goes to Watch or Act, or back to OK. Paste the address into a feed reader, Outlook (RSS Feeds), or a Teams or Slack channel's RSS connector to be told without opening the site.")}
      </ul>
      <p class="note">Live status is provisional and is not part of the versioned download above, which is what to cite.</p>
    </section>

    <section class="card" id="cite" aria-labelledby="h-ci">
      <h2 id="h-ci">How to cite</h2>
      <div id="cite-box"></div>
    </section>`;

  drawAvailability(rel, sts);
  snippets(sts);
  cite(rel);
}

function stationRow(s, fileOf) {
  const c = s.coverage;
  const d = s.depth_check;
  const odd = d && d.status === "checked" && d.short !== "as labelled";
  const files = [
    ["daily", "Daily"],
    ["hourly", "Hourly"],
    ["quarter", "15-min"],
  ]
    .map(([k, label]) => {
      const f = fileOf(s.id, k);
      return f ? `<a href="${esc(REL(f.path))}" download>${label}</a> <span class="muted">${size(f.bytes)}</span>` : "";
    })
    .filter(Boolean)
    .join("<br>");
  return `<tr>
    <td><a href="${esc(asset(`site.html?station=${encodeURIComponent(s.id)}`))}"><b>${esc(s.id)}</b></a><br><span class="muted">${esc(s.region)}</span></td>
    <td>${esc(span(c.first_day, c.last_day))}<br><span class="muted">${c.days} days</span></td>
    <td>air ${c.complete_days.air}<br><span class="muted">all soil ${c.complete_days.all_soil}</span></td>
    <td>${s.depths.map((x) => `${x}`).join(", ")} cm</td>
    <td>${d ? `<span class="${odd ? "flagtext" : ""}">${esc(d.short)}</span>` : "–"}</td>
    <td>${esc(POSITION[s.position] || s.position)}</td>
    <td class="files-cell">${files}</td>
  </tr>`;
}

function drawAvailability(rel, sts) {
  const wrap = $("av-wrap");
  // every row runs to the last full day (AKST) before the build: a station that has gone silent shows
  // its silence, and the day still in progress is left out
  const endMs = Date.parse(`${new Date(Date.parse(rel.written) - 9 * 3600e3).toISOString().slice(0, 10)}T00:00:00Z`) - DAY_MS;
  const rows = sts
    .map((s) => {
      const t0 = Date.parse(`${s.coverage.first_day}T00:00:00Z`);
      const days = Math.round((endMs - t0) / DAY_MS) + 1;
      const n = Array.from({ length: Math.max(0, days) }, (_, k) => s.coverage.n[k] ?? 0);
      return { id: s.id, first_day: s.coverage.first_day, n };
    })
    .filter((r) => r.n.length);
  const draw = () => {
    const width = Math.max(320, Math.min(1100, wrap.clientWidth || 900));
    const chart = availabilityChart(rows, { width, labelW: width < 520 ? 56 : 64, rowH: width < 520 ? 14 : 16 });
    wrap.innerHTML = chart.svg + `<div class="hovertip" hidden></div>`;
    const svg = wrap.querySelector("svg");
    const tip = wrap.querySelector(".hovertip");
    if (!svg) return;
    svg.addEventListener("pointermove", (e) => {
      const r = svg.getBoundingClientRect();
      const x = ((e.clientX - r.left) / r.width) * chart.width;
      const y = ((e.clientY - r.top) / r.height) * chart.height;
      const hit = cellAt(chart, x, y);
      if (!hit || hit.n == null) {
        tip.hidden = true;
        return;
      }
      tip.innerHTML = `<div class="when">${esc(hit.row)} · ${esc(dmy(hit.day, { weekday: true }))}</div>${hit.n === 0 ? "no records" : `${hit.n} of ${PER_DAY} quarter-hours${hit.n >= FULL ? "" : " (incomplete)"}`}`;
      tip.hidden = false;
      const left = e.clientX - wrap.getBoundingClientRect().left;
      tip.style.left = `${Math.min(Math.max(0, left + 12), wrap.clientWidth - 170)}px`;
      tip.style.top = `${e.clientY - wrap.getBoundingClientRect().top + 14}px`;
    });
    svg.addEventListener("pointerleave", () => (tip.hidden = true));
  };
  draw();
  let w = wrap.clientWidth;
  new ResizeObserver(() => {
    if (Math.abs(wrap.clientWidth - w) < 8) return;
    w = wrap.clientWidth;
    draw();
  }).observe(wrap);
}

function snippets(sts) {
  const sel = $("snip-st");
  const text = { py: "", m: "" };
  const update = () => {
    const name = fileNames(sel.value).daily;
    const url = abs(name);
    text.py = `import pandas as pd

url = "${url}"
d = pd.read_csv(url, parse_dates=["date_akst"], index_col="date_akst")
d[["air_mean_c", "soil_15cm_mean_c"]].plot(ylabel="°C")`;
    text.m = `url = "${url}";
file = websave("${name}", url);
T = readtimetable(file);   % row times: date_akst
plot(T.date_akst, [T.air_mean_c T.soil_15cm_mean_c]); ylabel("°C")
legend("air", "soil, 15 cm label")`;
    $("snip-py").textContent = text.py;
    $("snip-m").textContent = text.m;
  };
  sel.addEventListener("change", update);
  update();
  main.querySelectorAll("[data-copy-url]").forEach((b) => b.addEventListener("click", () => copy(b.dataset.copyUrl, b)));
  main.querySelectorAll("[data-copy]").forEach((b) => b.addEventListener("click", () => copy(text[b.dataset.copy], b)));
}

function cite(rel) {
  const c = citation({ cite: rel.citation, version: rel.version, url: rel.homepage, accessed: localDay() });
  const box = $("cite-box");
  box.innerHTML = `
    <p class="cite-text" id="cite-text">${esc(c.text)}</p>
    <div class="downloads"><button class="ghost" type="button" id="cite-copy">Copy citation</button><button class="ghost" type="button" id="bib-copy">Copy BibTeX</button><button class="ghost" type="button" id="bib-dl">Download .bib</button></div>
    <details class="bib"><summary>BibTeX</summary><pre class="code" tabindex="0" aria-label="BibTeX entry"><code>${esc(c.bibtex)}</code></pre></details>
    <p>${esc(rel.citation.acknowledge)}</p>
    <p class="note">The version names the hourly build; keep the ZIP you used, and its SHA-256 checksums identify the exact files. ${esc(rel.citation.terms)} Questions and corrections: <a href="${esc(rel.citation.contact)}" target="_blank" rel="noopener">GitHub issues ↗</a></p>`;
  $("cite-copy").addEventListener("click", (e) => copy(c.text, e.currentTarget));
  $("bib-copy").addEventListener("click", (e) => copy(c.bibtex, e.currentTarget));
  $("bib-dl").addEventListener("click", () => download(`GEOTITAN_station_data_${rel.version}.bib`, c.bibtex + "\n", "application/x-bibtex;charset=utf-8"));
}

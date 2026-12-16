// Sources, methods and a suggested citation for the site report.
import { formatDD } from "../lib/coords.js";
import { esc } from "./util.js";

export function citation(ctx, report) {
  const where = ctx.st ? `station ${ctx.st.id}, ${formatDD(ctx.lat, ctx.lon, 4)}` : formatDD(ctx.lat, ctx.lon, 4);
  const date = report.generated.slice(0, 10);
  return `GEOTITAN (${date.slice(0, 4)}). Site report for ${where}. Generated ${date}. ${location.href}`;
}

const doiLinks = (doi) =>
  doi
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const m = s.match(/(10\.\d{4,9}\/[^\s)]+)(.*)/);
      return m ? `<a href="https://doi.org/${esc(m[1])}" target="_blank" rel="noopener">doi:${esc(m[1])}</a>${esc(m[2])}` : esc(s);
    })
    .join("; ");

export function sourcesHtml(report, ctx) {
  const list = [...report.sources.values()];
  return `
  <div class="cite"><b>Cite this report:</b> <span>${esc(citation(ctx, report))}</span> <button class="copy" title="Copy">⧉</button></div>
  <p class="muted">Please also cite the datasets below. Each entry links to the exact query this page made, so the numbers can be reproduced.</p>
  <ol class="sources">
    ${list
      .map(
        (s) => `<li><b>${esc(s.name)}</b>. ${esc(s.what)}.
        ${s.doi ? doiLinks(s.doi) + "." : ""} ${s.licence ? `Licence: ${esc(s.licence)}.` : ""}
        ${s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noopener">About ↗</a>` : ""}
        ${s.query ? ` · <a href="${esc(s.query)}" target="_blank" rel="noopener">Query used ↗</a>` : ""}</li>`,
      )
      .join("")}
  </ol>
  <details class="methods"><summary>Methods in brief</summary>
    <ul>
      <li><b>Station data.</b> Campbell Scientific TOA5 files, logger clock on Alaska Standard Time (UTC−9) all year. Values outside plausible ranges are blanked
        (air −55 to 70 °C, soil −50 to 70 °C, open channels read −110 °C, RH of 0, battery outside 10.5–15 V). Hourly means need 3 of 4 quarter-hours, daily means 80% of the day's 96.</li>
      <li><b>Degree-days and n-factors.</b> Sums of daily means below (FDD) or above (TDD) 0 °C. Freezing n-factor = soil FDD / air FDD over the same days.</li>
      <li><b>Freezing and thawing indices.</b> Per UFC 3-130-01 / TM 5-852-6: the degree-days between the highest and lowest points of the cumulative curve in a winter (July–June)
        or summer (calendar year). Mean index: average of the latest 30 complete seasons. Design index: average of the three coldest winters (warmest summers) among them.</li>
      <li><b>Trend.</b> Ordinary least squares on complete-year means; ±2 standard errors, not corrected for serial correlation.</li>
      <li><b>Thaw and frost depth.</b> Stefan equation with Kersten (1949) conductivities; an upper bound for design (modified Berggren is lower).</li>
      <li><b>Terrain.</b> Slope and aspect from Copernicus GLO-90 heights 111 m north, south, east and west of the point.</li>
      <li><b>Passes.</b> SGP4 propagation of the latest public element sets; elevation above 20° counts as in view.</li>
    </ul>
  </details>`;
}

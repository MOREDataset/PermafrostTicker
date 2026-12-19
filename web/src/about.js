import { esc } from "./lib/escape.js";
import { ATTRIBUTION } from "./config.js";
import { STRATA_STYLE } from "./lib/strata.js";

export function aboutHtml(stations) {
  const rows = stations
    .map((s) => `<tr><td>${esc(s.id)}</td><td>${esc(s.region)}</td><td>${s.lat.toFixed(5)}, ${s.lon.toFixed(5)}</td><td>${s.elev_ft.toLocaleString()} ft</td><td>${esc([s.location_note, s.depth_unverified && `Soil depths unverified: ${s.depth_unverified}`].filter(Boolean).join(" "))}</td></tr>`)
    .join("");
  const A = ATTRIBUTION;
  return `
  <h2 id="about-h">About GEOTITAN</h2>
  <p><b>GEOTITAN answers one question for any point in the Arctic: what is the ground doing, and what will it do next?</b>
  It stacks what satellites (orbital), aircraft and drones (airborne), monitoring stations (surface) and mapping surveys
  (subsurface) know about the same patch of ground into one <b>data column</b>, and turns it into answers for access,
  construction and station upkeep. ${esc(A.status)}: data are provisional.</p>
  <h3>Who it is for</h3>
  <ul>
    <li><b>Planners and operators</b>: start from Network status (left) to see which station needs attention, then open a station or
    any point. Its site report opens with a <b>Bottom line</b>: each takeaway with its level (Act, Watch, OK) and a link to the evidence.</li>
    <li><b>Researchers</b>: every number is tagged Observed, Model, Map, Satellite or Computed. The <a href="data.html">data page</a> has
    every station's quality-checked record as daily, hourly and quarter-hourly CSV files, with the methods, checksums and a suggested
    citation; the site report adds 35 years of climate indices, model skill and sources with DOIs.</li>
  </ul>
  <p class="about-key">Each layer keeps one colour in the column and in the site report, always next to its name and symbol:
  ${Object.entries(STRATA_STYLE).map(([k, v]) => `<span class="chip c-${k}"><span class="dot" aria-hidden="true"></span>${esc(v.label)}</span>`).join(" ")}</p>
  <p class="about-more">More about the methods, the stations, the sources and accessibility:</p>
  <details class="about-fold"><summary><h3 id="about-tools">Decision tools (computed every hour)</h3></summary>
  <ul>
    <li><b>Maintenance priority</b>: Act now, Act soon, Watch or OK, from silence, the battery trend and the automated sensor checks.
    The battery outlook fits a robust (Theil–Sen) trend to each day's lowest voltage and projects when it reaches 12.2 V and 11.0 V,
    with the date the Sun returns for solar charging.</li>
    <li><b>Ground-temperature outlook</b>: for each soil sensor, a model learned from the station's own record (ridge regression on running
    means of the air temperature) is driven by the 51-member ECMWF ensemble forecast, giving a median and an 80% range for 14 days.
    It is scored against "no change" on past days and replaced by that simpler forecast wherever it does not beat it.</li>
    <li><b>Winter ground access</b>: checks the Alaska DNR tundra-opening criteria (soil at 30 cm at or below −5 °C, enough snow) with
    the chance of meeting them in the next two weeks. Guidance only: DNR opens each area from its own stations.</li>
    <li><b>Automated sensor checks</b>: completeness, flat lines, spikes, depth order and departures from the model. They point at things
    to look at; they never change the data.</li>
    <li><b>Learning loop (active learning)</b>: the models are refitted every hour. Every outlook is kept and scored once its days have been
    measured, and the ranges of later outlooks are widened or narrowed to match how often they held. Unusual readings in the whole record get
    a chance of being a sensor fault from a model that starts from expert rules; the readings it is least sure about become <b>questions for an
    expert</b> in the site report. Each answer (a GitHub issue from a project member) retrains that model at the next hourly run, and confirmed
    faults are left out of the soil models' training.</li>
  </ul>
  </details>
  <details class="about-fold"><summary><h3>Strata Core: where the programme is going</h3></summary>
  <p>The GEOTITAN programme's three Strata Core capabilities are below. This preview already runs live monitoring, automated quality
  checks, a quality-control model that learns from expert answers, anomaly flags and ensemble-based uncertainty in the decision tools; the rest are programme goals, not features of this site yet.</p>
  <div class="strata-core">
    <div><b>Data ingest and preprocessing</b>Multi-tier data ingest, encrypted data channels, AI/ML quality control, data signature tagging, live data monitoring dashboard.</div>
    <div><b>Multimodal data fusion</b>Data synchronisation, multi-input AI/ML workflows, signature-based data linking, distributed HPC processing.</div>
    <div><b>Data assimilation using AI/ML</b>Ensemble data assimilation, uncertainty quantification, anomaly detection, GEOTITAN MOBILITY support outputs.</div>
  </div>
  </details>
  <details class="about-fold"><summary><h3>Surface stratum: the Starlink-connected stations</h3></summary>
  <p>Six weather and soil stations of the UND Alaska Permafrost Network along the Dalton Highway report air temperature,
  humidity and soil temperature at up to four depths every 15 minutes over Starlink. Logger clocks run on Alaska Standard Time (UTC-9).</p>
  <table class="profile"><thead><tr><th>Station</th><th>Region</th><th>Lat, lon</th><th>Elevation</th><th>Open questions</th></tr></thead><tbody>${rows}</tbody></table>
  </details>
  <details class="about-fold"><summary><h3>Site report</h3></summary>
  <p>Every data column has an <b>Open site report</b> button. The report gathers everything known about that point on one page
  that can be shared, printed or downloaded: the station's whole quality-controlled record (hourly and daily, with completeness),
  the ground temperature profile and 0 °C depth, freezing and thawing degree-days and n-factors, zero-curtain spells and battery health;
  35 years of ERA5 reanalysis with mean annual air temperature, its trend, the mean and design freezing and thawing indices
  (UFC 3-130-01: mean of the three coldest winters or warmest summers in the latest 30 years) and 1991-2020 normals; mapped permafrost,
  ground ice and soils; a Stefan thaw and frost depth estimate with Kersten conductivities; satellite passes, Sentinel-1 and NISAR
  acquisitions and MODIS land surface temperature; and the 7-day forecast. Every number is tagged as observed, model, map, satellite or
  computed, and every source is listed with its query and DOI.</p>
  </details>
  <details class="about-fold"><summary><h3>Conventions</h3></summary>
  <ul>
    <li>Coordinates are WGS84. Links use decimal degrees (5 decimals, about 1 m); the column also shows MGRS. MGRS is not defined north of 84° N.</li>
    <li>Station loggers keep Alaska Standard Time (UTC-9) all year; satellite times are UTC.</li>
    <li>Model and map values are not measurements: ERA5 cells are about 9-31 km and SoilGrids is weakest in permafrost peatlands.</li>
    <li>Links such as <code>?station=DBNF22</code> or <code>?lat=68.63&amp;lon=-149.59</code> open the globe at that column; add them after the site address.</li>
  </ul>
  </details>
  <details class="about-fold"><summary><h3>Data sources</h3></summary>
  <ul>
    <li>Satellite orbits: <a href="https://celestrak.org/NORAD/elements/" target="_blank" rel="noopener">CelesTrak</a> general perturbations elements, propagated with <a href="https://github.com/shashwatak/satellite-js" target="_blank" rel="noopener">satellite.js</a> (SGP4).</li>
    <li>Satellite imagery: <a href="https://nasa-gibs.github.io/gibs-api-docs/" target="_blank" rel="noopener">NASA GIBS</a> (VIIRS, MODIS land surface temperature, SMAP soil moisture, Blue Marble).</li>
    <li>Radar acquisitions: <a href="https://docs.asf.alaska.edu/api/basics/" target="_blank" rel="noopener">Alaska Satellite Facility search API</a> (Sentinel-1, NISAR, UAVSAR).</li>
    <li>Elevation: <a href="https://www.usgs.gov/3d-elevation-program" target="_blank" rel="noopener">USGS 3DEP</a> (point query and hillshade) and the Copernicus GLO-90 DEM (through Open-Meteo).</li>
    <li>Weather and soil temperature models: <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo</a> (CC-BY 4.0), including the ECMWF ERA5 and ERA5-Land reanalyses (Copernicus Climate Change Service) for the climate record since 1991.</li>
    <li>Land surface temperature: NASA MODIS MYD11A2 through the <a href="https://modis.ornl.gov/data/modis_webservice.html" target="_blank" rel="noopener">ORNL DAAC MODIS web service</a>.</li>
    <li>Place names: <a href="https://nominatim.org/" target="_blank" rel="noopener">OpenStreetMap Nominatim</a> (search box and site report); data © OpenStreetMap contributors (ODbL).</li>
    <li>Soil properties: <a href="https://www.isric.org/explore/soilgrids" target="_blank" rel="noopener">ISRIC SoilGrids 2.0</a> (CC-BY 4.0).</li>
    <li>Permafrost maps: Jorgenson et al. (2008), Permafrost Characteristics of Alaska; Brown et al. (2002), <a href="https://nsidc.org/data/ggd318" target="_blank" rel="noopener">IPA Circum-Arctic Map, NSIDC GGD318</a>.</li>
    <li>Station photos: UND field crew, 2026 (location data removed). The "from above" view in the column: Esri World Imagery.</li>
    <li>Base maps: Esri World Imagery and World Topographic; NASA Blue Marble. North of 84° N, where these maps stop, a polar view of the same map (Esri Arctic Imagery or Arctic Ocean Base, Blue Marble in polar projection) is colour-matched to the base map, so the pole has no seam or smear. The globe is <a href="https://cesium.com/platform/cesiumjs/" target="_blank" rel="noopener">CesiumJS</a> (Apache 2.0), used without a Cesium ion account.</li>
    <li>Ensemble forecast for the ground-temperature outlook: ECMWF IFS 0.25° ensemble (51 members) through the <a href="https://open-meteo.com/en/docs/ensemble-api" target="_blank" rel="noopener">Open-Meteo Ensemble API</a>.</li>
    <li>Tundra-opening criteria: <a href="https://dnr.alaska.gov/mlw/cdn/pdf/factsheets/off-road-travel-on-the-north-slope-on-state-land.pdf" target="_blank" rel="noopener">Alaska DNR, Off-road travel on the North Slope on State land</a>.</li>
  </ul>
  </details>
  <details class="about-fold"><summary><h3>Accessibility</h3></summary>
  <p>Built to ${esc(A.accessibility.target)}. Everything on the globe can also be reached without it: the Network status list, the search box
  (coordinates, MGRS, a station ID or a place) and each site report, which has a table of values behind every chart and works with the keyboard.
  <b>Field mode</b> (top bar) switches to high-contrast colours for glare and bright light; it follows your system's "increase contrast" setting
  until you choose. <b>Pause motion</b> stops the spinning globe and the satellites; with "reduce motion" set on your system the globe starts still.
  Known limits: the 3D globe itself cannot be read by a screen reader and needs a mouse or touch to explore; satellite positions are shown only on the globe.
  <a href="${esc(A.accessibility.contact)}" target="_blank" rel="noopener">Report a problem or ask for the data in another format ↗</a></p>
  </details>
  <h3>Who is behind it</h3>
  <p>${esc(A.project)} · ${esc(A.status)}. Station data: ${esc(A.network)}, ${esc(A.siting)}.${A.sponsor ? ` Sponsored by <a href="${esc(A.sponsor.url)}" target="_blank" rel="noopener">${esc(A.sponsor.name)}</a>.` : ""}</p>
  <p class="muted">${esc(A.disclaimer)}</p>`;
}

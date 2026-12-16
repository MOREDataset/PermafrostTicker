import { esc } from "./column.js";

export function aboutHtml(stations) {
  const rows = stations
    .map((s) => `<tr><td>${esc(s.id)}</td><td>${esc(s.region)}</td><td>${s.lat.toFixed(5)}, ${s.lon.toFixed(5)}</td><td>${s.elev_ft.toLocaleString()} ft</td><td>${esc([s.location_note, s.depth_unverified && `Soil depths unverified: ${s.depth_unverified}`].filter(Boolean).join(" "))}</td></tr>`)
    .join("");
  return `
  <h2>GEOTITAN: one data column, from orbit to permafrost</h2>
  <p>GEOTITAN brings observations of the same patch of Arctic ground together in one <b>data column</b>.
  Satellites (orbital), aircraft and drones (airborne), monitoring stations (surface) and mapping surveys
  (subsurface) each see a different layer. Click any point on the globe to open its column and switch the layers on.</p>
  <h3>Strata Core</h3>
  <div class="strata-core">
    <div><b>Data ingest and preprocessing</b>Multi-tier data ingest, encrypted data channels, AI/ML quality control, data signature tagging, live data monitoring dashboard.</div>
    <div><b>Multimodal data fusion</b>Data synchronisation, multi-input AI/ML workflows, signature-based data linking, distributed HPC processing.</div>
    <div><b>Data assimilation using AI/ML</b>Ensemble data assimilation, uncertainty quantification, anomaly detection, GEOTITAN MOBILITY support outputs.</div>
  </div>
  <h3>Surface stratum: the Starlink-connected stations</h3>
  <p>Six weather and soil stations of the UND Alaska Permafrost Network along the Dalton Highway report air temperature,
  humidity and soil temperature at up to four depths every 15 minutes over Starlink. Logger clocks run on Alaska Standard Time (UTC-9).</p>
  <table class="profile"><thead><tr><th>Station</th><th>Region</th><th>Lat, lon</th><th>Elevation</th><th>Open questions</th></tr></thead><tbody>${rows}</tbody></table>
  <h3>Site report</h3>
  <p>Every data column has an <b>Open site report</b> button. The report gathers everything known about that point on one page
  that can be shared, printed or downloaded: the station's whole quality-controlled record (hourly and daily, with completeness),
  the ground temperature profile and 0 °C depth, freezing and thawing degree-days and n-factors, zero-curtain spells and battery health;
  35 years of ERA5 reanalysis with mean annual air temperature, its trend, the mean and design freezing and thawing indices
  (UFC 3-130-01: mean of the three coldest winters or warmest summers in the latest 30 years) and 1991-2020 normals; mapped permafrost,
  ground ice and soils; a Stefan thaw and frost depth estimate with Kersten conductivities; satellite passes, Sentinel-1 and NISAR
  acquisitions and MODIS land surface temperature; and the 7-day forecast. Every number is tagged as observed, model, map, satellite or
  computed, and every source is listed with its query and DOI.</p>
  <h3>Conventions</h3>
  <ul>
    <li>Coordinates are WGS84. Links use decimal degrees (5 decimals, about 1 m); the column also shows MGRS. MGRS is not defined north of 84° N.</li>
    <li>Station loggers keep Alaska Standard Time (UTC-9) all year; satellite times are UTC.</li>
    <li>Model and map values are not measurements: ERA5 cells are about 9-31 km and SoilGrids is weakest in permafrost peatlands.</li>
    <li>Links such as <code>?station=DBNF22</code> or <code>?lat=68.63&amp;lon=-149.59</code> open the globe at that column; add them after the site address.</li>
  </ul>
  <h3>Data sources</h3>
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
    <li>Base maps: Esri World Imagery and World Topographic; NASA Blue Marble (also used for the polar cap north of 85° N). The globe is <a href="https://cesium.com/platform/cesiumjs/" target="_blank" rel="noopener">CesiumJS</a> (Apache 2.0), used without a Cesium ion account.</li>
  </ul>`;
}

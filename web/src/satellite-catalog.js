// Earth-observation satellites shown on the home globe. `name` must match the first line
// of each TLE record (CelesTrak names); `stratum` ties them to the data column.
export const SATELLITES = [
  { name: "SENTINEL-1A", norad: 39634, label: "Sentinel-1A", agency: "ESA / Copernicus", sensor: "C-band SAR", focus: "Ground motion, freeze/thaw, surface water", colour: "#ff6b6b" },
  { name: "SENTINEL-1C", norad: 62261, label: "Sentinel-1C", agency: "ESA / Copernicus", sensor: "C-band SAR", focus: "Ground motion, freeze/thaw, surface water", colour: "#ff6b6b" },
  { name: "SENTINEL-1D", norad: 66315, label: "Sentinel-1D", agency: "ESA / Copernicus", sensor: "C-band SAR", focus: "Ground motion, freeze/thaw, surface water", colour: "#ff6b6b" },
  { name: "NISAR", norad: 65053, label: "NISAR", agency: "NASA / ISRO", sensor: "L- and S-band SAR", focus: "Permafrost subsidence, soil moisture, biomass", colour: "#ffd166" },
  { name: "SMAP", norad: 40376, label: "SMAP", agency: "NASA", sensor: "L-band radiometer", focus: "Soil moisture and landscape freeze/thaw", colour: "#06d6a0" },
  { name: "ICESAT-2", norad: 43613, label: "ICESat-2", agency: "NASA", sensor: "Photon-counting lidar", focus: "Surface elevation, snow and ice", colour: "#4cc9f0" },
  { name: "CRYOSAT 2", norad: 36508, label: "CryoSat-2", agency: "ESA", sensor: "Radar altimeter", focus: "Sea ice and ice-sheet thickness", colour: "#4cc9f0" },
  { name: "LANDSAT 8", norad: 39084, label: "Landsat 8", agency: "NASA / USGS", sensor: "Optical + thermal", focus: "Land cover, thermokarst, surface temperature", colour: "#c77dff" },
  { name: "LANDSAT 9", norad: 49260, label: "Landsat 9", agency: "NASA / USGS", sensor: "Optical + thermal", focus: "Land cover, thermokarst, surface temperature", colour: "#c77dff" },
  { name: "SENTINEL-2B", norad: 42063, label: "Sentinel-2B", agency: "ESA / Copernicus", sensor: "Multispectral optical", focus: "Vegetation, snow, surface water", colour: "#90be6d" },
  { name: "SENTINEL-2C", norad: 60989, label: "Sentinel-2C", agency: "ESA / Copernicus", sensor: "Multispectral optical", focus: "Vegetation, snow, surface water", colour: "#90be6d" },
  { name: "TERRA", norad: 25994, label: "Terra (MODIS)", agency: "NASA", sensor: "MODIS, ASTER", focus: "Land surface temperature, snow cover", colour: "#f8961e" },
  { name: "AQUA", norad: 27424, label: "Aqua (MODIS)", agency: "NASA", sensor: "MODIS, AMSR", focus: "Land surface temperature, snow cover", colour: "#f8961e" },
  { name: "NOAA 20", norad: 43013, label: "NOAA-20 (VIIRS)", agency: "NOAA / NASA", sensor: "VIIRS", focus: "Daily true colour, snow, fire", colour: "#f9c74f" },
  { name: "SWOT", norad: 54754, label: "SWOT", agency: "NASA / CNES", sensor: "Ka-band interferometer", focus: "Lake and river heights", colour: "#43aa8b" },
  { name: "BIOMASS", norad: 63772, label: "Biomass", agency: "ESA", sensor: "P-band SAR", focus: "Forest biomass, sub-canopy terrain", colour: "#ffd166" },
  { name: "ALOS-4", norad: 60182, label: "ALOS-4", agency: "JAXA", sensor: "L-band SAR", focus: "Ground deformation", colour: "#ffd166" },
  { name: "RADARSAT-2", norad: 32382, label: "RADARSAT-2", agency: "CSA / MDA", sensor: "C-band SAR", focus: "Sea ice, ground deformation", colour: "#ff6b6b" },
];

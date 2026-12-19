import { defineConfig } from "vite";
import { cpSync } from "node:fs";
import { fileURLToPath } from "node:url";

const cesiumSource = fileURLToPath(new URL("../node_modules/cesium/Build/Cesium", import.meta.url));
const outDir = fileURLToPath(new URL("../dist", import.meta.url));

// CesiumJS needs its Workers, Assets, ThirdParty and Widgets folders served as plain files;
// CESIUM_BASE_URL tells it where. No Cesium ion account or token is used anywhere.
const copyCesium = {
  name: "copy-cesium-assets",
  apply: "build",
  closeBundle() {
    for (const d of ["Workers", "ThirdParty", "Assets", "Widgets"]) {
      cpSync(`${cesiumSource}/${d}`, `${outDir}/cesium/${d}`, { recursive: true });
    }
  },
};

// GitHub Pages serves the site under /<repo>/; VITE_BASE sets that prefix (default "/").
const base = process.env.VITE_BASE || "/";

export default defineConfig({
  base,
  root: fileURLToPath(new URL(".", import.meta.url)),
  build: {
    outDir,
    emptyOutDir: true,
    chunkSizeWarningLimit: 6000,
    // four pages: the globe (index.html), the printable site report (site.html), the field trip plan (plan.html)
    // and the research download (data.html)
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        site: fileURLToPath(new URL("./site.html", import.meta.url)),
        plan: fileURLToPath(new URL("./plan.html", import.meta.url)),
        data: fileURLToPath(new URL("./data.html", import.meta.url)),
      },
    },
  },
  define: { CESIUM_BASE_URL: JSON.stringify(`${base}cesium/`) },
  plugins: [copyCesium],
  // satellite.js ships optional WebAssembly workers that use top-level await
  worker: { format: "es" },
});

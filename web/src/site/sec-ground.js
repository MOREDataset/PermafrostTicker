// Subsurface section of the site report: mapped permafrost and soil classes, the SoilGrids profile,
// and a Stefan thaw/frost depth estimate with Kersten conductivities fed by the climate indices.
import { getSoil } from "../data.js";
import { kersten, stefanDepth, latentHeat, usdaTexture } from "../lib/frozen.js";
import { esc, fmt, fmtInt, block, failed, addSource, report } from "./util.js";
import { mappedClasses, inAlaskaBox } from "./geo.js";
import { brief, briefSkip } from "./brief.js";
import { freezeSection } from "./sec-freeze.js";
import { installSection } from "./sec-install.js";

export async function groundSection(root, ctx, climateP) {
  const { lat, lon, st } = ctx;
  const mapBox = block(root, "Mapped permafrost, ground ice and soils", ["map"]);
  const soilBox = block(root, "Soil profile (SoilGrids 2.0, 250 m)", ["model"]);
  const calcBox = block(root, "Thaw and frost depth estimate (Stefan, Kersten conductivity)", ["calc"], { wide: true });
  report.sections.ground = {};
  installSection(root, ctx, climateP).catch(() => {});
  freezeSection(root, ctx).catch(() => {});

  // ---- mapped classes
  (async () => {
    if (!inAlaskaBox(lat, lon)) {
      mapBox.innerHTML = `<div class="muted">The reference permafrost and soil maps loaded here cover Alaska only. The circum-Arctic IPA map (Brown et al. 2002) can be shown on the globe.</div>`;
      briefSkip("mapped");
      return;
    }
    let rows;
    if (st?.site) {
      // the station list keeps the original attribute names; a few read better spelled out
      const NICE = { "Mapped MAAT (C)": "Mapped mean annual air temperature (°C)" };
      rows = Object.entries(st.site).map(([k, v]) => ({ label: NICE[k] || k, value: v }));
    } else {
      rows = await mappedClasses(lat, lon);
    }
    mapBox.innerHTML = `<dl class="kv wide">${rows.map((r) => `<dt>${esc(r.label)}</dt><dd>${r.value == null ? "–" : esc(r.value)}</dd>`).join("")}</dl>
      <div class="note">${st?.site ? "Sampled from the original maps at the station coordinates." : "Read from the simplified (about 1 km) map polygons at this point; class boundaries are approximate."}
      Jorgenson et al. (2008) at 1:250,000; Brown et al. (2002) at 1:10,000,000; Nowacki et al. (2001).</div>`;
    report.sections.ground.mapped = rows;
    const val = (re) => rows.find((r) => re.test(r.label))?.value ?? null;
    const extent = val(/^Permafrost extent/);
    const ice = val(/^Ground ice/);
    if (extent || ice) {
      const high = /^high/i.test(String(ice || ""));
      brief("mapped", {
        level: high ? "watch" : "info",
        text: `Mapped as ${extent ? `${String(extent).toLowerCase()} permafrost` : "unknown permafrost extent"}${ice ? ` with ${String(ice).toLowerCase()} ground ice` : ""} (Jorgenson et al. 2008, 1:250,000)${high ? ": ice-rich ground settles most if it thaws, so disturbance and heat need care" : ""}.`,
        href: "#ground",
      });
    } else briefSkip("mapped");
    addSource({ id: "jorgenson", name: "Jorgenson et al. (2008), Permafrost Characteristics of Alaska (UAF Institute of Northern Engineering)", what: "Permafrost extent, ground ice, soil texture, surficial deposits, mapped MAAT, ecoregions", url: "https://permafrost.gi.alaska.edu/" });
    addSource({ id: "ipa", name: "Brown, Ferrians, Heginbottom and Melnikov (2002), Circum-Arctic Map of Permafrost and Ground-Ice Conditions, Version 2 (NSIDC GGD318)", what: "Permafrost zone and ground ice class", url: "https://nsidc.org/data/ggd318", doi: "10.7265/skbg-kf16" });
    addSource({ id: "nowacki", name: "Nowacki et al. (2001), Unified Ecoregions of Alaska (USGS Open-File Report 2002-297)", what: "Ecoregions", doi: "10.3133/ofr2002297" });
  })().catch((e) => {
    mapBox.innerHTML = failed("The reference maps", e);
    briefSkip("mapped");
  });

  // ---- SoilGrids profile
  let soil = null;
  try {
    const r = await getSoil(lat, lon, ["clay", "silt", "sand", "soc", "bdod", "cfvo"]);
    const by = Object.fromEntries(r.layers.map((L) => [L.name, L]));
    const depths = (by.clay || r.layers[0])?.depths || [];
    if (!depths.length || depths.every((_, i) => r.layers.every((L) => L.depths[i]?.value == null))) {
      soilBox.innerHTML = `<div class="muted">No SoilGrids estimate here (water, ice or rock).</div>`;
    } else {
      const v = (name, i) => by[name]?.depths[i]?.value ?? null;
      soil = depths.map((d, i) => ({
        depth: d.label,
        top_cm: d.top_cm,
        bottom_cm: d.bottom_cm,
        clay_pct: v("clay", i),
        silt_pct: v("silt", i),
        sand_pct: v("sand", i),
        texture: usdaTexture(v("sand", i), v("silt", i), v("clay", i)),
        soc_g_kg: v("soc", i),
        bulk_density_kg_dm3: v("bdod", i),
        coarse_vol_pct: v("cfvo", i),
      }));
      soilBox.innerHTML = `<table class="data"><thead><tr><th>Depth</th><th>Clay %</th><th>Silt %</th><th>Sand %</th><th>USDA texture</th><th>Org. C g/kg</th><th>Bulk dens. kg/dm³</th><th>Coarse vol %</th></tr></thead><tbody>
        ${soil.map((s) => `<tr><td>${esc(s.depth)}</td><td>${fmt(s.clay_pct, 0)}</td><td>${fmt(s.silt_pct, 0)}</td><td>${fmt(s.sand_pct, 0)}</td><td>${esc(s.texture || "–")}</td><td>${fmt(s.soc_g_kg, 0)}</td><td>${fmt(s.bulk_density_kg_dm3, 2)}</td><td>${fmt(s.coarse_vol_pct, 0)}</td></tr>`).join("")}
        </tbody></table>
        <div class="note">Predicted means of the fine earth fraction. SoilGrids learns from few Arctic profiles and is weakest in permafrost peatlands; high organic carbon (over about 120 g/kg) points to organic soil, where the Kersten equations below do not apply.</div>`;
      report.sections.ground.soilgrids = soil;
      addSource({ id: "soilgrids", name: "ISRIC SoilGrids 2.0 (Poggio et al. 2021)", what: "Soil texture, organic carbon, bulk density, coarse fragments", url: "https://www.isric.org/explore/soilgrids", doi: "10.5194/soil-7-217-2021", licence: "CC BY 4.0", query: r.url });
    }
  } catch (e) {
    soilBox.innerHTML = failed("SoilGrids", e);
  }

  // ---- Stefan calculator
  const clim = await climateP.catch(() => null);
  stefanCalculator(calcBox, clim, soil);
}

function stefanCalculator(box, clim, soil) {
  const top = (soil || []).filter((s) => s.top_cm < 60);
  const avg = (k) => {
    const v = top.map((s) => s[k]).filter((x) => x != null);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
  };
  const sand = avg("sand_pct");
  const bd = avg("bulk_density_kg_dm3");
  const soc = avg("soc_g_kg");
  const nf = report.sections.station?.season?.sensors?.soil_0?.n_factor_freezing ?? null;
  const p = {
    soil: sand != null && sand >= 50 ? "sand" : "silt-clay",
    rhoD: bd ? Math.round(bd * 1000) : 1400,
    w: 25,
    nt: 1.0,
    nf: 1.0,
  };
  const idx = clim
    ? [
        ["Thaw depth, mean summer", clim.thawing.mean, "unfrozen", "nt"],
        ["Thaw depth, design summer", clim.thawing.design, "unfrozen", "nt"],
        ["Frost depth, mean winter", clim.freezing.mean, "frozen", "nf"],
        ["Frost depth, design winter", clim.freezing.design, "frozen", "nf"],
      ]
    : [];
  box.innerHTML = `<div class="calc">
    <form class="calc-in">
      <label><span>Kersten soil group</span> <select name="soil"><option value="silt-clay">Silt-clay</option><option value="sand">Sandy (sand over ~50%)</option></select></label>
      <label><span>Dry density, kg/m³</span> <input name="rhoD" type="number" step="10" min="800" max="2300"></label>
      <label><span>Water content, % of dry mass</span> <input name="w" type="number" step="1" min="1" max="400"></label>
      <label><span>Thawing n-factor n<sub>t</sub></span> <input name="nt" type="number" step="0.05" min="0.1" max="3"></label>
      <label><span>Freezing n-factor n<sub>f</sub></span> <input name="nf" type="number" step="0.05" min="0.1" max="3"></label>
    </form>
    <div class="calc-out"></div></div>
    <div class="note">Z = √(2·k·n·I·86400 / L), with I the air index (°C·days) from the climate section, n converting it to a surface index, k from Kersten (1949)
    and L = 333.7 kJ/kg × dry density × water content. Defaults: soil group and dry density from SoilGrids (0–60 cm${bd ? `, ${Math.round(bd * 1000)} kg/m³` : ", not available: 1400 kg/m³"}),
    water content 25% and n = 1 are placeholders: replace them with site values.${nf != null ? ` The station's provisional freezing n-factor (0 cm sensor) so far: ${nf.toFixed(2)}.` : ""}
    The Stefan solution ignores sensible heat and overestimates; for design use the modified Berggren method (TM 5-852-6), which multiplies by a coefficient λ below 1.
    ${soc != null && soc > 120 ? `<b>SoilGrids suggests organic soil here (${fmt(soc, 0)} g/kg organic carbon): Kersten does not apply.</b>` : ""}</div>`;
  const form = box.querySelector("form");
  for (const [k, v] of Object.entries(p)) form.elements[k].value = v;
  const out = box.querySelector(".calc-out");
  const update = () => {
    const q = {
      soil: form.elements.soil.value,
      rhoD: Number(form.elements.rhoD.value),
      w: Number(form.elements.w.value),
      nt: Number(form.elements.nt.value),
      nf: Number(form.elements.nf.value),
    };
    const ku = kersten(q.soil, "unfrozen", q.w, q.rhoD);
    const kf = kersten(q.soil, "frozen", q.w, q.rhoD);
    const L = latentHeat(q.rhoD, q.w);
    const res = idx.map(([label, I, state, nKey]) => {
      const k = state === "frozen" ? kf.k : ku.k;
      const z = I ? stefanDepth({ index: I, n: q[nKey], k, rhoD: q.rhoD, w: q.w }) : null;
      return { label, index_cd: I, k, n: q[nKey], depth_m: z };
    });
    out.innerHTML = `${
      clim
        ? `<table class="data"><thead><tr><th scope="col">Case</th><th scope="col">Air index °C·d</th><th scope="col">n-factor</th><th scope="col">k W/m·K</th><th scope="col">Depth</th></tr></thead><tbody>
      ${res.map((r) => `<tr><td>${esc(r.label)}</td><td>${fmtInt(r.index_cd)}</td><td>${r.n.toFixed(2)}</td><td>${r.k.toFixed(2)}</td><td><b>${fmt(r.depth_m, 2, " m")}</b> <span class="muted">${fmt(r.depth_m == null ? null : r.depth_m / 0.3048, 1, " ft")}</span></td></tr>`).join("")}
      </tbody></table>`
        : `<div class="muted">The climate indices did not load, so there is no index to use.</div>`
    }
      <div class="muted small">k unfrozen ${ku.k.toFixed(2)}, frozen ${kf.k.toFixed(2)} W/m·K; L ${(L / 1e6).toFixed(1)} MJ/m³.${ku.valid ? "" : ` <span class="flagtext">Outside Kersten's range (water content at least ${ku.minW}%, dry density 1000–2200 kg/m³).</span>`}</div>`;
    report.sections.ground.stefan = { inputs: q, latent_heat_j_m3: L, k_unfrozen: ku.k, k_frozen: kf.k, results: res, method: "Stefan with Kersten (1949) conductivity; placeholders unless changed" };
  };
  form.addEventListener("input", update);
  update();
  addSource({ id: "kersten", name: "Kersten (1949) Thermal properties of soils, Univ. of Minnesota Eng. Exp. Station Bulletin 28; Farouki (1981) CRREL Monograph 81-1", what: "Soil thermal conductivity equations" });
  addSource({ id: "ufc", name: "UFC 3-130-01 (Arctic and Subarctic Construction: General Provisions) and TM 5-852-6 (Calculation Methods for Determination of Depths of Freeze and Thaw in Soils)", what: "Freezing/thawing index definitions, design indices, Stefan and Berggren methods", url: "https://www.wbdg.org/FFC/DOD/UFC/ufc_3_130_01_2024.pdf" });
}

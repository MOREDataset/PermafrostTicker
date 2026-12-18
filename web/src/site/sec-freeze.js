// Ground model learned from the station (experimental research output): the living cross-section,
// when each depth is likely to freeze, what the model learned about the soil and the snow, and how
// it did against past freeze-back events. Never used in the decisions or the visit priority.
import { getDecisions, dayMonth, chance } from "../lib/decisions.js";
import { crossSection, crossSectionText } from "../lib/xsection.js";
import { asset, getLive } from "../data.js";
import { esc, fmt, block, addSource, report } from "./util.js";

const band = (b, d = 2, unit = "") => (b?.p50 == null ? "–" : `${fmt(b.p50, d)}${unit} <span class="muted">(${fmt(b.p10, d)} to ${fmt(b.p90, d)})</span>`);
const when = (c, h = 120) =>
  c?.already ? "already" : c?.median_date ? `${esc(dayMonth(c.median_date))} <span class="muted">(${c.p10_date ? esc(dayMonth(c.p10_date)) : "–"} to ${c.p90_date ? esc(dayMonth(c.p90_date)) : "later"})</span>` : `${chance(c?.p_within)} chance within ${h} days`;

export async function freezeSection(root, ctx) {
  const { st } = ctx;
  if (!st) return;
  const box = block(root, "Ground model learned from this station (experimental)", ["model", "calc"], { wide: true, id: "freeze" });
  const [all, val, liveAll] = await Promise.all([getDecisions(), fetch(asset("data/freeze_validation.json")).then((r) => (r.ok ? r.json() : null)).catch(() => null), getLive().catch(() => null)]);
  const live = liveAll?.find((x) => x.id === st.id) || null;
  const f = all?.stations?.[st.id]?.freeze;
  if (!f) {
    box.innerHTML = `<div class="muted">The ground model has not run for this station yet (it runs every 6 hours with the station files).</div>`;
    return;
  }
  if (f.skipped) {
    box.innerHTML = `<p class="muted">No ground model here: ${esc(f.skipped)}.${f.notes?.length ? ` ${esc(f.notes.join(" "))}` : ""} It needs at least one sound sensor below the surface to learn how heat moves through the soil.</p>`;
    return;
  }
  for (const s of [
    { id: "esmda", name: "Emerick and Reynolds (2013), Ensemble smoother with multiple data assimilation, Computers & Geosciences 55", what: "How the ground model learns soil and snow properties from the sensors", doi: "10.1016/j.cageo.2012.03.011" },
    { id: "enkf", name: "Evensen (1994), Sequential data assimilation with a nonlinear quasi-geostrophic model using Monte Carlo methods, JGR Oceans 99(C5)", what: "Daily correction of the modelled ground to the sensors (ensemble Kalman filter)", doi: "10.1029/94JC00572" },
    { id: "sturm97", name: "Sturm et al. (1997), The thermal conductivity of seasonal snow, Journal of Glaciology 43(143)", what: "Snow conductivity used to turn the learned insulation into a snow depth", doi: "10.3189/S0022143000002781" },
  ])
    addSource(s);
  report.sections.ground_model = f;

  // sensor readings now, at the depths the model uses (labels swapped where the record says so)
  const obs = (f.sensors || []).map((s) => ({ depth_cm: s.depth_cm, label_cm: s.label_cm, t: live?.soil_c?.[s.label_cm] ?? null })).filter((s) => s.t != null);
  const rows = f.depths
    .filter((d) => d.depth_cm > 0)
    .map(
      (d) => `<tr><td class="nw">${d.depth_cm} cm${d.observed ? (d.label_cm !== d.depth_cm ? ` <span class="muted">(sensor labelled ${d.label_cm})</span>` : "") : ` <span class="muted">(no sensor)</span>`}</td>
      <td class="nw">${band(d.now_c, 1, " °C")}</td><td>${esc(d.state)}</td><td>${when(d.frozen, f.horizon_days)}</td><td>${d.below_access ? when(d.below_access, f.horizon_days) : "–"}</td></tr>`,
    )
    .join("");
  const L = f.learned;
  const fit = (f.fit || []).map((x) => `${x.depth_cm} cm ${fmt(x.rmse_c, 2)} °C`).join(", ");
  const V = val?.summary || [];
  box.innerHTML = `<p class="exp-flag"><b>Experimental, for research.</b> Not used in the visit priority or the next steps. ${V.length ? `Checked against ${V[0].events} past ends of the zero curtain: a week ahead its dates were off by a median of ${V[0].median_abs_error_days} days, ${V[0].median_abs_error_days >= V[0].ends_now_abs_error_days ? "no better than assuming the curtain ends now" : "better than assuming it ends now"}.` : ""}</p>
    <p>${esc(crossSectionText(f))} Fit to the sensors over the record (root-mean-square error of daily means): ${esc(fit)}.</p>
    <figure class="xs-box">${crossSection(f, obs, window.innerWidth <= 640 ? { width: 440, height: 400 } : { width: 760, height: 380 })}
      <figcaption>Left: the soil column under the station, coloured by the modelled temperature now (same colours as the thermal stripes; sand = within 0.5 °C of 0 °C, where soil water is freezing). Right: temperature with depth, ${f.members} learned columns. Depth axis stretched near the surface.</figcaption></figure>
    <h4 class="sub">When each depth freezes (below −0.5 °C), median date and 10–90% range</h4>
    <div class="scroll" tabindex="0"><table class="data"><thead><tr><th>Depth</th><th>Now, model (10–90%)</th><th>State</th><th>Frozen by</th><th>−5 °C (tundra-travel criterion) by</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="note">Top metre frozen through: ${when(f.top_metre, f.horizon_days)}. From ${esc(dayMonth(f.start_date))}: ${f.runs} runs, the first 15 days with the ECMWF members, then with past winters (ERA5, 1991 onwards).</p>
    <h4 class="sub">What the model learned from the sensors (median, 10–90%)</h4>
    <dl class="kv tight">
      <dt>Soil water (ice when frozen)</dt><dd>${band(L.water_content, 2, " m³/m³")}</dd>
      <dt>Thermal conductivity, thawed / frozen</dt><dd>${band(L.k_thawed_w_mk, 2)} / ${band(L.k_frozen_w_mk, 2, " W/m·K")}</dd>
      <dt>Unfrozen water at −2 °C</dt><dd>${band(L.unfrozen_at_minus2, 2)} of the water</dd>
      <dt>Ground temperature at 5 m</dt><dd>${band(L.permafrost_5m_c, 1, " °C")}</dd>
      <dt>Thawing n-factor (summer surface ÷ air)</dt><dd>${band(L.thaw_n_factor, 2)}</dd>
      <dt>Insulation by snow and the surface mat</dt><dd>${band(f.snow?.resistance_m2k_w, 2, " m²K/W")}</dd>
      <dt>Snow depth that insulation implies</dt><dd>${band(f.snow?.depth_cm, 0, " cm")}${f.snow?.model_cm != null ? `; ERA5-Land had ${f.snow.model_cm} cm on ${esc(dayMonth((f.snow.model_source || "").split(", ")[1] || ""))}` : ""}</dd>
    </dl>
    ${f.notes?.length ? `<p class="note">${esc(f.notes.join(" "))}</p>` : ""}
    <details class="methods"><summary>How it works, and the check against past events</summary>
      <p>Heat flow with freezing and thawing in a 5 m soil column, written in enthalpy form so the latent heat of the soil water is conserved exactly (checked against the Neumann solution for a freezing front). The surface sits under the insulation of the snow and the surface mat; summer air above 0 °C is scaled by a thawing n-factor (the CRREL n-factor method used with the modified Berggren equation in UFC 3-130-01).</p>
      <p>${f.members} columns with different soil water, conductivity, freezing curve, deep temperature, surface mat, snow insulation and n-factors are spun up through the previous year on ERA5 weather and run through the station's record. An ensemble smoother with multiple data assimilation (ES-MDA) moves them four times towards values that reproduce the soil sensors; over the last ${f.filter_days} days an ensemble Kalman filter also corrects each column's temperatures daily, so the outlook starts from the measured ground.</p>
      ${val ? `<p>${esc(val.method)} ${esc(val.baseline)}</p>
      <div class="scroll" tabindex="0"><table class="data"><thead><tr><th>Station</th><th>Sensor</th><th>Observed end of the curtain</th><th>Lead</th><th>Error, days (+ late)</th><th>Inside 10–90%?</th></tr></thead><tbody>
      ${val.events.map((e) => `<tr><td>${esc(e.station)}</td><td>${e.depth_cm} cm</td><td class="nw">${esc(dayMonth(e.observed))}</td><td>${e.lead_days} d</td><td>${esc(String(e.error_days).replace(/^-/, "−"))}</td><td>${e.inside ? "Yes" : "No"}</td></tr>`).join("")}
      </tbody></table></div><p class="note">${esc(val.verdict)} Where it fails: the freezing front sped up with depth at DBNF23 faster than a uniform soil allows, and while the surface sits in the zero curtain the snow's insulation cannot be told apart from the soil's water. Soil-water sensors at the stations, or a deeper (1 m) temperature sensor, would let it learn both.</p>` : ""}
    </details>`;
}

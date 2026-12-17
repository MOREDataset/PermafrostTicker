// Field forecast for the next 7 days: temperature, wind chill, wind, snow and daylight, for planning
// station visits and surveys.
import { timeChart, attachHover } from "../lib/svgchart.js";
import { esc, fmt, block, failed, getJSON, addSource, report } from "./util.js";
import { compass } from "../lib/coords.js";
import { brief, briefSkip } from "./brief.js";

export async function forecastSection(root, ctx) {
  const { lat, lon } = ctx;
  const tableBox = block(root, "Daily outlook", ["model"], { wide: true });
  const chartBox = block(root, "Hourly temperature and wind", ["model"], { wide: true });
  const daily = [
    "temperature_2m_max", "temperature_2m_min", "apparent_temperature_min", "snowfall_sum", "precipitation_sum",
    "wind_speed_10m_max", "wind_gusts_10m_max", "wind_direction_10m_dominant", "daylight_duration",
  ];
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
    `&daily=${daily.join(",")}&hourly=temperature_2m,apparent_temperature,wind_speed_10m,snow_depth&timezone=auto&forecast_days=7`;
  let j;
  try {
    j = await getJSON(url);
  } catch (e) {
    tableBox.innerHTML = failed("The forecast", e);
    chartBox.innerHTML = "";
    briefSkip("field");
    return;
  }
  addSource({ id: "forecast", name: "Open-Meteo Forecast API (best-match national and global weather models)", what: "7-day field forecast", url: "https://open-meteo.com/en/docs", doi: "10.5281/zenodo.7970649", licence: "CC BY 4.0", query: url });
  const d = j.daily;
  const tzName = j.timezone_abbreviation || j.timezone || "local";
  const offsetMs = (j.utc_offset_seconds || 0) * 1000;
  const h = j.hourly;
  const hx = h.time.map((t) => Date.parse(t + "Z") - offsetMs);
  const nowIdx = hx.reduce((best, t, i) => (Math.abs(t - Date.now()) < Math.abs(hx[best] - Date.now()) ? i : best), 0);
  const day = (s) => new Date(s + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  const cold = (v) => (v != null && v <= -40 ? ' class="hot"' : v != null && v <= -28 ? ' class="warm"' : "");
  const windy = (v) => (v != null && v >= 60 ? ' class="hot"' : v != null && v >= 40 ? ' class="warm"' : "");
  tableBox.innerHTML = `<div class="scroll"><table class="data"><thead><tr><th>Day (${esc(tzName)})</th><th>Min / max °C</th><th>Feels like, min</th><th>Wind max / gusts km/h</th><th>Snowfall cm</th><th>Precip. mm</th><th>Daylight</th></tr></thead><tbody>
    ${d.time
      .map(
        (t, i) => `<tr><td>${esc(day(t))}</td><td>${fmt(d.temperature_2m_min[i], 0)} / ${fmt(d.temperature_2m_max[i], 0)}</td>
        <td${cold(d.apparent_temperature_min[i])}>${fmt(d.apparent_temperature_min[i], 0, " °C")}</td>
        <td${windy(d.wind_gusts_10m_max[i])}>${fmt(d.wind_speed_10m_max[i], 0)} / ${fmt(d.wind_gusts_10m_max[i], 0)} ${d.wind_direction_10m_dominant[i] == null ? "" : `from ${compass(d.wind_direction_10m_dominant[i])}`}</td>
        <td>${fmt(d.snowfall_sum[i], 1)}</td><td>${fmt(d.precipitation_sum[i], 1)}</td>
        <td>${d.daylight_duration[i] ? `${(d.daylight_duration[i] / 3600).toFixed(1)} h` : "none"}</td></tr>`,
      )
      .join("")}</tbody></table></div>
    <div class="note">Now: ${fmt(h.temperature_2m[nowIdx], 1, " °C")}, feels like ${fmt(h.apparent_temperature[nowIdx], 0, " °C")}, wind ${fmt(h.wind_speed_10m[nowIdx], 0, " km/h")}, model snow depth ${fmt(h.snow_depth[nowIdx] == null ? null : h.snow_depth[nowIdx] * 100, 0, " cm")}.
    Shaded: feels like −28 °C or colder (frostbite in 10–30 min), darker at −40 °C; gusts from 40 km/h, darker from 60. Model forecast for a grid cell, not a point; mountain winds and valley inversions can differ a lot.</div>`;
  chartBox.innerHTML =
    timeChart({
      title: "Hourly forecast air temperature and feels-like temperature",
      series: [
        { name: "Temperature", colour: "#ffd166", x: hx, y: h.temperature_2m },
        { name: "Feels like", colour: "#74add1", x: hx, y: h.apparent_temperature, dash: "4 3" },
      ],
      yUnit: "°C",
      height: 200,
      tzOffsetH: offsetMs / 3600000,
      tzLabel: tzName,
      digits: 1,
    }) +
    timeChart({ title: "Hourly forecast wind speed at 10 m", series: [{ name: "Wind speed, 10 m", colour: "#9fdc6a", x: hx, y: h.wind_speed_10m }], yUnit: "km/h", height: 140, tzOffsetH: offsetMs / 3600000, tzLabel: tzName, digits: 0 });
  attachHover(chartBox);
  report.sections.forecast = { source: "Open-Meteo best match", timezone: j.timezone, daily: d };
  // the hardest conditions of the week, for the bottom line
  const minIdx = d.apparent_temperature_min.reduce((b, v, i) => (v != null && (b < 0 || v < d.apparent_temperature_min[b]) ? i : b), -1);
  const gustIdx = d.wind_gusts_10m_max.reduce((b, v, i) => (v != null && (b < 0 || v > d.wind_gusts_10m_max[b]) ? i : b), -1);
  if (minIdx >= 0) {
    const feel = d.apparent_temperature_min[minIdx];
    const gust = gustIdx >= 0 ? d.wind_gusts_10m_max[gustIdx] : null;
    const snow = d.snowfall_sum.reduce((s, v) => s + (v || 0), 0);
    brief("field", {
      level: feel <= -40 || (gust != null && gust >= 60) ? "watch" : "info",
      text:
        `Coldest feels-like ${fmt(feel, 0, " °C")} on ${day(d.time[minIdx])}${feel <= -40 ? " (frostbite in under 10 minutes)" : feel <= -28 ? " (frostbite in 10–30 minutes)" : ""}` +
        `${gust != null ? `; strongest gusts ${fmt(gust, 0, " km/h")} on ${day(d.time[gustIdx])}` : ""}; ${fmt(snow, 0, " cm")} of snow in 7 days (model forecast).`,
      href: "#forecast",
    });
  } else briefSkip("field");
}

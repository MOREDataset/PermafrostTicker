// One colour per layer of the data column, used the same way on the globe and in the site report:
// as a bar, a dot or a tinted header, always beside the layer's name and symbol, never on its own.
// `dark` is for the dark theme (each at least 7:1 on the panels), `field` for the high-contrast
// light field mode (each at least 7:1 on white).
export const STRATA_STYLE = {
  orbital: { label: "Orbital", glyph: "🛰", dark: "#7cb7ff", field: "#0b4f9c", what: "satellites" },
  airborne: { label: "Airborne", glyph: "✈", dark: "#c4a3ff", field: "#5b2a9e", what: "aircraft and drone surveys" },
  surface: { label: "Surface", glyph: "📡", dark: "#6ad48f", field: "#08592c", what: "the station and the weather" },
  subsurface: { label: "Subsurface", glyph: "⛏", dark: "#e8a065", field: "#7a3b00", what: "ground, soil and permafrost" },
  climate: { label: "Climate", glyph: "🌡", dark: "#ffd166", field: "#5e4a00", what: "reanalysis since 1991" },
  decide: { label: "Decisions", glyph: "🧭", dark: "#45c7c0", field: "#005650", what: "planning tools" },
  learn: { label: "Learning", glyph: "🧠", dark: "#ff8ab0", field: "#9b1b4b", what: "how the models learn" },
};

/** CSS custom properties for the palette, e.g. --c-orbital, for one theme. */
export const strataCss = (theme = "dark") =>
  Object.entries(STRATA_STYLE)
    .map(([k, v]) => `--c-${k}: ${v[theme]};`)
    .join(" ");

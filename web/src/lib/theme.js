// "Field mode": a high-contrast theme for glare, sunlight, cold-stiffened screens and tired eyes.
// It follows the system's "increase contrast" setting until the user picks a mode, then remembers it.
const KEY = "geotitan:theme";

export const fieldMode = () => document.documentElement.dataset.theme === "field";
export const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

export function initTheme(button) {
  let saved = null;
  try {
    saved = localStorage.getItem(KEY);
  } catch {
    /* storage blocked */
  }
  const apply = (on) => {
    document.documentElement.dataset.theme = on ? "field" : "default";
    if (button) {
      button.setAttribute("aria-pressed", String(on));
      button.title = on ? "Back to the standard colours" : "High-contrast colours for field use and bright light";
    }
    document.dispatchEvent(new CustomEvent("themechange", { detail: { field: on } }));
  };
  apply(saved ? saved === "field" : (window.matchMedia?.("(prefers-contrast: more)").matches ?? false));
  button?.addEventListener("click", () => {
    const on = !fieldMode();
    apply(on);
    try {
      localStorage.setItem(KEY, on ? "field" : "default");
    } catch {
      /* not remembered */
    }
  });
}

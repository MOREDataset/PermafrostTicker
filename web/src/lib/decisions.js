// The decision tools (computed hourly by GitHub Actions in worker/decide.js) as the globe and the
// site report show them: one fetch, and plain-language sentences for operators, with the numbers a
// researcher needs to check them.
import { asset, STATIC } from "../data.js";

let pending = null;
/**
 * decisions.json, or null where the build has none (the Worker build, or the job has not run yet).
 * `fresh` asks the server again (the globe does this every 10 minutes; the job writes hourly).
 */
export function getDecisions(fresh = false) {
  if (!STATIC) return Promise.resolve(null);
  if (fresh) pending = null;
  pending ??= fetch(asset("data/live/decisions.json"), fresh ? { cache: "no-cache" } : undefined)
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  return pending;
}

// The plain-language sentences live in a module with no browser imports, so tests can run them in Node.
export * from "./decision-text.js";

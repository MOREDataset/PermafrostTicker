// Web Worker for the install-window model. "simulate" runs the soil columns once (about 10 s, off the
// page's main thread) and keeps them; "summarise" then answers any target depth or probe reading at once.
import { simulate, summarise } from "../../../worker/thawwindow.js";

let sim = null;
self.onmessage = (e) => {
  const { cmd, era5, options } = e.data;
  try {
    if (cmd === "simulate") {
      sim = simulate(era5, { ...options, onColumn: (f) => self.postMessage({ progress: f }) });
      self.postMessage(sim.skipped ? { result: { skipped: sim.skipped } } : { ready: true });
    } else if (cmd === "summarise") {
      self.postMessage({ result: summarise(sim, options) });
    }
  } catch (err) {
    self.postMessage({ error: err?.message || String(err) });
  }
};

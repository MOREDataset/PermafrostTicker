// Web Worker for the install-window model: about ten seconds of heat-flow runs, kept off the page's
// main thread so the report stays responsive. Message in: {era5, options}; out: {progress} then {result}.
import { installWindow } from "../../../worker/thawwindow.js";

self.onmessage = (e) => {
  const { era5, options } = e.data;
  try {
    const result = installWindow(era5, { ...options, onColumn: (f) => self.postMessage({ progress: f }) });
    self.postMessage({ result });
  } catch (err) {
    self.postMessage({ error: err?.message || String(err) });
  }
};

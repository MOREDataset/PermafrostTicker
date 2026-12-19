// Offline use on the road. A service worker (web/public/sw.js) keeps a copy of every page and data file
// the browser fetches; "Save for offline" fetches, in one go, everything the field trip plan and the
// station reports need, while there is a signal. Online, pages and data still come from the network
// first, so nothing goes stale. Parts of a report that come from other sites (aerial images, Open-Meteo,
// radar passes) need a signal.
import { asset, STATIC } from "../data.js";

// must match web/public/sw.js
export const CACHES = { pages: "geotitan-pages-v1", files: "geotitan-files-v1" };
const KEY = "geotitan:offline";
const isFile = (u) => /\/(assets|photos|icons)\//.test(u) && !/photos\.json$/.test(u);

export const offlineCapable = () => STATIC && import.meta.env.PROD && typeof navigator !== "undefined" && "serviceWorker" in navigator && typeof caches !== "undefined";

/** Register the service worker (static build only). */
export function registerOffline() {
  if (!offlineCapable()) return Promise.resolve(null);
  return navigator.serviceWorker.register(asset("sw.js"), { scope: asset("") }).catch(() => null);
}

/** What was saved last, from this browser: {saved, data, bytes, files, failed} or null. */
export function lastSave() {
  try {
    return JSON.parse(localStorage.getItem(KEY) || "null");
  } catch {
    return null;
  }
}

/** Every file the plan and the station reports need, as absolute URLs. */
async function fileList(stations) {
  const abs = (u) => new URL(u, location.href).href;
  const pages = ["plan.html", "site.html"];
  const files = new Set(pages.map((p) => abs(asset(p))));
  for (const p of pages) {
    const html = await (await fetch(`${asset(p)}?offline-save=${Date.now()}`)).text();
    for (const m of html.matchAll(/(?:src|href)="([^"]+\.(?:js|css|webmanifest|png))"/g)) files.add(abs(m[1]));
  }
  for (const f of ["data/stations.json", "data/live/stations.json", "data/live/decisions.json", "data/live/learning.json", "data/freeze_validation.json", "photos/photos.json"]) files.add(abs(asset(f)));
  for (const s of stations) for (const f of [`${s.id}.json`, `${s.id}_record.json`, `${s.id}_era5.json`, `${s.id}_era5soil.json`]) files.add(abs(asset(`data/live/${f}`)));
  try {
    const j = await (await fetch(`${asset("photos/photos.json")}?offline-save=${Date.now()}`)).json();
    for (const p of j.photos || []) {
      if (!p?.file) continue;
      files.add(abs(asset(`photos/${p.file}`)));
      files.add(abs(asset(`photos/${p.small || p.file.replace(/\.jpg$/i, "_640.jpg")}`)));
    }
  } catch {
    /* no photos */
  }
  return [...files];
}

/**
 * Save the plan, the station reports and their data on this device. `onProgress(done, total, bytes)`.
 * Resolves to {files, failed, bytes}.
 */
export async function saveForOffline(stations, dataWritten, onProgress) {
  if (!offlineCapable()) throw new Error("this browser cannot keep pages for offline use");
  await registerOffline();
  const files = await fileList(stations);
  const pages = await caches.open(CACHES.pages);
  const kept = await caches.open(CACHES.files);
  const queue = [...files];
  const failed = [];
  let done = 0;
  let bytes = 0;
  const worker = async () => {
    while (queue.length) {
      const url = queue.shift();
      try {
        const res = await fetch(`${url}${url.includes("?") ? "&" : "?"}offline-save=${Date.now()}`, { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = await res.blob();
        bytes += body.size;
        const copy = new Response(body, { status: 200, headers: { "Content-Type": res.headers.get("Content-Type") || "application/octet-stream" } });
        await (isFile(url) ? kept : pages).put(new Request(url), copy);
      } catch {
        failed.push(url);
      }
      onProgress?.(++done, files.length, bytes);
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  // drop code files that no saved page uses any more (older versions of the site)
  const keep = new Set(files);
  for (const k of await kept.keys()) if (/\/assets\//.test(k.url) && !keep.has(k.url)) await kept.delete(k);
  try {
    await navigator.storage?.persist?.(); // ask the browser not to clear it when space runs low
  } catch {
    /* not offered */
  }
  const rec = { saved: new Date().toISOString(), data: dataWritten || null, bytes, files: files.length, failed: failed.length };
  try {
    localStorage.setItem(KEY, JSON.stringify(rec));
  } catch {
    /* not remembered */
  }
  return { files: files.length, failed, bytes };
}

/**
 * A note that appears while the device is offline: what the page is showing and how old it is.
 * `el`: the element to fill; `dataTime()`: the time of the data on the page (ISO), or null.
 */
export function offlineNote(el, dataTime = () => null, fmt = (t) => t, { onOnline = null } = {}) {
  if (!el) return;
  const update = () => {
    if (navigator.onLine !== false) {
      el.hidden = true;
      el.textContent = "";
      return;
    }
    const t = dataTime();
    const ageH = t ? (Date.now() - Date.parse(t)) / 3600e3 : null;
    const age = ageH == null ? "" : ageH < 1 ? " (under an hour old)" : ageH < 48 ? ` (${Math.round(ageH)} hours old)` : ` (${Math.round(ageH / 24)} days old)`;
    el.textContent = `No signal: this is the copy saved on this phone${t ? `, with data from ${fmt(t)}${age}` : ""}. ${onOnline ? "The newest data loads by itself when the signal comes back." : "Reload with a signal for the newest data."}`;
    el.hidden = false;
  };
  update();
  addEventListener("online", () => {
    update();
    onOnline?.();
  });
  addEventListener("offline", update);
}

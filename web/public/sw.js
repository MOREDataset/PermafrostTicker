// GEOTITAN offline support for field crews: most of the Dalton Highway has no phone signal, so the
// field trip plan and the station reports keep working from this phone's storage.
//
// Online nothing goes stale: pages and data come from the network first (the copy here is refreshed on
// every visit) and the saved copy is used only when the network fails or takes over 5 seconds. Code and
// photos have fingerprinted or fixed names, so they come from storage first. Other sites (maps, Open-Meteo,
// ASF) are left to the browser: those parts of a report need a signal.
//
// The cache names must match web/src/lib/offline.js, which saves everything at once ("Save for offline").
const PAGES = "geotitan-pages-v1"; // HTML and data: network first
const FILES = "geotitan-files-v1"; // code, styles, photos: storage first
const KEEP = [PAGES, FILES];
const SCOPE = new URL(self.registration.scope).pathname; // "/PermafrostTicker/"
const WAIT_MS = 5000;
const MAX_FILES = 80;

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const k of await caches.keys()) if (k.startsWith("geotitan-") && !KEEP.includes(k)) await caches.delete(k);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(SCOPE)) return;
  if (url.searchParams.has("offline-save")) return; // the page is saving: straight to the network
  const path = url.pathname.slice(SCOPE.length);
  if (path.startsWith("assets/") || path.startsWith("photos/") || path.startsWith("icons/")) {
    if (path === "photos/photos.json") event.respondWith(networkFirst(event, req));
    else event.respondWith(storageFirst(req));
    return;
  }
  if (req.mode === "navigate" || path === "" || path.endsWith(".html")) {
    // one copy per page, whatever its query (site.html?station=...)
    event.respondWith(networkFirst(event, req, new Request(url.origin + url.pathname), true));
    return;
  }
  if (path.startsWith("data/release/")) return; // the research downloads (data.html): straight from the network, not kept here
  if (path.startsWith("data/") || path.endsWith(".webmanifest")) event.respondWith(networkFirst(event, req));
  // cesium/ and anything else: the browser's own handling (the globe needs the network for its imagery)
});

const good = (res) => res && res.ok && res.type === "basic" && !res.redirected;

async function networkFirst(event, req, key = req, page = false) {
  const cache = await caches.open(PAGES);
  const net = fetch(req).then(async (res) => {
    if (good(res)) await cache.put(key, res.clone());
    return res;
  });
  event.waitUntil(net.catch(() => null)); // a slow answer still refreshes the copy here
  let timer;
  try {
    return await Promise.race([net, new Promise((_, no) => (timer = setTimeout(() => no(new Error("slow")), WAIT_MS)))]);
  } catch {
    const hit = await cache.match(key);
    if (hit) return hit;
    try {
      return await net;
    } catch {
      return page ? offlinePage() : Response.error();
    }
  } finally {
    clearTimeout(timer);
  }
}

async function storageFirst(req) {
  const cache = await caches.open(FILES);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (good(res)) {
    await cache.put(req, res.clone());
    const keys = await cache.keys();
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX_FILES))) await cache.delete(k); // oldest first
  }
  return res;
}

function offlinePage() {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>GEOTITAN · No signal</title></head>
<body style="font-family:system-ui,sans-serif;background:#070d1c;color:#eef3ff;margin:0;padding:28px 20px;line-height:1.5">
<main style="max-width:560px;margin:auto"><h1 style="font-size:24px">No signal</h1>
<p>This page was not saved on this phone.</p>
<p><a style="color:#a9c3ff;font-weight:700" href="${SCOPE}plan.html">Open the field trip plan</a>: with “Save for offline” it also opens the station reports.</p></main></body></html>`;
  return new Response(html, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
}

/* Dreamline Overland M2.1. Isolated worker. No fallback to external map services. */
const root = self.registration.scope;
const field = new URL("field.html", root).href;
const cacheName = "dreamline-m21-shell-v10:" + root;
const SHELL = [
  "",
  "index.html",
  "field.html",
  "app.css",
  "prepare.js",
  "app.js",
  "NOTICES.txt",
  "vendor/maplibre-gl.css",
  "vendor/maplibre-gl.mjs",
  "vendor/maplibre-gl-worker.mjs",
  "js/clock.js",
  "js/position.js",
  "js/replay.js",
  "js/coverage.js",
  "js/pack.js",
  "js/style.js",
  "js/sources.js",
  "js/storage.js",
  "js/build.js",
];
const CSP =
  "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'";

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await Promise.all(SHELL.map(async (f) => {
      const url = new URL(f, root).href;
      const r = await fetch(url, { cache: "no-store", redirect: "error" });
      if (!r.ok) throw Error("Could not cache " + (f || "page"));
      await cache.put(url, r);
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => event.waitUntil((async () => {
  const keys = await caches.keys();
  await Promise.all(keys.filter((key) => key.startsWith("dreamline-m21-shell-") && key !== cacheName).map((key) => caches.delete(key)));
  await self.clients.claim();
})()));

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  url.search = "";
  url.hash = "";
  if (!url.href.startsWith(root)) return;
  const name = url.href.slice(root.length);
  if ((url.href === field || url.href === root || url.href === root + "index.html") && event.request.mode === "navigate") {
    event.respondWith((async () => {
      const cache = await caches.open(cacheName);
      const key = url.href === field ? new URL("field.html", root).href : new URL(url.href === root ? "" : "index.html", root).href;
      const cached = await cache.match(key) || await cache.match(root);
      if (!cached) {
        return new Response("M2.1: Stored page missing. Prepare again while connected.", { status: 503 });
      }
      return new Response(await cached.blob(), {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "Content-Security-Policy": CSP,
        },
      });
    })());
    return;
  }
  if (name.startsWith("packs/")) {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(event.request, { cache: "no-store" });
        if (fresh.ok) return fresh;
      } catch {}
      const cache = await caches.open(cacheName);
      const cached = await cache.match(url.href);
      return cached || new Response("M2.1 pack download unavailable: " + name, { status: 504 });
    })());
    return;
  }
  if (SHELL.includes(name) || name.startsWith("asset/")) {
    event.respondWith((async () => {
      const shell = await caches.open(cacheName);
      const cached = await shell.match(url.href);
      if (cached) return cached;
      return new Response("M2.1 asset missing: " + name, { status: 504 });
    })());
  }
});

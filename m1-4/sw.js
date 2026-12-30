/* Dreamline Overland M1.4. Serves its own files from its own cache. No network fallback. */
const root = self.registration.scope;
const field = new URL("field.html", root).href;
const cacheName = "dreamline-m1-shell-v1.4:" + root;
const SHELL = ["", "core.js", "app.js", "maplibre-gl.js", "maplibre-gl-worker.js", "maplibre-gl.css", "manifest.json", "NOTICES.txt"];
const CSP = "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; base-uri 'none'; form-action 'none'";
self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const got = await Promise.all(SHELL.map(async f => {
      const url = new URL(f, root).href;
      const r = await fetch(url, {cache: "no-store", redirect: "error"});
      if (!r.ok) throw Error("Could not cache " + (f || "page"));
      if (!f && !(await r.clone().text()).includes('data-m14="UNSTAMPED"')) throw Error("Wrong test document");
      return [url, r];
    }));
    const cache = await caches.open(cacheName);
    for (const [url, r] of got) await cache.put(url, r);
    await self.skipWaiting();
  })());
});
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  url.search = ""; url.hash = "";
  if (!url.href.startsWith(root)) return;
  const name = url.href.slice(root.length);
  if (url.href === field && event.request.mode === "navigate") {
    event.respondWith((async () => {
      const cached = await (await caches.open(cacheName)).match(root);
      if (!cached) return new Response("M1.4: Stored page missing. Record the failure before returning to setup online.", {status: 503});
      const receipt = crypto.getRandomValues(new Uint32Array(1))[0].toString(16).toUpperCase().padStart(8, "0");
      const html = (await cached.text()).replace('data-m14="UNSTAMPED"', 'data-m14="' + receipt + '"');
      return new Response(html, {headers: {"Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": CSP}});
    })());
  } else if (name && SHELL.includes(name)) {
    event.respondWith((async () => {
      const cached = await (await caches.open(cacheName)).match(url.href);
      return cached || new Response("M14 asset missing: " + name, {status: 504});
    })());
  }
});

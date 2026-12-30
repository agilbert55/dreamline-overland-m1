/* Dreamline Overland M1.3. Serve just one virtual document. No fallback to the network. */
const root = self.registration.scope;
const shell = root;
const field = new URL("field.html", root).href;
const cacheName = "dreamline-m1-shell-v1.3:" + root;
self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const response = await fetch(shell, {cache: "no-store", redirect: "error"});
    if (!response.ok || !(await response.clone().text()).includes("Overland M1.3") || !(await response.clone().text()).includes('data-receipt="UNSTAMPED"'))
      throw Error("Could not cache the test document");
    await (await caches.open(cacheName)).put(shell, response);
    await self.skipWaiting();
  })());
});
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", event => {
  if (event.request.mode !== "navigate" || event.request.url !== field) return;
  event.respondWith((async () => {
    const cached = await (await caches.open(cacheName)).match(shell);
    if (!cached) return new Response("M1.3: Stored page missing. Record the failure before returning to setup online.", {status:503});
    const receipt = crypto.getRandomValues(new Uint32Array(1))[0].toString(16).toUpperCase().padStart(8,"0");
    const html = (await cached.text()).replace('data-receipt="UNSTAMPED"', 'data-receipt="' + receipt + '"');
    return new Response(html, {headers: {"Content-Type":"text/html; charset=utf-8", "Cache-Control":"no-store",
      "Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'" }});
  })());
});

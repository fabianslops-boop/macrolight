// Offline support: pages come from the network first (falling back to the cache after 3 s),
// files of the app itself from the cache first.
const CACHE = "macrolight-v46";
const SHELL = ["/", "/manifest.webmanifest", "/icons/icon-192.png?v=2", "/icons/icon-192-dark.png?v=2"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// only a real page of this app may replace the stored one, never an error or a Wi-Fi login page
const goodPage = res => res && res.ok && res.type === "basic" && (res.headers.get("content-type") || "").includes("text/html");

function navigate(req) {
  const net = fetch(req).then(res => {
    if (goodPage(res)) { const copy = res.clone(); caches.open(CACHE).then(c => c.put("/", copy)); }
    return res;
  });
  // a connection that hangs ("Lie-Fi") should not keep the app from starting
  const slow = new Promise(resolve => setTimeout(resolve, 3000)).then(() => caches.match("/"));
  return Promise.race([net.catch(() => caches.match("/")), slow.then(hit => hit || net)])
    .then(res => res || net)
    .catch(() => caches.match("/"));
}

self.addEventListener("fetch", e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== "GET" || url.pathname.startsWith("/api/")) return;
  if (req.mode === "navigate") { e.respondWith(navigate(req)); return; }
  const own = url.origin === location.origin;
  // manifest and icons: answer from the cache, refresh in the background
  if (own && (url.pathname.endsWith(".webmanifest") || url.pathname.startsWith("/icons/"))) {
    e.respondWith(caches.match(req).then(hit => {
      const fresh = fetch(req).then(res => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); } return res; });
      fresh.catch(() => {});
      return hit || fresh;
    }));
    return;
  }
  e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(res => {
    if (res.ok && (own || req.url.startsWith("https://fonts.") || /^https:\/\/(cdn|fastly)\.jsdelivr\.net\/npm\/(barcode-detector|zxing-wasm)@/.test(req.url))) {
      const copy = res.clone();
      caches.open(CACHE).then(c => c.put(req, copy));
    }
    return res;
  })));
});

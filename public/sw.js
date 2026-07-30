/* Logistics Office offline shell. User-selected Excel files and images never enter this cache. */
const CACHE_NAME = "loa-shell-__BUILD_CACHE_VERSION__";
const BUILD_ASSETS = [/*__BUILD_ASSETS__*/];
const PRECACHE_URLS = [
  "/",
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/apple-touch-icon.png",
  ...BUILD_ASSETS,
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (
    request.method !== "GET" ||
    url.origin !== self.location.origin ||
    url.pathname.startsWith("/api/") ||
    request.headers.has("range")
  ) {
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request);
          if (response.ok) {
            const cache = await caches.open(CACHE_NAME);
            await cache.put("/", response.clone());
          }
          return response;
        } catch {
          return (await caches.match(request)) || (await caches.match("/"));
        }
      })(),
    );
    return;
  }

  const isOcrAsset = url.pathname.startsWith("/ocr/");
  if (
    !isOcrAsset &&
    !["script", "style", "font", "image", "manifest"].includes(request.destination)
  ) {
    return;
  }

  event.respondWith(
    (async () => {
      const cached = await caches.match(request);
      const refreshed = (async () => {
        const response = await fetch(request);
        if (response.ok && response.type === "basic") {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(request, response.clone());
        }
        return response;
      })();
      if (cached) {
        event.waitUntil(refreshed.then(() => undefined).catch(() => undefined));
        return cached;
      }
      return refreshed;
    })(),
  );
});

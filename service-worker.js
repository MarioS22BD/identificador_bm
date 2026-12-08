const CACHE_NAME = "cuenta-clara-shell-v16";
const APP_FILES = [
    "./index.html",
    "./asistente-financiero.html",
    "./css/finance.css",
    "./Js/detector.js",
    "./Js/finance.js?v=12",
    "./Js/dataset.js?v=16",
    "./manifest.webmanifest",
    "./assets/icon.svg"
];

self.addEventListener("install", event => {
    event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(APP_FILES)));
    self.skipWaiting();
});

self.addEventListener("activate", event => {
    event.waitUntil(caches.keys().then(keys => Promise.all(
        keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))
    )));
    self.clients.claim();
});

self.addEventListener("fetch", event => {
    if (event.request.method !== "GET") return;
    const requestUrl = new URL(event.request.url);
    if (requestUrl.origin !== self.location.origin) return;

    if (requestUrl.pathname.endsWith("/models/currency_detector/currency_detector.onnx")) {
        event.respondWith((async () => {
            try {
                const response = await fetch(event.request);
                if (response.ok) {
                    const cache = await caches.open(CACHE_NAME);
                    await cache.put(event.request, response.clone());
                }
                return response;
            } catch (error) {
                const cached = await caches.match(event.request);
                if (cached) return cached;
                throw error;
            }
        })());
        return;
    }

    event.respondWith(caches.match(event.request).then(cached => cached || fetch(event.request).then(response => {
        if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy));
        }
        return response;
    }).catch(() => caches.match("./asistente-financiero.html"))));
});

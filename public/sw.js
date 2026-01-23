const CACHE_NAME = 'foli-cache-v3';
const DATA_CACHE = 'foli-data-cache';
const ASSETS = [
  '/',
  '/index.html',
  '/style.css',
  '/main.js',
  '/manifest.json'
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);

  // 1. Live Data Strategy: Network First (Try internet, fall back to cache)
  // We check for the Vercel Proxy paths here:
  if (url.pathname.startsWith('/siri/') || url.pathname.startsWith('/gtfs/')) {
    e.respondWith(
      caches.open(DATA_CACHE).then(cache => {
        return fetch(e.request)
          .then(response => {
            // If good response, update cache and return
            if (response.status === 200) {
              cache.put(e.request, response.clone());
            }
            return response;
          })
          .catch(() => {
            // If offline, try to return cached data
            return cache.match(e.request);
          });
      })
    );
  } 
  // 2. Static Assets Strategy: Cache First (Speed up load)
  else {
    e.respondWith(
      caches.match(e.request).then((response) => response || fetch(e.request))
    );
  }
});
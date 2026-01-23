const CACHE_NAME = 'foli-cache-v5';
const DATA_CACHE = 'foli-data-cache-v3';
const MAX_DATA_CACHE_SIZE = 50; // Max number of API responses to cache
const ASSETS = [
  '/',
  '/index.html',
  '/style.css',
  '/main.js',
  '/manifest.json'
];

// Trim cache to max size (removes oldest entries first)
async function trimCache(cacheName, maxSize) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  if (keys.length > maxSize) {
    // Delete oldest entries (first in list)
    const toDelete = keys.slice(0, keys.length - maxSize);
    await Promise.all(toDelete.map(key => cache.delete(key)));
  }
}

self.addEventListener('install', (e) => {
  // Skip waiting to activate new SW immediately
  self.skipWaiting();
  e.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
  );
});

// Clean up old caches on activation
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames
          .filter((name) => name !== CACHE_NAME && name !== DATA_CACHE)
          .map((name) => caches.delete(name))
      );
    }).then(() => self.clients.claim())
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
              // Trim cache in background to prevent unbounded growth
              trimCache(DATA_CACHE, MAX_DATA_CACHE_SIZE);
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
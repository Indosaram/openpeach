/**
 * OpenPeach iOS Studio — Minimal Network-First Service Worker
 *
 * Enables iOS Safari / Chrome PWA installability ("Add to Home Screen")
 * without caching or interfering with live HMR, WebSocket streams, or Studio APIs.
 */

const CACHE_NAME = 'openpeach-studio-v1';

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }

  // Never intercept cross-origin, API, WebSocket, or live Wasm hot-reload traffic
  if (url.origin !== self.location.origin) return;
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/ws') ||
    url.searchParams.has('key') ||
    url.pathname.endsWith('.wasm')
  ) {
    return;
  }

  // Network-first with graceful cache fallback for offline shell resilience
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok && res.type === 'basic') {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});

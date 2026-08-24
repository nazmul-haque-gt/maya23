// Bump this on every release that touches any cached file below. The
// fetch handler is cache-first, so if this string doesn't change, the
// browser/WebView will never even notice app.js, audio-recorder.js, etc.
// have new content on disk — it'll keep serving whatever was cached the
// very first time the app ever ran, forever, regardless of new APK builds.
const CACHE_NAME = 'maya-voice-cache-v2';
const ASSETS_TO_CACHE = [
  './',
  './index.html',
  './manifest.json',
  './css/styles.css',
  './js/todo-store.js',
  './js/gemini-tools.js',
  './js/audio-recorder.js',
  './js/audio-player.js',
  './js/visualizer.js',
  './js/live-client.js',
  './js/app.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      console.log('[Service Worker] Pre-caching offline assets');
      return cache.addAll(ASSETS_TO_CACHE);
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keyList) => {
      return Promise.all(
        keyList.map((key) => {
          if (key !== CACHE_NAME) {
            console.log('[Service Worker] Removing old cache', key);
            return caches.delete(key);
          }
        })
      );
    })
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  // Pass WebSocket and Gemini API calls straight to network
  if (event.request.url.includes('generativelanguage.googleapis.com') ||
      event.request.url.startsWith('ws:') || 
      event.request.url.startsWith('wss:')) {
    return;
  }

  // Network-first for the app shell (HTML/JS/CSS): always try to get the
  // latest code first. Only fall back to the cache when offline. This is
  // what actually prevents "I shipped a fix but the phone still runs old
  // code" bugs -- cache-first (the old strategy) can silently serve a
  // stale app.js/audio-recorder.js indefinitely even after new APK builds,
  // because the browser only re-checks this file's own bytes for updates,
  // not the individual assets it lists.
  event.respondWith(
    fetch(event.request)
      .then((networkResponse) => {
        if (networkResponse && networkResponse.status === 200 && networkResponse.type === 'basic') {
          const responseToCache = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(event.request, responseToCache);
          });
        }
        return networkResponse;
      })
      .catch(() => {
        return caches.match(event.request).then((cachedResponse) => {
          return cachedResponse || caches.match('./index.html');
        });
      })
  );
});

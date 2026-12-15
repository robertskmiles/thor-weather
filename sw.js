// Service worker: keeps the app shell available offline. Weather data is cached
// separately in IndexedDB by the app, so API requests pass straight through.
const VERSION = 'thor-v2';
const SHELL = [
  './', 'index.html', 'css/app.css', 'manifest.webmanifest',
  'js/main.js', 'js/graph.js', 'js/panes.js', 'js/data.js', 'js/api.js', 'js/tz.js',
  'js/units.js', 'js/store.js', 'js/icons.js', 'js/sun.js', 'js/map.js',
  'vendor/leaflet/leaflet.js', 'vendor/leaflet/leaflet.css',
  'icons/icon-192.png', 'icons/icon-512.png',
  'img/ws/clouds_broken.png',
  'img/ws/clouds_broken_dark.png',
  'img/ws/clouds_few.png',
  'img/ws/clouds_few_dark.png',
  'img/ws/clouds_overcast.png',
  'img/ws/clouds_overcast_dark.png',
  'img/ws/clouds_scattered.png',
  'img/ws/clouds_scattered_dark.png',
  'img/ws/clouds_unknown.png',
  'img/ws/moon.png',
  'img/ws/precip_drizzle.png',
  'img/ws/precip_freezing_rain.png',
  'img/ws/precip_rain_heavy.png',
  'img/ws/precip_rain_moderate.png',
  'img/ws/precip_rain_slight.png',
  'img/ws/precip_sleet.png',
  'img/ws/precip_snow_heavy.png',
  'img/ws/precip_snow_moderate.png',
  'img/ws/precip_snow_slight.png',
  'img/ws/precip_thunder.png',
  'img/ws/precip_unknown.png',
  'img/ws/sun.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Same-origin files: serve from cache immediately, refresh the cache in the background.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith(caches.open(VERSION).then(async (cache) => {
    const hit = await cache.match(e.request, { ignoreSearch: true });
    const net = fetch(e.request).then((r) => {
      if (r.ok) cache.put(e.request, r.clone());
      return r;
    }).catch(() => hit);
    return hit || net;
  }));
});

const version = 'edu-pomodoro-20270102-1';
const files = [
  './',
  './index.html',
  'style.css',
  'timer.js',
  'model.js',
  'cloud.js',
  'hills.svg',
  '../_shared/design-tokens.css',
  '../_shared/tool-header.js',
  '../_shared/theme-tokens.js',
];
const assets = new Set(files.map((f) => new URL(f, self.location).href));
self.addEventListener('install', (e) =>
  e.waitUntil(
    caches
      .open(version)
      .then((c) => c.addAll(files))
      .then(() => self.skipWaiting()),
  ),
);
self.addEventListener('activate', (e) =>
  e.waitUntil(
    (async () => {
      for (const k of await caches.keys())
        if (k.startsWith('edu-pomodoro-') && k !== version) await caches.delete(k);
      await self.clients.claim();
    })(),
  ),
);
self.addEventListener('fetch', (e) => {
  if (assets.has(e.request.url))
    e.respondWith(caches.open(version).then(async (c) => (await c.match(e.request)) || fetch(e.request)));
});

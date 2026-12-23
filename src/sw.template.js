/* 资产盘点助手 Service Worker：缓存应用外壳与识别引擎，支持离线打开。构建时注入版本号。 */
const CACHE_NAME = 'asset-check-__BUILD_HASH__';
const APP_SHELL = [
  './',
  'index.html',
  'styles.css',
  'app.js',
  'core.js',
  'decoder.js',
  'decoder-worker.js',
  'presets-data.js',
  'vendor/xlsx.full.min.js',
  'vendor/zxing_reader.js',
  'vendor/zxing_reader.wasm',
  'manifest.webmanifest',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png'
];
const INDEX_URL = new URL('index.html', self.registration.scope).href;

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(function (cache) { return cache.addAll(APP_SHELL); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys()
      .then(function (keys) {
        return Promise.all(keys.map(function (key) {
          if (key.indexOf('asset-check-') === 0 && key !== CACHE_NAME) return caches.delete(key);
          return null;
        }));
      })
      .then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // 页面导航：网络优先，离线时回退到缓存的应用首页
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).then(function (resp) {
        if (resp && resp.ok) {
          const copy = resp.clone();
          caches.open(CACHE_NAME).then(function (cache) { cache.put(INDEX_URL, copy); });
        }
        return resp;
      }).catch(function () {
        return caches.match(INDEX_URL).then(function (hit) { return hit || caches.match('./'); });
      })
    );
    return;
  }

  // 静态资源：缓存优先，缺失时走网络并回填缓存
  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then(function (cached) {
      if (cached) return cached;
      return fetch(req).then(function (resp) {
        if (resp && resp.ok) {
          const copy = resp.clone();
          caches.open(CACHE_NAME).then(function (cache) { cache.put(req, copy); });
        }
        return resp;
      });
    })
  );
});

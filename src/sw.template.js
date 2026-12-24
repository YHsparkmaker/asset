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
  'report.js',
  'pdf-sign.js',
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
      .then(function (cache) {
        // 强制走网络取最新外壳，避免浏览器 HTTP 缓存把旧资源装进新版本缓存
        return cache.addAll(APP_SHELL.map(function (u) {
          return new Request(new URL(u, self.registration.scope).href, { cache: 'reload' });
        }));
      })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys()
      .then(function (keys) {
        var oldKeys = keys.filter(function (key) { return key.indexOf('asset-check-') === 0 && key !== CACHE_NAME; });
        return Promise.all(oldKeys.map(function (key) { return caches.delete(key); })).then(function () { return oldKeys.length > 0; });
      })
      .then(function (hadOldCache) {
        return self.clients.claim().then(function () {
          // 升级到新版本后，自动重新载入仍停留在旧版页面的窗口，避免 HTML 已更新而脚本仍是旧缓存
          if (!hadOldCache) return null;
          return self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clients) {
            return Promise.all(clients.map(function (client) {
              try { return client.navigate(client.url).catch(function () { return null; }); }
              catch (e) { return null; }
            }));
          });
        });
      })
  );
});

self.addEventListener('fetch', function (event) {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // 页面与静态资源一律网络优先：在线始终拿最新版本并回填缓存；断网回退到缓存
  event.respondWith(
    fetch(req).then(function (resp) {
      if (resp && resp.ok) {
        const copy = resp.clone();
        const key = req.mode === 'navigate' ? INDEX_URL : req;
        caches.open(CACHE_NAME).then(function (cache) { cache.put(key, copy); });
      }
      return resp;
    }).catch(function () {
      const key = req.mode === 'navigate' ? INDEX_URL : req;
      return caches.match(key, { ignoreSearch: true }).then(function (hit) {
        if (hit) return hit;
        if (req.mode === 'navigate') return caches.match('./');
        return hit;
      });
    })
  );
});

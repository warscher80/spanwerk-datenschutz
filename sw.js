/* Dreikönigsmarkt Kassa – Service Worker
   Ziel: läuft auch ohne Internet sauber weiter.
   - kassa.html + manifest.json: network-first (frische Version wenn online, Cache wenn offline)
   - Logo/Icons/QR: cache-first, mit Netz-Fallback
   Greift NUR auf die Kassa-Dateien zu, lässt alles andere unangetastet. */
const CACHE = 'kassa-v11';
const ASSETS = ['./kassa.html', './dreikoenigsmarkt-logo.png', './manifest.json', './qrcode.js',
                './scl-logo.png', './scl-emblem.png',
                './icon-192.png', './icon-512.png', './icon-maskable-512.png', './apple-touch-icon.png'];

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await Promise.all(ASSETS.map(async url => {
      try {
        const res = await fetch(url, { cache: 'reload' });
        if (res && res.ok) await cache.put(url, res);
      } catch (_) {}
    }));
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.indexOf('kassa-') === 0 && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function networkFirst(req, cacheKey) {
  return fetch(req).then(r => {
    if (r && r.ok) {
      const cp = r.clone();
      caches.open(CACHE).then(c => c.put(cacheKey, cp)).catch(() => {});
      return r;
    }
    return caches.match(cacheKey).then(cached => cached || r);
  }).catch(() => caches.match(cacheKey));
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  let url;
  try { url = new URL(req.url); } catch (_) { return; }

  const isHtml   = url.pathname.endsWith('/kassa.html');
  const isManifest = url.pathname.endsWith('/manifest.json');
  const isAsset  = /\/(dreikoenigsmarkt-logo\.png|qrcode\.js|scl-logo\.png|scl-emblem\.png|icon-192\.png|icon-512\.png|icon-maskable-512\.png|apple-touch-icon\.png)$/.test(url.pathname);
  const isAppNav = req.mode === 'navigate' && isHtml;

  if (isHtml || isAppNav) {
    e.respondWith(networkFirst(req, './kassa.html'));
    return;
  }

  if (isManifest) {
    e.respondWith(networkFirst(req, './manifest.json'));
    return;
  }

  if (isAsset) {
    e.respondWith(
      caches.match(req).then(r => r || fetch(req).then(rr => {
        if (rr && rr.ok) {
          const cp = rr.clone();
          caches.open(CACHE).then(c => c.put(req, cp)).catch(() => {});
        }
        return rr;
      }))
    );
  }
  // alle anderen Anfragen: normal (kein Eingriff)
  // Tesseract.js (CDN) wird bewusst NICHT gecacht – OCR nur bei Bedarf und mit Netz.
});

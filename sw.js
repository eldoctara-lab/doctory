/* دكتوري — service worker
   بيخلي التطبيق يفتح من غير نت، وبيحدّث نفسه لما تنزل نسخة جديدة. */

const VERSION = 'doctory-v0.3.0';
const SHELL = [
    './',
    './index.html',
    './styles.css',
    './app.js',
    './manifest.webmanifest',
    './icon-192.png',
    './icon-512.png',
];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(VERSION).then((cache) => cache.addAll(SHELL)).then(() => {
            // أول نسخة بتاخد مكانها على طول؛ التحديثات بتستنى إشارة من الصفحة.
            if (!self.registration.active) return self.skipWaiting();
            return undefined;
        })
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
            .then(() => self.clients.claim())
    );
});

self.addEventListener('message', (event) => {
    if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'GET') return;
    const url = new URL(req.url);

    // نداءات السيرفر بتاعنا لازم تروح للنت على طول.
    if (url.origin !== self.location.origin) return;

    // صفحات: الأحدث الأول، ولو مفيش نت نرجع المخزّن.
    if (req.mode === 'navigate' || (req.headers.get('accept') || '').includes('text/html')) {
        event.respondWith(
            fetch(req)
                .then((res) => {
                    const copy = res.clone();
                    caches.open(VERSION).then((c) => c.put(req, copy));
                    return res;
                })
                .catch(() => caches.match(req).then((r) => r || caches.match('./index.html')))
        );
        return;
    }

    // ملفات التطبيق: من الكاش، وبنحدّثها في الخلفية.
    event.respondWith(
        caches.match(req).then((cached) => {
            const network = fetch(req)
                .then((res) => {
                    const copy = res.clone();
                    caches.open(VERSION).then((c) => c.put(req, copy));
                    return res;
                })
                .catch(() => cached);
            return cached || network;
        })
    );
});

/* دكتوري — service worker
   بيخلي التطبيق يفتح من غير نت، وبيحدّث نفسه لما تنزل نسخة جديدة. */

const VERSION = 'doctory-v0.14.2';
const SHELL = [
    './',
    './index.html',
    './styles.css',
    './app.js',
    './app.html',
    './manifest.webmanifest',
    './icon-192.png',
    './icon-512.png',
    './cairo.ttf',
];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(VERSION)
            .then((cache) => Promise.all(SHELL.map((u) => cache.add(u).catch(() => null))))
            .then(() => {
            // النسخة الجديدة بتاخد مكان القديمة على طول، عشان محدش يفضل شايف نسخة قديمة.
            return self.skipWaiting();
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
                .catch(() => caches.match(req, { ignoreSearch: true }).then((r) => r || caches.match('./index.html', { ignoreSearch: true })))
        );
        return;
    }

    // ملفات التطبيق: من الكاش، وبنحدّثها في الخلفية.
    event.respondWith(
        caches.match(req, { ignoreSearch: true }).then((cached) => {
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

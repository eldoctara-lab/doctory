/* دكتوري — service worker
   بيخلي التطبيق يفتح من غير نت، وبيحدّث نفسه لما تنزل نسخة جديدة. */

const VERSION = 'doctory-v0.41.49';
const SHELL = [
    './',
    './index.html',
    './styles.css?v=0.41.49',
    './fonts/fonts.css',
    './fonts/00b30da798.woff2',
    './fonts/567244088c.woff2',
    './fonts/5ab42dd5a7.woff2',
    './fonts/dda02519c2.woff2',
    './fonts/aref-ar-400.woff2',
    './fonts/aref-ar-700.woff2',
    './fonts/aref-lat-400.woff2',
    './fonts/aref-lat-700.woff2',
    './fonts/playfair-lat-600.woff2',
    './fonts/playfair-lat-700.woff2',
    './app.js?v=0.41.49',
    './app.html?v=0.41.49',
    './manifest.webmanifest',
    './icon-192.png',
    './icon-512.png',
    './fonts/cairo-arabic.woff2',
    './fonts/cairo-latin.woff2',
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

    // ملفات التطبيق: بنطابق نفس اللينك بالظبط الأول (فالنسخة الجديدة تنزل من النت)،
    // ولو مفيش نت بنرجع أي نسخة مخزّنة عشان التطبيق يفتح أوفلاين.
    const isCode = /\.(js|css)$/.test(url.pathname);
    event.respondWith((async () => {
        if (isCode) {
            try {
                const res = await fetch(req);
                const copy = res.clone();
                caches.open(VERSION).then((c) => c.put(req, copy));
                return res;
            } catch (e) {
                const loose = await caches.match(req, { ignoreSearch: true });
                if (loose) return loose;
                return new Response('', { status: 504, statusText: 'offline' });
            }
        }
        const exact = await caches.match(req);
        if (exact) return exact;
        try {
            const res = await fetch(req);
            const copy = res.clone();
            caches.open(VERSION).then((c) => c.put(req, copy));
            return res;
        } catch (e) {
            const loose = await caches.match(req, { ignoreSearch: true });
            if (loose) return loose;
            return new Response('', { status: 504, statusText: 'offline' });
        }
    })());
});

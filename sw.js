/* دكتوري — service worker
   بيخلي التطبيق يفتح من غير نت، وبيحدّث نفسه لما تنزل نسخة جديدة. */

const VERSION = 'doctory-v0.20.3';
const SHELL = [
    './',
    './index.html',
    './styles.css?v=0.20.0',
    './fonts/fonts.css',
    './fonts/00b30da798.woff2',
    './fonts/20f3cd7892.woff2',
    './fonts/395290514d.woff2',
    './fonts/3a07650c46.woff2',
    './fonts/4ee8fc9834.woff2',
    './fonts/530915311f.woff2',
    './fonts/5344fa57ba.woff2',
    './fonts/567244088c.woff2',
    './fonts/586b7be8a0.woff2',
    './fonts/5ab42dd5a7.woff2',
    './fonts/77f4bc827f.woff2',
    './fonts/983e909462.woff2',
    './fonts/a39bac68c3.woff2',
    './fonts/b9f68601ff.woff2',
    './fonts/cd801fd7fb.woff2',
    './fonts/dda02519c2.woff2',
    './fonts/ec84a3760f.woff2',
    './fonts/eef1e49772.woff2',
    './fonts/f55b8d3974.woff2',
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

    // ملفات التطبيق: بنطابق نفس اللينك بالظبط الأول (فالنسخة الجديدة تنزل من النت)،
    // ولو مفيش نت بنرجع أي نسخة مخزّنة عشان التطبيق يفتح أوفلاين.
    event.respondWith((async () => {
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

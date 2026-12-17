// 서비스워커: 앱 파일을 저장해 두고 인터넷이 없어도 풀이 화면이 열리게 함
const CACHE = 'siheompan-v20';
const CORE = [
  './',
  'index.html',
  'privacy.html',
  'config.js',
  'manifest.webmanifest',
  'css/app.css',
  'icons/icon-192.png',
  'js/main.js', 'js/util.js', 'js/ui.js', 'js/router.js', 'js/model.js', 'js/db.js', 'js/render.js', 'js/install.js',
  'js/pdfutil.js', 'js/layout.js', 'js/gemini.js', 'js/extract.js', 'js/viewer.js', 'js/session.js', 'js/sync.js', 'js/textformat.js', 'js/claude.js', 'js/notepad.js', 'js/support.js', 'js/ads.js',
  'js/views/home.js', 'js/views/set.js', 'js/views/importer.js', 'js/views/editor.js',
  'js/views/solve.js', 'js/views/wrong.js', 'js/views/settings.js', 'js/views/note.js', 'js/views/ask.js',
];
const CDN = [
  'https://cdn.jsdelivr.net/npm/marked@12.0.2/lib/marked.esm.js',
  'https://cdn.jsdelivr.net/npm/dompurify@3.1.6/dist/purify.es.mjs',
  'https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.mjs',
  'https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css',
];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await c.addAll(CORE);
    await Promise.allSettled(CDN.map((u) => c.add(u)));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin) {
    e.respondWith(networkFirst(req));
  } else if (url.hostname === 'cdn.jsdelivr.net' || (url.hostname === 'www.gstatic.com' && url.pathname.startsWith('/firebasejs/'))) {
    e.respondWith(cacheFirst(req)); // 버전이 고정된 라이브러리 주소라 바뀌지 않음
  }
  // Gemini·Firebase API 요청은 건드리지 않음
});

async function networkFirst(req) {
  const c = await caches.open(CACHE);
  try {
    const res = await fetch(req);
    if (res.ok) c.put(req, res.clone());
    return res;
  } catch (err) {
    const hit = await c.match(req, { ignoreSearch: true });
    if (hit) return hit;
    if (req.mode === 'navigate') {
      const shell = await c.match('index.html');
      if (shell) return shell;
    }
    throw err;
  }
}

async function cacheFirst(req) {
  const c = await caches.open(CACHE);
  const hit = await c.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) c.put(req, res.clone());
  return res;
}

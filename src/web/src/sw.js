// 빌드할 때 vite.config.js가 버전과 파일 목록을 채운다.
const CACHE = 'pdf-reading-path-__VERSION__';
const FILES = __FILES__;
// 글자 읽기에 쓰는 큰 파일. 미리 받지 않고, 처음 쓸 때 받아 따로 보관한다
const OCR_CACHE = 'readable-ocr-__OCR_VERSION__';
const OCR_FILES = __OCR_FILES__.map((f) => new URL(f, self.location).href);

// 브라우저가 잠시 보관해 둔 예전 파일이 새 버전에 섞이지 않게 서버에 다시 물어본다
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES.map((f) => new Request(f, { cache: 'no-cache' })))));
});

// 새 버전은 열린 창을 모두 닫거나, 아직 아무것도 하지 않은 창이 부탁할 때 바뀐다.
// 다른 창이 있으면 바꾸지 않는다. 그 창에서 편집하는 중일 수 있다.
self.addEventListener('message', (event) => {
  if (event.data !== 'update') return;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) =>
      windows.length > 1 ? event.source.postMessage('busy') : self.skipWaiting()
    )
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => /^(pdf-reading-path|readable-ocr)-/.test(k) && k !== CACHE && k !== OCR_CACHE).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (OCR_FILES.includes(url.href)) {
    event.respondWith(
      caches.open(OCR_CACHE).then(async (cache) => {
        const kept = await cache.match(url.href);
        if (kept) return kept;
        const resp = await fetch(event.request);
        if (resp.ok) event.waitUntil(cache.put(url.href, resp.clone()));
        return resp;
      })
    );
    return;
  }
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const page = event.request.mode === 'navigate' ? './' : event.request;
      return (await cache.match(page, { ignoreSearch: true })) || fetch(event.request);
    })
  );
});

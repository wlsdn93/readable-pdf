// 빌드할 때 vite.config.js가 버전과 파일 목록을 채운다.
const CACHE = 'pdf-reading-path-__VERSION__';
const FILES = __FILES__;
// 글자 읽기에 쓰는 큰 파일. 미리 받지 않고, 처음 쓸 때 받아 따로 보관한다
const OCR_CACHE = 'readable-ocr-__OCR_VERSION__';
const OCR_FILES = __OCR_FILES__.map((f) => new URL(f, self.location).href);

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)));
});

// 새 버전은 열린 창을 모두 닫은 뒤에 바뀐다. 편집하는 도중에 앱이 바뀌지 않게 하기 위해서다.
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
      const page = event.request.mode === 'navigate' ? './index.html' : event.request;
      return (await cache.match(page, { ignoreSearch: true })) || fetch(event.request);
    })
  );
});

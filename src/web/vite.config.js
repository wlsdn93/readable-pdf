import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { defineConfig } from 'vite';

// 브라우저가 다른 서버로의 전송을 막게 한다. "파일이 밖으로 나가지 않는다"는 약속을 코드가 아니라 정책으로 지킨다.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data: blob:",
  "worker-src 'self' blob:",
  "connect-src 'self' data: blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

// 빌드한 파일을 모두 미리 받아 두는 서비스 워커를 만든다. 한 번 열면 인터넷 없이도 쓸 수 있다.
function offline() {
  let outDir;
  return {
    name: 'offline',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    transformIndexHtml: () => [
      { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' },
    ],
    closeBundle() {
      const files = readdirSync(outDir, { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile() && !['sw.js', '_headers', '404.html', 'og.png', 'sitemap.xml', 'robots.txt'].includes(f.name) && !f.name.startsWith('.'))
        .map((f) => join(f.parentPath, f.name))
        .sort();
      const isOcr = (f) => /[\\/]ocr[\\/]|ort-wasm|ocr\.worker/.test(f);
      const describe = (list) => {
        const hash = createHash('sha256');
        // 빌드한 컴퓨터가 달라도 내용이 같으면 같은 버전이 되게 상대 경로를 쓴다
        list.forEach((f) => hash.update(relative(outDir, f).split(sep).join('/')).update(readFileSync(f)));
        const urls = list.map((f) => `./${relative(outDir, f).split(sep).map(encodeURIComponent).join('/')}`)
          // 많은 호스팅이 /index.html을 /로 돌려보낸다. 돌려보낸 응답은 오프라인에서 쓸 수 없다
          .map((url) => (url === './index.html' ? './' : url));
        return [hash.digest('hex').slice(0, 12), JSON.stringify(urls)];
      };
      const [version, urls] = describe(files.filter((f) => !isOcr(f)));
      const [ocrVersion, ocrUrls] = describe(files.filter(isOcr));
      const source = readFileSync(new URL('./src/sw.js', import.meta.url), 'utf8')
        .replace('__VERSION__', version)
        .replace('__FILES__', urls)
        .replace('__OCR_VERSION__', ocrVersion)
        .replace('__OCR_FILES__', ocrUrls);
      writeFileSync(join(outDir, 'sw.js'), source);
      // 배포 직후에는 새 파일이 아직 없는 서버가 있다. 그때의 잘못된 응답이 굳지 않게 오래 보관하라고 하지 않는다.
      // 빠른 재방문은 서비스 워커가 맡는다
      // Cloudflare Pages와 Netlify가 읽는 응답 헤더. 워커까지 같은 정책을 따르게 한다
      writeFileSync(
        join(outDir, '_headers'),
        `/*\n  Content-Security-Policy: ${CSP}; frame-ancestors 'none'\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: no-referrer\n` +
          '/sw.js\n  Cache-Control: no-cache\n/app/*\n  Cache-Control: no-cache\n'
      );
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [offline()],
  optimizeDeps: {
    exclude: ['mupdf', 'onnxruntime-web'],
  },
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    assetsDir: 'app',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('pdfjs-dist')) return 'vendor-pdfjs';
          if (id.includes('mupdf')) return 'vendor-mupdf-wasm';
        },
      },
    },
  },
});

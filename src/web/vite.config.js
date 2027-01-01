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
        .filter((f) => f.isFile() && f.name !== 'sw.js' && !f.name.startsWith('.'))
        .map((f) => join(f.parentPath, f.name))
        .sort();
      const isOcr = (f) => /[\\/]ocr[\\/]|ort-wasm|ocr\.worker/.test(f);
      const describe = (list) => {
        const hash = createHash('sha256');
        list.forEach((f) => hash.update(f).update(readFileSync(f)));
        const urls = list.map((f) => `./${relative(outDir, f).split(sep).map(encodeURIComponent).join('/')}`);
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

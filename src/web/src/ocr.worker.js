// 글자 읽기는 오래 걸리므로 화면과 따로 돈다. 처음 쓸 때만 모델과 실행 엔진을 받는다.
import * as ort from 'onnxruntime-web/wasm';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import { createOcr } from './ocr-core.js';

ort.env.wasm.wasmPaths = { wasm: wasmUrl };
ort.env.wasm.numThreads = 1; // 여러 스레드는 서버 설정이 필요해, 어디에나 올릴 수 있도록 하나만 쓴다
ort.env.logLevel = 'error';

const FILES = ['PP-OCRv5_mobile_det.onnx', 'korean_PP-OCRv5_mobile_rec.onnx', 'korean_chars.json'];
let ready = null;

async function load(base) {
  let got = 0;
  const [det, rec, chars] = await Promise.all(
    FILES.map(async (name) => {
      const resp = await fetch(new URL(`ocr/${name}`, base));
      if (!resp.ok) throw new Error(`${name}: ${resp.status}`);
      const parts = [];
      for (const reader = resp.body.getReader(); ;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value);
        got += value.length;
        postMessage({ type: 'load', got });
      }
      return new Uint8Array(await new Blob(parts).arrayBuffer());
    })
  );
  const options = { executionProviders: ['wasm'], logSeverityLevel: 3 };
  return createOcr(
    ort,
    await ort.InferenceSession.create(det, options),
    await ort.InferenceSession.create(rec, options),
    JSON.parse(new TextDecoder().decode(chars))
  );
}

onmessage = async ({ data: { base, image } }) => {
  try {
    ready ||= load(base);
    const lines = await (await ready).read(image, (i, n) => postMessage({ type: 'line', i, n }));
    postMessage({ type: 'done', lines });
  } catch (e) {
    ready = null;
    postMessage({ type: 'error', message: e.message });
  }
};

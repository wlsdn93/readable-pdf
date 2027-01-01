// 글자 읽기 워커를 부르는 쪽. 다 쓰면 stopOcr로 워커를 닫아 메모리를 돌려준다.
let worker = null;
let cancel = null;

export function readImage(image, onProgress) {
  worker ||= new Worker(new URL('./ocr.worker.js', import.meta.url), { type: 'module' });
  return new Promise((resolve, reject) => {
    cancel = () => resolve(null);
    worker.onmessage = ({ data }) => {
      if (data.type === 'done') resolve(data.lines);
      else if (data.type === 'error') reject(new Error(data.message));
      else onProgress(data);
    };
    worker.onerror = (e) => reject(new Error(e.message || 'OCR'));
    worker.postMessage({ base: document.baseURI, image }, [image.data.buffer]);
  });
}

export function stopOcr() {
  worker?.terminate();
  worker = null;
  cancel?.();
  cancel = null;
}

// 고치던 문서를 이 브라우저 안(IndexedDB)에만 보관한다. LocalStorage는 용량이 작아 PDF를 담을 수 없다.
const DB = 'pdf-reading-path';
const SHAPE = 2; // 분석 결과의 모양이 바뀌면 올린다. 모양이 다른 보관본은 버린다.
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('draft');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run(mode, work) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('draft', mode);
      const result = work(tx.objectStore('draft'));
      tx.oncomplete = () => resolve(result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

// 다른 탭에서 시작한 문서를 덮어쓰거나 지우지 않는다.
function updateDraft(id, change) {
  return run('readwrite', (store) => {
    const request = store.get('edits');
    request.onsuccess = () => {
      if (request.result?.id !== id) store.transaction.abort();
      else change(store);
    };
  });
}

export const saveDraft = (edits, file = null) =>
  updateDraft(file ? undefined : edits.id, (store) => {
    if (file) store.put(file, 'file');
    store.put({ ...edits, shape: SHAPE, savedAt: Date.now() }, 'edits');
  });

export const clearDraft = (id) => updateDraft(id, (store) => store.clear());

export async function loadDraft() {
  const edits = (await run('readonly', (store) => store.get('edits'))).result;
  if (!edits) return null;
  const file = (await run('readonly', (store) => store.get('file'))).result;
  if (edits.shape !== SHAPE || edits.id !== file?.id || Date.now() - edits.savedAt > KEEP_MS) {
    await clearDraft(edits.id);
    return null;
  }
  return { file, edits };
}

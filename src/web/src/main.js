import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  analyzeLayout, analyzeOcr, extractPageItems, guessLanguage, isHeadingRole, isTableNode, openPdfJsDocument, readText,
} from './analyzer.js';
import { clearDraft, loadDraft, saveDraft } from './draft.js';
import { applyStaticText, LANGS, setUiLang, t, uiLang } from './i18n.js';
import { LINKS } from './links.js';
import { readImage, stopOcr } from './ocr.js';
import { buildReport, escHtml } from './report.js';
import { localVoice, speak, spokenText, stopSpeech } from './speech.js';

let compilerModule = null;
const loadCompiler = () => (compilerModule ||= import('./compiler.js'));

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

// 화면 언어에 맞는 예시를 보여 준다. 이름은 문서의 언어로 쓴다
const SAMPLES = {
  ko: [['welfare-programs', '복지관 안내문'], ['town-newsletter', '마을 소식지'], ['vaccination-notice', '예방접종 안내']],
  en: [['community-garden', 'Community garden guide']],
};
const ROLES = ['H1', 'H2', 'H3', 'P', 'Figure', 'Artifact'];
const DOC_LANGS = ['en', 'ko', 'ja', 'zh', 'zh-TW', 'es', 'fr', 'de', 'pt', 'it', 'nl', 'pl', 'tr', 'vi', 'id', 'th', 'hi', 'ru', 'uk', 'el', 'ar', 'he'];
const EDITABLE = ['role', 'alt', 'isHeaderRow', 'readAs', 'readCells'];
const BAR = 72; // 위쪽 막대의 높이. styles.css의 --bar와 같다

const state = {
  fileName: '',
  rawBytes: null,
  pdfDoc: null,
  info: {},
  docLang: 'en',
  currentPage: 1,
  numPages: 0,
  wantedPage: 1,          // 넘기는 중인 쪽. 빨리 눌러도 누른 만큼 넘어간다
  renderToken: 0,
  analysis: null,
  editedPages: new Map(), // 쪽 번호 -> 분석 결과 (고친 내용 포함)
  analyzing: new Map(),   // 쪽 번호 -> 분석 중인 약속
  mode: 'after',          // 'before' | 'after'
  eye: true,
  speaking: false,
  speakingIndex: -1,
  sel: [],                // 고른 줄
  anchor: null,           // Shift로 이어 고를 때의 시작 줄
  hover: null,
  history: [],
  future: [],
  confirmed: new Set(),   // 사람이 괜찮다고 한 일과 확인한 쪽
  allFixes: false,
  ocrRun: 0,              // 글자를 읽는 중이면 0이 아니다
  // 자동 보관
  dirty: false,           // 저장하지 않은 편집이 있는지
  revision: 0,
  keptRevision: 0,        // 여기까지의 편집을 브라우저에 보관했다
  keptPage: 0,
  touched: new Set(),     // 손댄 쪽. 나머지는 다시 분석하면 되므로 보관하지 않는다
  draftId: null,
};

const el = Object.fromEntries(
  [...document.querySelectorAll('[id]')].map((n) => [n.id.replace(/-(\w)/g, (_, c) => c.toUpperCase()), n])
);

function formatBytes(n) {
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
const announce = (text) => { el.announcer.textContent = text; };
// 쓰고 있는 칸. 첫 글자만 적어도 끝난 일로 치지 않도록, 칸을 벗어날 때까지 고칠 곳에 남긴다
let writing = null;
const isBeingWritten = (n) => writing?.id === n.id && document.activeElement === writing.input;
const isMissingAlt = (n) => n.role === 'Figure' && !(n.alt || '').trim();
const isBlankAdded = (n) => Boolean(n.added && n.role !== 'Figure' && !readText(n).trim());
const isImage = (n) => Boolean(n.isDetectedImage || n.grouped);
const nodesOf = () => state.analysis.cleanLogical;
const nodeOfRow = (row) => nodesOf()[[...el.tagList.children].indexOf(row.parentElement)];
// 고른 줄 가운데 하나를 잡으면 고른 줄이 모두 따라온다
const groupOf = (node) => (state.sel.includes(node) ? [...state.sel] : [node]);

// --- 듣기 ---
function stopSpeaking() {
  state.speaking = false;
  stopSpeech();
  el.speakBtn.textContent = t('listen');
  el.speakBtn.title = '';
  setCurrent(-1);
}

// 목록을 다시 그리지 않고 표시만 옮긴다. 다시 그리면 키보드 초점이 사라진다.
function setCurrent(idx, scroll = false) {
  state.speakingIndex = idx;
  if (!state.analysis) return;
  const list = state.mode === 'before' ? el.rawList : el.tagList;
  for (const n of list.children) n.classList.remove('is-current');
  const row = list.children[idx];
  row?.classList.add('is-current');
  if (scroll) row?.scrollIntoView({ block: 'nearest' });
  renderOverlay();
}

async function startSpeaking() {
  const { analysis, mode } = state;
  const voice = await localVoice(state.docLang);
  if (!voice) return showStatus(t('listen.unsupported'));
  if (state.analysis !== analysis || state.mode !== mode) return; // 그사이 쪽이 바뀌었다
  const lines =
    state.mode === 'before'
      ? state.analysis.classified.map((it) => it.str)
      : nodesOf().map((n) => (n.role === 'Artifact' ? '' : spokenText(n, state.docLang)));
  const queue = lines.map((text, index) => ({ text, index })).filter((q) => q.text.trim());
  if (!queue.length) return;
  stopSpeech();
  state.speaking = true;
  el.speakBtn.textContent = t('listen.stop');
  let at = 0;
  const next = () => {
    if (!state.speaking || at >= queue.length) return stopSpeaking();
    const { text, index } = queue[at++];
    el.speakBtn.title = t('listen.progress', { i: at, n: queue.length });
    setCurrent(index, true);
    speak(text, voice, {
      onend: () => state.speaking && next(),
      onerror: () => state.speaking && stopSpeaking(),
    });
  };
  next();
}

async function speakLine(idx) {
  stopSpeaking();
  if (state.mode !== 'after') setMode('after');
  setCurrent(idx, true);
  const node = nodesOf()[idx];
  const voice = await localVoice(state.docLang);
  if (!voice) showStatus(t('listen.unsupported'));
  else if (state.speakingIndex === idx && nodesOf()[idx] === node) speak(spokenText(node, state.docLang), voice);
}

const JUMPS = { h: (n) => isHeadingRole(n.role), g: (n) => n.role === 'Figure', t: isTableNode };
function jump(key) {
  const list = nodesOf();
  const start = state.mode === 'after' ? state.speakingIndex + 1 : 0;
  for (let k = 0; k < list.length; k++) {
    const i = (start + k) % list.length;
    if (JUMPS[key](list[i])) return speakLine(i);
  }
  showStatus(t(`none.${key}`));
}

// --- 열기 ---
// 한 쪽을 분석해 기억해 둔다. 화면, 고칠 곳, 저장이 모두 같은 결과를 쓴다.
function analyzePage(n) {
  if (state.editedPages.has(n)) return Promise.resolve(state.editedPages.get(n));
  if (state.analyzing.has(n)) return state.analyzing.get(n);
  const { pdfDoc, rawBytes, editedPages, analyzing } = state;
  const work = (async () => {
    const page = await pdfDoc.getPage(n);
    let data = await extractPageItems(page, pdfjsLib);
    page.cleanup(); // 긴 문서에서 쪽마다 그림이 메모리에 쌓이지 않게 한다
    let viaMupdf = false;
    if (data.items.length < 2) {
      try {
        const other = (await loadCompiler()).extractWithMupdf(rawBytes, n - 1);
        if (other.items.length > data.items.length) {
          data = other;
          viaMupdf = true;
        }
      } catch (e) {
        console.warn('MuPDF:', e);
      }
    }
    const analysis = { ...analyzeLayout(data), viaMupdf };
    editedPages.set(n, analysis);
    return analysis;
  })().finally(() => analyzing.delete(n));
  analyzing.set(n, work);
  return work;
}
const analyzeAll = () => Promise.all(Array.from({ length: state.numPages }, (_, i) => analyzePage(i + 1)));

// 나머지 쪽도 뒤에서 차례로 살펴 고칠 곳을 모은다
async function scanAllPages() {
  const doc = state.pdfDoc;
  for (let n = 1; n <= doc.numPages; n++) {
    try {
      await analyzePage(n);
    } catch (e) {
      if (state.pdfDoc === doc) console.error(e);
      return;
    }
    if (state.pdfDoc !== doc) return; // 그사이 다른 문서를 열었다
    if (state.mode === 'after') renderFixes();
  }
}

async function drawPage(page, n, analysis) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { alpha: false });
  if (analysis.viaMupdf) {
    const image = (await loadCompiler()).renderWithMupdf(state.rawBytes, n - 1, 1.6);
    canvas.width = image.width;
    canvas.height = image.height;
    ctx.putImageData(image, 0, 0);
    return canvas;
  }
  const viewport = page.getViewport({ scale: 1.6 });
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  await page.render({ canvasContext: ctx, viewport, annotationMode: pdfjsLib.AnnotationMode.ENABLE_FORMS }).promise;
  return canvas;
}

// 다 준비된 뒤에 한꺼번에 바꾼다. 쪽을 빨리 넘겨도 앞 쪽의 결과가 뒤늦게 끼어들지 않는다.
async function showPage(n) {
  const token = ++state.renderToken;
  state.wantedPage = n;
  stopSpeaking();
  const page = await state.pdfDoc.getPage(n);
  const analysis = await analyzePage(n);
  const canvas = await drawPage(page, n, analysis);
  if (token !== state.renderToken) return false;

  Object.assign(state, { currentPage: n, analysis, sel: [], anchor: null, hover: null });
  el.pdfCanvas.width = canvas.width;
  el.pdfCanvas.height = canvas.height;
  el.pdfCanvas.getContext('2d', { alpha: false }).drawImage(canvas, 0, 0);
  el.app.style.setProperty('--ratio', String(canvas.width / canvas.height));
  renderAll(true);
  return true;
}

const PAPER = [['A4', 595, 842], ['A3', 842, 1191], ['A5', 420, 595], ['B5', 516, 729], ['Letter', 612, 792], ['Legal', 612, 1008]];
// "Hwp 2022 12.0.0.4426" -> "Hwp 2022", "ReportLab PDF Library - (opensource)" -> "ReportLab PDF Library"
const appName = (raw) => {
  const name = (raw || '').replace(/[\u0000-\u001f]/g, '').replace(/\s+\d+(\.\d+){2,}.*$/, '').replace(/(\S)\s*[-–]?\s*\(.*$/, '$1').trim();
  return /^\(?(anonymous|unspecified|unknown)\)?$/i.test(name) ? '' : name.slice(0, 32);
};
async function readInfo(pdfDoc) {
  const [meta, mark, page] = await Promise.all([
    pdfDoc.getMetadata().catch(() => null), pdfDoc.getMarkInfo().catch(() => null), pdfDoc.getPage(1),
  ]);
  const [x0, y0, x1, y1] = page.view;
  const [w, h] = [x1 - x0, y1 - y0].sort((a, b) => a - b);
  return {
    paper: PAPER.find(([, pw, ph]) => Math.abs(pw - w) < 4 && Math.abs(ph - h) < 4)?.[0] || '',
    app: appName(meta?.info?.Creator) || appName(meta?.info?.Producer),
    tagged: Boolean(mark?.Marked),
    lang: meta?.info?.Language || '',
  };
}

async function openPdf(bytes, name, resume = null) {
  el.fileError.textContent = '';
  // 먼저 열어 보고, 성공했을 때만 지금 문서를 바꾼다
  let pdfDoc;
  let info;
  try {
    pdfDoc = await openPdfJsDocument(pdfjsLib, bytes, { enableXfa: true });
    info = await readInfo(pdfDoc);
  } catch (err) {
    console.error(err);
    el.fileError.textContent = t(err?.name === 'PasswordException' ? 'error.password' : 'error.broken', { name });
    return;
  }
  if (!resume && (state.dirty || !el.draft.hidden)) {
    if (!window.confirm(t('confirm.discard')) || !(await dropDraft())) {
      await pdfDoc.destroy();
      return;
    }
  }
  hideDraftOffer();
  endOcr();
  stopSpeaking();
  state.pdfDoc?.destroy().catch(() => {});
  Object.assign(state, {
    pdfDoc, info, fileName: name, rawBytes: bytes, numPages: pdfDoc.numPages, analysis: null,
    editedPages: resume?.pages || new Map(), analyzing: new Map(),
    history: [], future: [], allFixes: false, mode: 'after',
    confirmed: resume?.confirmed || new Set(), touched: new Set(resume?.pages.keys()),
    dirty: Boolean(resume), revision: 0, keptRevision: 0, draftId: resume?.id || null, keptPage: resume?.currentPage || 0,
  });
  showStatus('');
  const first = resume?.currentPage || 1;
  state.docLang = resume?.docLang || guessLanguage([await analyzePage(first)], info.lang || uiLang);
  renderChrome();
  await showPage(first);
  el.app.dataset.view = 'edit';
  window.scrollTo(0, 0);
  el.fileName.focus({ preventScroll: true });
  announce(t('opened', { name }));
  scanAllPages();
}

async function handleFile(file) {
  if (!file) return;
  if (!/\.pdf$/i.test(file.name)) {
    el.fileError.textContent = t('error.type', { name: file.name });
    return;
  }
  await openPdf(new Uint8Array(await file.arrayBuffer()), file.name);
}

// --- 고르기와 고치기 ---
const snapshot = (label) => ({
  label,
  page: state.currentPage,
  sel: [...state.sel],
  nodes: nodesOf().map((n) => [n, Object.fromEntries(EDITABLE.map((k) => [k, n[k]]))]),
});

// 고치기 바로 전에 부른다. 모든 편집이 여기를 거쳐야 빠짐없이 되돌릴 수 있다.
function record(label) {
  state.history.push(snapshot(label));
  state.future = [];
}

function edit(label, change, focus = null) {
  record(label);
  state.speakingIndex = -1;
  change();
  touch();
  renderEdits(focus);
  announce(label);
}

async function timeTravel(from, to, verb) {
  const snap = from.at(-1);
  if (!snap) return;
  if (snap.page !== state.currentPage && !(await showPage(snap.page))) return;
  from.pop();
  to.push(snapshot(snap.label));
  nodesOf().splice(0, nodesOf().length, ...snap.nodes.map(([n, props]) => Object.assign(n, props)));
  state.sel = snap.sel;
  touch();
  if (state.mode !== 'after') setMode('after');
  const focus = el.tagList.contains(document.activeElement);
  renderEdits(focus && { node: state.sel.at(-1) || nodesOf()[0], kind: 'row' });
  announce(t(verb, { what: snap.label }));
}
const undo = () => timeTravel(state.history, state.future, 'undone');
const redo = () => timeTravel(state.future, state.history, 'redone');

function select(nodes, { anchor = nodes.at(-1), focus = null, scroll = false } = {}) {
  state.sel = nodesOf().filter((n) => nodes.includes(n));
  state.anchor = anchor || null;
  state.speakingIndex = -1;
  renderOverlay();
  renderLines(focus);
  if (scroll && state.sel.length) el.tagList.children[nodesOf().indexOf(state.sel[0])]?.scrollIntoView({ block: 'center' });
}

// 그냥 누르면 하나, Shift는 사이를 모두, Cmd/Ctrl은 하나씩 더하고 뺀다
function pick(node, e, opts = {}) {
  stopSpeaking();
  const list = nodesOf();
  if (e.shiftKey && list.includes(state.anchor)) {
    const [a, b] = [list.indexOf(state.anchor), list.indexOf(node)].sort((p, q) => p - q);
    select(list.slice(a, b + 1), { ...opts, anchor: state.anchor });
  } else if (e.metaKey || e.ctrlKey) {
    select(state.sel.includes(node) ? state.sel.filter((n) => n !== node) : [...state.sel, node], { ...opts, anchor: node });
  } else {
    select(state.sel.length === 1 && state.sel[0] === node ? [] : [node], { ...opts, anchor: node });
  }
}

function reordered(group, slot) {
  const list = nodesOf();
  const keep = (n) => !group.includes(n);
  return [...list.slice(0, slot).filter(keep), ...list.filter((n) => group.includes(n)), ...list.slice(slot).filter(keep)];
}

function moveTo(group, slot, focus) {
  const next = reordered(group, slot);
  const list = nodesOf();
  if (next.every((n, i) => n === list[i])) return;
  edit(t('did.move', { i: next.indexOf(group[0]) + 1 }), () => list.splice(0, list.length, ...next), focus);
}

function moveBy(group, dir, focus) {
  const at = group.map((n) => nodesOf().indexOf(n));
  const slot = dir < 0 ? Math.min(...at) - 1 : Math.max(...at) + 2;
  if (slot >= 0 && slot <= nodesOf().length) moveTo(group, slot, focus);
}

function setRole(group, role, focus) {
  // 그림은 글이 될 수 없다
  const targets = group.filter((n) => n.role !== role && (!isImage(n) || role === 'Figure' || role === 'Artifact'));
  if (!targets.length) return;
  edit(t('did.role', { role: t(`role.${role}`) }), () => {
    for (const n of targets) {
      if (role === 'Figure' && !n.alt && !isImage(n)) n.alt = readText(n);
      n.role = role;
    }
  }, focus);
}

const newNode = (props) => ({
  id: `added_${crypto.randomUUID()}`, added: true, str: '', alt: '', fontSize: 10, colIdx: 0, ...props,
});

// 페이지에 없는 줄을 읽기 순서에 더한다
function addLineAfter(node) {
  const list = nodesOf();
  const near = node || { x: 40, yPdf: state.analysis.height - 60, yTop: 50, height: 12, colIdx: 0 };
  const line = newNode({
    role: 'P', readAs: '', x: near.x, yPdf: Math.max(10, near.yPdf - 6), yTop: near.yTop + near.height - 2,
    width: 60, height: 8, colIdx: near.colIdx,
  });
  edit(t('did.add'), () => {
    list.splice(node ? list.indexOf(node) + 1 : list.length, 0, line);
    state.sel = [line];
    state.anchor = line;
  }, { node: line, kind: 'text' });
}

// 인식하지 못한 글이나 그림을 페이지에서 감싸 직접 더한다
function addRegion({ x, y, width, height }) {
  const list = nodesOf();
  // 바로 위에 있는 줄 다음에 넣는다. 같은 단의 줄을 먼저 본다
  const above = list.filter((n) => n.role !== 'Artifact' && n.yTop + n.height / 2 < y + height / 2);
  const sameColumn = above.filter((n) => n.x < x + width && n.x + n.width > x);
  const before = (sameColumn.length ? sameColumn : above).at(-1);
  const node = newNode({
    drawn: true, role: 'P', readAs: '', x, yTop: y, width, height,
    yPdf: state.analysis.height - y - height, colIdx: before?.colIdx ?? 0,
  });
  edit(t('did.add'), () => {
    list.splice(before ? list.indexOf(before) + 1 : 0, 0, node);
    state.sel = [node];
    state.anchor = node;
  }, { node, kind: 'text' });
  el.tagList.children[list.indexOf(node)].scrollIntoView({ block: 'center' });
}

// 순서도나 도표처럼 글자를 하나씩 읽어도 뜻이 통하지 않는 곳은 그림 하나로 묶어 설명한다
function groupAsFigure(group) {
  const list = nodesOf();
  const x = Math.min(...group.map((n) => n.x)) - 4;
  const yTop = Math.min(...group.map((n) => n.yTop)) - 4;
  const right = Math.max(...group.map((n) => n.x + n.width)) + 4;
  const bottom = Math.max(...group.map((n) => n.yTop + n.height)) + 4;
  const figure = newNode({
    grouped: true, role: 'Figure', x, yTop, width: right - x, height: bottom - yTop,
    yPdf: state.analysis.height - bottom, colIdx: group[0].colIdx,
  });
  edit(t('did.group'), () => {
    list.splice(list.indexOf(group[0]), 0, figure);
    group.forEach((n) => { n.role = 'Artifact'; });
    state.sel = [figure];
    state.anchor = figure;
  }, { node: figure, kind: 'alt' });
}

// --- 글자 읽기 (OCR) ---
const UNSURE = 0.5; // 한 글자라도 이보다 자신이 없으면 눈에 띄게 표시한다
const OCR_MB = 33;
const scannedPages = () =>
  [...state.editedPages].filter(([, a]) => !a.classified.length && !a.cleanLogical.some((n) => n.ocr)).map(([n]) => n).sort((a, b) => a - b);

// 쪽의 일부(쪽 좌표)를 200dpi로 그려 읽고, 글줄의 위치를 쪽 좌표로 돌려준다
async function readArea(n, area, onProgress) {
  const scale = 200 / 72;
  const page = await state.pdfDoc.getPage(n);
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  await page.render({ canvasContext: ctx, viewport }).promise;
  page.cleanup();
  const { data, width, height } = ctx.getImageData(
    Math.round(area.x * scale), Math.round(area.y * scale), Math.max(1, Math.round(area.width * scale)), Math.max(1, Math.round(area.height * scale))
  );
  const lines = await readImage({ data, width, height }, onProgress);
  return lines?.map((l) => ({
    ...l, x: area.x + l.x / scale, y: area.y + l.y / scale, width: l.width / scale, height: l.height / scale,
  }));
}

function endOcr(note = '') {
  state.ocrRun = 0;
  stopOcr();
  renderOcr(note);
}

async function readScannedPages() {
  const run = (state.ocrRun = Date.now());
  const doc = state.pdfDoc;
  const alive = () => state.ocrRun === run && state.pdfDoc === doc;
  renderOcr(t('ocr.loading', { percent: 0 }));
  try {
    await analyzeAll(); // 아직 살펴보지 않은 쪽이 빠지지 않게
    if (!alive()) return;
    const todo = scannedPages();
    // 보고 있는 쪽부터 읽는다
    if (todo.includes(state.currentPage)) todo.unshift(...todo.splice(todo.indexOf(state.currentPage), 1));
    const firstText = ![...state.editedPages.values()].some((a) => a.classified.length);
    for (const [i, n] of todo.entries()) {
      const a = state.editedPages.get(n);
      const lines = await readArea(n, { x: 0, y: 0, width: a.width, height: a.height }, (p) => {
        if (!alive()) return;
        renderOcr(
          p.type === 'load'
            ? t('ocr.loading', { percent: Math.min(99, Math.round((p.got / 18.4e6) * 100)) })
            : t('ocr.reading', { i: i + 1, n: todo.length, percent: Math.round((p.i / p.n) * 100) })
        );
      });
      if (!alive()) return;
      const found = analyzeOcr(lines, a.width, a.height);
      const put = () => {
        Object.assign(a, { kind: found.kind, cuts: found.cuts });
        a.cleanLogical.unshift(...found.cleanLogical); // 직접 추가해 둔 것은 뒤에 남긴다
      };
      if (n === state.currentPage) {
        edit(t('did.ocr'), put);
      } else {
        put();
        touch(n);
        renderFixes();
      }
      if (i === 0 && firstText) {
        state.docLang = guessLanguage([a], state.docLang);
        renderChrome();
      }
    }
    announce(t('did.ocr'));
    endOcr();
  } catch (e) {
    if (!alive()) return;
    console.error(e);
    endOcr(t('ocr.failed', { why: e.message }));
  }
}

// 감싸서 추가한 곳만 읽는다
async function readRegion(node) {
  const run = (state.ocrRun = Date.now());
  const n = state.currentPage;
  renderOcr(t('ocr.loading', { percent: 0 }));
  try {
    const lines = await readArea(n, { x: node.x, y: node.yTop, width: node.width, height: node.height }, (p) => p.type === 'load' && renderOcr(t('ocr.loading', { percent: Math.min(99, Math.round((p.got / 18.4e6) * 100)) })));
    if (state.ocrRun !== run) return;
    const text = (lines || []).map((l) => l.text).join(' ');
    endOcr(text ? '' : t('ocr.nothing'));
    if (text && n === state.currentPage && nodesOf().includes(node)) {
      edit(t('did.ocr'), () => {
        node.readAs = text;
        node.sure = Math.min(...lines.map((l) => l.sure));
      }, { node, kind: 'text' });
    }
  } catch (e) {
    console.error(e);
    if (state.ocrRun === run) endOcr(t('ocr.failed', { why: e.message }));
  }
}

function renderOcr(note = '') {
  const n = scannedPages().length;
  el.ocr.hidden = state.mode === 'before' || (!n && !state.ocrRun && !note);
  el.ocrBtn.hidden = !n && !state.ocrRun;
  el.ocrBtn.textContent = state.ocrRun ? t('ocr.stop') : t('ocr.start', { n });
  el.ocrNote.textContent = note || (state.ocrRun ? el.ocrNote.textContent : t('ocr.note', { mb: OCR_MB }));
}

// --- 자동 보관 ---
let draftTimer = 0;
function touch(page = state.currentPage) {
  state.dirty = true;
  state.revision++;
  state.touched.add(page);
  showStatus('');
  clearTimeout(draftTimer);
  draftTimer = setTimeout(keepDraft, 500);
}

async function keepDraft() {
  clearTimeout(draftTimer);
  const { revision, currentPage } = state;
  if (!state.dirty || (state.draftId && revision === state.keptRevision && currentPage === state.keptPage)) return;
  const file = state.draftId ? null : { id: crypto.randomUUID(), name: state.fileName, bytes: state.rawBytes };
  const id = (state.draftId ||= file.id);
  const pages = new Map([...state.touched].filter((n) => state.editedPages.has(n)).map((n) => [n, state.editedPages.get(n)]));
  try {
    await saveDraft({ id, pages, confirmed: state.confirmed, currentPage, docLang: state.docLang }, file);
    if (state.draftId === id) Object.assign(state, { keptRevision: revision, keptPage: currentPage });
  } catch (e) {
    console.warn('draft:', e);
    el.fileError.textContent = t('draft.failed');
    if (file && state.draftId === id) state.draftId = null;
  }
}

async function dropDraft() {
  try {
    const id = state.draftId || el.draft.dataset.id;
    if (id) await clearDraft(id);
  } catch {
    el.fileError.textContent = t('draft.deleteFailed');
    return false;
  }
  clearTimeout(draftTimer);
  state.dirty = false;
  state.draftId = null;
  el.removeDraft.hidden = true;
  return true;
}

// 버튼에 걸어 둔 함수가 PDF를 계속 붙들지 않게 함께 푼다
function hideDraftOffer() {
  el.draft.hidden = true;
  delete el.draft.dataset.id;
  el.draftResume.onclick = el.draftDelete.onclick = null;
}

async function offerDraft() {
  const draft = await loadDraft().catch(() => {
    el.fileError.textContent = t('draft.failed');
  });
  if (!draft || state.pdfDoc) return;
  const when = new Intl.DateTimeFormat(uiLang, { dateStyle: 'medium', timeStyle: 'short' }).format(draft.edits.savedAt);
  el.draftText.textContent = t('draft.found', { name: draft.file.name, when });
  el.draft.dataset.id = draft.edits.id;
  el.draft.hidden = false;
  el.draftResume.onclick = () => openPdf(draft.file.bytes, draft.file.name, draft.edits);
  el.draftDelete.onclick = async () => {
    if (!window.confirm(t('draft.confirm')) || !(await dropDraft())) return;
    hideDraftOffer();
    el.chooseBtn.focus();
    announce(t('draft.deleted'));
  };
}

// --- 고칠 곳 ---
const pageKey = (n) => `page:${n}`;

function findFixes() {
  const fixes = [];
  const add = (page, kind, text, node = null, canSkip = true) => {
    const key = `${page}:${kind}:${kind === 'ocr' ? '' : node?.id || ''}`;
    if (!state.confirmed.has(key)) fixes.push({ key, page, kind, text, node, canSkip });
  };
  let headings = 0;
  let readable = 0;
  for (let page = 1; page <= state.numPages; page++) {
    const a = state.editedPages.get(page);
    if (!a) continue;
    const active = a.cleanLogical.filter((n) => n.role !== 'Artifact');
    if (!a.classified.length && !active.length) {
      add(page, 'scan', t('fix.scan'));
      continue;
    }
    readable++;
    headings += active.filter((n) => isHeadingRole(n.role)).length;
    active.filter((n) => isBlankAdded(n) || (n.added && n.role !== 'Figure' && isBeingWritten(n))).forEach((n) => add(page, 'text', t('fix.text'), n, false));
    const read = active.filter((n) => n.ocr);
    if (read.length) {
      const unsure = read.filter((n) => n.sure < UNSURE);
      add(page, 'ocr', unsure.length ? t('fix.ocrUnsure', { n: unsure.length }) : t('fix.ocr'), unsure[0] || read[0]);
    }
    const noAlt = active.filter((n) => isMissingAlt(n) || (n.role === 'Figure' && isBeingWritten(n)));
    if (noAlt.length) add(page, 'alt', t('fix.alt', { n: noAlt.length }), noAlt[0], false);
    for (const n of active) {
      const text = readText(n).trim();
      if (isHeadingRole(n.role) && (text.length > 90 || /[다요]\.$/.test(text))) {
        add(page, 'heading', t('fix.heading', { text: `${text.slice(0, 20)}…` }), n);
      }
    }
    const rows = active.filter(isTableNode);
    if (rows.length > 1 && !rows.some((n) => n.isHeaderRow)) add(page, 'table', t('fix.table'), rows[0]);
  }
  if (!headings && readable && state.editedPages.size === state.numPages) add(1, 'noheading', t('fix.noheading'));
  return fixes;
}

async function goToFix(fix) {
  if (fix.page !== state.currentPage && !(await showPage(fix.page))) return;
  if (state.mode !== 'after') setMode('after');
  const node = fix.node || nodesOf()[0];
  if (node) select([node], { focus: { node, kind: fix.kind }, scroll: true });
}

function renderFixes(focusKey = null) {
  const fixes = findFixes();
  const { numPages } = state;
  const scanned = state.editedPages.size;
  el.panelTitle.textContent =
    scanned < numPages
      ? t('scanning', { i: scanned, n: numPages })
      : fixes.length ? t('fixes', { n: fixes.length }) : t('fixes.none');
  const done = [...state.confirmed].filter((k) => k.startsWith('page:')).length;
  el.panelNote.textContent = numPages > 1 && state.mode === 'after' ? t('page.checked', { done, n: numPages }) : '';

  el.panelReview.hidden = scanned < numPages || fixes.length > 0;

  const LIMIT = 6;
  el.fixes.replaceChildren(
    ...(state.allFixes ? fixes : fixes.slice(0, LIMIT)).map((fix, i) => {
      const li = document.createElement('li');
      const go = makeButton('', () => goToFix(fix), { className: 'fix' });
      go.dataset.key = fix.key;
      const page = document.createElement('span');
      page.textContent = t('fix.page', { n: fix.page });
      go.append(page, ' ', fix.text);
      li.append(go);
      if (fix.canSkip) {
        const ok = makeButton(t('fixes.ok'), () => {
          state.confirmed.add(fix.key);
          touch();
          renderFixes((fixes[i + 1] || fixes[i - 1])?.key || 'done');
          announce(el.panelTitle.textContent);
        }, { className: 'text-btn' });
        ok.setAttribute('aria-label', `${t('fixes.ok')}: ${t('fix.page', { n: fix.page })} ${fix.text}`);
        li.append(ok);
      }
      return li;
    })
  );
  if (fixes.length > LIMIT) {
    const li = document.createElement('li');
    li.append(
      makeButton(state.allFixes ? t('fixes.less') : t('fixes.more', { n: fixes.length - LIMIT }), () => {
        state.allFixes = !state.allFixes;
        renderFixes();
        el.fixes.lastElementChild.querySelector('button').focus();
      }, { className: 'text-btn' })
    );
    el.fixes.append(li);
  }
  el.fixes.hidden = !fixes.length;
  renderOcr();
  if (focusKey) ([...el.fixes.querySelectorAll('.fix')].find((b) => b.dataset.key === focusKey) || el.fixes.querySelector('.fix') || el.dlBtn).focus();
}

// --- 편집 칸 ---
function makeButton(text, onClick, { disabled = false, kind = '', pressed = null, className = 'btn' } = {}) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = className;
  b.textContent = text;
  if (kind) b.dataset.kind = kind;
  if (pressed !== null) b.setAttribute('aria-pressed', String(pressed));
  // disabled 대신 aria-disabled: 맨 위나 맨 아래에 닿아도 초점이 남는다
  if (disabled) b.setAttribute('aria-disabled', 'true');
  b.addEventListener('click', () => {
    if (!disabled) onClick();
  });
  return b;
}

function fillRowText(target, node) {
  const warning = isMissingAlt(node) ? t('row.noalt') : isBlankAdded(node) ? t('row.blank') : '';
  target.className = `row-text${warning ? ' missing' : ''}`;
  target.textContent = warning || (node.role === 'Figure' ? node.alt : readText(node)).trim();
}

// 글자마다 보관하되, 되돌리기에는 한 번 쓴 묶음을 하나로 남긴다
function makeTextInput({ node = null, value, kind, label, rows, undoLabel, apply, onEnter }) {
  const wrap = document.createElement('label');
  wrap.className = 'field';
  const input = document.createElement('textarea');
  Object.assign(input, { rows, value });
  const wasEmpty = !value.trim();
  input.dataset.kind = kind;
  let recorded = false;
  const settle = () => {
    if (writing?.input !== input) return;
    writing = null;
    if (state.mode !== 'after') return;
    renderFixes(el.fixes.contains(document.activeElement) ? document.activeElement.dataset.key || 'next' : null);
  };
  input.addEventListener('blur', () => {
    // 목록의 단추를 누르는 중이면 누르기가 끝난 뒤에 목록을 새로 그린다
    if (el.fixes.matches(':active')) document.addEventListener('pointerup', () => setTimeout(settle), { once: true });
    else setTimeout(settle);
  });
  input.addEventListener('input', () => {
    // 비어 있던 칸에 쓰기 시작할 때만 붙잡아 둔다
    if (wasEmpty && node) writing = { input, id: node.id };
    if (!recorded) record(undoLabel);
    recorded = true;
    apply(input.value.replace(/\n/g, ' '));
    touch();
    renderOverlay();
    renderFixes();
    renderHistoryButtons();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault();
    onEnter();
  });
  const span = document.createElement('span');
  span.textContent = label;
  wrap.append(span, input);
  return wrap;
}

// 페이지에서 그림 부분만 잘라 보여 준다. 설명을 쓰면서 문서를 다시 찾지 않아도 된다.
function makeThumbnail(node) {
  const k = el.pdfCanvas.width / state.analysis.width;
  const c = document.createElement('canvas');
  c.className = node.width > node.height * 5 ? 'thumb wide' : 'thumb';
  c.width = Math.max(1, Math.round(node.width * k));
  c.height = Math.max(1, Math.round(node.height * k));
  c.setAttribute('role', 'img');
  c.setAttribute('aria-label', t('edit.image'));
  c.getContext('2d').drawImage(el.pdfCanvas, node.x * k, node.yTop * k, c.width, c.height, 0, 0, c.width, c.height);
  return c;
}

function makeContentFields(node, rowText) {
  const box = document.createElement('div');
  box.className = 'fields';
  const toRow = () => renderLines({ node, kind: 'row' });
  const field = (opts) =>
    box.append(makeTextInput({
      node, onEnter: toRow, undoLabel: t('did.text'), rows: 2, ...opts,
      apply: (v) => {
        opts.apply(v);
        fillRowText(rowText, node);
      },
    }));

  if (isImage(node) || node.drawn || node.ocr) box.append(makeThumbnail(node));
  if (node.role === 'Figure') {
    field({
      value: node.alt || '', kind: 'alt', rows: 3, label: t('edit.alt'), undoLabel: t('did.alt'),
      apply: (v) => { node.alt = v; },
      onEnter: () => {
        const next = findFixes().find((f) => f.kind === 'alt');
        if (next) goToFix(next);
        else toRow();
      },
    });
    return box;
  }
  if (isTableNode(node)) {
    node.cells.forEach((cell, i) =>
      field({
        value: node.readCells?.[i] ?? cell, kind: i ? `cell-${i}` : 'text', label: t('edit.cell', { n: i + 1 }), rows: 1,
        apply: (v) => { node.readCells = (node.readCells || node.cells).map((c, k) => (k === i ? v : c)); },
      })
    );
  } else {
    field({ value: node.readAs ?? readText(node), kind: 'text', label: t(node.ocr || node.drawn ? 'edit.textOcr' : 'edit.text'), apply: (v) => { node.readAs = v; } });
  }
  if (!node.added && readText(node) !== node.str) {
    const p = document.createElement('p');
    p.append(t('edit.original', { text: node.str }), ' ', makeButton(t('edit.restore'), () =>
      edit(t('did.restore'), () => { node.readAs = node.readCells = undefined; }, { node, kind: 'text' }), { className: 'text-btn' }));
    box.append(p);
  }
  return box;
}

function makeEditor(group, rowText) {
  const list = nodesOf();
  const at = group.map((n) => list.indexOf(n));
  const last = Math.max(...at);
  const one = group.length === 1 ? group[0] : null;
  const focusOn = (kind) => ({ node: group.at(-1), kind });
  const box = document.createElement('div');
  box.className = 'editor';
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', one ? t('edit.one') : t('edit.many', { n: group.length }));

  if (!one) {
    const p = document.createElement('p');
    p.className = 'count';
    p.textContent = t('edit.many', { n: group.length });
    box.append(p);
  } else if (one.role !== 'Artifact') {
    box.append(makeContentFields(one, rowText));
  }

  const roles = document.createElement('div');
  roles.className = 'roles';
  roles.setAttribute('role', 'group');
  roles.setAttribute('aria-label', t('role'));
  const onlyImages = group.every(isImage);
  for (const role of onlyImages ? ['Figure', 'Artifact'] : ROLES) {
    roles.append(
      makeButton(t(onlyImages && role === 'Artifact' ? 'role.decorative' : `role.${role}`), () => setRole(group, role, focusOn(`role-${role}`)), {
        kind: `role-${role}`, pressed: group.every((n) => n.role === role), className: 'role',
      })
    );
  }

  const acts = document.createElement('div');
  acts.className = 'acts';
  const act = (key, onClick, opts = {}) => acts.append(makeButton(t(key), onClick, { className: 'text-btn', ...opts }));
  act('edit.up', () => moveBy(group, -1, focusOn('up')), { kind: 'up', disabled: Math.min(...at) === 0 });
  act('edit.down', () => moveBy(group, 1, focusOn('down')), { kind: 'down', disabled: last === list.length - 1 });
  if (!one) {
    if (!group.some(isImage)) act('edit.group', () => groupAsFigure(group));
  } else {
    if (isTableNode(one)) {
      act('role.header', () => edit(t('did.header'), () => { one.isHeaderRow = !one.isHeaderRow; }, focusOn('header')), {
        kind: 'header', pressed: Boolean(one.isHeaderRow),
      });
    }
    if (one.drawn && one.role !== 'Figure') act('ocr.region', () => readRegion(one), { kind: 'ocr' });
    act('edit.add', () => addLineAfter(one));
    if (one.added && !one.grouped) {
      const near = list[last - 1] || list[last + 1];
      act('edit.remove', () => edit(t('did.remove'), () => {
        list.splice(last, 1);
        state.sel = [];
      }, { node: near, kind: 'row' }));
    }
    if (one.role !== 'Artifact') act('listen.line', () => speakLine(last));
  }
  box.append(roles, acts);
  return box;
}

// --- 그리기 ---
function renderHistoryButtons() {
  for (const [btn, stack] of [[el.undoBtn, state.history], [el.redoBtn, state.future]]) {
    btn.setAttribute('aria-disabled', String(!stack.length));
    btn.title = stack.at(-1)?.label || '';
  }
}

function renderLines(focus = null) {
  const list = nodesOf();
  const lastSel = state.sel.at(-1);
  let readSeq = 1;
  el.tagList.replaceChildren(
    ...list.map((node, idx) => {
      const skipped = node.role === 'Artifact';
      const selected = state.sel.includes(node);
      const li = document.createElement('li');
      li.dataset.role = node.role;
      li.classList.toggle('skipped', skipped);
      li.classList.toggle('unsure', !skipped && node.sure < UNSURE && node.readAs === undefined);
      li.classList.toggle('is-current', selected || state.speakingIndex === idx);
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'row';
      row.setAttribute('aria-pressed', String(selected));
      const num = document.createElement('span');
      num.className = 'row-num';
      num.textContent = skipped ? '' : String(readSeq++);
      const role = document.createElement('span');
      role.className = 'row-role';
      role.textContent = t(`role.${isTableNode(node) ? (node.isHeaderRow ? 'header' : 'table') : node.role}`);
      const text = document.createElement('span');
      fillRowText(text, node);
      row.append(num, ' ', role, ' ', text);
      row.addEventListener('click', (e) => pick(node, e, { focus: { node, kind: 'row' } }));
      li.append(row);
      if (node === lastSel) li.append(makeEditor(state.sel, text));
      return li;
    })
  );
  el.addLine.hidden = list.length > 0;
  el.empty.hidden = list.length > 0;
  if (focus) {
    const li = el.tagList.children[list.indexOf(focus.node)];
    (li?.querySelector(`[data-kind="${focus.kind}"]`) || li?.querySelector('.row') || el.addLine).focus();
  }
}

// 원본: 단이 바뀔 때마다 줄이 옆으로 튀어, 섞이는 모습이 그대로 보인다
function renderRawLines() {
  const a = state.analysis;
  const cols = a.kind === 'table-form' ? 1 : a.cuts.length + 1;
  el.rawList.style.setProperty('--step', `${cols > 2 ? 22 : 34}%`);
  let prevCol = null;
  el.rawList.innerHTML = a.classified
    .map((it) => {
      const col = Math.max(0, it.colIdx);
      const jumped = a.hasInterleaving && !it.isFooter && prevCol !== null && prevCol !== col;
      if (!it.isFooter) prevCol = col;
      return (
        `<li style="--col:${cols > 1 ? col : 0}">` +
        `${jumped ? `<span class="sr-only">${t('before.jumped')}</span>` : ''}${escHtml(it.str)}` +
        `${it.isFooter ? `<span class="missing"> ${t('before.footer')}</span>` : ''}</li>`
      );
    })
    .join('');
}

// 편집한 뒤: 페이지 위의 길, 줄 목록, 고칠 곳
function renderEdits(focus = null) {
  renderOverlay();
  renderLines(focus);
  renderFixes();
  renderHistoryButtons();
}

function renderAll(animate = false) {
  const a = state.analysis;
  if (!a) return;
  const before = state.mode === 'before';
  el.app.dataset.mode = state.mode;
  document.querySelectorAll('[data-mode-btn]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.modeBtn === state.mode)));
  el.app.classList.toggle('show-path', state.eye);
  el.pathToggle.checked = state.eye;
  el.regionBtn.hidden = before;
  el.rawList.hidden = !before;
  el.tagList.hidden = before;
  if (before) {
    renderRawLines();
    el.empty.hidden = a.classified.length > 0;
    el.addLine.hidden = true;
    el.fixes.hidden = true;
    renderOcr();
    el.panelNote.textContent = '';
    el.panelReview.hidden = true;
    el.panelTitle.textContent = a.hasInterleaving ? t('before.jumps', { n: a.interleaveJumps }) : t('before.fine');
  } else {
    renderLines();
    renderFixes();
  }
  renderHistoryButtons();
  renderOverlay(animate);

  const { currentPage: i, numPages: n, fileName: name } = state;
  el.pager.hidden = n <= 1;
  el.pageInd.textContent = t('page.of', { i, n });
  el.prevPage.setAttribute('aria-disabled', String(i <= 1));
  el.nextPage.setAttribute('aria-disabled', String(i >= n));
  el.confirmPage.textContent = t(i < n ? 'page.confirm' : 'page.confirmLast');
  el.confirmPage.setAttribute('aria-disabled', String(i >= n && state.confirmed.has(pageKey(i))));
  el.pdfCanvas.setAttribute('aria-label', t('page.label', { i, name }));
}

function setMode(mode) {
  stopSpeaking();
  state.mode = mode;
  state.hover = null;
  renderAll(true);
}

// 파일 정보와 번역처럼 편집과 상관없는 부분
function renderChrome() {
  applyStaticText();
  const names = new Intl.DisplayNames(uiLang, { type: 'language' });
  const samples = SAMPLES[uiLang] || SAMPLES.en;
  el.sampleList.replaceChildren(...samples.map(([file, name]) => makeButton(name, () => openSample(file, name), { className: 'text-btn' })));
  el.uiLang.value = uiLang;
  for (const [link, url] of [[el.starLink, LINKS.github], [el.coffeeLink, LINKS.coffee]]) {
    link.href = url;
    link.hidden = !url;
  }
  el.feedbackLink.href = `${LINKS.github}/issues/new?template=accessibility.yml`;
  el.contributeLink.href = `${LINKS.github}/blob/main/CONTRIBUTING.md`;
  el.feedbackLink.hidden = el.contributeLink.hidden = !LINKS.github;
  el.contactLink.href = `mailto:${LINKS.email}`;
  el.contactLink.hidden = !LINKS.email;
  el.licenseLink.href = `${LINKS.github}/blob/main/LICENSE`;
  el.licenseLink.hidden = !LINKS.github;
  el.support.hidden = !LINKS.github && !LINKS.coffee;
  if (!state.pdfDoc) return;
  const { info, fileName, numPages, rawBytes, docLang } = state;
  document.title = `${fileName} - Readable PDF`;
  el.fileName.textContent = el.fileName.title = fileName;
  el.fileFacts.textContent = [
    t('info.pages', { n: numPages }), formatBytes(rawBytes.byteLength), info.paper,
    t(info.tagged ? 'info.tagged' : 'info.untagged'), info.app && t('info.madeWith', { app: info.app }),
  ].filter(Boolean).join(', ');
  el.docLang.replaceChildren(...[...new Set([docLang, ...DOC_LANGS])].map((code) => new Option(names.of(code), code, false, code === docLang)));
  el.speakBtn.textContent = t(state.speaking ? 'listen.stop' : 'listen');
}

function showStatus(text) {
  el.status.textContent = text;
  if (text && el.dlBtn === document.activeElement) el.status.scrollIntoView({ block: 'nearest' });
  el.removeDraft.hidden = true;
}

// 종이는 어두운 화면에서도 흰색이라, 길의 색은 테마를 따르지 않는다
const PATH = { guide: '#ffc914', ink: '#12203a', broken: '#b3261e' };

function renderOverlay(animate = false) {
  const a = state.analysis;
  if (!a) return;
  el.overlay.setAttribute('viewBox', `0 0 ${a.width} ${a.height}`);
  const before = state.mode === 'before';
  const nodes = before ? a.classified : a.cleanLogical;
  const box = (n, attrs) =>
    `<rect x="${n.x - 3}" y="${n.yTop - 2}" width="${n.width + 6}" height="${n.height + 4}" ${attrs}/>`;
  const parts = [];

  nodes.forEach((n, idx) => {
    if (n.role === 'Artifact') {
      parts.push(box(n, `fill="#fff" fill-opacity=".6" stroke="${PATH.ink}" stroke-width="1" stroke-dasharray="3 3"`));
    } else if (n.role === 'Figure') {
      parts.push(box(n, `fill="none" stroke="${isMissingAlt(n) ? PATH.broken : PATH.ink}" stroke-width="1.2"`));
    }
    if (n === state.hover && !before && !state.sel.includes(n)) {
      parts.push(box(n, `fill="${PATH.guide}" fill-opacity=".2" stroke="${PATH.ink}" stroke-width="1"`));
    }
    if (idx === state.speakingIndex || (!before && state.sel.includes(n))) {
      parts.push(box(n, `fill="${PATH.guide}" fill-opacity=".45" stroke="${PATH.ink}" stroke-width="1.6"`));
    }
  });

  // 단마다 번호를 왼쪽 끝에 가지런히 세운다. 같은 높이에 줄이 여럿이면 자기 글 옆에 둔다
  const reading = nodes.filter((n) => n.role !== 'Artifact');
  const rail = new Map();
  reading.forEach((n) => rail.set(n.colIdx, Math.min(rail.get(n.colIdx) ?? Infinity, n.x)));
  const stops = [];
  reading.forEach((n) => {
    const y = n.yTop + n.height / 2;
    const edge = Math.max(9, rail.get(n.colIdx) - 11);
    const taken = stops.some((p) => p.x === edge && Math.abs(p.y - y) < 9);
    stops.push({ x: before || taken ? Math.max(9, n.x - 11) : edge, y });
  });
  if (stops.length) {
    // 단을 옮겨 가는 구간은 가늘게, 단을 따라 내려가는 구간은 굵게 그린다
    // 단을 옮길 때는 글 위를 가로지르지 않고, 줄 아래로 내려와 단의 왼쪽 여백을 따라간다
    const detour = (from, to) => {
      const gutter = Math.max(3, to.x - 12);
      // 가로로 지나는 높이에 글이 있으면, 그 사이에 있는 글을 모두 지나 아래로 내려간다
      const between = reading.filter((n) => n.x < Math.max(from.x, gutter) && n.x + n.width > Math.min(from.x, gutter));
      const hits = (y) => between.some((n) => y > n.yTop - 1 && y < n.yTop + n.height + 1);
      const clear = hits(from.y + 13) ? Math.max(...between.map((n) => n.yTop + n.height)) + 8 : from.y + 13;
      const below = Math.min(a.height - 4, clear);
      const r = 5;
      const [h, v] = [Math.sign(gutter - from.x) || 1, Math.sign(to.y - below) || 1];
      return `M${from.x} ${from.y}V${below - r}q0 ${r} ${h * r} ${r}H${gutter - h * r}q${h * r} 0 ${h * r} ${v * r}V${to.y - v * r}q0 ${v * r} ${r} ${v * r}H${to.x}`;
    };
    const line = (pts) => pts.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('');
    const isCrossing = (i) => i > 0 && (Math.abs(stops[i].x - stops[i - 1].x) > 60 || stops[i].y < stops[i - 1].y - 20);
    const base = 'fill="none" stroke-linejoin="round" stroke-linecap="round"';
    if (before) {
      parts.push(`<path d="${line(stops)}" ${base} stroke="${PATH.broken}" stroke-width="1.3" stroke-dasharray="5 3"/>`);
    } else {
      const draw = animate ? 'class="draw" pathLength="1"' : '';
      let rail = '';
      let crossing = '';
      stops.forEach((p, i) => {
        if (isCrossing(i)) crossing += detour(stops[i - 1], p);
        rail += `${i && !isCrossing(i) ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
      });
      if (crossing) parts.push(`<path d="${crossing}" ${base} stroke="${PATH.ink}" stroke-width="1.1"/>`);
      parts.push(
        `<path d="${rail}" ${base} ${draw} stroke="${PATH.ink}" stroke-width="7"/>`,
        `<path d="${rail}" ${base} ${draw} stroke="${PATH.guide}" stroke-width="5"/>`
      );
    }
    stops.forEach((p, i) => {
      parts.push(
        `<circle cx="${p.x}" cy="${p.y}" r="6.6" fill="${before ? '#fff' : PATH.guide}" stroke="${before ? PATH.broken : PATH.ink}" stroke-width="1.1"/>`,
        `<text x="${p.x}" y="${p.y + 2.7}" text-anchor="middle" font-size="${i > 98 ? 5.5 : 7.6}" font-weight="800" fill="${before ? PATH.broken : PATH.ink}">${i + 1}</text>`
      );
    });
  }
  el.overlay.innerHTML = parts.join('');
}

// 줄을 끌어 순서를 바꾼다. 마우스는 줄 어디든, 손가락은 스크롤과 겹치지 않게 번호 칸만 잡는다.
// 끌기 어려운 사람을 위해 편집 칸의 위로/아래로 버튼이 같은 일을 한다 (WCAG 2.5.7).
function enableRowDrag() {
  const list = el.tagList;
  let drag = null;

  const showSlot = () => {
    const rows = [...list.children];
    const at = rows.findIndex((li) => {
      const r = li.getBoundingClientRect();
      return drag.y < r.top + r.height / 2;
    });
    const slot = at === -1 ? rows.length : at;
    if (slot === drag.slot) return;
    drag.slot = slot;
    list.querySelectorAll('.drop-before, .drop-after').forEach((n) => n.classList.remove('drop-before', 'drop-after'));
    if (reordered(drag.group, drag.slot).every((n, i) => n === nodesOf()[i])) return; // 제자리
    if (drag.slot < rows.length) rows[drag.slot].classList.add('drop-before');
    else list.lastElementChild.classList.add('drop-after');
  };
  // 화면 끝에 가까이 끌면 따라서 스크롤한다
  const autoScroll = () => {
    if (!drag?.active) return;
    const top = BAR + 60;
    const bottom = window.innerHeight - 60;
    const step = drag.y < top ? (drag.y - top) / 5 : drag.y > bottom ? (drag.y - bottom) / 5 : 0;
    if (step) {
      window.scrollBy(0, Math.max(-18, Math.min(18, step)));
      showSlot();
    }
    drag.frame = requestAnimationFrame(autoScroll);
  };
  const finish = (commit) => {
    const d = drag;
    drag = null;
    if (!d?.active) return;
    cancelAnimationFrame(d.frame);
    list.classList.remove('dragging');
    list.querySelectorAll('.drop-before, .drop-after, .dragged').forEach((n) =>
      n.classList.remove('drop-before', 'drop-after', 'dragged')
    );
    swallowNextClick();
    if (commit) moveTo(d.group, d.slot, { node: d.node, kind: 'row' });
  };

  list.addEventListener('pointerdown', (e) => {
    const row = e.target.closest('.row');
    if (!row || e.button !== 0 || !e.isPrimary || e.shiftKey || e.metaKey || e.ctrlKey) return;
    if (e.pointerType === 'touch' && !e.target.closest('.row-num')) return;
    const node = nodeOfRow(row);
    drag = { node, group: groupOf(node), startY: e.clientY, y: e.clientY, id: e.pointerId, active: false };
  });
  window.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag.y = e.clientY;
    if (!drag.active) {
      if (Math.abs(drag.y - drag.startY) < 6) return; // 그냥 누른 것과 구분
      stopSpeaking();
      drag.active = true;
      list.setPointerCapture(drag.id);
      list.classList.add('dragging');
      drag.group.forEach((n) => list.children[nodesOf().indexOf(n)].classList.add('dragged'));
      drag.frame = requestAnimationFrame(autoScroll);
    }
    showSlot();
  });
  window.addEventListener('pointerup', (e) => {
    if (drag && e.pointerId === drag.id) finish(true);
  });
  window.addEventListener('pointercancel', () => finish(false));
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && drag?.active) finish(false);
  });
}

// 끌기를 마칠 때 따라오는 클릭이 다른 동작을 일으키지 않게 한다
function swallowNextClick() {
  const swallow = (e) => { e.stopPropagation(); e.preventDefault(); };
  window.addEventListener('click', swallow, { capture: true, once: true });
  setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);
}

// 페이지에서 바로 고른다. 누르면 한 줄, 마우스로 감싸면 여러 줄. 키보드로는 줄 목록이 같은 일을 한다.
function enablePagePicking() {
  const frame = el.pageFrame;
  let start = null;
  let marquee = null;
  // 감싸는 동안에는 사각형 하나만 바꾼다
  const drawMarquee = () => {
    let rect = el.overlay.querySelector('.marquee');
    if (!marquee) return rect?.remove();
    if (!rect) {
      rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      rect.setAttribute('class', 'marquee');
      el.overlay.append(rect);
    }
    Object.entries(marquee).forEach(([k, v]) => rect.setAttribute(k, v));
  };
  const toPage = (e) => {
    const r = el.pdfCanvas.getBoundingClientRect();
    const k = state.analysis.width / r.width;
    return { x: (e.clientX - r.left) * k, y: (e.clientY - r.top) * k };
  };
  const hit = ({ x, y }) =>
    nodesOf()
      .filter((n) => x >= n.x - 14 && x <= n.x + n.width + 4 && y >= n.yTop - 3 && y <= n.yTop + n.height + 3)
      .sort((a, b) => a.width * a.height - b.width * b.height)[0] || null;
  const usable = () => state.mode === 'after' && state.analysis;

  frame.addEventListener('pointerdown', (e) => {
    if (!usable() || e.button !== 0 || !e.isPrimary) return;
    start = { ...toPage(e), cx: e.clientX, cy: e.clientY, mouse: e.pointerType !== 'touch', id: e.pointerId };
  });
  window.addEventListener('pointermove', (e) => {
    if (!usable()) return;
    if (!start) {
      const node = e.target.closest?.('#page-frame') ? hit(toPage(e)) : null;
      if (node !== state.hover) {
        state.hover = node;
        frame.style.cursor = node ? 'pointer' : '';
        renderOverlay();
      }
      return;
    }
    if (!start.mouse || Math.hypot(e.clientX - start.cx, e.clientY - start.cy) < 6) return;
    const p = toPage(e);
    marquee = {
      x: Math.min(p.x, start.x), y: Math.min(p.y, start.y),
      width: Math.abs(p.x - start.x), height: Math.abs(p.y - start.y),
    };
    drawMarquee();
  });
  window.addEventListener('pointerup', (e) => {
    const s = start;
    start = null;
    if (!s || !usable()) return;
    const m = marquee;
    marquee = null;
    drawMarquee();
    if (m) {
      const inside = nodesOf().filter(
        (n) => n.x < m.x + m.width && n.x + n.width > m.x && n.yTop + n.height / 2 > m.y && n.yTop + n.height / 2 < m.y + m.height
      );
      stopSpeaking();
      if (!inside.length) {
        if (m.width >= 12 && m.height >= 8) addRegion(m);
        return;
      }
      select(e.shiftKey || e.metaKey || e.ctrlKey ? [...state.sel, ...inside] : inside, { scroll: true });
      announce(t('edit.many', { n: state.sel.length }));
      return;
    }
    if (!e.target.closest?.('#page-frame')) return;
    const node = hit(toPage(e));
    if (node) pick(node, e, { scroll: true });
    else if (state.sel.length) select([]);
  });
  window.addEventListener('pointercancel', () => {
    start = null;
    marquee = null;
    drawMarquee();
  });
}

// 줄 목록에 초점이 있을 때의 단축키
function onListKey(e) {
  const row = e.target.closest('.row');
  if (!row) return;
  const node = nodeOfRow(row);
  const list = nodesOf();
  const focus = { node, kind: 'row' };
  if ((e.metaKey || e.ctrlKey) && !e.altKey) {
    if (e.key === 'Enter') {
      e.preventDefault();
      pick(node, e, { focus });
    }
    return;
  }
  const dir = { ArrowUp: -1, ArrowDown: 1 }[e.key];
  const role = { 1: 'H1', 2: 'H2', 3: 'H3', 0: 'P', Delete: 'Artifact', Backspace: 'Artifact' }[e.key];
  if (dir && e.altKey) {
    moveBy(groupOf(node), dir, focus);
  } else if (dir) {
    const next = list[list.indexOf(node) + dir];
    if (next && e.shiftKey) {
      if (!state.sel.includes(node)) state.anchor = node;
      pick(next, e, { focus: { node: next, kind: 'row' } });
    } else if (next) {
      el.tagList.children[list.indexOf(next)].querySelector('.row').focus();
    }
  } else if (role && !e.altKey) {
    setRole(groupOf(node), role, focus);
  } else {
    return;
  }
  e.preventDefault();
}

// --- 저장 ---
function download(data, type, suffix) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${state.fileName.replace(/\.pdf$/i, '') || 'document'}${suffix}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

async function savePdf() {
  stopSpeaking();
  el.dlBtn.setAttribute('aria-disabled', 'true');
  showStatus(t('saving'));
  try {
    const { pdfDoc, rawBytes, fileName, docLang, numPages, revision } = state;
    const [{ compileWithMupdfWasm, measureCanvasPixelDiff }, analyses] = await Promise.all([loadCompiler(), analyzeAll()]);
    if (state.pdfDoc !== pdfDoc) return;
    if (state.revision !== revision) return showStatus(t('save.changed'));
    // 읽을 글자가 없는 쪽을 모르고 배포하지 않게 한다. 이미 괜찮다고 한 쪽은 다시 묻지 않는다
    const silent = findFixes().filter((f) => f.kind === 'scan').map((f) => f.page);
    if (silent.length && !window.confirm(t('save.silent', { n: silent.length, pages: silent.slice(0, 10).join(', ') + (silent.length > 10 ? '…' : '') }))) {
      return showStatus('');
    }
    const title = nodesTitle(analyses) || fileName.replace(/\.pdf$/i, '');
    const { bytes, mode } = compileWithMupdfWasm(rawBytes, { title, lang: docLang, analyses });
    download(bytes, 'application/pdf', '_readable.pdf');
    // 다운로드 요청만으로는 디스크에 저장됐는지 알 수 없다.
    await keepDraft();

    const parts = [t('saved', { size: formatBytes(bytes.byteLength) })];
    if (state.dirty && state.draftId) parts.push(t('draft.check'));
    const diff = await measureCanvasPixelDiff(pdfDoc, bytes, pdfjsLib).catch((e) => console.warn(e));
    if (diff) parts.push(t(diff.pages < numPages ? 'saved.matchFirst' : 'saved.match', { n: diff.pages, percent: diff.matchPercent }));
    if (mode !== 'pure-vector') parts.push(t('saved.raster'));
    const left = findFixes().length;
    if (left) parts.push(t('saved.left', { n: left }));
    if (state.pdfDoc !== pdfDoc || state.revision !== revision) return;
    showStatus(parts.join(' '));
    el.removeDraft.hidden = !state.dirty || !state.draftId || state.keptRevision !== revision;
  } catch (err) {
    console.error(err);
    showStatus(t('save.failed', { why: err.message }));
  } finally {
    el.dlBtn.removeAttribute('aria-disabled');
  }
}
// 창 제목과 스크린 리더가 가장 먼저 읽는 문서 이름. 파일 이름보다 문서의 첫 제목이 낫다
const nodesTitle = (analyses) => {
  const h1 = analyses.flatMap((a) => a.cleanLogical).find((n) => n.role === 'H1');
  return h1 ? readText(h1).trim() : '';
};

async function openSample(file, name) {
  const resp = await fetch(`./samples/${file}.pdf`);
  await openPdf(new Uint8Array(await resp.arrayBuffer()), `${name}.pdf`);
}

// --- 이어 붙이기 ---
enableRowDrag();
enablePagePicking();
const onClick = (node, fn) => node.addEventListener('click', () => node.getAttribute('aria-disabled') !== 'true' && fn());
onClick(el.chooseBtn, () => el.fileInput.click());
onClick(el.openBtn, () => el.fileInput.click());
onClick(el.undoBtn, undo);
onClick(el.redoBtn, redo);
onClick(el.speakBtn, () => (state.speaking ? stopSpeaking() : startSpeaking()));
onClick(el.reportBtn, async () => {
  download(buildReport(state.fileName, await analyzeAll()), 'text/html;charset=utf-8', '_report.html');
  showStatus(t('report.saved'));
});
onClick(el.ocrBtn, () => (state.ocrRun ? endOcr() : readScannedPages()));
onClick(el.statusClose, () => {
  showStatus('');
  el.dlBtn.focus();
});
onClick(el.privacyBtn, () => el.privacy.showModal());
onClick(el.dlBtn, savePdf);
onClick(el.removeDraft, async () => {
  if (!window.confirm(t('draft.confirm')) || !(await dropDraft())) return;
  showStatus(t('draft.deleted'));
  el.dlBtn.focus();
});
onClick(el.regionBtn, () => el.region.showModal());
onClick(el.regionCancel, () => el.region.close());
el.regionForm.addEventListener('input', () => {
  const { left, top, width, height } = el.regionForm.elements;
  width.max = 100 - left.valueAsNumber;
  height.max = 100 - top.valueAsNumber;
});
el.regionForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const { left, top, width, height } = el.regionForm.elements;
  const page = state.analysis;
  el.region.close();
  addRegion({
    x: left.valueAsNumber * page.width / 100, y: top.valueAsNumber * page.height / 100,
    width: width.valueAsNumber * page.width / 100, height: height.valueAsNumber * page.height / 100,
  });
});
onClick(el.addLine, () => addLineAfter(null));
onClick(el.prevPage, () => state.wantedPage > 1 && showPage(state.wantedPage - 1));
onClick(el.nextPage, () => state.wantedPage < state.numPages && showPage(state.wantedPage + 1));
onClick(el.confirmPage, async () => {
  state.confirmed.add(pageKey(state.currentPage));
  touch();
  if (state.currentPage < state.numPages) await showPage(state.currentPage + 1);
  else renderAll();
  announce(el.panelNote.textContent);
});
document.querySelectorAll('[data-mode-btn]').forEach((b) => onClick(b, () => setMode(b.dataset.modeBtn)));
el.pathToggle.addEventListener('change', () => {
  state.eye = el.pathToggle.checked;
  el.app.classList.toggle('show-path', state.eye);
});
el.docLang.addEventListener('change', () => {
  stopSpeaking();
  state.docLang = el.docLang.value;
  touch();
});
el.uiLang.append(...Object.entries(LANGS).map(([code, name]) => new Option(name, code)));
el.uiLang.addEventListener('change', () => {
  setUiLang(el.uiLang.value);
  showStatus('');
  renderChrome();
  renderAll();
  if (!state.pdfDoc) offerDraft();
});
el.fileInput.addEventListener('change', () => {
  const [file] = el.fileInput.files;
  el.fileInput.value = ''; // 같은 파일을 다시 골라도 열리게
  handleFile(file);
});

// 창 어디에 놓아도 열린다
const hasFile = (e) => e.dataTransfer?.types.includes('Files');
window.addEventListener('dragover', (e) => {
  if (!hasFile(e)) return;
  e.preventDefault();
  el.app.classList.add('dragover');
});
window.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) el.app.classList.remove('dragover');
});
window.addEventListener('drop', (e) => {
  if (!hasFile(e)) return;
  e.preventDefault();
  el.app.classList.remove('dragover');
  handleFile(e.dataTransfer.files[0]);
});

el.tagList.addEventListener('keydown', onListKey);
// 한 글자 단축키는 줄 목록에 초점이 있을 때만 듣는다 (WCAG 2.1.4)
el.panel.addEventListener('keydown', (e) => {
  const key = e.key.toLowerCase();
  if (e.metaKey || e.ctrlKey || e.altKey || /^(SELECT|TEXTAREA)$/.test(e.target.tagName) || !Object.hasOwn(JUMPS, key)) return;
  e.preventDefault();
  jump(key);
});
window.addEventListener('keydown', (e) => {
  // 글을 쓰는 중에는 브라우저의 되돌리기를 그대로 쓴다
  if (!(e.metaKey || e.ctrlKey) || /^(INPUT|TEXTAREA)$/.test(e.target.tagName)) return;
  const key = e.key.toLowerCase();
  if (key !== 'z' && key !== 'y') return;
  e.preventDefault();
  if (key === 'y' || e.shiftKey) redo();
  else undo();
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') keepDraft();
});
window.addEventListener('beforeunload', (e) => {
  // 보관해 두었으면 다시 열어 이어서 고칠 수 있으므로 막지 않는다
  if (state.dirty && !(state.draftId && state.revision === state.keptRevision)) e.preventDefault();
});

renderChrome();
el.app.inert = false;
offerDraft();

// --- 오프라인과 설치 ---
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  const sw = navigator.serviceWorker;
  // 새로 고쳐도 예전 버전이 계속 나오지 않게, 아직 손대지 않은 시작 화면이면 새 버전으로 바꾼다.
  // 파일을 고르거나 편집하기 시작했으면 다음에 열 때 바꾼다.
  // navigator.userActivation은 새로 고쳐도 남아 있어 쓸 수 없다
  let used = false;
  for (const type of ['pointerdown', 'keydown', 'dragenter']) {
    window.addEventListener(type, () => { used = true; }, { once: true, capture: true });
  }
  const update = (worker) => {
    if (!sw.controller || state.pdfDoc || used) return;
    el.app.inert = true;
    const release = () => { el.app.inert = false; };
    const timer = setTimeout(release, 3000);
    sw.addEventListener('message', release, { once: true });
    sw.addEventListener('controllerchange', () => {
      clearTimeout(timer);
      if (!state.pdfDoc) location.reload();
    }, { once: true });
    worker.postMessage('update');
  };
  sw.register('./sw.js')
    .then((registration) => {
      if (registration.waiting) update(registration.waiting);
      registration.addEventListener('updatefound', () => {
        const worker = registration.installing;
        worker.addEventListener('statechange', () => { if (worker.state === 'installed') update(worker); });
      });
      return sw.ready;
    })
    .then(() => { el.offlineState.hidden = false; })
    .catch((e) => console.warn('offline:', e));
}
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  el.installBtn.hidden = false;
});
onClick(el.installBtn, async () => {
  await installPrompt?.prompt();
  installPrompt = null;
  el.installBtn.hidden = true;
});

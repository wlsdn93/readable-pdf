// 예시 문서를 분석하고 저장해, 전에 있었던 오류가 다시 생기지 않는지 확인한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as mupdf from 'mupdf';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { analyzeLayout, extractPageItems, guessLanguage, openPdfJsDocument } from '../src/analyzer.js';
import { compileWithMupdfWasm } from '../src/compiler.js';

async function load(name) {
  const bytes = new Uint8Array(await readFile(new URL(`../public/samples/${name}.pdf`, import.meta.url)));
  const pdf = await openPdfJsDocument(pdfjsLib, bytes, { verbosity: 0 });
  const analyses = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const data = await extractPageItems(await pdf.getPage(n), pdfjsLib);
    analyses.push(analyzeLayout(data));
  }
  await pdf.destroy();
  return { bytes, analyses };
}

const lines = (a) => a.cleanLogical.filter((n) => n.role !== 'Artifact').map((n) => n.str);

function assertInOrder(actual, expected) {
  let from = 0;
  for (const s of expected) {
    const at = actual.indexOf(s, from);
    assert.notEqual(at, -1, `"${s}"이(가) 제자리에 없습니다`);
    from = at + 1;
  }
}

function render(bytes) {
  const doc = mupdf.Document.openDocument(bytes, 'application/pdf');
  const pages = [];
  for (let i = 0; i < doc.countPages(); i++) {
    const pix = doc.loadPage(i).toPixmap(mupdf.Matrix.scale(2, 2), mupdf.ColorSpace.DeviceRGB, false, true);
    pages.push(Buffer.from(pix.getPixels()));
  }
  return pages;
}

// 태그 구조를 [역할, 대체 텍스트] 목록으로 편다
function tags(bytes) {
  const doc = mupdf.PDFDocument.openDocument(bytes, 'application/pdf');
  const out = [];
  const walk = (el) => {
    if (!el.isDictionary() || !el.get('S').isName()) return;
    const alt = el.get('Alt');
    out.push([el.get('S').asName(), alt.isString() ? alt.asString() : null]);
    const kids = el.get('K');
    if (kids.isArray()) for (let i = 0; i < kids.length; i++) walk(kids.get(i));
    else walk(kids);
  };
  walk(doc.getTrailer().get('Root').get('StructTreeRoot').get('K'));
  return out;
}
const count = (list, role) => list.filter(([r]) => r === role).length;

test('복지관 안내문: 본문을 먼저, 사이드바를 나중에 읽는다', async () => {
  const { analyses } = await load('welfare-programs');
  assertInOrder(lines(analyses[0]), ['봄 학기 프로그램 안내', '스마트폰 음성 기능 배우기', '비용과 문의', '신청 기간', '찾아오는 길']);
});

test('마을 소식지: 나란한 3단 기사를 표로 착각하지 않는다', async () => {
  const { analyses } = await load('town-newsletter');
  assert.equal(analyses[0].kind, 'prose-columns');
  assertInOrder(lines(analyses[0]), ['횡단보도에 소리가 생겼어요', '쓰레기 배출 요일 변경', '작은도서관이 넓어졌습니다', '4월 주민회의', '무료 법률 상담', '텃밭 이웃을 찾습니다']);
});

test('띄어쓰기를 잃지 않는다', async () => {
  const { analyses } = await load('town-newsletter');
  assert.ok(lines(analyses[0]).includes('마음에 드는 꽃을 찾을 수'));
});

test('예방접종 안내: 폭이 비슷한 두 단은 왼쪽부터 읽는다', async () => {
  const { analyses } = await load('vaccination-notice');
  assertInOrder(lines(analyses[0]), ['누가 맞나요', '거동이 불편하다면', '맞기 전에 꼭 말해 주세요', '더 궁금하다면']);
});

test('예방접종 안내: 일정표를 반으로 나누지 않고 머리글을 찾는다', async () => {
  const { analyses } = await load('vaccination-notice');
  const rows = analyses[1].cleanLogical.filter((n) => n.isTableRow);
  assert.equal(rows.length, 12);
  assert.deepEqual(rows[0].cells, ['날짜', '요일', '장소', '시간', '대상', '정원']);
  assert.ok(rows[0].isHeaderRow);
  assert.ok(rows.every((r) => r.cells.length === 6));
});

test('없는 이미지 설명을 지어내지 않는다', async () => {
  for (const name of ['welfare-programs', 'town-newsletter', 'vaccination-notice']) {
    const { bytes, analyses } = await load(name);
    const figures = analyses.flatMap((a) => a.cleanLogical).filter((n) => n.role === 'Figure');
    assert.ok(figures.every((f) => f.alt === ''), name);
    const saved = tags(compileWithMupdfWasm(bytes, { title: name, analyses }).bytes).filter(([r]) => r === 'Figure');
    assert.ok(saved.every(([, alt]) => alt === '설명이 없는 이미지'), name);
  }
});

test('직접 쓴 이미지 설명이 저장된다', async () => {
  const { bytes, analyses } = await load('welfare-programs');
  analyses[0].cleanLogical.find((n) => n.role === 'Figure').alt = '가온역에서 복지관까지 가는 약도';
  const saved = tags(compileWithMupdfWasm(bytes, { title: 't', analyses }).bytes);
  assert.ok(saved.some(([r, alt]) => r === 'Figure' && alt === '가온역에서 복지관까지 가는 약도'));
});

test('저장해도 모든 쪽의 겉모습이 한 픽셀도 바뀌지 않는다', async () => {
  for (const name of ['welfare-programs', 'town-newsletter', 'vaccination-notice']) {
    const { bytes, analyses } = await load(name);
    const result = compileWithMupdfWasm(bytes, { title: name, analyses });
    assert.equal(result.mode, 'pure-vector', name);
    const before = render(bytes);
    const after = render(result.bytes);
    assert.equal(after.length, before.length);
    before.forEach((p, i) => assert.ok(p.equals(after[i]), `${name} ${i + 1}쪽`));
  }
});

test('일정표는 표 태그로 저장된다', async () => {
  const { bytes, analyses } = await load('vaccination-notice');
  const t = tags(compileWithMupdfWasm(bytes, { title: 't', analyses }).bytes);
  assert.deepEqual(['Table', 'TR', 'TH', 'TD'].map((r) => count(t, r)), [1, 12, 6, 66]);
});

test('읽어야 할 글자를 태그에 잇지 못하면 그림 방식으로 넘긴다', async () => {
  const { bytes, analyses } = await load('welfare-programs');
  analyses[0].cleanLogical.splice(3, 1); // 한 줄이 목록에서 빠진 상황
  assert.equal(compileWithMupdfWasm(bytes, { title: 't', analyses }).mode, 'dual-layer-cjk');
});

test('고친 글은 태그에, 추가한 줄은 읽히는 글자로 들어가고 겉모습은 그대로다', async () => {
  const { bytes, analyses } = await load('welfare-programs');
  const list = analyses[0].cleanLogical;
  const heading = list.find((n) => n.str === '스마트폰 음성 기능 배우기');
  heading.readAs = '휴대전화 음성 기능 배우기';
  list.splice(list.indexOf(heading) + 1, 0, {
    id: 'added_1', added: true, role: 'P', str: '', readAs: '큰 글자 교재를 드립니다.', alt: '',
    x: heading.x, yPdf: heading.yPdf - 6, yTop: heading.yTop + 6, width: 60, height: 8, fontSize: 10,
  });
  const saved = compileWithMupdfWasm(bytes, { title: 't', analyses });
  assert.equal(saved.mode, 'pure-vector');
  assert.ok(render(bytes)[0].equals(render(saved.bytes)[0]));

  // pdf.js는 시험 환경에서 글자 변환표를 내려받지 못하므로 MuPDF로 읽는다
  const text = mupdf.Document.openDocument(saved.bytes, 'application/pdf').loadPage(0).toStructuredText().asText();
  assert.ok(text.includes('큰 글자 교재를 드립니다.'));

  const doc = mupdf.PDFDocument.openDocument(saved.bytes, 'application/pdf');
  const kids = doc.getTrailer().get('Root').get('StructTreeRoot').get('K').get('K');
  const actual = [];
  for (let i = 0; i < kids.length; i++) {
    const v = kids.get(i).get('ActualText');
    if (v.isString()) actual.push(v.asString());
  }
  assert.deepEqual(actual, ['휴대전화 음성 기능 배우기']);
});

test('가운데 정렬한 1단 문서를 여러 단으로 나누지 않는다', () => {
  const item = (str, x, yPdf, width, fontSize = 10) => ({ str, x, yPdf, yTop: 842 - yPdf, width, height: fontSize, fontSize, streamIndex: 0 });
  const body = '본문은 쪽의 왼쪽 끝에서 오른쪽 끝까지 이어집니다';
  const items = [
    item('모집공고', 220, 750, 160, 20),
    ...[700, 680, 660, 640].map((y) => item(body, 50, y, 480)),
    item('■ 대출 지원', 160, 600, 280, 11),
    item('※ 사전 문의 필요', 230, 580, 140),
    item('조건에 따라 다름', 210, 560, 170),
    ...[520, 500, 480].map((y) => item(body, 50, y, 480)),
  ];
  const a = analyzeLayout({ width: 595, height: 842, items });
  assert.deepEqual(a.cuts, []);
  assertInOrder(lines(a), ['모집공고', '■ 대출 지원', '※ 사전 문의 필요', '조건에 따라 다름', body]);
});

test('모든 번역에 같은 글이 있고 자리표시도 같다', async () => {
  globalThis.navigator ??= { languages: ['en'] };
  const { MESSAGES, LANGS } = await import('../src/i18n.js');
  const slots = (m) => [...new Set(JSON.stringify(m).match(/\{\w+\}/g) || [])].sort();
  for (const lang of Object.keys(LANGS)) {
    assert.deepEqual(Object.keys(MESSAGES[lang]).sort(), Object.keys(MESSAGES.en).sort(), lang);
    for (const [key, message] of Object.entries(MESSAGES.en)) {
      assert.deepEqual(slots(MESSAGES[lang][key]), slots(message), `${lang} ${key}`);
    }
  }
});

test('문서의 언어를 글자로 알아낸다', () => {
  const doc = (str) => [{ cleanLogical: [{ str }] }];
  assert.equal(guessLanguage(doc('독감 예방접종 안내'), 'en'), 'ko');
  assert.equal(guessLanguage(doc('予防接種のお知らせ'), 'en'), 'ja');
  assert.equal(guessLanguage(doc('Прививка от гриппа'), 'en'), 'ru');
  assert.equal(guessLanguage(doc('Vacunación contra la gripe'), 'es'), 'es');
  assert.equal(guessLanguage(doc('Flu vaccination'), 'ko'), 'en');
  assert.equal(guessLanguage(doc(''), 'ko'), 'ko');
});

test('악센트와 키릴 문자도 추가한 줄에서 읽힌다', async () => {
  const { bytes, analyses } = await load('community-garden');
  const list = analyses[0].cleanLogical;
  for (const readAs of ['Niños y jardín', 'Общий сад', '정원 안내']) {
    list.push({ id: readAs, added: true, role: 'P', str: '', readAs, alt: '', x: 232, yPdf: 60, yTop: 780, width: 60, height: 8, fontSize: 10 });
  }
  const saved = compileWithMupdfWasm(bytes, { title: 't', lang: 'en', analyses });
  assert.equal(saved.mode, 'pure-vector');
  const text = mupdf.Document.openDocument(saved.bytes, 'application/pdf').loadPage(0).toStructuredText().asText();
  for (const s of ['Niños y jardín', 'Общий сад', '정원 안내']) assert.ok(text.includes(s), s);
});

test('스캔한 쪽을 읽어 순서와 표를 되살리고, 저장해도 겉모습은 그대로다', async () => {
  const ort = await import('onnxruntime-web/wasm');
  const { createOcr } = await import('../src/ocr-core.js');
  const { analyzeOcr } = await import('../src/analyzer.js');
  ort.env.wasm.numThreads = 1;
  const file = (name) => readFile(new URL(`../public/ocr/${name}`, import.meta.url));
  const session = async (name) => ort.InferenceSession.create(new Uint8Array(await file(name)), { logSeverityLevel: 3 });
  const ocr = createOcr(
    ort, await session('PP-OCRv5_mobile_det.onnx'), await session('korean_PP-OCRv5_mobile_rec.onnx'),
    JSON.parse(await file('korean_chars.json'))
  );

  const k = 200 / 72;
  const scan = async (name, pageIndex, tilt) => {
    const src = mupdf.Document.openDocument(await readFile(new URL(`../public/samples/${name}.pdf`, import.meta.url)), 'application/pdf').loadPage(pageIndex);
    const [, , w, h] = src.getBounds();
    const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, Math.round(w * k), Math.round(h * k)], true);
    pix.clear(255);
    const device = new mupdf.DrawDevice(mupdf.Matrix.identity, pix);
    src.run(device, mupdf.Matrix.concat(mupdf.Matrix.scale(k, k), mupdf.Matrix.rotate(tilt)));
    device.close();
    const image = { data: pix.getPixels().slice(), width: pix.getWidth(), height: pix.getHeight() };
    const found = (await ocr.read(image)).map((l) => ({ ...l, x: l.x / k, y: l.y / k, width: l.width / k, height: l.height / k }));
    return { analysis: { ...analyzeOcr(found, w, h), classified: [], width: w, height: h }, png: pix.asPNG(), w, h };
  };

  const leaflet = await scan('welfare-programs', 0, 0.5); // 살짝 기운 스캔
  assertInOrder(lines(leaflet.analysis), ['봄 학기 프로그램 안내', '손끝으로 읽는 점자 첫걸음', '비용과 문의', '신청 기간', '찾아오는 길']);

  const table = await scan('vaccination-notice', 1, 0);
  const rows = table.analysis.cleanLogical.filter((n) => n.isTableRow);
  assert.equal(rows.length, 12);
  assert.ok(rows.every((r) => r.cells.length === 6));

  const doc = new mupdf.PDFDocument();
  const image = doc.addImage(new mupdf.Image(table.png));
  doc.insertPage(-1, doc.addPage([0, 0, table.w, table.h], 0, { XObject: { Im0: image } }, `q ${table.w} 0 0 ${table.h} 0 0 cm /Im0 Do Q`));
  const bytes = doc.saveToBuffer('').asUint8Array().slice();
  const saved = compileWithMupdfWasm(bytes, { title: 't', analyses: [table.analysis] });
  assert.equal(saved.mode, 'pure-vector');
  assert.ok(render(bytes)[0].equals(render(saved.bytes)[0]));
  assert.deepEqual(['Table', 'TH', 'TD'].map((r) => count(tags(saved.bytes), r)), [1, 6, 66]);
  const text = mupdf.Document.openDocument(saved.bytes, 'application/pdf').loadPage(0).toStructuredText().asText();
  assert.ok(text.includes('솔밭동 주민센터'));
});

// 한글(HWP)처럼 좌표를 줄여 그리고 자르기 안에 겹쳐 넣은 쪽으로 바꾼다
function likeHwp(bytes, extra = '') {
  const doc = mupdf.PDFDocument.openDocument(bytes, 'application/pdf');
  for (let i = 0; i < doc.countPages(); i++) {
    const page = doc.loadPage(i).getObject();
    const contents = page.get('Contents');
    const parts = contents.isArray() ? Array.from({ length: contents.length }, (_, n) => contents.get(n)) : [contents];
    const body = parts.map((p) => Buffer.from(p.readStream().asUint8Array()).toString('latin1')).join('\n');
    page.put('Contents', doc.addStream(Buffer.from(`q\n0 0 596 842 re\nW n\nq\n0.12 0 0 0.12 0 0 cm\n8.3333333 0 0 8.3333333 0 0 cm\n${body}\n${extra}\nQ\nQ\n`, 'latin1'), doc.newDictionary()));
  }
  return doc.saveToBuffer('').asUint8Array().slice();
}

// 태그 순서대로, 각 태그가 품은 글자를 읽는다
async function readByTags(bytes) {
  const pdf = await openPdfJsDocument(pdfjsLib, bytes.slice(), { verbosity: 0 });
  const out = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const text = new Map();
    const open = [];
    for (const it of (await page.getTextContent({ includeMarkedContent: true })).items) {
      if (it.type?.startsWith('begin')) {
        if (it.id) assert.ok(!text.has(it.id), '이름표 번호가 겹칩니다');
        if (it.id) text.set(it.id, '');
        open.push(it.id);
      } else if (it.type === 'endMarkedContent') open.pop();
      else if (open.at(-1)) text.set(open.at(-1), text.get(open.at(-1)) + it.str);
    }
    const walk = (node) => {
      const ids = (node.children || []).filter((c) => c.type === 'content').map((c) => c.id);
      if (ids.length) out.push(ids.map((id) => text.get(id) ?? '').join(''));
      node.children?.forEach(walk);
    };
    walk(await page.getStructTree());
  }
  await pdf.destroy();
  return out.map((s) => s.replace(/\s/g, '')).filter(Boolean);
}

async function analyze(bytes) {
  const pdf = await openPdfJsDocument(pdfjsLib, bytes.slice(), { verbosity: 0 });
  const analyses = [];
  for (let n = 1; n <= pdf.numPages; n++) analyses.push(analyzeLayout(await extractPageItems(await pdf.getPage(n), pdfjsLib)));
  await pdf.destroy();
  return analyses;
}

test('한글에서 만든 것 같은 PDF도 글자 그대로 저장하고, 순서와 겉모습을 지킨다', async () => {
  for (const name of ['community-garden', 'welfare-programs', 'town-newsletter', 'vaccination-notice']) {
    const bytes = likeHwp(await readFile(new URL(`../public/samples/${name}.pdf`, import.meta.url)));
    const analyses = await analyze(bytes);
    const expected = analyses.flatMap((a) => a.cleanLogical)
      .filter((n) => n.role !== 'Artifact' && !n.isDetectedImage)
      .flatMap((n) => n.cells || [n.str]).map((s) => s.replace(/\s/g, '')).filter(Boolean);
    const saved = compileWithMupdfWasm(bytes, { title: name, analyses });
    assert.equal(saved.mode, 'pure-vector', name);
    assert.deepEqual(await readByTags(saved.bytes), expected, name);
    const [before, after] = [render(bytes), render(saved.bytes)];
    before.forEach((page, i) => assert.ok(page.every((v, k) => Math.abs(v - after[i][k]) <= 1), `${name} ${i + 1}쪽`));
  }
});

test('글자 위에 덧그린 것이 있으면 글자를 옮기지 않고 이름표만 끼운다', async () => {
  // 제목을 가로지르는 선. 글자를 옮겨 그리면 선이 글자 밑으로 들어간다
  const bytes = likeHwp(await readFile(new URL('../public/samples/vaccination-notice.pdf', import.meta.url)), '0 0.6 0 rg 0 600 595 200 re f');
  const analyses = await analyze(bytes);
  const saved = compileWithMupdfWasm(bytes, { title: 't', analyses });
  assert.equal(saved.mode, 'pure-vector');
  const [before, after] = [render(bytes), render(saved.bytes)];
  before.forEach((page, i) => assert.ok(page.equals(after[i])));
  assert.equal((await readByTags(saved.bytes))[0], lines(analyses[0])[0].replace(/\s/g, ''));
});

test('확실히 알지 못하는 구조는 추측하지 않고 그림으로 저장한다', async () => {
  const source = await readFile(new URL('../public/samples/vaccination-notice.pdf', import.meta.url));
  for (const extra of ['BT 7 Tr ET', '/Span BMC EMC', 'BI /W 1 /H 1 /BPC 8 /CS /G ID x EI']) {
    const bytes = likeHwp(source, extra);
    assert.equal(compileWithMupdfWasm(bytes, { title: 't', analyses: await analyze(bytes) }).mode, 'dual-layer-cjk', extra);
  }
});

test('설명이 없는 링크에는 설명을 넣고, 있는 설명은 그대로 둔다', async () => {
  const doc = mupdf.PDFDocument.openDocument(await readFile(new URL('../public/samples/community-garden.pdf', import.meta.url)), 'application/pdf');
  const page = doc.loadPage(0).getObject();
  const annots = doc.newArray();
  for (const contents of ['', 'Garden map']) {
    const link = doc.newDictionary();
    link.put('Type', doc.newName('Annot'));
    link.put('Subtype', doc.newName('Link'));
    link.put('Rect', [50, 50, 100, 70]);
    link.put('A', { S: doc.newName('URI'), URI: doc.newString('https://example.com/') });
    if (contents) link.put('Contents', doc.newString(contents));
    annots.push(doc.addObject(link));
  }
  page.put('Annots', annots);
  const bytes = doc.saveToBuffer('').asUint8Array().slice();
  const saved = mupdf.PDFDocument.openDocument(compileWithMupdfWasm(bytes, { title: 't', analyses: await analyze(bytes) }).bytes, 'application/pdf');
  const out = saved.loadPage(0).getObject().get('Annots');
  assert.deepEqual([0, 1].map((i) => out.get(i).get('Contents').asString()), ['링크: https://example.com/', 'Garden map']);
});

// 두 단, 그림과 그림 설명 글, 글자가 큰 본문. 사용자가 알려 준 문제들을 한 쪽에 모았다
async function twoColumnsWithFigure({ extra = '', change = () => {} } = {}) {
  const doc = new mupdf.PDFDocument();
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, 40, 24], false);
  pix.clear(120);
  const font = doc.addSimpleFont(new mupdf.Font('Helvetica'), 'Latin');
  font.put('Encoding', doc.newName('WinAnsiEncoding'));
  change(font, doc);
  const resources = doc.addObject({
    Font: { F1: font },
    XObject: { Im0: doc.addImage(new mupdf.Image(pix)) },
  });
  const ops = [];
  const show = (text, x, y, size = 11) => ops.push(`BT /F1 ${size} Tf ${x} ${y} Td (${text}) Tj ET`);
  show('River walk', 56, 780, 20);
  const left = ['Bring water and a hat. The walk starts', 'at the north gate and we leave at nine.', 'Children are welcome with an adult.', 'Dogs must stay on a lead.'];
  const right = ['Lunch is at noon in the meadow. Please', 'tell us about allergies first.', 'We share food, so bring something small', 'to eat in a cool box.', 'If it rains we meet in the hall. Signs', 'are posted in the right column.'];
  left.forEach((s, i) => show(s, 56, 740 - i * 15));
  ops.push('q 200 0 0 120 56 550 cm /Im0 Do Q');
  show('Figure 1. The north gate', 56, 535, 10);
  show('After lunch we walk back by the river.', 56, 510);
  right.forEach((s, i) => show(s, 370, 740 - i * 15));
  doc.insertPage(-1, doc.addPage([0, 0, 595, 842], 0, resources, [...ops, extra].join('\n')));
  const bytes = doc.saveToBuffer('').asUint8Array().slice();
  return { bytes, analyses: await analyze(bytes), left, right };
}

test('본문이 커도 제목으로 보지 않고, 그림은 그 설명 글 앞에 둔다', async () => {
  const { analyses: [a], left, right } = await twoColumnsWithFigure();
  const nodes = a.cleanLogical;
  assert.deepEqual(nodes.filter((n) => /^H\d/.test(n.role)).map((n) => n.str), ['River walk']);
  const at = (s) => nodes.findIndex((n) => n.str === s);
  const figure = nodes.findIndex((n) => n.role === 'Figure');
  assert.equal(at('Figure 1. The north gate'), figure + 1);
  assert.ok(at(left.at(-1)) < figure && figure < at(right[0]));
});

test('그림으로 저장해도 줄 끝의 글자가 종이 밖으로 밀려나지 않는다', async () => {
  const { bytes, analyses, left, right } = await twoColumnsWithFigure({ extra: '/Span BMC EMC' });
  // 한글 설명이 섞이면 영문자도 한글 글꼴로 쓴다
  for (const alt of ['', '북문 사진']) {
    for (const n of analyses[0].cleanLogical) if (n.role === 'Figure') n.alt = alt;
    const saved = compileWithMupdfWasm(bytes, { title: 't', lang: 'en', analyses });
    assert.equal(saved.mode, 'dual-layer-cjk');
    const text = mupdf.Document.openDocument(saved.bytes, 'application/pdf').loadPage(0).toStructuredText().asText().replace(/\s/g, '');
    for (const s of [...left, ...right]) assert.ok(text.includes(s.replace(/\s/g, '')), `${saved.mode} ${alt}: ${s}`);
  }
});

test('그림이 여러 단에 걸치거나 설명 글과 겹쳐도 설명 글 옆에서 읽는다', () => {
  const line = (str, x, yPdf, width = 200) => ({ str, x, yPdf, yTop: 842 - yPdf - 11, width, height: 11, fontSize: 11 });
  const read = (image, captions) => {
    const left = Array.from({ length: 7 }, (_, i) => line(`Left column line ${i + 1} of the text`, 50, 740 - i * 15));
    const right = Array.from({ length: 6 }, (_, i) => line(`Right column line ${i + 1} of the text`, 320, 740 - i * 15));
    const items = [line('Test document', 50, 780, 120), ...left, ...captions, ...right].map((it, streamIndex) => ({ ...it, streamIndex }));
    const images = [image].flat().map((i) => ({ ...i, yTop: 842 - i.yPdf - i.height }));
    return analyzeLayout({ width: 595, height: 842, items, detectedImages: images }).cleanLogical
      .map((n) => (n.role === 'Figure' ? `[${Math.round(n.x)}]` : n.str));
  };
  const near = (list, a, b) => assert.equal(list.indexOf(b), list.indexOf(a) + 1, `${a} > ${b}: ${list.join(' / ')}`);
  const caption = (yPdf, str = 'Figure 1. A picture', x = 55) => line(str, x, yPdf, 100);

  // 두 단 아래에 걸친 그림은 두 단을 다 읽은 뒤에
  assert.deepEqual(read({ x: 50, yPdf: 430, width: 495, height: 160 }, [caption(416)]).slice(-3), ['Right column line 6 of the text', '[50]', 'Figure 1. A picture']);
  // 두 단 사이 높이에 걸친 그림은 설명 글 옆에
  near(read({ x: 50, yPdf: 655, width: 400, height: 40 }, [caption(648)]), '[50]', 'Figure 1. A picture');
  near(read({ x: 50, yPdf: 430, width: 220, height: 140 }, [caption(435)]), '[50]', 'Figure 1. A picture'); // 그림 안쪽 아래
  near(read({ x: 50, yPdf: 430, width: 220, height: 140 }, [caption(576, '그림 1. 약도')]), '그림 1. 약도', '[50]'); // 그림 위
  const two = read([{ x: 50, yPdf: 450, width: 200, height: 100 }, { x: 52, yPdf: 300, width: 200, height: 100 }], [caption(436), caption(286, 'Figure 2. Another')]);
  near(two, '[50]', 'Figure 1. A picture');
  near(two, '[52]', 'Figure 2. Another');
  near(read({ x: 180, yPdf: 430, width: 300, height: 160 }, [caption(416)]), '[180]', 'Figure 1. A picture'); // 옆으로 어긋난 설명 글
  // 본문에서 그림을 언급한 것은 설명 글이 아니다
  assert.equal(read({ x: 50, yPdf: 430, width: 495, height: 160 }, [caption(416, 'See Figure 1 for the map')]).at(-1), '[50]');
});

test('글꼴이 빠진 Helvetica 문서는 같은 폭의 글꼴을 넣어 글자 그대로 저장한다', async () => {
  const { bytes, analyses, left, right } = await twoColumnsWithFigure();
  const saved = compileWithMupdfWasm(bytes, { title: 't', lang: 'en', analyses });
  assert.equal(saved.mode, 'pure-vector');
  const doc = mupdf.PDFDocument.openDocument(saved.bytes, 'application/pdf');
  const font = doc.loadPage(0).getObject().get('Resources').get('Font').get('F1');
  assert.ok(font.get('FontDescriptor').get('FontFile3').isStream() && font.get('ToUnicode').isStream());
  const text = await readByTags(saved.bytes);
  for (const s of [...left, ...right]) assert.ok(text.includes(s.replace(/\s/g, '')), s);
  const after = render(saved.bytes)[0];
  assert.ok(render(bytes)[0].every((v, i) => Math.abs(v - after[i]) <= 1));
});

test('글자 번호나 폭이 다를 수 있는 글꼴은 바꾸어 넣지 않는다', async () => {
  const changes = {
    encoding: (font, doc) => font.put('Encoding', doc.newName('MacRomanEncoding')),
    name: (font, doc) => font.put('BaseFont', doc.newName('Garamond')),
    widths: (font, doc) => {
      font.put('FirstChar', doc.newInteger(65));
      font.put('LastChar', doc.newInteger(66));
      font.put('Widths', [700, 700]);
    },
  };
  for (const [what, change] of Object.entries(changes)) {
    const { bytes, analyses } = await twoColumnsWithFigure({ change });
    assert.equal(compileWithMupdfWasm(bytes, { title: 't', lang: 'en', analyses }).mode, 'dual-layer-cjk', what);
  }
});

test('기본 글꼴의 특수문자도 그대로 그리고 읽는다', async () => {
  // \\177은 비어 있는 번호다. ReportLab은 가운뎃점을 이렇게 적는다. 마지막 줄은 바이트를 그대로 적었다
  const body = ['Menu for the week', 'Caf\\351 costs \\2003.50 \\223today\\224', '\\177 Bring a cup \\226 any size', 'Raw \u0080 and \u0095 and \u0093quotes\u0094'];
  for (const name of ['Helvetica', 'Times-Italic', 'Courier-Bold']) {
    for (const inBlocks of [false, true]) {
      const doc = new mupdf.PDFDocument();
      const font = doc.addSimpleFont(new mupdf.Font(name), 'Latin');
      font.put('Encoding', doc.newName('WinAnsiEncoding'));
      // q로 나뉜 줄은 조각내지 않고 저장하는 경로를 탄다
      const ops = body.map((s, i) => `BT\n/F1 11 Tf\n1 0 0 1 60 ${740 - i * 20} Tm\n(${s}) Tj\nET`).map((s) => (inBlocks ? `q\n${s}\nQ` : s)).join('\n');
      const contents = doc.addStream(Buffer.from(ops, 'latin1'), doc.newDictionary());
      const page = doc.addPage([0, 0, 595, 842], 0, doc.addObject({ Font: { F1: font } }), '');
      page.resolve().put('Contents', contents);
      doc.insertPage(-1, page);
      const bytes = doc.saveToBuffer('').asUint8Array().slice();
      const saved = compileWithMupdfWasm(bytes, { title: 't', lang: 'en', analyses: await analyze(bytes) });
      assert.equal(saved.mode, 'pure-vector', name);
      const after = render(saved.bytes)[0];
      assert.ok(render(bytes)[0].every((v, i) => Math.abs(v - after[i]) <= 1), `${name} ${inBlocks}`);
      assert.deepEqual((await readByTags(saved.bytes)).slice(1), ['Cafécosts€3.50“today”', '•Bringacup–anysize', 'Raw€and•and“quotes”'], `${name} ${inBlocks}`);
    }
  }
});

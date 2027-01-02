/**
 * Universal 100% Local Browser MuPDF WASM Compiler (ISO 32000-1 & PDF/UA-1)
 *
 * Automatically selects the optimal WASM compilation path per document:
 *  - Path A (Pure Vector Stream Reorder): Clean prose PDFs (2-col/3-col) -> 0px visual diff,
 *    infinite vector zoom, ~55KB, veraPDF 1.30 --flavour ua1 PASS.
 *    Pages with scaled or nested text (Hancom HWP) are split into text runs by text-runs.js, and used
 *    only when the saved page renders the same as the original.
 *  - Path B (Universal Dual-Layer CJK 3 Tr): Other complex Korean table/form PDFs, user-added
 *    FreeText/Widget annotations, or Td/Form XObject streams -> native MuPDF C++ 2x visual
 *    layer + built-in 1.1KB Korean CJK `3 Tr` logical text layer.
 */
import * as mupdf from 'mupdf';
import { isHeadingRole, isTableNode, normalizeHwpMathPua, openPdfJsDocument, readText } from './analyzer.js';
import { embeddableAs, embedStandardFont } from './standard-fonts.js';
import { splitTextRuns } from './text-runs.js';

const RE_TM = /([-0-9.]+)\s+([-0-9.]+)\s+([-0-9.]+)\s+([-0-9.]+)\s+([-0-9.]+)\s+([-0-9.]+)\s+Tm/;
const RE_SHOWS_TEXT = /\bT[jJ]\b/;
const RE_F1_PREFIX = /BT\s+\/F1\s+[\d.]+\s+Tf\s+[\d.]+\s+TL\s+ET/g;

function buildPdfUa1Xmp(title) {
  const safe = String(title || 'Dual-Layer PDF')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return `<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description rdf:about=""
      xmlns:dc="http://purl.org/dc/elements/1.1/"
      xmlns:pdfuaid="http://www.aiim.org/pdfua/ns/id/"
      xmlns:xmp="http://ns.adobe.com/xap/1.0/">
      <pdfuaid:part>1</pdfuaid:part>
      <dc:title><rdf:Alt><rdf:li xml:lang="x-default">${safe}</rdf:li></rdf:Alt></dc:title>
      <xmp:CreatorTool>Dual-Layer PDF WASM Compiler (MuPDF / ISO 14289-1)</xmp:CreatorTool>
    </rdf:Description>
  </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
}

function splitTopLevelQBlocks(streamText) {
  const lines = streamText.split(/\r?\n/);
  const prefix = [];
  const blocks = [];
  let cur = [];
  let depth = 0;
  let started = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!started && trimmed !== 'q') {
      prefix.push(line);
      continue;
    }
    if (trimmed === 'q') {
      cur = depth === 0 ? [line] : [...cur, line];
      started = true;
      depth++;
    } else if (trimmed === 'Q') {
      depth = Math.max(0, depth - 1);
      cur.push(line);
      if (depth === 0 && cur.length) {
        blocks.push(cur.join('\n'));
        cur = [];
      }
    } else if (depth > 0) {
      cur.push(line);
    } else if (trimmed) {
      blocks.push(line);
    }
  }
  if (cur.length) blocks.push(cur.join('\n'));
  return { prefix: prefix.join('\n'), blocks };
}

function readPageContentsLatin1(pageObj) {
  const cObj = pageObj.get('Contents');
  if (!cObj || cObj.isNull()) return '';
  const readOne = (streamObj) => {
    const buf = streamObj.readStream();
    try {
      return decodeLatin1(buf.asUint8Array());
    } finally {
      buf.destroy();
    }
  };
  if (cObj.isArray()) {
    const parts = [];
    for (let i = 0; i < cObj.length; i++) {
      const item = cObj.get(i);
      if (item && item.isStream()) parts.push(readOne(item));
    }
    return parts.join('\n');
  }
  return cObj.isStream() ? readOne(cObj) : '';
}

// 바이트 하나를 글자 하나로. TextDecoder('latin1')은 웹 표준에서 windows-1252라서 0x80~0x9F가 다른 값으로 바뀐다
function decodeLatin1(bytes) {
  const parts = [];
  for (let i = 0; i < bytes.length; i += 8192) parts.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
  return parts.join('');
}

function encodeLatin1(str) {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
  return out;
}

function toUtf16BeHex(str) {
  let hex = '';
  for (let i = 0; i < str.length; i++) hex += str.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase();
  return hex;
}

function toUtf16BeBomBytes(str) {
  const bytes = new Uint8Array(2 + str.length * 2);
  bytes[0] = 0xfe;
  bytes[1] = 0xff;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    bytes[2 + i * 2] = (code >> 8) & 0xff;
    bytes[3 + i * 2] = code & 0xff;
  }
  return bytes;
}

/**
 * Shared PDF/UA-1 StructTreeRoot + ParentTree + /Outlines Bookmarks + Table/TH/TD + XMP builder
 * for MuPDF WASM documents.
 */
function createStructTreeBuilder(doc, numPages = 1) {
  const structRootDict = doc.newDictionary();
  const structRootRef = doc.addObject(structRootDict);
  const docElemDict = doc.newDictionary();
  const docElemRef = doc.addObject(docElemDict);
  const parentTreeDict = doc.newDictionary();
  const parentTreeRef = doc.addObject(parentTreeDict);
  const allKids = doc.newArray();
  const ptNums = doc.newArray();
  const outlineEntries = []; // { title, pageObj, yPdf }
  const annotParentEntries = []; // { key, ref } appended after page keys to keep /Nums sorted
  let nextStructParentKey = Math.max(1, numPages);

  const makeStructElem = (role, parentRef, pageObj, mcid, altText = '', extraDict = null) => {
    const elem = doc.newDictionary();
    elem.put('Type', doc.newName('StructElem'));
    elem.put('S', doc.newName(role));
    elem.put('P', parentRef);
    elem.put('Pg', pageObj);
    if (Array.isArray(mcid)) {
      const kids = doc.newArray();
      mcid.forEach((id) => kids.push(doc.newInteger(id)));
      elem.put('K', kids);
    } else if (mcid !== null) elem.put('K', doc.newInteger(mcid));
    // Never place /Alt on container tags (Document/Sect) so child body text is never hidden from screen readers
    if (altText && role !== 'Document' && role !== 'Sect') {
      elem.put('Alt', doc.newByteString(toUtf16BeBomBytes(altText)));
    }
    if (extraDict) {
      for (const [k, v] of Object.entries(extraDict)) elem.put(k, v);
    }
    return { elem, ref: doc.addObject(elem) };
  };
  // 사람이 고친 글. 페이지의 글자는 두고 스크린 리더가 읽을 글만 바꾼다
  const actualTextEntry = (text) => (text ? { ActualText: doc.newByteString(toUtf16BeBomBytes(text)) } : {});

  // 쪽의 이름표 번호마다 주인을 적는다. 번호가 여럿이면 여러 번 적는다
  const own = (pageMcidArr, mcid, ref) => [mcid].flat().forEach(() => pageMcidArr.push(ref));

  return {
    addElem(role, pageObj, mcid, pageMcidArr, altText = '', headingInfo = null, actualText = '') {
      const { ref } = makeStructElem(role, docElemRef, pageObj, mcid, altText, actualTextEntry(actualText));
      allKids.push(ref);
      own(pageMcidArr, mcid, ref);
      if (headingInfo && isHeadingRole(role)) {
        outlineEntries.push({
          title: headingInfo.title,
          pageObj,
          yPdf: headingInfo.yPdf || 780,
        });
      }
    },
    addLinkAnnot(pageObj, annotRef, altText) {
      const spKey = nextStructParentKey++;
      const label = (altText || '하이퍼링크').trim();
      annotRef.put('StructParent', doc.newInteger(spKey));
      const contents = annotRef.get('Contents');
      if (!contents.isString() || !contents.asString()) {
        annotRef.put('Contents', doc.newByteString(toUtf16BeBomBytes(label)));
      }
      const objr = doc.newDictionary();
      objr.put('Type', doc.newName('OBJR'));
      objr.put('Obj', annotRef);
      objr.put('Pg', pageObj);
      const { ref: linkRef } = makeStructElem('Link', docElemRef, pageObj, null, label, { K: objr });
      allKids.push(linkRef);
      annotParentEntries.push({ key: spKey, ref: linkRef });
    },
    addTable(pageObj, tableRowsSpec, pageMcidArr, captionSpec = null) {
      // Build ISO 14289-1 compliant <Table> -> optional <Caption> + <TR> -> <TH /Scope /Column> | <TD>
      const tableKids = doc.newArray();
      const tableElem = doc.newDictionary();
      tableElem.put('Type', doc.newName('StructElem'));
      tableElem.put('S', doc.newName('Table'));
      tableElem.put('P', docElemRef);
      tableElem.put('Pg', pageObj);
      const tableRef = doc.addObject(tableElem);

      if (captionSpec && captionSpec.mcid !== undefined) {
        const { ref: capRef } = makeStructElem('Caption', tableRef, pageObj, captionSpec.mcid);
        tableKids.push(capRef);
        pageMcidArr.push(capRef);
      }

      const maxCols = Math.max(1, ...tableRowsSpec.map((r) => r.cells.length));

      for (const rowSpec of tableRowsSpec) {
        const trKids = doc.newArray();
        const trElem = doc.newDictionary();
        trElem.put('Type', doc.newName('StructElem'));
        trElem.put('S', doc.newName('TR'));
        trElem.put('P', tableRef);
        trElem.put('Pg', pageObj);
        const trRef = doc.addObject(trElem);

        const colSpanLast = maxCols - rowSpec.cells.length + 1;
        rowSpec.cells.forEach((cellSpec, ci) => {
          const isLast = ci === rowSpec.cells.length - 1;
          let extra = null;
          if (cellSpec.isHeader || (isLast && colSpanLast > 1)) {
            const attr = doc.newDictionary();
            attr.put('O', doc.newName('Table'));
            if (cellSpec.isHeader) attr.put('Scope', doc.newName('Column'));
            if (isLast && colSpanLast > 1) attr.put('ColSpan', doc.newInteger(colSpanLast));
            extra = { A: attr };
          }
          const cellRole = cellSpec.isHeader ? 'TH' : 'TD';
          extra = { ...extra, ...actualTextEntry(cellSpec.actualText) };
          const { ref: cellRef } = makeStructElem(cellRole, trRef, pageObj, cellSpec.mcid, '', extra);
          trKids.push(cellRef);
          own(pageMcidArr, cellSpec.mcid, cellRef);
        });
        trElem.put('K', trKids);
        tableKids.push(trRef);
      }

      tableElem.put('K', tableKids);
      allKids.push(tableRef);
    },
    finishPage(pageObj, pIdx, streamText, pageMcidArr) {
      const streamRef = doc.addStream(encodeLatin1(streamText), doc.newDictionary());
      pageObj.put('Contents', streamRef);
      pageObj.put('StructParents', doc.newInteger(pIdx));
      pageObj.put('Tabs', doc.newName('S'));
      ptNums.push(doc.newInteger(pIdx));
      ptNums.push(pageMcidArr);
    },
    finalize(numPages, title, lang = 'ko-KR') {
      docElemDict.put('Type', doc.newName('StructElem'));
      docElemDict.put('S', doc.newName('Document'));
      docElemDict.put('P', structRootRef);
      docElemDict.put('K', allKids);
      for (const ent of annotParentEntries) {
        ptNums.push(doc.newInteger(ent.key));
        ptNums.push(ent.ref);
      }
      parentTreeDict.put('Nums', ptNums);
      structRootDict.put('Type', doc.newName('StructTreeRoot'));
      structRootDict.put('K', docElemRef);
      structRootDict.put('ParentTree', parentTreeRef);
      structRootDict.put('ParentTreeNextKey', doc.newInteger(nextStructParentKey));

      const root = doc.getTrailer().get('Root');
      const markInfo = doc.newDictionary();
      markInfo.put('Marked', doc.newBoolean(true));
      root.put('MarkInfo', markInfo);
      root.put('StructTreeRoot', structRootRef);
      root.put('Lang', doc.newString(lang || 'ko-KR'));

      const vp = doc.newDictionary();
      vp.put('DisplayDocTitle', doc.newBoolean(true));
      root.put('ViewerPreferences', vp);

      // Build ISO 32000-1 /Outlines (Bookmarks) from H1-H3 headings for instant screen-reader navigation
      if (outlineEntries.length > 0) {
        const outlinesRoot = doc.newDictionary();
        outlinesRoot.put('Type', doc.newName('Outlines'));
        outlinesRoot.put('Count', doc.newInteger(outlineEntries.length));
        const outlinesRootRef = doc.addObject(outlinesRoot);

        const itemDicts = [];
        const itemRefs = [];
        for (const entry of outlineEntries) {
          const item = doc.newDictionary();
          item.put('Title', doc.newByteString(toUtf16BeBomBytes(entry.title.slice(0, 80))));
          item.put('Parent', outlinesRootRef);
          const dest = doc.newArray();
          dest.push(entry.pageObj);
          dest.push(doc.newName('XYZ'));
          dest.push(doc.newInteger(0));
          dest.push(doc.newInteger(Math.round(entry.yPdf)));
          dest.push(doc.newInteger(0));
          item.put('Dest', dest);
          itemDicts.push(item);
          itemRefs.push(doc.addObject(item));
        }
        for (let i = 0; i < itemDicts.length; i++) {
          if (i > 0) itemDicts[i].put('Prev', itemRefs[i - 1]);
          if (i < itemDicts.length - 1) itemDicts[i].put('Next', itemRefs[i + 1]);
        }
        outlinesRoot.put('First', itemRefs[0]);
        outlinesRoot.put('Last', itemRefs[itemRefs.length - 1]);
        root.put('Outlines', outlinesRootRef);
      }

      const xmpDict = doc.newDictionary();
      xmpDict.put('Type', doc.newName('Metadata'));
      xmpDict.put('Subtype', doc.newName('XML'));
      const xmpRef = doc.addRawStream(new TextEncoder().encode(buildPdfUa1Xmp(title)), xmpDict);
      root.put('Metadata', xmpRef);
    },
  };
}

const RE_BFRANGE_ENTRY = /^<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>$/;

/**
 * Expand /ToUnicode CMap `bfrange` entries crossing 0xFF into exact `bfchar` entries
 * inside MuPDF WASM so veraPDF 1.30 emits ZERO CMapParser warnings on Path B CJK PDFs.
 */
function normalizeToUnicodeCmapsWasm(doc) {
  const n = doc.countObjects();
  for (let i = 1; i < n; i++) {
    let obj;
    try {
      obj = doc.newIndirect(i, 0);
    } catch {
      continue;
    }
    if (!obj || !obj.isDictionary()) continue;
    const toUni = obj.get('ToUnicode');
    if (!toUni || !toUni.isStream()) continue;

    const buf = toUni.readStream();
    let text = '';
    try {
      text = decodeLatin1(buf.asUint8Array());
    } finally {
      buf.destroy();
    }
    if (!text.includes('beginbfrange') || !text.includes('begincmap')) continue;

    const lines = text.split(/\r?\n/);
    const outLines = [];
    let idx = 0;
    let changed = false;

    while (idx < lines.length) {
      if (!lines[idx].trim().endsWith('beginbfrange')) {
        outLines.push(lines[idx++]);
        continue;
      }
      changed = true;
      idx++;
      const entries = [];
      while (idx < lines.length && lines[idx].trim() !== 'endbfrange') {
        const m = RE_BFRANGE_ENTRY.exec(lines[idx].trim());
        if (m) {
          const [, sHex, eHex, uHex] = m;
          const sVal = parseInt(sHex, 16);
          const eVal = parseInt(eHex, 16);
          const uVal = parseInt(uHex, 16);
          for (let off = 0; off <= eVal - sVal; off++) {
            entries.push(
              `<${(sVal + off).toString(16).toUpperCase().padStart(sHex.length, '0')}> ` +
              `<${(uVal + off).toString(16).toUpperCase().padStart(uHex.length, '0')}>`
            );
          }
        }
        idx++;
      }
      for (let k = 0; k < entries.length; k += 100) {
        const chunk = entries.slice(k, k + 100);
        outLines.push(`${chunk.length} beginbfchar`, ...chunk, 'endbfchar');
      }
      idx++;
    }

    if (changed) {
      const cleanStream = doc.addStream(encodeLatin1(outLines.join('\n') + '\n'), doc.newDictionary());
      obj.put('ToUnicode', cleanStream);
    }
  }
}

/**
 * 글자표(ToUnicode)를 한 글자에 한 줄씩 풀어 쓴다.
 * 한글이 만든 묶음 표기는 읽는 프로그램에 따라 다른 글자로 풀리기도 하고, 빈칸의 번호가 0이기도 하다.
 */
function spellOutCmaps(pageObj, doc) {
  const next = (hex, n) => hex.slice(0, -4) + (parseInt(hex.slice(-4), 16) + n).toString(16).toUpperCase().padStart(4, '0');
  const space = (hex) => (/^0+$/.test(hex) ? '0020' : hex);
  pageObj.getInheritable('Resources').get('Font').forEach((font) => {
    if (!font.get('ToUnicode').isStream()) return;
    const buf = font.get('ToUnicode').readStream();
    let text;
    try {
      text = decodeLatin1(buf.asUint8Array());
    } finally {
      buf.destroy();
    }
    const fixed = text
      .replace(/\d+\s+beginbfrange([\s\S]*?)endbfrange/g, (all, body) => {
        const chars = [];
        for (const [, from, to, list, first] of body.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:\[([^\]]*)\]|<([0-9A-Fa-f]+)>)/g)) {
          const names = list?.match(/[0-9A-Fa-f]+/g);
          for (let n = 0; n <= parseInt(to, 16) - parseInt(from, 16); n++) {
            const name = names ? names[n] : next(first.padStart(4, '0'), n);
            if (name) chars.push(`<${(parseInt(from, 16) + n).toString(16).toUpperCase().padStart(from.length, '0')}> <${name}>`);
          }
        }
        const parts = [];
        for (let k = 0; k < chars.length; k += 100) {
          const some = chars.slice(k, k + 100);
          parts.push(`${some.length} beginbfchar\n${some.join('\n')}\nendbfchar`);
        }
        return parts.join('\n');
      })
      .replace(/beginbfchar[\s\S]*?endbfchar/g, (part) => part.replace(/(<[0-9A-Fa-f]+>\s*)<([0-9A-Fa-f]+)>/g, (all, code, name) => `${code}<${space(name)}>`));
    if (fixed !== text) font.put('ToUnicode', doc.addStream(encodeLatin1(fixed), doc.newDictionary()));
  });
}

function saveDocBytes(doc) {
  const buf = doc.saveToBuffer('garbage=3,compress');
  try {
    return buf.asUint8Array().slice();
  } finally {
    buf.destroy();
  }
}

function extractPageLinkSpecs(srcPageObj) {
  const links = [];
  try {
    const annots = srcPageObj.get('Annots');
    if (!annots || !annots.isArray()) return links;
    const len = annots.length;
    for (let i = 0; i < len; i++) {
      const a = annots.get(i);
      if (!a || !a.isDictionary()) continue;
      if (a.get('Subtype')?.asName?.() !== 'Link') continue;
      const rectObj = a.get('Rect');
      if (!rectObj || !rectObj.isArray() || rectObj.length < 4) continue;
      const rect = [0, 1, 2, 3].map((k) => rectObj.get(k)?.asFloat?.() ?? 0);
      const action = a.get('A');
      const uri = action?.isDictionary?.() ? action.get('URI')?.asString?.() || '' : '';
      const contents = a.get('Contents')?.asString?.() || '';
      links.push({ annotRef: a, rect, uri, label: contents || (uri ? `링크: ${uri}` : '문서 내부 링크') });
    }
  } catch {
    // Ignore malformed Annots arrays
  }
  return links;
}

/**
 * Path B: Universal Dual-Layer CJK 3 Tr compiler in MuPDF WASM.
 */
function compileUniversalDualLayerWasm(srcDoc, analyses, title, lang = 'ko-KR') {
  const outDoc = new mupdf.PDFDocument();
  const hidden = createHiddenText(outDoc, analyses, lang);
  try {
    const numPages = srcDoc.countPages();
    const tree = createStructTreeBuilder(outDoc, numPages);

    for (let pIdx = 0; pIdx < numPages; pIdx++) {
      const srcPage = srcDoc.loadPage(pIdx);
      let pix = null;
      let img = null;
      try {
        const bounds = srcPage.getBounds();
        const pageW = bounds[2] - bounds[0];
        const pageH = bounds[3] - bounds[1];

        pix = srcPage.toPixmap(mupdf.Matrix.scale(2, 2), mupdf.ColorSpace.DeviceRGB, false, true);
        img = new mupdf.Image(pix.asPNG());
        const imgRef = outDoc.addImage(img);

        const res = outDoc.newDictionary();
        const xobj = outDoc.newDictionary();
        xobj.put('Im0', imgRef);
        res.put('XObject', xobj);
        const fdict = outDoc.newDictionary();
        for (const [name, ref] of Object.entries(hidden.fonts)) fdict.put(name, ref);
        res.put('Font', fdict);

        const pageObj = outDoc.addPage([0, 0, pageW, pageH], 0, res, '');
        outDoc.insertPage(-1, pageObj);

        const lines = analyses?.[pIdx]?.cleanLogical || [];
        const parts = [
          '/Artifact BMC',
          `q ${pageW.toFixed(2)} 0 0 ${pageH.toFixed(2)} 0 0 cm /Im0 Do Q`,
          'EMC',
        ];
        const pageMcidArr = outDoc.newArray();
        let mcid = 0;
        let lastH = 0;
        let pendingTableRows = [];
        let pendingTableCaption = null;

        const flushPendingTable = () => {
          if (pendingTableRows.length > 0) {
            tree.addTable(pageObj, pendingTableRows, pageMcidArr, pendingTableCaption);
            pendingTableRows = [];
            pendingTableCaption = null;
          }
        };

        const activeLines = lines.filter((l) => l.role !== 'Artifact');
        for (let li = 0; li < activeLines.length; li++) {
          const line = activeLines[li];

          // Real ISO 14289-1 <Table> -> optional <Caption> + <TR> -> <TH Scope=Column> / <TD>
          if (isTableNode(line)) {
            const xBase = Math.max(4, Math.min(pageW - 20, line.x || 28));
            const y = Math.max(4, Math.min(pageH - 8, line.yPdf || pageH - 24));
            const sz = Math.max(6, Math.min(14, line.fontSize || 8.5));
            const cellStep = Math.max(30, (pageW - xBase - 24) / line.cells.length);
            const rowCellsSpec = [];

            line.cells.forEach((cellTxt, ci) => {
              const cleanCell = (line.readCells?.[ci]?.trim() || cellTxt || '').trim();
              if (!cleanCell) return;
              const isHeader = Boolean(line.isHeaderRow);
              const tag = isHeader ? 'TH' : 'TD';
              const cx = Math.min(pageW - 10, xBase + ci * cellStep);
              parts.push(`/${tag} << /MCID ${mcid} >> BDC`);
              parts.push(hidden.show(cleanCell, cx, y, sz, Math.min(cellStep - 2, pageW - cx - 2)));
              parts.push('EMC');
              rowCellsSpec.push({ mcid, isHeader });
              mcid++;
            });

            if (rowCellsSpec.length > 0) pendingTableRows.push({ cells: rowCellsSpec });
            continue;
          }

          flushPendingTable();

          // If a short non-Figure line immediately precedes a Table, tag it as <Caption> inside <Table>
          const nextLine = activeLines[li + 1];
          const isTableCaption =
            line.role === 'P' && // 제목은 제목으로 남겨야 제목 이동으로 찾을 수 있다
            nextLine &&
            isTableNode(nextLine) &&
            readText(line).trim().length > 0 &&
            readText(line).trim().length <= 60;

          if (isTableCaption) {
            const capTxt = readText(line).trim();
            const x = Math.max(4, Math.min(pageW - 10, line.x || 28));
            const y = Math.max(4, Math.min(pageH - 8, line.yPdf || pageH - 24));
            const sz = Math.max(6, Math.min(18, line.fontSize || 9.5));
            parts.push(`/Caption << /MCID ${mcid} >> BDC`);
            parts.push(hidden.show(capTxt, x, y, sz, pageW - x - 2));
            parts.push('EMC');
            pendingTableCaption = { mcid };
            mcid++;
            continue;
          }

          const isFigure = line.role === 'Figure';
          const txt = (isFigure ? figureAlt(line, lang) : readText(line) || '').trim();
          if (!txt) continue;

          let role = line.role || 'P';
          if (isHeadingRole(role)) {
            const lvl = Number(role[1]);
            if (lastH === 0 && lvl > 1) role = 'H1';
            else if (lvl > lastH + 1) role = `H${lastH + 1}`;
            lastH = Number(role[1]);
          }

          const x = Math.max(4, Math.min(pageW - 10, line.x || 28));
          const y = Math.max(4, Math.min(pageH - 8, line.yPdf || pageH - 24));
          const sz = Math.max(6, Math.min(20, line.fontSize || 9));
          parts.push(`/${role} << /MCID ${mcid} >> BDC`);
          parts.push(hidden.show(txt, x, y, sz, Math.min(line.width || Infinity, pageW - x - 2)));
          parts.push('EMC');
          tree.addElem(
            role,
            pageObj,
            mcid,
            pageMcidArr,
            isFigure ? txt : '',
            role.startsWith('H') ? { title: txt, yPdf: y } : null
          );
          mcid++;
        }
        flushPendingTable();

        // Preserve URI hyperlinks from source page with PDF/UA-1 <Link> + /OBJR + /Contents
        const srcLinks = extractPageLinkSpecs(srcPage.getObject()).filter((l) => l.uri);
        if (srcLinks.length > 0) {
          const outAnnots = outDoc.newArray();
          for (const lk of srcLinks) {
            const aDict = outDoc.newDictionary();
            aDict.put('Type', outDoc.newName('Annot'));
            aDict.put('Subtype', outDoc.newName('Link'));
            const rArr = outDoc.newArray();
            lk.rect.forEach((v) => rArr.push(outDoc.newReal(v)));
            aDict.put('Rect', rArr);
            const bArr = outDoc.newArray();
            bArr.push(outDoc.newInteger(0), outDoc.newInteger(0), outDoc.newInteger(0));
            aDict.put('Border', bArr);
            const act = outDoc.newDictionary();
            act.put('S', outDoc.newName('URI'));
            act.put('URI', outDoc.newString(lk.uri));
            aDict.put('A', act);
            const aRef = outDoc.addObject(aDict);
            outAnnots.push(aRef);
            tree.addLinkAnnot(pageObj, aRef, lk.label);
          }
          pageObj.put('Annots', outAnnots);
        }

        tree.finishPage(pageObj, pIdx, parts.join('\n') + '\n', pageMcidArr);
      } finally {
        img?.destroy();
        pix?.destroy();
        srcPage.destroy();
      }
    }

    tree.finalize(numPages, title, lang);
    normalizeToUnicodeCmapsWasm(outDoc);
    return { bytes: saveDocBytes(outDoc), mode: 'dual-layer-cjk' };
  } finally {
    hidden.destroy();
    outDoc.destroy();
  }
}

const changedText = (next, original) => (next?.trim() && next.trim() !== original.trim() ? next.trim() : '');

// 다른 쪽과 함께 쓰는 자원을 건드리지 않도록 이 쪽의 사본에 글꼴을 더한다
function addPageFonts(doc, pageObj, refs) {
  const copy = (src) => {
    const out = doc.newDictionary();
    if (src?.isDictionary?.()) src.forEach((value, key) => out.put(key, value));
    return out;
  };
  const resources = copy(pageObj.getInheritable('Resources'));
  const fonts = copy(resources.get('Font'));
  for (const [name, ref] of Object.entries(refs)) fonts.put(name, ref);
  resources.put('Font', fonts);
  pageObj.put('Resources', resources);
}

const cellPlace = (node, ci) => ({ ...node.cellBoxes[ci][0], fontSize: node.fontSize });

// 비어 있는 설명을 그럴듯하게 채우지 않는다. 듣는 사람이 설명이 없다는 사실을 알 수 있게 한다.
const NO_ALT = { ko: '설명이 없는 이미지', ja: '説明のない画像', es: 'Imagen sin descripción', en: 'Image without a description' };
const figureAlt = (node, lang) => (node.alt || '').trim() || NO_ALT[lang.slice(0, 2)] || NO_ALT.en;

const isCjk = (ch) => /[\u2e80-\ud7ff\uf900-\ufaff\uff00-\uffef]/.test(ch);

/**
 * 보이지 않는 읽기용 글자. 한중일 글자는 CJK 글꼴로, 그 밖의 글자(악센트, 키릴 등)는 라틴 글꼴로 쓴다.
 */
function createHiddenText(doc, analyses, lang) {
  // 그림은 설명만 쓴다. 화면에 보이는 그림 이름까지 세면 영어 문서도 한글 글꼴로 쓰게 된다
  const all = analyses.flatMap((a) => a.cleanLogical.map((n) => (n.role === 'Figure' ? figureAlt(n, lang) : readText(n)))).join('');
  const script = /[가-힣]/.test(all) ? 'ko' : /[\u3040-\u30ff]/.test(all) ? 'ja' : lang.startsWith('ja') ? 'ja' : /^zh-(TW|HK|Hant)/.test(lang) ? 'zh-Hant' : 'zh-Hans';
  const cjk = [...all].some(isCjk) ? new mupdf.Font(script) : null;
  const latin = !cjk || /[\u0080-\u2e7f]/.test(all) ? new mupdf.Font('Helvetica') : null;
  const fonts = {};
  if (cjk) fonts.FReadCjk = doc.addCJKFont(cjk, script, 0, false);
  if (latin) fonts.FReadLatin = doc.addFont(latin);
  const glyphs = (run) =>
    [...run].map((ch) => latin.encodeCharacter(ch.codePointAt(0))).filter((g) => g > 0)
      .map((g) => g.toString(16).padStart(4, '0')).join('');

  return {
    fonts,
    // room: 원래 글이 차지한 폭. 넘치면 좁혀 쓴다. 종이 밖으로 나간 글자는 읽히지 않는다
    show(text, x, y, size, room) {
      // 같은 글꼴로 쓸 수 있는 글자끼리 묶는다. ASCII는 앞 글자의 글꼴을 따른다
      const runs = [];
      for (const ch of text) {
        const ascii = ch < '\u0080';
        const prev = runs[runs.length - 1];
        const useLatin = !cjk || (ascii ? Boolean(prev?.latin) : !isCjk(ch) && latin?.encodeCharacter(ch.codePointAt(0)) > 0);
        if (prev && prev.latin === useLatin) prev.text += ch;
        else runs.push({ latin: useLatin, text: ch });
      }
      const ops = runs.map((r) =>
        r.latin ? `/FReadLatin ${size.toFixed(1)} Tf <${glyphs(r.text)}> Tj` : `/FReadCjk ${size.toFixed(1)} Tf <${toUtf16BeHex(r.text)}> Tj`
      );
      // 한중일 글꼴은 영문자도 한 글자 폭으로 적힌다
      const natural = size * runs.reduce((sum, r) => sum + (r.latin
        ? [...r.text].reduce((w, ch) => w + latin.advanceGlyph(latin.encodeCharacter(ch.codePointAt(0))), 0)
        : r.text.length), 0);
      const squeeze = natural > room ? `${Math.max(1, (room / natural) * 100).toFixed(2)} Tz ` : '';
      return `q BT 3 Tr ${squeeze}1 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)} Tm ${ops.join(' ')} ET Q`;
    },
    destroy() {
      cjk?.destroy();
      latin?.destroy();
    },
  };
}

/**
 * 읽기 순서의 각 줄(표는 각 칸)에 원본 글자 블록을 잇는다.
 * 읽어야 할 글자를 하나라도 잇지 못하면 null.
 */
function planPage({ prefix, blocks }, analysis) {
  if (RE_SHOWS_TEXT.test(prefix)) return null;
  const free = [];
  for (const raw of blocks) {
    if (!RE_SHOWS_TEXT.test(raw)) continue;
    const m = RE_TM.exec(raw);
    if (!m) return null;
    // 한 블록에 글자 위치가 여럿이면 나눠 담을 수 없다
    if (raw.match(/\bTm\b/g).length > 1) return null;
    free.push({ raw, x: parseFloat(m[5]), y: parseFloat(m[6]) });
  }
  const plan = linkText(free, analysis);
  return plan && { prefix, drawing: blocks.filter((b) => !RE_SHOWS_TEXT.test(b)), ...plan };
}

// 글자 조각들을 읽기 순서에 잇는다. 읽을 글자가 하나라도 남으면 null
function linkText(free, analysis) {
  const covers = (box, b) =>
    Math.abs(b.y - box.yPdf) <= 2.6 && b.x >= box.x - 1.5 && b.x <= box.x + box.width + 0.5;
  const take = (boxes) => {
    const got = free.filter((b) => !b.used && boxes.some((box) => covers(box, b)));
    got.forEach((b) => { b.used = true; });
    return got.sort((p, q) => p.x - q.x);
  };

  const steps = [];
  for (const node of analysis.cleanLogical) {
    if (node.isDetectedImage || node.added || node.ocr) {
      // 페이지에 원본 글자가 없는 줄. 표는 칸 수만큼 빈 자리를 둔다
      steps.push({ node, groups: node.ocr && isTableNode(node) ? node.cells.map(() => []) : [] });
      continue;
    }
    const cellBoxes = node.cellBoxes || [node.items || [node]];
    const groups = cellBoxes.map(take);
    if (groups.some((g) => !g.length)) return null;
    steps.push({ node, groups });
  }
  const leftovers = free.filter((b) => !b.used);
  // 남은 블록이 공백뿐이면 장식으로 두지만, 글자가 있으면 잃어버린 것이다
  if (leftovers.some((b) => analysis.classified.some((it) => covers(it, b)))) return null;
  return { steps, leftovers };
}

// 글꼴이 파일 안에 있고 글자표도 있어야 그대로 두어도 어디서나 읽힌다. 넣어 줄 수 있는 기본 글꼴도 된다
function hasReadableFonts(pageObj, names) {
  const fonts = pageObj.getInheritable('Resources')?.get('Font');
  if (!fonts?.isDictionary?.()) return false;
  return [...names].every((name) => {
    const font = fonts.get(name || '');
    if (!font.isDictionary()) return false;
    const type = font.get('Subtype').asName();
    const about = (type === 'Type0' ? font.get('DescendantFonts').get(0) : font).get('FontDescriptor');
    // Type3은 글자 모양을 글꼴 자신이 품고 있다
    const embedded = type === 'Type3' || (about.isDictionary() && ['FontFile', 'FontFile2', 'FontFile3'].some((k) => !about.get(k).isNull()));
    return embedded ? font.get('ToUnicode').isStream() : Boolean(embeddableAs(font));
  });
}

// 겹친 선과 글자의 차이는 배율에 따라 숨기도 하므로 여러 배율로 본다
const CHECK_SCALES = [1, 1.5, 2];

// 쪽을 그린다. content를 주면 쪽의 내용을 바꿔 그려 본다
const drawPage = (bytes, pageIndex, content = null) =>
  withMupdfPage(bytes, pageIndex, (page, doc) => {
    let target = page;
    if (content !== null) {
      page.getObject().put('Contents', doc.addStream(encodeLatin1(content), doc.newDictionary()));
      target = doc.loadPage(pageIndex);
    }
    try {
      return CHECK_SCALES.map((scale) => {
        const pix = target.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false, true);
        try {
          return pix.getPixels().slice();
        } finally {
          pix.destroy();
        }
      });
    } finally {
      if (target !== page) target.destroy();
    }
  });

// 그리는 순서가 바뀌면 반올림 때문에 색이 255분의 1만큼 달라질 수 있다. 그보다 크면 다른 것으로 본다
const looksSame = (a, b, tolerance = 1) =>
  a.every((pixels, n) => pixels.length === b[n].length && pixels.every((v, i) => Math.abs(v - b[n][i]) <= tolerance));

// 화면의 지문. 긴 문서에서 쪽마다 화면을 쥐고 있지 않도록 이것만 남긴다
function fingerprint(looks) {
  let a = 0x811c9dc5;
  let b = 0x1000193;
  for (const pixels of looks) {
    for (const v of pixels) {
      a = Math.imul(a ^ v, 0x01000193);
      b = Math.imul(b ^ v, 0x5bd1e995) + 1;
    }
  }
  return `${looks.map((p) => p.length)}:${a >>> 0}:${b >>> 0}`;
}

/**
 * planPage로 잇지 못한 쪽을 글자 조각 단위로 풀어 다시 잇는다.
 * 읽는 순서로 옮겨도 그대로 보이면 옮기고, 아니면 원본 명령은 그대로 두고 이름표만 끼운다(inPlace).
 */
function planPageByRuns(bytes, pageIndex, page, analysis) {
  const pageObj = page.getObject();
  const objects = pageObj.getInheritable('Resources').get('XObject');
  const split = splitTextRuns(readPageContentsLatin1(pageObj), {
    isForm: (name) => !objects.isDictionary() || objects.get(name).get('Subtype').asName() !== 'Image',
  });
  if (!split || !hasReadableFonts(pageObj, new Set(split.runs.flatMap((r) => [...r.fonts])))) return null;
  const plan = linkText(split.runs, analysis);
  if (!plan) return null;

  // 읽지 않고 남긴 조각에 글자가 없는지를 분석 결과가 아니라 MuPDF가 읽은 글자로 확인한다
  const letters = [];
  const st = page.toStructuredText('preserve-whitespace');
  try {
    const [x0, , , y1] = page.getBounds();
    st.walk({ onChar: (c, [x, y]) => { letters.push({ c, x: x + x0, y: y1 - y }); } });
  } finally {
    st.destroy();
  }
  const unread = plan.leftovers.map((b) => ({ b, found: letters.filter((l) => Math.abs(l.x - b.x) < 0.5 && Math.abs(l.y - b.y) < 0.5 && l.c.trim()) }))
    .filter(({ found }) => found.length);
  if (unread.some(({ found }) => found.some((l) => l.c !== '\ufffd'))) return null;

  // 파일의 글자를 이어 읽은 것이 편집 화면에 보인 글과 다르면(대개 띄어쓰기) 보인 글을 읽게 한다
  const textOf = (b) => {
    const sameLine = split.runs.filter((r) => Math.abs(r.y - b.y) < 0.5 && r.x > b.x + 0.01).map((r) => r.x);
    const end = Math.min(Infinity, ...sameLine);
    return letters.filter((l) => Math.abs(l.y - b.y) < 0.5 && l.x >= b.x - 0.01 && l.x < end - 0.01)
      .sort((p, q) => p.x - q.x).map((l) => l.c).join('');
  };
  const plain = (s) => normalizeHwpMathPua(s).normalize('NFKC').replace(/[\s\0\ufffd]+/g, ' ').trim();
  for (const step of plan.steps) {
    const shown = step.node.cells || [step.node.str];
    step.spell = step.groups.map((g, i) => (g.length && plain(g.map(textOf).join('')) !== plain(shown[i] || '') ? shown[i] : ''));
  }

  const original = drawPage(bytes, pageIndex);
  if (unread.length) {
    // 글자표에 없는 글자는 지워도 그대로 보일 때만, 곧 빈칸일 때만 넘어간다
    const blank = new Set(unread.map(({ b }) => b.index));
    if (!looksSame(original, drawPage(bytes, pageIndex, split.tagInPlace((i) => (blank.has(i) ? null : ''))), 0)) return null;
  }
  const moved = [split.rest, ...plan.steps.flatMap((s) => s.groups.flat()).map((b) => b.raw), ...plan.leftovers.map((b) => b.raw)];
  const movedLook = drawPage(bytes, pageIndex, moved.join('\n'));
  const canMove = looksSame(original, movedLook);
  return { prefix: '', drawing: [split.rest], ...plan, fonts: new Set(split.runs.flatMap((r) => [...r.fonts])), inPlace: canMove ? null : split.tagInPlace, look: fingerprint(canMove ? movedLook : original) };
}

/**
 * Compile ANY PDF using MuPDF WASM:
 *  - Clean prose PDFs -> Pure vector stream reorder (0px, ~55KB, veraPDF UA-1 PASS)
 *  - Complex tables/forms, annotations, or Td/Form XObject PDFs -> Universal Dual-Layer CJK 3 Tr
 */
export function compileWithMupdfWasm(origBytes, options = {}) {
  const doc = mupdf.PDFDocument.openDocument(origBytes, 'application/pdf');
  let hidden = null;
  try {
    const numPages = doc.countPages();
    const title = options.title || 'Dual-Layer PDF';
    const lang = options.lang || 'ko-KR';
    const { analyses } = options;

    // 모든 쪽의 글자를 원본 그대로 태그에 이을 수 있을 때만 Path A로 간다.
    // 하나라도 잇지 못하면 읽히지 않는 글자가 생기므로 Path B로 넘긴다.
    const plans = [];
    for (let pIdx = 0; pIdx < numPages; pIdx++) {
      const a = analyses[pIdx];
      const page = doc.loadPage(pIdx);
      try {
        const plan =
          a && !a.classified?.some((it) => it.fromAnnotation)
            ? planPage(splitTopLevelQBlocks(readPageContentsLatin1(page.getObject())), a) || planPageByRuns(origBytes, pIdx, page, a)
            : null;
        if (!plan) return compileUniversalDualLayerWasm(doc, analyses, title, lang);
        plans.push(plan);
      } finally {
        page.destroy();
      }
    }

    // Path A: Pure vector stream reordering + PDF/UA-1
    const tree = createStructTreeBuilder(doc, numPages);
    const invisibleText = (text, node, pageObj) => {
      hidden ||= createHiddenText(doc, analyses, lang);
      addPageFonts(doc, pageObj, hidden.fonts);
      return hidden.show(text, node.x, node.yPdf, Math.max(6, Math.min(14, node.fontSize || 10)), Math.min(node.width || Infinity, pageObj.getInheritable('MediaBox').get(2).asNumber() - node.x - 2));
    };
    for (let pIdx = 0; pIdx < numPages; pIdx++) {
      const page = doc.loadPage(pIdx);
      try {
        const pageObj = page.getObject();
        const { prefix, drawing, steps, leftovers, inPlace } = plans[pIdx];
        const cleanPrefix = prefix.replace(RE_F1_PREFIX, '').trim();

        const pageMcidArr = doc.newArray();
        // q 앞에 바로 그린 배경이나 선도 있으므로 앞부분까지 장식으로 감싼다
        const parts = [];
        if (!inPlace) {
          parts.push('/Artifact BMC');
          if (cleanPrefix) parts.push(cleanPrefix);
          parts.push(...drawing, 'EMC');
        }
        const tags = new Map(); // inPlace일 때 글자 조각 번호마다 끼울 이름표

        let mcid = 0;
        let lastH = 0;

        const normalizeRole = (rawRole) => {
          if (isHeadingRole(rawRole)) {
            const lvl = Number(rawRole[1]);
            if (lastH === 0 && lvl > 1) {
              lastH = 1;
              return 'H1';
            }
            if (lvl > lastH + 1) {
              lastH += 1;
              return `H${lastH}`;
            }
            lastH = lvl;
            return rawRole;
          }
          return rawRole === 'Figure' ? 'Figure' : 'P';
        };

        const artifacts = [...leftovers];
        // pieces: 원본의 글자 조각, 또는 새로 써넣을 내용(문자열)
        const mark = (role, pieces) => {
          const open = () => `/${role} << /MCID ${mcid++} >> BDC`;
          if (inPlace && pieces.length && typeof pieces[0] !== 'string') {
            const first = mcid;
            for (const b of pieces) tags.set(b.index, Array.from({ length: b.pieces }, open));
            return Array.from({ length: mcid - first }, (_, n) => first + n);
          }
          parts.push(open(), ...pieces.map((b) => b.raw ?? b), 'EMC');
          return mcid - 1;
        };
        let tableRows = [];
        const flushTable = () => {
          if (tableRows.length) tree.addTable(pageObj, tableRows, pageMcidArr);
          tableRows = [];
        };

        for (const { node, groups, spell = [] } of steps) {
          if (node.role === 'Artifact') {
            artifacts.push(...groups.flat());
            continue;
          }
          if (isTableNode(node)) {
            const isHeader = Boolean(node.isHeaderRow);
            tableRows.push({
              cells: groups.map((raws, ci) => ({
                mcid: mark(isHeader ? 'TH' : 'TD', node.ocr ? [invisibleText(node.readCells?.[ci] || node.cells[ci], cellPlace(node, ci), pageObj)] : raws),
                isHeader,
                actualText: node.ocr ? '' : changedText(node.readCells?.[ci], node.cells[ci]) || spell[ci],
              })),
            });
            continue;
          }
          flushTable();
          // 추가한 줄은 보이지 않는 글자로 넣는다. 비어 있으면 넣지 않는다
          const isFigure = node.role === 'Figure';
          const typed = node.added || node.ocr;
          const addedText = typed && !isFigure ? readText(node).trim() : '';
          if (typed && !isFigure && !addedText) continue;
          const role = normalizeRole(node.role || 'P');
          const id = mark(role, addedText ? [invisibleText(addedText, node, pageObj)] : groups.flat());
          tree.addElem(
            role,
            pageObj,
            id,
            pageMcidArr,
            role === 'Figure' ? figureAlt(node, lang) : '',
            role.startsWith('H') ? { title: readText(node) || role, yPdf: node.yPdf } : null,
            isFigure || typed ? '' : changedText(node.readAs, node.str) || spell[0]
          );
        }
        flushTable();
        if (inPlace) parts.unshift(inPlace((i) => tags.get(i)?.shift()));
        else for (const b of artifacts) parts.push('/Artifact << /Type /Pagination >> BDC', b.raw, 'EMC');

        // Tag existing page /Link annotations with PDF/UA-1 <Link> + /OBJR + /Contents
        for (const lk of extractPageLinkSpecs(pageObj)) {
          tree.addLinkAnnot(pageObj, lk.annotRef, lk.label);
        }

        tree.finishPage(pageObj, pIdx, parts.join('\n') + '\n', pageMcidArr);
      } finally {
        page.destroy();
      }
    }

    tree.finalize(numPages, title, lang);
    plans.forEach((p, n) => {
      const pageObj = doc.findPage(n);
      const used = p.fonts || new Set(p.steps.flatMap((s) => s.groups.flat()).concat(p.leftovers)
        .flatMap((b) => [...b.raw.matchAll(/\/(\S+)\s+[\d.]+\s+Tf/g)].map((m) => m[1])));
      for (const name of used) {
        const font = pageObj.getInheritable('Resources')?.get('Font').get(name);
        if (font?.isDictionary()) embedStandardFont(doc, font);
      }
      if (p.look) spellOutCmaps(pageObj, doc);
    });
    if (hidden) normalizeToUnicodeCmapsWasm(doc);
    const bytes = saveDocBytes(doc);
    // 새로 짠 쪽이 저장한 파일에서도 그대로 보이는지 마지막으로 확인한다. 다르면 쓰지 않는다
    if (plans.some((p, n) => p.look && p.look !== fingerprint(drawPage(bytes, n)))) {
      const fresh = mupdf.PDFDocument.openDocument(origBytes, 'application/pdf');
      try {
        return compileUniversalDualLayerWasm(fresh, analyses, title, lang);
      } finally {
        fresh.destroy();
      }
    }
    return { bytes, mode: 'pure-vector' };
  } finally {
    hidden?.destroy();
    doc.destroy();
  }
}

/**
 * pdf.js가 글자를 찾지 못한 쪽을 MuPDF로 다룬다. use에 쪽을 넘기고, 끝나면 메모리를 돌려준다.
 */
function withMupdfPage(bytes, pageIndex, use) {
  const doc = mupdf.PDFDocument.openDocument(bytes, 'application/pdf');
  let page = null;
  try {
    page = doc.loadPage(pageIndex);
    return use(page, doc);
  } finally {
    page?.destroy();
    doc.destroy();
  }
}

export const renderWithMupdf = (bytes, pageIndex, scale) =>
  withMupdfPage(bytes, pageIndex, (page) => {
    const pix = page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, true, true);
    try {
      return new ImageData(new Uint8ClampedArray(pix.getPixels()), pix.getWidth(), pix.getHeight());
    } finally {
      pix.destroy();
    }
  });

export const extractWithMupdf = (bytes, pageIndex) =>
  withMupdfPage(bytes, pageIndex, (page) => {
    const [x0, y0, x1, y1] = page.getBounds();
    const height = y1 - y0;
    const st = page.toStructuredText('preserve-whitespace');
    try {
      const lines = (JSON.parse(st.asJSON()).blocks || []).filter((b) => b.type === 'text').flatMap((b) => b.lines || []);
      const items = [];
      for (const line of lines) {
        const str = normalizeHwpMathPua((line.text || '').trim());
        if (!str) continue;
        const b = line.bbox || { x: 0, y: 0, w: 20, h: 10 };
        items.push({
          streamIndex: items.length,
          str,
          x: b.x,
          yPdf: height - (b.y + b.h),
          yTop: b.y,
          width: b.w,
          height: b.h,
          fontSize: line.font?.size || b.h || 10,
        });
      }
      return { width: x1 - x0, height, items };
    } finally {
      st.destroy();
    }
  });

export async function measureCanvasPixelDiff(origPdfJs, compiledBytes, pdfjsLib) {
  const cmpDoc = await openPdfJsDocument(pdfjsLib, compiledBytes);
  try {
    const scale = 1.5;
    const renderToData = async (page, w, h) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      // GPU로 그리면 같은 쪽도 그릴 때마다 조금씩 달라진다
      const ctx = c.getContext('2d', { alpha: false, willReadFrequently: true });
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      await page.render({ canvasContext: ctx, viewport: page.getViewport({ scale }) }).promise;
      return ctx.getImageData(0, 0, w, h).data;
    };

    // 긴 문서는 앞 10쪽만 견주고, 몇 쪽을 견줬는지 함께 돌려준다
    const pages = Math.min(origPdfJs.numPages, 10);
    let diffPx = 0;
    let significantPx = 0;
    let totalPx = 0;
    for (let n = 1; n <= pages; n++) {
      const [p1, p2] = await Promise.all([origPdfJs.getPage(n), cmpDoc.getPage(n)]);
      const vp = p1.getViewport({ scale });
      const w = Math.round(vp.width);
      const h = Math.round(vp.height);
      const [d1, d2] = await Promise.all([renderToData(p1, w, h), renderToData(p2, w, h)]);
      totalPx += w * h;
      for (let i = 0; i < d1.length; i += 4) {
        const delta = Math.max(
          Math.abs(d1[i] - d2[i]),
          Math.abs(d1[i + 1] - d2[i + 1]),
          Math.abs(d1[i + 2] - d2[i + 2])
        );
        if (delta > 0) diffPx++;
        if (delta > 12) significantPx++;
      }
    }
    return {
      pages,
      totalPx,
      diffPx,
      significantPx,
      matchPercent: (((totalPx - significantPx) / totalPx) * 100).toFixed(2),
    };
  } finally {
    await cmpDoc.destroy();
  }
}

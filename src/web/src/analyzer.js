/**
 * Universal Client-side PDF Layout & Table Analyzer (pdfjs-dist)
 *
 * Step 0 (CRITICAL for Korean government/accounting PDFs like 국세청 원천징수영수증):
 *   Assemble character-by-character `Tj` glyphs into horizontal words/cells FIRST
 *   using exact baseline & kerning gap thresholds (`gap <= 0.25 * fontSize` -> no space).
 *
 * Then automatically classifies each page into 3 archetypes:
 *  1. `prose-columns`    : 1/2/3-column resumes, reports, briefs (XY-Cut)
 *  2. `split-table-2col` : Dense left/right 2-column tax/financial tables (e.g. 원천징수영수증 p.2)
 *  3. `table-form`       : Full-width complex nested forms/tables (e.g. 원천징수영수증 p.1,3,4)
 */

const HF_TEXT_RE = /Page\s+\d+\s+of\s+\d+|Confidential|포트폴리오\s+\d{4}|INTERNAL EXECUTIVE|\(\d+쪽\s*중\s*제\d+쪽\)/i;
const PAGE_NUM_ONLY_RE = /^\s*\d+\s*\/\s*\d+\s*$/;
const NUM_RE = /^[-+]?[\d,]+(?:\.\d+)?%?$/;
const NUM_PUNCT_RE = /^[0-9,.\-/~:=*+()%]+$/;
const SINGLE_STACK_CHAR_RE = /^[가-힣ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]$/;
const UNIT_CHAR_RE = /^[년월일원명개%]$/;

const HWP_PUA_SYMBOLS = {
  0xE044: '(',
  0xE045: ')',
  0xE046: '-',
  0xE047: '=',
  0xE048: '+',
  0xE04F: ':',
  0xE052: ',',
  0xE053: '.',
  0xE066: '~',
  0xE06D: '/',
  0xE078: '{',
  0xE079: '{',
  0xE07A: '',
  0xE07B: '',
};

/**
 * Decode Hancom HWP Equation Font (HYhwpEQ) Private Use Area glyphs (U+E000..U+E0FF)
 * back into standard ASCII letters, digits, and math operators.
 */
export function normalizeHwpMathPua(str) {
  let changed = false;
  let out = '';
  for (let i = 0; i < str.length; i++) {
    const cp = str.charCodeAt(i);
    if (cp >= 0xE000 && cp <= 0xE019) {
      out += String.fromCharCode(65 + (cp - 0xE000)); // A-Z
      changed = true;
    } else if (cp >= 0xE033 && cp <= 0xE03C) {
      out += String.fromCharCode(48 + (cp - 0xE033)); // 0-9
      changed = true;
    } else if (cp >= 0xE0E5 && cp <= 0xE0FE) {
      out += String.fromCharCode(97 + (cp - 0xE0E5)); // a-z
      changed = true;
    } else if (HWP_PUA_SYMBOLS[cp] !== undefined) {
      out += HWP_PUA_SYMBOLS[cp];
      changed = true;
    } else {
      out += str[i];
    }
  }
  return changed ? out : str;
}

// Matches ONLY an incomplete comma-grouped number like "1,135,1" or "255,15" (1 or 2 digits after last comma)
const INCOMPLETE_NUM_RE = /^[-+]?\d{1,3}(?:,\d{3})*,(\d{1,2})$/;

/**
 * Shared pdf.js document opener with absolute Korean CMap & standard font URLs.
 */
export function openPdfJsDocument(pdfjsLib, bytes, extraOpts = {}) {
  const baseHref = typeof window !== 'undefined' ? window.location.href : 'http://127.0.0.1/';
  return pdfjsLib.getDocument({
    data: bytes.slice(),
    cMapUrl: new URL('./pdfjs/cmaps/', baseHref).href,
    cMapPacked: true,
    standardFontDataUrl: new URL('./pdfjs/standard_fonts/', baseHref).href,
    useSystemFonts: true,
    ...extraOpts,
  }).promise;
}

/**
 * Step 0: Merge character-level PDF text items on the same baseline into horizontal
 * words/cell-phrases BEFORE any layout or table analysis.
 */
function assembleHorizontalCells(rawItems) {
  if (!rawItems.length) return [];
  // Sort by baseline Y (top-to-bottom), then X (left-to-right)
  const sorted = rawItems.toSorted((a, b) => {
    if (Math.abs(a.yPdf - b.yPdf) <= 2.2) return a.x - b.x;
    return b.yPdf - a.yPdf;
  });

  const cells = [];
  for (const it of sorted) {
    const prev = cells[cells.length - 1];
    if (prev && Math.abs(prev.yPdf - it.yPdf) <= 2.5) {
      const gap = it.x - (prev.x + prev.width);
      const fs = Math.max(prev.fontSize, it.fontSize, 8);
      const bothNumPunct = NUM_PUNCT_RE.test(prev.str.slice(-1)) && NUM_PUNCT_RE.test(it.str[0]);
      const tightThreshold = bothNumPunct ? fs * 0.48 : fs * 0.28;
      if (gap >= -fs * 0.4 && gap <= fs * 1.15) {
        prev.str += (gap > tightThreshold || it.spaceBefore ? ' ' : '') + it.str;
        prev.width = Math.max(prev.width, it.x + it.width - prev.x);
        prev.height = Math.max(prev.height, it.height);
        prev.yTop = Math.min(prev.yTop, it.yTop);
        prev.streamIndex = Math.min(prev.streamIndex, it.streamIndex);
        continue;
      }
    }
    cells.push({ ...it });
  }

  // Restore original stream order index ranking for "고치기 전" visualization
  const byStream = cells.toSorted((a, b) => a.streamIndex - b.streamIndex);
  byStream.forEach((c, idx) => {
    c.streamIndex = idx;
  });
  return byStream;
}

/**
 * Multiply two 2D affine PDF transform matrices [a,b,c,d,e,f].
 */
function mulMat(m1, m2) {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

/**
 * Detect real bitmap/XObject images AND vector checkmark strokes on a pdf.js page
 * by walking its operator list CTM stack.
 */
async function detectPageGraphics(page, viewport, OPS) {
  if (!OPS) return { images: [], checkMarks: [], circles: [], vLines: [] };
  try {
    const opList = await page.getOperatorList();
    const stack = [];
    let ctm = [1, 0, 0, 1, 0, 0];
    const images = [];
    const checkMarks = [];
    const circles = [];
    const vLines = [];

    for (let i = 0; i < opList.fnArray.length; i++) {
      const fn = opList.fnArray[i];
      const args = opList.argsArray[i];
      if (fn === OPS.save) {
        stack.push(ctm.slice());
      } else if (fn === OPS.restore) {
        if (stack.length) ctm = stack.pop();
      } else if (fn === OPS.transform && args && args.length >= 6) {
        ctm = mulMat(ctm, args);
      } else if (
        fn === OPS.paintImageXObject ||
        fn === OPS.paintInlineImageXObject ||
        fn === OPS.paintImageMaskXObject
      ) {
        const w = Math.hypot(ctm[0], ctm[1]);
        const h = Math.hypot(ctm[2], ctm[3]);
        if (w < 18 || h < 18) continue;
        if (w > viewport.width * 0.92 && h > viewport.height * 0.92) continue;
        const x = Math.min(ctm[4], ctm[4] + ctm[0]);
        const yPdf = Math.min(ctm[5], ctm[5] + ctm[3]);
        const yTop = viewport.height - (yPdf + h);
        images.push({
          x: Math.max(0, x),
          yPdf: Math.max(0, yPdf),
          yTop: Math.max(0, yTop),
          width: w,
          height: h,
        });
      } else if (fn === OPS.constructPath && args && Array.isArray(args[1]) && args[1].length >= 4 && args[1].length <= 36) {
        // Detect small vector checkmarks/ticks OR small item-number circles (6..16pt)
        const coords = args[1];
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (let k = 0; k + 1 < coords.length; k += 2) {
          const px = ctm[0] * coords[k] + ctm[2] * coords[k + 1] + ctm[4];
          const py = ctm[1] * coords[k] + ctm[3] * coords[k + 1] + ctm[5];
          if (px < minX) minX = px;
          if (px > maxX) maxX = px;
          if (py < minY) minY = py;
          if (py > maxY) maxY = py;
        }
        const pw = maxX - minX;
        const ph = maxY - minY;
        const ops = Array.isArray(args[0]) ? args[0] : [];
        const hasCurve = ops.includes(OPS.curveTo);
        // Only record genuine 2-point vertical line strokes (moveTo + lineTo, not rectangle/fill bboxes)
        if (
          !hasCurve &&
          ops.length === 2 &&
          ops[0] === OPS.moveTo &&
          ops[1] === OPS.lineTo &&
          coords.length === 4 &&
          ph >= 7 &&
          pw <= 1.5
        ) {
          vLines.push({ x: (minX + maxX) / 2, yMin: minY, yMax: maxY });
        }
        if (hasCurve && pw >= 6 && pw <= 17 && ph >= 6 && ph <= 17 && Math.abs(pw - ph) <= 3.5 && coords.length >= 12) {
          circles.push({ cx: (minX + maxX) / 2, cyPdf: (minY + maxY) / 2, r: Math.max(pw, ph) / 2 });
        } else if (!hasCurve && pw >= 3.5 && pw <= 15 && ph >= 3.5 && ph <= 15 && coords.length <= 14) {
          checkMarks.push({ cx: (minX + maxX) / 2, cyPdf: (minY + maxY) / 2 });
        }
      }
    }
    return { images, checkMarks, circles, vLines };
  } catch {
    return { images: [], checkMarks: [], circles: [], vLines: [] };
  }
}

export async function extractPageItems(page, pdfjsLib = null) {
  const viewport = page.getViewport({ scale: 1.0 });
  const [textContent, annotations, graphics] = await Promise.all([
    page.getTextContent(),
    page.getAnnotations({ intent: 'display' }).catch(() => []),
    detectPageGraphics(page, viewport, pdfjsLib?.OPS),
  ]);
  const { images: detectedImages, checkMarks, circles, vLines = [] } = graphics;
  const rawItems = [];

  let streamIndex = 0;
  // pdf.js는 띄어쓰기를 별도 항목이나 글자 끝의 공백으로 준다. 버리지 않고 다음 글자에 표시해 둔다.
  let spacePending = false;
  for (const it of textContent.items) {
    const raw = (it.str || '').replace(/[\u0000-\u001f\u007f\u3164\ufffe\uffff]/g, ' '); // 글꼴에 따라 섞여 나오는 보이지 않는 글자
    const str = normalizeHwpMathPua(raw.trim());
    if (!str) {
      if (raw) spacePending = true;
      continue;
    }
    const spaceBefore = spacePending || /^\s/.test(raw);
    spacePending = /\s$/.test(raw);
    const tx = it.transform;
    const x = tx[4];
    const yPdf = tx[5];
    const fontSize = Math.hypot(tx[0], tx[1]) || it.height || 10;
    const width = it.width || Math.max(4, str.length * fontSize * 0.55);
    const height = it.height || fontSize * 1.15;
    const yTop = viewport.height - yPdf - height;

    rawItems.push({
      streamIndex: streamIndex++,
      str,
      x,
      yPdf,
      yTop,
      width,
      height,
      fontSize,
      spaceBefore,
    });
  }

  // Also extract user-added FreeText annotations & filled AcroForm Widget values
  // (e.g. text typed in macOS Preview, Adobe Acrobat, or browser PDF editors!)
  for (const ann of annotations || []) {
    const rawVal =
      (Array.isArray(ann.fieldValue) ? ann.fieldValue.join(', ') : ann.fieldValue) ||
      ann.contentsObj?.str ||
      ann.contents ||
      '';
    const str = normalizeHwpMathPua(String(rawVal).trim());
    if (!str || !Array.isArray(ann.rect) || ann.rect.length < 4) continue;
    // Skip checkbox/radio internal Off states
    if (str === 'Off' || str === 'Yes') continue;

    const [x1, y1, x2, y2] = ann.rect;
    const width = Math.max(10, Math.abs(x2 - x1));
    const height = Math.max(10, Math.abs(y2 - y1));
    const fontSize = Math.max(8, Math.min(18, height * 0.72));
    const yPdf = Math.min(y1, y2);
    const yTop = viewport.height - Math.max(y1, y2);

    // Split multi-line FreeText boxes into individual lines
    const subLines = str.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    subLines.forEach((sub, idx) => {
      rawItems.push({
        streamIndex: streamIndex++,
        str: sub,
        x: Math.min(x1, x2),
        yPdf: yPdf + Math.max(0, (subLines.length - 1 - idx) * (fontSize * 1.2)),
        yTop: yTop + idx * (fontSize * 1.2),
        width,
        height: fontSize * 1.15,
        fontSize,
        fromAnnotation: true,
      });
    });
  }

  // Pair detected vector circles with 1-2 digit item numbers BEFORE horizontal cell
  // assembly so circled numbers (e.g. (48) 종합소득과세표준, (50) 「소득세법」) are
  // always distinguished even when tightly adjacent to label text.
  let preItems = rawItems;
  if (circles.length > 0) {
    const consumed = new Set();
    const merged = [];
    for (const c of circles) {
      const inside = [];
      for (let i = 0; i < rawItems.length; i++) {
        if (consumed.has(i)) continue;
        const it = rawItems[i];
        if (!/^\d{1,2}$/.test(it.str)) continue;
        const icx = it.x + it.width / 2;
        const icy = it.yPdf + it.height * 0.45;
        if (Math.abs(icx - c.cx) <= c.r + 2.5 && Math.abs(icy - c.cyPdf) <= c.r + 2.5) {
          inside.push({ idx: i, it });
        }
      }
      if (!inside.length) continue;
      inside.sort((a, b) => a.it.x - b.it.x);
      const numStr = inside.map((e) => e.it.str).join('');
      if (!/^[1-9]\d?$/.test(numStr)) continue;
      inside.forEach((e) => consumed.add(e.idx));
      const first = inside[0].it;
      const last = inside[inside.length - 1].it;
      merged.push({
        ...first,
        str: `[${numStr}]`,
        width: Math.max(first.width, last.x + last.width - first.x, c.r * 2),
        streamIndex: Math.min(...inside.map((e) => e.it.streamIndex)),
      });
    }
    if (merged.length > 0) {
      preItems = rawItems.filter((_, i) => !consumed.has(i)).concat(merged);
    }
  }

  // Assemble per-character Tj glyphs into real words/cells immediately
  const items = assembleHorizontalCells(preItems);

  // Pair detected vector checkmarks with "[ ]" bracket checkboxes (e.g. "[ ]소득자 보관용" -> "[선택됨] 소득자 보관용")
  if (checkMarks.length > 0) {
    for (const it of items) {
      if (!/\[\s*\]/.test(it.str)) continue;
      const hasCheck = checkMarks.some(
        (cm) =>
          cm.cx >= it.x - 4 &&
          cm.cx <= it.x + Math.min(it.width, 32) + 6 &&
          Math.abs(cm.cyPdf - (it.yPdf + it.height * 0.45)) <= 10
      );
      if (hasCheck) {
        it.str = it.str.replace(/\[\s*\]/, '[선택됨] ');
      }
    }
  }

  return { width: viewport.width, height: viewport.height, items, detectedImages, vLines };
}

export const isHeadingRole = (role) => /^H[1-3]$/.test(role);
// 사람이 종류를 바꾼 표의 줄은 더는 표가 아니다
export const isTableNode = (node) => Boolean(node.isTableRow && node.role === 'P');

/**
 * 그림에서 읽은 글줄(쪽 좌표)로 읽기 순서를 만든다. 원본에 글자가 없으므로 모든 줄에 ocr 표시를 단다.
 */
export function analyzeOcr(lines, width, height) {
  const items = lines.map((l, streamIndex) => ({
    streamIndex, str: l.text, sure: l.sure, x: l.x, yTop: l.y, width: l.width, height: l.height,
    yPdf: height - l.y - l.height * 0.78, // 상자 안에서 글자의 밑줄이 놓이는 높이
    fontSize: l.height / 1.42,            // 찾기 모델의 상자는 글자 크기의 약 1.42배다 (예시 문서로 잰 값)
  }));
  const { kind, cuts, cleanLogical } = analyzeLayout({ width, height, items });
  for (const node of cleanLogical) {
    node.ocr = true;
    node.sure = Math.min(...(node.cellBoxes?.flat() || node.items || [node]).map((i) => i.sure));
  }
  return { kind, cuts, cleanLogical };
}

/**
 * 스크린 리더가 읽을 글. 배포하는 사람이 고친 글이 있으면 그것을, 없으면 원래 글자를 쓴다.
 */
export function readText(node) {
  if (isTableNode(node) && node.readCells) return node.readCells.join('  |  ');
  if (node.readAs?.trim()) return node.readAs;
  return node.readCells ? node.readCells.join('  |  ') : node.str;
}

/**
 * 글자의 종류로 문서의 언어를 짐작한다. 라틴 문자는 언어를 알 수 없으므로 hint를 따른다.
 */
export function guessLanguage(analyses, hint = 'en') {
  const text = analyses.flatMap((a) => a.cleanLogical.map((n) => n.str)).join(' ').slice(0, 20000);
  const count = (re) => (text.match(re) || []).length;
  const letters = count(/\p{L}/gu);
  if (!letters) return hint; // 스캔한 문서처럼 글자가 없을 때
  const share = (re) => count(re) / letters;
  if (share(/\p{Script=Hangul}/gu) > 0.1) return 'ko';
  if (share(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu) > 0.05) return 'ja';
  if (share(/\p{Script=Han}/gu) > 0.2) return hint.startsWith('zh') ? hint : 'zh';
  for (const [script, lang] of [['Cyrillic', 'ru'], ['Arabic', 'ar'], ['Hebrew', 'he'], ['Devanagari', 'hi'], ['Thai', 'th'], ['Greek', 'el']]) {
    if (share(new RegExp(`\\p{Script=${script}}`, 'gu')) > 0.2) return hint.slice(0, 2) !== 'en' && !/^(ko|ja|zh|es|fr|de|it|pt)/.test(hint) ? hint : lang;
  }
  return /^(ko|ja|zh|ru|ar|he|hi|th|el)/.test(hint) ? 'en' : hint;
}

function detectColumnCuts(items, pageWidth, pageHeight) {
  const body = items.filter(
    (it) => it.yPdf > pageHeight * 0.08 && it.yPdf < pageHeight * 0.955 && !HF_TEXT_RE.test(it.str)
  );
  const xs = body
    .map((it) => Math.round(it.x))
    .sort((a, b) => a - b);

  const uniq = [...new Set(xs)];
  const clusters = [];
  for (const x of uniq) {
    if (!clusters.length || x - clusters[clusters.length - 1] >= 88) {
      clusters.push(x);
    }
  }
  // 글이 시작하는 위치만 보면 가운데 정렬한 1단 문서도 여러 단으로 보인다.
  // 진짜 단 사이라면 비어 있어야 하므로, 가로지르는 줄이 많은 곳은 버린다.
  const cuts = [];
  for (let i = 0; i < clusters.length - 1; i++) {
    const cut = Math.round((clusters[i] + clusters[i + 1]) / 2);
    const left = body.filter((it) => it.x < cut);
    const right = body.filter((it) => it.x >= cut);
    if (!right.length) continue;
    const top = Math.max(...right.map((it) => it.yPdf)) + 16; // 단 위에 걸친 큰 제목은 셈에서 뺀다
    // 글자 폭은 어림값이라 단 경계를 조금 넘을 수 있다. 오른쪽 단 안까지 들어간 줄만 센다.
    const crossing = left.filter((it) => it.yPdf <= top && it.x + it.width > clusters[i + 1] + 12).length;
    const wideEnough = clusters[i + 1] - clusters[i] >= pageWidth * 0.2;
    if (wideEnough && right.length >= 3 && crossing <= Math.max(1, right.length * 0.12)) cuts.push(cut);
  }
  return cuts;
}

/**
 * Classify whether a page is a complex table/form, a split 2-col table, or prose columns.
 */
function classifyPageKind(nonFooter, pageW) {
  if (nonFooter.length < 12) return { kind: 'prose-columns', splitX: null };

  const xs = [...new Set(nonFooter.map((i) => Math.round(i.x / 22) * 22))];
  const numericCount = nonFooter.filter((i) => NUM_RE.test(i.str)).length;
  const numericRatio = numericCount / nonFooter.length;
  const yBuckets = new Set(nonFooter.map((i) => Math.round(i.yPdf / 6)));
  const avgPerRow = nonFooter.length / Math.max(1, yBuckets.size);

  // 줄 높이가 나란한 3단 기사도 한 줄에 글이 여럿이다. 시작 위치가 몇 곳뿐이고 글이 길면 표가 아니라 단이다.
  const avgChars = nonFooter.reduce((n, i) => n + i.str.length, 0) / nonFooter.length;
  if (xs.length <= 4 && avgChars >= 9 && numericRatio < 0.1) {
    return { kind: 'prose-columns', splitX: null };
  }

  const isTable =
    (xs.length >= 6 && avgPerRow >= 1.8) ||
    (numericRatio >= 0.22 && xs.length >= 4 && avgPerRow >= 1.5) ||
    (nonFooter.length >= 60 && avgPerRow >= 2.2);

  if (!isTable) {
    return { kind: 'prose-columns', splitX: null };
  }

  // Only classify as split-table-2col (like 원천징수영수증 p.2) if:
  //  - ZERO items cross the vertical center line sx (48%..56% of width)
  //  - Both left and right halves have dense independent multi-row content (>= 25 cells each)
  //  - No full-width title/header spans across the center
  let bestSplit = null;
  let minCross = Infinity;
  for (let pct = 48; pct <= 56; pct += 1) {
    const sx = (pct / 100) * pageW;
    let cross = 0;
    let leftCnt = 0;
    let rightCnt = 0;
    for (const it of nonFooter) {
      if (it.x < sx - 2 && it.x + it.width > sx + 2) cross++;
      else if (it.x < sx) leftCnt++;
      else rightCnt++;
    }
    if (leftCnt >= 25 && rightCnt >= 25 && cross < minCross) {
      minCross = cross;
      bestSplit = sx;
    }
  }

  if (bestSplit !== null && minCross <= 3 && !isOneTableAcross(nonFooter, bestSplit)) {
    return { kind: 'split-table-2col', splitX: bestSplit };
  }
  return { kind: 'table-form', splitX: null };
}

/**
 * 가운데가 비어 있어도 하나의 표일 수 있다. 왼쪽 줄마다 같은 높이에 오른쪽 칸이 있고,
 * 오른쪽 절반이 자기 항목 번호("[48]", "①")로 시작하지 않으면 한 표로 본다.
 */
function isOneTableAcross(items, splitX) {
  const left = items.filter((i) => i.x < splitX);
  const right = items.filter((i) => i.x >= splitX);
  const rightX = Math.min(...right.map((i) => i.x));
  const ownCodes = right.filter((i) => i.x < rightX + 30 && /^(?:\[\d{1,2}|[①-⑳]|\d{1,2}$)/.test(i.str)).length;
  if (ownCodes >= 3) return false;
  const rows = [...new Set(right.map((i) => Math.round(i.yPdf)))];
  const aligned = rows.filter((y) => left.some((i) => Math.abs(i.yPdf - y) <= 2)).length;
  return aligned / rows.length >= 0.9;
}

/**
 * Clean up table cells within a region:
 *  1. Merge ONLY genuinely incomplete wrapped numbers ("1,135,1" + "10" -> "1,135,110")
 *  2. Collapse ONLY genuine isolated vertical 1-char stacked Korean labels (left margin)
 *  3. Group cells by Y-row and join left-to-right per row.
 */
function buildCleanTableLines(regionItems, regionLeftX, vLines = []) {
  if (!regionItems.length) return [];

  const sorted = regionItems.toSorted((a, b) => b.yPdf - a.yPdf || a.x - b.x);
  const consumed = new Set();
  const merged = [];

  // 1. Exact mathematical wrapped-number merge:
  //    Top piece must match INCOMPLETE_NUM_RE (1 or 2 digits after last comma),
  //    Bottom piece must have the exact missing (3 - k) digits at same X within 14pt Y!
  for (let i = 0; i < sorted.length; i++) {
    if (consumed.has(i)) continue;
    const cur = { ...sorted[i] };
    const mInc = INCOMPLETE_NUM_RE.exec(cur.str);
    if (mInc) {
      const needDigits = 3 - mInc[1].length;
      const tailRe = new RegExp(`^\\d{${needDigits}}$`);
      for (let j = i + 1; j < sorted.length; j++) {
        if (consumed.has(j)) continue;
        const nxt = sorted[j];
        const dy = cur.yPdf - nxt.yPdf;
        if (dy > 14) break;
        if (dy > 2 && Math.abs(cur.x - nxt.x) <= 18 && tailRe.test(nxt.str)) {
          cur.str = cur.str + nxt.str;
          consumed.add(j);
          break;
        }
      }
    }
    merged.push(cur);
  }

  // 2. Collapse ONLY genuine vertical 1-char stacked labels in the narrow left margin
  //    (single Korean/Roman char with NO adjacent text within 16pt horizontally)
  const vConsumed = new Set();
  const collapsed = [];
  for (let i = 0; i < merged.length; i++) {
    if (vConsumed.has(i)) continue;
    const cur = merged[i];
    const inLeftMargin = cur.x <= regionLeftX + 55;
    if (inLeftMargin && SINGLE_STACK_CHAR_RE.test(cur.str) && !UNIT_CHAR_RE.test(cur.str)) {
      const chain = [i];
      let lastY = cur.yPdf;
      for (let j = i + 1; j < merged.length; j++) {
        if (vConsumed.has(j)) continue;
        const nxt = merged[j];
        const dy = lastY - nxt.yPdf;
        if (dy > 20) break;
        if (
          dy > 4 &&
          Math.abs(cur.x - nxt.x) <= 5 &&
          SINGLE_STACK_CHAR_RE.test(nxt.str) &&
          !UNIT_CHAR_RE.test(nxt.str)
        ) {
          chain.push(j);
          lastY = nxt.yPdf;
        }
      }
      // Require >= 4 chars AND >= 3 distinct chars so repeated column units (년년년년) are never merged!
      const distinctChars = new Set(chain.map((idx) => merged[idx].str)).size;
      if (chain.length >= 4 && distinctChars >= 3) {
        chain.forEach((idx) => vConsumed.add(idx));
        collapsed.push({
          ...cur,
          str: '[' + chain.map((idx) => merged[idx].str).join('') + ']',
        });
        continue;
      }
    }
    collapsed.push(cur);
  }

  // 3. Group into horizontal table rows (Y tolerance 5.5pt) and join cells left-to-right
  const byY = collapsed.toSorted((a, b) => b.yPdf - a.yPdf || a.x - b.x);
  const rows = [];
  for (const it of byY) {
    const last = rows[rows.length - 1];
    if (last && Math.abs(last.yPdf - it.yPdf) <= 5.5) {
      last.items.push(it);
    } else {
      rows.push({ yPdf: it.yPdf, yTop: it.yTop, items: [it] });
    }
  }

  let activeParentLabel = '';
  const lines = rows.map((row) => {
    row.items.sort((a, b) => a.x - b.x);
    const cells = [];
    const cellBoxes = []; // 칸마다 원본 글자의 위치. 저장할 때 원본 글자를 칸에 잇는다
    let curBoxes = [];
    let curCell = '';
    for (let i = 0; i < row.items.length; i++) {
      const it = row.items[i];
      if (i === 0) {
        curCell = it.str;
        curBoxes = [it];
      } else {
        const prev = row.items[i - 1];
        const prevRight = prev.x + prev.width;
        const gap = it.x - prevRight;
        const fs = Math.max(prev.fontSize, it.fontSize, 9);
        const hasBorder =
          vLines.length > 0 &&
          vLines.some(
            (v) =>
              v.x >= prevRight - 1.5 &&
              v.x <= it.x + 1.5 &&
              row.yPdf >= v.yMin - 4 &&
              row.yPdf <= v.yMax + 4
          );
        // Rejoin wide-spaced (justified) single Hangul characters inside the same table cell
        // e.g. "기     간" -> "기간", "퇴  직  소  득" -> "퇴직소득"
        const isJustifiedHangul =
          !hasBorder &&
          /^[가-힣]$/.test(it.str) &&
          /^[가-힣]+$/.test(prev.str) &&
          gap <= fs * 3.2;
        if (isJustifiedHangul) {
          curCell += it.str;
          curBoxes.push(it);
        } else if (gap > 14 || (hasBorder && gap > 3)) {
          cells.push(curCell);
          cellBoxes.push(curBoxes);
          curCell = it.str;
          curBoxes = [it];
        } else {
          curCell += ` ${it.str}`;
          curBoxes.push(it);
        }
      }
    }
    if (curCell) {
      cells.push(curCell);
      cellBoxes.push(curBoxes);
    }
    // Distinguish circled/numbered Korean form item codes in col 0 or col 1 and collapse justified Hangul spaces
    const formattedCells = cells.map((c, idx) => {
      const compact = c.replace(/(?<=[가-힣])\s{2,}(?=[가-힣])/g, '');
      return idx <= 1 ? compact.replace(/^(\d{1,2}(?:\s*-\s*\d)?)\s+([가-힣「])/, '[$1] $2') : compact;
    });

    const first = row.items[0];
    const last = row.items[row.items.length - 1];

    // Track left-column parent section label for multi-level rowspan inheritance (e.g. "[34] 주택자금" -> sub-rows)
    let parentContext = '';
    if (/^\[\d{1,2}(?:-\d)?\]/.test(formattedCells[0]) || /^[①-⑳]/.test(formattedCells[0])) {
      activeParentLabel = formattedCells[0].slice(0, 24);
    } else if (activeParentLabel && first.x > regionLeftX + 38 && formattedCells.length >= 2) {
      parentContext = activeParentLabel;
    }

    const lineStr = formattedCells.join('  |  ');
    return {
      str: lineStr,
      cells: formattedCells,
      cellBoxes,
      parentContext,
      isTableRow: formattedCells.length >= 2,
      x: first.x,
      yPdf: row.yPdf,
      yTop: Math.min(...row.items.map((i) => i.yTop)),
      width: Math.max(20, last.x + last.width - first.x),
      height: Math.max(...row.items.map((i) => i.height)),
      fontSize: first.fontSize,
      colIdx: 0,
      isFooter: false,
    };
  });
  // 머리글은 표의 첫 줄이다. 그 위에 제목이 있으면, 칸이 다 차 있고 숫자가 없을 때만 머리글로 본다
  const maxCells = Math.max(...lines.map((l) => l.cells.length));
  const first = lines.find((l) => l.isTableRow);
  if (first) first.isHeaderRow = first === lines[0] || (first.cells.length === maxCells && !/\d/.test(first.str));
  return lines;
}

// 위에서 아래로, 같은 줄이면 왼쪽에서 오른쪽으로. 같은 줄의 글자도 높이가 조금씩 다를 수 있다.
function byRows(items) {
  const rows = [];
  for (const it of items.toSorted((a, b) => b.yPdf - a.yPdf)) {
    const row = rows[rows.length - 1];
    if (row && row[0].yPdf - it.yPdf <= 3) row.push(it);
    else rows.push([it]);
  }
  return rows.flatMap((row) => row.sort((a, b) => a.x - b.x));
}

function groupIntoLines(items) {
  const lines = [];
  for (const it of items) {
    const prev = lines[lines.length - 1];
    if (prev && Math.abs(prev.yPdf - it.yPdf) < 3.5 && Math.abs(it.x - (prev.x + prev.width)) < 24) {
      prev.str += (it.x - (prev.x + prev.width) > 2 ? ' ' : '') + it.str;
      prev.width = Math.max(prev.width, it.x + it.width - prev.x);
      prev.items.push(it);
    } else {
      lines.push({ ...it, items: [it] });
    }
  }
  return lines;
}

// "Figure 1", "그림 2"처럼 번호가 붙은 그림 설명 글
const CAPTION_RE = /^[<[(（【]?\s*(?:fig(?:ure|ura)?|image|imagen|photo|foto|picture|그림|사진|図|写真)\s*\.?\s*\d+/i;

// 그 쪽의 본문 크기. 글자 수로 따져 한가운데에 있는 크기다. 줄이 적은 쪽은 알 수 없다
function bodyFontSize(items) {
  const lines = groupIntoLines(byRows(items)).filter((l) => l.fontSize > 0).sort((a, b) => a.fontSize - b.fontSize);
  if (lines.length < 8) return 0;
  let left = lines.reduce((sum, l) => sum + l.str.length, 0) / 2;
  return lines.find((l) => (left -= l.str.length) <= 0)?.fontSize || 0;
}

function inferHeadingRole(str, fontSize, isFirstHeading, bodySize = 0) {
  const s = (str || '').trim();
  // 글자가 큰 문서에서는 본문도 크다. 본문보다 커야 제목이다
  const stands = fontSize > bodySize * 1.08;
  if (fontSize >= 17 && stands) return 'H1';
  // 글자가 커도 문장이거나 한 줄을 가득 채우면 본문이다
  if (s.length > 45 || /[다요]\.$/.test(s)) return 'P';
  if (
    (fontSize >= 11.4 && stands) ||
    /^[A-Z][A-Z\s&/]{2,22}$/.test(s) ||
    /^(?:\d+\.|[ⅠⅡⅢⅣⅤ]\.)\s+\S+/.test(s)
  ) {
    return isFirstHeading ? 'H1' : 'H2';
  }
  if (fontSize >= 10.6 && stands && s.length <= 42 && !s.startsWith('•') && !s.startsWith('-')) {
    return 'H3';
  }
  return 'P';
}

export function analyzeLayout(pageData) {
  const { width, height, items } = pageData;

  const isHfItem = (it) => {
    const inMarginBand = it.yPdf < height * 0.085 || it.yPdf > height * 0.94;
    if (HF_TEXT_RE.test(it.str)) return true;
    if (inMarginBand && PAGE_NUM_ONLY_RE.test(it.str)) return true;
    return it.yPdf < height * 0.045 || it.yPdf > height * 0.965;
  };

  const nonFooterRaw = items.filter((it) => !isHfItem(it));
  const { kind, splitX } = classifyPageKind(nonFooterRaw, width);

  let cuts = [];
  if (kind === 'split-table-2col') {
    cuts = [splitX];
  } else if (kind === 'prose-columns') {
    cuts = detectColumnCuts(items, width, height);
  }
  const colCount = cuts.length + 1;
  const assignCol = (x) => {
    for (let i = 0; i < cuts.length; i++) {
      if (x < cuts[i]) return i;
    }
    return cuts.length;
  };

  const classified = items.map((it) => {
    const isFooter = isHfItem(it);
    const colIdx = isFooter ? -1 : assignCol(it.x);
    return { ...it, isFooter, colIdx };
  });

  const nonFooter = classified.filter((it) => !it.isFooter);
  let interleaveJumps = 0;
  if (kind !== 'table-form') {
    for (let i = 1; i < nonFooter.length; i++) {
      if (nonFooter[i].colIdx !== nonFooter[i - 1].colIdx) {
        interleaveJumps++;
      }
    }
  }
  const hasInterleaving = interleaveJumps >= 2;

  const footerLines = groupIntoLines(
    classified.filter((i) => i.isFooter).sort((a, b) => b.yPdf - a.yPdf || a.x - b.x)
  );

  const bodySize = bodyFontSize(nonFooter);
  const cleanLogical = [];
  let orderNo = 1;
  let seenH1 = false;

  const pushNode = (line, forcedRole = null, alt = '') => {
    let role = forcedRole || (line.isTableRow ? 'P' : null) || inferHeadingRole(line.str, line.fontSize, !seenH1, bodySize);
    if (role === 'H1') seenH1 = true;
    // Prevent heading level skip (H1 -> H3 without H2)
    if (role === 'H3' && !seenH1) role = 'H2';
    cleanLogical.push({
      ...line,
      str: line.isTableRow ? line.str : line.str.replace(/\s+/g, ' ').trim(),
      id: `n_${orderNo}`,
      orderNo: orderNo++,
      role, // 'H1' | 'H2' | 'H3' | 'P' | 'Figure' | 'Artifact'
      alt: alt || '',
    });
  };

  const vLines = pageData.vLines || [];
  if (kind === 'table-form') {
    const minX = Math.min(...nonFooter.map((i) => i.x), 30);
    for (const line of buildCleanTableLines(nonFooter, minX, vLines)) {
      pushNode(line);
    }
  } else if (kind === 'split-table-2col') {
    const leftItems = nonFooter.filter((i) => i.x < splitX);
    const rightItems = nonFooter.filter((i) => i.x >= splitX);
    const minLeftX = Math.min(...leftItems.map((i) => i.x), 30);
    const minRightX = Math.min(...rightItems.map((i) => i.x), splitX);
    for (const line of [
      ...buildCleanTableLines(leftItems, minLeftX, vLines),
      ...buildCleanTableLines(rightItems, minRightX, vLines),
    ]) {
      pushNode(line);
    }
  } else {
    const colGe1 = nonFooter.filter((i) => i.colIdx >= 1);
    const maxCol1Y = colGe1.length ? Math.max(...colGe1.map((i) => i.yPdf)) : -1;
    const topFullWidth = groupIntoLines(
      byRows(nonFooter.filter((i) => i.yPdf > maxCol1Y + 16))
    );
    const bodyItems = nonFooter.filter((i) => i.yPdf <= maxCol1Y + 16);

    let colSequence = Array.from({ length: colCount }, (_, i) => i);
    // 왼쪽 단이 좁고, 더 큰 제목이 오른쪽 단에 있을 때만 왼쪽을 사이드바로 보고 나중에 읽는다.
    // 너비만 보면 "3장 | 4장"처럼 나란한 본문을 거꾸로 읽는다.
    const maxFont = (ci) => Math.max(0, ...bodyItems.filter((i) => i.colIdx === ci).map((i) => i.fontSize || 0));
    if (colCount === 2 && cuts[0] < width * 0.42 && maxFont(1) > maxFont(0) + 1) {
      colSequence = [1, 0];
    }

    const orderedBodyLines = [];
    for (const ci of colSequence) {
      orderedBodyLines.push(
        ...groupIntoLines(
          byRows(bodyItems.filter((i) => i.colIdx === ci))
        )
      );
    }

    for (const line of [...topFullWidth, ...orderedBodyLines]) {
      pushNode(line);
    }
  }

  // 그림은 같은 단에서 그림보다 아래에 있는 첫 줄 앞에 넣는다. 그래야 그림과 그 설명 글이 이어진다.
  // 글 뒤에 깔린 그림이나 여러 단에 걸친 그림은 자리를 정할 수 없으므로 맨 뒤에 둔다.
  const detectedImages = pageData.detectedImages || [];
  const captioned = new Set();
  const placeFigure = (figure) => {
    const right = figure.x + figure.width;
    const lines = cleanLogical.filter((n) => n !== figure);

    // 번호가 붙은 설명 글이 바로 곁에 있으면 그 글과 잇는다. 여러 단에 걸치거나 글이 겹쳐도 짝을 알 수 있다
    const top = figure.yPdf + figure.height;
    const gap = (n) => Math.max(0, figure.yPdf - n.yPdf, n.yPdf - top);
    const captions = lines.filter((n) => !n.isDetectedImage && !n.cells && CAPTION_RE.test(n.str));
    // 그림도 설명 글도 하나뿐이면 옆으로 어긋나 있어도 짝이 분명하다
    const onlyPair = captions.length === 1 && detectedImages.length === 1;
    const [caption] = captions
      .filter((n) => !captioned.has(n) && gap(n) <= 36 && (onlyPair || (n.x < right && n.x + n.width > figure.x)))
      .sort((a, b) => gap(a) - gap(b));
    if (caption) {
      captioned.add(caption);
      cleanLogical.splice(cleanLogical.indexOf(figure), 1);
      // 모든 단의 글 아래에 걸쳐 있으면 단을 다 읽은 뒤에 그림과 설명 글을 읽는다
      const nextX = Math.min(Infinity, ...nonFooter.filter((i) => i.colIdx > assignCol(figure.x)).map((i) => i.x));
      if (right > nextX + 6 && lines.every((n) => n === caption || n.isDetectedImage || captioned.has(n) || n.yPdf >= top)) {
        cleanLogical.splice(cleanLogical.indexOf(caption), 1);
        cleanLogical.push(...(caption.yPdf >= top ? [caption, figure] : [figure, caption]));
        return;
      }
      cleanLogical.splice(cleanLogical.indexOf(caption) + (caption.yPdf >= top ? 1 : 0), 0, figure);
      return;
    }

    const behindText = lines.some((n) => !n.isDetectedImage && n.x + n.width / 2 > figure.x && n.x + n.width / 2 < right
      && n.yPdf > figure.yPdf && n.yPdf < figure.yPdf + figure.height);
    const column = assignCol(figure.x);
    const nextColumn = Math.min(Infinity, ...nonFooter.filter((i) => i.colIdx > column).map((i) => i.x));
    if (behindText || right > nextColumn + 6) return;
    const same = lines.filter((n) => assignCol(n.x) === column);
    const next = same.find((n) => n.yPdf < figure.yPdf + figure.height / 2);
    const last = same[same.length - 1];
    if (!last) return;
    cleanLogical.splice(cleanLogical.indexOf(figure), 1);
    cleanLogical.splice(next ? cleanLogical.indexOf(next) : cleanLogical.indexOf(last) + 1, 0, figure);
  };

  // Append real detected bitmap images/charts as Figure nodes needing /Alt review
  detectedImages.forEach((img, idx) => {
    pushNode(
      {
        str: `문서 내 이미지 ${idx + 1} (${Math.round(img.width)}×${Math.round(img.height)}pt)`,
        x: img.x,
        yPdf: img.yPdf,
        yTop: img.yTop,
        width: img.width,
        height: img.height,
        fontSize: 10,
        colIdx: assignCol(img.x),
        isFooter: false,
        isDetectedImage: true,
      },
      'Figure',
      ''
    );
    placeFigure(cleanLogical[cleanLogical.length - 1]);
  });
  cleanLogical.forEach((n, i) => { n.orderNo = i + 1; });

  // Append detected headers/footers as Artifact items so users can inspect or toggle them
  for (const fl of footerLines) {
    pushNode({ ...fl, isFooter: true }, 'Artifact');
  }

  return {
    kind,
    width,
    height,
    cuts,
    classified,
    interleaveJumps,
    hasInterleaving,
    cleanLogical,
  };
}

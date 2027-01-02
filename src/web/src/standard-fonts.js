/**
 * Helvetica, Times, Courier는 이름만 적고 글꼴 파일을 넣지 않은 PDF가 많다. 접근성 표준은 글꼴을 넣으라고 한다.
 * MuPDF에 들어 있는, 글자 폭이 같은 글꼴을 넣어 글자를 그림으로 바꾸지 않아도 되게 한다.
 */
import * as mupdf from 'mupdf';

const FAMILIES = [
  [/^(?:Helvetica|Arial(?:MT)?)$/, ['Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique']],
  [/^(?:Times(?:-Roman)?|TimesNewRoman(?:PS)?(?:MT)?)$/, ['Times-Roman', 'Times-Bold', 'Times-Italic', 'Times-BoldItalic']],
  [/^(?:Courier|CourierNew(?:PS)?(?:MT)?)$/, ['Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique']],
];

// "Arial-BoldMT", "TimesNewRoman,Italic" 같은 이름에서 같은 모양의 글꼴을 찾는다
function replacementFor(baseFont) {
  const [, family, style = '', mt = ''] = /^([A-Za-z]+?(?:-Roman)?)(?:[-,](Bold|Italic|Oblique|BoldItalic|BoldOblique))?(MT)?$/.exec(baseFont) || [];
  const found = family && FAMILIES.find(([re]) => re.test(family) || re.test(family + mt));
  return found ? found[1][(style.startsWith('Bold') ? 1 : 0) + (/Italic|Oblique/.test(style) ? 2 : 0)] : null;
}

// WinAnsi 번호(32~255)마다의 글자. PDF 규칙에서 쓰지 않는 번호는 가운뎃점(•)으로 그린다
const LETTERS = Array.from({ length: 224 }, (_, i) => {
  const ch = new TextDecoder('windows-1252').decode(new Uint8Array([i + 32]));
  return /[\u007f-\u009f]/.test(ch) ? '•' : ch;
});
const widthsOf = (font) =>
  LETTERS.map((ch) => Math.round(font.advanceGlyph(font.encodeCharacter(ch.codePointAt(0))) * 1000));

const isEmbedded = (about) => about.isDictionary() && ['FontFile', 'FontFile2', 'FontFile3'].some((k) => !about.get(k).isNull());

/** 넣을 글꼴의 이름. 글자 번호나 폭이 조금이라도 다를 수 있으면 null */
export function embeddableAs(dict) {
  if (!/^(?:Type1|TrueType)$/.test(dict.get('Subtype').asName()) || isEmbedded(dict.get('FontDescriptor'))) return null;
  const encoding = dict.get('Encoding');
  if (!encoding.isName() || encoding.asName() !== 'WinAnsiEncoding') return null;
  const name = replacementFor(dict.get('BaseFont').asName());
  if (!name) return null;

  const declared = dict.get('Widths');
  if (declared.isArray()) {
    const font = new mupdf.Font(name);
    const widths = widthsOf(font);
    font.destroy();
    const first = dict.get('FirstChar').asNumber();
    for (let i = 0; i < declared.length; i++) {
      const width = declared.get(i).asNumber();
      const code = first + i - 32;
      if (width && LETTERS[code] && Math.abs(width - widths[code]) > 1) return null;
    }
  }
  return name;
}

/** 같은 글꼴 사전을 그대로 고쳐 쓴다. 여러 쪽이 함께 쓰는 글꼴도 한 번만 넣는다 */
export function embedStandardFont(doc, dict) {
  const name = embeddableAs(dict);
  if (!name) return;
  const font = new mupdf.Font(name);
  try {
    // MuPDF는 기본 글꼴을 넣지 않고 이름만 적지만, 한중일용으로 더할 때는 글꼴 파일을 넣는다. 그 파일을 쓴다
    const made = doc.addFont(font).get('DescendantFonts').get(0).get('FontDescriptor');
    const file = made.get('FontFile3').readStream();
    let program;
    try {
      const entries = doc.newDictionary();
      entries.put('Subtype', doc.newName('Type1C'));
      program = doc.addStream(file.asUint8Array().slice(), entries);
    } finally {
      file.destroy();
    }

    const about = doc.newDictionary();
    made.forEach((value, key) => { if (key !== 'FontFile3') about.put(key, value); });
    about.put('FontName', doc.newName(name));
    about.put('FontFile3', program);

    const widths = doc.newArray();
    widthsOf(font).forEach((w) => widths.push(doc.newInteger(w)));
    const hex = (n, size) => n.toString(16).toUpperCase().padStart(size, '0');
    const chars = LETTERS.map((ch, i) => `<${hex(i + 32, 2)}> <${hex(ch === '\u00a0' ? 32 : ch.charCodeAt(0), 4)}>`);
    const blocks = [];
    for (let i = 0; i < chars.length; i += 100) {
      const some = chars.slice(i, i + 100);
      blocks.push(`${some.length} beginbfchar\n${some.join('\n')}\nendbfchar`);
    }
    const cmap = `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CMapName /Readable-WinAnsi def\n/CMapType 2 def\n1 begincodespacerange\n<00> <FF>\nendcodespacerange\n${blocks.join('\n')}\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n`;

    dict.put('Subtype', doc.newName('Type1'));
    dict.put('BaseFont', doc.newName(name));
    dict.put('FirstChar', doc.newInteger(32));
    dict.put('LastChar', doc.newInteger(255));
    dict.put('Widths', widths);
    dict.put('FontDescriptor', doc.addObject(about));
    dict.put('ToUnicode', doc.addStream(cmap, doc.newDictionary()));
  } finally {
    font.destroy();
  }
}

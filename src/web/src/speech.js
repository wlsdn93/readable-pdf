// 브라우저의 음성으로 스크린 리더가 읽는 모습을 흉내 낸다.
import { isTableNode, readText } from './analyzer.js';

// 문서의 언어로 말해야 하므로 화면 번역과 따로 둔다
const SPOKEN = {
  ko: { H1: '제목 1단계. ', H2: '제목 2단계. ', H3: '제목 3단계. ', Figure: '이미지. ', table: '표 행. ', under: '{x} 하위. ', noalt: '설명 없음' },
  en: { H1: 'Heading level 1. ', H2: 'Heading level 2. ', H3: 'Heading level 3. ', Figure: 'Image. ', table: 'Table row. ', under: 'Under {x}. ', noalt: 'no description' },
  ja: { H1: '見出しレベル1。', H2: '見出しレベル2。', H3: '見出しレベル3。', Figure: '画像。', table: '表の行。', under: '{x}の下。', noalt: '説明なし' },
  es: { H1: 'Encabezado de nivel 1. ', H2: 'Encabezado de nivel 2. ', H3: 'Encabezado de nivel 3. ', Figure: 'Imagen. ', table: 'Fila de tabla. ', under: 'En {x}. ', noalt: 'sin descripción' },
};

const KO_DIGITS = ['', '일', '이', '삼', '사', '오', '육', '칠', '팔', '구'];
const KO_SMALL_UNITS = ['', '십', '백', '천'];
const KO_BIG_UNITS = ['', '만', '억', '조'];

function chunk4ToKorean(n, isLeadingMan = false) {
  if (n === 0) return '';
  if (n === 1 && isLeadingMan) return '';
  let out = '';
  const digits = [Math.floor(n / 1000) % 10, Math.floor(n / 100) % 10, Math.floor(n / 10) % 10, n % 10];
  digits.forEach((d, idx) => {
    if (d === 0) return;
    const unitIdx = 3 - idx;
    if (d === 1 && unitIdx > 0) out += KO_SMALL_UNITS[unitIdx];
    else out += KO_DIGITS[d] + KO_SMALL_UNITS[unitIdx];
  });
  return out;
}

function commaNumberToKorean(intStr, decStr = '') {
  const neg = intStr.startsWith('-');
  const clean = intStr.replace(/[-,]/g, '');
  if (!/^\d+$/.test(clean) || clean.length > 16) return intStr + (decStr ? `.${decStr}` : '');
  const val = Number(clean);
  if (!Number.isSafeInteger(val)) return intStr + (decStr ? `.${decStr}` : '');
  if (val === 0) return decStr ? `영 점 ${decStr.split('').map((c) => KO_DIGITS[+c] || '영').join('')}` : '영';

  const groups = [];
  let rem = val;
  let uIdx = 0;
  while (rem > 0 && uIdx < KO_BIG_UNITS.length) {
    const chunk = rem % 10000;
    rem = Math.floor(rem / 10000);
    if (chunk > 0) {
      const isLeadingMan = uIdx === 1 && rem === 0;
      groups.unshift(chunk4ToKorean(chunk, isLeadingMan) + KO_BIG_UNITS[uIdx]);
    }
    uIdx++;
  }
  const decPart = decStr ? ` 점 ${decStr.split('').map((c) => KO_DIGITS[+c] || '영').join('')}` : '';
  return `${neg ? '마이너스 ' : ''}${groups.join(' ')}${decPart}`;
}

function forSpeech(text, lang) {
  const raw = String(text || '');
  if (!/^(ko|en)/.test(lang)) return raw.replace(/\s*\|\s*/g, ', ');
  if (!lang.startsWith('ko')) {
    return raw
      .replace(/\[(\d{1,2}(?:-\d)?)\]\s*/g, 'Item $1, ')
      .replace(/[\u2460-\u2473]\s*/g, (m) => `Item ${m.charCodeAt(0) - 0x245f}, `)
      .replace(/\s*\|\s*/g, ', ');
  }
  // Korean:
  // 1. Read bracketed item codes ("[48]") and Unicode circled digits ("①".."⑳") as "N번 항목, "
  // 2. Convert comma-formatted amounts ("17,205,376", "-933,240") to exact Korean numerals
  // 3. Replace table cell pipe separators ("|") with natural speech pauses (", ")
  return raw
    .replace(/\[(\d{1,2}(?:-\d)?)\]\s*/g, '$1번 항목, ')
    .replace(/[\u2460-\u2473]\s*/g, (m) => `${m.charCodeAt(0) - 0x245f}번 항목, `)
    .replace(/(?<![\d,])(-?\d{1,3}(?:,\d{3})+)(?:\.(\d+))?(?![\d,])/g, (_, intPart, decPart) =>
      commaNumberToKorean(intPart, decPart)
    )
    .replace(/\s*\|\s*/g, ', ');
}


export function spokenText(node, lang) {
  const words = SPOKEN[lang.slice(0, 2)] || {};
  if (node.role === 'Figure') return `${words.Figure || ''}${node.alt?.trim() || words.noalt || ''}`;
  const text = forSpeech(readText(node), lang);
  if (!text.trim()) return '';
  const under = node.parentContext && words.under ? words.under.replace('{x}', forSpeech(node.parentContext, lang)) : '';
  return `${under}${(isTableNode(node) ? words.table : words[node.role]) || ''}${text}`;
}

const synth = window.speechSynthesis;
export const stopSpeech = () => synth?.cancel();

// macOS에 들어 있는 장난용 음성과 기계음에 가까운 Eloquence 음성. 목록 앞쪽에 있어서 그냥 고르면 이것이 잡힌다
const ODD_VOICES = /^(Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Fred|Good News|Jester|Junior|Kathy|Organ|Ralph|Superstar|Trinoids|Whisper|Wobble|Zarvox|Eddy|Flo|Grandma|Grandpa|Reed|Rocko|Sandy|Shelley)(?= \(|$)/;

// 자연스러운 음성을 먼저 고르고, 그런 음성이 없을 때만 나머지를 쓴다
export function pickVoice(voices, lang) {
  const want = lang.toLowerCase();
  const score = (v) =>
    (ODD_VOICES.test(v.name) ? 0 : 16) +
    (v.lang.toLowerCase().replace('_', '-').startsWith(want) ? 8 : 0) +
    (v.default ? 4 : 0) +
    (/^Samantha\b/.test(v.name) ? 2 : 0) +
    (/^en[-_]US/i.test(v.lang) ? 1 : 0);
  return voices
    .filter((v) => v.localService && v.lang.toLowerCase().startsWith(want.slice(0, 2)))
    .reduce((best, v) => (!best || score(v) > score(best) ? v : best), null);
}

// 이 컴퓨터에 설치된 음성만 쓴다. 브라우저가 주는 온라인 음성은 읽을 글을 그 회사 서버로 보낸다.
export async function localVoice(lang) {
  if (!synth) return null;
  if (!synth.getVoices().length) {
    await new Promise((resolve) => {
      synth.addEventListener('voiceschanged', resolve, { once: true });
      setTimeout(resolve, 1000);
    });
  }
  return pickVoice(synth.getVoices(), lang);
}

export function speak(text, voice, { onend, onerror } = {}) {
  const utter = new SpeechSynthesisUtterance(text);
  utter.voice = voice;
  utter.lang = voice.lang;
  utter.rate = 1.12;
  utter.onend = onend || null;
  utter.onerror = onerror || null;
  synth.speak(utter);
}

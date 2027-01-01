/**
 * 한글(HWP)처럼 좌표를 줄여 그리거나 q 안에 여러 글자를 겹쳐 넣은 쪽에서 글자 조각을 하나하나 찾는다.
 *
 * 돌려주는 것
 *  - runs: 글자 조각. raw는 좌표, 자르기, 색, 글꼴을 모두 지녀 홀로 그릴 수 있다
 *  - rest: 글자를 뺀 나머지 그림
 *  - tagInPlace(tagOf): 원본 명령의 순서와 내용을 그대로 두고 이름표만 끼운 내용
 *
 * 확실히 아는 구조만 다룬다. 모르는 것이 하나라도 있으면 null을 돌려주고, 부른 쪽은 쪽을 그림으로 저장한다.
 */
const TOKEN = /%[^\r\n]*|\((?:\\[\s\S]|[^\\()])*\)|<<|>>|<[0-9A-Fa-f\s]*>|\/[^\s/<>[\](){}%]*|[[\]]|[^\s/<>[\](){}%]+|\S/g;
const NUMBER = /^[-+]?(?:\d+\.?\d*|\.\d+)$/;

// 마지막에 정한 값만 남는 상태. 값은 서로를 대신하는 묶음의 이름
const STATE = {
  g: 'fill', rg: 'fill', k: 'fill', cs: 'fill', sc: 'fill+', scn: 'fill+',
  G: 'stroke', RG: 'stroke', K: 'stroke', CS: 'stroke', SC: 'stroke+', SCN: 'stroke+',
  w: 'w', J: 'J', j: 'j', M: 'M', d: 'd', ri: 'ri', i: 'i',
  Tc: 'Tc', Tw: 'Tw', Tz: 'Tz', TL: 'TL', Tf: 'Tf', Tr: 'Tr', Ts: 'Ts',
};
const OPERANDS = { cm: 6, Tm: 6, Td: 2, TD: 2, TL: 1 };
const PATH = new Set(['m', 'l', 'c', 'v', 'y', 'h', 're']);
const PAINT = new Set(['S', 's', 'f', 'F', 'f*', 'B', 'B*', 'b', 'b*', 'n']);

const IDENTITY = [1, 0, 0, 1, 0, 0];
// a를 먼저, b를 나중에 적용한다
const multiply = (a, b) => [
  a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3],
  a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
  a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5],
];
const fontOf = (state) => state.set.get('Tf')?.slice(1).split(' ')[0];
const num = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(6));

export function splitTextRuns(stream, { isForm = () => true } = {}) {
  // 원본 명령을 순서대로 담는다. run: 글자 조각의 번호, paint: 무언가 그린 명령, text: 글자를 뺄 때 함께 뺄 명령
  const script = [];
  const runs = [];
  const stack = [];
  // place: 좌표와 자르기(순서가 중요하다). set: 그 밖의 상태
  let state = { ctm: IDENTITY, place: [], set: new Map(), leading: 0 };
  let args = [];
  let path = [];
  let clip = '';
  let text = null; // BT 안에서만 있다
  let run = null;
  let arrays = 0;

  for (const [token] of stream.matchAll(TOKEN)) {
    if (token[0] === '%') continue;
    if (token === '[') arrays++;
    else if (token === ']') arrays--;
    if (arrays || NUMBER.test(token) || /^[(</\]]/.test(token)) {
      args.push(token);
      continue;
    }
    const op = [...args, token].join(' ');
    const count = OPERANDS[token];
    const values = count ? args.map(Number) : null;
    if (count && (values.length !== count || values.some(Number.isNaN))) return null;
    args = [];

    if (path.length && !PATH.has(token) && !PAINT.has(token) && token !== 'W' && token !== 'W*') return null;

    if (STATE[token]) {
      const key = STATE[token];
      // 글자를 그림이나 자르기로 쓰는 쪽은 다루지 않는다
      if (token === 'Tr' && !/^[0-3] /.test(op)) return null;
      if (token === 'TL') state.leading = values[0];
      if (key === 'fill' || key === 'stroke') state.set.delete(`${key}+`);
      state.set.delete(key);
      state.set.set(key, op);
      // ET 뒤에도 남는 상태이므로 나머지에도 그대로 둔다
      script.push({ op });
      run?.shows.push(op); // 줄 가운데에서 글꼴이나 색만 바꾼 것
    } else if (token === 'gs') {
      state.set.delete(op);
      state.set.set(op, op);
      script.push({ op });
      run?.shows.push(op);
    } else if (token === 'BT') {
      if (text) return null;
      text = { matrix: IDENTITY };
      script.push({ op, text: true });
      run = null;
    } else if (token === 'ET') {
      if (!text) return null;
      text = null;
      script.push({ op, text: true });
      run = null;
    } else if (text) {
      if (token === 'Tm') text.matrix = values;
      else if (token === 'Td' || token === 'TD') {
        if (token === 'TD') {
          state.leading = -values[1];
          state.set.delete('TL');
          state.set.set('TL', `${num(-values[1])} TL`);
        }
        text.matrix = multiply([1, 0, 0, 1, ...values], text.matrix);
      } else if (token === 'T*') text.matrix = multiply([1, 0, 0, 1, 0, -state.leading], text.matrix);
      else if (token === 'TJ' || token === 'Tj') {
        if (run) {
          run.pieces++;
          run.fonts.add(fontOf(state));
          run.shows.push(op); // 자리를 새로 잡지 않았으면 앞 글자에 이어진다
          script.push({ op, run: runs.length - 1, text: true });
          continue;
        }
        const [, , , , x, y] = multiply(text.matrix, state.ctm);
        run = { x, y, pieces: 1, fonts: new Set([fontOf(state)]), before: [...state.place, ...state.set.values()], matrix: text.matrix, shows: [op] };
        runs.push(run);
        script.push({ op, run: runs.length - 1, text: true });
        continue;
      } else return null;
      script.push({ op, text: true });
      run = null;
    } else if (token === 'q') {
      stack.push(state);
      state = { ...state, place: [...state.place], set: new Map(state.set) };
      script.push({ op });
    } else if (token === 'Q') {
      if (!stack.length) return null;
      state = stack.pop();
      script.push({ op });
    } else if (token === 'cm') {
      state.ctm = multiply(values, state.ctm);
      state.place.push(op);
      script.push({ op });
    } else if (PATH.has(token)) {
      path.push(op);
    } else if (token === 'W' || token === 'W*') {
      clip = token;
    } else if (PAINT.has(token)) {
      const shape = clip ? [...path, clip] : path;
      if (clip) state.place.push(...shape, 'n');
      script.push({ op: [...shape, op].join('\n'), paint: token !== 'n' });
      path = [];
      clip = '';
    } else if (token === 'Do') {
      // 다른 곳에 담긴 내용에는 글자가 있을 수 있다
      if (isForm(op.slice(1, -3))) return null;
      script.push({ op, paint: true });
    } else return null; // sh, BI, BDC 등
  }
  if (text || stack.length || args.length || path.length) return null;

  const wrap = (ops) => ['q', ...ops, 'Q'].join('\n');
  return {
    rest: wrap(script.filter((s) => !s.text).map((s) => s.op)),
    runs: runs.map(({ x, y, pieces, fonts, before, matrix, shows }, index) => ({
      index,
      x,
      y,
      pieces, // 글자를 쓰는 명령의 수. 이름표도 이만큼 필요하다
      fonts,
      raw: wrap([...before, 'BT', `${matrix.map(num).join(' ')} Tm`, ...shows, 'ET']),
    })),
    // 글자를 쓰는 명령마다 tagOf(번호)가 여는 이름표를 돌려준다. 없으면 장식으로 표시하고, null이면 그 글자를 뺀다
    tagInPlace: (tagOf) =>
      wrap(script.flatMap(({ op, run: index, paint }) => {
        if (index === undefined) return paint ? ['/Artifact BMC', op, 'EMC'] : [op];
        const tag = tagOf(index);
        return tag === null ? [] : [tag || '/Artifact BMC', op, 'EMC'];
      })),
  };
}

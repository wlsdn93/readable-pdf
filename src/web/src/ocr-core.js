// 그림에서 글자를 읽는다. PP-OCRv5의 두 모델을 쓴다: 글줄이 있는 곳을 찾고(det), 글줄마다 읽는다(rec).
// 실행 엔진(ort)은 밖에서 받는다. 브라우저에서는 워커가, 시험에서는 Node가 넘긴다.

const DET_LONG = 1600;  // 찾기용 그림의 긴 변. 모델 기본값 960은 A4 본문 글자에는 너무 작다
const DET_MEAN = [0.406, 0.456, 0.485]; // 모델이 BGR 순서로 배웠다
const DET_STD = [0.225, 0.224, 0.229];
const DET_ON = 0.3;
const DET_KEEP = 0.6;
const UNCLIP = 1.5;
const REC_H = 48;
const REC_MAX_W = 3200;
const SPACE_GAP = 11; // 높이 48 기준의 빈 폭. 예시 문서의 깨끗한 스캔과 흐린 스캔에서 모두 가장 정확했던 값

// 겹선형 보간으로 일부를 잘라 크기를 바꾼다. 줄일 때는 면적 평균을 써서 가는 획이 끊기지 않게 한다
function resample({ data, width, height }, x0, y0, w, h, outW, outH, write) {
  const sx = w / outW;
  const sy = h / outH;
  for (let oy = 0; oy < outH; oy++) {
    const top = y0 + oy * sy;
    const rows = Math.max(1, Math.round(sy));
    for (let ox = 0; ox < outW; ox++) {
      const left = x0 + ox * sx;
      const cols = Math.max(1, Math.round(sx));
      let r = 0;
      let g = 0;
      let b = 0;
      for (let j = 0; j < rows; j++) {
        for (let i = 0; i < cols; i++) {
          const fx = Math.min(width - 1, Math.max(0, left + ((i + 0.5) * sx) / cols - 0.5));
          const fy = Math.min(height - 1, Math.max(0, top + ((j + 0.5) * sy) / rows - 0.5));
          const ix = Math.floor(fx);
          const iy = Math.floor(fy);
          const ax = fx - ix;
          const ay = fy - iy;
          const p = (iy * width + ix) * 4;
          const q = ix + 1 < width ? p + 4 : p;
          const d = iy + 1 < height ? width * 4 : 0;
          const mix = (c) =>
            (data[p + c] * (1 - ax) + data[q + c] * ax) * (1 - ay) + (data[p + d + c] * (1 - ax) + data[q + d + c] * ax) * ay;
          r += mix(0);
          g += mix(1);
          b += mix(2);
        }
      }
      const n = rows * cols;
      write(oy * outW + ox, r / n, g / n, b / n);
    }
  }
}

// 가운데를 중심으로 돌린다. 빈 곳은 흰색
function rotate({ data, width, height }, slope) {
  const out = new Uint8ClampedArray(data.length).fill(255);
  const len = Math.hypot(1, slope);
  const cos = 1 / len;
  const sin = slope / len;
  const cx = width / 2;
  const cy = height / 2;
  for (let y = 0, k = 0; y < height; y++) {
    for (let x = 0; x < width; x++, k += 4) {
      const fx = cx + (x - cx) * cos - (y - cy) * sin;
      const fy = cy + (x - cx) * sin + (y - cy) * cos;
      const ix = Math.floor(fx);
      const iy = Math.floor(fy);
      if (ix < 0 || iy < 0 || ix >= width - 1 || iy >= height - 1) continue;
      const ax = fx - ix;
      const ay = fy - iy;
      const p = (iy * width + ix) * 4;
      const q = p + width * 4;
      for (let c = 0; c < 3; c++) {
        out[k + c] = (data[p + c] * (1 - ax) + data[p + 4 + c] * ax) * (1 - ay) + (data[q + c] * (1 - ax) + data[q + 4 + c] * ax) * ay;
      }
    }
  }
  return { data: out, width, height };
}

// 긴 글줄들의 기울기 가운데 값. 몇 줄이 튀어도 흔들리지 않는다
function skewOf(boxes) {
  const long = boxes.filter((b) => b.width > b.height * 4).map((b) => b.slope).sort((a, b) => a - b);
  return long.length >= 3 ? long[long.length >> 1] : 0;
}

// 확률 지도에서 이어진 덩어리를 찾아 글줄 상자로 만든다
function boxesFrom(prob, w, h) {
  const seen = new Uint8Array(w * h);
  const stack = [];
  const boxes = [];
  for (let s = 0; s < prob.length; s++) {
    if (seen[s] || prob[s] <= DET_ON) continue;
    let [minX, maxX, minY, maxY, sum, n] = [w, 0, h, 0, 0, 0];
    let [sx, sy, sxx, sxy] = [0, 0, 0, 0];
    stack.push(s);
    seen[s] = 1;
    while (stack.length) {
      const k = stack.pop();
      const x = k % w;
      const y = (k - x) / w;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      sum += prob[k];
      n++;
      sx += x;
      sy += y;
      sxx += x * x;
      sxy += x * y;
      if (x > 0 && !seen[k - 1] && prob[k - 1] > DET_ON) { seen[k - 1] = 1; stack.push(k - 1); }
      if (x < w - 1 && !seen[k + 1] && prob[k + 1] > DET_ON) { seen[k + 1] = 1; stack.push(k + 1); }
      if (y > 0 && !seen[k - w] && prob[k - w] > DET_ON) { seen[k - w] = 1; stack.push(k - w); }
      if (y < h - 1 && !seen[k + w] && prob[k + w] > DET_ON) { seen[k + w] = 1; stack.push(k + w); }
    }
    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    if (bh < 3 || bw < 3 || sum / n < DET_KEEP) continue;
    // 모델은 글줄을 실제보다 얇게 표시하므로 둘레를 넓힌다
    const grow = (bw * bh * UNCLIP) / (2 * (bw + bh));
    boxes.push({ x: minX - grow, y: minY - grow, width: bw + 2 * grow, height: bh + 2 * grow, slope: (n * sxy - sx * sy) / (n * sxx - sx * sx || 1) });
  }
  return boxes;
}

// 세로줄마다 글자의 획이 있는지 본다. 종이와 잉크의 밝기는 줄마다 다르므로 그 줄에서 정한다
function inkColumns(light, w) {
  const sorted = Float32Array.from(light).sort();
  const ink = sorted[Math.floor(sorted.length * 0.02)];
  const paper = sorted[Math.floor(sorted.length * 0.7)];
  const limit = (ink + paper) / 2;
  const columns = new Uint8Array(w);
  for (let x = 0; x < w; x++) {
    let dark = 0;
    for (let y = 5; y < REC_H - 5; y++) if ((light[y * w + x] < limit) !== (ink > paper)) dark++;
    columns[x] = dark > 0 ? 1 : 0;
  }
  return columns;
}

// 두 글자 사이에서 가장 넓은 빈 폭
function widestGap(columns, from, to) {
  let best = 0;
  let run = 0;
  for (let x = Math.max(0, Math.floor(from)); x <= Math.min(columns.length - 1, to); x++) {
    run = columns[x] ? 0 : run + 1;
    if (run > best) best = run;
  }
  return best;
}

// 이 모델은 문장 부호 뒤의 띄어쓰기를 자주 빠뜨린다. 한글 뒤에 온 부호만 고친다 (1,135.5 같은 수는 그대로)
const tidy = (text) => text.normalize('NFC').replace(/([가-힣][,.])(?=[가-힣A-Za-z0-9])/g, '$1 ').trim();

export function createOcr(ort, det, rec, chars) {
  const alphabet = ['', ...chars, ' '];

  async function findLines(image) {
    const scale = Math.min(2, DET_LONG / Math.max(image.width, image.height));
    const w = Math.max(32, Math.round((image.width * scale) / 32) * 32);
    const h = Math.max(32, Math.round((image.height * scale) / 32) * 32);
    const input = new Float32Array(3 * w * h);
    resample(image, 0, 0, image.width, image.height, w, h, (k, r, g, b) => {
      input[k] = (b / 255 - DET_MEAN[0]) / DET_STD[0];
      input[k + w * h] = (g / 255 - DET_MEAN[1]) / DET_STD[1];
      input[k + 2 * w * h] = (r / 255 - DET_MEAN[2]) / DET_STD[2];
    });
    const out = await det.run({ [det.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, h, w]) });
    const kx = image.width / w;
    const ky = image.height / h;
    return boxesFrom(out[det.outputNames[0]].data, w, h)
      .map((b) => {
        const x = Math.max(0, b.x * kx);
        const y = Math.max(0, b.y * ky);
        return { x, y, slope: b.slope * (ky / kx), width: Math.min(image.width - x, b.width * kx), height: Math.min(image.height - y, b.height * ky) };
      })
      .sort((a, b) => a.y - b.y || a.x - b.x);
  }

  async function readLine(image, box) {
    const w = Math.max(16, Math.min(REC_MAX_W, Math.ceil((box.width / box.height) * REC_H)));
    const input = new Float32Array(3 * w * REC_H);
    const light = new Float32Array(w * REC_H);
    resample(image, box.x, box.y, box.width, box.height, w, REC_H, (k, r, g, b) => {
      light[k] = (r + g + b) / 3;
      input[k] = b / 127.5 - 1;
      input[k + w * REC_H] = g / 127.5 - 1;
      input[k + 2 * w * REC_H] = r / 127.5 - 1;
    });
    const out = (await rec.run({ [rec.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, REC_H, w]) }))[rec.outputNames[0]];
    const [, steps, classes] = out.dims;
    const letters = []; // { ch, x }
    let sum = 0;
    let n = 0;
    let low = 1;
    let prev = 0;
    for (let s = 0; s < steps; s++) {
      let best = 0;
      let p = -1;
      for (let c = 0, k = s * classes; c < classes; c++, k++) if (out.data[k] > p) { p = out.data[k]; best = c; }
      if (best && best !== prev) {
        letters.push({ ch: alphabet[best] ?? '', x: ((s + 0.5) * w) / steps });
        sum += p;
        n++;
        if (p < low && alphabet[best] !== ' ') low = p;
      }
      prev = best;
    }
    // 모델은 흐린 글에서 띄어쓰기를 자주 놓친다. 글자 사이가 띄어쓰기만큼 비어 있으면 채운다
    const columns = inkColumns(light, w);
    let text = '';
    letters.forEach(({ ch, x }, i) => {
      const before = letters[i - 1];
      if (before && ch !== ' ' && before.ch !== ' ' && widestGap(columns, before.x, x) >= SPACE_GAP) text += ' ';
      text += ch;
    });
    // sure: 가장 자신 없는 글자의 확률. 한 글자만 틀려도 사람이 봐야 한다
    return { text: tidy(text), score: n ? sum / n : 0, sure: n ? low : 0 };
  }

  return {
    async read(image, onProgress = () => {}) {
      let boxes = await findLines(image);
      // 조금만 기울어도 긴 줄의 상자가 두꺼워지고 단과 표의 줄이 어긋난다. 바로 세운 뒤 다시 찾는다
      const skew = skewOf(boxes);
      if (Math.abs(skew) > 0.002) {
        image = rotate(image, skew);
        boxes = await findLines(image);
      }
      const lines = [];
      for (const [i, box] of boxes.entries()) {
        const line = await readLine(image, box);
        if (line.text && line.score >= 0.5) lines.push({ x: box.x, y: box.y, width: box.width, height: box.height, ...line });
        onProgress(i + 1, boxes.length);
      }
      return lines;
    },
  };
}

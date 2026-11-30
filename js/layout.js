// 페이지 이미지 다듬기: 2단 편집 찾아서 나누기, 스캔본 글자 선명하게

function grayOf(d, i) {
  return (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000;
}

/**
 * 2단 편집 페이지의 가운데 여백(또는 세로 구분선)을 찾아 나눌 위치(0~1)를 돌려줌. 못 찾으면 null.
 * 제목·머리말처럼 가운데를 가로지르는 줄이 조금 있어도 찾을 수 있게, 세로를 여러 띠로 나눠 판단함.
 */
export function findColumnSplit(canvas, { force = false } = {}) {
  const W = 480;
  const H = Math.max(1, Math.round((canvas.height * W) / canvas.width));
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff';
  g.fillRect(0, 0, W, H);
  g.drawImage(canvas, 0, 0, W, H);
  const d = g.getImageData(0, 0, W, H).data;
  const lum = new Uint8ClampedArray(W * H);
  const hist = new Uint32Array(256);
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    const l = grayOf(d, i);
    lum[p] = l;
    hist[l | 0]++;
  }
  // 종이 밝기: 밝은 쪽부터 40%의 픽셀이 차는 값
  let acc = 0;
  let paper = 255;
  for (let v = 255; v >= 0; v--) {
    acc += hist[v];
    if (acc >= W * H * 0.4) { paper = v; break; }
  }
  const thr = paper - Math.max(45, paper * 0.28);
  const top = Math.round(H * 0.06);
  const bottom = Math.round(H * 0.96);
  const BANDS = 24;
  const bandH = (bottom - top) / BANDS;
  const blank = new Float32Array(W);
  const full = new Float32Array(W);
  const density = new Float32Array(W);
  for (let x = 0; x < W; x++) {
    let blankBands = 0;
    let fullBands = 0;
    let inkTotal = 0;
    for (let b = 0; b < BANDS; b++) {
      const ys = Math.round(top + b * bandH);
      const ye = Math.round(top + (b + 1) * bandH);
      let ink = 0;
      for (let y = ys; y < ye; y++) if (lum[y * W + x] < thr) ink++;
      const h = Math.max(1, ye - ys);
      if (ink <= h * 0.02) blankBands++;
      if (ink >= h * 0.7) fullBands++;
      inkTotal += ink;
    }
    blank[x] = blankBands / BANDS;
    full[x] = fullBands / BANDS;
    density[x] = inkTotal / Math.max(1, bottom - top);
  }
  const avg = (a, b) => {
    let s = 0;
    for (let x = a; x < b; x++) s += density[x];
    return s / Math.max(1, b - a);
  };
  const left = avg(Math.round(W * 0.1), Math.round(W * 0.4));
  const right = avg(Math.round(W * 0.6), Math.round(W * 0.9));
  if (!force && (left < 0.006 || right < 0.006)) return null; // 한쪽에 글자가 거의 없으면 2단이 아님 (덜 찬 단은 인정)

  const lo = Math.round(W * 0.38);
  const hi = Math.round(W * 0.62);
  const gutter = (x) => blank[x] >= (force ? 0.6 : 0.85) || full[x] >= 0.55;
  let best = null;
  let start = null;
  for (let x = lo; x <= hi + 1; x++) {
    const gx = x <= hi && gutter(x);
    if (gx && start === null) start = x;
    if (!gx && start !== null) {
      const a = start;
      const b = x - 1;
      let hasLine = false;
      for (let k = a; k <= b; k++) if (full[k] >= 0.55) hasLine = true;
      const width = b - a + 1;
      const center = (a + b) / 2;
      const score = width + (hasLine ? 6 : 0) - Math.abs(center - W / 2) * 0.1;
      if (!best || score > best.score) best = { a, b, width, center, hasLine, score };
      start = null;
    }
  }
  if (!best) return force ? 0.5 : null;
  if (!best.hasLine && best.width < W * 0.012 && !force) return null; // 너무 좁은 틈은 단 사이가 아님
  // 왼쪽 단은 줄 끝이 들쭉날쭉해서 빈 곳이 넓게 잡히지만, 오른쪽 단은 시작선이 반듯함 → 오른쪽 단 바로 앞에서 자름
  const cut = best.b - Math.max(1, Math.round(best.width * 0.15));
  return (cut + 0.5) / W;
}

/** 캔버스의 가로 x0~x1(0~1) 부분만 잘라낸 새 캔버스 */
export function cropColumn(canvas, x0, x1) {
  const sx = Math.max(0, Math.round(x0 * canvas.width));
  const ex = Math.min(canvas.width, Math.round(x1 * canvas.width));
  const c = document.createElement('canvas');
  c.width = Math.max(1, ex - sx);
  c.height = canvas.height;
  c.getContext('2d').drawImage(canvas, sx, 0, c.width, canvas.height, 0, 0, c.width, canvas.height);
  return c;
}

/** 스캔본용: 흑백으로 바꾸고 종이는 하얗게, 글자는 진하게 (원본은 그대로 두고 새 캔버스로) */
export function enhancedCopy(canvas) {
  const c = document.createElement('canvas');
  c.width = canvas.width;
  c.height = canvas.height;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(canvas, 0, 0);
  const img = g.getImageData(0, 0, c.width, c.height);
  const d = img.data;
  const n = d.length / 4;
  const hist = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) hist[grayOf(d, i) | 0]++;
  let acc = 0;
  let lo = 0;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= n * 0.005) { lo = v; break; }
  }
  acc = 0;
  let paper = 255;
  for (let v = 255; v >= 0; v--) {
    acc += hist[v];
    if (acc >= n * 0.4) { paper = v; break; }
  }
  const range = Math.max(40, paper - lo);
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) {
    let t = (v - lo) / range;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    lut[v] = Math.round(255 * Math.pow(t, 1.25));
  }
  for (let i = 0; i < d.length; i += 4) {
    const v = lut[grayOf(d, i) | 0];
    d[i] = v;
    d[i + 1] = v;
    d[i + 2] = v;
  }
  g.putImageData(img, 0, 0);
  return c;
}

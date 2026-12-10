// 해설 칸 필기 판: 손가락·펜·마우스로 쓰고, 그림(PNG) 한 장으로 저장.
// 저장하는 그림의 가로 크기를 화면과 상관없이 고정해서, 휴대폰에서 쓴 필기가 PC에서도 같은 모양으로 보이게 함.
import { loadImage } from './util.js';

const W = 1200; // 저장 그림 가로(px)
const H_START = 800;
const H_STEP = 400;
const H_MAX = 3600;
export const INKS = { black: '#1f2430', red: '#dc2626', blue: '#2563eb' };

/**
 * canvas: 그릴 캔버스, dataUrl: 전에 저장한 필기(있으면 이어서 씀), onChange: 한 획 끝날 때마다
 * → { setInk, setEraser, undo, clear, grow, dirty, markSaved, exportImage }
 */
export async function createNotePad(canvas, { dataUrl = null, onChange } = {}) {
  const base = dataUrl ? await loadImage(dataUrl).catch(() => null) : null; // 전에 쓴 필기
  let height = Math.min(H_MAX, Math.max(H_START, base ? base.naturalHeight + 240 : 0)); // 이어 쓸 자리를 남김
  canvas.width = W;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const ops = []; // 그린 획과 '모두 지우기' — 되돌리기는 하나씩 빼고 다시 그림
  let ink = INKS.black;
  let eraser = false;
  let current = null;
  let penSeen = false;
  let dirty = false;

  const drawStroke = (s, from = 1) => {
    ctx.save();
    ctx.globalCompositeOperation = s.eraser ? 'destination-out' : 'source-over';
    ctx.strokeStyle = s.color;
    ctx.fillStyle = s.color;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const pts = s.pts;
    if (pts.length === 1 && from <= 1) {
      ctx.beginPath();
      ctx.arc(pts[0][0], pts[0][1], pts[0][2] / 2, 0, Math.PI * 2);
      ctx.fill();
    }
    for (let i = Math.max(1, from); i < pts.length; i++) {
      ctx.lineWidth = pts[i][2];
      ctx.beginPath();
      ctx.moveTo(pts[i - 1][0], pts[i - 1][1]);
      ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.stroke();
    }
    ctx.restore();
  };
  const redraw = () => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const lastClear = ops.map((o) => o.clear).lastIndexOf(true);
    if (base && lastClear < 0) ctx.drawImage(base, 0, 0);
    ops.slice(lastClear + 1).forEach((o) => drawStroke(o));
  };
  redraw();

  const pos = (e) => {
    const r = canvas.getBoundingClientRect();
    return [(e.clientX - r.left) * (canvas.width / r.width), (e.clientY - r.top) * (canvas.height / r.height)];
  };
  const widthOf = (e) => {
    if (eraser) return 46;
    const pressure = e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : 0.5;
    return 3 + pressure * 6; // 가로 1200 기준 3~9px
  };

  const down = (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.pointerType === 'pen' && !penSeen) {
      penSeen = true;
      canvas.style.touchAction = 'pan-y'; // 펜을 쓰면 손바닥·손가락 터치는 화면 넘기기로 (필기 안 됨)
    }
    if (e.pointerType === 'touch' && penSeen) return;
    e.preventDefault();
    try { canvas.setPointerCapture(e.pointerId); } catch { /* 무시 */ }
    const [x, y] = pos(e);
    current = { pointerId: e.pointerId, eraser, color: ink, pts: [[x, y, widthOf(e)]] };
    drawStroke(current, 0);
  };
  const move = (e) => {
    if (!current || e.pointerId !== current.pointerId) return;
    e.preventDefault();
    const list = e.getCoalescedEvents?.();
    for (const ev of list?.length ? list : [e]) {
      const [x, y] = pos(ev);
      current.pts.push([x, y, widthOf(ev)]);
    }
    drawStroke(current, Math.max(1, current.pts.length - (list?.length || 1)));
  };
  const up = (e) => {
    if (!current || (e && e.pointerId !== current.pointerId)) return;
    const { pointerId, ...stroke } = current;
    ops.push(stroke);
    current = null;
    dirty = true;
    onChange?.();
  };
  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);

  /** 다 쓴 아래쪽 빈 곳은 잘라서 저장. 아무것도 없으면 null */
  function exportImage() {
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let last = -1;
    for (let y = canvas.height - 1; y >= 0 && last < 0; y--) {
      const row = y * canvas.width * 4;
      for (let x = 3; x < canvas.width * 4; x += 4) {
        if (data[row + x]) { last = y; break; }
      }
    }
    if (last < 0) return null;
    const h = Math.min(canvas.height, Math.max(160, last + 48));
    const out = document.createElement('canvas');
    out.width = canvas.width;
    out.height = h;
    out.getContext('2d').drawImage(canvas, 0, 0);
    return { dataUrl: out.toDataURL('image/png'), w: out.width, h };
  }

  return {
    setInk(name) { ink = INKS[name] || INKS.black; eraser = false; },
    setEraser() { eraser = true; },
    get eraser() { return eraser; },
    undo() {
      if (!ops.length) return false;
      ops.pop();
      redraw();
      dirty = true;
      onChange?.();
      return true;
    },
    clear() {
      ops.push({ clear: true });
      redraw();
      dirty = true;
      onChange?.();
    },
    grow() {
      if (height >= H_MAX) return false;
      height = Math.min(H_MAX, height + H_STEP);
      canvas.height = height; // 크기를 바꾸면 지워지므로 다시 그림
      redraw();
      return true;
    },
    canUndo: () => ops.length > 0,
    dirty: () => dirty,
    markSaved() { dirty = false; },
    exportImage,
    destroy() {
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('pointercancel', up);
    },
  };
}

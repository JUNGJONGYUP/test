// 원본 페이지 보기 + 그림 영역 잘라내기
import * as db from './db.js';
import { openPdf, renderPage } from './pdfutil.js';
import { cropCanvas, normalizeImage } from './util.js';
import { toast } from './ui.js';

const docCache = new Map();

/** 이 기기에 저장된 원본 파일(PDF·사진)을 페이지 단위로 열기. 없으면 null */
export async function openDoc(fileId) {
  if (!fileId) return null;
  if (!docCache.has(fileId)) {
    docCache.set(fileId, (async () => {
      const rec = await db.getFile(fileId);
      if (!rec?.blob) return null;
      const type = rec.type || rec.blob.type || '';
      if (type === 'application/pdf' || /\.pdf$/i.test(rec.name || '')) {
        const pdf = await openPdf(await rec.blob.arrayBuffer());
        return { rec, pageCount: pdf.numPages, render: (n, side) => renderPage(pdf, n, side) };
      }
      if (type.startsWith('image/')) {
        return { rec, pageCount: 1, render: async (n, side) => (await normalizeImage(rec.blob, side)).canvas };
      }
      return null;
    })());
  }
  try {
    const doc = await docCache.get(fileId);
    if (!doc) docCache.delete(fileId);
    return doc;
  } catch (e) {
    docCache.delete(fileId);
    throw e;
  }
}

export function forgetDoc(fileId) {
  docCache.delete(fileId);
}

export async function hasOriginal(fileId) {
  if (!fileId) return false;
  const rec = await db.getFile(fileId);
  return !!rec?.blob;
}

const clamp01 = (v) => Math.min(1, Math.max(0, v));

/** 전체 화면 페이지 보기. mode 'crop'이면 영역을 골라 {page, box, dataUrl, w, h} 반환 */
function openStage({ doc, page = 1, mode = 'view', box = null, labels = {} }) {
  return new Promise((resolve) => {
    const crop = mode === 'crop';
    const selHint = labels.hint || '그림 부분을 끌어서 선택하세요';
    const wrap = document.createElement('div');
    wrap.className = 'stage-wrap';
    wrap.innerHTML = `
      <div class="stage-bar">
        <button type="button" class="icon-btn" data-act="close" aria-label="닫기">✕</button>
        <button type="button" class="icon-btn ${doc.pageCount > 1 ? '' : 'hidden'}" data-act="prev" aria-label="이전 쪽">‹</button>
        <span class="stage-title"></span>
        <button type="button" class="icon-btn ${doc.pageCount > 1 ? '' : 'hidden'}" data-act="next" aria-label="다음 쪽">›</button>
        <button type="button" class="icon-btn" data-act="out" aria-label="축소">－</button>
        <button type="button" class="icon-btn" data-act="in" aria-label="확대">＋</button>
        ${crop ? '<button type="button" class="icon-btn on" data-act="mode" title="선택 ↔ 이동">✂</button>' : ''}
      </div>
      <div class="stage"><div class="stage-inner ${crop ? 'crop' : ''}"><div class="sel" hidden></div></div></div>
      ${crop ? `<div class="stage-foot">
        <span class="hint">${selHint}</span>
        <button type="button" class="btn btn-sm" data-act="close">${labels.cancel || '취소'}</button>
        <button type="button" class="btn btn-sm btn-primary" data-act="save" disabled>${labels.save || '이 부분 저장'}</button>
      </div>` : ''}`;
    document.body.appendChild(wrap);
    const stageEl = wrap.querySelector('.stage');
    const inner = wrap.querySelector('.stage-inner');
    const sel = wrap.querySelector('.sel');
    const titleEl = wrap.querySelector('.stage-title');
    const saveBtn = wrap.querySelector('[data-act="save"]');
    const hint = wrap.querySelector('.hint');
    let canvas = null;
    let zoom = 1;
    let cur = page;
    let selecting = crop;
    let start = null;
    let rect = Array.isArray(box) && box.length === 4 ? { y0: box[0] / 1000, x0: box[1] / 1000, y1: box[2] / 1000, x1: box[3] / 1000 } : null;
    let rectPage = rect ? page : null;
    if (saveBtn && rect) saveBtn.disabled = false;

    const layout = () => {
      if (!canvas) return;
      const w = Math.round(Math.max(200, stageEl.clientWidth - 24) * zoom);
      canvas.style.width = w + 'px';
      canvas.style.height = Math.round((w * canvas.height) / canvas.width) + 'px';
    };
    const drawSel = () => {
      if (!rect || rectPage !== cur || !canvas) { sel.hidden = true; return; }
      sel.hidden = false;
      sel.style.left = rect.x0 * 100 + '%';
      sel.style.top = rect.y0 * 100 + '%';
      sel.style.width = (rect.x1 - rect.x0) * 100 + '%';
      sel.style.height = (rect.y1 - rect.y0) * 100 + '%';
    };
    const load = async (n) => {
      cur = Math.min(doc.pageCount, Math.max(1, n));
      titleEl.textContent = doc.pageCount > 1 ? `${cur} / ${doc.pageCount}쪽` : labels.title || '원본';
      if (canvas) { canvas.remove(); canvas.width = canvas.height = 0; canvas = null; }
      const spin = document.createElement('div');
      spin.className = 'spinner';
      inner.prepend(spin);
      try {
        canvas = await doc.render(cur, 2400);
      } catch {
        toast('페이지를 그리지 못했어요', 'err');
      }
      spin.remove();
      if (!canvas) return;
      inner.prepend(canvas);
      layout();
      drawSel();
      if (saveBtn) saveBtn.disabled = !(rect && rectPage === cur);
    };
    const close = (v) => {
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', layout);
      if (canvas) canvas.width = canvas.height = 0;
      wrap.remove();
      resolve(v);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') close(null);
      else if (e.key === 'ArrowLeft') load(cur - 1);
      else if (e.key === 'ArrowRight') load(cur + 1);
    };
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', layout);

    wrap.addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (!act) return;
      if (act === 'close') close(null);
      else if (act === 'prev') load(cur - 1);
      else if (act === 'next') load(cur + 1);
      else if (act === 'in') { zoom = Math.min(4, zoom * 1.3); layout(); }
      else if (act === 'out') { zoom = Math.max(0.4, zoom / 1.3); layout(); }
      else if (act === 'mode') {
        selecting = !selecting;
        e.target.closest('[data-act]').classList.toggle('on', selecting);
        e.target.closest('[data-act]').textContent = selecting ? '✂' : '✋';
        inner.classList.toggle('crop', selecting);
        if (hint) hint.textContent = selecting ? selHint : '이동 모드: 화면을 밀거나 확대해서 위치를 맞춘 뒤 ✋를 눌러 선택 모드로';
      } else if (act === 'save') {
        if (!canvas || !rect) return;
        const out = cropCanvas(canvas, rect.x0, rect.y0, rect.x1, rect.y1);
        close({ page: cur, box: [rect.y0, rect.x0, rect.y1, rect.x1].map((v) => Math.round(v * 1000)), ...out });
      }
    });

    if (crop) {
      const pos = (e) => {
        const r = canvas.getBoundingClientRect();
        return { x: clamp01((e.clientX - r.left) / r.width), y: clamp01((e.clientY - r.top) / r.height) };
      };
      inner.addEventListener('pointerdown', (e) => {
        if (!selecting || !canvas) return;
        e.preventDefault();
        start = pos(e);
        rect = { x0: start.x, y0: start.y, x1: start.x, y1: start.y };
        rectPage = cur;
        try { inner.setPointerCapture(e.pointerId); } catch {}
        drawSel();
      });
      inner.addEventListener('pointermove', (e) => {
        if (!start || !canvas) return;
        const p = pos(e);
        rect = { x0: Math.min(start.x, p.x), y0: Math.min(start.y, p.y), x1: Math.max(start.x, p.x), y1: Math.max(start.y, p.y) };
        drawSel();
      });
      const end = () => {
        if (!start) return;
        start = null;
        const ok = rect && rect.x1 - rect.x0 > 0.01 && rect.y1 - rect.y0 > 0.01;
        if (!ok) { rect = null; drawSel(); }
        saveBtn.disabled = !ok;
      };
      inner.addEventListener('pointerup', end);
      inner.addEventListener('pointercancel', end);
    }
    load(page);
  });
}

export async function viewOriginal(fileId, page) {
  let doc = null;
  try { doc = await openDoc(fileId); } catch (e) { toast(e.message, 'err'); return; }
  if (!doc) { toast('이 기기에는 원본 파일이 없어요. 문제집 화면에서 원본을 연결할 수 있어요.', 'err', 3800); return; }
  await openStage({ doc, page: page || 1, mode: 'view' });
}

/** 사진(Blob)에서 필요한 부분만 고르기 → {dataUrl, w, h, box} 또는 null(취소) */
export function cropImage(blob, labels = {}) {
  const doc = { pageCount: 1, render: async (n, side) => (await normalizeImage(blob, side)).canvas };
  return openStage({ doc, page: 1, mode: 'crop', labels });
}

/** 원본에서 그림 영역 고르기 → {page, box, dataUrl, w, h} 또는 null */
export async function cropFromOriginal(fileId, page, box = null) {
  let doc = null;
  try { doc = await openDoc(fileId); } catch (e) { toast(e.message, 'err'); return null; }
  if (!doc) { toast('이 기기에는 원본 파일이 없어요. 문제집 화면에서 원본을 연결해 주세요.', 'err', 3800); return null; }
  return openStage({ doc, page: page || 1, mode: 'crop', box });
}

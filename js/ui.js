// 토스트·모달 같은 화면 공용 요소
import { esc } from './util.js';

export function toast(msg, type = 'info', ms = 2600) {
  const box = document.getElementById('toasts');
  if (!box) return;
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = msg;
  box.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 250);
  }, ms);
}

/**
 * 모달 열기. actions: [{label, value, primary, danger, onClick(bodyEl) → false면 닫지 않음}]
 * value가 함수면 value(bodyEl)의 결과로 닫힘. 바깥/✕/Esc는 null.
 */
export function openModal({ title = '', body = '', actions = [{ label: '닫기', value: null }], wide = false, onMount, dismissible = true } = {}) {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'modal-wrap';
    wrap.innerHTML = `
      <div class="modal ${wide ? 'modal-wide' : ''}" role="dialog" aria-modal="true">
        ${title ? `<div class="modal-head"><h3>${esc(title)}</h3><button type="button" class="icon-btn" data-close aria-label="닫기">✕</button></div>` : ''}
        <div class="modal-body"></div>
        ${actions.length ? `<div class="modal-actions">${actions.map((a, i) => `<button type="button" class="btn ${a.primary ? 'btn-primary' : ''} ${a.danger ? 'btn-danger' : ''}" data-i="${i}">${esc(a.label)}</button>`).join('')}</div>` : ''}
      </div>`;
    const bodyEl = wrap.querySelector('.modal-body');
    if (typeof body === 'string') bodyEl.innerHTML = body;
    else if (body) bodyEl.appendChild(body);

    let closed = false;
    const close = (v) => {
      if (closed) return;
      closed = true;
      wrap.classList.remove('show');
      document.removeEventListener('keydown', onKey);
      setTimeout(() => wrap.remove(), 180);
      resolve(v);
    };
    const onKey = (e) => { if (e.key === 'Escape' && dismissible) close(null); };
    wrap.addEventListener('click', async (e) => {
      if (dismissible && (e.target === wrap || e.target.closest('[data-close]'))) return close(null);
      const b = e.target.closest('.modal-actions [data-i]');
      if (!b || !wrap.contains(b)) return;
      const a = actions[+b.dataset.i];
      if (a.onClick) {
        const r = await a.onClick(bodyEl);
        if (r === false) return;
      }
      close(typeof a.value === 'function' ? a.value(bodyEl) : a.value);
    });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(wrap);
    requestAnimationFrame(() => wrap.classList.add('show'));
    onMount?.(bodyEl, close);
  });
}

export function confirmDialog(message, { ok = '확인', cancel = '취소', danger = false, title = '' } = {}) {
  return openModal({
    title,
    body: `<p style="white-space:pre-line">${esc(message)}</p>`,
    actions: [
      { label: cancel, value: false },
      { label: ok, value: true, primary: !danger, danger },
    ],
  }).then((v) => v === true);
}

export function alertDialog(message, { title = '', ok = '확인' } = {}) {
  return openModal({
    title,
    body: `<p style="white-space:pre-line">${esc(message)}</p>`,
    actions: [{ label: ok, value: true, primary: true }],
  });
}

export function promptDialog(title, { value = '', placeholder = '', ok = '확인', type = 'text', hint = '' } = {}) {
  return openModal({
    title,
    body: `<input type="${type}" class="prompt-input" value="${esc(value)}" placeholder="${esc(placeholder)}">${hint ? `<div class="small muted" style="margin-top:6px">${esc(hint)}</div>` : ''}`,
    actions: [
      { label: '취소', value: null },
      { label: ok, primary: true, value: (b) => b.querySelector('.prompt-input').value },
    ],
    onMount: (b, close) => {
      const input = b.querySelector('.prompt-input');
      input.focus();
      input.select();
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') close(input.value); });
    },
  });
}

/** 이미지 크게 보기 */
export function zoomImage(src) {
  return openModal({
    wide: true,
    body: `<img class="zoom-img" src="${esc(src)}" alt="그림">`,
    actions: [{ label: '닫기', value: null }],
  });
}

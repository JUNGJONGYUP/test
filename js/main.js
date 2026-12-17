// 시험판 — 시작점: 화면 전환, 동기화 표시, 앱 설치(서비스워커)
import { $, $$, esc, debounce, fmtAgo } from './util.js';
import * as db from './db.js';
import * as sync from './sync.js';
import { getLeaveGuard, setLeaveGuard } from './router.js';
import { initInstall, installEvents } from './install.js';
import { adRoute } from './ads.js';
import home from './views/home.js';
import setView from './views/set.js';
import importer from './views/importer.js';
import editor from './views/editor.js';
import solve from './views/solve.js';
import wrong from './views/wrong.js';
import settings from './views/settings.js';
import note from './views/note.js';

// [주소 패턴, 화면, 이름(body[data-view]), 아래 탭]
const routes = [
  [/^#?\/?$/, home, 'home', 'home'],
  [/^#\/set\/([\w-]+)$/, setView, 'set', 'home'],
  [/^#\/import(?:\/([\w-]+))?$/, importer, 'import', 'home'],
  [/^#\/edit\/([\w-]+)(?:\/([\w-]+))?$/, editor, 'edit', 'home'],
  [/^#\/solve$/, solve, 'solve', ''],
  [/^#\/wrong$/, wrong, 'wrong', 'wrong'],
  [/^#\/note(?:\/([\w-]+))?$/, note, 'note', 'wrong'],
  [/^#\/settings$/, settings, 'settings', 'settings'],
];

let current = null;
let renderToken = 0;

async function route() {
  const hash = location.hash || '#/';
  const guard = getLeaveGuard();
  if (guard && current && hash !== current.hash) {
    const ok = await guard();
    if (!ok) {
      history.replaceState(null, '', current.hash);
      return;
    }
    setLeaveGuard(null);
  }
  await render(hash);
}

async function render(hash) {
  const token = ++renderToken;
  try { current?.cleanup?.(); } catch { /* 무시 */ }
  current = { hash, cleanup: null };
  let match = null;
  for (const [re, view, name, tab] of routes) {
    const m = hash.match(re);
    if (m) { match = { view, name, tab, args: m.slice(1) }; break; }
  }
  if (!match) { location.replace('#/'); return; }
  document.body.dataset.view = match.name;
  adRoute(match.name); // 다른 화면으로 옮기면 광고를 치움 (광고를 켰을 때만 의미 있음)
  $$('.tabbar a').forEach((a) => a.classList.toggle('active', a.dataset.tab === match.tab));
  const root = $('#view');
  root.innerHTML = '';
  const box = document.createElement('div'); // 화면마다 새 상자 → 늦게 끝난 이전 화면이 덮어쓰지 못함
  box.innerHTML = '<div class="empty"><div class="spinner"></div></div>';
  root.appendChild(box);
  window.scrollTo(0, 0);
  let cleanup = null;
  try {
    cleanup = await match.view(box, ...match.args);
  } catch (e) {
    console.error(e);
    box.innerHTML = `<div class="empty"><p>화면을 여는 중 문제가 생겼어요.</p><pre class="code">${esc(e?.message || e)}</pre><a class="btn" href="#/">홈으로</a></div>`;
  }
  if (token !== renderToken) { try { cleanup?.(); } catch { /* 무시 */ } return; }
  current.cleanup = cleanup;
}

// 앱 설치 기회(안드로이드·PC 크롬)는 일찍 올 수 있어서 시작하자마자 받아 둠
initInstall();
installEvents.addEventListener('change', () => {
  if (['home', 'settings'].includes(document.body.dataset.view) && !document.querySelector('.modal-wrap')) render(location.hash || '#/');
});

// 다른 기기에서 바뀐 내용이 들어오면 목록 화면은 새로 그림
db.events.addEventListener('remote-change', debounce(() => {
  const v = document.body.dataset.view;
  if (['home', 'wrong', 'set'].includes(v) && !document.querySelector('.modal-wrap, .stage-wrap')) render(location.hash || '#/');
}, 700));

// ---------- 동기화 표시 ----------
const BADGE = {
  'signed-out': ['☁ 백업·동기화', ''], // 계정은 선택이라 '로그인 필요'처럼 보이지 않게
  syncing: ['⟳ 동기화 중', 'busy'],
  ok: ['☁ 동기화됨', 'ok'],
  error: ['⚠ 동기화 오류', 'err'],
  offline: ['☁ 오프라인', ''],
};
function updateBadge(st) {
  const b = $('#syncBadge');
  if (!b) return;
  if (st.status === 'off') { b.hidden = true; return; }
  const [text, cls] = BADGE[st.status] || ['☁', ''];
  b.hidden = false;
  b.className = 'sync-badge' + (cls ? ' ' + cls : '');
  b.textContent = text;
  b.title = st.error || (st.lastSync ? `마지막 동기화: ${fmtAgo(st.lastSync)}` : '');
}
sync.syncEvents.addEventListener('status', (e) => updateBadge(e.detail));
$('#syncBadge')?.addEventListener('click', () => {
  location.hash = '#/settings';
  setTimeout(() => document.getElementById('sync-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 350);
});

window.addEventListener('beforeunload', (e) => {
  if (getLeaveGuard()) { e.preventDefault(); e.returnValue = ''; }
});

async function boot() {
  try {
    await db.openDB();
  } catch (e) {
    $('#view').innerHTML = `<div class="empty"><p>저장소를 열지 못했어요.</p><p class="small">${esc(e?.message || e)}</p></div>`;
    return;
  }
  navigator.storage?.persist?.().catch(() => {});
  window.addEventListener('hashchange', route);
  await route();
  sync.initSync();
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

boot();

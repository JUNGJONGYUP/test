// 홈: 문제집 목록
import * as db from '../db.js';
import { esc, fmtAgo, fmtClock } from '../util.js';
import { toast } from '../ui.js';
import { go } from '../router.js';
import { installState, isMobile, promptInstall } from '../install.js';
import { supportLinks } from '../support.js';

export default async function home(root) {
  const [sets, stats, settings, session] = await Promise.all([
    db.listSets(), db.getAllStats(), db.getSettings(), db.kvGet('session'),
  ]);
  const setIds = new Set(sets.map((s) => s.id));
  const bySet = new Map();
  for (const s of stats) {
    if (!setIds.has(s.setId)) continue;
    const a = bySet.get(s.setId) || { solved: 0, attempts: 0, correct: 0, wrong: 0 };
    if (s.attempts) a.solved++;
    a.attempts += s.attempts || 0;
    a.correct += s.correct || 0;
    if (s.inWrong) a.wrong++;
    bySet.set(s.setId, a);
  }
  const wrongTotal = [...bySet.values()].reduce((n, a) => n + a.wrong, 0);
  const resume = session && !session.finished && session.pids?.length ? session : null;
  const inst = installState();
  const showInstall = inst !== 'installed' && (inst === 'promptable' || isMobile()) && !(await db.kvGet('installDismissed'));

  root.innerHTML = `
    <div class="page-head">
      <h1>내 문제집</h1>
      <a class="btn btn-primary" href="#/import">＋ 문제집 추가</a>
    </div>
    ${showInstall ? `
      <div class="card quick">
        <div class="q-icon">📲</div>
        <div class="q-body">
          <div class="q-title">앱으로 설치하기</div>
          <div class="small muted">홈 화면에 아이콘이 생기고, 인터넷이 없어도 풀 수 있어요</div>
        </div>
        <button type="button" class="btn btn-primary btn-sm" data-act="install">설치</button>
        <button type="button" class="icon-btn" data-act="install-dismiss" aria-label="닫기" title="다시 보지 않기">✕</button>
      </div>` : ''}
    ${!settings.geminiKey ? '<div class="notice">AI로 문제집을 읽으려면 먼저 <a href="#/settings">설정</a>에서 무료 Gemini API 키를 넣어 주세요.</div>' : ''}
    ${resume ? `
      <div class="card quick">
        <div class="q-icon">▶️</div>
        <div class="q-body">
          <div class="q-title">이어 풀기</div>
          <div class="small muted">${esc(resume.title)} · ${Math.min(resume.index + 1, resume.pids.length)} / ${resume.pids.length}${resume.elapsedMs ? ` · ⏱ ${fmtClock(resume.elapsedMs)}` : ''}</div>
        </div>
        <a class="btn btn-primary btn-sm" href="#/solve">계속</a>
      </div>` : ''}
    ${wrongTotal ? `
      <a class="card quick" href="#/wrong">
        <div class="q-icon">📝</div>
        <div class="q-body">
          <div class="q-title">오답노트 ${wrongTotal}문제</div>
          <div class="small muted">틀린 문제만 다시 풀어 보세요</div>
        </div>
        <span class="btn btn-sm">복습 ›</span>
      </a>` : ''}
    ${sets.length ? `<div class="section-title">문제집 ${sets.length}개</div>${sets.map((s) => card(s, bySet.get(s.id))).join('')}` : emptyState()}
    ${footer()}
  `;
  root.querySelector('[data-act="sample"]')?.addEventListener('click', loadSample);
  root.querySelector('[data-act="install"]')?.addEventListener('click', () => promptInstall());
  root.querySelector('[data-act="install-dismiss"]')?.addEventListener('click', async (e) => {
    await db.kvSet('installDismissed', true);
    e.target.closest('.card')?.remove();
    toast('설정 → 앱에서 언제든 설치할 수 있어요');
  });
}

function card(s, a = { solved: 0, attempts: 0, correct: 0, wrong: 0 }) {
  const total = s.problemCount || 0;
  const pct = total ? Math.min(100, Math.round((a.solved / total) * 100)) : 0;
  const acc = a.attempts ? Math.round((a.correct / a.attempts) * 100) : null;
  return `
    <a class="card set-card" href="#/set/${esc(s.id)}">
      <div class="title">${esc(s.title)}</div>
      <div class="progress ${pct === 100 ? 'ok' : ''}"><i style="width:${pct}%"></i></div>
      <div class="meta">
        <span>문제 <b>${total}</b></span>
        <span>푼 문제 <b>${a.solved}</b> (${pct}%)</span>
        ${acc !== null ? `<span>정답률 <b>${acc}%</b></span>` : ''}
        ${a.wrong ? `<span class="st-bad">오답 <b class="st-bad">${a.wrong}</b></span>` : ''}
        ${s.lastStudiedAt ? `<span>${fmtAgo(s.lastStudiedAt)}</span>` : ''}
      </div>
    </a>`;
}

/** 맨 아래 작은 줄: 개발자 응원 링크(config.js에 넣었을 때만) · 개인정보처리방침 */
function footer() {
  const parts = [];
  const support = supportLinks();
  if (support.length) {
    parts.push(`☕ 개발자 응원하기: ${support.map((l) => `<a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.short)}</a>`).join(' · ')}`);
  }
  parts.push('<a href="privacy.html" target="_blank" rel="noopener">개인정보처리방침</a>');
  return `<p class="tiny muted" style="text-align:center;margin:28px 0 4px">${parts.join('<span aria-hidden="true">&nbsp;&nbsp;|&nbsp;&nbsp;</span>')}</p>`;
}

function emptyState() {
  return `
    <div class="card empty">
      <div class="big">📚</div>
      <h2>아직 문제집이 없어요</h2>
      <ol class="steps small" style="max-width:340px;margin:14px auto">
        <li><a href="#/settings">설정</a>에서 무료 Gemini API 키 넣기</li>
        <li><b>＋ 문제집 추가</b>로 PDF·Word 파일 올리기</li>
        <li>AI가 읽은 문제를 확인하고 풀기 시작!</li>
      </ol>
      <button type="button" class="btn" data-act="sample">예제 문제집으로 먼저 둘러보기</button>
    </div>`;
}

async function loadSample() {
  try {
    const res = await fetch('sample/sample-set.json');
    if (!res.ok) throw new Error('예제 파일을 찾지 못했어요');
    const id = await db.importSetJson(await res.json());
    toast('예제 문제집을 추가했어요', 'ok');
    go(`#/set/${id}`);
  } catch (e) {
    toast(e.message, 'err');
  }
}

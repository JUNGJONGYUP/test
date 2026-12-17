// 홈: 문제집 목록
import * as db from '../db.js';
import { esc, fmtAgo, fmtClock } from '../util.js';
import { toast } from '../ui.js';
import { go } from '../router.js';
import { installState, isMobile, promptInstall } from '../install.js';
import { supportLinks, contactInfo } from '../support.js';
import { showAd, hideAd } from '../ads.js';

export default async function home(root) {
  const [sets, stats, session] = await Promise.all([
    db.listSets(), db.getAllStats(), db.kvGet('session'),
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
  if (sets.length) showAd('home'); else hideAd(); // 처음 온 사람의 안내 화면에는 광고 없음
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

/** 맨 아래 작은 줄 두 개: 글 페이지(사용법·자주 묻는 질문·공부법) / 개발자 응원 링크(config.js에 넣었을 때만) · 개인정보처리방침 · 문의 */
function footer() {
  const sep = '<span aria-hidden="true">&nbsp;&nbsp;|&nbsp;&nbsp;</span>';
  const guides = [['guide.html', '사용법'], ['faq.html', '자주 묻는 질문'], ['study.html', '공부법']]
    .map(([href, label]) => `<a href="${href}" target="_blank" rel="noopener">${label}</a>`).join(sep);
  const parts = [];
  const support = supportLinks();
  if (support.length) {
    parts.push(`☕ 개발자 응원하기: ${support.map((l) => `<a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.short)}</a>`).join(' · ')}`);
  }
  parts.push('<a href="privacy.html" target="_blank" rel="noopener">개인정보처리방침</a>');
  const contact = contactInfo();
  if (contact) parts.push(`문의 <a href="${esc(contact.href)}">${esc(contact.email)}</a>`);
  return `<p class="tiny muted" style="text-align:center;margin:28px 0 2px">${guides}</p>
    <p class="tiny muted" style="text-align:center;margin:0 0 4px">${parts.join(sep)}</p>`;
}

/** 처음 온 사람에게: AI 키 없이도 되는 방법부터 */
function emptyState() {
  return `
    <div class="card empty">
      <div class="big">📚</div>
      <h2>아직 문제집이 없어요</h2>
      <p class="small" style="margin:6px 0 0">문제를 넣는 방법은 세 가지예요.</p>
      <ul class="steps small ways">
        <li><b>✍️ 붙여넣어 바로 등록</b> <span class="badge badge-ok">AI 키 없이</span><br>ChatGPT·Gemini·Claude 같은 채팅 AI에 앱의 명령어와 문제집 사진·PDF를 주고, 받은 결과를 붙여넣어요.</li>
        <li><b>📸 사진·파일을 AI가 읽어서 등록</b><br><a href="#/settings">설정</a>에 Gemini(무료)나 Claude API 키를 넣으면 앱이 직접 읽어요.</li>
        <li><b>📥 틀린 문제만 적어 두기</b><br>종이 문제집에서 틀린 문제와 답을 적어 두고 다시 풀어요.</li>
      </ul>
      <div class="row" style="justify-content:center">
        <a class="btn btn-primary" href="#/import">＋ 문제집 추가</a>
        <a class="btn" href="#/note">틀린 문제 적기</a>
      </div>
      <button type="button" class="btn btn-ghost btn-sm" data-act="sample" style="margin-top:10px">예제 문제집으로 먼저 둘러보기</button>
      <p class="tiny muted" style="margin:10px 0 0">처음이라면 <a href="guide.html" target="_blank" rel="noopener">사용법</a>과 <a href="study.html" target="_blank" rel="noopener">문제집 공부법</a>을 먼저 읽어 보세요.</p>
      ${movedNote()}
    </div>`;
}

/** 주소를 siheompan.com으로 옮긴 뒤 몇 달 동안만: 예전 주소에서 쓰던 사람에게 문제집 찾는 법 */
function movedNote() {
  const onNewSite = /(^|\.)siheompan\.com$/.test(location.hostname);
  if (!onNewSite || Date.now() >= Date.parse('2027-04-01T00:00:00+09:00')) return '';
  const contact = contactInfo('[시험판] 예전 주소 문제집');
  return `<p class="tiny muted" style="margin:16px 0 0">예전 주소(jungjongyup.github.io/test)에서 쓰던 문제집이 안 보이나요?
    그때 로그인해 두었다면 <a href="#/settings">설정</a>에서 같은 계정으로 로그인하고, 백업 파일이 있으면 설정 → 데이터 → [백업 가져오기]를 눌러요.${contact ? ` 둘 다 없으면 <a href="${esc(contact.href)}">문의</a>해 주세요.` : ''}</p>`;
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

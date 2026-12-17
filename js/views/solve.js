// 문제 풀이: 한 문제씩 → 채점 → 정답 표시 → 틀리면 해설 자동 펼침 → 오답노트 기록
import * as db from '../db.js';
import { $, $$, esc, circled, parseNums, parseOX, fmtClock, fmtDuration, splitAccepted, plain, normText, debounce, shuffle } from '../util.js';
import { toast, zoomImage, openModal } from '../ui.js';
import { go } from '../router.js';
import { md, mdInline, breakSteps } from '../render.js';
import { TYPES, grade, answerLabel, choiceCount, snippet } from '../model.js';
import { viewOriginal, hasOriginal } from '../viewer.js';
import { startSession } from '../session.js';
import { openAsk, gradeEssay, askReady } from './ask.js';
import { createNotePad, INKS } from '../notepad.js';
import { showAd, hideAd } from '../ads.js';

const DONE_RESULTS = new Set(['correct', 'wrong', 'unknown', 'self-correct', 'self-wrong', 'self-pending']);
const KK_PASS = 0.9; // 자판 깜지: 이만큼 같으면 한 번 쓴 것으로

// ---------- 보기 섞기 ----------
// 다른 보기를 번호로 가리키는 보기(①과 ③ 등)가 있으면 섞지 않고, "모두 옳다"·"정답 없음" 같은 보기는 제자리에 둠
const RE_CHOICE_REF = /[①-⑳]/;
const RE_CHOICE_PIN = /위의|위\s*(?:보기|것|내용)|(?:모두|전부)\s*(?:옳|맞|틀|정답|해당)|(?:정답|해당(?:하는\s*것)?)\s*(?:이|은|는)?\s*없|all of|none of/i;
const canShuffle = (p) => p.type === 'mcq'
  && (p.choices?.length || 0) >= 3
  && p.choices.every((c) => String(c || '').trim() && !RE_CHOICE_REF.test(c))
  && p.choices.filter((c) => !RE_CHOICE_PIN.test(c)).length >= 2;

/** 보기 표시 순서 (원래 번호 0부터). 고정할 보기는 제자리, 원래와 똑같은 순서는 피함 */
function makeOrder(choices) {
  const n = choices.length;
  const pinned = choices.map((c) => RE_CHOICE_PIN.test(c));
  const free = [...Array(n).keys()].filter((i) => !pinned[i]);
  let mixed = free;
  for (let t = 0; t < 8; t++) {
    mixed = shuffle(free);
    if (mixed.some((v, k) => v !== free[k])) break;
  }
  let j = 0;
  return [...Array(n).keys()].map((i) => (pinned[i] ? i : mixed[j++]));
}

/** 두 글자열이 얼마나 같은지 0~1 (편집 거리 기준) */
function similarity(a, b) {
  if (a === b) return 1;
  if (!a || !b) return 0;
  a = a.slice(0, 3000);
  b = b.slice(0, 3000);
  const m = a.length;
  const n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const row = [i];
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (ca === b.charCodeAt(j - 1) ? 0 : 1));
    prev = row;
  }
  return 1 - prev[n] / Math.max(m, n);
}

/** 손글씨 칸: 손가락·펜·마우스로 쓰기 (펜은 누르는 힘에 따라 굵기) */
function makePad(canvas, onChange) {
  const ctx = canvas.getContext('2d');
  let inked = false;
  let drawing = false;
  let last = null;
  const fit = () => {
    const r = canvas.getBoundingClientRect();
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(r.width * dpr));
    const h = Math.max(1, Math.round(r.height * dpr));
    if (canvas.width === w && canvas.height === h) return;
    canvas.width = w;
    canvas.height = h;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (inked) { inked = false; onChange?.(); }
  };
  const pos = (e) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const width = (e) => (e.pointerType === 'pen' && e.pressure > 0 ? 1.3 + e.pressure * 2.5 : 2.6);
  const down = (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    fit();
    try { canvas.setPointerCapture(e.pointerId); } catch { /* 무시 */ }
    drawing = true;
    last = pos(e);
    ctx.strokeStyle = ctx.fillStyle = getComputedStyle(canvas).color || '#111';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.arc(last.x, last.y, width(e) / 2, 0, Math.PI * 2);
    ctx.fill();
  };
  const move = (e) => {
    if (!drawing) return;
    e.preventDefault();
    const list = e.getCoalescedEvents?.();
    for (const ev of list?.length ? list : [e]) {
      const pt = pos(ev);
      ctx.lineWidth = width(ev);
      ctx.beginPath();
      ctx.moveTo(last.x, last.y);
      ctx.lineTo(pt.x, pt.y);
      ctx.stroke();
      last = pt;
    }
    if (!inked) { inked = true; onChange?.(); }
  };
  const up = () => {
    if (drawing && !inked) { inked = true; onChange?.(); }
    drawing = false;
    last = null;
  };
  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  const ro = new ResizeObserver(fit);
  ro.observe(canvas);
  fit();
  return {
    inked: () => inked,
    clear: () => {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.restore();
      inked = false;
    },
    destroy: () => ro.disconnect(),
  };
}

export default async function solve(root) {
  const session = await db.kvGet('session');
  if (!session?.pids?.length) return emptyView(root);
  const settings = await db.getSettings();
  const probs = await db.getProblemsByIds(session.pids);
  session.pids = session.pids.filter((id) => probs.has(id));
  if (!session.pids.length) return emptyView(root);
  session.index = Math.max(0, Math.min(session.index || 0, session.pids.length));
  session.results ||= {};
  session.elapsedMs ||= 0;
  session.timeOn ||= {};
  const stats = await db.getStatsFor(session.pids);
  const numbers = await db.getNumbers([...probs.values()].map((p) => p.setId)); // 문제집 안에서의 순서 번호
  const noOf = (p) => numbers.get(p?.id) || '';
  const originalOk = new Map();
  const exitHref = session.setId ? `#/set/${session.setId}` : session.mode === 'wrong' ? '#/wrong' : '#/';

  let sel = new Set();
  let graded = null;
  let busy = false;
  // 깜지 설정: 손글씨/자판, 쓸 내용(a 정답만 · qa 문제+정답 · qae 해설까지), 횟수
  const kkPrefs = {
    mode: matchMedia('(pointer: coarse)').matches ? 'hand' : 'type',
    content: 'qa',
    target: 3,
    ...((await db.kvGet('kkamjiPrefs', null)) || {}),
  };
  let inKk = false;
  let pad = null;
  let curOrder = null; // 지금 화면의 보기 순서(원래 번호 0부터). 섞지 않았으면 null
  let note = null; // 해설 칸에 필기하는 중이면 { p, pad, timer }
  // 서술형 AI 채점: 채점 중인 문제(pid → { at, name, waitUntil })와 실패 안내(pid → 문장)
  const aiPending = new Map();
  const aiErrors = new Map();
  let live = true; // 이 화면을 떠나면 false (늦게 온 AI 채점 결과는 기록만 하고 화면엔 안 그림)

  /** 이 문제의 보기 순서: 섞기를 켰고 섞을 수 있는 문제면 풀이마다 한 번 정해서 기억 */
  function orderFor(p) {
    if (!settings.shuffleChoices || !canShuffle(p)) return null;
    session.order ||= {};
    if (session.order[p.id]?.length !== p.choices.length) {
      session.order[p.id] = makeOrder(p.choices);
      save();
    }
    return session.order[p.id];
  }
  // 원래 번호 → 화면 번호 (채점·기록은 원래 번호로 하고, 보여 줄 때만 바꿈)
  const posOf = (orig) => (curOrder ? curOrder.indexOf(orig - 1) + 1 || orig : orig);
  const numLabels = (nums) => nums.map(posOf).sort((a, b) => a - b).map(circled).join(', ');

  const save = () => db.kvSet('session', session);
  const cur = () => probs.get(session.pids[session.index]);

  // ---------- 시간 재기: 이 화면을 보고 있는 동안만 셈 (다른 앱·탭으로 가거나 일시정지하면 멈춤) ----------
  let segStart = null;
  let segPid = null;
  let lastCheckpoint = Date.now();
  const elapsedNow = () => session.elapsedMs + (segStart ? Date.now() - segStart : 0);
  const timeOnNow = (pid) => (session.timeOn[pid] || 0) + (segStart && segPid === pid ? Date.now() - segStart : 0);
  function startClock() {
    if (segStart !== null || session.paused || session.timerDone || document.hidden || session.index >= session.pids.length) return;
    segStart = Date.now();
    segPid = session.pids[session.index] || null;
  }
  function stopClock() {
    if (segStart === null) return;
    const d = Math.max(0, Date.now() - segStart);
    session.elapsedMs += d;
    if (segPid) session.timeOn[segPid] = (session.timeOn[segPid] || 0) + d;
    segStart = null;
    segPid = null;
  }
  function renderClock() {
    const el = $('#clock', root);
    if (!el) return;
    el.textContent = `${session.paused ? '⏸' : '⏱'} ${fmtClock(elapsedNow())}`;
    el.classList.toggle('paused', !!session.paused);
  }
  function renderPause() {
    let ov = $('#pauseOv', root);
    if (!session.paused) { ov?.remove(); return; }
    if (!ov) {
      ov = document.createElement('div');
      ov.id = 'pauseOv';
      ov.className = 'pause-ov';
      root.appendChild(ov);
    }
    ov.innerHTML = `
      <div class="pause-box">
        <div style="font-size:2.4rem">⏸</div>
        <h2>일시정지</h2>
        <p class="muted">지금까지 ${fmtDuration(elapsedNow())} · ${Math.min(session.index + 1, session.pids.length)} / ${session.pids.length}번째 문제</p>
        <button type="button" class="btn btn-primary btn-big btn-block" data-act="resume">계속 풀기</button>
      </div>`;
  }
  async function setPaused(on) {
    if (on) stopClock();
    session.paused = on;
    if (!on) startClock();
    renderClock();
    renderPause();
    await save();
  }
  const ticker = setInterval(() => {
    renderClock();
    const aw = $('#aiWait', root);
    if (aw) aw.textContent = aiWaitText(cur()?.id);
    if (segStart && Date.now() - lastCheckpoint > 15000) { // 15초마다 저장 (앱이 갑자기 꺼져도 시간이 남게)
      lastCheckpoint = Date.now();
      stopClock();
      startClock();
      save();
    }
  }, 1000);
  const onVisibility = () => {
    if (document.hidden) { stopClock(); save(); flushNote(); } else { startClock(); renderClock(); }
  };
  const onPageHide = () => { stopClock(); save(); flushNote(); };
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', onPageHide);

  async function show() {
    hideAd(); // 푸는 동안에는 광고 없음 (결과 화면에서만)
    await flushNote({ close: true }); // 쓰던 필기는 저장하고 닫음
    stopClock(); // 지금까지의 시간을 보던 문제에 붙이고
    if (session.index >= session.pids.length) return summary();
    startClock(); // 새 문제부터 다시 셈
    const p = cur();
    const st = stats.get(p.id);
    const rec = session.results[p.id];
    graded = rec && DONE_RESULTS.has(rec.result) ? rec : null;
    sel = new Set(graded?.choice || []);
    // 깜지 모드: 아직 안 푼 문제는 먼저 문제·정답을 보고 여러 번 써 보기
    if (session.kkamji && !graded && !session.kk?.[p.id]?.done) return showKkamji(p);
    inKk = false;
    pad?.destroy();
    pad = null;
    const n = session.pids.length;
    const i = session.index;
    root.innerHTML = `
      ${headHtml()}
      <div class="q-meta">
        ${noOf(p) ? `<span class="qnum">${noOf(p)}.</span>` : ''}
        <span class="badge">${TYPES[p.type] || ''}</span>
        ${p.section ? `<span class="badge">${esc(p.section)}</span>` : ''}
        ${p.multi ? '<span class="badge badge-warn">모두 고르기</span>' : ''}
        ${st?.wrongCount ? `<span class="badge badge-err">✕ ${st.wrongCount}번 틀렸던 문제</span>` : ''}
        <span class="spacer"></span>
        ${canShuffle(p) ? `<button type="button" class="icon-btn shuffle-btn ${settings.shuffleChoices ? 'on' : ''}" data-act="shuffle" title="보기 순서 섞기" aria-label="보기 순서 섞기" aria-pressed="${!!settings.shuffleChoices}">🔀</button>` : ''}
        <button type="button" class="icon-btn star-btn ${st?.starred ? 'on' : ''}" data-act="star" title="별표" aria-label="별표">★</button>
      </div>
      ${p.passage ? '<div class="passage md" id="passage"></div>' : ''}
      <div class="question md" id="question"></div>
      <div class="figs" id="figs"></div>
      <div id="answer"></div>
      <div id="feedback"></div>
      <div class="solve-tools">
        <button type="button" class="btn btn-ghost btn-sm hidden" data-act="original">📄 원본 보기</button>
        <a class="btn btn-ghost btn-sm" href="#/edit/${esc(p.setId)}/${esc(p.id)}">✎ 편집</a>
      </div>
      <div class="solve-actions">
        <button type="button" class="btn" data-act="prev" ${i === 0 ? 'disabled' : ''}>‹ 이전</button>
        <button type="button" class="btn btn-primary" data-act="main"></button>
        <button type="button" class="btn" data-act="skip">${i === n - 1 ? '끝내기' : '건너뛰기'}</button>
      </div>`;

    await Promise.all([
      p.passage ? fill('#passage', md(p.passage)) : null,
      fill('#question', md(p.question || (p.figureIds?.length ? '' : '_(문제 내용이 없어요 — 편집에서 확인해 주세요)_'))),
      renderFigures(p),
      renderAnswerArea(p),
    ]);
    if (graded) await applyResult(p, graded, false);
    updateMain();
    renderClock();
    renderPause();
    if (p.fileId && p.page) {
      if (!originalOk.has(p.fileId)) originalOk.set(p.fileId, await hasOriginal(p.fileId));
      if (originalOk.get(p.fileId) && cur() === p) $('[data-act="original"]', root)?.classList.remove('hidden');
    }
  }

  function headHtml() {
    const n = session.pids.length;
    const i = session.index;
    return `
      <div class="solve-head">
        <button type="button" class="icon-btn" data-act="exit" aria-label="나가기">✕</button>
        <div class="solve-title">
          <div class="small muted">${esc(session.title)}</div>
          <div class="progress"><i style="width:${Math.round((i / n) * 100)}%"></i></div>
        </div>
        <button type="button" class="timer ${settings.showTimer === false || session.timerDone ? 'hidden' : ''}" id="clock" data-act="pause" title="눌러서 일시정지">⏱ ${fmtClock(elapsedNow())}</button>
        <div class="count">${i + 1} / ${n}</div>
      </div>`;
  }

  // ---------- 깜지: 보고 여러 번 쓰기 → 그다음 정답을 가리고 풀기 ----------
  const kkSet = (k, v) => { kkPrefs[k] = v; db.kvSet('kkamjiPrefs', { ...kkPrefs }).catch(() => {}); };
  const kkAnswer = (p) => {
    if (!p.answer) return '';
    if (p.type === 'mcq') return parseNums(p.answer).map((x) => `${circled(x)} ${p.choices?.[x - 1] || ''}`.trim()).join(', ');
    if (p.type === 'ox') return parseOX(p.answer);
    if (p.type === 'short') return splitAccepted(p.answer)[0] || '';
    return p.answer;
  };
  /** 자판으로 칠 때 맞춰 볼 글자 (띄어쓰기·문장부호는 무시하고 비교) */
  const kkTarget = (p) => [
    kkPrefs.content !== 'a' ? plain(p.question, 1e6) : '',
    kkAnswer(p),
    kkPrefs.content === 'qae' ? plain(p.explanation, 1e6) : '',
  ].map(normText).join('');

  async function showKkamji(p) {
    inKk = true;
    session.kk ||= {};
    const k = (session.kk[p.id] ||= { count: 0, done: false });
    const i = session.index;
    root.innerHTML = `
      ${headHtml()}
      <div class="kk-bar">
        <span class="kk-title">✍️ 깜지 <b id="kkCount">${Math.min(k.count, kkPrefs.target)} / ${kkPrefs.target}</b></span>
        <span class="spacer"></span>
        <span class="chips">
          <button type="button" class="chip ${kkPrefs.mode === 'hand' ? 'on' : ''}" data-act="kk-mode" data-v="hand">손글씨</button>
          <button type="button" class="chip ${kkPrefs.mode === 'type' ? 'on' : ''}" data-act="kk-mode" data-v="type">자판</button>
        </span>
      </div>
      <div class="kk-ref" id="kkRef"></div>
      <div id="kkWrite"></div>
      <details class="kk-opts">
        <summary class="small">깜지 설정 — 쓸 내용 · 횟수</summary>
        <div class="row small" style="margin-top:8px"><span class="muted" style="min-width:52px">쓸 내용</span><span class="chips">${[['a', '정답만'], ['qa', '문제+정답'], ['qae', '해설까지']].map(([v, l]) => `<button type="button" class="chip ${kkPrefs.content === v ? 'on' : ''}" data-act="kk-content" data-v="${v}">${l}</button>`).join('')}</span></div>
        <div class="row small" style="margin-top:8px"><span class="muted" style="min-width:52px">횟수</span><span class="chips">${[1, 2, 3, 5].map((v) => `<button type="button" class="chip ${kkPrefs.target === v ? 'on' : ''}" data-act="kk-target" data-v="${v}">${v}번</button>`).join('')}</span></div>
      </details>
      <div class="solve-actions">
        <button type="button" class="btn" data-act="prev" ${i === 0 ? 'disabled' : ''}>‹ 이전</button>
        <button type="button" class="btn btn-primary" data-act="kk-next" id="kkMain"></button>
        <button type="button" class="btn" data-act="kk-skip" title="쓰기를 건너뛰고 바로 풀기">바로 풀기</button>
      </div>`;
    await renderKkRef(p);
    renderKkWrite(p);
    updateKkMain();
    renderClock();
    renderPause();
  }

  async function renderKkRef(p) {
    const box = $('#kkRef', root);
    if (!box) return;
    const showQ = kkPrefs.content !== 'a';
    const ans = kkAnswer(p);
    const parts = [];
    if (showQ) {
      if (p.passage) parts.push(`<div class="passage md">${await md(p.passage)}</div>`);
      if (p.question) parts.push(`<div class="md">${await md(p.question)}</div>`);
      if (p.figureIds?.length) {
        const figs = await db.getFiguresMap(p.figureIds);
        parts.push(`<div class="figs">${p.figureIds.map((id) => figs.get(id)).filter(Boolean).map((f) => `<img src="${esc(f.dataUrl)}" alt="문제 그림">`).join('')}</div>`);
      }
      if (p.type === 'mcq' && p.choices?.length) {
        const right = parseNums(p.answer);
        const texts = await Promise.all(p.choices.map((c) => mdInline(c)));
        parts.push(`<div class="kk-choices">${texts.map((t, x) => `<div class="${right.includes(x + 1) ? 'kk-right' : ''}">${circled(x + 1)} ${t}</div>`).join('')}</div>`);
      }
    }
    parts.push(`<div class="kk-ans"><span class="kk-label">정답</span> ${ans ? (p.type === 'essay' ? await md(breakSteps(ans)) : await mdInline(ans)) : '<span class="muted">정답이 등록되지 않았어요 (편집에서 넣을 수 있어요)</span>'}</div>`);
    if (kkPrefs.content === 'qae') {
      parts.push(`<div class="kk-exp"><span class="kk-label">해설</span>${p.explanation ? await md(breakSteps(p.explanation)) : '<span class="muted"> 등록된 해설이 없어요</span>'}</div>`);
    }
    box.innerHTML = parts.join('');
  }

  function renderKkWrite(p) {
    const box = $('#kkWrite', root);
    if (!box) return;
    pad?.destroy();
    pad = null;
    if (kkPrefs.mode === 'hand') {
      box.innerHTML = `
        <div class="kk-pad-wrap">
          <canvas class="kk-pad" id="kkPad" aria-label="손글씨 쓰는 칸"></canvas>
          <div class="kk-pad-tools"><span class="small muted">위 내용을 보고 여기에 써 보세요</span><span class="spacer"></span><button type="button" class="btn btn-ghost btn-sm" data-act="kk-clear">지우기</button></div>
        </div>`;
      pad = makePad($('#kkPad', box), updateKkMain);
    } else {
      box.innerHTML = `
        <textarea id="kkType" class="kk-type" rows="5" spellcheck="false" autocomplete="off" autocapitalize="off" placeholder="위 내용을 보고 똑같이 쳐 보세요 (띄어쓰기·문장부호는 안 봐요)"></textarea>
        <div class="kk-meter"><div class="progress"><i id="kkBar" style="width:0%"></i></div><span class="small muted" id="kkPct">0%</span></div>`;
      const ta = $('#kkType', box);
      const target = kkTarget(p);
      const check = debounce(() => {
        const r = similarity(normText(ta.value), target);
        const pct = Math.round(r * 100);
        const bar = $('#kkBar', box);
        bar.style.width = `${pct}%`;
        bar.parentElement.classList.toggle('ok', r >= KK_PASS);
        $('#kkPct', box).textContent = r >= KK_PASS ? `${pct}% ✓` : `${pct}%`;
        updateKkMain();
      }, 120);
      ta.addEventListener('input', check);
      if (!matchMedia('(pointer: coarse)').matches) ta.focus({ preventScroll: true });
    }
  }

  function kkReady(p) {
    if (kkPrefs.mode === 'hand') return !!pad?.inked();
    const ta = $('#kkType', root);
    return !!ta && similarity(normText(ta.value), kkTarget(p)) >= KK_PASS;
  }

  function updateKkMain() {
    const btn = $('#kkMain', root);
    const p = cur();
    if (!btn || !p) return;
    const k = session.kk?.[p.id] || { count: 0 };
    if (k.count >= kkPrefs.target) {
      btn.textContent = '이제 풀어 보기 ›';
      btn.classList.remove('soft');
    } else {
      btn.textContent = `다 썼어요 (${k.count + 1}/${kkPrefs.target})`;
      btn.classList.toggle('soft', !kkReady(p));
    }
  }

  async function kkMain() {
    const p = cur();
    if (!p) return;
    const k = (session.kk[p.id] ||= { count: 0, done: false });
    if (k.count >= kkPrefs.target) {
      k.done = true;
      await save();
      await show();
      return;
    }
    if (!kkReady(p)) {
      if (kkPrefs.mode === 'hand') toast('아래 칸에 써 보세요', 'err');
      else toast(`조금 더 똑같이 쳐 보세요 (${Math.round(KK_PASS * 100)}% 넘게 맞으면 돼요)`, 'err', 3000);
      return;
    }
    k.count += 1;
    await save();
    $('#kkCount', root).textContent = `${Math.min(k.count, kkPrefs.target)} / ${kkPrefs.target}`;
    if (k.count >= kkPrefs.target) toast('다 썼어요! 이제 정답을 가리고 풀어 봐요', 'ok');
    else toast(`${k.count}번째 완료! 한 번 더 써 봐요`, 'ok');
    renderKkWrite(p); // 새 종이
    updateKkMain();
  }

  async function fill(selector, htmlP) {
    const el = $(selector, root);
    const html = await htmlP;
    if (el) el.innerHTML = html;
  }

  async function renderFigures(p) {
    const box = $('#figs', root);
    if (!p.figureIds?.length) { box.remove(); return; }
    const figs = await db.getFiguresMap(p.figureIds);
    box.innerHTML = p.figureIds.map((id) => figs.get(id)).filter(Boolean)
      .map((f) => `<img src="${esc(f.dataUrl)}" alt="문제 그림" loading="lazy">`).join('');
  }

  async function renderAnswerArea(p) {
    const box = $('#answer', root);
    curOrder = null;
    if (p.type === 'mcq') {
      const count = choiceCount(p);
      curOrder = orderFor(p);
      const idx = curOrder || Array.from({ length: count }, (_, k) => k);
      // data-c는 원래 번호(채점용), 앞의 ①②③은 화면 순서
      box.innerHTML = `<div class="choices">${idx.map((o, pos) => `
        <button type="button" class="choice" data-c="${o + 1}"><span class="num">${circled(pos + 1)}</span><span class="ctext"></span>${curOrder ? `<span class="orig hidden">원래 ${circled(o + 1)}</span>` : ''}</button>`).join('')}</div>`;
      const texts = await Promise.all(idx.map((o) => mdInline(p.choices[o] || '')));
      $$('.choice .ctext', box).forEach((el, k) => { el.innerHTML = texts[k]; });
    } else if (p.type === 'ox') {
      box.innerHTML = '<div class="ox-row"><button type="button" class="choice" data-c="O">O</button><button type="button" class="choice" data-c="X">X</button></div>';
    } else if (p.type === 'short') {
      box.innerHTML = '<input type="text" class="short-input" id="shortInput" placeholder="정답을 입력하세요" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="done">';
      $('#shortInput', box).addEventListener('input', updateMain);
    } else {
      box.innerHTML = '<textarea id="essayInput" rows="5" placeholder="답안을 써 보세요 (안 써도 돼요)"></textarea>';
    }
    markSelection();
  }

  function markSelection() {
    $$('.choice[data-c]', root).forEach((b) => {
      const v = b.dataset.c === 'O' || b.dataset.c === 'X' ? b.dataset.c : Number(b.dataset.c);
      b.classList.toggle('selected', !graded && sel.has(v));
    });
  }

  function updateMain() {
    const btn = $('[data-act="main"]', root);
    if (!btn) return;
    const p = cur();
    const last = session.index === session.pids.length - 1;
    $('[data-act="skip"]', root)?.classList.toggle('invisible', !!graded && !last);
    if (graded) {
      btn.textContent = last ? '결과 보기' : '다음 문제 ›';
      btn.disabled = false;
      return;
    }
    if (p.type === 'essay') { btn.textContent = '정답 보기'; btn.disabled = false; return; }
    btn.textContent = '채점하기';
    if (p.type === 'short') btn.disabled = !$('#shortInput', root)?.value.trim();
    else btn.disabled = sel.size === 0;
  }

  async function submit() {
    if (busy || graded) return;
    const p = cur();
    const input = p.type === 'short' ? $('#shortInput', root)?.value || '' : p.type === 'essay' ? $('#essayInput', root)?.value || '' : '';
    if (p.type === 'short' && !input.trim()) return;
    if ((p.type === 'mcq' || p.type === 'ox') && !sel.size) return;
    busy = true;
    try {
      const r = grade(p, { selected: [...sel], input });
      const rec = { result: r === 'self' ? 'self-pending' : r, choice: [...sel], input, ms: timeOnNow(p.id) };
      if (r === 'correct' || r === 'wrong') {
        const { prev, stat } = await db.recordAnswer(p, r === 'correct');
        stats.set(p.id, stat);
        rec.prev = prev;
      }
      session.results[p.id] = rec;
      graded = rec;
      await save();
      await applyResult(p, rec, true);
      updateMain();
    } finally {
      busy = false;
    }
  }

  function myAnswer(p, rec) {
    if (p.type === 'mcq') return numLabels((rec.choice || []).map(Number));
    if (p.type === 'ox') return rec.choice?.[0] || '';
    return rec.input || '';
  }

  async function applyResult(p, rec, fresh) {
    await flushNote({ close: true });
    $$('.choice', root).forEach((b) => { b.disabled = true; });
    const si = $('#shortInput', root);
    if (si) { si.value = rec.input || ''; si.readOnly = true; }
    const ei = $('#essayInput', root);
    if (ei) { ei.value = rec.input || ''; ei.readOnly = true; }
    if (p.type === 'mcq' || p.type === 'ox') {
      const ans = p.type === 'mcq' ? parseNums(p.answer) : [parseOX(p.answer)].filter(Boolean);
      $$('.choice[data-c]', root).forEach((b) => {
        const v = p.type === 'mcq' ? Number(b.dataset.c) : b.dataset.c;
        const isAns = ans.includes(v);
        const chosen = (rec.choice || []).includes(v);
        b.classList.remove('selected');
        b.classList.toggle('correct', isAns);
        b.classList.toggle('wrong', chosen && !isAns);
        b.classList.toggle('selected', chosen && !ans.length);
        b.classList.toggle('dim', ans.length > 0 && !isAns && !chosen);
      });
      if (curOrder) $$('.choice .orig', root).forEach((el) => el.classList.remove('hidden')); // 해설의 번호와 맞춰 볼 수 있게
    }
    const ansText = p.type === 'mcq' && p.answer ? numLabels(parseNums(p.answer)) : answerLabel(p);
    const mine = myAnswer(p, rec);
    let cls = 'neutral';
    let title = '';
    let sub = '';
    switch (rec.result) {
      case 'correct':
        cls = 'ok'; title = '⭕ 정답이에요!';
        if (rec.overridden) sub = overriddenHtml(p, rec, ansText);
        else if (p.type === 'short') sub = `정답: <b>${esc(ansText)}</b>`;
        break;
      case 'wrong':
        cls = 'bad'; title = '❌ 틀렸어요';
        sub = `정답: <b>${esc(ansText)}</b>${mine ? ` <span class="muted">· 내 답: ${esc(mine)}</span>` : ''}`;
        break;
      case 'self-correct':
      case 'self-wrong': ({ cls, title } = essayHead(rec)); break;
      case 'self-pending': title = '모범답안과 비교해 보세요'; break;
      default: title = '정답이 등록되지 않은 문제예요'; sub = `<a href="#/edit/${esc(p.setId)}/${esc(p.id)}">편집</a>에서 정답을 넣으면 채점할 수 있어요.`;
    }
    const isWrong = rec.result === 'wrong' || rec.result === 'self-wrong';
    const openExplain = isWrong || rec.result === 'unknown' || rec.result === 'self-pending' || settings.showExplainOnCorrect;
    const fb = $('#feedback', root);
    fb.innerHTML = `
      <div class="feedback ${cls}">
        <div class="fb-title">${title}</div>
        ${sub ? `<div class="fb-answer">${sub}</div>` : ''}
        ${overrideHtml(p, rec)}
        ${p.type === 'essay' ? '<div class="preview-box md" id="modelAnswer" style="margin-top:8px"></div><div id="essayGrade"></div>' : ''}
        <details class="explain" ${openExplain ? 'open' : ''}>
          <summary>해설</summary>
          ${curOrder && /[①-⑳]|\d\s*번/.test(p.explanation || '') ? '<div class="shuffle-note small muted">🔀 보기 순서를 섞어서 보여 줬어요. 해설의 번호는 원래 순서예요 (보기 오른쪽의 ‘원래 번호’를 보세요).</div>' : ''}
          <div class="md" id="explain"></div>
          <div id="noteBox"></div>
          <div class="explain-tools">
            <button type="button" class="btn btn-ghost btn-sm" data-act="ask-ai">🤖 AI에게 질문</button>
            <button type="button" class="btn btn-ghost btn-sm" data-act="note-edit" id="noteBtn">${noteBtnLabel(p)}</button>
            <button type="button" class="btn btn-ghost btn-sm" data-act="write-exp">${expBtnLabel(p)}</button>
          </div>
        </details>
      </div>`;
    if (p.type === 'essay') {
      $('#modelAnswer', fb).innerHTML = p.answer ? `<b>모범답안</b>${await md(breakSteps(p.answer))}` : '<span class="muted">등록된 모범답안이 없어요.</span>';
      await renderEssayGrade(p, rec);
    }
    $('#explain', fb).innerHTML = await explainHtml(p);
    await renderNote(p);
    if (fresh) fb.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  // ---------- 해설 칸 필기 ----------
  const noteBtnLabel = (p) => (p.noteId ? '✍️ 필기 고치기' : '✍️ 필기');
  const INK_NAMES = { black: '검정', red: '빨강', blue: '파랑' };
  const setNoteStatus = (t) => { const el = $('#noteStatus', root); if (el) el.textContent = t; };

  /** 저장된 필기를 해설 아래에 보여 줌 (누르면 이어서 쓰기) */
  async function renderNote(p) {
    const box = $('#noteBox', root);
    if (!box || note?.p === p) return;
    const rec = await db.getNote(p);
    if (cur() !== p || note?.p === p) return;
    box.innerHTML = rec?.dataUrl
      ? `<div class="note-view" data-act="note-edit" role="button" tabindex="0" title="눌러서 이어 쓰기">
          <div class="note-label tiny muted">✍️ 내 필기 · 눌러서 고치기</div>
          <div class="note-frame"><img class="note-img note-ink" src="${esc(rec.dataUrl)}" alt="내 필기"></div>
        </div>`
      : '';
    const btn = $('#noteBtn', root);
    if (btn) { btn.textContent = noteBtnLabel(p); btn.classList.remove('hidden'); }
  }

  async function startNote() {
    const p = cur();
    const box = $('#noteBox', root);
    if (!p || !box || note) return;
    const rec = await db.getNote(p);
    if (cur() !== p) return;
    box.innerHTML = `
      <div class="note-edit">
        <div class="note-tools">
          ${Object.keys(INKS).map((k, i) => `<button type="button" class="note-ink-btn ${i === 0 ? 'on' : ''}" data-note="ink" data-ink="${k}" style="--ink:${INKS[k]}" title="${INK_NAMES[k]} 펜" aria-label="${INK_NAMES[k]} 펜"></button>`).join('')}
          <button type="button" class="btn btn-ghost btn-sm" data-note="eraser">지우개</button>
          <button type="button" class="btn btn-ghost btn-sm" data-note="undo" disabled>↶ 되돌리기</button>
          <button type="button" class="btn btn-ghost btn-sm" data-note="grow">↓ 칸 늘리기</button>
          <button type="button" class="btn btn-ghost btn-sm" data-note="clear">모두 지우기</button>
          <span class="spacer"></span>
          <button type="button" class="btn btn-primary btn-sm" data-note="done">완료</button>
        </div>
        <div class="note-paper"><canvas class="note-canvas note-ink" aria-label="필기 칸"></canvas></div>
        <div class="note-status tiny muted" id="noteStatus">손가락이나 펜으로 써요. 쓰는 대로 저장돼요.</div>
      </div>`;
    const pad = await createNotePad($('canvas', box), {
      dataUrl: rec?.dataUrl,
      onChange: () => {
        const u = $('[data-note="undo"]', root);
        if (u) u.disabled = !note?.pad.canUndo();
        clearTimeout(note?.timer);
        setNoteStatus('저장 대기 중…');
        if (note) note.timer = setTimeout(() => flushNote(), 1200);
      },
    });
    note = { p, pad, timer: null };
    const btn = $('#noteBtn', root);
    if (btn) btn.classList.add('hidden');
  }

  /** 쓰던 필기를 바로 저장. close면 필기 칸도 닫음 */
  async function flushNote({ close = false } = {}) {
    const n = note;
    if (!n) return;
    clearTimeout(n.timer);
    if (close) note = null;
    if (n.pad.dirty()) {
      n.pad.markSaved();
      try {
        await db.saveNote(n.p, n.pad.exportImage());
        if (note === n) setNoteStatus('저장했어요 ✓');
      } catch (err) {
        if (note === n) setNoteStatus(`저장하지 못했어요: ${err.message}`);
        else toast(`필기를 저장하지 못했어요: ${err.message}`, 'err', 4000);
      }
    }
    if (close) n.pad.destroy();
  }

  async function noteAction(b) {
    if (!note) return;
    const what = b.dataset.note;
    const { pad } = note;
    if (what === 'ink' || what === 'eraser') {
      if (what === 'ink') pad.setInk(b.dataset.ink); else pad.setEraser();
      $$('.note-tools [data-note="ink"], .note-tools [data-note="eraser"]', root).forEach((x) => x.classList.toggle('on', x === b));
    } else if (what === 'undo') {
      pad.undo();
    } else if (what === 'grow') {
      if (!pad.grow()) toast('더 늘릴 수 없어요');
    } else if (what === 'clear') {
      pad.clear();
      toast('모두 지웠어요 (되돌리기로 살릴 수 있어요)');
    } else if (what === 'done') {
      const p = note.p;
      await flushNote({ close: true });
      await renderNote(p);
      toast(p.noteId ? '필기를 저장했어요' : '필기를 지웠어요', 'ok');
    }
  }

  const expBtnLabel = (p) => (p.explanation ? '✏️ 해설 고치기' : '✏️ 해설 쓰기');
  const explainHtml = async (p) => (p.explanation
    ? md(breakSteps(p.explanation))
    : '<p class="muted">등록된 해설이 없어요. 아래 ‘해설 쓰기’로 직접 적어 둘 수 있어요.</p>');

  /** 풀던 자리에서 바로 해설 쓰기·고치기 */
  async function writeExplanation() {
    const p = cur();
    if (!p) return;
    const v = await openModal({
      title: p.explanation ? '해설 고치기' : '해설 쓰기',
      body: `<textarea id="expInput" rows="9" placeholder="왜 이게 답인지, 내가 왜 틀렸는지 적어 두면 복습할 때 좋아요"></textarea>
        <div class="small muted" style="margin-top:6px">수식은 $x^2$처럼, 표는 마크다운 표(| 칸 | 칸 |)로 쓸 수 있어요.</div>`,
      onMount: (b) => {
        const t = $('#expInput', b);
        t.value = p.explanation || '';
        setTimeout(() => t.focus(), 60);
      },
      actions: [{ label: '취소', value: null }, { label: '저장', primary: true, value: (b) => $('#expInput', b).value }],
    });
    if (v == null || v.trim() === String(p.explanation || '').trim()) return;
    p.explanation = v.trim();
    await db.saveProblems([p]);
    if (cur() === p) {
      const el = $('#explain', root);
      if (el) el.innerHTML = await explainHtml(p);
      const btn = $('[data-act="write-exp"]', root);
      if (btn) btn.textContent = expBtnLabel(p);
    }
    toast('해설을 저장했어요', 'ok');
  }

  async function next() {
    session.index = Math.min(session.pids.length, session.index + 1);
    await save();
    await show();
  }

  async function prev() {
    if (session.index <= 0) return;
    session.index -= 1;
    await save();
    await show();
  }

  async function mainAction() {
    if (inKk) await kkMain();
    else if (graded) await next();
    else await submit();
  }

  async function selfGrade(ok) {
    const p = cur();
    const rec = session.results[p.id];
    if (!rec || rec.result !== 'self-pending' || busy || aiPending.has(p.id)) return;
    busy = true;
    try {
      await setEssayResult(p, rec, ok);
      graded = rec;
      await save();
      await refreshEssay(p, rec);
      updateMain();
    } finally {
      busy = false;
    }
  }

  // ---------- 서술형: 판정 기록 · 판정 바꾸기 · AI 채점 ----------
  /** 서술형 판정 기록: 처음이면 기록하고, 이미 채점한 판정을 바꾸면 그 기록을 되돌린 뒤 다시 기록 */
  async function setEssayResult(p, rec, ok) {
    if (rec.result === 'self-pending') {
      const { prev, stat } = await db.recordAnswer(p, ok);
      stats.set(p.id, stat);
      rec.prev = prev;
    } else if ((rec.result === 'self-correct') !== ok) {
      await db.restoreStat(p, rec.prev);
      const { stat } = await db.recordAnswer(p, ok);
      stats.set(p.id, stat);
    }
    rec.result = ok ? 'self-correct' : 'self-wrong';
  }

  async function flipEssay() {
    const p = cur();
    const rec = p && session.results[p.id];
    if (!rec || (rec.result !== 'self-correct' && rec.result !== 'self-wrong') || busy || aiPending.has(p.id)) return;
    busy = true;
    try {
      const ok = rec.result !== 'self-correct';
      await setEssayResult(p, rec, ok);
      if (rec.ai) rec.flipped = (rec.ai.verdict === 'correct') !== ok;
      await save();
      await refreshEssay(p, rec);
      toast(ok ? '맞은 걸로 바꿨어요' : '틀린 걸로 바꿨어요 · 오답노트에 남아요', 'ok');
    } finally {
      busy = false;
    }
  }

  /** 서술형 결과 제목 (AI가 부분 정답이라 한 건 따로 보여 줌) */
  function essayHead(rec) {
    if (rec.result === 'self-correct') return { cls: 'ok', title: '⭕ 맞았어요' };
    if (rec.ai?.verdict === 'partial' && !rec.flipped) return { cls: 'part', title: '△ 부분 정답이에요' };
    return { cls: 'bad', title: '❌ 틀렸어요' };
  }

  const VERDICT = { correct: ['ok', '⭕ 맞음'], partial: ['part', '△ 부분 정답'], wrong: ['bad', '❌ 틀림'] };

  function prettyModel(id) {
    const str = String(id || '');
    let m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?!\d)/.exec(str);
    if (m) return `Claude ${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}`;
    m = /^gemini-(.+)$/.exec(str);
    if (m) return `Gemini ${m[1].split('-').map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w)).join(' ')}`;
    return str || 'AI';
  }

  function aiWaitText(pid) {
    const st = aiPending.get(pid);
    if (!st) return '';
    const left = Math.ceil(((st.waitUntil || 0) - Date.now()) / 1000);
    if (left > 0) return `사용량 한도 때문에 ${left}초 기다렸다가 다시 채점해요…`;
    return `${st.name}가 채점하고 있어요… ${Math.max(0, Math.round((Date.now() - st.at) / 1000))}초`;
  }

  async function aiCardHtml(rec) {
    const a = rec.ai;
    const [cls, label] = VERDICT[a.verdict] || VERDICT.wrong;
    const list = async (arr) => (await Promise.all((arr || []).map((t) => mdInline(t)))).map((h) => `<li>${h}</li>`).join('');
    const notes = [];
    if (rec.flipped) notes.push('판정은 직접 바꿨어요.');
    else if (a.verdict === 'partial') notes.push('부분 정답은 틀린 걸로 쳐서 오답노트에 남겨요.');
    notes.push('AI 채점은 틀릴 수 있어요.');
    return `<div class="ai-card">
        <div class="ai-card-head">
          <span class="ai-verdict ${cls}">${label}</span>
          <span class="ai-score"><b>${a.score}</b>점</span>
          <span class="ai-model tiny muted">🤖 ${esc(prettyModel(a.modelName))} 채점</span>
        </div>
        ${a.summary ? `<div class="ai-summary">${await mdInline(a.summary)}</div>` : ''}
        ${a.good?.length ? `<div class="ai-sec good"><div class="ai-sec-title">잘 쓴 점</div><ul>${await list(a.good)}</ul></div>` : ''}
        ${a.missing?.length ? `<div class="ai-sec miss"><div class="ai-sec-title">빠졌거나 틀린 점</div><ul>${await list(a.missing)}</ul></div>` : ''}
        <div class="ai-foot tiny muted">${notes.join(' ')}</div>
      </div>`;
  }

  /** 모범답안 아래: AI 채점 결과 · 채점 버튼(스스로 / AI) · 판정 바꾸기 */
  async function renderEssayGrade(p, rec) {
    const box = $('#essayGrade', root);
    if (!box || cur() !== p) return;
    const hasAnswer = !!String(rec.input || '').trim();
    const pending = aiPending.has(p.id);
    const err = aiErrors.get(p.id);
    const out = [];
    if (rec.ai) out.push(await aiCardHtml(rec));
    if (pending) out.push(`<div class="ai-wait"><span class="spinner sm"></span><span id="aiWait">${esc(aiWaitText(p.id))}</span></div>`);
    else if (err) out.push(`<div class="notice err small ai-err">${esc(err)}${/키가 없어요/.test(err) ? ' <a href="#/settings">설정 열기</a>' : ''}</div>`);
    if (rec.result === 'self-pending') {
      out.push(`<div class="grid-2" style="margin-top:10px"><button type="button" class="btn" data-act="self-wrong" ${pending ? 'disabled' : ''}>❌ 틀렸어요</button><button type="button" class="btn btn-primary" data-act="self-correct" ${pending ? 'disabled' : ''}>⭕ 맞았어요</button></div>`);
      if (!hasAnswer) out.push('<div class="tiny muted" style="margin-top:6px">답안을 쓰지 않아서 AI 채점은 할 수 없어요.</div>');
      else if (!pending) out.push('<button type="button" class="btn ai-grade-btn" data-act="ai-grade">🤖 AI에게 채점 받기</button>');
    } else if (!pending) {
      const ok = rec.result === 'self-correct';
      out.push(`<div class="essay-tools">
          ${hasAnswer ? `<button type="button" class="btn btn-ghost btn-sm" data-act="ai-grade">${rec.ai ? '↻ AI에게 다시 채점 받기' : '🤖 AI에게 채점 받기'}</button>` : ''}
          <button type="button" class="btn btn-ghost btn-sm" data-act="essay-flip">${ok ? '❌ 틀린 걸로 바꾸기' : '⭕ 맞은 걸로 바꾸기'}</button>
        </div>`);
    }
    box.innerHTML = out.join('');
  }

  /** 채점 결과 부분만 다시 그리기 (해설·필기는 그대로 둠) */
  async function refreshEssay(p, rec) {
    const fb = $('#feedback .feedback', root);
    if (!fb || !$('#essayGrade', fb)) return applyResult(p, rec, false);
    const h = rec.result === 'self-pending' ? { cls: 'neutral', title: '모범답안과 비교해 보세요' } : essayHead(rec);
    fb.className = `feedback ${h.cls}`;
    $('.fb-title', fb).textContent = h.title;
    if (rec.result === 'self-wrong') $('details.explain', fb)?.setAttribute('open', '');
    await renderEssayGrade(p, rec);
  }

  /** 서술형 답안을 AI에게 채점받아 판정까지 기록 (판정은 '맞은/틀린 걸로 바꾸기'로 고칠 수 있음) */
  async function aiGrade() {
    const p = cur();
    const rec = p && session.results[p.id];
    if (p?.type !== 'essay' || !rec || !DONE_RESULTS.has(rec.result) || aiPending.has(p.id) || busy) return;
    const answer = String(rec.input || '').trim();
    if (!answer) return;
    const s = await db.getSettings();
    const name = s.askProvider === 'claude' ? 'Claude' : 'Gemini';
    aiErrors.delete(p.id);
    if (!askReady(s)) {
      aiErrors.set(p.id, `${name} API 키가 없어요. 설정 → AI에게 질문에서 키를 넣으면 AI가 채점해 줘요.`);
      await renderEssayGrade(p, rec);
      return;
    }
    aiPending.set(p.id, { at: Date.now(), name });
    await renderEssayGrade(p, rec);
    let g = null;
    try {
      g = await gradeEssay(p, answer, {
        settings: s,
        onWait: (ms) => { const st = aiPending.get(p.id); if (st) st.waitUntil = Date.now() + ms; },
      });
      rec.ai = { ...g, at: Date.now() };
      delete rec.flipped;
      await setEssayResult(p, rec, g.verdict === 'correct');
      if (live || (await db.kvGet('session'))?.id === session.id) await save(); // 새 풀이를 시작했으면 덮어쓰지 않음
    } catch (e) {
      g = null;
      aiErrors.set(p.id, `AI 채점을 못 했어요. ${e?.message || e}`);
    } finally {
      aiPending.delete(p.id);
    }
    if (!live) return;
    const no = noOf(p) ? `${noOf(p)}번 ` : '';
    if (cur() === p) {
      await refreshEssay(p, rec);
      updateMain();
      if (g) $('.ai-card', root)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } else if (g) toast(`${no}AI 채점이 끝났어요 · ${VERDICT[g.verdict][1]} ${g.score}점`, 'ok', 3000);
    else toast(`${no}${aiErrors.get(p.id)}`, 'err', 4000);
  }

  async function override() {
    const p = cur();
    const rec = session.results[p.id];
    if (!rec || rec.result !== 'wrong' || busy) return;
    busy = true;
    try {
      await db.restoreStat(p, rec.prev);
      const { stat } = await db.recordAnswer(p, true);
      stats.set(p.id, stat);
      rec.result = 'correct';
      rec.overridden = true;
      // 직접 정답 처리한 답을 이 문제의 정답에 반영해서, 다음부터는 바로 정답으로 채점
      const ch = acceptAnswer(p, rec);
      if (ch) {
        rec.answerChange = ch;
        await db.saveProblems([p]);
      }
      await save();
      await applyResult(p, rec, false);
      updateMain();
      let msg = '정답으로 처리했어요';
      if (ch?.kind === 'add') msg = `${ch.text != null ? `‘${ch.text}’` : numLabels(ch.nums)}도 정답으로 인정하도록 더했어요`;
      else if (ch) msg = `이 문제의 정답을 바꿨어요 → ${ch.text ?? numLabels(ch.nums)}`;
      toast(msg, 'ok', 3000);
    } finally {
      busy = false;
    }
  }

  /**
   * 정답 처리한 답을 문제의 정답에 반영. 바꾼 내용(되돌리기용) 또는 null
   * - 단답형: 인정 답(답1 | 답2)에 더하기
   * - 객관식(하나 고르기): 고른 번호도 정답으로 인정(둘 중 하나만 골라도 정답)
   * - 객관식(모두 고르기)·OX: 정답이 하나뿐이라 고른 답으로 바꾸기
   */
  function acceptAnswer(p, rec) {
    const prev = p.answer;
    if (p.type === 'short') {
      const v = String(rec.input || '').replace(/[|\n]/g, ' ').replace(/\s+/g, ' ').trim();
      const list = splitAccepted(p.answer);
      if (!v || list.some((a) => normText(a) === normText(v))) return null;
      p.answer = [...list, v].join(' | ');
      return { kind: 'add', text: v, prev };
    }
    if (p.type === 'mcq') {
      const chosen = [...new Set((rec.choice || []).map(Number).filter((n) => n > 0))].sort((a, b) => a - b);
      if (!chosen.length) return null;
      if (p.multi) {
        p.answer = chosen.join(',');
        return { kind: 'replace', nums: chosen, prev };
      }
      const nums = parseNums(p.answer);
      if (nums.includes(chosen[0])) return null;
      p.answer = [...nums, chosen[0]].sort((a, b) => a - b).join(',');
      return { kind: 'add', nums: [chosen[0]], prev };
    }
    if (p.type === 'ox') {
      const v = rec.choice?.[0];
      if (!v || parseOX(p.answer) === v) return null;
      p.answer = v;
      return { kind: 'replace', text: v, prev };
    }
    return null;
  }

  const answerChangeOf = (rec) => rec?.answerChange || (rec?.addedAnswer ? { kind: 'add', text: rec.addedAnswer } : null);

  /** 틀린 답 아래 '정답 처리' 버튼과, 누르면 무엇이 바뀌는지 */
  function overrideHtml(p, rec) {
    if (rec.result !== 'wrong') return '';
    let hint = '';
    if (p.type === 'short') {
      const v = String(rec.input || '').trim();
      if (!v) return '';
      hint = `누르면 ‘${esc(v)}’도 이 문제의 정답으로 더해서 다음부터는 바로 정답이 돼요`;
    } else if (p.type === 'mcq') {
      const chosen = (rec.choice || []).map(Number);
      if (!chosen.length) return '';
      hint = p.multi
        ? `누르면 이 문제의 정답이 바뀌어요 → ${numLabels(chosen)} (다음부터는 이렇게 골라야 정답)`
        : `누르면 ${numLabels(chosen)}도 정답으로 인정해서 다음부터는 바로 정답이 돼요`;
    } else if (p.type === 'ox') {
      if (!rec.choice?.[0]) return '';
      hint = `누르면 이 문제의 정답이 바뀌어요 → ${esc(rec.choice[0])}`;
    } else return '';
    return `<button type="button" class="btn btn-sm" data-act="override" style="margin-top:8px">${p.type === 'short' ? '사실 맞게 썼어요' : '사실 맞게 골랐어요'} → 정답 처리</button>
      <div class="tiny muted" style="margin-top:4px">${hint}</div>`;
  }

  /** 정답 처리한 뒤 보여 줄 안내 + 되돌리기 */
  function overriddenHtml(p, rec, ansText) {
    const ch = answerChangeOf(rec);
    if (!ch) return '직접 정답으로 처리했어요';
    let msg;
    if (ch.kind === 'add' && ch.text != null) {
      msg = `이제 ‘<b>${esc(ch.text)}</b>’도 정답으로 인정돼요.<div class="small muted" style="margin-top:4px">인정되는 답: ${esc(ansText)}</div>`;
    } else if (ch.kind === 'add') {
      msg = `이제 <b>${numLabels(ch.nums)}</b>도 정답으로 인정돼요.<div class="small muted" style="margin-top:4px">정답: ${esc(ansText)} (이 중 하나만 골라도 정답)</div>`;
    } else {
      const before = p.type === 'ox' ? parseOX(ch.prev) : numLabels(parseNums(ch.prev));
      msg = `이 문제의 정답을 바꿨어요 → <b>${esc(ch.text ?? numLabels(ch.nums))}</b>${before ? ` <span class="small muted">(원래 ${esc(before)})</span>` : ''}`;
    }
    return `직접 정답으로 처리했어요. ${msg}
      <div><button type="button" class="btn btn-ghost btn-sm" data-act="undo-accept" style="margin-top:4px">${ch.kind === 'add' ? '인정 답에서 빼기' : '원래 정답으로 되돌리기'}</button></div>`;
  }

  /** 정답 처리로 바꾼 정답을 되돌리기 (이번 채점 결과는 그대로) */
  async function undoAccept() {
    const p = cur();
    const rec = session.results[p.id];
    const ch = answerChangeOf(rec);
    if (!ch || busy) return;
    if (ch.kind === 'add' && ch.text != null) p.answer = splitAccepted(p.answer).filter((a) => normText(a) !== normText(ch.text)).join(' | ');
    else if (ch.kind === 'add') p.answer = parseNums(p.answer).filter((n) => !ch.nums.includes(n)).join(',');
    else p.answer = ch.prev;
    delete rec.answerChange;
    delete rec.addedAnswer;
    await db.saveProblems([p]);
    await save();
    await applyResult(p, rec, false);
    toast(ch.kind === 'add' ? '인정 답에서 뺐어요 (이번 채점은 정답 그대로)' : '원래 정답으로 되돌렸어요 (이번 채점은 정답 그대로)');
  }

  async function summary() {
    stopClock();
    inKk = false;
    pad?.destroy();
    pad = null;
    const firstFinish = !session.timerDone;
    session.timerDone = true; // 끝난 뒤 틀린 문제를 다시 보는 시간은 세지 않음
    session.paused = false;
    session.finished = true;
    const recs = session.pids.map((id) => ({ id, rec: session.results[id] }));
    const correct = recs.filter((r) => r.rec?.result === 'correct' || r.rec?.result === 'self-correct').length;
    const wrongs = recs.filter((r) => r.rec?.result === 'wrong' || r.rec?.result === 'self-wrong');
    const total = correct + wrongs.length;
    const skipped = recs.length - total;
    const pct = total ? Math.round((correct / total) * 100) : 0;
    const totalMs = session.elapsedMs;
    const answered = recs.filter((r) => r.rec).length;
    if (firstFinish && session.setId) {
      // 문제집별 풀이 기록 (최근 20번) — 같은 방식으로 같은 수의 문제를 푼 지난 기록과 비교
      const set = await db.getSet(session.setId);
      if (set) {
        const hist = Array.isArray(set.history) ? set.history : [];
        const prevEntry = [...hist].reverse().find((h) => h.title === session.title && h.n === session.pids.length);
        if (prevEntry) session.prevMs = prevEntry.ms;
        set.history = [...hist, { at: Date.now(), title: session.title, n: session.pids.length, graded: total, correct, ms: totalMs }].slice(-20);
        await db.saveSet(set);
      }
    }
    await save();
    let compare = '';
    if (session.prevMs && totalMs) {
      const diff = totalMs - session.prevMs;
      if (diff <= -5000) compare = `지난번(${fmtDuration(session.prevMs)})보다 <b class="st-ok">${fmtDuration(-diff)} 빨라졌어요</b> 🚀`;
      else if (diff >= 5000) compare = `지난번(${fmtDuration(session.prevMs)})보다 ${fmtDuration(diff)} 더 걸렸어요`;
      else compare = `지난번(${fmtDuration(session.prevMs)})과 거의 같아요`;
    }
    const slow = recs.filter((r) => r.rec?.ms > 0).sort((a, b) => b.rec.ms - a.rec.ms).slice(0, 3);
    root.innerHTML = `
      <div class="solve-head">
        <button type="button" class="icon-btn" data-act="exit" aria-label="나가기">✕</button>
        <div class="solve-title"><div class="small muted">${esc(session.title)}</div><div class="progress ok"><i style="width:100%"></i></div></div>
        <div class="count">완료</div>
      </div>
      <div class="summary">
        <div style="font-size:2.6rem">${!total ? '🙂' : pct >= 80 ? '🎉' : pct >= 50 ? '👍' : '💪'}</div>
        <h2>풀이 끝!</h2>
        <div class="score-big">${correct} / ${total}</div>
        <div class="muted">${total ? `정답률 ${pct}%` : '채점한 문제가 없어요'}${skipped ? ` · 건너뜀 ${skipped}` : ''}</div>
        ${totalMs ? `<div class="time-line">⏱ 걸린 시간 <b>${fmtDuration(totalMs)}</b>${answered ? ` · 문제당 평균 ${fmtDuration(totalMs / answered)}` : ''}</div>` : ''}
        ${compare ? `<div class="small" style="margin-top:4px">${compare}</div>` : ''}
      </div>
      ${slow.length > 1 ? `
        <div class="section-title">오래 걸린 문제</div>
        <div class="card plist">${slow.map((r) => {
          const p = probs.get(r.id);
          const res = r.rec.result;
          const mark = res === 'correct' || res === 'self-correct' ? '<span class="st-ok">○</span>' : res === 'wrong' || res === 'self-wrong' ? '<span class="st-bad">✕</span>' : '';
          return `<button type="button" class="prow" data-jump="${session.pids.indexOf(r.id)}"><span class="pnum">${noOf(p)}</span><span class="ptext">${esc(snippet(p))}</span><span class="pstat">${fmtDuration(r.rec.ms)} ${mark}</span></button>`;
        }).join('')}</div>` : ''}
      ${wrongs.length ? `
        <div class="section-title">틀린 문제 ${wrongs.length}개 — 오답노트에 저장됐어요</div>
        <div class="card plist">${wrongs.map((r) => {
          const p = probs.get(r.id);
          return `<button type="button" class="prow" data-jump="${session.pids.indexOf(r.id)}"><span class="pnum">${noOf(p)}</span><span class="ptext">${esc(snippet(p))}</span><span class="pstat st-bad">✕</span></button>`;
        }).join('')}</div>` : ''}
      <div class="stack" style="margin-top:16px">
        ${wrongs.length ? '<button type="button" class="btn btn-primary btn-block btn-big" data-act="retry-wrong">틀린 문제만 다시 풀기</button>' : ''}
        ${wrongs.length ? '<button type="button" class="btn btn-block" data-act="kk-wrong">✍️ 틀린 문제 깜지 쓰고 풀기</button>' : ''}
        <button type="button" class="btn btn-block" data-act="restart">처음부터 다시 풀기</button>
        <a class="btn btn-block" href="#/wrong">오답노트 보기</a>
        <a class="btn btn-block" href="${exitHref}">나가기</a>
      </div>`;
    showAd('result'); // 다 푼 뒤 결과 화면 맨 아래 (버튼과 떨어진 자리)
    root.querySelector('[data-act="retry-wrong"]')?.addEventListener('click', () => {
      startSession({ title: `${session.title.replace(/ · 틀린 문제$/, '')} · 틀린 문제`, pids: wrongs.map((r) => r.id), setId: session.setId, mode: 'retry' });
    });
    root.querySelector('[data-act="kk-wrong"]')?.addEventListener('click', () => {
      startSession({ title: `${session.title.replace(/ · (틀린 문제|깜지)$/, '')} · 깜지`, pids: wrongs.map((r) => r.id), setId: session.setId, mode: 'retry', kkamji: true });
    });
    root.querySelector('[data-act="restart"]')?.addEventListener('click', () => {
      startSession({ title: session.title, pids: session.pids, setId: session.setId, mode: session.mode, kkamji: !!session.kkamji });
    });
  }

  // ---------- 입력 ----------
  root.addEventListener('click', async (e) => {
    const img = e.target.closest('.figs img');
    if (img) { zoomImage(img.src); return; }
    const jump = e.target.closest('[data-jump]');
    if (jump) {
      session.index = +jump.dataset.jump;
      session.finished = false;
      await save();
      await show();
      return;
    }
    const choice = e.target.closest('.choice[data-c]');
    if (choice && !graded && !choice.disabled) {
      const p = cur();
      const v = p.type === 'ox' ? choice.dataset.c : Number(choice.dataset.c);
      if (p.type === 'mcq' && p.multi) { if (sel.has(v)) sel.delete(v); else sel.add(v); }
      else sel = new Set([v]);
      markSelection();
      updateMain();
      if (settings.instantGrade && !(p.type === 'mcq' && p.multi)) await submit();
      return;
    }
    const nb = e.target.closest('[data-note]');
    if (nb) { await noteAction(nb); return; }
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    if (act === 'pause') await setPaused(!session.paused);
    else if (act === 'resume') await setPaused(false);
    else if (act === 'exit') go(exitHref);
    else if (act === 'main') await mainAction();
    else if (act === 'prev') await prev();
    else if (act === 'skip') await next();
    else if (act === 'override') await override();
    else if (act === 'undo-accept' || act === 'unaccept') await undoAccept();
    else if (act === 'write-exp') await writeExplanation();
    else if (act === 'note-edit') await startNote();
    else if (act === 'ask-ai') {
      const p = cur();
      await openAsk({
        p,
        rec: session.results[p.id],
        onExplanationChange: async () => {
          if (cur() !== p) return;
          const el = $('#explain', root);
          if (el) el.innerHTML = await explainHtml(p);
          const wb = $('[data-act="write-exp"]', root);
          if (wb) wb.textContent = expBtnLabel(p);
        },
      });
    }
    else if (act === 'shuffle') {
      settings.shuffleChoices = !settings.shuffleChoices;
      await db.updateSettings({ shuffleChoices: settings.shuffleChoices });
      const btn = e.target.closest('[data-act]');
      btn.classList.toggle('on', settings.shuffleChoices);
      btn.setAttribute('aria-pressed', String(settings.shuffleChoices));
      if (!graded) {
        await renderAnswerArea(cur());
        updateMain();
        toast(settings.shuffleChoices ? '보기 순서를 섞었어요' : '원래 순서로 돌렸어요');
      } else {
        toast(settings.shuffleChoices ? '다음 문제부터 보기 순서를 섞어요' : '다음 문제부터 원래 순서로 보여요');
      }
    } else if (act === 'kk-next') await kkMain();
    else if (act === 'kk-skip') {
      const p = cur();
      (session.kk[p.id] ||= { count: 0 }).done = true;
      await save();
      await show();
    } else if (act === 'kk-clear') { pad?.clear(); updateKkMain(); }
    else if (act === 'kk-mode' || act === 'kk-content' || act === 'kk-target') {
      const v = e.target.closest('[data-act]').dataset.v;
      if (act === 'kk-mode') kkSet('mode', v);
      else if (act === 'kk-content') kkSet('content', v);
      else kkSet('target', +v);
      const group = e.target.closest('.chips');
      group?.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c.dataset.v === v));
      const p = cur();
      if (act === 'kk-mode') renderKkWrite(p);
      if (act === 'kk-content') { await renderKkRef(p); if (kkPrefs.mode === 'type') renderKkWrite(p); }
      if (act === 'kk-target') {
        const k = session.kk[p.id] || { count: 0 };
        $('#kkCount', root).textContent = `${Math.min(k.count, kkPrefs.target)} / ${kkPrefs.target}`;
      }
      updateKkMain();
    }
    else if (act === 'self-correct') await selfGrade(true);
    else if (act === 'self-wrong') await selfGrade(false);
    else if (act === 'ai-grade') await aiGrade();
    else if (act === 'essay-flip') await flipEssay();
    else if (act === 'original') { const p = cur(); viewOriginal(p.fileId, p.page); }
    else if (act === 'star') {
      const p = cur();
      const st = await db.patchStat(p, { starred: !stats.get(p.id)?.starred });
      stats.set(p.id, st);
      e.target.closest('[data-act]').classList.toggle('on', !!st.starred);
      toast(st.starred ? '별표를 달았어요' : '별표를 뺐어요');
    }
  });

  const onKey = async (e) => {
    if (document.querySelector('.modal-wrap, .stage-wrap')) return;
    if (session.index >= session.pids.length) return;
    if (session.paused) { // 일시정지 중에는 Enter·Space로 다시 시작만
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); await setPaused(false); }
      return;
    }
    const tag = e.target?.tagName;
    if (e.key === 'Enter') {
      if (tag === 'TEXTAREA' || tag === 'A' || tag === 'SUMMARY') return;
      if (tag === 'BUTTON' && !e.target.closest('.choice')) return; // 다른 버튼은 원래대로 눌림
      e.preventDefault();
      await mainAction();
      return;
    }
    if (tag === 'INPUT' || tag === 'TEXTAREA' || e.ctrlKey || e.metaKey || e.altKey) return;
    let c = null;
    if (/^[1-9]$/.test(e.key)) c = e.key;
    else if (e.key === 'o' || e.key === 'O') c = 'O';
    else if (e.key === 'x' || e.key === 'X') c = 'X';
    if (c) {
      // 숫자 키는 화면에 보이는 순서대로 (보기를 섞었을 때도)
      if (/^\d$/.test(c) && cur()?.type === 'mcq') $$('#answer .choice', root)[+c - 1]?.click();
      else $(`.choice[data-c="${c}"]`, root)?.click();
      return;
    }
    if (e.key === 'ArrowRight') await next();
    else if (e.key === 'ArrowLeft') await prev();
  };
  document.addEventListener('keydown', onKey);

  await show();
  return () => {
    live = false;
    stopClock();
    // 이 화면에서 새 풀이를 시작해 나가는 경우(다시 풀기 등)엔 이미 새 세션이 저장돼 있으니 덮어쓰지 않음
    db.kvGet('session').then((s) => { if (s?.id === session.id) save(); }).catch(() => {});
    clearInterval(ticker);
    flushNote({ close: true });
    pad?.destroy();
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pagehide', onPageHide);
  };
}

function emptyView(root) {
  root.innerHTML = `
    <div class="empty" style="padding-top:80px">
      <div style="font-size:2.4rem">🙂</div>
      <p>지금 풀고 있는 문제가 없어요.</p>
      <a class="btn btn-primary" href="#/">문제집으로</a>
    </div>`;
}

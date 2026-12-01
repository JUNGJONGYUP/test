// 문제 풀이: 한 문제씩 → 채점 → 정답 표시 → 틀리면 해설 자동 펼침 → 오답노트 기록
import * as db from '../db.js';
import { $, $$, esc, circled, parseNums, parseOX, fmtClock, fmtDuration } from '../util.js';
import { toast, zoomImage, openModal } from '../ui.js';
import { go } from '../router.js';
import { md, mdInline } from '../render.js';
import { TYPES, grade, answerLabel, choiceCount, snippet } from '../model.js';
import { viewOriginal, hasOriginal } from '../viewer.js';
import { startSession } from '../session.js';

const DONE_RESULTS = new Set(['correct', 'wrong', 'unknown', 'self-correct', 'self-wrong', 'self-pending']);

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
  const originalOk = new Map();
  const exitHref = session.setId ? `#/set/${session.setId}` : session.mode === 'wrong' ? '#/wrong' : '#/';

  let sel = new Set();
  let graded = null;
  let busy = false;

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
    if (segStart && Date.now() - lastCheckpoint > 15000) { // 15초마다 저장 (앱이 갑자기 꺼져도 시간이 남게)
      lastCheckpoint = Date.now();
      stopClock();
      startClock();
      save();
    }
  }, 1000);
  const onVisibility = () => {
    if (document.hidden) { stopClock(); save(); } else { startClock(); renderClock(); }
  };
  const onPageHide = () => { stopClock(); save(); };
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', onPageHide);

  async function show() {
    stopClock(); // 지금까지의 시간을 보던 문제에 붙이고
    if (session.index >= session.pids.length) return summary();
    startClock(); // 새 문제부터 다시 셈
    const p = cur();
    const st = stats.get(p.id);
    const rec = session.results[p.id];
    graded = rec && DONE_RESULTS.has(rec.result) ? rec : null;
    sel = new Set(graded?.choice || []);
    const n = session.pids.length;
    const i = session.index;
    root.innerHTML = `
      <div class="solve-head">
        <button type="button" class="icon-btn" data-act="exit" aria-label="나가기">✕</button>
        <div class="solve-title">
          <div class="small muted">${esc(session.title)}</div>
          <div class="progress"><i style="width:${Math.round((i / n) * 100)}%"></i></div>
        </div>
        <button type="button" class="timer ${settings.showTimer === false || session.timerDone ? 'hidden' : ''}" id="clock" data-act="pause" title="눌러서 일시정지">⏱ ${fmtClock(elapsedNow())}</button>
        <div class="count">${i + 1} / ${n}</div>
      </div>
      <div class="q-meta">
        ${p.number ? `<span class="qnum">${esc(p.number)}.</span>` : ''}
        <span class="badge">${TYPES[p.type] || ''}</span>
        ${p.section ? `<span class="badge">${esc(p.section)}</span>` : ''}
        ${p.multi ? '<span class="badge badge-warn">모두 고르기</span>' : ''}
        ${st?.wrongCount ? `<span class="badge badge-err">✕ ${st.wrongCount}번 틀렸던 문제</span>` : ''}
        <span class="spacer"></span>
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
    if (p.type === 'mcq') {
      const count = choiceCount(p);
      box.innerHTML = `<div class="choices">${Array.from({ length: count }, (_, k) => `
        <button type="button" class="choice" data-c="${k + 1}"><span class="num">${circled(k + 1)}</span><span class="ctext"></span></button>`).join('')}</div>`;
      const texts = await Promise.all(Array.from({ length: count }, (_, k) => mdInline(p.choices[k] || '')));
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
    if (p.type === 'mcq') return (rec.choice || []).map(Number).sort((a, b) => a - b).map(circled).join(', ');
    if (p.type === 'ox') return rec.choice?.[0] || '';
    return rec.input || '';
  }

  async function applyResult(p, rec, fresh) {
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
    }
    const ansText = answerLabel(p);
    const mine = myAnswer(p, rec);
    let cls = 'neutral';
    let title = '';
    let sub = '';
    switch (rec.result) {
      case 'correct':
        cls = 'ok'; title = '⭕ 정답이에요!';
        if (rec.overridden) sub = '직접 정답으로 처리했어요';
        else if (p.type === 'short') sub = `정답: <b>${esc(ansText)}</b>`;
        break;
      case 'wrong':
        cls = 'bad'; title = '❌ 틀렸어요';
        sub = `정답: <b>${esc(ansText)}</b>${mine ? ` <span class="muted">· 내 답: ${esc(mine)}</span>` : ''}`;
        break;
      case 'self-correct': cls = 'ok'; title = '⭕ 맞았어요'; break;
      case 'self-wrong': cls = 'bad'; title = '❌ 틀렸어요'; break;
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
        ${p.type === 'short' && rec.result === 'wrong' ? '<button type="button" class="btn btn-sm" data-act="override" style="margin-top:8px">사실 맞게 썼어요 → 정답 처리</button>' : ''}
        ${p.type === 'essay' ? `<div class="preview-box md" id="modelAnswer" style="margin-top:8px"></div>` : ''}
        ${p.type === 'essay' && rec.result === 'self-pending' ? '<div class="grid-2" style="margin-top:10px"><button type="button" class="btn" data-act="self-wrong">❌ 틀렸어요</button><button type="button" class="btn btn-primary" data-act="self-correct">⭕ 맞았어요</button></div>' : ''}
        <details class="explain" ${openExplain ? 'open' : ''}>
          <summary>해설</summary>
          <div class="md" id="explain"></div>
          <div class="explain-tools"><button type="button" class="btn btn-ghost btn-sm" data-act="write-exp">${expBtnLabel(p)}</button></div>
        </details>
      </div>`;
    if (p.type === 'essay') $('#modelAnswer', fb).innerHTML = p.answer ? `<b>모범답안</b>${await md(p.answer)}` : '<span class="muted">등록된 모범답안이 없어요.</span>';
    $('#explain', fb).innerHTML = await explainHtml(p);
    if (fresh) fb.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  const expBtnLabel = (p) => (p.explanation ? '✏️ 해설 고치기' : '✏️ 해설 쓰기');
  const explainHtml = async (p) => (p.explanation
    ? md(p.explanation)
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
    if (graded) await next();
    else await submit();
  }

  async function selfGrade(ok) {
    const p = cur();
    const rec = session.results[p.id];
    if (!rec || rec.result !== 'self-pending' || busy) return;
    busy = true;
    try {
      const { prev, stat } = await db.recordAnswer(p, ok);
      stats.set(p.id, stat);
      rec.result = ok ? 'self-correct' : 'self-wrong';
      rec.prev = prev;
      graded = rec;
      await save();
      await applyResult(p, rec, false);
      updateMain();
    } finally {
      busy = false;
    }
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
      await save();
      await applyResult(p, rec, false);
      updateMain();
      toast('정답으로 처리했어요');
    } finally {
      busy = false;
    }
  }

  async function summary() {
    stopClock();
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
          return `<button type="button" class="prow" data-jump="${session.pids.indexOf(r.id)}"><span class="pnum">${esc(p.number || '')}</span><span class="ptext">${esc(snippet(p))}</span><span class="pstat">${fmtDuration(r.rec.ms)} ${mark}</span></button>`;
        }).join('')}</div>` : ''}
      ${wrongs.length ? `
        <div class="section-title">틀린 문제 ${wrongs.length}개 — 오답노트에 저장됐어요</div>
        <div class="card plist">${wrongs.map((r) => {
          const p = probs.get(r.id);
          return `<button type="button" class="prow" data-jump="${session.pids.indexOf(r.id)}"><span class="pnum">${esc(p.number || '')}</span><span class="ptext">${esc(snippet(p))}</span><span class="pstat st-bad">✕</span></button>`;
        }).join('')}</div>` : ''}
      <div class="stack" style="margin-top:16px">
        ${wrongs.length ? '<button type="button" class="btn btn-primary btn-block btn-big" data-act="retry-wrong">틀린 문제만 다시 풀기</button>' : ''}
        <button type="button" class="btn btn-block" data-act="restart">처음부터 다시 풀기</button>
        <a class="btn btn-block" href="#/wrong">오답노트 보기</a>
        <a class="btn btn-block" href="${exitHref}">나가기</a>
      </div>`;
    root.querySelector('[data-act="retry-wrong"]')?.addEventListener('click', () => {
      startSession({ title: `${session.title.replace(/ · 틀린 문제$/, '')} · 틀린 문제`, pids: wrongs.map((r) => r.id), setId: session.setId, mode: 'retry' });
    });
    root.querySelector('[data-act="restart"]')?.addEventListener('click', () => {
      startSession({ title: session.title, pids: session.pids, setId: session.setId, mode: session.mode });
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
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    if (act === 'pause') await setPaused(!session.paused);
    else if (act === 'resume') await setPaused(false);
    else if (act === 'exit') go(exitHref);
    else if (act === 'main') await mainAction();
    else if (act === 'prev') await prev();
    else if (act === 'skip') await next();
    else if (act === 'override') await override();
    else if (act === 'write-exp') await writeExplanation();
    else if (act === 'self-correct') await selfGrade(true);
    else if (act === 'self-wrong') await selfGrade(false);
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
    if (c) { $(`.choice[data-c="${c}"]`, root)?.click(); return; }
    if (e.key === 'ArrowRight') await next();
    else if (e.key === 'ArrowLeft') await prev();
  };
  document.addEventListener('keydown', onKey);

  await show();
  return () => {
    stopClock();
    // 이 화면에서 새 풀이를 시작해 나가는 경우(다시 풀기 등)엔 이미 새 세션이 저장돼 있으니 덮어쓰지 않음
    db.kvGet('session').then((s) => { if (s?.id === session.id) save(); }).catch(() => {});
    clearInterval(ticker);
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

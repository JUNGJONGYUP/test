// 문제집 상세: 풀기 방식 선택, 관리, 문제 목록
import * as db from '../db.js';
import { esc, fmtDate, fmtDuration, fmtClock, pickFiles, downloadFile } from '../util.js';
import { toast, confirmDialog, promptDialog, openModal } from '../ui.js';
import { go } from '../router.js';
import { startSession } from '../session.js';
import { snippet } from '../model.js';
import { forgetDoc } from '../viewer.js';

/** 아직 읽지 않은 쪽 범위 [[from,to], …] */
export function remainingRanges(src) {
  if (!src?.pages) return [];
  const covered = new Array(src.pages + 2).fill(false);
  for (const r of src.done || []) {
    const [a, b] = String(r).split('-').map(Number);
    if (!a || !b) continue;
    for (let i = a; i <= b && i <= src.pages; i++) covered[i] = true;
  }
  const out = [];
  let s = null;
  for (let i = 1; i <= src.pages; i++) {
    if (!covered[i] && s === null) s = i;
    if (covered[i] && s !== null) { out.push([s, i - 1]); s = null; }
  }
  if (s !== null) out.push([s, src.pages]);
  return out;
}

export default async function setView(root, setId) {
  const set = await db.getSet(setId);
  if (!set) {
    root.innerHTML = '<div class="empty"><p>문제집을 찾을 수 없어요.</p><a class="btn" href="#/">홈으로</a></div>';
    return;
  }
  const [problems, stats, files, session] = await Promise.all([
    db.getProblems(setId), db.getStatsMap(setId), db.getFilesBySet(setId), db.kvGet('session'),
  ]);
  const st = (p) => stats.get(p.id);
  const solved = problems.filter((p) => st(p)?.attempts);
  const unsolved = problems.filter((p) => !st(p)?.attempts);
  const wrong = problems.filter((p) => st(p)?.inWrong);
  const starred = problems.filter((p) => st(p)?.starred);
  const attempts = solved.reduce((n, p) => n + (st(p).attempts || 0), 0);
  const correct = solved.reduce((n, p) => n + (st(p).correct || 0), 0);
  const acc = attempts ? `${Math.round((correct / attempts) * 100)}%` : '-';
  const noAnswer = problems.filter((p) => !p.answer).length;
  const resume = session && !session.finished && session.setId === setId ? session : null;
  const localIds = new Set(files.map((f) => f.id));
  const sources = (set.sources || []).filter((s) => s.kind !== 'text');
  const missing = sources.filter((s) => !localIds.has(s.id));
  const leftover = sources
    .filter((s) => s.kind === 'pdf')
    .map((s) => ({ s, ranges: remainingRanges(s) }))
    .filter((x) => x.ranges.length);

  root.innerHTML = `
    <div class="page-head"><a class="back" href="#/">‹ 문제집</a></div>
    <div class="card">
      <div class="row nowrap">
        <h1 style="flex:1">${esc(set.title)}</h1>
        <button type="button" class="icon-btn" data-act="rename" title="이름 바꾸기">✎</button>
      </div>
      <div class="small muted">${esc(set.sourceName || '')}${set.createdAt ? ` · ${fmtDate(set.createdAt).slice(0, 10)}` : ''}</div>
      <div class="stat-grid">
        <div class="stat"><b>${problems.length}</b><span>문제</span></div>
        <div class="stat"><b>${solved.length}</b><span>푼 문제</span></div>
        <div class="stat"><b>${acc}</b><span>정답률</span></div>
        <div class="stat"><b class="${wrong.length ? 'st-bad' : ''}">${wrong.length}</b><span>오답노트</span></div>
      </div>
    </div>

    ${resume ? `<div class="card quick"><div class="q-icon">▶️</div><div class="q-body"><div class="q-title">이어 풀기</div><div class="small muted">${Math.min(resume.index + 1, resume.pids.length)} / ${resume.pids.length}${resume.elapsedMs ? ` · ⏱ ${fmtClock(resume.elapsedMs)}` : ''}</div></div><a class="btn btn-primary btn-sm" href="#/solve">계속</a></div>` : ''}
    ${noAnswer ? `<div class="notice">정답이 없는 문제가 <b>${noAnswer}</b>개 있어요. 정답이 없으면 채점이 안 되니 <a href="#/edit/${esc(setId)}/noanswer">편집</a>에서 넣어 주세요.</div>` : ''}
    ${leftover.map(({ s, ranges }) => `<div class="notice info">‘${esc(s.name)}’에서 아직 안 읽은 쪽: ${ranges.map(([a, b]) => (a === b ? a : `${a}–${b}`)).join(', ')}쪽 <button type="button" class="btn btn-sm" style="margin-left:6px" data-act="resume" data-src="${esc(s.id)}">이어서 읽기</button></div>`).join('')}
    ${missing.length ? `<div class="notice">이 기기에는 원본 파일이 없어서 ‘원본 보기’와 ‘그림 자르기’를 쓸 수 없어요. <button type="button" class="btn btn-sm" style="margin-left:6px" data-act="relink">원본 연결</button></div>` : ''}

    <div class="section-title">풀기</div>
    <div class="action-grid">
      <button type="button" class="btn btn-primary" data-act="all" ${problems.length ? '' : 'disabled'}>처음부터 풀기</button>
      <button type="button" class="btn" data-act="random" ${problems.length ? '' : 'disabled'}>섞어서 풀기</button>
      <button type="button" class="btn" data-act="unsolved" ${unsolved.length ? '' : 'disabled'}>안 푼 문제 (${unsolved.length})</button>
      <button type="button" class="btn" data-act="wrong" ${wrong.length ? '' : 'disabled'}>오답노트 (${wrong.length})</button>
      <button type="button" class="btn" data-act="starred" ${starred.length ? '' : 'disabled'}>★ 별표 (${starred.length})</button>
      <button type="button" class="btn" data-act="range" ${problems.length ? '' : 'disabled'}>범위 정해서 풀기</button>
    </div>
    ${historyHtml(set)}

    <div class="section-title">관리</div>
    <div class="action-grid">
      <a class="btn" href="#/edit/${esc(setId)}">✎ 문제·정답·해설 편집</a>
      <a class="btn" href="#/import/${esc(setId)}">＋ 파일 더 읽기</a>
      <button type="button" class="btn" data-act="export">내보내기 (JSON)</button>
      <button type="button" class="btn" data-act="reset">풀이 기록 초기화</button>
      <button type="button" class="btn btn-danger" data-act="delete">문제집 삭제</button>
    </div>

    <div class="section-title">문제 ${problems.length}개</div>
    <div class="card plist">
      ${problems.length ? problems.map((p, i) => {
        const s = st(p);
        const icon = !s?.attempts ? '<span class="muted">·</span>' : s.lastResult === 'correct' ? '<span class="st-ok">○</span>' : '<span class="st-bad">✕</span>';
        return `<button type="button" class="prow" data-i="${i}"><span class="pnum">${esc(p.number || i + 1)}</span><span class="ptext">${esc(snippet(p))}</span><span class="pstat">${s?.starred ? '★ ' : ''}${s?.inWrong ? '<span class="badge badge-err">오답</span> ' : ''}${icon}</span></button>`;
      }).join('') : '<div class="empty small">문제가 없어요. ＋ 파일 더 읽기나 편집에서 추가해 보세요.</div>'}
    </div>`;

  const ids = (list) => list.map((p) => p.id);
  root.addEventListener('click', async (e) => {
    const row = e.target.closest('.prow[data-i]');
    if (row) {
      startSession({ title: set.title, pids: ids(problems), setId, startIndex: +row.dataset.i });
      return;
    }
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    if (act === 'all') startSession({ title: set.title, pids: ids(problems), setId });
    else if (act === 'random') startSession({ title: `${set.title} · 섞어서`, pids: ids(problems), setId, random: true });
    else if (act === 'unsolved') startSession({ title: `${set.title} · 안 푼 문제`, pids: ids(unsolved), setId });
    else if (act === 'wrong') startSession({ title: `${set.title} · 오답노트`, pids: ids(wrong), setId, mode: 'wrong' });
    else if (act === 'starred') startSession({ title: `${set.title} · 별표`, pids: ids(starred), setId });
    else if (act === 'range') pickRange(set, problems);
    else if (act === 'rename') {
      const title = await promptDialog('문제집 이름', { value: set.title });
      if (title && title.trim()) {
        set.title = title.trim();
        await db.saveSet(set);
        go(`#/set/${setId}`);
      }
    } else if (act === 'export') {
      const data = await db.exportSet(setId);
      downloadFile(`${set.title}.json`, JSON.stringify(data, null, 1));
    } else if (act === 'reset') {
      if (await confirmDialog('이 문제집의 풀이 기록(정답률·오답노트·별표)을 지울까요?', { ok: '초기화', danger: true })) {
        await db.resetSetStats(setId);
        toast('풀이 기록을 지웠어요');
        go(`#/set/${setId}`);
      }
    } else if (act === 'delete') {
      if (await confirmDialog(`‘${set.title}’ 문제집과 풀이 기록을 삭제할까요?\n동기화 중이면 다른 기기에서도 지워지고, 되돌릴 수 없어요.`, { ok: '삭제', danger: true })) {
        await db.deleteSet(setId);
        toast('삭제했어요');
        go('#/');
      }
    } else if (act === 'relink') {
      relink(set, missing);
    } else if (act === 'resume') {
      const src = (set.sources || []).find((s) => s.id === btn.dataset.src);
      const r = remainingRanges(src)[0];
      if (!r) return;
      await db.kvSet('importResume', { setId, sourceId: src.id, from: r[0], to: src.pages });
      go(`#/import/${setId}`);
    }
  });
}

/** 최근 풀이 기록 (날짜 · 방식 · 점수 · 걸린 시간) */
function historyHtml(set) {
  const hist = Array.isArray(set.history) ? set.history.slice(-5).reverse() : [];
  if (!hist.length) return '';
  const short = (t) => {
    const s = String(t || '');
    return s.startsWith(set.title) ? (s.slice(set.title.length).replace(/^\s*·\s*/, '') || '전체') : s;
  };
  return `
    <div class="section-title">최근 풀이 기록</div>
    <div class="card plist">${hist.map((h) => `
      <div class="prow">
        <span class="pnum" style="min-width:74px">${esc(fmtDate(h.at).slice(5, 16))}</span>
        <span class="ptext">${esc(short(h.title))} · ${h.n}문제</span>
        <span class="pstat">${h.graded ? `${h.correct}/${h.graded}` : '-'} · ⏱ ${fmtDuration(h.ms)}</span>
      </div>`).join('')}
    </div>`;
}

async function pickRange(set, problems) {
  const first = problems[0]?.number || '1';
  const last = problems[problems.length - 1]?.number || String(problems.length);
  const v = await openModal({
    title: '범위 정해서 풀기',
    body: `
      <div class="grid-2">
        <div class="field"><label>시작 문제 번호</label><input type="text" class="r-from" value="${esc(first)}"></div>
        <div class="field"><label>끝 문제 번호</label><input type="text" class="r-to" value="${esc(last)}"></div>
      </div>
      <label class="check"><input type="checkbox" class="r-rand"><span>섞어서 풀기</span></label>
      <div class="small muted">번호가 단원마다 다시 시작하면 목록에서 처음 나오는 번호를 기준으로 해요.</div>`,
    actions: [
      { label: '취소', value: null },
      { label: '풀기', primary: true, value: (b) => ({ from: b.querySelector('.r-from').value.trim(), to: b.querySelector('.r-to').value.trim(), rand: b.querySelector('.r-rand').checked }) },
    ],
  });
  if (!v) return;
  let i0 = problems.findIndex((p) => p.number === v.from);
  if (i0 < 0) i0 = Math.max(0, (parseInt(v.from, 10) || 1) - 1);
  let i1 = problems.findIndex((p, i) => i >= i0 && p.number === v.to);
  if (i1 < 0) i1 = Math.min(problems.length - 1, (parseInt(v.to, 10) || problems.length) - 1);
  if (i1 < i0) [i0, i1] = [i1, i0];
  const pids = problems.slice(i0, i1 + 1).map((p) => p.id);
  startSession({ title: `${set.title} · ${v.from}~${v.to}번`, pids, setId: set.id, random: v.rand });
}

async function relink(set, missing) {
  let src = missing[0];
  if (missing.length > 1) {
    const id = await openModal({
      title: '어떤 원본을 연결할까요?',
      body: missing.map((s) => `<button type="button" class="btn btn-block" style="margin-bottom:6px" data-pick="${esc(s.id)}">${esc(s.name)}</button>`).join(''),
      actions: [{ label: '취소', value: null }],
      onMount: (b, close) => b.addEventListener('click', (e) => { const t = e.target.closest('[data-pick]'); if (t) close(t.dataset.pick); }),
    });
    src = missing.find((s) => s.id === id);
  }
  if (!src) return;
  const [file] = await pickFiles({ accept: src.kind === 'pdf' ? '.pdf,application/pdf' : 'image/*' });
  if (!file) return;
  if (src.name && file.name !== src.name && !(await confirmDialog(`원래 파일 이름은 ‘${src.name}’인데 ‘${file.name}’을 골랐어요. 같은 파일이 맞나요?`, { ok: '연결' }))) return;
  await db.saveFile({ id: src.id, setId: set.id, name: file.name, type: file.type || 'application/pdf', blob: file, createdAt: Date.now() });
  forgetDoc(src.id);
  toast('원본을 연결했어요', 'ok');
  go(`#/set/${set.id}`);
}

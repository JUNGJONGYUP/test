// 오답노트: 틀린 문제 모아 보기 → 오답만 풀기
import * as db from '../db.js';
import { esc, fmtAgo } from '../util.js';
import { toast } from '../ui.js';
import { go } from '../router.js';
import { startSession } from '../session.js';
import { snippet } from '../model.js';

const RULE_TEXT = {
  0: '직접 뺄 때까지 남아 있어요',
  1: '다시 풀어서 맞히면 자동으로 빠져요',
  2: '2번 연속 맞히면 자동으로 빠져요',
};

export default async function wrong(root) {
  const [stats, sets, settings] = await Promise.all([db.getAllStats(), db.listSets(), db.getSettings()]);
  const setMap = new Map(sets.map((s) => [s.id, s]));
  const inWrong = stats.filter((s) => s.inWrong && setMap.has(s.setId));
  const graduated = stats.filter((s) => !s.inWrong && s.wrongCount > 0 && setMap.has(s.setId));
  const probs = await db.getProblemsByIds([...inWrong, ...graduated].map((s) => s.pid));

  const group = (list) => {
    const m = new Map();
    for (const s of list) {
      const p = probs.get(s.pid);
      if (!p) continue;
      if (!m.has(s.setId)) m.set(s.setId, []);
      m.get(s.setId).push({ p, s });
    }
    for (const items of m.values()) items.sort((a, b) => (a.p.order ?? 0) - (b.p.order ?? 0));
    return [...m.entries()].map(([setId, items]) => ({ set: setMap.get(setId), items }));
  };
  const groups = group(inWrong);
  const doneGroups = group(graduated);
  const allIds = groups.flatMap((g) => g.items.map((x) => x.p.id));

  const addCard = `
    <a class="card quick" href="#/note">
      <div class="q-icon">📥</div>
      <div class="q-body">
        <div class="q-title">틀린 문제 직접 넣기</div>
        <div class="small muted">종이 문제집에서 틀린 문제를 글·사진으로 넣어요</div>
      </div>
      <span class="btn btn-sm">넣기 ›</span>
    </a>`;

  root.innerHTML = `
    <div class="page-head"><h1>오답노트</h1></div>
    ${allIds.length ? `
      <div class="card">
        <div><b style="font-size:1.5rem">${allIds.length}</b> 문제</div>
        <div class="small muted">${RULE_TEXT[settings.wrongRule] || RULE_TEXT[1]} · <a href="#/settings">규칙 바꾸기</a></div>
        <div class="grid-2" style="margin-top:12px">
          <button type="button" class="btn btn-primary" data-act="all">전체 풀기</button>
          <button type="button" class="btn" data-act="all-random">섞어서 풀기</button>
        </div>
        <button type="button" class="btn btn-block" style="margin-top:8px" data-act="kk-all">✍️ 깜지 쓰고 풀기</button>
        <div class="tiny muted center" style="margin-top:6px">문제와 정답을 보고 여러 번 써 본 다음, 정답을 가리고 풀어요</div>
      </div>
      ${addCard}
      ${groups.map((g) => `
        <div class="section-title">${esc(g.set.title)} · ${g.items.length}문제</div>
        <div class="card">
          <div class="row">
            <button type="button" class="btn btn-sm" data-act="set" data-set="${esc(g.set.id)}">이 문제집 오답만 풀기</button>
            <button type="button" class="btn btn-sm" data-act="kk-set" data-set="${esc(g.set.id)}">✍️ 깜지</button>
          </div>
          <div class="plist" style="margin-top:6px">
            ${g.items.map(({ p, s }) => `
              <div class="prow">
                <span class="pnum">${esc(p.number || '')}</span>
                <span class="ptext">${esc(snippet(p))}<div class="tiny muted">✕ ${s.wrongCount || 1}번 틀림${s.lastWrongAt ? ` · ${fmtAgo(s.lastWrongAt)}` : ''}${s.streak ? ` · 연속 ${s.streak}번 맞힘` : ''}</div></span>
                <button type="button" class="btn btn-ghost btn-sm" data-act="kk-one" data-pid="${esc(p.id)}" title="깜지 쓰고 풀기" aria-label="깜지 쓰고 풀기">✍️</button>
                <button type="button" class="btn btn-ghost btn-sm" data-act="one" data-pid="${esc(p.id)}">풀기</button>
                <button type="button" class="btn btn-ghost btn-sm" data-act="remove" data-pid="${esc(p.id)}" title="오답노트에서 빼기">빼기</button>
              </div>`).join('')}
          </div>
        </div>`).join('')}
    ` : `
      <div class="card empty">
        <div style="font-size:2.4rem">🎉</div>
        <p>오답노트가 비어 있어요.</p>
        <p class="small">문제를 풀다가 틀리면 여기에 자동으로 모여요.<br>틀린 문제는 <b>✍️ 깜지 쓰고 풀기</b>로 여러 번 써 보며 외울 수 있어요.</p>
      </div>
      ${addCard}`}
    ${graduated.length ? `
      <details class="card">
        <summary><b>복습 완료한 문제 ${graduated.length}개</b> <span class="small muted">(예전에 틀렸다가 맞힌 문제)</span></summary>
        ${doneGroups.map((g) => `
          <div class="section-title">${esc(g.set.title)}</div>
          <div class="plist">${g.items.map(({ p, s }) => `
            <div class="prow">
              <span class="pnum">${esc(p.number || '')}</span>
              <span class="ptext">${esc(snippet(p))}<div class="tiny muted">✕ ${s.wrongCount}번 틀렸었음</div></span>
              <button type="button" class="btn btn-ghost btn-sm" data-act="readd" data-pid="${esc(p.id)}">다시 넣기</button>
            </div>`).join('')}</div>`).join('')}
        <button type="button" class="btn btn-sm" style="margin-top:10px" data-act="done-all">복습 완료 문제 다시 풀어 보기</button>
      </details>` : ''}`;

  root.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'all') startSession({ title: '오답노트', pids: allIds, mode: 'wrong' });
    else if (act === 'all-random') startSession({ title: '오답노트 · 섞어서', pids: allIds, mode: 'wrong', random: true });
    else if (act === 'set') {
      const g = groups.find((x) => x.set.id === b.dataset.set);
      startSession({ title: `${g.set.title} · 오답노트`, pids: g.items.map((x) => x.p.id), mode: 'wrong', setId: g.set.id });
    } else if (act === 'one') {
      startSession({ title: '오답노트', pids: [b.dataset.pid], mode: 'wrong' });
    } else if (act === 'kk-all') {
      startSession({ title: '오답노트 · 깜지', pids: allIds, mode: 'wrong', kkamji: true });
    } else if (act === 'kk-set') {
      const g = groups.find((x) => x.set.id === b.dataset.set);
      startSession({ title: `${g.set.title} · 깜지`, pids: g.items.map((x) => x.p.id), mode: 'wrong', setId: g.set.id, kkamji: true });
    } else if (act === 'kk-one') {
      startSession({ title: '오답노트 · 깜지', pids: [b.dataset.pid], mode: 'wrong', kkamji: true });
    } else if (act === 'remove' || act === 'readd') {
      const p = probs.get(b.dataset.pid);
      if (!p) return;
      await db.patchStat(p, act === 'remove' ? { inWrong: false, clearedAt: Date.now() } : { inWrong: true, streak: 0 });
      toast(act === 'remove' ? '오답노트에서 뺐어요' : '오답노트에 다시 넣었어요');
      go('#/wrong');
    } else if (act === 'done-all') {
      startSession({ title: '복습 완료 문제 다시 보기', pids: doneGroups.flatMap((g) => g.items.map((x) => x.p.id)), mode: 'review', random: true });
    }
  });
}

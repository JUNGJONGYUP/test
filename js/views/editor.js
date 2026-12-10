// 문제 편집: AI가 읽은 결과 확인, 정답·해설 직접 입력, 그림 자르기/추가
import * as db from '../db.js';
import { $, $$, esc, uid, pickFiles, normalizeImage, circled, parseNums, parseOX } from '../util.js';
import { toast, confirmDialog, zoomImage } from '../ui.js';
import { setLeaveGuard } from '../router.js';
import { TYPES, issuesOf, snippet, normalizeAnswer } from '../model.js';
import { md, breakSteps } from '../render.js';
import { cropFromOriginal } from '../viewer.js';
import { startSession } from '../session.js';

const FILTERS = { all: '전체', issues: '확인 필요', noanswer: '정답 없음', noexplain: '해설 없음', figure: '그림 있음' };
const HINTS = {
  mcq: '번호를 누르거나 숫자로 입력하세요. 정답이 여러 개 인정되면 2,4처럼 쓰세요.',
  ox: 'O 또는 X를 누르세요.',
  short: '인정할 답이 여러 개면 | 로 구분하세요. (예: 서울 | 서울특별시) 띄어쓰기·문장부호는 채점할 때 무시돼요.',
  essay: '모범답안을 적어 두면 풀 때 비교해서 스스로 채점할 수 있어요.',
};

export default async function editor(root, setId, arg) {
  const set = await db.getSet(setId);
  if (!set) {
    root.innerHTML = '<div class="empty"><p>문제집을 찾을 수 없어요.</p><a class="btn" href="#/">홈으로</a></div>';
    return;
  }
  const problems = await db.getProblems(setId);
  const files = await db.getFilesBySet(setId);
  const localFileIds = new Set(files.map((f) => f.id));
  const defaultFileId = (set.sources || []).find((s) => s.kind !== 'text' && localFileIds.has(s.id))?.id
    || files.find((f) => (f.type || '').includes('pdf'))?.id || files[0]?.id || null;
  const session = await db.kvGet('session');
  let filter = FILTERS[arg] ? arg : 'all';
  let openId = arg && !FILTERS[arg] ? arg : null;
  let query = '';
  let dirty = false;
  const fromSolve = !!(openId && session && !session.finished && session.pids?.includes(openId));

  root.innerHTML = `
    <div class="page-head">
      <a class="back" href="#/set/${esc(setId)}">‹ ${esc(set.title)}</a>
      ${fromSolve ? '<a class="btn btn-sm btn-primary" href="#/solve">풀던 문제로 돌아가기</a>' : ''}
    </div>
    <div class="row" style="margin-bottom:6px">
      <h1 style="flex:1">문제 편집</h1>
      <button type="button" class="btn btn-sm" data-act="add">＋ 문제 추가</button>
    </div>
    <p class="small muted">AI가 읽은 내용이 맞는지 확인하고 정답·해설을 넣거나 고칠 수 있어요. 문제를 눌러 펼치세요.</p>
    <div class="chips" id="filters"></div>
    <div style="margin:10px 0"><input type="search" id="q" placeholder="번호나 내용으로 찾기"></div>
    <div id="list"></div>`;
  const listEl = $('#list', root);
  const filtersEl = $('#filters', root);
  const find = (id) => problems.find((p) => p.id === id);
  const noOf = (p) => problems.indexOf(p) + 1; // 화면 번호는 나오는 순서대로

  const matches = (p) => {
    if (filter === 'issues' && !issuesOf(p).length) return false;
    if (filter === 'noanswer' && p.answer) return false;
    if (filter === 'noexplain' && p.explanation) return false;
    if (filter === 'figure' && !p.figureIds?.length) return false;
    if (query) {
      const q = query.toLowerCase();
      const hay = `${p.question} ${p.passage} ${(p.choices || []).join(' ')} ${p.explanation}`.toLowerCase();
      if (String(noOf(p)) !== query && p.number !== query && !hay.includes(q)) return false;
    }
    return true;
  };
  if (openId && find(openId) && !matches(find(openId))) filter = 'all';

  function renderFilters() {
    const counts = {
      all: problems.length,
      issues: problems.filter((p) => issuesOf(p).length).length,
      noanswer: problems.filter((p) => !p.answer).length,
      noexplain: problems.filter((p) => !p.explanation).length,
      figure: problems.filter((p) => p.figureIds?.length).length,
    };
    filtersEl.innerHTML = Object.entries(FILTERS)
      .map(([k, label]) => `<button type="button" class="chip ${filter === k ? 'on' : ''}" data-filter="${k}">${label} ${counts[k]}</button>`).join('');
  }

  function headHtml(p) {
    const iss = issuesOf(p);
    return `<span class="pnum">${noOf(p)}</span><span class="etext">${esc(snippet(p))}</span>`
      + iss.map((t) => `<span class="badge badge-warn">${t}</span>`).join('')
      + (!p.explanation ? '<span class="badge">해설 없음</span>' : '')
      + (p.figureIds?.length ? `<span class="badge badge-info">그림 ${p.figureIds.length}</span>` : '');
  }

  function renderList() {
    const shown = problems.filter(matches);
    listEl.innerHTML = shown.length
      ? shown.map((p) => `<div class="eitem" data-id="${esc(p.id)}"><button type="button" class="ehead" data-act="toggle">${headHtml(p)}</button><div class="ebody" hidden></div></div>`).join('')
      : '<div class="empty small">해당하는 문제가 없어요.</div>';
    if (openId) {
      const item = listEl.querySelector(`.eitem[data-id="${CSS.escape(openId)}"]`);
      if (item) {
        openForm(item);
        setTimeout(() => item.scrollIntoView({ block: 'start', behavior: 'smooth' }), 60);
      } else openId = null;
    }
  }

  function markDirty(v) {
    dirty = v;
    setLeaveGuard(v ? () => confirmDialog('저장하지 않은 변경이 있어요. 그냥 나갈까요?', { ok: '나가기', danger: true }) : null);
  }

  function formHtml(p, canCrop) {
    return `
      <form class="eform" autocomplete="off">
        <div class="grid-2">
          <div class="field"><label>유형</label><select name="type">${Object.entries(TYPES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></div>
          <div class="field"><label>단원·회차 <span class="muted">(선택)</span></label><input type="text" name="section"></div>
        </div>
        <div class="field"><label>지문 <span class="muted">(여러 문제가 같이 보는 글·자료, 선택)</span></label><textarea name="passage" rows="2"></textarea></div>
        <div class="field"><label>문제</label><textarea name="question" rows="4"></textarea><div class="hint">수식은 $x^2$처럼, 표는 마크다운 표(| 칸 | 칸 |)로 쓸 수 있어요.</div></div>
        <div class="field t-mcq"><label>보기 <span class="muted">(한 줄에 하나, 번호 없이)</span></label><textarea name="choices" rows="5"></textarea>
          <label class="check"><input type="checkbox" name="multi"><span>정답을 <b>모두</b> 골라야 맞는 문제</span></label></div>
        <div class="field">
          <label>정답</label>
          <div class="ans-chips t-mcq" data-role="mcq-chips"></div>
          <div class="ans-chips t-ox"><button type="button" class="chip" data-ox="O">O</button><button type="button" class="chip" data-ox="X">X</button></div>
          <input type="text" name="answer" class="t-line">
          <textarea name="answerLong" rows="3" class="t-essay"></textarea>
          <div class="hint" data-role="hint"></div>
        </div>
        <div class="field"><label>해설</label><textarea name="explanation" rows="5"></textarea></div>
        <div class="field">
          <label>그림</label>
          <div class="fig-list"></div>
          <div class="row">
            ${canCrop ? '<button type="button" class="btn btn-sm" data-act="crop">✂ 원본에서 자르기</button>' : ''}
            <button type="button" class="btn btn-sm" data-act="addimg">🖼 이미지 파일 추가</button>
          </div>
          <div class="hint">그림을 복사한 뒤 이 화면에서 붙여넣기(Ctrl+V)해도 추가돼요.${canCrop ? '' : ' (원본 파일이 이 기기에 있으면 원본에서 바로 자를 수 있어요)'}</div>
        </div>
        ${canCrop ? '<div class="field"><label>원본 쪽 번호</label><input type="number" name="page" min="1" style="max-width:140px"></div>' : ''}
        <details style="margin-bottom:8px"><summary class="small">문제지에 적힌 번호 <span class="muted">(안 적어도 돼요)</span></summary>
          <div class="field" style="margin-top:8px"><input type="text" name="number" style="max-width:140px">
            <div class="hint">정답·해설만 따로 붙여넣을 때 어느 문제인지 찾는 데만 써요. 화면 번호는 나오는 순서대로 자동으로 매겨져요.</div></div>
        </details>
        <details class="pv"><summary class="small">미리보기</summary><div class="preview-box md"></div></details>
        <div class="sticky-save">
          <button type="button" class="btn btn-danger btn-sm" data-act="delete">삭제</button>
          <span class="spacer"></span>
          <button type="button" class="btn btn-sm" data-act="try">풀어보기</button>
          <button type="button" class="btn btn-primary" data-act="save">저장</button>
        </div>
      </form>`;
  }

  async function openForm(item) {
    const p = find(item.dataset.id);
    if (!p) return;
    const body = item.querySelector('.ebody');
    const canCrop = !!((p.fileId && localFileIds.has(p.fileId)) || defaultFileId);
    body.innerHTML = formHtml(p, canCrop);
    body.hidden = false;
    item.classList.add('open');
    const f = $('form', body);
    f.number.value = p.number || '';
    f.type.value = p.type;
    f.section.value = p.section || '';
    f.passage.value = p.passage || '';
    f.question.value = p.question || '';
    f.choices.value = (p.choices || []).join('\n');
    f.multi.checked = !!p.multi;
    f.answer.value = p.type === 'essay' ? '' : p.answer || '';
    f.answerLong.value = p.type === 'essay' ? p.answer || '' : '';
    f.explanation.value = p.explanation || '';
    if (f.page) f.page.value = p.page || '';
    f.addEventListener('submit', (e) => e.preventDefault());
    syncTypeUI(body);
    await renderFigs(body, p);
  }

  function closeForm(item) {
    const body = item.querySelector('.ebody');
    body.hidden = true;
    body.innerHTML = '';
    item.classList.remove('open');
    if (openId === item.dataset.id) openId = null;
    markDirty(false);
  }

  function syncTypeUI(body) {
    const f = $('form', body);
    const type = f.type.value;
    $$('.t-mcq', body).forEach((el) => { el.hidden = type !== 'mcq'; });
    $$('.t-ox', body).forEach((el) => { el.hidden = type !== 'ox'; });
    f.answer.hidden = type === 'essay';
    f.answerLong.hidden = type !== 'essay';
    $('[data-role="hint"]', body).textContent = HINTS[type];
    if (type === 'mcq') {
      const lines = f.choices.value.split('\n').filter((s) => s.trim()).length;
      const nums = parseNums(f.answer.value);
      const count = Math.max(4, lines, ...nums);
      $('[data-role="mcq-chips"]', body).innerHTML = Array.from({ length: count }, (_, k) => `<button type="button" class="chip ${nums.includes(k + 1) ? 'on' : ''}" data-num="${k + 1}">${circled(k + 1)}</button>`).join('');
    }
    if (type === 'ox') {
      const v = parseOX(f.answer.value);
      $$('[data-ox]', body).forEach((b) => b.classList.toggle('on', b.dataset.ox === v));
    }
  }

  async function renderFigs(body, p) {
    const list = $('.fig-list', body);
    if (!list) return;
    const figs = await db.getFiguresMap(p.figureIds || []);
    const html = (p.figureIds || []).map((id) => {
      const fg = figs.get(id);
      if (!fg) return '';
      const fid = fg.fileId || p.fileId;
      const canRe = fid && localFileIds.has(fid) && fg.page;
      return `<div class="fig-thumb" data-fid="${esc(id)}"><img src="${esc(fg.dataUrl)}" alt="그림"><div class="fig-actions">${canRe ? '<button type="button" class="icon-btn" data-act="recrop" title="다시 자르기">✂</button>' : ''}<button type="button" class="icon-btn" data-act="figdel" title="그림 삭제">🗑</button></div></div>`;
    }).join('');
    list.innerHTML = html || '<span class="small muted">그림 없음</span>';
  }

  async function persist(p) {
    const isNew = p._new;
    delete p._new;
    await db.saveProblems([p]);
    if (isNew) await db.refreshSetCount(setId);
  }

  async function saveForm(item, { quiet = false } = {}) {
    const p = find(item.dataset.id);
    const f = $('form', item);
    if (!p || !f) return;
    const type = f.type.value;
    const rawAnswer = type === 'essay' ? f.answerLong.value : f.answer.value;
    Object.assign(p, {
      number: f.number.value.trim(),
      type,
      section: f.section.value.trim(),
      passage: f.passage.value.trim(),
      question: f.question.value.trim(),
      choices: type === 'mcq' ? f.choices.value.split('\n').map((s) => s.trim()).filter(Boolean) : [],
      multi: type === 'mcq' && f.multi.checked,
      answer: normalizeAnswer(type, rawAnswer),
      explanation: f.explanation.value.trim(),
    });
    if (f.page) {
      const pg = parseInt(f.page.value, 10);
      p.page = pg > 0 ? pg : null;
    }
    if (type === 'mcq' && rawAnswer.trim() && !p.answer) toast('객관식 정답은 번호로 넣어 주세요 (예: 3 또는 2,4)', 'err', 3500);
    else if (type === 'ox' && rawAnswer.trim() && !p.answer) toast('OX 정답은 O 또는 X로 넣어 주세요', 'err', 3500);
    await persist(p);
    markDirty(false);
    $('.ehead', item).innerHTML = headHtml(p);
    renderFilters();
    if (!quiet) toast('저장했어요', 'ok');
  }

  async function addFigure(p, item, fig) {
    fig.setId = setId;
    await db.saveFigures([fig]);
    p.figureIds = [...(p.figureIds || []), fig.id];
    await persist(p);
    await renderFigs(item, p);
    $('.ehead', item).innerHTML = headHtml(p);
    renderFilters();
    toast('그림을 추가했어요', 'ok');
  }

  async function addImageBlob(p, item, blob) {
    try {
      const r = await normalizeImage(blob, 1400, 0.86);
      await addFigure(p, item, { id: uid('f'), dataUrl: r.canvas.toDataURL('image/jpeg', 0.86), w: r.w, h: r.h });
    } catch {
      toast('이미지를 읽지 못했어요', 'err');
    }
  }

  async function renderPreview(item) {
    const f = $('form', item);
    const type = f.type.value;
    const choices = f.choices.value.split('\n').map((s) => s.trim()).filter(Boolean);
    const ans = type === 'essay' ? f.answerLong.value : f.answer.value;
    const parts = [
      f.passage.value.trim() && `> ${f.passage.value.trim().replace(/\n/g, '\n> ')}`,
      f.question.value.trim(),
      type === 'mcq' ? choices.map((c, i) => `${circled(i + 1)} ${c}`).join('\n\n') : '',
      `**정답:** ${type === 'mcq' ? parseNums(ans).map(circled).join(', ') : ans || '(없음)'}`,
      f.explanation.value.trim() && `**해설:**\n${breakSteps(f.explanation.value.trim())}`,
    ].filter(Boolean);
    $('.preview-box', item).innerHTML = await md(parts.join('\n\n'));
  }

  // ---------- 이벤트 ----------
  filtersEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-filter]');
    if (!b) return;
    filter = b.dataset.filter;
    renderFilters();
    renderList();
  });
  $('#q', root).addEventListener('input', (e) => {
    query = e.target.value.trim();
    renderList();
  });

  listEl.addEventListener('input', (e) => {
    const item = e.target.closest('.eitem');
    if (!item) return;
    markDirty(true);
    if (['type', 'choices', 'answer', 'multi'].includes(e.target.name)) syncTypeUI(item);
    if ($('details.pv', item)?.open) renderPreview(item);
  });
  listEl.addEventListener('change', (e) => {
    const item = e.target.closest('.eitem');
    if (item && e.target.name === 'type') syncTypeUI(item);
  });
  listEl.addEventListener('toggle', (e) => {
    if (e.target.matches?.('details.pv') && e.target.open) renderPreview(e.target.closest('.eitem'));
  }, true);

  listEl.addEventListener('click', async (e) => {
    const item = e.target.closest('.eitem');
    if (!item) return;
    const p = find(item.dataset.id);
    const img = e.target.closest('.fig-thumb img');
    if (img) { zoomImage(img.src); return; }
    const num = e.target.closest('[data-num]');
    if (num) {
      const f = $('form', item);
      const n = Number(num.dataset.num);
      let nums = parseNums(f.answer.value);
      if (f.multi.checked) nums = nums.includes(n) ? nums.filter((x) => x !== n) : [...nums, n].sort((a, b) => a - b);
      else nums = nums.length === 1 && nums[0] === n ? [] : [n];
      f.answer.value = nums.join(',');
      markDirty(true);
      syncTypeUI(item);
      return;
    }
    const ox = e.target.closest('[data-ox]');
    if (ox) {
      $('form', item).answer.value = ox.dataset.ox;
      markDirty(true);
      syncTypeUI(item);
      return;
    }
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act || !p) return;

    if (act === 'toggle') {
      if (item.classList.contains('open')) {
        if (dirty) {
          const keep = await confirmDialog('저장하지 않은 변경이 있어요. 저장할까요?', { ok: '저장', cancel: '버리기' });
          if (keep) await saveForm(item, { quiet: true });
        }
        closeForm(item);
        if (p._new) { problems.splice(problems.indexOf(p), 1); renderList(); }
        return;
      }
      const opened = listEl.querySelector('.eitem.open');
      if (opened) {
        if (dirty) {
          const keep = await confirmDialog('저장하지 않은 변경이 있어요. 저장할까요?', { ok: '저장', cancel: '버리기' });
          if (keep) await saveForm(opened, { quiet: true });
        }
        closeForm(opened);
      }
      openId = p.id;
      await openForm(item);
    } else if (act === 'save') {
      await saveForm(item);
    } else if (act === 'delete') {
      if (!(await confirmDialog(`${noOf(p)}번 문제를 삭제할까요? 그림과 풀이 기록도 같이 지워져요.${noOf(p) < problems.length ? ' 뒤 문제 번호는 하나씩 당겨져요.' : ''}`, { ok: '삭제', danger: true }))) return;
      if (!p._new) await db.deleteProblem(p);
      problems.splice(problems.indexOf(p), 1);
      markDirty(false);
      openId = null;
      renderFilters();
      renderList();
      toast('삭제했어요');
    } else if (act === 'try') {
      if (dirty || p._new) await saveForm(item, { quiet: true });
      startSession({ title: `${set.title} · ${noOf(p)}번 확인`, pids: [p.id], setId });
    } else if (act === 'crop') {
      const fileId = p.fileId && localFileIds.has(p.fileId) ? p.fileId : defaultFileId;
      const f = $('form', item);
      const page = parseInt(f.page?.value, 10) || p.page || 1;
      const r = await cropFromOriginal(fileId, page);
      if (!r) return;
      if (!p.fileId) p.fileId = fileId;
      if (!p.page) { p.page = r.page; if (f.page) f.page.value = r.page; }
      await addFigure(p, item, { id: uid('f'), dataUrl: r.dataUrl, w: r.w, h: r.h, page: r.page, box: r.box, fileId });
    } else if (act === 'recrop') {
      const id = e.target.closest('[data-fid]').dataset.fid;
      const fg = (await db.getFiguresMap([id])).get(id);
      if (!fg) return;
      const r = await cropFromOriginal(fg.fileId || p.fileId, fg.page, fg.box);
      if (!r) return;
      Object.assign(fg, { dataUrl: r.dataUrl, w: r.w, h: r.h, page: r.page, box: r.box, auto: false });
      await db.saveFigures([fg]);
      await renderFigs(item, p);
      toast('그림을 바꿨어요', 'ok');
    } else if (act === 'figdel') {
      const id = e.target.closest('[data-fid]').dataset.fid;
      if (!(await confirmDialog('이 그림을 삭제할까요?', { ok: '삭제', danger: true }))) return;
      p.figureIds = (p.figureIds || []).filter((x) => x !== id);
      await db.deleteFigures([id], setId);
      await persist(p);
      await renderFigs(item, p);
      $('.ehead', item).innerHTML = headHtml(p);
      renderFilters();
    } else if (act === 'addimg') {
      const picked = await pickFiles({ accept: 'image/*', multiple: true });
      for (const file of picked) await addImageBlob(p, item, file);
    }
  });

  root.querySelector('[data-act="add"]').addEventListener('click', async () => {
    const opened = listEl.querySelector('.eitem.open');
    if (opened && dirty) {
      const keep = await confirmDialog('저장하지 않은 변경이 있어요. 저장할까요?', { ok: '저장', cancel: '버리기' });
      if (keep) await saveForm(opened, { quiet: true });
      markDirty(false);
    }
    const maxOrder = problems.reduce((m, x) => Math.max(m, x.order ?? 0), -1);
    const p = {
      id: uid('p'), setId, order: maxOrder + 1,
      number: '',
      section: problems[problems.length - 1]?.section || '', type: 'mcq', passage: '', question: '',
      choices: [], multi: false, answer: '', explanation: '', figureIds: [], page: null, fileId: null, _new: true,
    };
    problems.push(p);
    filter = 'all';
    query = '';
    $('#q', root).value = '';
    openId = p.id;
    renderFilters();
    renderList();
  });

  const onPaste = async (e) => {
    const item = listEl.querySelector('.eitem.open');
    if (!item) return;
    const file = [...(e.clipboardData?.items || [])].find((it) => it.type.startsWith('image/'))?.getAsFile();
    if (!file) return;
    e.preventDefault();
    await addImageBlob(find(item.dataset.id), item, file);
  };
  document.addEventListener('paste', onPaste);

  renderFilters();
  renderList();
  return () => {
    document.removeEventListener('paste', onPaste);
    setLeaveGuard(null);
  };
}

// 틀린 문제 적기: 종이 문제집 등에서 틀린 문제를 글·사진으로 적고 정답·해설을 넣어 오답노트에 넣기
import * as db from '../db.js';
import { $, $$, esc, uid, circled, parseNums, parseOX, normalizeImage, pickFiles, debounce } from '../util.js';
import { toast, confirmDialog, zoomImage } from '../ui.js';
import { go } from '../router.js';
import { TYPES, normalizeAnswer } from '../model.js';
import { cropImage } from '../viewer.js';

const DRAFT_KEY = 'noteDraft';
const PREFS_KEY = 'notePrefs';
const MANUAL = '__manual__';
const MANUAL_TITLE = '내가 적은 오답';

const blank = (keep = {}) => ({
  type: TYPES[keep.type] ? keep.type : 'mcq',
  choiceN: [3, 4, 5].includes(keep.choiceN) ? keep.choiceN : 5,
  setChoice: keep.setChoice || MANUAL,
  source: keep.source || '',
  question: '',
  photos: [], // { id, dataUrl, w, h, orig(Blob: 다시 자르기용) }
  choices: [],
  multi: false,
  answer: '',
  explanation: '',
});
const hasContent = (s) => !!(s && (s.question?.trim() || s.photos?.length || s.answer || s.explanation?.trim() || s.choices?.some((c) => String(c || '').trim())));

export default async function note(root, presetSetId) {
  const allSets = await db.listSets();
  const manual = allSets.find((s) => s.manual);
  const others = allSets.filter((s) => !s.manual);
  const prefs = (await db.kvGet(PREFS_KEY, {})) || {};
  const draft = await db.kvGet(DRAFT_KEY, null);
  const restored = hasContent(draft);
  let st = restored ? { ...blank(prefs), ...draft } : blank(prefs);
  if (presetSetId && allSets.some((s) => s.id === presetSetId)) st.setChoice = presetSetId;
  if (st.setChoice !== MANUAL && !others.some((s) => s.id === st.setChoice)) st.setChoice = MANUAL;
  let busy = false;

  root.innerHTML = `
    <div class="page-head"><a class="back" href="#/wrong">‹ 오답노트</a></div>
    <h1 style="margin-bottom:4px">틀린 문제 직접 넣기</h1>
    <p class="small muted" style="margin-bottom:12px">종이 문제집에서 틀린 문제를 넣어 두면 오답노트에서 다시 풀거나 깜지로 쓸 수 있어요.</p>
    <div class="notice info small ${restored ? '' : 'hidden'}" id="nRestored">쓰던 내용을 불러왔어요. <a href="#" data-act="reset">새로 쓰기</a></div>
    <form class="card note-form" autocomplete="off">
      <div class="field">
        <label for="nQuestion">문제</label>
        <textarea id="nQuestion" rows="4" placeholder="문제를 적어 주세요. 사진만 붙여도 돼요."></textarea>
        <div class="note-photos" id="nPhotos"></div>
        <div class="row" style="margin-top:8px">
          <button type="button" class="btn btn-sm" data-act="photo">📷 사진 붙이기</button>
          <span class="small muted">찍은 뒤 문제 부분만 잘라 쓸 수 있어요</span>
        </div>
      </div>
      <div class="field">
        <span class="lbl">유형</span>
        <div class="chips" id="nTypes" style="margin-top:6px">${Object.entries(TYPES).map(([k, v]) => `<button type="button" class="chip" data-type="${k}">${v}</button>`).join('')}</div>
      </div>
      <div class="field" id="nChoices"></div>
      <div class="field" id="nAnswer"></div>
      <div class="field">
        <label for="nExp">해설 <span class="muted">(선택)</span></label>
        <textarea id="nExp" rows="4" placeholder="왜 이게 답인지, 내가 왜 틀렸는지 적어 두면 복습할 때 좋아요"></textarea>
        <div class="hint">수식은 $x^2$처럼, 표는 마크다운 표(| 칸 | 칸 |)로 쓸 수 있어요.</div>
      </div>
      <div class="grid-2 note-meta">
        <div class="field">
          <label for="nSet">넣을 곳</label>
          <select id="nSet">
            <option value="${MANUAL}">✍️ ${esc(manual?.title || MANUAL_TITLE)}${manual ? '' : ' (새로 만들어요)'}</option>
            ${others.map((s) => `<option value="${esc(s.id)}">${esc(s.title)}</option>`).join('')}
          </select>
        </div>
        <div class="field"><label for="nSource">출처 <span class="muted">(선택)</span></label><input type="text" id="nSource" placeholder="예: 기출문제집 32쪽 5번"></div>
      </div>
      <div class="note-actions">
        <button type="button" class="btn" data-act="saveMore" title="저장하고 다음 문제 적기">넣고 하나 더</button>
        <button type="button" class="btn btn-primary" data-act="save">오답노트에 넣기</button>
      </div>
    </form>`;

  const form = $('form', root);
  const qEl = $('#nQuestion', root);
  const expEl = $('#nExp', root);
  const setEl = $('#nSet', root);
  const srcEl = $('#nSource', root);
  form.addEventListener('submit', (e) => e.preventDefault());

  const saveDraft = debounce(() => {
    if (hasContent(st)) db.kvSet(DRAFT_KEY, st).catch(() => {});
    else db.kvDel(DRAFT_KEY).catch(() => {});
  }, 400);

  function renderTypes() {
    $$('#nTypes .chip', root).forEach((b) => b.classList.toggle('on', b.dataset.type === st.type));
  }

  function renderChoices() {
    const el = $('#nChoices', root);
    if (st.type !== 'mcq') { el.hidden = true; el.innerHTML = ''; return; }
    el.hidden = false;
    const n = st.choiceN;
    el.innerHTML = `
      <div class="row nowrap" style="margin-bottom:6px">
        <span class="lbl" style="flex:1">보기 <span class="muted" style="font-weight:400">(사진에 있으면 비워 두세요)</span></span>
        <span class="chips">${[3, 4, 5].map((k) => `<button type="button" class="chip ${n === k ? 'on' : ''}" data-n="${k}">${k}개</button>`).join('')}</span>
      </div>
      <div class="note-choices">${Array.from({ length: n }, (_, i) => `
        <label class="note-choice"><span class="num">${circled(i + 1)}</span><input type="text" data-ci="${i}" value="${esc(st.choices[i] || '')}" placeholder="보기 ${i + 1} (선택)"></label>`).join('')}
      </div>`;
  }

  function renderAnswer() {
    const el = $('#nAnswer', root);
    const t = st.type;
    let html = '<span class="lbl">정답</span>';
    if (t === 'mcq') {
      const nums = parseNums(st.answer);
      const count = Math.max(st.choiceN, ...nums);
      html += `
        <div class="ans-chips" style="margin-top:6px">${Array.from({ length: count }, (_, i) => `<button type="button" class="chip chip-big ${nums.includes(i + 1) ? 'on' : ''}" data-num="${i + 1}">${circled(i + 1)}</button>`).join('')}</div>
        <label class="check"><input type="checkbox" id="nMulti" ${st.multi ? 'checked' : ''}><span>정답을 <b>모두</b> 골라야 맞는 문제 <span class="small muted">(여러 개 고르기)</span></span></label>`;
    } else if (t === 'ox') {
      const v = parseOX(st.answer);
      html += `<div class="ans-chips" style="margin-top:6px">${['O', 'X'].map((x) => `<button type="button" class="chip chip-big ${v === x ? 'on' : ''}" data-ox="${x}">${x}</button>`).join('')}</div>`;
    } else if (t === 'short') {
      html += `<input type="text" id="nShort" style="margin-top:6px" value="${esc(st.answer)}" placeholder="정답" autocomplete="off">
        <div class="hint">인정할 답이 여러 개면 | 로 나눠 주세요 (예: 서울 | 서울특별시). 띄어쓰기·문장부호는 채점할 때 무시돼요.</div>`;
    } else {
      html += `<textarea id="nEssay" rows="4" style="margin-top:6px" placeholder="모범답안 (다시 풀 때 비교해서 스스로 채점해요)">${esc(st.answer)}</textarea>`;
    }
    el.innerHTML = html;
  }

  function renderPhotos() {
    $('#nPhotos', root).innerHTML = st.photos.map((ph, i) => `
      <div class="fig-thumb" data-pi="${i}">
        <img src="${esc(ph.dataUrl)}" alt="문제 사진">
        <div class="fig-actions">
          ${ph.orig ? '<button type="button" class="icon-btn" data-act="recrop" title="다시 자르기" aria-label="다시 자르기">✂</button>' : ''}
          <button type="button" class="icon-btn" data-act="delphoto" title="사진 빼기" aria-label="사진 빼기">🗑</button>
        </div>
      </div>`).join('');
  }

  function renderAll() {
    qEl.value = st.question;
    expEl.value = st.explanation;
    setEl.value = st.setChoice;
    srcEl.value = st.source;
    renderTypes();
    renderChoices();
    renderAnswer();
    renderPhotos();
  }

  const CROP_LABELS = { title: '문제 부분 고르기', hint: '문제 부분을 끌어서 고르세요', cancel: '자르지 않고 쓰기', save: '이 부분 쓰기' };
  async function addPhotos(files, { crop = false } = {}) {
    for (const file of files) {
      try {
        const orig = (await normalizeImage(file, 2000, 0.88)).blob;
        let out = crop ? await cropImage(orig, CROP_LABELS) : null;
        if (!out) {
          const r = await normalizeImage(orig, 1400, 0.86);
          out = { dataUrl: r.canvas.toDataURL('image/jpeg', 0.86), w: r.w, h: r.h };
        }
        st.photos.push({ id: uid('ph'), dataUrl: out.dataUrl, w: out.w, h: out.h, orig });
      } catch {
        toast('사진을 읽지 못했어요', 'err');
      }
    }
    renderPhotos();
    saveDraft();
  }

  // ---------- 입력 ----------
  form.addEventListener('input', (e) => {
    const t = e.target;
    if (t === qEl) st.question = t.value;
    else if (t === expEl) st.explanation = t.value;
    else if (t === srcEl) st.source = t.value;
    else if (t.dataset.ci != null) {
      const arr = Array.from({ length: Math.max(st.choiceN, st.choices.length) }, (_, i) => st.choices[i] || '');
      arr[+t.dataset.ci] = t.value;
      st.choices = arr;
    } else if (t.id === 'nShort' || t.id === 'nEssay') st.answer = t.value;
    saveDraft();
  });
  form.addEventListener('change', (e) => {
    const t = e.target;
    if (t === setEl) st.setChoice = t.value;
    else if (t.id === 'nMulti') {
      st.multi = t.checked;
      if (!st.multi) st.answer = parseNums(st.answer).slice(0, 1).join(',');
      renderAnswer();
    }
    saveDraft();
  });

  root.addEventListener('click', async (e) => {
    const img = e.target.closest('.fig-thumb img');
    if (img) { zoomImage(img.src); return; }
    const typeBtn = e.target.closest('[data-type]');
    if (typeBtn) {
      if (st.type !== typeBtn.dataset.type) {
        st.type = typeBtn.dataset.type;
        st.answer = '';
        st.multi = false;
        renderTypes();
        renderChoices();
        renderAnswer();
        saveDraft();
      }
      return;
    }
    const nBtn = e.target.closest('[data-n]');
    if (nBtn) {
      st.choiceN = +nBtn.dataset.n;
      st.answer = parseNums(st.answer).filter((x) => x <= st.choiceN).join(',');
      renderChoices();
      renderAnswer();
      saveDraft();
      return;
    }
    const num = e.target.closest('[data-num]');
    if (num) {
      const v = +num.dataset.num;
      let nums = parseNums(st.answer);
      if (st.multi) nums = nums.includes(v) ? nums.filter((x) => x !== v) : [...nums, v].sort((a, b) => a - b);
      else nums = nums.length === 1 && nums[0] === v ? [] : [v];
      st.answer = nums.join(',');
      renderAnswer();
      saveDraft();
      return;
    }
    const ox = e.target.closest('[data-ox]');
    if (ox) {
      st.answer = parseOX(st.answer) === ox.dataset.ox ? '' : ox.dataset.ox;
      renderAnswer();
      saveDraft();
      return;
    }
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    if (act === 'photo') {
      const files = await pickFiles({ accept: 'image/*', multiple: true });
      if (files.length) await addPhotos(files, { crop: files.length === 1 });
    } else if (act === 'recrop' || act === 'delphoto') {
      const i = +e.target.closest('[data-pi]').dataset.pi;
      const ph = st.photos[i];
      if (!ph) return;
      if (act === 'delphoto') st.photos.splice(i, 1);
      else {
        const out = await cropImage(ph.orig, { ...CROP_LABELS, cancel: '취소' });
        if (!out) return;
        Object.assign(ph, { dataUrl: out.dataUrl, w: out.w, h: out.h });
      }
      renderPhotos();
      saveDraft();
    } else if (act === 'reset') {
      e.preventDefault();
      if (!(await confirmDialog('쓰던 내용을 지우고 새로 쓸까요?', { ok: '새로 쓰기', danger: true }))) return;
      st = blank({ ...prefs, setChoice: st.setChoice, source: st.source });
      await db.kvDel(DRAFT_KEY).catch(() => {});
      $('#nRestored', root).classList.add('hidden');
      renderAll();
    } else if (act === 'save' || act === 'saveMore') {
      await save(act === 'saveMore');
    }
  });

  async function ensureSet(choice) {
    if (choice && choice !== MANUAL) {
      const s = await db.getSet(choice);
      if (s) return s;
    }
    let m = (await db.listSets()).find((s) => s.manual);
    if (!m) {
      m = { id: uid('s'), title: MANUAL_TITLE, createdAt: Date.now(), sourceName: '직접 적음', problemCount: 0, sources: [], manual: true };
      await db.saveSet(m);
    }
    return m;
  }

  async function save(more) {
    if (busy) return;
    const type = st.type;
    const question = st.question.trim();
    if (!question && !st.photos.length) {
      toast('문제를 적거나 사진을 붙여 주세요', 'err');
      qEl.focus();
      return;
    }
    const answer = normalizeAnswer(type, st.answer);
    if (!answer && !(await confirmDialog('정답 없이 넣을까요? 다시 풀 때 채점은 안 되고 해설만 볼 수 있어요.', { ok: '그래도 넣기' }))) return;
    busy = true;
    try {
      const set = await ensureSet(st.setChoice);
      const existing = await db.getProblems(set.id);
      const order = existing.reduce((m, p) => Math.max(m, p.order ?? 0), -1) + 1;
      const maxNum = existing.reduce((m, p) => {
        const v = parseInt(p.number, 10);
        return Number.isFinite(v) ? Math.max(m, v) : m;
      }, 0);
      const n = st.choiceN;
      const texts = type === 'mcq' ? Array.from({ length: n }, (_, i) => String(st.choices[i] || '').trim()) : [];
      const hasText = texts.some(Boolean);
      const figs = st.photos.map((ph) => ({ id: uid('f'), setId: set.id, dataUrl: ph.dataUrl, w: ph.w, h: ph.h }));
      const p = {
        id: uid('p'),
        setId: set.id,
        order,
        number: String(maxNum + 1),
        section: st.source.trim(),
        type,
        passage: '',
        question,
        choices: hasText ? texts : [],
        ...(type === 'mcq' && !hasText ? { choiceN: n } : {}), // 보기가 사진 속에 있으면 번호 버튼만
        multi: type === 'mcq' && !!st.multi,
        answer,
        explanation: st.explanation.trim(),
        figureIds: figs.map((f) => f.id),
        page: null,
        fileId: null,
      };
      if (figs.length) await db.saveFigures(figs);
      await db.saveProblems([p]);
      await db.refreshSetCount(set.id);
      const now = Date.now();
      await db.patchStat(p, { attempts: 1, wrongCount: 1, streak: 0, inWrong: true, lastResult: 'wrong', lastAt: now, lastWrongAt: now });
      const keep = { type, choiceN: n, setChoice: set.manual ? MANUAL : set.id, source: st.source };
      await db.kvSet(PREFS_KEY, keep);
      Object.assign(prefs, keep);
      await db.kvDel(DRAFT_KEY).catch(() => {});
      if (more) {
        st = blank(keep);
        $('#nRestored', root).classList.add('hidden');
        renderAll();
        window.scrollTo({ top: 0, behavior: 'smooth' });
        toast(`‘${set.title}’에 넣었어요. 다음 문제를 적어 주세요`, 'ok', 3000);
        qEl.focus({ preventScroll: true });
      } else {
        st = blank(keep); // 나갈 때 쓰던 내용으로 다시 저장되지 않게
        toast(`오답노트에 넣었어요 (‘${set.title}’)`, 'ok');
        go('#/wrong');
      }
    } catch (err) {
      toast(`저장하지 못했어요: ${err.message}`, 'err', 4000);
    } finally {
      busy = false;
    }
  }

  // PC에서 복사한 그림을 붙여넣기(Ctrl+V)
  const onPaste = async (e) => {
    const file = [...(e.clipboardData?.items || [])].find((it) => it.type.startsWith('image/'))?.getAsFile();
    if (!file) return;
    e.preventDefault();
    await addPhotos([file]);
  };
  document.addEventListener('paste', onPaste);

  renderAll();
  if (!restored) qEl.focus({ preventScroll: true });
  return () => {
    document.removeEventListener('paste', onPaste);
    if (hasContent(st)) db.kvSet(DRAFT_KEY, st).catch(() => {});
  };
}

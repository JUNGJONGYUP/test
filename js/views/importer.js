// 문제집 추가: 사진·파일 → 옵션 → AI(Gemini 또는 Claude) 읽기 → 결과 · 붙여넣어 바로 등록(AI 없이)
import * as db from '../db.js';
import { $, esc, uid, normText, debounce, copyText, downloadFile, plain, circled } from '../util.js';
import { toast, confirmDialog, openModal } from '../ui.js';
import { go, setLeaveGuard } from '../router.js';
import { prepareSource, runExtraction, mergeAnswerKey, analyzeSource, toFigure } from '../extract.js';
import { listModels, pickModel, pickDefaultModel, PREFERRED_FALLBACKS, explainError } from '../gemini.js';
import { CLAUDE_DEFAULT_MODEL, claudeCost, claudeLabel } from '../claude.js';
import { startSession } from '../session.js';
import { cleanProblem, TYPES, answerLabel, snippet, issuesOf } from '../model.js';
import { renderInto, breakSteps } from '../render.js';
import { looksLikeDirect, parseDirectText, AI_PROMPT, AI_PROMPT_ANSWERS, TEMPLATE_TEXT } from '../textformat.js';

export default async function importer(root, setId) {
  const settings = await db.getSettings();
  const target = setId ? await db.getSet(setId) : null;
  if (setId && !target) {
    root.innerHTML = '<div class="empty"><p>문제집을 찾을 수 없어요.</p><a class="btn" href="#/">홈으로</a></div>';
    return;
  }
  const resume = setId ? await db.kvGet('importResume') : null;
  if (resume) await db.kvDel('importResume');

  let source = null;
  let abort = null;
  let wakeLock = null;
  let reader = null; // 이번에 읽을 AI: 'gemini' | 'claude'
  let thumbUrls = [];
  const logs = [];

  const hasKey = (p) => (p === 'claude' ? !!settings.claudeKey : !!settings.geminiKey);
  const anyKey = hasKey('gemini') || hasKey('claude');
  /** 지난번에 고른 AI → 'AI에게 질문'에서 고른 AI → 키가 있는 쪽 */
  const pickReader = () => {
    const pref = settings.readProvider || settings.askProvider || 'gemini';
    if (hasKey(pref)) return pref;
    const other = pref === 'claude' ? 'gemini' : 'claude';
    return hasKey(other) ? other : pref;
  };
  const keyBadge = [hasKey('gemini') && 'Gemini', hasKey('claude') && 'Claude'].filter(Boolean).join(' · ');
  const touch = matchMedia('(pointer: coarse)').matches;

  const pickHtml = `
    <div class="card" id="pick">
      <div class="row nowrap"><h2 style="margin:0">📸 사진·파일을 AI가 읽어서 등록</h2><span class="spacer"></span>${keyBadge ? `<span class="badge badge-info">${keyBadge}</span>` : '<span class="badge">AI 키 필요</span>'}</div>
      <p class="small muted" style="margin:8px 0 10px">문제집 사진이나 PDF를 넣으면, 설정에 넣은 AI 키로 앱이 직접 문제·정답·해설·그림을 읽어서 등록해요. 채팅 AI에 다녀오지 않아도 돼요.</p>
      ${anyKey ? '' : '<div class="notice small" style="margin-bottom:10px">AI로 읽으려면 <a href="#/settings">설정</a>에서 <b>Gemini(무료)</b>나 <b>Claude</b> API 키를 넣어 주세요. 바로 등록 형식으로 쓴 텍스트·Word 파일과 JSON 백업은 키 없이도 돼요.</div>'}
      <label class="dropzone" id="drop">
        <input type="file" id="fileInput" accept=".pdf,.docx,.txt,.md,.json,image/*,application/pdf" multiple hidden>
        <div class="big">📄</div>
        <div><b>사진·파일 고르기</b>${touch ? '' : ' 또는 여기로 끌어다 놓기'}</div>
        <div class="small muted">사진 여러 장을 한 번에 골라도 돼요 · PDF · Word(DOCX) · 텍스트 · JSON 백업<br>한글(HWP)은 PDF로 저장해서 올려 주세요</div>
      </label>
      ${touch ? `<button type="button" class="btn btn-block" data-act="camera" style="margin-top:10px">📷 카메라로 찍기</button>
      <input type="file" id="camInput" accept="image/*" capture="environment" hidden>` : ''}
      ${!setId ? '<div class="center" style="margin-top:10px"><button type="button" class="btn btn-ghost btn-sm" data-act="sample">예제 PDF로 AI 읽기 시험해 보기</button></div>' : ''}
    </div>`;

  root.innerHTML = `
    <div class="page-head"><a class="back" href="${setId ? `#/set/${esc(setId)}` : '#/'}">‹ ${setId ? esc(target.title) : '문제집'}</a></div>
    <h1 style="margin-bottom:12px">${setId ? '문제 더하기' : '문제집 추가'}</h1>
    ${setId ? `<p class="small muted">‘${esc(target.title)}’에 문제를 더하거나, 정답·해설만 따로 넣어 문제지 번호로 연결할 수 있어요.</p>` : ''}
    ${anyKey ? pickHtml : ''}
    <div class="card" id="direct">
      <div class="row nowrap"><h2 style="margin:0">✍️ 붙여넣어 바로 등록</h2><span class="spacer"></span><span class="badge badge-ok">AI 키 없이</span></div>
      <ol class="steps small" style="margin:10px 0">
        <li><b>명령어 복사</b>를 눌러 ChatGPT·Gemini·Claude 같은 채팅 AI에 붙여넣고, 문제집 사진이나 PDF를 같이 보내요.</li>
        <li>AI가 써 준 결과 상자의 <b>복사</b> 버튼을 눌러요.</li>
        <li>아래 칸에 붙여넣고 <b>미리보기</b>를 눌러요. 나눠서 받았으면 이어서 붙여넣으면 돼요.</li>
      </ol>
      <div class="row" style="margin-bottom:10px">
        <button type="button" class="btn btn-sm" data-act="copyPrompt">📋 명령어 복사</button>
        <button type="button" class="btn btn-sm" data-act="copyAnsPrompt">📋 정답·해설만 옮기는 명령어</button>
        <button type="button" class="btn btn-sm btn-ghost" data-act="format">형식 보기</button>
      </div>
      <textarea id="pasteBox" class="paste-box" rows="7" spellcheck="false" autocomplete="off" placeholder="여기에 붙여넣기&#10;&#10;1. 문제 내용&#10;① 보기 1&#10;② 보기 2&#10;정답: ②&#10;해설: 해설 내용"></textarea>
      <div class="row nowrap" style="margin-top:8px">
        <span class="small muted" id="pasteInfo" style="flex:1;min-width:0"></span>
        <button type="button" class="btn btn-sm btn-ghost hidden" data-act="clearPaste">지우기</button>
        <button type="button" class="btn btn-primary" data-act="previewPaste" disabled>미리보기</button>
      </div>
    </div>
    ${anyKey ? '' : pickHtml}
    <div class="card hidden" id="opts"></div>
    <div class="card hidden" id="run"></div>
    <div class="card hidden" id="done"></div>`;

  // ---------------------------------------------------------------- 붙여넣어 바로 등록
  const directEl = $('#direct', root);
  if (resume) directEl.classList.add('hidden'); // 이어서 읽기 중에는 숨김
  const box = $('#pasteBox', root);
  const pasteInfo = $('#pasteInfo', root);
  const draftKey = `pasteDraft:${setId || 'new'}`;
  box.value = (await db.kvGet(draftKey, '')) || ''; // 채팅 앱을 오가다 화면이 새로 열려도 붙여넣은 글이 남도록
  const saveDraft = debounce(() => { db.kvSet(draftKey, box.value).catch(() => {}); }, 400);
  const refreshPaste = () => {
    const t = box.value;
    const btn = $('[data-act="previewPaste"]', directEl);
    $('[data-act="clearPaste"]', directEl).classList.toggle('hidden', !t.trim());
    if (!t.trim()) { pasteInfo.textContent = ''; btn.disabled = true; return; }
    const r = parseDirectText(t);
    const withAns = r.problems.filter((p) => p.answer).length;
    if (r.problems.length) {
      pasteInfo.innerHTML = `문제 <b>${r.problems.length}</b>개 · 정답 ${withAns}개${r.keys.length ? ` · 정답·해설만 ${r.keys.length}개` : ''}`;
      btn.disabled = false;
    } else if (r.keys.length) {
      pasteInfo.textContent = target
        ? `정답·해설 ${r.keys.length}개 — 문제지 번호가 같은 문제에 연결해요`
        : `정답·해설만 ${r.keys.length}개 있어요 — 문제집 화면의 [＋ 문제 더하기]에서 붙여넣어 주세요`;
      btn.disabled = !target;
    } else {
      pasteInfo.textContent = '아직 문제를 찾지 못했어요 — “1. 문제”, “정답: ③” 꼴인지 확인해 주세요';
      btn.disabled = true;
    }
  };
  const refreshSoon = debounce(refreshPaste, 250);
  box.addEventListener('input', () => { saveDraft(); refreshSoon(); });
  refreshPaste();
  directEl.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'copyPrompt') {
      if (await copyText(AI_PROMPT)) toast('명령어를 복사했어요. 채팅 AI에 붙여넣고 문제집 사진·PDF를 같이 보내세요', 'ok', 4000);
      else toast('복사하지 못했어요. [형식 보기]에서 직접 복사해 주세요', 'err');
    } else if (act === 'copyAnsPrompt') {
      if (await copyText(AI_PROMPT_ANSWERS)) toast('정답·해설만 옮기는 명령어를 복사했어요. 결과는 문제집 화면의 [＋ 문제 더하기]에 붙여넣으면 문제지 번호로 연결돼요', 'ok', 5000);
      else toast('복사하지 못했어요', 'err');
    } else if (act === 'format') {
      showFormat();
    } else if (act === 'clearPaste') {
      if (await confirmDialog('붙여넣은 내용을 지울까요?', { ok: '지우기' })) {
        box.value = '';
        db.kvDel(draftKey).catch(() => {});
        refreshPaste();
      }
    } else if (act === 'previewPaste') {
      await previewDirect(box.value, { name: '붙여넣은 글', fromPaste: true });
    }
  });

  const pickEl = $('#pick', root);
  const optsEl = $('#opts', root);
  const runEl = $('#run', root);
  const doneEl = $('#done', root);
  const input = $('#fileInput', root);
  const drop = $('#drop', root);

  input.addEventListener('change', () => {
    const files = [...input.files];
    input.value = ''; // 같은 파일을 다시 골라도 열리게
    handleFiles(files);
  });
  const cam = $('#camInput', root);
  root.querySelector('[data-act="camera"]')?.addEventListener('click', () => cam?.click());
  cam?.addEventListener('change', () => {
    const files = [...cam.files];
    cam.value = '';
    handleFiles(files);
  });
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('drag'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('drag'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('drag');
    handleFiles([...(e.dataTransfer?.files || [])]);
  });
  root.querySelector('[data-act="sample"]')?.addEventListener('click', async () => {
    try {
      const blob = await (await fetch('sample/sample-exam.pdf')).blob();
      handleFiles([new File([blob], '예제-모의고사.pdf', { type: 'application/pdf' })]);
    } catch {
      toast('예제 파일을 불러오지 못했어요', 'err');
    }
  });

  if (resume?.sourceId) {
    const rec = await db.getFile(resume.sourceId);
    if (rec?.blob) {
      const file = new File([rec.blob], rec.name || 'original.pdf', { type: rec.type || 'application/pdf' });
      await handleFiles([file], { resumeId: resume.sourceId, from: resume.from, to: resume.to });
    } else {
      optsEl.classList.remove('hidden');
      optsEl.innerHTML = '<div class="notice">이 기기에 원본 파일이 없어요. 같은 PDF 파일을 골라 주시면 이어서 읽을게요.</div>';
      input.dataset.resumeId = resume.sourceId;
      input.dataset.from = resume.from;
    }
  }

  async function handleFiles(list, preset = {}) {
    if (!list.length) return;
    if (!preset.resumeId && input.dataset.resumeId) {
      preset = { resumeId: input.dataset.resumeId, from: +input.dataset.from || 1 };
    }
    optsEl.classList.remove('hidden');
    doneEl.classList.add('hidden');
    optsEl.innerHTML = '<div class="spinner"></div><p class="center small muted">파일을 여는 중…</p>';
    optsEl.scrollIntoView({ behavior: 'smooth', block: 'start' }); // 붙여넣기 칸 아래에 있어도 바로 보이게
    try {
      source = await prepareSource(list);
    } catch (e) {
      optsEl.innerHTML = `<div class="notice err">${esc(e.message)}</div>`;
      return;
    }
    if (source.kind === 'json') return importJson(source);
    if (source.kind === 'text' && looksLikeDirect(source.text)) {
      return previewDirect(source.text, { name: source.name, fromFile: true, images: source.images });
    }
    source.resumeId = preset.resumeId || null;
    if (source.kind === 'pdf' || source.kind === 'images') {
      optsEl.innerHTML = '<div class="spinner"></div><p class="center small muted">페이지 모양을 살펴보는 중…</p>';
      source.info = await analyzeSource(source).catch(() => null);
    }
    renderOptions(preset);
  }

  async function importJson(src) {
    try {
      const id = await db.importSetJson(src.data, src.name.replace(/\.json$/i, ''));
      if (id) { toast('문제집을 가져왔어요', 'ok'); go(`#/set/${id}`); }
      else { toast('백업을 합쳤어요', 'ok'); go('#/'); }
    } catch (e) {
      optsEl.innerHTML = `<div class="notice err">${esc(e.message)}</div>`;
    }
  }

  function revokeThumbs() {
    thumbUrls.forEach((u) => URL.revokeObjectURL(u));
    thumbUrls = [];
  }

  function renderOptions(preset) {
    const isPages = source.kind === 'pdf' || source.kind === 'images';
    const photos = source.kind === 'images';
    const pages = source.pageCount || 0;
    const stem = source.name.replace(/\.[^.]+$/, '');
    // 카메라·메신저가 붙인 이름(image, IMG_1234, KakaoTalk_2026… 등)이면 날짜로 이름 붙이기
    const autoName = photos && /^(?:image|img|photo|pxl|dsc|dcim|scan|kakaotalk|screenshot|스크린샷|사진)?[\s_\-\d.()]*$/i.test(stem);
    const now = new Date();
    const defTitle = target?.title || (autoName ? `사진 문제집 ${now.getMonth() + 1}월 ${now.getDate()}일` : stem);
    const from = Math.min(pages, Math.max(1, preset.from || 1));
    const to = Math.min(pages, Math.max(from, preset.to || pages));
    const info = source.info;
    const careful = !!(info?.scanned || info?.twoColumn); // 스캔본·2단이면 한 쪽씩 꼼꼼하게
    const chunkDefault = careful ? 1 : Number(settings.chunkSize) || 4;
    source.chunkDefault = chunkDefault;
    reader = reader && hasKey(reader) ? reader : pickReader();
    const infoText = info ? [info.scanned ? (photos ? '사진(스캔)' : '스캔본(글자가 이미지)') : '', info.twoColumn ? '2단 편집' : ''].filter(Boolean).join(' · ') : '';
    revokeThumbs();
    if (photos) thumbUrls = source.files.map((f) => URL.createObjectURL(f));
    optsEl.innerHTML = `
      <h2>${esc(photos && pages > 1 ? `사진 ${pages}장` : source.name)}</h2>
      <div class="small muted">${isPages ? (photos ? '사진 한 장을 한 쪽으로, 순서대로 이어서 읽어요' : `${pages}쪽`) : `글자 ${source.length.toLocaleString()}자${source.images?.length ? ` · 그림 ${source.images.length}개` : ''}`}${source.resumeId ? ' · 이어서 읽기' : ''}</div>
      ${photos ? `
        <div class="thumbs" id="thumbs">
          ${thumbUrls.map((u, i) => `<div class="thumb"><img src="${u}" alt="${i + 1}번째 사진"><span class="thumb-no">${i + 1}</span>${pages > 1 ? `<button type="button" class="thumb-x" data-rm="${i}" aria-label="${i + 1}번째 사진 빼기">✕</button>` : ''}</div>`).join('')}
          <button type="button" class="thumb add" data-act="addPhotos" aria-label="사진 더 넣기">＋<span>사진 더</span></button>
        </div>
        <input type="file" id="moreInput" accept="image/*" multiple hidden>` : ''}
      ${infoText ? `<div class="notice info small" style="margin-top:10px">🔎 <b>${infoText}</b>으로 보여요. ${info.twoColumn ? '왼쪽·오른쪽 단을 나눠 크게 보내고, ' : ''}${info.scanned ? '글자를 선명하게 보정해서 ' : ''}한 쪽씩 꼼꼼하게 읽을게요.</div>` : ''}
      <hr>
      ${!target ? `<div class="field"><label for="title">문제집 이름</label><input type="text" id="title" value="${esc(source.titleDraft ?? defTitle)}"></div>` : ''}
      ${isPages && pages > 1 ? `
        <div class="grid-2">
          <div class="field"><label for="from">시작 쪽</label><input type="number" id="from" min="1" max="${pages}" value="${from}"></div>
          <div class="field"><label for="to">끝 쪽</label><input type="number" id="to" min="1" max="${pages}" value="${to}"></div>
        </div>
        <div class="small muted" style="margin:-4px 0 10px">정답·해설이 책 뒤쪽에 있으면 그 쪽까지 포함해 주세요. 문제 번호로 자동 연결해요.</div>` : ''}
      <div class="field">
        <label>읽을 AI</label>
        <div class="chips" id="readerChips">
          ${['gemini', 'claude'].map((p) => `<button type="button" class="chip" data-reader="${p}" ${hasKey(p) ? '' : 'disabled'}>${p === 'gemini' ? 'Gemini · 무료' : 'Claude · 유료'}${hasKey(p) ? '' : ' (키 없음)'}</button>`).join('')}
        </div>
        <div class="hint" id="readerHint"></div>
      </div>
      <details style="margin:6px 0 12px">
        <summary class="small">고급 설정</summary>
        ${isPages ? `
          <div class="field" style="margin-top:10px">
            <label for="chunk">한 번에 보낼 쪽 수</label>
            <select id="chunk">${[1, 2, 3, 4, 5, 6, 8].map((n) => `<option value="${n}" ${n === chunkDefault ? 'selected' : ''}>${n}쪽</option>`).join('')}</select>
            <div class="hint">적을수록 꼼꼼하게 읽지만 요청 횟수가 늘어요. 응답이 잘리면 자동으로 나눠 다시 읽어요.</div>
          </div>
          <div class="field">
            <label for="columns">단 나누기</label>
            <select id="columns">
              <option value="auto" selected>자동 (2단인 쪽만 나눠서 읽기)</option>
              <option value="two">모든 쪽을 2단으로 나눠 읽기</option>
              <option value="one">나누지 않기</option>
            </select>
          </div>
          <label class="check"><input type="checkbox" id="enhance" checked><span>스캔본 글자 선명하게 보정 <span class="small muted">(글자 선택이 안 되는 PDF·사진에만 적용)</span></span></label>` : ''}
        ${source.kind === 'pdf' ? `<label class="check"><input type="checkbox" id="sendText" ${settings.sendPdfText ? 'checked' : ''}><span>PDF에 든 글자 정보도 같이 보내기 <span class="small muted">(전자 PDF면 글자가 더 정확해져요)</span></span></label>` : ''}
        <div class="small muted">AI 모델: <b id="modelName"></b> · <a href="#/settings">설정에서 변경</a></div>
      </details>
      <div class="small muted" id="estimate" style="margin-bottom:10px"></div>
      <button type="button" class="btn btn-primary btn-block btn-big" id="startBtn"></button>
      <div class="small center hidden" id="needKey" style="margin-top:8px"><a href="#/settings">API 키 넣으러 가기 ›</a></div>
      ${source.kind === 'text' ? '<div class="center" style="margin-top:8px"><button type="button" class="btn btn-ghost btn-sm" data-act="asDirect">AI 없이 바로 등록 형식으로 읽어 보기</button></div>' : ''}`;
    optsEl.querySelector('[data-act="asDirect"]')?.addEventListener('click', () => {
      previewDirect(source.text, { name: source.name, fromFile: true, images: source.images });
    });

    const usd = (c) => (c < 0.01 ? '0.01 미만' : c < 10 ? c.toFixed(2) : c.toFixed(1));
    const estimate = () => {
      const el = $('#estimate', optsEl);
      if (!el) return;
      const claude = reader === 'claude';
      const model = settings.claudeModel || CLAUDE_DEFAULT_MODEL;
      if (!isPages) {
        const n = Math.max(1, Math.ceil(source.length / 8000));
        const cost = claude ? claudeCost(model, n * 1500 + source.length, source.length * 1.3) : null;
        el.textContent = `AI 요청 약 ${n}번 · 예상 ${Math.max(1, Math.round(n * 0.7))}분 안팎${cost != null ? ` · Claude 사용료 약 $${usd(cost)} (실제와 다를 수 있어요)` : ''}`;
        return;
      }
      const f = Math.max(1, +($('#from', optsEl)?.value || 1));
      const t = Math.max(f, +($('#to', optsEl)?.value || pages));
      const c = +($('#chunk', optsEl)?.value || chunkDefault);
      const count = t - f + 1;
      const n = Math.max(1, Math.ceil(count / c));
      if (!claude) {
        el.textContent = `AI 요청 약 ${n}번 · 예상 ${Math.max(1, Math.round(n * 0.75))}분 안팎 (무료 한도가 부족하면 저장해 두고 나중에 이어서 읽을 수 있어요)`;
        return;
      }
      // 쪽마다 보내는 이미지(2단이면 두 장)·다음 쪽 참고용 이미지·받는 글자 수를 대충 잡은 값
      const cols = $('#columns', optsEl)?.value || 'auto';
      const split = cols === 'two' || (cols === 'auto' && !!info?.twoColumn);
      const perPage = split ? 5400 : 4700;
      const look = split ? 2700 : 4700;
      const text = $('#sendText', optsEl)?.checked ? count * 1200 : 0;
      const cost = claudeCost(model, n * (1500 + look) + count * perPage + text, count * 2500);
      el.textContent = `AI 요청 약 ${n}번 · 예상 ${Math.max(1, Math.round(count * 0.8))}분 안팎${cost != null ? ` · Claude 사용료 약 $${usd(cost)} (실제와 다를 수 있어요)` : ''}`;
    };

    const refreshReader = () => {
      const ok = hasKey(reader);
      const claude = reader === 'claude';
      const model = claude ? claudeLabel(settings.claudeModel || CLAUDE_DEFAULT_MODEL) : (settings.model || '자동 선택');
      optsEl.querySelectorAll('[data-reader]').forEach((b) => b.classList.toggle('on', b.dataset.reader === reader));
      $('#modelName', optsEl).textContent = model;
      $('#readerHint', optsEl).innerHTML = !ok
        ? '<a href="#/settings">설정</a>에서 Gemini(무료)나 Claude API 키를 넣으면 쓸 수 있어요.'
        : claude
          ? `${esc(model)} · 쓴 만큼 Claude Console 크레딧에서 빠져요`
          : `무료 · ${esc(model)}${hasKey('claude') ? ' · 잘 안 읽히면 Claude로 바꿔서 읽어 보세요' : ''}`;
      const btn = $('#startBtn', optsEl);
      btn.textContent = `${claude ? 'Claude' : 'Gemini'}로 문제 읽기 시작`;
      btn.disabled = !ok;
      $('#needKey', optsEl).classList.toggle('hidden', ok);
      estimate();
    };
    $('#readerChips', optsEl).addEventListener('click', (e) => {
      const b = e.target.closest('[data-reader]');
      if (!b || b.disabled || b.dataset.reader === reader) return;
      reader = b.dataset.reader;
      settings.readProvider = reader;
      db.updateSettings({ readProvider: reader }).catch(() => {}); // 다음에도 같은 AI로
      refreshReader();
    });

    // 사진: 더 넣기·빼기 (이름 칸에 쓴 글은 남겨 둠)
    const keepDraft = () => {
      const el = $('#title', optsEl);
      if (el) source.titleDraft = el.value;
    };
    $('#thumbs', optsEl)?.addEventListener('click', (e) => {
      const rm = e.target.closest('[data-rm]');
      if (rm) {
        keepDraft();
        source.files.splice(+rm.dataset.rm, 1);
        source.pageCount = source.files.length;
        renderOptions({});
      } else if (e.target.closest('[data-act="addPhotos"]')) {
        $('#moreInput', optsEl).click();
      }
    });
    $('#moreInput', optsEl)?.addEventListener('change', async (e) => {
      const add = [...e.target.files].filter((f) => f.type.startsWith('image/'));
      if (!add.length) return;
      keepDraft();
      source.files.push(...add);
      source.pageCount = source.files.length;
      source.info = await analyzeSource(source).catch(() => source.info);
      renderOptions({});
      toast(`사진 ${add.length}장을 더했어요`, 'ok');
    });

    optsEl.oninput = estimate;
    refreshReader();
    $('#startBtn', optsEl).addEventListener('click', () => start(defTitle));
  }

  async function start(defTitle) {
    const s = await db.getSettings();
    const provider = reader === 'claude' ? 'claude' : 'gemini';
    const claude = provider === 'claude';
    const key = claude ? s.claudeKey : s.geminiKey;
    let model = claude ? (s.claudeModel || CLAUDE_DEFAULT_MODEL) : s.model;
    let fallbackModel = claude ? '' : s.fallbackModel;
    const startBtn = $('#startBtn', optsEl);
    if (!key) {
      toast('설정에서 API 키를 먼저 넣어 주세요', 'err');
      return;
    }
    startBtn.disabled = true;
    if (!claude && (!model || !fallbackModel)) {
      try {
        const models = await listModels(key);
        await db.kvSet('models', models);
        model ||= pickDefaultModel(models);
        fallbackModel ||= pickModel(models, PREFERRED_FALLBACKS);
        await db.updateSettings({ model, fallbackModel });
      } catch (e) {
        toast(explainError(e), 'err', 4500);
        startBtn.disabled = false;
        return;
      }
    }
    if (!model) {
      toast('사용할 수 있는 AI 모델을 찾지 못했어요', 'err');
      startBtn.disabled = false;
      return;
    }
    const isPages = source.kind === 'pdf' || source.kind === 'images';
    const pages = source.pageCount || 1;
    let from = 1;
    let to = pages;
    if (isPages && pages > 1) {
      from = Math.max(1, Math.min(pages, Math.round(+$('#from', optsEl).value || 1)));
      to = Math.max(from, Math.min(pages, Math.round(+$('#to', optsEl).value || pages)));
    }
    const chunkSize = +($('#chunk', optsEl)?.value || source.chunkDefault || 4);
    const sendText = $('#sendText', optsEl)?.checked ?? false;
    const columns = $('#columns', optsEl)?.value || 'auto';
    const enhance = $('#enhance', optsEl)?.checked ?? true;
    const patch = {};
    if (chunkSize !== source.chunkDefault && chunkSize !== Number(s.chunkSize)) patch.chunkSize = chunkSize; // 직접 바꾼 값만 기억
    if (source.kind === 'pdf' && sendText !== s.sendPdfText) patch.sendPdfText = sendText;
    if (Object.keys(patch).length) await db.updateSettings(patch);

    // 문제집·원본 파일 준비
    const title = ($('#title', optsEl)?.value || '').trim() || defTitle;
    const set = target ? { ...target } : { id: uid('s'), title, createdAt: Date.now(), sourceName: source.name, problemCount: 0, sources: [] };
    let src;
    let fileIdOf = null;
    if (source.kind === 'pdf') {
      const fid = source.resumeId || uid('file');
      await db.saveFile({ id: fid, setId: set.id, name: source.name, type: 'application/pdf', blob: source.file, createdAt: Date.now() });
      src = { ...((set.sources || []).find((x) => x.id === fid) || { id: fid, name: source.name, kind: 'pdf', done: [] }), pages };
      fileIdOf = () => fid;
    } else if (source.kind === 'images') {
      const ids = source.files.map(() => uid('file'));
      for (let i = 0; i < ids.length; i++) {
        const f = source.files[i];
        await db.saveFile({ id: ids[i], setId: set.id, name: f.name, type: f.type || 'image/jpeg', blob: f, createdAt: Date.now() });
      }
      src = { id: ids[0], name: source.files.length > 1 ? `사진 ${source.files.length}장` : source.name, kind: 'images', pages: ids.length, done: [] };
      fileIdOf = (p) => ids[p - 1] || null;
    } else {
      src = { id: uid('src'), name: source.name, kind: 'text', done: [] };
    }

    optsEl.classList.add('hidden');
    pickEl.classList.add('hidden');
    directEl.classList.add('hidden');
    runEl.classList.remove('hidden');
    runEl.innerHTML = `
      <h2>${claude ? 'Claude' : 'Gemini'}가 읽는 중…</h2>
      <div class="progress" style="margin-top:10px"><i id="bar" style="width:2%"></i></div>
      <div class="row small" style="margin-top:6px"><span id="status">준비 중</span><span class="spacer"></span><span id="eta" class="muted"></span></div>
      <div class="log" id="log"></div>
      <div class="row" style="margin-top:10px">
        <span class="small muted" style="flex:1">화면을 켜 둔 채로 기다려 주세요. 다른 앱으로 가면 멈출 수 있어요.</span>
        <button type="button" class="btn btn-danger btn-sm" id="stopBtn">중지 (읽은 것까지 저장)</button>
      </div>`;
    const logEl = $('#log', runEl);
    const bar = $('#bar', runEl);
    const statusEl = $('#status', runEl);
    const etaEl = $('#eta', runEl);
    logs.length = 0;
    const addLog = (msg, level = '') => {
      logs.push({ msg, level });
      const d = document.createElement('div');
      if (level) d.className = level;
      d.textContent = msg;
      logEl.appendChild(d);
      logEl.scrollTop = logEl.scrollHeight;
    };
    const t0 = Date.now();
    const onProgress = (doneN, total, label) => {
      bar.style.width = `${Math.max(2, Math.round((doneN / total) * 100))}%`;
      if (label) statusEl.textContent = `${label} (${doneN + 1}/${total})`;
      if (doneN > 0 && doneN < total) {
        const left = ((Date.now() - t0) / doneN) * (total - doneN);
        etaEl.textContent = `약 ${Math.max(1, Math.round(left / 60000))}분 남음`;
      }
    };

    abort = new AbortController();
    $('#stopBtn', runEl).addEventListener('click', async () => {
      if (await confirmDialog('지금까지 읽은 문제만 저장하고 멈출까요?', { ok: '멈추기' })) abort.abort();
    });
    setLeaveGuard(async () => {
      const ok = await confirmDialog('AI가 읽는 중이에요. 나가면 멈추고, 그때까지 읽은 문제는 저장돼요.', { ok: '멈추고 나가기' });
      if (ok) abort.abort();
      return ok;
    });
    try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { wakeLock = null; }

    addLog(`모델: ${claude ? claudeLabel(model) : model} · ${isPages ? `${from}–${to}쪽` : '텍스트'} 읽기 시작`);
    const result = await runExtraction({
      source, setId: set.id, fileIds: fileIdOf, range: [from, to], chunkSize, sendText, columns, enhance,
      provider, key, model, fallbackModel, autoFallback: !claude && s.autoFallback, signal: abort.signal,
      onLog: addLog, onProgress,
    });
    try { await wakeLock?.release(); } catch { /* 무시 */ }

    statusEl.textContent = '저장하는 중…';
    let summary;
    try {
      summary = await saveResult(set, src, result);
    } catch (e) {
      setLeaveGuard(null);
      addLog('저장 실패: ' + e.message, 'err');
      toast('저장하지 못했어요: ' + e.message, 'err', 5000);
      return;
    }
    setLeaveGuard(null);
    if (!claude && result.model && result.model !== s.model) await db.updateSettings({ model: result.model }); // 한도 때문에 바꾼 Gemini 모델 기억
    runEl.classList.add('hidden');
    showDone(set, result, summary);
  }

  // ---------------------------------------------------------------- 바로 등록: 형식 안내·미리보기·저장
  function showFormat() {
    openModal({
      title: '바로 등록 형식',
      wide: true,
      body: `
        <p class="small">이 형식으로 쓴 글은 AI 없이 그대로 문제로 등록돼요. 채팅 AI에게 <b>명령어</b>를 주면 이 형식으로 만들어 주고, 직접 써도 돼요.</p>
        <ul class="small fmt-rules">
          <li>문제는 <b>1. 문제 내용</b>처럼 번호로 시작하고, 문제 사이는 빈 줄로 띄워요. 화면 번호는 앱이 나오는 순서대로 1번부터 자동으로 매겨요.</li>
          <li>보기는 <b>①②③④⑤</b>로 한 줄에 하나씩 써요.</li>
          <li><b>정답:</b> 객관식 ③ · 여러 개면 ②, ④ · OX는 O나 X · 단답형은 답1 | 답2</li>
          <li><b>해설:</b> 여러 줄로 써도 돼요. 수식은 $x^2$, 표는 마크다운 표로 써요.</li>
          <li>서술형은 <b>유형: 서술형</b> 줄을 넣고 정답에 모범답안을 써요.</li>
          <li>여러 문제가 같이 보는 지문은 <b>[지문 3~4]</b>와 <b>[/지문]</b> 사이에 넣어요.</li>
          <li><b>@제목:</b> 문제집 이름, <b>@단원:</b> 단원 이름 (선택)</li>
          <li>정답·해설만 따로 넣을 땐 <b>1. 정답: ③</b> (다음 줄에 해설:) → 문제지 번호가 같은 문제에 연결돼요.</li>
          <li>그림이 필요한 문제는 <b>(그림 있음)</b>이라고 써 두고, 등록한 뒤 편집에서 그림을 붙이면 돼요.</li>
        </ul>
        <details class="small"><summary>예시 (빈 양식)</summary><pre class="fmt">${esc(TEMPLATE_TEXT)}</pre></details>
        <details class="small"><summary>채팅 AI에게 줄 명령어</summary><pre class="fmt">${esc(AI_PROMPT)}</pre></details>
        <details class="small"><summary>정답·해설만 옮기는 명령어</summary><pre class="fmt">${esc(AI_PROMPT_ANSWERS)}</pre></details>`,
      actions: [
        { label: '빈 양식 받기', onClick: () => { downloadFile('시험판-문제집-양식.txt', `﻿${TEMPLATE_TEXT}`, 'text/plain;charset=utf-8'); return false; } },
        {
          label: '명령어 복사',
          primary: true,
          onClick: async () => {
            if (await copyText(AI_PROMPT)) toast('명령어를 복사했어요', 'ok');
            else toast('복사하지 못했어요. 위 ‘채팅 AI에게 줄 명령어’를 펼쳐 길게 눌러 복사해 주세요', 'err', 4000);
            return false;
          },
        },
        { label: '닫기', value: null },
      ],
    });
  }

  /** 번호는 나오는 순서대로: 이미 있는 문제집이면 마지막 번호 다음부터 */
  async function previewDirect(text, opts) {
    const startNo = target ? (await db.getProblems(target.id)).length + 1 : 1;
    renderDirect(parseDirectText(text, { startNo }), { ...opts, startNo });
  }

  function renderDirect(parsed, { name = '붙여넣은 글', fromFile = false, fromPaste = false, images = [], startNo = 1 } = {}) {
    optsEl.classList.remove('hidden');
    doneEl.classList.add('hidden');
    const items = parsed.problems.map((r) => {
      const p = cleanProblem(r);
      p.figureIds = (r.figs || []).filter((n) => images?.[n - 1]).map((n) => `img${n}`); // 미리보기용 표시
      return p;
    });
    const n = items.length;
    const k = parsed.keys.length;
    const cnt = (f) => items.filter(f).length;
    const byType = Object.entries(TYPES).map(([t, label]) => [label, cnt((p) => p.type === t)]).filter(([, c]) => c);
    const noAns = cnt((p) => !p.answer);
    const withExp = cnt((p) => p.explanation);
    const withPassage = cnt((p) => p.passage);
    const needFig = cnt((p) => issuesOf(p).includes('그림 필요'));
    const unsure = cnt((p) => [p.question, p.passage, ...p.choices].some((t) => String(t || '').includes('[?]')));
    const figCount = items.reduce((s, p) => s + p.figureIds.length, 0);
    const canImport = n > 0 || (!!target && k > 0);
    const defTitle = parsed.title || (fromFile ? name.replace(/\.[^.]+$/, '') : '');
    optsEl.innerHTML = `
      <h2>바로 등록 미리보기</h2>
      <div class="small muted">${esc(name)} · AI 없이 그대로 등록해요</div>
      ${n || k ? `<ul class="result-list">
        ${n ? `<li>문제 <b>${n}</b>개 — ${byType.map(([l, c]) => `${l} ${c}`).join(' · ')}${figCount ? ` · 그림 ${figCount}개` : ''}</li>
          <li>${noAns ? `<span class="st-bad">정답 없는 문제 ${noAns}개</span>` : '모든 문제에 정답이 있어요 ✓'} · 해설 있는 문제 ${withExp}개${withPassage ? ` · 지문 붙은 문제 ${withPassage}개` : ''}</li>` : ''}
        ${needFig ? `<li class="st-bad">그림이 필요한 문제 ${needFig}개 — 등록한 뒤 편집에서 그림을 붙여 주세요</li>` : ''}
        ${unsure ? `<li class="st-bad">[?] 표시(못 읽은 글자)가 있는 문제 ${unsure}개</li>` : ''}
        ${k ? `<li>정답·해설만 있는 항목 <b>${k}</b>개 → ${target ? `‘${esc(target.title)}’에서` : '이번에 넣는 문제 중'} 문제지 번호가 같은 문제에 연결해요 (이미 들어 있는 정답·해설은 그대로 둬요)</li>` : ''}
      </ul>` : '<div class="notice err">문제를 찾지 못했어요. “1. 문제” 줄과 “정답: ②” 줄이 있는지 확인해 주세요. <a href="#" data-act="format">형식 보기</a></div>'}
      ${!n && k && !target ? '<div class="notice small" style="margin-top:10px">정답·해설만 들어 있어요. 문제를 먼저 등록한 뒤, 그 문제집 화면의 <b>[＋ 문제 더하기]</b>에서 붙여넣으면 문제지 번호로 연결돼요.</div>' : ''}
      ${parsed.warnings.length ? `<div class="notice small" style="margin-top:10px"><b>확인해 주세요</b><br>${parsed.warnings.map(esc).join('<br>')}</div>` : ''}
      ${canImport && !target ? `<div class="field" style="margin-top:10px"><label for="dTitle">문제집 이름</label><input type="text" id="dTitle" value="${esc(defTitle)}" placeholder="예: 정보처리기사 필기 1회"></div>` : ''}
      ${n ? `<details ${n <= 40 ? 'open' : ''} style="margin:6px 0 12px"><summary class="small">문제 목록 (${n}) — 눌러서 내용 확인</summary>
        <div class="plist direct-list">${items.slice(0, 300).map((p, i) => `
          <div class="prow" data-i="${i}" role="button" tabindex="0">
            <span class="pnum">${startNo + i}</span>
            <span class="ptext"><span class="badge">${TYPES[p.type]}</span> ${esc(snippet(p, 60))}</span>
            <span class="pstat ${p.answer ? 'st-ok' : 'st-bad'}">${p.answer ? esc(plain(answerLabel(p), 12)) : '정답 없음'}</span>
          </div>`).join('')}${n > 300 ? `<div class="small muted center">… 외 ${n - 300}개</div>` : ''}</div>
      </details>` : ''}
      ${canImport ? `<button type="button" class="btn btn-primary btn-block btn-big" id="directGo">${target ? (n ? `‘${esc(target.title)}’에 문제 ${n}개 더하기` : `정답·해설 ${k}개 연결하기`) : `문제 ${n}개 등록하기`}</button>` : ''}
      ${fromFile && source?.kind === 'text' ? '<div class="center" style="margin-top:8px"><button type="button" class="btn btn-ghost btn-sm" id="useAI">이 파일은 AI로 읽기</button></div>' : ''}`;

    optsEl.querySelector('.direct-list')?.addEventListener('click', (e) => {
      const row = e.target.closest('[data-i]');
      if (row) showProblem(items[+row.dataset.i], parsed.problems[+row.dataset.i], images, startNo + +row.dataset.i);
    });
    optsEl.querySelector('[data-act="format"]')?.addEventListener('click', (e) => { e.preventDefault(); showFormat(); });
    $('#directGo', optsEl)?.addEventListener('click', () => importDirect(parsed, { name, images, fromPaste }));
    $('#useAI', optsEl)?.addEventListener('click', () => renderOptions({}));
    optsEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  async function showProblem(p, raw, images, no) {
    const parts = [
      p.passage && `> ${p.passage.replace(/\n/g, '\n> ')}`,
      p.question,
      p.type === 'mcq' ? p.choices.map((c, i) => `${circled(i + 1)} ${c}`).join('\n\n') : '',
      `**정답:** ${p.answer ? answerLabel(p) : '(없음)'}${p.multi ? ' (모두 골라야 정답)' : ''}`,
      p.explanation && `**해설:**\n${breakSteps(p.explanation)}`,
    ].filter(Boolean);
    const body = document.createElement('div');
    body.className = 'md';
    await renderInto(body, parts.join('\n\n'));
    for (const n of raw?.figs || []) {
      const url = images?.[n - 1]?.dataUrl;
      if (!url) continue;
      const img = document.createElement('img');
      img.src = url;
      img.alt = '그림';
      img.style.cssText = 'max-width:100%;margin-top:8px';
      body.appendChild(img);
    }
    openModal({ title: `${no}번 · ${TYPES[p.type]}`, wide: true, body });
  }

  async function importDirect(parsed, { name, images = [], fromPaste = false }) {
    const btn = $('#directGo', optsEl);
    const label = btn?.textContent;
    if (btn) { btn.disabled = true; btn.textContent = '등록하는 중…'; }
    try {
      const title = ($('#dTitle', optsEl)?.value || '').trim() || parsed.title || `새 문제집 ${new Date().toLocaleDateString('ko-KR')}`;
      const set = target ? { ...target } : { id: uid('s'), title, createdAt: Date.now(), sourceName: parsed.source || name, problemCount: 0, sources: [] };
      const figures = [];
      const cache = new Map();
      const problems = [];
      for (const r of parsed.problems) {
        const p = cleanProblem(r);
        p.id = uid('p');
        p.page = null;
        p.fileId = null;
        for (const n of r.figs || []) {
          const img = images?.[n - 1];
          if (!img || !/^data:image\/(png|jpe?g|gif|webp|bmp)/i.test(img.dataUrl)) continue;
          if (!cache.has(n)) cache.set(n, await toFigure(img.dataUrl));
          const base = cache.get(n);
          if (!base) continue;
          const fig = { ...base, id: uid('f') }; // 문제마다 따로 (문제를 지우면 그림도 같이 지워지므로)
          figures.push(fig);
          p.figureIds.push(fig.id);
        }
        problems.push(p);
      }
      const src = { id: uid('src'), name, kind: 'text', done: [] };
      const sum = await saveResult(set, src, { problems, figures, answerKey: parsed.keys, done: [], failed: [] });
      if (!sum.saved) {
        toast('등록할 문제가 없어요', 'err');
        if (btn) { btn.disabled = false; btn.textContent = label; }
        return;
      }
      if (fromPaste) {
        box.value = '';
        await db.kvDel(draftKey).catch(() => {});
        refreshPaste();
      }
      const all = await db.getProblems(set.id);
      showDirectDone(set, sum, all.filter((p) => issuesOf(p).includes('그림 필요')).length);
    } catch (e) {
      toast(`등록하지 못했어요: ${e.message}`, 'err', 5000);
      if (btn) { btn.disabled = false; btn.textContent = label; }
    }
  }

  function showDirectDone(set, sum, figNeed) {
    optsEl.classList.add('hidden');
    doneEl.classList.remove('hidden');
    const nothing = !sum.newCount && !sum.refilled && !sum.merged.answers && !sum.merged.explanations;
    doneEl.innerHTML = `
      <h2>${nothing ? '바뀐 게 없어요' : target ? '더했어요! 🎉' : '등록했어요! 🎉'}</h2>
      <ul class="result-list">
        ${sum.newCount ? `<li>새 문제 <b>${sum.newCount}</b>개${sum.figs ? ` · 그림 ${sum.figs}개` : ''} → ‘${esc(set.title)}’</li>` : ''}
        ${sum.refilled ? `<li>이미 있던 문제 ${sum.refilled}개의 빈 칸을 채웠어요</li>` : ''}
        ${sum.merged.answers || sum.merged.explanations ? `<li>문제지 번호로 연결: 정답 ${sum.merged.answers}개 · 해설 ${sum.merged.explanations}개</li>` : ''}
        ${nothing ? '<li>이미 들어 있는 문제이거나, 문제지 번호가 같은 문제를 찾지 못했어요.</li>' : ''}
        <li>${sum.noAnswer ? `<span class="st-bad">정답 없는 문제 ${sum.noAnswer}개</span> — 편집에서 넣거나, 정답·해설만 따로 붙여넣어 연결할 수 있어요` : '모든 문제에 정답이 있어요 ✓'}</li>
        ${figNeed ? `<li class="st-bad">그림이 필요한 문제 ${figNeed}개 — 편집의 ‘확인 필요’에서 그림을 붙여 주세요</li>` : ''}
        ${sum.unsure ? `<li class="st-bad">[?] 표시가 있는 문제 ${sum.unsure}개 — 편집에서 고쳐 주세요</li>` : ''}
        ${sum.missing?.length ? `<li class="st-bad">문제지 번호로 볼 때 빠진 것 같은 문제: ${esc(sum.missing.slice(0, 15).join(', '))}${sum.missing.length > 15 ? ' …' : ''}</li>` : ''}
      </ul>
      <div class="action-grid" style="margin-top:12px">
        <button type="button" class="btn btn-primary" data-act="solve">바로 풀기</button>
        <a class="btn" href="#/set/${esc(set.id)}">문제집 보기</a>
        <a class="btn" href="#/edit/${esc(set.id)}/issues">검토·수정하기</a>
        <button type="button" class="btn" data-act="more">이어서 더 붙여넣기</button>
      </div>`;
    doneEl.querySelector('[data-act="solve"]').addEventListener('click', async () => {
      const ps = await db.getProblems(set.id);
      if (!ps.length) { toast('풀 문제가 없어요', 'err'); return; }
      startSession({ title: set.title, pids: ps.map((p) => p.id), setId: set.id });
    });
    doneEl.querySelector('[data-act="more"]').addEventListener('click', () => {
      if (setId === set.id) {
        doneEl.classList.add('hidden');
        directEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
        box.focus();
      } else go(`#/import/${set.id}`);
    });
    doneEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  async function saveResult(set, src, result) {
    const existing = target ? await db.getProblems(set.id) : [];
    if (!target && !result.problems.length) {
      // 새 문제집인데 읽은 문제가 없으면 만들지 않음
      for (const f of await db.getFilesBySet(set.id)) await db.deleteFile(f.id);
      return { saved: false, newCount: 0, merged: { answers: 0, explanations: 0 }, noAnswer: 0 };
    }
    // 같은 쪽을 다시 읽어 이미 있는 문제가 또 나오면, 새로 넣지 않고 빈 칸만 채움
    const nkey = (p) => `${String(p.section || '').normalize('NFKC').replace(/\s+/g, '').toLowerCase()}#${String(p.number || '').normalize('NFKC').replace(/\s+/g, '').toLowerCase()}`;
    const qkey = (p) => normText(p.question).slice(0, 24);
    const byKey = new Map();
    for (const p of existing) {
      if (!byKey.has(nkey(p))) byKey.set(nkey(p), []);
      byKey.get(nkey(p)).push(p);
    }
    const touched = new Set();
    const kept = [];
    for (const p of result.problems) {
      const dup = p.number ? (byKey.get(nkey(p)) || []).find((o) => qkey(o) && qkey(o) === qkey(p)) : null;
      if (!dup) { kept.push(p); continue; }
      for (const f of ['passage', 'answer', 'explanation']) if (!dup[f] && p[f]) { dup[f] = p[f]; touched.add(dup); }
      if ((dup.choices?.length || 0) < 2 && p.choices?.length >= 2) { dup.choices = p.choices; touched.add(dup); }
      if (!dup.figureIds?.length && p.figureIds?.length) { dup.figureIds = p.figureIds; touched.add(dup); }
    }
    let order = existing.reduce((m, p) => Math.max(m, p.order ?? 0), -1) + 1;
    const fresh = kept.map((p) => ({ ...p, setId: set.id, order: order++ }));
    const keys = [...(await db.getAnswerKey(set.id)), ...result.answerKey];
    const before = new Map(existing.map((p) => [p.id, `${p.answer}\u0000${p.explanation}`]));
    const all = [...existing, ...fresh];
    const merged = mergeAnswerKey(all, keys);
    const changedOld = existing.filter((p) => touched.has(p) || before.get(p.id) !== `${p.answer}\u0000${p.explanation}`);
    const usedFigs = new Set(all.flatMap((p) => p.figureIds || []));
    await db.setAnswerKey(set.id, keys.slice(-4000));
    await db.saveFigures(result.figures.filter((f) => usedFigs.has(f.id)).map((f) => ({ ...f, setId: set.id })));
    await db.saveProblems([...fresh, ...changedOld]);
    src.done = [...new Set([...(src.done || []), ...result.done.filter((d) => /^\d+-\d+$/.test(d))])];
    src.failed = result.failed;
    const sources = (set.sources || []).filter((x) => x.id !== src.id);
    sources.push(src);
    set.sources = sources;
    set.problemCount = all.length;
    await db.saveSet(set);
    return {
      saved: true,
      newCount: fresh.length,
      refilled: touched.size,
      merged,
      noAnswer: all.filter((p) => !p.answer).length,
      unsure: fresh.filter((p) => [p.question, p.passage, ...(p.choices || [])].some((t) => String(t || '').includes('[?]'))).length,
      figs: result.figures.filter((f) => usedFigs.has(f.id)).length,
      missing: missingNumbers(all, new Set(fresh)),
    };
  }

  function showDone(set, result, sum) {
    doneEl.classList.remove('hidden');
    const fatal = result.fatal;
    const stopped = fatal?.kind === 'aborted';
    const claude = result.provider === 'claude';
    const tokens = result.usage.in + result.usage.out;
    const cost = claude ? claudeCost(result.model, result.usage.in, result.usage.out) : null;
    const usage = claude
      ? `입력 ${result.usage.in.toLocaleString()} · 출력 ${result.usage.out.toLocaleString()} 토큰${cost != null ? ` (약 $${cost < 0.01 ? '0.01 미만' : cost.toFixed(2)})` : ''} · ${claudeLabel(result.model)}`
      : `약 ${tokens.toLocaleString()} 토큰 · ${result.model}`;
    const notesHtml = result.notes?.length
      ? `<div class="notice err small" style="margin-top:10px"><b>못 읽은 이유</b><br>${result.notes.slice(0, 8).map(esc).join('<br>')}${result.notes.length > 8 ? `<br>… 외 ${result.notes.length - 8}건` : ''}</div>`
      : '';
    const logHtml = `
      <details style="margin-top:10px" ${!sum.saved || result.failed.length ? 'open' : ''}>
        <summary class="small">자세한 기록</summary>
        <div class="log">${logs.map((l) => `<div class="${l.level}">${esc(l.msg)}</div>`).join('')}</div>
      </details>`;
    const paged = source?.kind === 'pdf' || source?.kind === 'images'; // 글 파일에는 쪽·스캔 이야기가 맞지 않음
    const tips = `
      <div class="notice info small" style="margin-top:10px">
        <b>잘 안 읽힐 때 해 볼 것</b><br>
        ${paged ? '· 고급 설정에서 <b>한 번에 보낼 쪽 수를 1쪽</b>으로, 2단 편집이면 <b>모든 쪽을 2단으로 나눠 읽기</b><br>' : ''}
        ${claude
          ? (/opus|fable|mythos/.test(result.model || '') ? '' : '· 설정에서 <b>더 정확한 Claude 모델</b>(Opus)로 바꿔 보기<br>')
          : `· 설정에서 <b>다른 AI 모델</b>로 바꿔 보기 (예: Gemini 4 계열이나 다른 Flash 모델)<br>${settings.claudeKey ? '· 읽을 AI를 <b>Claude</b>로 바꿔서 다시 읽어 보기<br>' : ''}`}
        ${paged ? '· 스캔 상태가 나쁘면 300dpi 이상으로 다시 스캔하거나, 휴대폰으로 한 쪽씩 반듯하게 찍은 사진으로 올리기<br>' : ''}
        · 그래도 안 되면 문제집 추가 화면의 <b>붙여넣어 바로 등록</b>: 채팅 AI(ChatGPT·Gemini·Claude)에 명령어와 파일을 주고, 받은 결과를 붙여넣기
      </div>`;
    if (!sum.saved) {
      doneEl.innerHTML = `
        <h2>문제를 찾지 못했어요</h2>
        ${fatal ? `<div class="notice err" style="margin-top:10px">${esc(explainError(fatal))}</div>` : ''}
        ${notesHtml}
        ${fatal ? '' : tips}
        ${claude && tokens ? `<p class="small muted" style="margin-top:10px">사용량: ${esc(usage)}</p>` : ''}
        ${logHtml}
        <div class="action-grid" style="margin-top:12px"><button type="button" class="btn btn-primary" data-act="again">다시 해 보기</button><a class="btn" href="#/">홈으로</a></div>`;
      doneEl.querySelector('[data-act="again"]').addEventListener('click', () => go(location.hash));
      return;
    }
    const few = sum.newCount < 3 || result.failed.length > 0;
    doneEl.innerHTML = `
      <h2>${fatal && !stopped ? '중간에 멈췄어요' : stopped ? '멈췄어요 (읽은 것까지 저장)' : '다 읽었어요! 🎉'}</h2>
      ${fatal && !stopped ? `<div class="notice err" style="margin-top:10px">${esc(explainError(fatal))}<br>지금까지 읽은 문제는 저장했어요. 문제집 화면의 [이어서 읽기]로 나머지를 계속할 수 있어요.</div>` : ''}
      <ul class="result-list">
        <li>새로 읽은 문제 <b>${sum.newCount}</b>개${sum.figs ? ` · 그림 <b>${sum.figs}</b>개` : ''}${sum.refilled ? ` · 이미 있던 문제 ${sum.refilled}개의 빈 칸 채움` : ''}</li>
        ${sum.merged.answers || sum.merged.explanations ? `<li>정답표에서 번호로 연결: 정답 ${sum.merged.answers}개 · 해설 ${sum.merged.explanations}개</li>` : ''}
        <li>${sum.noAnswer ? `<span class="st-bad">정답 없는 문제 ${sum.noAnswer}개</span> — 편집에서 넣어 주세요` : '모든 문제에 정답이 있어요 ✓'}</li>
        ${sum.unsure ? `<li class="st-bad">글자를 확실히 못 읽은 문제 ${sum.unsure}개 ([?] 표시) — 편집의 ‘확인 필요’에서 고쳐 주세요</li>` : ''}
        ${sum.missing?.length ? `<li class="st-bad">문제지 번호로 볼 때 빠진 것 같은 문제: ${esc(sum.missing.slice(0, 15).join(', '))}${sum.missing.length > 15 ? ' …' : ''} — 그 쪽을 [＋ 문제 더하기]로 다시 읽거나 편집에서 추가</li>` : ''}
        ${result.failed.length ? `<li class="st-bad">읽지 못한 부분: ${esc(result.failed.join(', '))}쪽 — 문제집 화면의 [이어서 읽기]로 다시 시도</li>` : ''}
      </ul>
      ${notesHtml}
      ${few ? tips : ''}
      <p class="small muted" style="margin-top:10px">AI가 읽은 결과는 가끔 틀릴 수 있어요. 정답·보기·그림이 맞는지 한 번 훑어보는 걸 추천해요.<br>사용량: ${esc(usage)}</p>
      ${logHtml}
      <div class="action-grid" style="margin-top:12px">
        <a class="btn btn-primary" href="#/edit/${esc(set.id)}/issues">검토·수정하기</a>
        <button type="button" class="btn" data-act="solve">바로 풀기</button>
        <a class="btn" href="#/set/${esc(set.id)}">문제집 보기</a>
      </div>`;
    doneEl.querySelector('[data-act="solve"]').addEventListener('click', async () => {
      const ps = await db.getProblems(set.id);
      startSession({ title: set.title, pids: ps.map((p) => p.id), setId: set.id });
    });
  }

  return () => {
    abort?.abort();
    wakeLock?.release?.().catch?.(() => {});
    revokeThumbs();
  };
}

/**
 * 문제지 번호가 단원별로 1, 2, 4처럼 비어 있으면 빠진 번호를 돌려줌 (읽은 범위 밖의 큰 건너뜀은 무시).
 * 이번에 넣은 문제(fresh)의 앞뒤만 봄 → 예전에 일부러 지운 번호는 다시 알리지 않음
 */
function missingNumbers(problems, fresh) {
  const bySec = new Map(); // 단원 → Map(문제지 번호 → 이번에 넣었는지)
  for (const p of problems) {
    const m = /^\s*(\d{1,3})\s*$/.exec(String(p.number || '').normalize('NFKC'));
    if (!m) continue;
    const sec = String(p.section || '');
    if (!bySec.has(sec)) bySec.set(sec, new Map());
    const nums = bySec.get(sec);
    nums.set(+m[1], nums.get(+m[1]) || fresh.has(p));
  }
  const out = [];
  const many = bySec.size > 1;
  for (const [sec, map] of bySec) {
    const nums = [...map.keys()].sort((a, b) => a - b);
    const add = (n) => out.push(many && sec ? `${sec} ${n}번` : `${n}번`);
    if (nums[0] > 1 && nums[0] <= 5 && map.get(nums[0])) for (let n = 1; n < nums[0]; n++) add(n);
    for (let i = 1; i < nums.length; i++) {
      const gap = nums[i] - nums[i - 1];
      if (gap > 1 && gap <= 6 && (map.get(nums[i]) || map.get(nums[i - 1]))) for (let n = nums[i - 1] + 1; n < nums[i]; n++) add(n);
    }
  }
  return out;
}

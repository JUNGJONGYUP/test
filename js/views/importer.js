// 문제집 추가: 파일 선택 → 옵션 → AI 읽기 → 결과
import * as db from '../db.js';
import { $, esc, uid, normText } from '../util.js';
import { toast, confirmDialog } from '../ui.js';
import { go, setLeaveGuard } from '../router.js';
import { prepareSource, runExtraction, mergeAnswerKey, analyzeSource } from '../extract.js';
import { listModels, pickModel, pickDefaultModel, PREFERRED_FALLBACKS, explainError } from '../gemini.js';
import { startSession } from '../session.js';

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
  const logs = [];

  root.innerHTML = `
    <div class="page-head"><a class="back" href="${setId ? `#/set/${esc(setId)}` : '#/'}">‹ ${setId ? esc(target.title) : '문제집'}</a></div>
    <h1 style="margin-bottom:12px">${setId ? '파일 더 읽기' : '문제집 추가'}</h1>
    ${setId ? `<p class="small muted">‘${esc(target.title)}’에 문제를 더하거나, 정답·해설 파일을 따로 올려 번호로 연결할 수 있어요.</p>` : ''}
    ${!settings.geminiKey ? '<div class="notice">AI로 읽으려면 <a href="#/settings">설정</a>에서 Gemini API 키를 먼저 넣어 주세요. (JSON 백업 파일은 키 없이 가져올 수 있어요)</div>' : ''}
    <div class="card" id="pick">
      <label class="dropzone" id="drop">
        <input type="file" id="fileInput" accept=".pdf,.docx,.txt,.md,.json,image/*,application/pdf" multiple hidden>
        <div class="big">📄</div>
        <div><b>파일 고르기</b> 또는 여기로 끌어다 놓기</div>
        <div class="small muted">PDF · Word(DOCX) · 텍스트 · 사진 · JSON<br>한글(HWP)은 한글에서 PDF로 저장해서 올려 주세요</div>
      </label>
      ${!setId ? '<div class="center" style="margin-top:10px"><button type="button" class="btn btn-ghost btn-sm" data-act="sample">예제 PDF로 시험해 보기</button></div>' : ''}
    </div>
    <div class="card hidden" id="opts"></div>
    <div class="card hidden" id="run"></div>
    <div class="card hidden" id="done"></div>`;

  const pickEl = $('#pick', root);
  const optsEl = $('#opts', root);
  const runEl = $('#run', root);
  const doneEl = $('#done', root);
  const input = $('#fileInput', root);
  const drop = $('#drop', root);

  input.addEventListener('change', () => handleFiles([...input.files]));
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
    try {
      source = await prepareSource(list);
    } catch (e) {
      optsEl.innerHTML = `<div class="notice err">${esc(e.message)}</div>`;
      return;
    }
    if (source.kind === 'json') return importJson(source);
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

  function renderOptions(preset) {
    const isPages = source.kind === 'pdf' || source.kind === 'images';
    const pages = source.pageCount || 0;
    const defTitle = target?.title || source.name.replace(/\.[^.]+$/, '');
    const from = Math.min(pages, Math.max(1, preset.from || 1));
    const to = Math.min(pages, Math.max(from, preset.to || pages));
    const info = source.info;
    const careful = !!(info?.scanned || info?.twoColumn); // 스캔본·2단이면 한 쪽씩 꼼꼼하게
    const chunkDefault = careful ? 1 : Number(settings.chunkSize) || 4;
    source.chunkDefault = chunkDefault;
    const infoText = info ? [info.scanned ? '스캔본(글자가 이미지)' : '', info.twoColumn ? '2단 편집' : ''].filter(Boolean).join(' · ') : '';
    optsEl.innerHTML = `
      <h2>${esc(source.name)}</h2>
      <div class="small muted">${isPages ? `${pages}쪽` : `글자 ${source.length.toLocaleString()}자${source.images?.length ? ` · 그림 ${source.images.length}개` : ''}`}${source.resumeId ? ' · 이어서 읽기' : ''}</div>
      ${infoText ? `<div class="notice info small" style="margin-top:10px">🔎 <b>${infoText}</b>으로 보여요. ${info.twoColumn ? '왼쪽·오른쪽 단을 나눠 크게 보내고, ' : ''}${info.scanned ? '글자를 선명하게 보정해서 ' : ''}한 쪽씩 꼼꼼하게 읽을게요.</div>` : ''}
      <hr>
      ${!target ? `<div class="field"><label for="title">문제집 이름</label><input type="text" id="title" value="${esc(defTitle)}"></div>` : ''}
      ${isPages && pages > 1 ? `
        <div class="grid-2">
          <div class="field"><label for="from">시작 쪽</label><input type="number" id="from" min="1" max="${pages}" value="${from}"></div>
          <div class="field"><label for="to">끝 쪽</label><input type="number" id="to" min="1" max="${pages}" value="${to}"></div>
        </div>
        <div class="small muted" style="margin:-4px 0 10px">정답·해설이 책 뒤쪽에 있으면 그 쪽까지 포함해 주세요. 문제 번호로 자동 연결해요.</div>` : ''}
      <details style="margin:6px 0 12px">
        <summary class="small">고급 설정</summary>
        ${isPages ? `
          <div class="field" style="margin-top:10px">
            <label for="chunk">한 번에 보낼 쪽 수</label>
            <select id="chunk">${[1, 2, 3, 4, 5, 6, 8].map((n) => `<option value="${n}" ${n === chunkDefault ? 'selected' : ''}>${n}쪽</option>`).join('')}</select>
            <div class="hint">적을수록 꼼꼼하게 읽지만 요청 횟수(무료 한도)가 늘어요. 응답이 잘리면 자동으로 나눠 다시 읽어요.</div>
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
        <div class="small muted">AI 모델: <b>${esc(settings.model || '자동 선택')}</b> · <a href="#/settings">설정에서 변경</a></div>
      </details>
      <div class="small muted" id="estimate" style="margin-bottom:10px"></div>
      <button type="button" class="btn btn-primary btn-block btn-big" id="startBtn" ${settings.geminiKey ? '' : 'disabled'}>AI로 문제 읽기 시작</button>
      ${settings.geminiKey ? '' : '<div class="small center" style="margin-top:8px"><a href="#/settings">API 키 넣으러 가기 ›</a></div>'}`;

    const estimate = () => {
      const el = $('#estimate', optsEl);
      if (!el) return;
      if (!isPages) {
        const n = Math.max(1, Math.ceil(source.length / 8000));
        el.textContent = `AI 요청 약 ${n}번 · 예상 ${Math.max(1, Math.round(n * 0.7))}분 안팎`;
        return;
      }
      const f = +($('#from', optsEl)?.value || 1);
      const t = +($('#to', optsEl)?.value || pages);
      const c = +($('#chunk', optsEl)?.value || chunkDefault);
      const n = Math.max(1, Math.ceil((t - f + 1) / c));
      el.textContent = `AI 요청 약 ${n}번 · 예상 ${Math.max(1, Math.round(n * 0.75))}분 안팎 (무료 한도가 부족하면 저장해 두고 나중에 이어서 읽을 수 있어요)`;
    };
    optsEl.addEventListener('input', estimate);
    estimate();
    $('#startBtn', optsEl).addEventListener('click', () => start(defTitle));
  }

  async function start(defTitle) {
    const s = await db.getSettings();
    const key = s.geminiKey;
    let model = s.model;
    let fallbackModel = s.fallbackModel;
    const startBtn = $('#startBtn', optsEl);
    startBtn.disabled = true;
    if (!model || !fallbackModel) {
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
    runEl.classList.remove('hidden');
    runEl.innerHTML = `
      <h2>AI가 읽는 중…</h2>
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

    addLog(`모델: ${model} · ${isPages ? `${from}–${to}쪽` : '텍스트'} 읽기 시작`);
    const result = await runExtraction({
      source, setId: set.id, fileIds: fileIdOf, range: [from, to], chunkSize, sendText, columns, enhance,
      key, model, fallbackModel, autoFallback: s.autoFallback, signal: abort.signal,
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
    if (result.model && result.model !== s.model) await db.updateSettings({ model: result.model });
    runEl.classList.add('hidden');
    showDone(set, result, summary);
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
      missing: missingNumbers(all),
    };
  }

  function showDone(set, result, sum) {
    doneEl.classList.remove('hidden');
    const fatal = result.fatal;
    const stopped = fatal?.kind === 'aborted';
    const tokens = result.usage.in + result.usage.out;
    const notesHtml = result.notes?.length
      ? `<div class="notice err small" style="margin-top:10px"><b>못 읽은 이유</b><br>${result.notes.slice(0, 8).map(esc).join('<br>')}${result.notes.length > 8 ? `<br>… 외 ${result.notes.length - 8}건` : ''}</div>`
      : '';
    const logHtml = `
      <details style="margin-top:10px" ${!sum.saved || result.failed.length ? 'open' : ''}>
        <summary class="small">자세한 기록</summary>
        <div class="log">${logs.map((l) => `<div class="${l.level}">${esc(l.msg)}</div>`).join('')}</div>
      </details>`;
    const tips = `
      <div class="notice info small" style="margin-top:10px">
        <b>잘 안 읽힐 때 해 볼 것</b><br>
        · 고급 설정에서 <b>한 번에 보낼 쪽 수를 1쪽</b>으로, 2단 편집이면 <b>모든 쪽을 2단으로 나눠 읽기</b><br>
        · 설정에서 <b>다른 AI 모델</b>로 바꿔 보기 (예: Gemini 4 계열이나 다른 Flash 모델)<br>
        · 스캔 상태가 나쁘면 300dpi 이상으로 다시 스캔하거나, 휴대폰으로 한 쪽씩 반듯하게 찍은 사진으로 올리기
      </div>`;
    if (!sum.saved) {
      doneEl.innerHTML = `
        <h2>문제를 찾지 못했어요</h2>
        ${fatal ? `<div class="notice err" style="margin-top:10px">${esc(explainError(fatal))}</div>` : ''}
        ${notesHtml}
        ${fatal ? '' : tips}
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
        ${sum.missing?.length ? `<li class="st-bad">빠진 것 같은 번호: ${esc(sum.missing.slice(0, 15).join(', '))}${sum.missing.length > 15 ? ' …' : ''} — 그 쪽을 [＋ 파일 더 읽기]로 다시 읽거나 편집에서 추가</li>` : ''}
        ${result.failed.length ? `<li class="st-bad">읽지 못한 부분: ${esc(result.failed.join(', '))}쪽 — 문제집 화면의 [이어서 읽기]로 다시 시도</li>` : ''}
      </ul>
      ${notesHtml}
      ${few ? tips : ''}
      <p class="small muted" style="margin-top:10px">AI가 읽은 결과는 가끔 틀릴 수 있어요. 정답·보기·그림이 맞는지 한 번 훑어보는 걸 추천해요.<br>사용량: 약 ${tokens.toLocaleString()} 토큰 · ${esc(result.model)}</p>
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
  };
}

/** 단원별로 번호가 1, 2, 4처럼 비어 있으면 빠진 번호를 돌려줌 (읽은 범위 밖의 큰 건너뜀은 무시) */
function missingNumbers(problems) {
  const bySec = new Map();
  for (const p of problems) {
    const m = /^\s*(\d{1,3})\s*$/.exec(String(p.number || '').normalize('NFKC'));
    if (!m) continue;
    const sec = String(p.section || '');
    if (!bySec.has(sec)) bySec.set(sec, new Set());
    bySec.get(sec).add(+m[1]);
  }
  const out = [];
  const many = bySec.size > 1;
  for (const [sec, set] of bySec) {
    const nums = [...set].sort((a, b) => a - b);
    const add = (n) => out.push(many && sec ? `${sec} ${n}번` : `${n}번`);
    if (nums[0] > 1 && nums[0] <= 5) for (let n = 1; n < nums[0]; n++) add(n);
    for (let i = 1; i < nums.length; i++) {
      const gap = nums[i] - nums[i - 1];
      if (gap > 1 && gap <= 6) for (let n = nums[i - 1] + 1; n < nums[i]; n++) add(n);
    }
  }
  return out;
}

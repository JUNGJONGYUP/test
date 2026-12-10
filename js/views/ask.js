// 해설 화면의 'AI에게 질문': 문제·정답·해설·내 답을 같이 보내 Gemini 또는 Claude에게 묻기.
// 대화는 이 기기에 문제마다 저장하고, AI 답은 버튼 하나로 해설에 덧붙일 수 있음.
import * as db from '../db.js';
import { $, esc, circled, parseNums, parseOX, splitAccepted } from '../util.js';
import { toast, openModal, confirmDialog } from '../ui.js';
import { md, breakSteps } from '../render.js';
import { TYPES, choiceCount } from '../model.js';
import { generateText, listModels, pickDefaultModel, explainError, GeminiError } from '../gemini.js';
import { askClaude, CLAUDE_DEFAULT_MODEL, ClaudeError } from '../claude.js';

const SYSTEM = `너는 한국 수험생의 공부를 돕는 튜터야. 학생이 방금 푼 문제와 문제집에 등록된 정답·해설이 [문제 정보]로 주어져.
- 학생의 질문에 한국어로, 핵심부터 짧고 분명하게 답해. 단계나 항목이 여럿이면 (1), (2)처럼 줄을 바꿔 나눠 써.
- 등록된 정답을 기준으로 설명하되, 정답이나 해설이 틀렸다고 판단되면 그렇다고 분명히 말하고 근거를 들어.
- 보기 번호는 [문제 정보]에 적힌 번호를 그대로 써.
- 수식은 $x^2$처럼 LaTeX로, 표는 마크다운 표로 써.
- 확실하지 않은 내용은 지어내지 말고 확실하지 않다고 말해.`;

const MAX_TURNS = 12; // 대화가 길어지면 최근 질문만 같이 보냄
const MAX_FIGS = 3;
const IMAGE_TYPES = /^image\/(jpeg|png|gif|webp)$/;
const chatKey = (pid) => `aiChat:${pid}`;

/** 고른 AI의 키가 들어 있는지 */
export const askReady = (s) => (s.askProvider === 'claude' ? !!s.claudeKey : !!s.geminiKey);
const providerName = (s) => (s.askProvider === 'claude' ? 'Claude' : 'Gemini');
const modelLabel = (s) => (s.askProvider === 'claude' ? (s.claudeModel || CLAUDE_DEFAULT_MODEL) : (s.model || 'Gemini'));

// ---------- AI에게 보낼 문제 정보 (보기 번호는 문제집에 적힌 원래 순서) ----------
const numList = (p, nums) => nums.map((n) => `${circled(n)}${p.choices?.[n - 1] ? ` ${p.choices[n - 1]}` : ''}`).join(', ');

function answerText(p) {
  if (!p.answer) return '';
  if (p.type === 'mcq') return numList(p, parseNums(p.answer));
  if (p.type === 'ox') return parseOX(p.answer);
  if (p.type === 'short') return splitAccepted(p.answer).join(' 또는 ');
  return p.answer;
}

function myAnswerText(p, rec) {
  if (!rec) return '';
  if (p.type === 'mcq') return numList(p, (rec.choice || []).map(Number).sort((a, b) => a - b));
  if (p.type === 'ox') return rec.choice?.[0] || '';
  return String(rec.input || '').trim();
}

const RESULT = {
  correct: '맞힘', wrong: '틀림', 'self-correct': '맞힘(스스로 채점)', 'self-wrong': '틀림(스스로 채점)',
  'self-pending': '아직 스스로 채점 전', unknown: '정답이 없어 채점 못 함',
};

function contextText(p, rec, figCount) {
  const L = [`유형: ${TYPES[p.type] || ''}${p.multi ? ' (정답을 모두 골라야 맞음)' : ''}${p.section ? ` · 단원: ${p.section}` : ''}`];
  if (p.passage) L.push(`[지문]\n${p.passage}`);
  L.push(`[문제]\n${p.question || '(글 없음 — 함께 보낸 그림을 보세요)'}`);
  if (figCount) L.push(`(문제 그림 ${figCount}장을 함께 보냈어요)`);
  if (p.type === 'mcq') {
    L.push(p.choices?.length
      ? `[보기]\n${p.choices.map((c, i) => `${circled(i + 1)} ${c}`).join('\n')}`
      : `[보기] 그림 속에 ${choiceCount(p)}개`);
  }
  L.push(`[등록된 정답] ${answerText(p) || '(등록되지 않음)'}`);
  L.push(`[등록된 해설]\n${p.explanation || '(등록되지 않음)'}`);
  const mine = myAnswerText(p, rec);
  if (mine) L.push(`[학생의 답] ${mine} → ${RESULT[rec.result] || ''}`);
  return L.join('\n\n');
}

async function figureData(p) {
  const ids = (p.figureIds || []).slice(0, MAX_FIGS);
  if (!ids.length) return [];
  const figs = await db.getFiguresMap(ids);
  return ids.map((id) => /^data:([^;]+);base64,(.+)$/.exec(figs.get(id)?.dataUrl || ''))
    .filter((m) => m && IMAGE_TYPES.test(m[1]))
    .map((m) => ({ mime: m[1], data: m[2] }));
}

/** turns: 지난 [질문, 답] 쌍, q: 이번 질문 → { text, truncated, modelName } */
async function callAI(s, p, rec, turns, q) {
  const figs = await figureData(p);
  const first = (uq) => `[문제 정보]\n${contextText(p, rec, figs.length)}\n\n[질문]\n${uq}`;
  const all = [...turns.map((t) => [t.q, t.a]), [q, null]];
  if (s.askProvider === 'claude') {
    const messages = [];
    all.forEach(([uq, ua], i) => {
      messages.push(i === 0
        ? { role: 'user', content: [...figs.map((f) => ({ type: 'image', source: { type: 'base64', media_type: f.mime, data: f.data } })), { type: 'text', text: first(uq) }] }
        : { role: 'user', content: uq });
      if (ua != null) messages.push({ role: 'assistant', content: ua });
    });
    const res = await askClaude({ apiKey: s.claudeKey, model: s.claudeModel || CLAUDE_DEFAULT_MODEL, system: SYSTEM, messages });
    return { text: res.text, truncated: res.truncated, modelName: res.model };
  }
  let model = s.model;
  if (!model) {
    const models = await listModels(s.geminiKey);
    await db.kvSet('models', models);
    model = pickDefaultModel(models);
    if (model) await db.updateSettings({ model });
  }
  const contents = [];
  all.forEach(([uq, ua], i) => {
    contents.push({ role: 'user', parts: i === 0 ? [...figs.map((f) => ({ inlineData: { mimeType: f.mime, data: f.data } })), { text: first(uq) }] : [{ text: uq }] });
    if (ua != null) contents.push({ role: 'model', parts: [{ text: ua }] });
  });
  const res = await generateText({ key: s.geminiKey, model, system: SYSTEM, contents });
  return { text: res.text, truncated: res.truncated, modelName: model };
}

const errorText = (e) => (e instanceof GeminiError ? explainError(e) : e instanceof ClaudeError ? e.message : (e?.message || String(e)));

// ---------- 질문 창 ----------
/**
 * p: 문제, rec: 이번 풀이 결과({ result, choice, input }),
 * onExplanationChange: AI 답을 해설에 덧붙였을 때 풀이 화면의 해설을 다시 그리기
 */
export async function openAsk({ p, rec, onExplanationChange }) {
  const s = await db.getSettings();
  const ready = askReady(s);
  const items = ((await db.kvGet(chatKey(p.id), null))?.items || []).filter((x) => x.a); // { q, a, modelName, truncated, added, at }
  let busy = false;
  let mounted = true;
  const wrong = rec?.result === 'wrong' || rec?.result === 'self-wrong';
  const quick = [
    ['왜 이게 정답이에요?', '왜 이것이 정답인지 차근차근 설명해 주세요.'],
    ...(wrong ? [['제 답은 왜 틀렸어요?', '제 답이 왜 틀렸는지, 어디서 헷갈렸을지 설명해 주세요.']] : []),
    ['더 쉽게 설명해 주세요', '해설을 처음 배우는 사람도 알 수 있게 더 쉽게 풀어서 설명해 주세요.'],
    ['핵심만 정리해 주세요', '이 문제에서 꼭 기억해야 할 핵심 개념만 짧게 정리해 주세요.'],
    ['비슷한 문제 내 주세요', '같은 개념을 묻는 비슷한 문제를 하나 내 주세요. 정답과 해설은 맨 아래에 따로 적어 주세요.'],
  ];

  const body = document.createElement('div');
  body.className = 'ask';
  body.innerHTML = `
    <div class="ask-meta small muted">🤖 ${esc(modelLabel(s))} · 문제·정답·해설·내 답을 같이 보내요 · <a href="#/settings" data-close>바꾸기</a></div>
    ${ready ? '' : `<div class="notice small">${providerName(s)} API 키가 없어요. <a href="#/settings" data-close>설정 → AI에게 질문</a>에서 넣어 주세요.</div>`}
    <div class="ask-log" id="askLog"></div>
    <div class="chips ask-quick">${quick.map(([label, q]) => `<button type="button" class="chip" data-q="${esc(q)}" ${ready ? '' : 'disabled'}>${esc(label)}</button>`).join('')}</div>
    <div class="ask-input">
      <textarea id="askInput" rows="2" placeholder="궁금한 걸 물어보세요" ${ready ? '' : 'disabled'}></textarea>
      <button type="button" class="btn btn-primary" id="askSend" ${ready ? '' : 'disabled'}>보내기</button>
    </div>
    <div class="row small" style="margin-top:6px">
      <span class="muted" style="flex:1">대화는 이 기기에 문제마다 남아요</span>
      <button type="button" class="btn btn-ghost btn-sm" data-act="ask-clear">대화 지우기</button>
    </div>`;
  const logEl = $('#askLog', body);
  const input = $('#askInput', body);

  const persist = () => db.kvSet(chatKey(p.id), { items: items.filter((x) => x.a).map(({ pending, error, ...x }) => x) }).catch(() => {});
  const setInputs = (on) => {
    body.querySelectorAll('.ask-quick .chip, #askInput, #askSend').forEach((el) => { el.disabled = !on || !ready; });
  };

  async function renderLog() {
    if (!mounted) return;
    if (!items.length) {
      logEl.innerHTML = '<div class="ask-empty small muted">아래 버튼을 누르거나 궁금한 걸 직접 써 보세요.</div>';
      return;
    }
    const html = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      html.push(`<div class="ask-q">${esc(it.q)}</div>`);
      if (it.pending) {
        html.push('<div class="ask-a pending"><span class="spinner sm"></span><span data-role="wait">생각하는 중…</span></div>');
      } else if (it.error) {
        html.push(`<div class="ask-a err">${esc(it.error)}<div><button type="button" class="btn btn-sm" data-act="ask-retry" data-idx="${i}" style="margin-top:6px">다시 묻기</button></div></div>`);
      } else {
        html.push(`<div class="ask-a md">${await md(breakSteps(it.a))}</div>
          <div class="ask-a-tools">
            <span class="tiny muted">${esc(it.modelName || '')}${it.truncated ? ' · 답이 길어서 끝이 잘렸어요' : ''}</span>
            <button type="button" class="btn btn-ghost btn-sm" data-act="ask-add" data-idx="${i}" ${it.added ? 'disabled' : ''}>${it.added ? '해설에 덧붙였어요 ✓' : '📌 해설에 덧붙이기'}</button>
          </div>`);
      }
    }
    if (!mounted) return;
    logEl.innerHTML = html.join('');
    logEl.lastElementChild?.scrollIntoView({ block: 'nearest' });
  }

  async function send(question) {
    const q = String(question || '').trim();
    if (!q || busy || !ready) return;
    busy = true;
    setInputs(false);
    const item = { q, at: Date.now(), pending: true };
    items.push(item);
    await renderLog();
    const t0 = Date.now();
    const tick = setInterval(() => {
      const w = logEl.querySelector('[data-role="wait"]');
      if (w) w.textContent = `생각하는 중… ${Math.round((Date.now() - t0) / 1000)}초`;
    }, 1000);
    try {
      const turns = items.filter((x) => x !== item && x.a).slice(-(MAX_TURNS - 1));
      const res = await callAI(s, p, rec, turns, q);
      Object.assign(item, { a: res.text, modelName: res.modelName, truncated: !!res.truncated });
      await persist(); // 창을 닫아도 답이 오면 기록에 남음
    } catch (e) {
      item.error = errorText(e);
    } finally {
      clearInterval(tick);
      delete item.pending;
      busy = false;
      setInputs(true);
      await renderLog();
    }
  }

  async function addToExplanation(i) {
    const it = items[i];
    if (!it?.a || it.added) return;
    const block = `**[AI 설명]**\n${it.a.trim()}`;
    p.explanation = p.explanation?.trim() ? `${p.explanation.trim()}\n\n${block}` : block;
    await db.saveProblems([p]);
    it.added = true;
    await persist();
    await renderLog();
    await onExplanationChange?.();
    toast('해설에 덧붙였어요', 'ok');
  }

  body.addEventListener('click', async (e) => {
    const chip = e.target.closest('[data-q]');
    if (chip) { await send(chip.dataset.q); return; }
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'ask-add') await addToExplanation(+b.dataset.idx);
    else if (act === 'ask-retry') {
      const it = items[+b.dataset.idx];
      if (!it || busy) return;
      items.splice(+b.dataset.idx, 1);
      await send(it.q);
    } else if (act === 'ask-clear') {
      if (!items.length || busy) return;
      if (!(await confirmDialog('이 문제의 AI 대화를 지울까요? (해설에 덧붙인 내용은 그대로 남아요)', { ok: '지우기', danger: true }))) return;
      items.length = 0;
      await db.kvDel(chatKey(p.id)).catch(() => {});
      await renderLog();
    }
  });
  $('#askSend', body).addEventListener('click', async () => {
    const q = input.value;
    if (!q.trim()) { input.focus(); return; }
    input.value = '';
    await send(q);
  });
  // PC에서는 Enter로 보내기 (Shift+Enter는 줄바꿈). 한글 입력 중(조합 중)에는 보내지 않음
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing || matchMedia('(pointer: coarse)').matches) return;
    e.preventDefault();
    $('#askSend', body).click();
  });

  await renderLog();
  await openModal({
    title: 'AI에게 질문',
    wide: true,
    body,
    actions: [],
    onMount: () => { if (ready && !matchMedia('(pointer: coarse)').matches) setTimeout(() => input.focus(), 80); },
  });
  mounted = false;
}

// Google Gemini API (무료 등급 사용 가능) — 브라우저에서 바로 호출
import { sleepAbortable } from './util.js';

const BASE = 'https://generativelanguage.googleapis.com/v1beta';

// 문서 읽기에 쓸 기본 모델 우선순위 (목록에 있는 첫 번째를 사용)
export const PREFERRED_MODELS = ['gemini-3.8-flash', 'gemini-4-hydrogen', 'gemini-flash-latest', 'gemini-3.6-flash', 'gemini-3-flash-preview', 'gemini-2.5-flash'];
export const PREFERRED_FALLBACKS = ['gemini-3.5-flash-lite', 'gemini-flash-lite-latest', 'gemini-3.1-flash-lite', 'gemini-2.5-flash-lite'];

export class GeminiError extends Error {
  constructor(kind, message, extra = {}) {
    super(message);
    this.kind = kind; // auth | quota-day | quota-minute | notfound | bad-request | server | network | timeout | aborted | blocked | recitation | truncated | parse | empty
    Object.assign(this, extra);
  }
}

function toError(status, data) {
  const err = data?.error || {};
  const msg = err.message || (typeof data?.raw === 'string' ? data.raw.slice(0, 300) : '') || `HTTP ${status}`;
  const details = Array.isArray(err.details) ? err.details : [];
  if (status === 429) {
    const retry = details.find((d) => String(d['@type'] || '').includes('RetryInfo'))?.retryDelay;
    const quota = details.find((d) => String(d['@type'] || '').includes('QuotaFailure'));
    const ids = (quota?.violations || []).map((v) => `${v.quotaId || ''} ${v.quotaMetric || ''}`).join(' ');
    const daily = /PerDay|per_day|per day/i.test(ids + ' ' + msg);
    return new GeminiError(daily ? 'quota-day' : 'quota-minute', msg, {
      status,
      retryMs: retry ? Math.ceil(parseFloat(retry) * 1000) + 500 : null,
    });
  }
  const reason = details.map((d) => d.reason || '').join(' ');
  if (/API_KEY_INVALID|API key not valid|API_KEY/i.test(reason + ' ' + msg) && status < 500) return new GeminiError('auth', msg, { status });
  if (status === 401 || status === 403) return new GeminiError('auth', msg, { status });
  if (status === 404) return new GeminiError('notfound', msg, { status });
  if (status >= 500) return new GeminiError('server', msg, { status });
  return new GeminiError('bad-request', msg, { status });
}

async function call(path, { key, method = 'GET', body, signal, timeoutMs = 300000 }) {
  if (!key) throw new GeminiError('auth', 'Gemini API 키가 없어요. 설정에서 키를 넣어 주세요.');
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  signal?.addEventListener('abort', onAbort);
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs);
  try {
    const res = await fetch(`${BASE}/${path}`, {
      method,
      headers: { 'x-goog-api-key': key, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    const text = await res.text();
    let data;
    try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
    if (!res.ok) throw toError(res.status, data);
    return data;
  } catch (e) {
    if (e instanceof GeminiError) throw e;
    if (signal?.aborted) throw new GeminiError('aborted', '중지했어요.');
    if (timedOut) throw new GeminiError('timeout', 'AI 응답이 너무 오래 걸렸어요.');
    throw new GeminiError('network', '네트워크 오류: ' + (e?.message || e));
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/** 이 키로 쓸 수 있는 글 생성 모델 목록 */
export async function listModels(key) {
  const out = [];
  let pageToken = '';
  do {
    const q = `models?pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
    const d = await call(q, { key, timeoutMs: 20000 });
    out.push(...(d.models || []));
    pageToken = d.nextPageToken || '';
  } while (pageToken);
  return out
    .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
    .filter((m) => /gemini/i.test(m.name) && !/(tts|audio|live|image|embedding|transcribe|translate|robotics|computer-use|veo|imagen|nano)/i.test(m.name))
    .map((m) => ({ id: m.name.replace(/^models\//, ''), name: m.displayName || m.name, output: m.outputTokenLimit || 0 }));
}

export function pickModel(models, prefs) {
  for (const p of prefs) if (models.some((m) => m.id === p)) return p;
  return '';
}

/** 문제 읽기용 기본 모델: 추천 목록 → 가벼운(lite) 모델이 아닌 Flash → 아무 모델 */
export function pickDefaultModel(models) {
  return pickModel(models, PREFERRED_MODELS)
    || models.find((m) => /flash/i.test(m.id) && !/lite/i.test(m.id))?.id
    || models.find((m) => !/lite/i.test(m.id))?.id
    || models[0]?.id || '';
}

function toOpenApiSchema(s) {
  if (Array.isArray(s)) return s.map(toOpenApiSchema);
  if (!s || typeof s !== 'object') return s;
  const o = {};
  for (const [k, v] of Object.entries(s)) {
    if (k === 'type' && typeof v === 'string') o[k] = v.toUpperCase();
    else o[k] = toOpenApiSchema(v);
  }
  return o;
}

function stripFence(t) {
  const m = String(t).trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  return m ? m[1] : String(t).trim();
}

function parseResponse(data) {
  if (data?.promptFeedback?.blockReason) throw new GeminiError('blocked', `AI가 요청을 거절했어요 (${data.promptFeedback.blockReason}).`);
  const cand = data?.candidates?.[0];
  if (!cand) throw new GeminiError('empty', 'AI 응답이 비어 있어요.');
  const text = (cand.content?.parts || []).filter((p) => !p.thought && typeof p.text === 'string').map((p) => p.text).join('');
  const fr = cand.finishReason;
  if (fr === 'MAX_TOKENS') throw new GeminiError('truncated', '한 번에 읽기엔 내용이 많아서 응답이 잘렸어요.');
  if (fr === 'RECITATION') throw new GeminiError('recitation', '저작권(원문 인용) 제한으로 AI가 출력을 멈췄어요.');
  if (['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'IMAGE_SAFETY'].includes(fr)) throw new GeminiError('blocked', `AI 안전 필터에 걸렸어요 (${fr}).`);
  if (!text.trim()) throw new GeminiError('empty', 'AI 응답이 비어 있어요.');
  try {
    return { json: JSON.parse(stripFence(text)), usage: data.usageMetadata || {} };
  } catch {
    throw new GeminiError('parse', 'AI 응답(JSON)을 해석하지 못했어요.');
  }
}

/**
 * JSON 스키마에 맞춘 응답 받기. 분당 한도·서버 오류는 기다렸다가 다시 시도.
 * parts: [{text}] / [{inlineData: {mimeType, data}}]
 */
export async function generateJSON({ key, model, system, parts, schema, signal, onWait, hiRes = false }) {
  const canThink = /gemini-(3|4)|latest/i.test(model);
  let useThinking = canThink;
  let useJsonSchema = true;
  let useHiRes = hiRes && canThink; // 이미지마다 최고 해상도(작은 글씨 읽기용) — Gemini 3·4에서만
  for (let attempt = 0; ; attempt++) {
    const sendParts = useHiRes
      ? parts.map((p) => (p.inlineData ? { ...p, mediaResolution: { level: 'MEDIA_RESOLUTION_ULTRA_HIGH' } } : p))
      : parts;
    const generationConfig = {
      responseMimeType: 'application/json',
      ...(useJsonSchema ? { responseJsonSchema: schema } : { responseSchema: toOpenApiSchema(schema) }),
      ...(useThinking ? { thinkingConfig: { thinkingLevel: 'LOW' } } : {}),
    };
    const body = {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: sendParts }],
      generationConfig,
    };
    try {
      const data = await call(`models/${encodeURIComponent(model)}:generateContent`, { key, method: 'POST', body, signal });
      return parseResponse(data);
    } catch (e) {
      if (e.kind === 'bad-request' && useHiRes && /media|resolution/i.test(e.message)) { useHiRes = false; continue; }
      if (e.kind === 'bad-request' && useThinking && /think/i.test(e.message)) { useThinking = false; continue; }
      if (e.kind === 'bad-request' && useJsonSchema && /response_?json_?schema/i.test(e.message)) { useJsonSchema = false; continue; }
      const retryable = e.kind === 'quota-minute' || e.kind === 'server' || e.kind === 'network';
      if (retryable && attempt < 5) {
        const wait = e.retryMs ?? Math.min(60000, 5000 * 2 ** attempt);
        onWait?.(wait, e);
        try { await sleepAbortable(wait, signal); } catch { throw new GeminiError('aborted', '중지했어요.'); }
        continue;
      }
      throw e;
    }
  }
}

/**
 * 대화형 글 응답 (해설 화면의 'AI에게 질문').
 * contents: [{ role: 'user' | 'model', parts: [{ text } | { inlineData: { mimeType, data } }] }]
 */
export async function generateText({ key, model, system, contents, signal }) {
  for (let attempt = 0; ; attempt++) {
    const body = { systemInstruction: { parts: [{ text: system }] }, contents };
    try {
      const data = await call(`models/${encodeURIComponent(model)}:generateContent`, { key, method: 'POST', body, signal, timeoutMs: 180000 });
      if (data?.promptFeedback?.blockReason) throw new GeminiError('blocked', `AI가 질문을 거절했어요 (${data.promptFeedback.blockReason}).`);
      const cand = data?.candidates?.[0];
      const text = (cand?.content?.parts || []).filter((p) => !p.thought && typeof p.text === 'string').map((p) => p.text).join('').trim();
      const fr = cand?.finishReason;
      if (!text) {
        if (['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'IMAGE_SAFETY'].includes(fr)) throw new GeminiError('blocked', `AI 안전 필터에 걸렸어요 (${fr}).`);
        throw new GeminiError('empty', 'AI 응답이 비어 있어요.');
      }
      return { text, truncated: fr === 'MAX_TOKENS', model };
    } catch (e) {
      // 분당 한도·일시적 서버 오류는 잠깐 기다렸다가 두 번까지 다시
      if ((e.kind === 'quota-minute' || e.kind === 'server') && attempt < 2) {
        try { await sleepAbortable(Math.min(20000, e.retryMs ?? 4000 * (attempt + 1)), signal); } catch { throw new GeminiError('aborted', '중지했어요.'); }
        continue;
      }
      throw e;
    }
  }
}

/** 사람이 읽을 수 있는 오류 설명 */
export function explainError(e) {
  switch (e?.kind) {
    case 'auth': return 'API 키가 올바르지 않거나 권한이 없어요. 설정에서 키를 확인해 주세요.';
    case 'quota-day': return '오늘 쓸 수 있는 무료 사용량을 다 썼어요. (한도는 태평양 시간 자정, 한국 시간 오후 4~5시쯤 초기화돼요)';
    case 'quota-minute': return '잠깐 동안 요청이 너무 많았어요. 조금 뒤에 다시 해 주세요.';
    case 'notfound': return '선택한 AI 모델을 찾을 수 없어요. 설정에서 모델을 다시 골라 주세요.';
    default: return e?.message || String(e);
  }
}

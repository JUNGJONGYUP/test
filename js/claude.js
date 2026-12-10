// Claude(Anthropic) API — 해설 화면의 'AI에게 질문'과 서술형 AI 채점에 사용. 공식 JavaScript SDK를 브라우저에서 불러 씀.
// API 키는 이 기기(와 'API 키도 동기화'를 켰다면 내 Firebase)에만 저장되고, 질문할 때 Anthropic 서버로만 보내요.
const SDK_URL = 'https://cdn.jsdelivr.net/npm/@anthropic-ai/sdk@1.14.0/+esm';

let sdkP = null;
const loadSdk = () => (sdkP ??= import(SDK_URL)
  .then((m) => m.default ?? m.Anthropic)
  .catch((e) => { sdkP = null; throw e; }));

export const CLAUDE_DEFAULT_MODEL = 'claude-opus-5-5';
// 모델 목록을 못 불러올 때 고를 수 있게 보여 줄 모델 (정확한 순서: 비싸고 정확함 → 싸고 빠름)
export const CLAUDE_MODELS = [
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
  { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
  { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5' },
];
// 안전 필터가 답을 거절하면 서버가 알맞은 다른 Claude 모델로 이어서 답하게 함(server-side fallback). Haiku는 지원 안 함
const FALLBACK_OK = /^claude-(?:fable-5-[12]|opus-5|opus-5-5|sonnet-5-5)$/;

export class ClaudeError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind; // auth | billing | notfound | rate | server | timeout | bad-request | network | refusal | empty | truncated | parse | api | unknown
  }
}

async function makeClient(apiKey) {
  if (!apiKey) throw new ClaudeError('auth', 'Claude API 키가 없어요. 설정 → AI에게 질문에서 키를 넣어 주세요.');
  let Anthropic;
  try {
    Anthropic = await loadSdk();
  } catch {
    throw new ClaudeError('network', 'Claude 연결 도구를 불러오지 못했어요. 인터넷 연결을 확인해 주세요.');
  }
  return { Anthropic, client: new Anthropic({ apiKey, dangerouslyAllowBrowser: true }) };
}

// 오류 설명만 뽑기: "400 {"type":"error","error":{"message":"…"}}" → "…"
function detailOf(e) {
  const msg = String(e?.message || '');
  const m = /^\d{3}\s+(\{[\s\S]*\})$/.exec(msg);
  if (m) {
    try { return JSON.parse(m[1])?.error?.message || msg; } catch { /* 그대로 */ }
  }
  return msg.slice(0, 200);
}

/** SDK 오류 → 쉬운 말. 자세한 종류부터 차례로 확인 */
function toClaudeError(Anthropic, e) {
  if (e instanceof ClaudeError) return e;
  const is = (cls) => typeof cls === 'function' && e instanceof cls;
  if (is(Anthropic.AuthenticationError)) return new ClaudeError('auth', 'Claude API 키가 맞지 않아요. 설정에서 키를 확인해 주세요.');
  if (is(Anthropic.PermissionDeniedError)) return new ClaudeError('auth', '이 API 키로는 쓸 수 없는 모델이나 기능이에요.');
  if (is(Anthropic.NotFoundError)) return new ClaudeError('notfound', '고른 Claude 모델을 찾을 수 없어요. 설정에서 모델을 다시 골라 주세요.');
  if (is(Anthropic.RateLimitError)) return new ClaudeError('rate', '잠깐 동안 요청이 많았거나 사용 한도에 닿았어요. 조금 뒤에 다시 해 주세요.');
  if (is(Anthropic.OverloadedError)) return new ClaudeError('server', 'Claude 서버가 지금 붐벼요. 조금 뒤에 다시 해 주세요.');
  if (is(Anthropic.GatewayTimeoutError)) return new ClaudeError('timeout', 'Claude 응답이 너무 오래 걸렸어요. 다시 해 주세요.');
  if (is(Anthropic.InternalServerError)) return new ClaudeError('server', 'Claude 서버에 문제가 생겼어요. 조금 뒤에 다시 해 주세요.');
  if (is(Anthropic.BadRequestError)) return new ClaudeError('bad-request', `Claude가 요청을 받지 않았어요. API 결제(크레딧)가 남아 있는지 확인해 주세요. (${detailOf(e)})`);
  if (is(Anthropic.APIConnectionError)) return new ClaudeError('network', '네트워크 오류로 Claude에 연결하지 못했어요.');
  if (is(Anthropic.APIError)) {
    if (e.status === 402 || e.type === 'billing_error') return new ClaudeError('billing', 'Claude API 결제가 필요해요. Claude Console의 결제(Billing)에서 크레딧을 확인해 주세요.');
    return new ClaudeError('api', `Claude 오류 (${e.status ?? '?'}): ${detailOf(e)}`);
  }
  return new ClaudeError('unknown', e?.message || String(e));
}

/** 키 확인 겸 쓸 수 있는 모델 목록 (지금 세대인 5.x만) */
export async function listClaudeModels(apiKey) {
  const { Anthropic, client } = await makeClient(apiKey);
  try {
    const out = [];
    for await (const m of client.models.list()) out.push({ id: m.id, name: m.display_name || m.id });
    return out.filter((m) => /^claude-(?:fable|mythos|opus|sonnet|haiku)-5/.test(m.id));
  } catch (e) {
    throw toClaudeError(Anthropic, e);
  }
}

const create = (client, params) => (FALLBACK_OK.test(params.model)
  ? client.beta.messages.create({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
  : client.messages.create(params));
const textOf = (res) => res.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();

/**
 * 대화형 질문. messages: [{ role: 'user' | 'assistant', content }] (첫 줄은 user)
 * → { text, truncated, model }
 */
export async function askClaude({ apiKey, model, system, messages }) {
  const { Anthropic, client } = await makeClient(apiKey);
  const params = {
    model: model || CLAUDE_DEFAULT_MODEL,
    max_tokens: 16000,
    system,
    messages,
    output_config: { effort: 'medium' }, // 공부 질문에 알맞은 깊이 (Opus 5.5의 기본값과 같음)
  };
  try {
    const res = await create(client, params);
    if (res.stop_reason === 'refusal') throw new ClaudeError('refusal', 'Claude가 이 질문에는 답하지 않았어요. 질문을 조금 바꿔서 다시 해 보세요.');
    const text = textOf(res);
    if (!text) throw new ClaudeError('empty', 'Claude 응답이 비어 있어요.');
    return { text, truncated: res.stop_reason === 'max_tokens', model: res.model || params.model };
  } catch (e) {
    throw toClaudeError(Anthropic, e);
  }
}

/**
 * 정해진 모양(JSON 스키마)으로 답 받기 — 서술형 AI 채점에 사용.
 * content: 보낼 내용 블록(그림·글), schema: 모든 object에 additionalProperties: false
 * → { json, model }
 */
export async function askClaudeJSON({ apiKey, model, system, content, schema }) {
  const { Anthropic, client } = await makeClient(apiKey);
  const params = {
    model: model || CLAUDE_DEFAULT_MODEL,
    max_tokens: 16000,
    system,
    messages: [{ role: 'user', content }],
    output_config: { effort: 'medium', format: { type: 'json_schema', schema } },
  };
  try {
    const res = await create(client, params);
    if (res.stop_reason === 'refusal') throw new ClaudeError('refusal', 'Claude가 이 요청에는 답하지 않았어요.');
    if (res.stop_reason === 'max_tokens') throw new ClaudeError('truncated', 'Claude 응답이 길어서 잘렸어요. 다시 해 주세요.');
    const text = textOf(res).replace(/^```(?:json)?\s*|\s*```$/g, '');
    let json;
    try { json = JSON.parse(text); } catch { throw new ClaudeError('parse', 'Claude 응답을 해석하지 못했어요. 다시 해 주세요.'); }
    return { json, model: res.model || params.model };
  } catch (e) {
    throw toClaudeError(Anthropic, e);
  }
}

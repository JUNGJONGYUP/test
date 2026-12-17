// 문제집 파일 → AI(Gemini 또는 Claude)로 문제·정답·해설·그림 추출
import { openPdf, renderPage, pageTextItems, itemsToText } from './pdfutil.js';
import { generateJSON, GeminiError } from './gemini.js';
import { askClaudeJSON, claudeImageSize } from './claude.js';
import { findColumnSplit, cropColumn, enhancedCopy } from './layout.js';
import { canvasToBlob, blobToBase64, uid, clampInt, decodeText, loadScript, normalizeImage, cropCanvas, normText, sleepAbortable } from './util.js';
import { cleanProblem, normalizeAnswer } from './model.js';

const MAMMOTH = 'https://cdn.jsdelivr.net/npm/mammoth@1.8.0/mammoth.browser.min.js';

// ---------------------------------------------------------------- 프롬프트
const COMMON_FIELDS = `
- number: 인쇄된 문제 번호 그대로("1", "12", "3-2" 등). 번호가 없으면 "".
- section: 문제가 속한 과목·단원·회차·파트 이름(머리말이나 제목에서 확인되면). 모르면 "".
- type: 선택지가 있으면 "mcq", O/X 판단이면 "ox", 단어·숫자 같은 짧은 답이면 "short", 서술·논술형이면 "essay".
- passage: 여러 문제가 함께 쓰는 지문·자료·조건("[1~3] 다음 글을 읽고…" 등). 해당하는 문제마다 같은 내용을 넣는다. 없으면 "".
- question: 문제 번호를 뺀 문제 본문 전체. 문제 안의 <보기> 상자(ㄱ, ㄴ, ㄷ…)도 포함한다. 원문을 고치거나 요약하지 않는다.
- choices: 선택지 내용 배열. ①②, 1), (1), 가. 같은 번호 표시는 빼고 내용만. 객관식이 아니면 [].
- multi: "모두 고르시오"처럼 여러 개를 골라야 하면 true, 아니면 false.
- answer: 이 입력 안에 정답이 실제로 보일 때만 채운다. 객관식은 정답 선택지 번호(1부터)를 "3"처럼, 여러 개면 "2,4". OX는 "O" 또는 "X". 단답형은 정답 텍스트(인정되는 답이 여러 개면 " | "로 구분). 서술형은 모범답안. 보이지 않으면 반드시 "" — 직접 풀어서 추측하지 않는다.
- explanation: 이 입력에 있는 해설을 그대로. 없으면 "".`;

const KEY_RULES = `
## answerKey — 문제 본문 없이 정답이나 해설만 모아 둔 부분의 항목
빠른 정답표, "정답 및 해설" 같은 부분의 각 문제 항목: section, number, answer, explanation (형식은 위와 같음).
해설 부분에서 문제를 다시 인용하더라도 problems에 중복해서 넣지 말고 answerKey에만 넣는다.`;

// 그림 영역 좌표: Gemini는 0~1000 정규화 좌표에 익숙하고, Claude는 픽셀 좌표가 더 정확함
const FIG_BOX = {
  gemini: 'box([ymin, xmin, ymax, xmax], 그 이미지 기준 0~1000 정규화 좌표)',
  claude: 'box([x0, y0, x1, y1] — 그 이미지의 픽셀 좌표. 왼쪽 위가 (0, 0)이고, 이미지마다 가로×세로 크기(px)를 이미지 앞 줄에 적어 둠)',
};

const pageSystem = (provider) => `너는 시험 문제집을 앱에서 풀 수 있게 디지털화하는 도우미다.
입력은 문제집의 연속된 페이지 이미지(#1, #2, …)이고, 페이지에 따라 그 페이지의 'PDF 글자 정보'가 참고용으로 함께 온다.
지정된 JSON 형식으로만 답한다.

## problems — 추출 대상 이미지에서 '시작하는' 모든 문제 (빠짐없이, 나온 순서대로)
${COMMON_FIELDS}
- choices 보충: 선택지가 그림이라 글자가 없으면 "그림 ①"처럼 적고, 선택지 그림 전체를 figures로 지정한다.
- img: 문제가 시작되는 이미지 번호(#).
- figures: 문제를 푸는 데 필요한 그림·그래프·도표·사진·복잡한 표의 영역 목록. 각 항목은 img(이미지 번호)와 ${FIG_BOX[provider] || FIG_BOX.gemini}. 문제 글과 선택지 글은 빼고 그림 부분만 넉넉히 감싼다. 글자로 옮길 수 있는 간단한 표는 figures 대신 question에 마크다운 표로 쓴다. 없으면 [].
${KEY_RULES}

## 규칙
- 수식은 LaTeX($...$), 표는 마크다운 표, 밑줄·굵게 같은 강조는 **굵게**로 쓴다.
- "참고용"이라고 표시된 이미지에서 새로 시작하는 문제와 정답표 항목은 넣지 않는다(다음 작업에서 처리함). 단, 대상 이미지에서 시작해 참고용 이미지로 이어지는 문제는 이어지는 내용까지 완성한다.
- 첫 이미지 맨 위에 번호 없이 이어지는 내용(이전 페이지 문제의 연속)은 무시한다.
- 2단 편집 쪽은 '왼쪽 단'과 '오른쪽 단' 이미지로 나뉘어 온다. 읽는 순서는 이미지 번호 순서(왼쪽 단 위→아래, 오른쪽 단 위→아래, 다음 쪽)이다. 앞 이미지 아래쪽에서 끊긴 문제·지문이 다음 이미지 맨 위로 이어지면 하나의 문제로 합친다.
- 스캔본이라 기울거나 흐릴 수 있다. 글자를 하나하나 최대한 정확히 옮기고, 정말 알아볼 수 없는 부분만 [?]로 표시한다. 그럴듯하게 지어내지 않는다.
- 문제 번호를 차례대로 확인하며 하나도 빠뜨리지 않는다.
- PDF 글자 정보는 글자를 정확히 옮기기 위한 참고일 뿐이고, 내용과 순서는 이미지를 기준으로 한다.
- 문제가 없으면 빈 배열. 보이지 않는 내용은 지어내지 않는다.`;

const TEXT_SYSTEM = `너는 시험 문제집을 앱에서 풀 수 있게 구조화하는 도우미다.
입력은 Word·텍스트 파일에서 뽑은 문제집 텍스트이고, 원래 그림이 있던 자리는 [그림 N]으로 표시돼 있다.
지정된 JSON 형식으로만 답한다.

## problems — 추출 대상 텍스트에서 '시작하는' 모든 문제 (빠짐없이, 나온 순서대로)
${COMMON_FIELDS}
- figures: 그 문제에 속한 [그림 N]의 번호 N 목록(정수). 없으면 [].
${KEY_RULES}

## 규칙
- 수식은 LaTeX($...$), 표는 마크다운 표로 쓴다.
- "참고용" 부분에서 새로 시작하는 문제와 정답표 항목은 넣지 않는다. 단, 대상 텍스트에서 시작해 참고용 부분으로 이어지는 문제는 이어지는 내용까지 완성한다.
- 대상 텍스트 맨 앞에 번호 없이 이어지는 내용(이전 문제의 연속)은 무시한다.
- 문제가 없으면 빈 배열. 없는 내용은 지어내지 않는다.`;

function problemSchema(mode, provider) {
  const props = {
    number: { type: 'string' },
    section: { type: 'string' },
    type: { type: 'string', enum: ['mcq', 'ox', 'short', 'essay'] },
    passage: { type: 'string' },
    question: { type: 'string' },
    choices: { type: 'array', items: { type: 'string' } },
    multi: { type: 'boolean' },
    answer: { type: 'string' },
    explanation: { type: 'string' },
  };
  if (mode === 'page') {
    props.img = { type: 'integer', description: '문제가 시작되는 이미지 번호' };
    props.figures = {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          img: { type: 'integer' },
          box: {
            type: 'array',
            items: { type: 'integer' },
            description: provider === 'claude' ? '[x0, y0, x1, y1], 그 이미지의 픽셀 좌표' : '[ymin, xmin, ymax, xmax], 0~1000',
          },
        },
        required: ['img', 'box'],
      },
    };
  } else {
    props.figures = { type: 'array', items: { type: 'integer' }, description: '[그림 N]의 N' };
  }
  return { type: 'object', properties: props, required: Object.keys(props) };
}

const KEY_SCHEMA = {
  type: 'object',
  properties: {
    section: { type: 'string' },
    number: { type: 'string' },
    answer: { type: 'string' },
    explanation: { type: 'string' },
  },
  required: ['section', 'number', 'answer', 'explanation'],
};

const schemaFor = (mode, provider) => {
  const schema = {
    type: 'object',
    properties: {
      problems: { type: 'array', items: problemSchema(mode, provider) },
      answerKey: { type: 'array', items: KEY_SCHEMA },
    },
    required: ['problems', 'answerKey'],
  };
  return provider === 'claude' ? closed(schema) : schema;
};

/** Claude의 정해진 모양(JSON 스키마) 답변은 모든 object에 additionalProperties: false가 필요 */
function closed(s) {
  if (Array.isArray(s)) return s.map(closed);
  if (!s || typeof s !== 'object') return s;
  const o = {};
  for (const [k, v] of Object.entries(s)) {
    o[k] = k === 'properties' ? Object.fromEntries(Object.entries(v).map(([name, sub]) => [name, closed(sub)])) : closed(v);
  }
  if (o.type === 'object') o.additionalProperties = false;
  return o;
}

// ---------------------------------------------------------------- 파일 준비
/** 선택한 파일(들)을 읽어서 추출 준비 */
export async function prepareSource(files) {
  files = Array.from(files || []);
  if (!files.length) throw new Error('파일을 골라 주세요.');
  const ext = (f) => (f.name.split('.').pop() || '').toLowerCase();
  if (files.length > 1) {
    if (files.every((f) => f.type.startsWith('image/'))) {
      files.sort((a, b) => a.name.localeCompare(b.name, 'ko', { numeric: true }));
      return { kind: 'images', name: files[0].name, files, pageCount: files.length };
    }
    throw new Error('여러 파일은 사진(이미지)일 때만 한 번에 올릴 수 있어요. 다른 형식은 하나씩 올려 주세요.');
  }
  const file = files[0];
  const e = ext(file);
  if (e === 'pdf' || file.type === 'application/pdf') {
    const pdf = await openPdf(await file.arrayBuffer());
    return { kind: 'pdf', name: file.name, file, pdf, pageCount: pdf.numPages };
  }
  if (file.type.startsWith('image/')) return { kind: 'images', name: file.name, files: [file], pageCount: 1 };
  if (e === 'json') {
    let data;
    try { data = JSON.parse(decodeText(await file.arrayBuffer())); } catch { throw new Error('JSON 파일 형식이 올바르지 않아요.'); }
    return { kind: 'json', name: file.name, data };
  }
  if (e === 'docx') return prepareDocx(file);
  if (['txt', 'md', 'markdown', 'text', 'csv'].includes(e) || file.type.startsWith('text/')) {
    const text = decodeText(await file.arrayBuffer());
    return { kind: 'text', name: file.name, file, text, images: [], length: text.length };
  }
  if (e === 'hwp' || e === 'hwpx') throw new Error('한글(HWP) 파일은 AI가 바로 읽지 못해요. 한글에서 [파일 → PDF로 저장하기]로 PDF를 만든 뒤 올려 주세요.');
  if (e === 'doc') throw new Error('예전 Word(.doc) 파일은 Word에서 .docx나 PDF로 다시 저장한 뒤 올려 주세요.');
  throw new Error('지원하지 않는 형식이에요. PDF, Word(DOCX), 텍스트, 사진, JSON을 올릴 수 있어요.');
}

async function prepareDocx(file) {
  if (!window.mammoth) await loadScript(MAMMOTH);
  const images = [];
  const result = await window.mammoth.convertToHtml(
    { arrayBuffer: await file.arrayBuffer() },
    {
      convertImage: window.mammoth.images.imgElement(async (image) => {
        const b64 = await image.read('base64');
        const n = images.length + 1;
        images.push({ n, contentType: image.contentType, dataUrl: `data:${image.contentType};base64,${b64}` });
        return { src: '', alt: `그림 ${n}` };
      }),
    },
  );
  const text = htmlToText(result.value);
  return { kind: 'text', name: file.name, file, text, images, length: text.length };
}

/** mammoth HTML → 줄 단위 텍스트 ([그림 N], 번호 목록, 표 유지) */
function htmlToText(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const lines = [];
  const inline = (el) => {
    let s = '';
    el.childNodes.forEach((n) => {
      if (n.nodeType === 3) s += n.textContent;
      else if (n.nodeName === 'IMG') s += ` [${n.getAttribute('alt') || '그림'}] `;
      else if (n.nodeName === 'BR') s += '\n';
      else if (!/^(UL|OL|TABLE)$/.test(n.nodeName)) s += inline(n);
    });
    return s;
  };
  const block = (children, depth = 0) => {
    for (const n of children) {
      const tag = n.nodeName;
      if (tag === 'TABLE') {
        for (const tr of n.querySelectorAll('tr')) {
          lines.push('| ' + [...tr.children].map((td) => inline(td).replace(/\s+/g, ' ').trim()).join(' | ') + ' |');
        }
        lines.push('');
      } else if (tag === 'OL' || tag === 'UL') {
        let i = 0;
        for (const li of n.children) {
          i += 1;
          lines.push('  '.repeat(depth) + (tag === 'OL' ? `${i}. ` : '- ') + inline(li).trim());
          const subs = [...li.children].filter((c) => c.nodeName === 'OL' || c.nodeName === 'UL');
          if (subs.length) block(subs, depth + 1);
        }
      } else {
        lines.push(inline(n).trim());
      }
    }
  };
  block([...doc.body.children]);
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// ---------------------------------------------------------------- 실행
/**
 * 추출 실행. 중간에 멈추거나 한도에 걸려도 그때까지의 결과를 돌려줌(result.fatal에 오류)
 * opts: { source, setId, fileIds(쪽 → 파일 id), range:[from,to], chunkSize, sendText, provider('gemini'|'claude'), key, model, fallbackModel, autoFallback, signal, onLog, onProgress }
 */
export async function runExtraction(opts) {
  const ctx = {
    ...opts,
    result: { problems: [], figures: [], answerKey: [], done: [], failed: [], notes: [], usage: { in: 0, out: 0 }, fatal: null, model: opts.model, provider: opts.provider || 'gemini' },
  };
  try {
    if (opts.source.kind === 'text') await runText(ctx);
    else await runPages(ctx);
  } catch (e) {
    ctx.result.fatal = e;
  }
  ctx.result.model = ctx.model;
  ctx.result.problems = dedupe(ctx.result.problems);
  ctx.result.answerKey = dedupeKeys(ctx.result.answerKey);
  return ctx.result;
}

function log(ctx, msg, level = '') { ctx.onLog?.(msg, level); }

async function askAI(ctx, system, parts, schema, { hiRes = false } = {}) {
  if (ctx.provider === 'claude') return askClaudeParts(ctx, system, parts, schema);
  for (;;) {
    try {
      const r = await generateJSON({
        key: ctx.key, model: ctx.model, system, parts, schema, signal: ctx.signal, hiRes,
        onWait: (ms, e) => log(ctx, `⏳ ${e.kind === 'quota-minute' ? '분당 한도' : '일시 오류'} — ${Math.round(ms / 1000)}초 기다렸다 다시 시도`, 'warn'),
      });
      ctx.result.usage.in += r.usage.promptTokenCount || 0;
      ctx.result.usage.out += (r.usage.candidatesTokenCount || 0) + (r.usage.thoughtsTokenCount || 0);
      return r.json;
    } catch (e) {
      if (e.kind === 'quota-day' && ctx.autoFallback && ctx.fallbackModel && ctx.model !== ctx.fallbackModel) {
        log(ctx, `⚠️ ${ctx.model} 오늘 한도 소진 → ${ctx.fallbackModel}(으)로 바꿔서 계속`, 'warn');
        ctx.model = ctx.fallbackModel;
        continue;
      }
      throw e;
    }
  }
}

const CLAUDE_WAIT = new Set(['rate', 'server', 'network']);

/** Claude로 보내기: Gemini 모양의 조각({text} / {inlineData})을 Claude 내용 블록으로 바꿔서 */
async function askClaudeParts(ctx, system, parts, schema) {
  const content = parts.map((p) => (p.inlineData
    ? { type: 'image', source: { type: 'base64', media_type: p.inlineData.mimeType, data: p.inlineData.data } }
    : { type: 'text', text: p.text }));
  const addUsage = (u = {}) => {
    ctx.result.usage.in += (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
    ctx.result.usage.out += u.output_tokens || 0;
  };
  for (let attempt = 0; ; attempt++) {
    if (ctx.signal?.aborted) throw new GeminiError('aborted', '중지했어요.');
    try {
      // 글자를 옮기는 일이라 깊게 생각할 필요는 적음(effort low) → 빠르고 비용도 덜 듦
      const r = await askClaudeJSON({
        apiKey: ctx.key, model: ctx.model, system, content, schema,
        effort: 'low', maxTokens: 20000, signal: ctx.signal, retries: 1,
      });
      addUsage(r.usage);
      return r.json;
    } catch (e) {
      addUsage(e.usage); // 잘리거나 거절된 응답도 요금은 나감
      if (e.kind === 'aborted' || ctx.signal?.aborted) throw new GeminiError('aborted', '중지했어요.');
      if (CLAUDE_WAIT.has(e.kind) && attempt < 4) {
        const wait = Math.min(60000, 10000 * 2 ** attempt);
        log(ctx, `⏳ ${e.kind === 'rate' ? '요청 한도' : '일시 오류'} — ${Math.round(wait / 1000)}초 기다렸다 다시 시도`, 'warn');
        try { await sleepAbortable(wait, ctx.signal); } catch { throw new GeminiError('aborted', '중지했어요.'); }
        continue;
      }
      throw e;
    }
  }
}

const SPLITTABLE = new Set(['truncated', 'recitation', 'parse', 'timeout', 'blocked', 'empty', 'refusal']);
// 계속해도 소용없는 오류: 멈추고 읽은 데까지 저장 → 나중에 [이어서 읽기]
const FATAL = new Set(['aborted', 'quota-day', 'auth', 'notfound', 'bad-request', 'billing', 'rate', 'network']);

// ---------- PDF·사진 ----------
async function runPages(ctx) {
  const [from, to] = ctx.range;
  const size = Math.max(1, ctx.chunkSize || 4);
  const groups = [];
  for (let p = from; p <= to; p += size) groups.push([p, Math.min(to, p + size - 1)]);
  ctx.cache = new Map();
  ctx.getPage = (p) => {
    if (!ctx.cache.has(p)) ctx.cache.set(p, preparePage(ctx, p));
    return ctx.cache.get(p);
  };
  for (let i = 0; i < groups.length; i++) {
    if (ctx.signal?.aborted) throw new GeminiError('aborted', '중지했어요.');
    const [a, b] = groups[i];
    ctx.onProgress?.(i, groups.length, `${a}${a === b ? '' : `–${b}`}쪽 읽는 중`);
    await pageGroup(ctx, a, b);
    for (const [k, entryP] of [...ctx.cache]) { // 메모리 정리 (다음 묶음 첫 쪽은 남김)
      if (k > b) continue;
      ctx.cache.delete(k);
      entryP.then((en) => en.parts.forEach((im) => { im.canvas.width = im.canvas.height = 0; })).catch(() => {});
    }
    ctx.onProgress?.(i + 1, groups.length, '');
  }
}

async function pageGroup(ctx, a, b) {
  const { source } = ctx;
  const pages = [];
  for (let p = a; p <= b; p++) pages.push(p);
  const look = b < source.pageCount ? b + 1 : null; // 문제가 다음 쪽으로 이어질 때를 위한 참고용 쪽
  const imgs = [];
  for (const p of pages) {
    const entry = await ctx.getPage(p);
    noteLayout(ctx, entry);
    imgs.push(...entry.parts);
  }
  const targetCount = imgs.length;
  if (look) imgs.push({ ...(await ctx.getPage(look)).parts[0], look: true }); // 다음 쪽은 첫 단만 참고용으로

  const claude = ctx.provider === 'claude';
  const parts = [];
  imgs.forEach((im, i) => {
    parts.push({ text: `▶ 이미지 #${i + 1} — 원본 ${im.page}쪽${im.side ? ` ${im.side}` : ''}${claude ? ` (${im.w}×${im.h}px)` : ''}${im.look ? ' [참고용: 여기서 새로 시작하는 문제·정답은 넣지 말 것]' : ''}` });
    parts.push({ inlineData: { mimeType: 'image/jpeg', data: im.b64 } });
    if (ctx.sendText && im.text && im.text.length > 20) {
      parts.push({ text: `[이미지 #${i + 1}의 PDF 글자 정보 — 글자 확인용 참고, 줄 순서는 뒤섞였을 수 있음]\n${im.text.slice(0, 6000)}` });
    }
  });
  parts.push({ text: `추출 대상은 이미지 #1~#${targetCount}${look ? `이고, #${targetCount + 1}은 참고용` : ''}이에요. 문제와 정답·해설을 JSON으로 추출하세요.` });

  const label = `${a}${a === b ? '' : `–${b}`}쪽`;
  let json;
  try {
    json = await askAI(ctx, pageSystem(ctx.provider), parts, schemaFor('page', ctx.provider), { hiRes: true });
  } catch (e) {
    if (FATAL.has(e.kind)) throw e;
    if (SPLITTABLE.has(e.kind) && b > a) {
      const mid = a + Math.floor((b - a) / 2);
      log(ctx, `↪ ${label}: ${e.message} → 나눠서 다시 시도`, 'warn');
      await pageGroup(ctx, a, mid);
      await pageGroup(ctx, mid + 1, b);
      return;
    }
    ctx.result.failed.push(`${a}-${b}`);
    ctx.result.notes.push(`${label}: ${e.message}`);
    log(ctx, `⚠️ ${label} 실패: ${e.message}`, 'err');
    return;
  }

  const raws = Array.isArray(json?.problems) ? json.problems : [];
  let count = 0;
  let figCount = 0;
  for (const raw of raws) {
    const img = clampInt(raw.img, 1, imgs.length, 1);
    if (img > targetCount) continue; // 참고용 쪽에서 시작하는 문제는 다음 묶음에서
    const p = cleanProblem(raw);
    p.id = uid('p');
    p.page = imgs[img - 1]?.page ?? a;
    p.fileId = ctx.fileIds?.(p.page) || null;
    for (const f of Array.isArray(raw.figures) ? raw.figures : []) {
      const im = imgs[clampInt(f?.img, 1, imgs.length, img) - 1];
      const fig = cropBox(im, claude ? pixelBox(im, f?.box) : f?.box);
      if (!fig) continue;
      fig.setId = ctx.setId;
      fig.fileId = ctx.fileIds?.(im.page) || null;
      ctx.result.figures.push(fig);
      p.figureIds.push(fig.id);
      figCount++;
    }
    ctx.result.problems.push(p);
    count++;
  }
  const keys = (Array.isArray(json?.answerKey) ? json.answerKey : []).map(cleanKey).filter((k) => k.number && (k.answer || k.explanation));
  ctx.result.answerKey.push(...keys);
  ctx.result.done.push(`${a}-${b}`);
  log(ctx, `✓ ${label}: 문제 ${count}개${figCount ? ` · 그림 ${figCount}개` : ''}${keys.length ? ` · 정답/해설 ${keys.length}개` : ''}`);
}

/** Claude가 준 픽셀 좌표 [x0, y0, x1, y1](보낸 이미지 기준) → 0~1000 [ymin, xmin, ymax, xmax] */
function pixelBox(im, box) {
  if (!im?.w || !im?.h || !Array.isArray(box) || box.length !== 4) return null;
  const [x0, y0, x1, y1] = box.map(Number);
  if (![x0, y0, x1, y1].every(Number.isFinite)) return null;
  const nx = (x) => (Math.min(im.w, Math.max(0, x)) / im.w) * 1000;
  const ny = (y) => (Math.min(im.h, Math.max(0, y)) / im.h) * 1000;
  return [ny(y0), nx(x0), ny(y1), nx(x1)];
}

/** 0~1000 좌표 상자로 페이지 이미지에서 그림 잘라내기 */
function cropBox(im, box) {
  if (!im?.canvas || !Array.isArray(box) || box.length !== 4) return null;
  let [y0, x0, y1, x1] = box.map(Number);
  if (![y0, x0, y1, x1].every(Number.isFinite)) return null;
  if (y0 > y1) [y0, y1] = [y1, y0];
  if (x0 > x1) [x0, x1] = [x1, x0];
  if (y1 - y0 < 15 || x1 - x0 < 15) return null; // 너무 작은 상자는 무시
  const pad = 12;
  y0 = Math.max(0, y0 - pad); x0 = Math.max(0, x0 - pad);
  y1 = Math.min(1000, y1 + pad); x1 = Math.min(1000, x1 + pad);
  const { dataUrl, w, h } = cropCanvas(im.canvas, x0 / 1000, y0 / 1000, x1 / 1000, y1 / 1000);
  const [rx0, rx1] = im.xRange || [0, 1]; // 단 이미지 좌표 → 쪽 전체 좌표 (나중에 '다시 자르기'에서 씀)
  const toPage = (x) => Math.round((rx0 + (x / 1000) * (rx1 - rx0)) * 1000);
  return { id: uid('f'), dataUrl, w, h, page: im.page, box: [Math.round(y0), toPage(x0), Math.round(y1), toPage(x1)], auto: true };
}

/** 쪽 하나를 AI에 보낼 이미지로 준비. 2단이면 왼쪽·오른쪽 단 두 장, 스캔본이면 글자를 선명하게 */
async function preparePage(ctx, p) {
  const { source } = ctx;
  let canvas;
  let items = [];
  if (source.kind === 'pdf') {
    canvas = await renderPage(source.pdf, p, 2400);
    items = await pageTextItems(source.pdf, p).catch(() => []);
  } else {
    canvas = (await normalizeImage(source.files[p - 1], 2400)).canvas;
  }
  const scanned = items.reduce((n, it) => n + it.str.trim().length, 0) < 20;
  let split = null;
  if (ctx.columns === 'two') split = findColumnSplit(canvas, { force: true });
  else if (ctx.columns !== 'one') split = findColumnSplit(canvas);
  // 자르는 곳은 단 사이 여백의 오른쪽 끝이라, 왼쪽 이미지는 조금만, 오른쪽 이미지는 여백을 넉넉히 포함
  const ranges = split ? [[0, Math.min(1, split + 0.004)], [Math.max(0, split - 0.015), 1]] : [[0, 1]];
  const parts = [];
  for (let k = 0; k < ranges.length; k++) {
    const [x0, x1] = ranges[k];
    const col = ranges.length > 1 ? cropColumn(canvas, x0, x1) : canvas;
    const forAi = scanned && ctx.enhance !== false ? enhancedCopy(col) : col;
    const img = ctx.provider === 'claude' ? await claudeJpeg(forAi, ctx.model) : { b64: await jpegBase64(forAi), w: forAi.width, h: forAi.height };
    if (forAi !== col && col !== canvas) col.width = col.height = 0;
    parts.push({
      page: p,
      side: ranges.length > 1 ? (k === 0 ? '왼쪽 단' : '오른쪽 단') : '',
      canvas: forAi, // 스캔본은 배경이 하얗게 보정된 이미지에서 그림을 잘라냄
      xRange: [x0, x1],
      text: ctx.sendText && items.length ? itemsToText(items, x0, x1) : '',
      b64: img.b64,
      w: img.w, // AI에게 보낸 이미지 크기 (Claude는 이 크기 기준 픽셀 좌표로 그림 위치를 알려 줌)
      h: img.h,
    });
  }
  if (ranges.length > 1) canvas.width = canvas.height = 0;
  return { page: p, parts, scanned, split };
}

const jpegBase64 = async (canvas) => blobToBase64(await canvasToBlob(canvas, 'image/jpeg', 0.9));

/** Claude가 실제로 보는 크기로 줄여서 보냄 → 서버에서 다시 줄이지 않으니 돌려받은 픽셀 좌표가 그대로 맞음 */
async function claudeJpeg(canvas, model) {
  const [w, h] = claudeImageSize(canvas.width, canvas.height, model);
  if (w === canvas.width && h === canvas.height) return { b64: await jpegBase64(canvas), w, h };
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(canvas, 0, 0, w, h);
  const b64 = await jpegBase64(c);
  c.width = c.height = 0;
  return { b64, w, h };
}

function noteLayout(ctx, entry) {
  if (entry.scanned && ctx.enhance !== false && !ctx.notedScan) {
    ctx.notedScan = true;
    log(ctx, '🔎 스캔본으로 보여서 글자를 선명하게 보정해서 보내요');
  }
  if (entry.split && !ctx.notedSplit) {
    ctx.notedSplit = true;
    log(ctx, '↔ 2단 편집이라 왼쪽·오른쪽 단을 나눠 크게 보내요');
  }
}

/** 몇 쪽만 미리 보고 스캔본인지, 2단 편집인지 추정 (가져오기 화면의 추천 설정용) */
export async function analyzeSource(source) {
  if (source.kind !== 'pdf' && source.kind !== 'images') return null;
  const n = source.pageCount;
  const sample = [...new Set([Math.min(n, 2), Math.ceil(n / 2), Math.max(1, n - 1)])].filter((p) => p >= 1 && p <= n).slice(0, 3);
  let textPages = 0;
  let splitPages = 0;
  for (const p of sample) {
    let canvas;
    let items = [];
    if (source.kind === 'pdf') {
      canvas = await renderPage(source.pdf, p, 1200);
      items = await pageTextItems(source.pdf, p).catch(() => []);
    } else {
      canvas = (await normalizeImage(source.files[p - 1], 1200)).canvas;
    }
    if (items.reduce((s, it) => s + it.str.trim().length, 0) >= 20) textPages++;
    if (findColumnSplit(canvas) != null) splitPages++;
    canvas.width = canvas.height = 0;
  }
  return { scanned: textPages === 0, twoColumn: splitPages > 0 && splitPages * 2 >= sample.length };
}

// ---------- 텍스트·Word ----------
function isProblemStart(line) {
  return /^\s*(?:\d{1,3}\s*[.)]|\[\s*\d|문제\s*\d|문항\s*\d|Q\s*\d)/.test(line);
}

function chunkText(text, size = 8000) {
  const chunks = [];
  let cur = '';
  for (const line of String(text).split('\n')) {
    if ((cur.length > size * 0.8 && isProblemStart(line)) || cur.length + line.length > size * 1.2) {
      if (cur.trim()) chunks.push(cur);
      cur = '';
    }
    cur += line + '\n';
  }
  if (cur.trim()) chunks.push(cur);
  return chunks;
}

async function runText(ctx) {
  const chunks = chunkText(ctx.source.text);
  if (!chunks.length) throw new Error('파일에서 글자를 찾지 못했어요.');
  for (let i = 0; i < chunks.length; i++) {
    if (ctx.signal?.aborted) throw new GeminiError('aborted', '중지했어요.');
    ctx.onProgress?.(i, chunks.length, `텍스트 ${i + 1}/${chunks.length} 읽는 중`);
    await textChunk(ctx, chunks[i], chunks[i + 1]?.slice(0, 1500) || '', `${i + 1}/${chunks.length}`);
    ctx.onProgress?.(i + 1, chunks.length, '');
  }
}

async function textChunk(ctx, text, lookahead, label) {
  const parts = [{ text: `[추출 대상 텍스트]\n${text}` }];
  if (lookahead) parts.push({ text: `[참고용: 다음 부분의 시작 — 여기서 새로 시작하는 문제·정답은 넣지 말 것]\n${lookahead}` });
  parts.push({ text: '추출 대상 텍스트에서 문제와 정답·해설을 JSON으로 추출하세요.' });
  let json;
  try {
    json = await askAI(ctx, TEXT_SYSTEM, parts, schemaFor('text', ctx.provider));
  } catch (e) {
    if (FATAL.has(e.kind)) throw e;
    if (SPLITTABLE.has(e.kind) && text.length > 1500) {
      log(ctx, `↪ 텍스트 ${label}: ${e.message} → 나눠서 다시 시도`, 'warn');
      const lines = text.split('\n');
      const half = Math.floor(lines.length / 2);
      let cut = half;
      for (let k = half; k < lines.length; k++) if (isProblemStart(lines[k])) { cut = k; break; }
      const first = lines.slice(0, cut).join('\n');
      const second = lines.slice(cut).join('\n');
      await textChunk(ctx, first, second.slice(0, 1500), label + 'a');
      await textChunk(ctx, second, lookahead, label + 'b');
      return;
    }
    ctx.result.failed.push(`텍스트 ${label}`);
    ctx.result.notes.push(`텍스트 ${label}: ${e.message}`);
    log(ctx, `⚠️ 텍스트 ${label} 실패: ${e.message}`, 'err');
    return;
  }
  const raws = Array.isArray(json?.problems) ? json.problems : [];
  for (const raw of raws) {
    const p = cleanProblem(raw);
    p.id = uid('p');
    p.page = null;
    p.fileId = ctx.fileIds?.(1) || null;
    for (const n of Array.isArray(raw.figures) ? raw.figures : []) {
      const img = ctx.source.images?.[clampInt(n, 1, 9999, 0) - 1];
      if (!img || !/^data:image\/(png|jpe?g|gif|webp|bmp)/i.test(img.dataUrl)) continue;
      const fig = await toFigure(img.dataUrl);
      if (!fig) continue;
      fig.setId = ctx.setId;
      ctx.result.figures.push(fig);
      p.figureIds.push(fig.id);
    }
    ctx.result.problems.push(p);
  }
  const keys = (Array.isArray(json?.answerKey) ? json.answerKey : []).map(cleanKey).filter((k) => k.number && (k.answer || k.explanation));
  ctx.result.answerKey.push(...keys);
  ctx.result.done.push(`텍스트 ${label}`);
  log(ctx, `✓ 텍스트 ${label}: 문제 ${raws.length}개${keys.length ? ` · 정답/해설 ${keys.length}개` : ''}`);
}

export async function toFigure(dataUrl) {
  try {
    const blob = await (await fetch(dataUrl)).blob();
    const r = await normalizeImage(blob, 1400, 0.86);
    return { id: uid('f'), dataUrl: r.canvas.toDataURL('image/jpeg', 0.86), w: r.w, h: r.h };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- 정리·정답 연결
function cleanKey(k) {
  return {
    section: String(k?.section ?? '').trim(),
    number: String(k?.number ?? '').trim(),
    answer: String(k?.answer ?? '').trim(),
    explanation: String(k?.explanation ?? '').trim(),
  };
}

function dedupeKeys(keys) {
  const seen = new Set();
  return keys.filter((k) => {
    const id = JSON.stringify([k.section, k.number, k.answer, k.explanation]);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/** 묶음 경계에서 같은 문제가 두 번 나온 경우 하나로 합치기 */
function dedupe(problems) {
  const out = [];
  for (const p of problems) {
    const prev = out[out.length - 1];
    if (prev && prev.number && prev.number === p.number && prev.section === p.section
      && normText(prev.question).slice(0, 40) === normText(p.question).slice(0, 40)) {
      for (const k of ['passage', 'answer', 'explanation']) if (!prev[k] && p[k]) prev[k] = p[k];
      if (prev.choices.length < p.choices.length) prev.choices = p.choices;
      prev.figureIds.push(...p.figureIds);
      continue;
    }
    out.push(p);
  }
  return out;
}

const nn = (s) => String(s ?? '').normalize('NFKC').toLowerCase().replace(/^(문제|문항|no\.?|q)\s*/i, '').replace(/번$/, '').replace(/[^0-9a-z가-힣-]/g, '');
const ss = (s) => {
  const t = String(s ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  const d = t.match(/\d+/g);
  return d ? d.join('.') : t;
};

/**
 * 정답표(answerKey)를 문제 번호로 연결.
 * '정답만 있는 표'와 '해설 모음'을 따로 맞추고, 번호가 단원마다 다시 시작하면 단원 이름 → 나온 순서로 맞춤.
 * 이미 정답·해설이 있는 칸은 덮어쓰지 않음.
 */
export function mergeAnswerKey(problems, keys) {
  let answers = 0;
  let explanations = 0;
  if (!keys?.length) return { answers, explanations };
  const byNum = new Map();
  for (const p of problems) {
    const n = nn(p.number);
    if (!n) continue;
    if (!byNum.has(n)) byNum.set(n, []);
    byNum.get(n).push(p);
  }
  const layers = [keys.filter((k) => k.answer && !k.explanation), keys.filter((k) => k.explanation)];
  for (const layer of layers) {
    const keyByNum = new Map();
    for (const k of layer) {
      const n = nn(k.number);
      if (!n) continue;
      if (!keyByNum.has(n)) keyByNum.set(n, []);
      keyByNum.get(n).push(k);
    }
    for (const [n, ks] of keyByNum) {
      const ps = byNum.get(n) || [];
      if (!ps.length) continue;
      const free = new Set(ps);
      const restK = [];
      const pairs = [];
      for (const k of ks) {
        const s = ss(k.section);
        const p = s ? ps.find((x) => free.has(x) && ss(x.section) === s) : null;
        if (p) { pairs.push([p, k]); free.delete(p); } else restK.push(k);
      }
      const restP = ps.filter((x) => free.has(x));
      restK.forEach((k, i) => { if (restP[i]) pairs.push([restP[i], k]); });
      for (const [p, k] of pairs) {
        if (!p.answer && k.answer) {
          const a = normalizeAnswer(p.type, k.answer);
          if (a) { p.answer = a; answers++; }
        }
        if (!p.explanation && k.explanation) { p.explanation = k.explanation; explanations++; }
      }
    }
  }
  return { answers, explanations };
}

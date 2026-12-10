// 문제·해설 텍스트 표시: 마크다운(표·코드) + 수식(LaTeX) + 안전한 HTML
import { esc, addStylesheet } from './util.js';

const MARKED = 'https://cdn.jsdelivr.net/npm/marked@12.0.2/lib/marked.esm.js';
const PURIFY = 'https://cdn.jsdelivr.net/npm/dompurify@3.1.6/dist/purify.es.mjs';
const KATEX = 'https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.mjs';
const KATEX_CSS = 'https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css';

let markedP, purifyP, katexP;
const loadMarked = () => (markedP ??= import(MARKED).then((m) => {
  m.marked.setOptions({ gfm: true, breaks: true });
  // "1~3번, 5~7번"처럼 쓰는 물결표(~)를 취소선·코드 블록으로 바꾸지 않고 글자 그대로 보여 줌
  m.marked.use({
    tokenizer: {
      del() { return undefined; },
      fences(src) {
        const tilde = /^ {0,3}~~~/.test(src);
        const closed = /^ {0,3}~~~+[ \t]*[\w+#.-]*[ \t]*\n[\s\S]*?(?:^|\n) {0,3}~~~+[ \t]*(?:\n|$)/.test(src);
        return tilde && !closed ? undefined : false; // false = 원래 방식대로
      },
    },
  });
  return m.marked;
}));
// 수식 안의 범위 표시 $1~3$: LaTeX에서 ~는 빈칸이라 사라지므로 물결표로 바꿈
const fixTilde = (tex) => tex.replace(/([\d%℃°])\s*~\s*(?=-?\d)/g, '$1\\sim ');
const loadPurify = () => (purifyP ??= import(PURIFY).then((m) => m.default));
const loadKatex = () => (katexP ??= (addStylesheet(KATEX_CSS), import(KATEX).then((m) => m.default)));

// $$…$$, \[…\], \(…\), $…$ (단일 $는 앞뒤가 공백이 아닐 때만)
const MATH_RE = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$(?!\s)((?:\\\$|[^$\n])+?)(?<!\s)\$/g;

async function toHtml(text, inline) {
  const src0 = String(text ?? '');
  if (!src0.trim()) return '';
  let marked, purify;
  try {
    [marked, purify] = await Promise.all([loadMarked(), loadPurify()]);
  } catch {
    // 오프라인 등으로 라이브러리를 못 불러오면 글자 그대로
    return esc(src0).replace(/\n/g, '<br>');
  }
  const maths = [];
  const src = src0.replace(MATH_RE, (m, a, b, c, d) => {
    maths.push({ tex: a ?? b ?? c ?? d, display: a != null || b != null });
    return `%%MATH${maths.length - 1}%%`;
  });
  let html = inline ? marked.parseInline(src) : marked.parse(src);
  html = purify.sanitize(html);
  if (maths.length) {
    let katex = null;
    try { katex = await loadKatex(); } catch { /* 수식 라이브러리 없음 */ }
    html = html.replace(/%%MATH(\d+)%%/g, (_, i) => {
      const { tex, display } = maths[+i];
      if (!katex) return esc(display ? `$$${tex}$$` : `$${tex}$`);
      try {
        return katex.renderToString(fixTilde(tex), { displayMode: display, throwOnError: false, output: 'html' });
      } catch {
        return esc(tex);
      }
    });
  }
  return html;
}

export const md = (text) => toHtml(text, false);
export const mdInline = (text) => toHtml(text, true);

// ---------- 해설·모범답안 항목 나누기 ----------
// "(1)…(2)…", "①…②…", "1)…2)…", "1. … 2. …", "가. … 나. …", "ㄱ. … ㄴ. …", "첫째, … 둘째, …"처럼
// 한 줄에 이어 붙은 항목을 한 줄씩 나눠 보여 줌. 저장된 글은 그대로 두고 보여 줄 때만 바꿈.
const KOR = '가나다라마바사아자차카타파하';
const JAMO = 'ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ';
const ORDINALS = ['첫째', '둘째', '셋째', '넷째', '다섯째', '여섯째', '일곱째', '여덟째', '아홉째', '열째'];
const cp = (m, base) => m[0].codePointAt(0) - base + 1;
// [묶음 이름, 찾는 식, 몇 번째 항목인지]
const MARKS = [
  ['paren', /(?<![A-Za-z0-9_])[(（]\s*(\d{1,2})\s*[)）]/g, (m) => +m[1]],
  ['pnum', /[⑴-⒇]/g, (m) => cp(m, 0x2474)],
  ['circ', /[①-⑳]/g, (m) => cp(m, 0x2460)],
  ['circ-b', /[❶-❿]/g, (m) => cp(m, 0x2776)],
  ['circ-s', /[➀-➉]/g, (m) => cp(m, 0x2780)],
  ['circ-sb', /[➊-➓]/g, (m) => cp(m, 0x278a)],
  ['num)', /(?<![\w(（.\-/])(\d{1,2})\)/g, (m) => +m[1]],
  ['num.', /(?<![\w.\-/])(\d{1,2})\.(?=\s)/g, (m) => +m[1]],
  ['kor.', /(?<![가-힣A-Za-z0-9(（])([가-하])[.)](?=\s)/g, (m) => KOR.indexOf(m[1]) + 1],
  ['kor()', /[(（]([가-하])[)）]/g, (m) => KOR.indexOf(m[1]) + 1],
  ['jamo.', /(?<![가-힣A-Za-z0-9ㄱ-ㅎ(（])([ㄱ-ㅎ])[.)]/g, (m) => JAMO.indexOf(m[1]) + 1],
  ['jamo()', /[(（]([ㄱ-ㅎ])[)）]/g, (m) => JAMO.indexOf(m[1]) + 1],
  ['circ-jamo', /[㉠-㉭]/g, (m) => cp(m, 0x3260)],
  ['circ-kor', /[㉮-㉻]/g, (m) => cp(m, 0x326e)],
  ['roman', /[Ⅰ-Ⅻ]/g, (m) => cp(m, 0x2160)],
  ['ordinal', /(첫째|둘째|셋째|넷째|다섯째|여섯째|일곱째|여덟째|아홉째|열째)(?=\s*[,，:])/g, (m) => ORDINALS.indexOf(m[1]) + 1],
];
// 해설 속 소제목: [오답 피하기], 【참고】, <보충>, ※ … 도 새 줄에서 시작
const RE_HEAD = /[[【<〈]\s*(?:오답\s*(?:피하기|풀이|분석|정리)?|정답\s*(?:풀이|해설|분석)?|해설|풀이|참고|보충|TIP|Tip|팁|주의|핵심|개념|요점|정리|함정|암기|비교|더\s*알아보기)\s*[\]】>〉]|※/g;
// 지우면 안 되는 부분(수식·코드·링크·HTML 태그)은 잠시 다른 글자로 바꿔 둠
const RE_KEEP = /`[^`\n]*`|\$\$[^\n]*?\$\$|\\\[[^\n]*?\\\]|\\\([^\n]*?\\\)|\$(?!\s)(?:\\\$|[^$\n])+?(?<!\s)\$|!?\[[^\]\n]*\]\([^)\n]*\)|<\/?[A-Za-z][^>\n]*>/g;
const HAS_TEXT = /[\p{L}\p{N}-]/u;
// 번호 바로 뒤에 붙은 조사("③이다", "①은", "②번", "①~③") → 그 번호를 가리키는 말. "3)이상현상"의 '이상'은 조사가 아님
const PARTICLES = ['이므로', '이지만', '에서는', '에서도', '이라서', '이라고', '이라는', '이어서', '이며', '이고', '이다', '이나', '이면', '이라',
  '에서', '에게', '에는', '에도', '으로', '로는', '부터', '까지', '처럼', '보다', '과는', '와는',
  '은', '는', '이', '가', '을', '를', '과', '와', '의', '에', '도', '만', '로', '및'];
const PARTICLE = new RegExp(`^(?:[,，、~∼\\-]|번|(?:${PARTICLES.join('|')})(?![가-힣]))`);
const BOUNDARY = /(?:^|[.!?。:;)\]】」』>"'”’…])$/;

function stepsInLine(line) {
  const keep = [];
  const s = line.replace(RE_KEEP, (m) => { keep.push(m); return String.fromCharCode(0xe000 + keep.length - 1); });
  const cuts = new Set();
  for (const [, re, value] of MARKS) {
    re.lastIndex = 0;
    const found = [];
    let m;
    while ((m = re.exec(s))) {
      const n = value(m);
      if (n > 0) found.push({ start: m.index, end: m.index + m[0].length, n });
    }
    if (found.length < 2) continue;
    // 1, 2, 3 …처럼 이어지는 번호끼리 묶음
    const runs = [];
    for (const mk of found) {
      const run = runs.findLast((r) => r[r.length - 1].n + 1 === mk.n);
      if (run) run.push(mk); else runs.push([mk]);
    }
    for (const run of runs) {
      if (run.length < 2) continue;
      // "①, ②, ③"처럼 사이에 내용이 없으면 항목이 아님
      const pieces = run.map((mk, i) => s.slice(mk.end, i + 1 < run.length ? run[i + 1].start : s.length));
      if (!pieces.every((t) => HAS_TEXT.test(t))) continue;
      for (const mk of run) {
        const before = s.slice(0, mk.start).trimEnd();
        if (!before || /^\s*(?:[-*+•▪·>]+|#{1,6})$/.test(before)) continue; // 이미 줄(목록 항목) 맨 앞
        // "정답은 ③이다"처럼 문장 중간에서 번호를 가리키는 말은 그대로 둠
        if (PARTICLE.test(s.slice(mk.end)) && !BOUNDARY.test(before)) continue;
        cuts.add(mk.start);
      }
    }
  }
  RE_HEAD.lastIndex = 0;
  let h;
  while ((h = RE_HEAD.exec(s))) if (s.slice(0, h.index).trim()) cuts.add(h.index);
  if (!cuts.size) return [line];
  const at = [0, ...[...cuts].sort((a, b) => a - b), s.length];
  const restore = (t) => t.replace(/[-]/g, (c) => keep[c.charCodeAt(0) - 0xe000] ?? c);
  return at.slice(0, -1)
    .map((a, i) => s.slice(a, at[i + 1]).trimEnd())
    .filter((t) => t.trim())
    .map((t, i) => (i ? t.trimStart() : t))
    // 줄 맨 앞의 "1." "1)"이 마크다운 번호 목록으로 바뀌지 않게
    .map((t) => restore(t.replace(/^(\s*\d{1,2})([.)])(\s)/, '$1\\$2$3')));
}

/** 해설·모범답안을 보여 주기 전에 항목마다 줄을 바꿈 */
export function breakSteps(text) {
  const src = String(text ?? '');
  if (!src.trim()) return src;
  let fence = false;
  const out = [];
  for (const line of src.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; out.push(line); continue; }
    if (fence || /^\s*\|/.test(line) || /^( {4}|\t)/.test(line)) { out.push(line); continue; } // 코드·표는 그대로
    out.push(...stepsInLine(line));
  }
  return out.join('\n');
}

/** el에 마크다운 렌더링 */
export async function renderInto(el, text, inline = false) {
  if (!el) return;
  el.innerHTML = await toHtml(text, inline);
}

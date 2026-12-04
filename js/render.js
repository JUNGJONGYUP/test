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

/** el에 마크다운 렌더링 */
export async function renderInto(el, text, inline = false) {
  if (!el) return;
  el.innerHTML = await toHtml(text, inline);
}

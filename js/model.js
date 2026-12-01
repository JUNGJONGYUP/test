// 문제 데이터 정리·채점 규칙
import { parseNums, parseOX, splitAccepted, normText, circled, plain } from './util.js';

export const TYPES = { mcq: '객관식', ox: 'OX', short: '단답형', essay: '서술형' };

// 선택지 앞의 번호 표시(①, (1), 1. , 가. …) 제거. "3.14" 같은 내용은 건드리지 않도록 공백을 요구함
// "①, ②"·"①과 ③"처럼 다른 보기를 가리키는 내용은 번호 표시가 아니므로 남김
const CHOICE_PREFIX = /^\s*(?:[①-⑳](?!\s*[,，、과와및~～\-])\s*|\(\s*\d{1,2}\s*\)\s*|\d{1,2}[.)]\s+|[가-하][.)]\s+|\([가-하]\)\s*)/;

export function normalizeAnswer(type, ans) {
  const a = String(ans ?? '').trim();
  if (type === 'mcq') return parseNums(a).join(',');
  if (type === 'ox') return parseOX(a);
  return a;
}

/** 어떤 출처(AI·JSON·편집)에서 온 문제든 같은 모양으로 정리 */
export function cleanProblem(r = {}) {
  const type = ['mcq', 'ox', 'short', 'essay'].includes(r.type)
    ? r.type
    : (Array.isArray(r.choices) && r.choices.length ? 'mcq' : 'short');
  const choices = type === 'mcq' && Array.isArray(r.choices)
    ? r.choices.map((c) => String(c ?? '').replace(CHOICE_PREFIX, '').trim()).filter((c, i, arr) => c || i < arr.length - 1)
    : [];
  // 보기 내용 없이 번호만 고르는 문제(보기가 사진 속에 있음)의 보기 수
  const choiceN = type === 'mcq' && !choices.length && +r.choiceN >= 2 && +r.choiceN <= 10 ? Math.round(+r.choiceN) : 0;
  return {
    ...(choiceN ? { choiceN } : {}),
    number: String(r.number ?? '').trim(),
    section: String(r.section ?? '').trim(),
    type,
    passage: String(r.passage ?? '').trim(),
    question: String(r.question ?? '').trim(),
    choices,
    multi: !!r.multi,
    answer: normalizeAnswer(type, r.answer),
    explanation: String(r.explanation ?? '').trim(),
    figureIds: Array.isArray(r.figureIds) ? r.figureIds.slice() : [],
    page: Number.isFinite(+r.page) && +r.page > 0 ? Math.round(+r.page) : null,
    fileId: r.fileId || null,
  };
}

export function choiceCount(p) {
  return p.choices?.length || Math.max(p.choiceN >= 2 ? p.choiceN : 5, ...parseNums(p.answer));
}

/** 화면에 보여 줄 정답 표기 */
export function answerLabel(p) {
  if (!p?.answer) return '';
  if (p.type === 'mcq') return parseNums(p.answer).map(circled).join(', ');
  if (p.type === 'ox') return parseOX(p.answer);
  if (p.type === 'short') return splitAccepted(p.answer).join(' / ');
  return p.answer;
}

/**
 * 채점 결과: 'correct' | 'wrong' | 'unknown'(정답 미등록) | 'self'(서술형 자기채점)
 * selected: 객관식 번호 배열 또는 ['O'] / ['X'], input: 단답형 입력
 */
export function grade(p, { selected = [], input = '' } = {}) {
  if (p.type === 'mcq') {
    const ans = parseNums(p.answer);
    if (!ans.length) return 'unknown';
    const sel = [...selected].map(Number).sort((a, b) => a - b);
    if (p.multi) return sel.length === ans.length && sel.every((v, i) => v === ans[i]) ? 'correct' : 'wrong';
    return sel.length === 1 && ans.includes(sel[0]) ? 'correct' : 'wrong'; // 복수 정답 인정 문제는 하나만 맞혀도 정답
  }
  if (p.type === 'ox') {
    const ans = parseOX(p.answer);
    if (!ans) return 'unknown';
    return selected[0] === ans ? 'correct' : 'wrong';
  }
  if (p.type === 'short') {
    const accepted = splitAccepted(p.answer);
    if (!accepted.length) return 'unknown';
    const v = normText(input);
    return v && accepted.some((a) => normText(a) === v) ? 'correct' : 'wrong';
  }
  return 'self';
}

/** 검토가 필요한 점 */
export function issuesOf(p) {
  const out = [];
  if (!p.question?.trim() && !p.passage?.trim() && !p.figureIds?.length) out.push('문제 내용 없음');
  if (!p.answer) out.push('정답 없음');
  if (p.type === 'mcq' && (p.choices?.length || 0) < 2 && !(p.choiceN >= 2)) out.push('보기 확인');
  if ([p.question, p.passage, ...(p.choices || [])].some((t) => String(t || '').includes('[?]'))) out.push('읽기 불확실');
  if (!p.figureIds?.length && [p.question, p.passage].some((t) => FIG_NEEDED.test(String(t || '')))) out.push('그림 필요');
  return out;
}

// 바로 등록 형식에서 "(그림 있음)" 또는 Word의 [그림 N] 자리 표시
const FIG_NEEDED = /\(\s*그림\s*있음\s*\)|\[\s*그림\s*\d*\s*\]/;

export function snippet(p, n = 70) {
  return plain(p.question || p.passage || (p.figureIds?.length ? '(그림 문제)' : ''), n) || '(내용 없음)';
}

export function numLabel(p) {
  return p.number ? `${p.number}번` : '';
}

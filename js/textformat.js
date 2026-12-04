// AI 없이 바로 등록하는 문제집 텍스트 형식
//
// @제목: 문제집 이름
// @단원: 단원 이름 (선택, 다음 @단원까지 적용)
// [지문 1~3]            ← 여러 문제가 같이 보는 지문 (번호 범위)
// 지문 내용
// [/지문]
// 1. 문제 내용
// ① 보기1
// ② 보기2
// 정답: ②
// 해설: 해설 내용
//
// 정답: 객관식 ③ · 여러 개 ②, ④ / OX는 O·X / 단답형은 답1 | 답2 / 서술형은 '유형: 서술형' + 모범답안
// 정답·해설만 따로: "1. 정답: ③" (+ 다음 줄 "해설: …") → 같은 번호 문제에 연결
// 채팅 AI가 덧붙이는 코드 블록 표시(```), 굵은 글씨(**), "@이어서:" 같은 줄은 알아서 건너뜀

const SYM = '①-⑳⑴-⒇❶-❿➀-➉➊-➓';
const FAMS = [[0x2460, 0x2473], [0x2474, 0x2487], [0x2776, 0x277f], [0x2780, 0x2789], [0x278a, 0x2793]];
const RE_MARK_G = new RegExp(`[${SYM}]|\\(\\s*\\d{1,2}\\s*\\)`, 'g');

function symNum(ch) {
  const c = ch.codePointAt(0);
  for (let f = 0; f < FAMS.length; f++) if (c >= FAMS[f][0] && c <= FAMS[f][1]) return { n: c - FAMS[f][0] + 1, fam: f };
  return null;
}
// ❶·➀·⑴ 같은 번호는 숫자로 (①은 채점할 때 알아서 숫자로 바뀜)
const oddSymToDigits = (a) => String(a || '').replace(/[❶-❿➀-➉➊-➓⑴-⒇]/g, (ch) => String(symNum(ch).n));

const B = '(?:\\*\\*|__)?'; // 채팅 AI가 붙이는 굵은 글씨 표시
const LABEL = '(정답|모범\\s*답안|답|해설|풀이|설명|유형|복수\\s*선택|단원|과목)';
const RE_FIELD = new RegExp(
  `^\\s*(?:[-*>•▶►■□●◆◇]\\s*)?${B}\\s*(?:[\\[【]\\s*${LABEL}\\s*[\\]】]\\s*${B}\\s*[:：]?|${LABEL}\\s*${B}\\s*[:：])\\s*${B}\\s*(.*)$`,
);
const RE_FIELD_SPACE = new RegExp(`^\\s*${B}\\s*정답\\s*${B}\\s+([${SYM}OXox○◯×✕].*)$`); // "정답 ③"
const FIELD_KEY = { 정답: 'answer', 모범답안: 'answer', 답: 'answer', 해설: 'exp', 풀이: 'exp', 설명: 'exp', 유형: 'type', 복수선택: 'multi', 단원: 'section', 과목: 'section' };

const RE_PROB_A = /^\s*(?:#{1,6}\s*)?(?:\*\*|__)?\s*(?:문제|문항|Q)?\s*(\d{1,3}(?:-\d{1,3})?)\s*([.)．])(?:\*\*|__)?(?:\s+|(?=[^\d.,\s)])|$)(.*)$/i;
const RE_PROB_B = /^\s*(?:#{1,6}\s*)?(?:\*\*|__)?\s*(?:문제|문항)?\s*(\d{1,3}(?:-\d{1,3})?)\s*번\s*[.)．:]?(?:\*\*|__)?(?:\s+|$)(.*)$/;
const RE_CHOICE = new RegExp(`^\\s*(?:[-*•]\\s+)?(?:\\*\\*|__)?(?:[${SYM}]|\\(\\s*\\d{1,2}\\s*\\))`);
const RE_BARE_ANSWER = new RegExp(`^\\s*[${SYM}](?:\\s*[,，、]\\s*[${SYM}])*\\s*$`);
const RE_META = /^\s*@\s*([가-힣A-Za-z]+)\s*[:：]\s*(.*)$/;
const RE_PASSAGE_OPEN = /^\s*[[【]\s*지문(?:\s*(\d{1,3})\s*(?:번)?\s*[~\-–～]\s*(\d{1,3})\s*(?:번)?)?\s*[\]】]\s*$/;
const RE_PASSAGE_CLOSE = /^\s*[[【]\s*\/\s*지문\s*[\]】]\s*$/;
const RE_PASSAGE_END = /^\s*[[【]\s*지문\s*끝\s*[\]】]\s*$/;
const RE_RANGE_HEAD = /^\s*[[【]\s*(\d{1,3})\s*(?:번)?\s*[~\-–～]\s*(\d{1,3})\s*(?:번)?\s*[\]】]\s*(.*)$/; // "[3~4] 다음 글을 읽고…"
const RE_CODE_OPEN = /^\s*[[【]\s*코드\s*[\]】]\s*$/;
const RE_CODE_CLOSE = /^\s*[[【]\s*\/\s*코드\s*[\]】]\s*$/;
const RE_HEADING = /^\s*#{1,3}\s+(\S.*)$/;
const RE_FIG_MARK = /\[\s*그림\s*(\d{1,3})\s*\]/g; // Word 파일 속 그림 자리
// 범위 없는 지문이 다음 문제에도 이어지는지 볼 때 쓰는 말
const RE_REFER = /위\s*글|윗\s*글|지문|위의|위\s*(?:자료|표|그림|대화|시|작품|내용|사례|상황)|다음\s*글|밑줄|[㉠-㉭]|\([가-하]\)|빈칸|글쓴이|화자|필자/;

// 코드 블록 표시. "~~~ 하는 것"처럼 글이 이어지는 물결표 줄은 코드 블록이 아님
const isFence = (s) => /^\s*(?:```|~~~+\s*[\w+#.-]*\s*$)/.test(s);
const normNum = (s) => String(s).replace(/(^|-)0+(?=\d)/g, '$1');
const cleanBold = (s) => {
  let t = String(s || '');
  if ((t.match(/\*\*/g) || []).length % 2) t = t.replace(/\*\*\s*$/, '').replace(/^\s*\*\*/, '');
  return t;
};

function fieldOf(line) {
  let m = RE_FIELD.exec(line);
  if (m) return { key: FIELD_KEY[(m[1] || m[2]).replace(/\s+/g, '')], val: m[3] };
  m = RE_FIELD_SPACE.exec(line);
  if (m) return { key: 'answer', val: m[1] };
  return null;
}

/** 문제 번호 줄: "1. 문제", "1) 문제", "1번 문제", "Q1. 문제" → { num, rest, paren: "1)" 꼴인지, heading } */
function matchProblem(line) {
  let m = RE_PROB_A.exec(line);
  if (m) return { num: normNum(m[1]), paren: m[2] === ')', rest: cleanBold(m[3] || ''), heading: /^\s*#/.test(line) };
  m = RE_PROB_B.exec(line);
  if (m) return { num: normNum(m[1]), paren: false, rest: cleanBold(m[2] || ''), heading: /^\s*#/.test(line) };
  return null;
}
const RE_TEXT_LANG = /^(text|txt|plain|plaintext|markdown|md)$/;

/** 문제 줄 자체가 정답·해설인 경우: "1. 정답: ③", "1. ③", "1. 해설: …" */
function inlineField(rest) {
  const f = fieldOf(rest);
  if (f && (f.key === 'answer' || f.key === 'exp')) return f;
  if (RE_BARE_ANSWER.test(rest)) return { key: 'answer', val: rest.trim() };
  return null;
}

/** 줄 안의 보기 번호를 나눔: "① 가 ② 나 ③ 다" → 3개. 번호가 이어지지 않거나 빈 보기가 생기면 null */
function splitMarks(line, { from = 0, minCount = 1, mustStartAtOne = false } = {}) {
  const marks = [];
  RE_MARK_G.lastIndex = 0;
  let m;
  while ((m = RE_MARK_G.exec(line))) {
    if (m.index < from) continue;
    const s = symNum(m[0]);
    marks.push({ at: m.index, end: m.index + m[0].length, fam: s ? s.fam : 'p', n: s ? s.n : +m[0].replace(/\D/g, '') });
  }
  if (!marks.length) return null;
  const startIdx = mustStartAtOne ? marks.findIndex((x) => x.n === 1) : 0;
  if (startIdx < 0) return null;
  const seq = [marks[startIdx]];
  for (const mk of marks.slice(startIdx + 1)) {
    const last = seq[seq.length - 1];
    if (mk.fam === seq[0].fam && mk.n === last.n + 1) seq.push(mk);
  }
  if (seq.length < minCount) return null;
  const out = seq.map((s, i) => {
    const stop = i + 1 < seq.length ? seq[i + 1].at : line.length;
    return { fam: s.fam, n: s.n, text: line.slice(s.end, stop).trim(), raw: line.slice(s.at, stop).trim() };
  });
  if (out.length > 1 && out.some((c) => !/[^\s,.·、，]/.test(c.text))) return null;
  return { head: line.slice(0, seq[0].at), choices: out };
}

function typeOf(v) {
  const s = String(v || '').replace(/\s+/g, '');
  if (/객관|선택|사지|오지|선다/.test(s)) return 'mcq';
  if (/ox|o\/x|참거짓|진위|○×/i.test(s)) return 'ox';
  if (/서술|논술|약술/.test(s)) return 'essay';
  if (/단답|주관|빈칸|완성/.test(s)) return 'short';
  return '';
}

const RE_CHOICE_ANS = new RegExp(`^\\s*((?:[${SYM}]|\\(\\s*\\d{1,2}\\s*\\)|\\d{1,2})(?:\\s*(?:[,，、/·]|및|와|과)?\\s*(?:[${SYM}]|\\(\\s*\\d{1,2}\\s*\\)|\\d{1,2}))*)\\s*번?\\s*(.*)$`);
const RE_SYM_START = new RegExp(`^\\s*[${SYM}(]`);
/** "③", "2, 4", "②, ④", "3번", "③ (ㄱ, ㄷ)" → { head: 정답 번호, rest: 뒤에 붙은 말 }. "3개"·"2023년" 같은 답은 null */
function choiceAnswerOf(a) {
  const m = RE_CHOICE_ANS.exec(String(a || ''));
  if (!m) return null;
  const rest = m[2].trim();
  if (!rest) return { head: m[1].trim(), rest: '' };
  if (RE_SYM_START.test(m[1]) && /^[\s(（[\-–—:：,·]|^[ㄱ-ㅎ]/.test(m[2])) return { head: m[1].trim(), rest };
  return null;
}
const RE_OX_ANS = /^\s*([OXox○◯×✕]|참|거짓|맞음|틀림|맞다|틀리다|true|false)(?=\s|$|[(（\-–—:：,.])\s*([\s\S]*)$/i;
const isLetterAnswer = (a) => /^\s*([A-Ea-e]|[가나다라마])(\s*[,，、]\s*([A-Ea-e]|[가나다라마]))*\s*$/.test(a || '');
const LETTERS = 'abcde';
const HANGUL = '가나다라마';
const letterToNum = (a) => String(a).replace(/[A-Ea-e]|[가나다라마]/g, (ch) => String((LETTERS.indexOf(ch.toLowerCase()) + 1) || (HANGUL.indexOf(ch) + 1)));

/** 문제 끝에 "1) 가 / 2) 나" 또는 "A. 가 / B. 나" 꼴로 적힌 보기를 보기 칸으로 옮김 */
function liftListChoices(p) {
  const lines = p.question.split('\n');
  let j = lines.length;
  while (j > 0 && !lines[j - 1].trim()) j--;
  const items = [];
  let k = j;
  const RE_ITEM = /^\s*(?:(\d{1,2})\s*[.)]|\(\s*(\d{1,2})\s*\)|([A-Ea-e])\s*[.)]|\(\s*([A-Ea-e])\s*\)|([가나다라마])\s*[.)])\s*(.*)$/;
  while (k > 0) {
    const m = RE_ITEM.exec(lines[k - 1]);
    if (!m || !m[6].trim()) break;
    const label = m[1] || m[2] || m[3] || m[4] || m[5];
    const kind = /\d/.test(label) ? 'n' : /[a-e]/i.test(label) ? 'l' : 'h';
    const n = kind === 'n' ? +label : kind === 'l' ? LETTERS.indexOf(label.toLowerCase()) + 1 : HANGUL.indexOf(label) + 1;
    items.unshift({ kind, n, text: m[6].trim() });
    k--;
  }
  if (items.length < 2) return false;
  if (!items.every((it, i) => it.kind === items[0].kind && it.n === i + 1)) return false;
  p.question = lines.slice(0, k).join('\n').trim();
  p.choices = items.map((it) => ({ fam: 'l', n: it.n, text: it.text, raw: it.text }));
  if (items[0].kind !== 'n') p.answer = letterToNum(p.answer);
  return true;
}

function tidy(s) {
  const ls = String(s || '').split('\n');
  const fences = [];
  ls.forEach((l, i) => { if (isFence(l)) fences.push(i); });
  // 짝이 안 맞는 마지막 ``` 은 채팅 AI의 코드 블록 끝 표시 → 그 뒤(잡담 포함)를 잘라 냄
  const kept = fences.length % 2 ? ls.slice(0, fences[fences.length - 1]) : ls;
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** 이 텍스트가 바로 등록 형식인지 (문제 번호 줄 + '정답:' 줄, 또는 @제목) */
export function looksLikeDirect(text) {
  let probs = 0;
  let answers = 0;
  let meta = false;
  for (const l of String(text || '').split(/\r?\n/)) {
    const pm = matchProblem(l);
    if (pm) {
      probs++;
      if (inlineField(pm.rest)) answers++;
      continue;
    }
    const f = fieldOf(l);
    if (f?.key === 'answer') answers++;
    else if (/^\s*@\s*제목\s*[:：]/.test(l)) meta = true;
  }
  return probs >= 1 && (answers >= 1 || meta) && (answers >= probs * 0.3 || meta);
}

/**
 * 바로 등록 형식 텍스트 → { title, source, problems, keys, warnings }
 * problems: { number, section, type, passage, question, choices[], multi, answer, explanation, figs[] }
 * keys: 문제 없이 정답·해설만 있는 항목 { section, number, answer, explanation }
 * number는 글에 적힌(문제지) 번호로, 정답을 연결할 때만 씀. 안내 문구의 번호는 startNo부터 나오는 순서대로 셈
 */
export function parseDirectText(text, { startNo = 1 } = {}) {
  const lines = String(text || '').replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n');
  const L = lines.length;
  let title = '';
  let source = '';
  let section = '';
  let passage = null; // { text, from, to, used }
  let pbuf = null; // 지문 모으는 중
  let cur = null;
  let mode = null; // 'q' | 'choice' | 'ans' | 'exp'
  let code = null; // { field, end: 'fence' | 'marker' }
  const items = [];
  const keys = [];
  const warnings = [];
  const stray = [];

  // "1." 꼴 문제 줄이 하나라도 있으면 "1)" 꼴 줄은 문제가 아니라 보기·목록으로 봄
  const dotStyle = lines.some((l) => { const pm = matchProblem(l); return pm && !pm.paren; });
  const probOf = (s) => { const pm = matchProblem(s); return pm && (!pm.paren || !dotStyle) ? pm : null; };

  let hasAnswers = false;
  for (const l of lines) {
    const pm = probOf(l);
    if ((pm && inlineField(pm.rest)?.key === 'answer') || (!pm && fieldOf(l)?.key === 'answer')) { hasAnswers = true; break; }
  }

  const nextIdx = (i) => {
    for (let k = i + 1; k < L; k++) if (lines[k].trim() && !isFence(lines[k])) return k;
    return -1;
  };
  const stops = (s) => !!(probOf(s) || RE_PASSAGE_OPEN.test(s) || RE_RANGE_HEAD.test(s) || RE_META.test(s));
  const structural = (s) => stops(s) || RE_HEADING.test(s);
  const answerAhead = (i) => {
    for (let k = i + 1; k < L; k++) {
      if (!probOf(lines[k]) && fieldOf(lines[k])?.key === 'answer') return true;
      if (stops(lines[k])) return false;
    }
    return false;
  };
  let wrapper = null; // 채팅 AI 결과 상자(```): 'open' 안 · 'closed' 닫힌 뒤(잡담 구간) · null 모름
  const choicesAhead = (i) => {
    for (let k = i + 1; k < L; k++) {
      if (RE_CHOICE.test(lines[k])) return true;
      if (stops(lines[k])) return false;
    }
    return false;
  };
  const seqNext = (a, b) => {
    const pa = String(a).split('-').map(Number);
    const pb = String(b).split('-').map(Number);
    if (pa.length !== pb.length) return false;
    if (pa.length === 1) return pb[0] === pa[0] + 1;
    return (pa[0] === pb[0] && pb[1] === pa[1] + 1) || (pb[0] === pa[0] + 1 && pb[1] === 1);
  };
  const startsProblem = (i, pm, prevBlank) => {
    if (inlineField(pm.rest)) return true;
    if (!cur) return pm.heading ? answerAhead(i) : true;
    if (!hasAnswers) return prevBlank || mode === 'choice';
    if (answerAhead(i)) return !(mode === 'q' && !cur.choices.length && !prevBlank); // 문제 본문 속 번호 목록은 제외
    if (mode === 'choice') return true;
    // 정답 줄이 빠진 문제: 번호가 이어지고, 빈 줄 뒤에서 시작하고, 보기가 따라올 때만
    return prevBlank && seqNext(cur.number, pm.num) && choicesAhead(i);
  };

  const fieldFor = (md) => (md === 'exp' ? 'explanation' : md === 'ans' ? 'answer' : 'question');
  const appendTo = (field, s) => {
    if (!cur || !field) return;
    cur[field] = cur[field] ? `${cur[field]}\n${s}` : s;
  };
  const closePassage = () => {
    const t = pbuf.text.trim();
    passage = t ? { text: t, from: pbuf.from, to: pbuf.to ?? pbuf.from, used: 0 } : null;
    pbuf = null;
  };
  const applyField = (f, raw) => {
    if (f.key === 'answer') {
      let v = String(f.val || '');
      let exp = '';
      const sp = /\s(?:해설|풀이)\s*[:：]\s*/.exec(v); // "정답: ③ 해설: …" 한 줄
      if (sp) { exp = v.slice(sp.index + sp[0].length); v = v.slice(0, sp.index); }
      v = cleanBold(v).trim();
      if (/^[_\s.·…\-]*$/.test(v)) v = ''; // "답: ____" 같은 빈칸 표시
      if (!cur.answer) { cur.answer = v; mode = 'ans'; } else { appendTo('explanation', raw.trim()); mode = 'exp'; }
      if (exp) { appendTo('explanation', exp); mode = 'exp'; }
    } else if (f.key === 'exp') {
      appendTo('explanation', f.val);
      mode = 'exp';
    } else if (f.key === 'type') cur.typeHint = typeOf(f.val);
    else if (f.key === 'multi') cur.multi = /^(예|네|yes|y|true|o|○|있음|맞음|복수)/i.test(String(f.val).trim());
    else if (f.key === 'section') cur.section = cleanBold(f.val).trim();
  };
  const startProblem = (pm, i) => {
    cur = { number: pm.num, section, typeHint: '', passage: '', loose: null, question: '', choices: [], multi: false, answer: '', explanation: '', line: i + 1 };
    mode = 'q';
    if (passage) {
      const n = parseInt(pm.num, 10);
      if (passage.from == null) cur.loose = passage;
      else if (n >= passage.from && n <= passage.to) { cur.passage = passage.text; passage.used++; } else if (n > passage.to) passage = null;
    }
    const inl = inlineField(pm.rest);
    if (inl) applyField(inl, pm.rest);
    else cur.question = pm.rest;
  };

  const finish = () => {
    if (!cur) return;
    const p = cur;
    cur = null;
    mode = null;
    code = null;
    p.question = tidy(p.question);
    p.explanation = tidy(p.explanation);
    p.answer = tidy(p.answer);

    // 보기 번호가 두 종류면((1)(2) 조건 + ①②③④ 보기) 마지막 묶음만 보기, 나머지는 문제 본문으로
    if (p.choices.length) {
      const fam = p.choices[p.choices.length - 1].fam;
      const back = p.choices.filter((c) => c.fam !== fam);
      if (back.length) {
        p.question = [p.question, ...back.map((c) => c.raw)].filter(Boolean).join('\n');
        p.choices = p.choices.filter((c) => c.fam === fam);
      }
    }
    // "1. 질문? ① 가 ② 나 ③ 다 ④ 라"처럼 한 줄에 다 있는 경우
    if (!p.choices.length && p.question) {
      const ls = p.question.split('\n');
      const sp = splitMarks(ls[ls.length - 1], { minCount: 3, mustStartAtOne: true });
      if (sp) {
        ls[ls.length - 1] = sp.head.trim();
        p.question = ls.join('\n').trim();
        p.choices = sp.choices;
      }
    }

    // 범위 없는 지문: 첫 문제, 그리고 지문을 가리키는 말이 있는 문제까지만
    if (p.loose) {
      if (!p.loose.used || RE_REFER.test(p.question)) { p.passage = p.loose.text; p.loose.used++; } else if (passage === p.loose) passage = null;
    }

    // Word 파일 속 그림 [그림 N]
    const figs = [];
    const takeFigs = (s) => String(s || '').replace(RE_FIG_MARK, (_, n) => { if (!figs.includes(+n)) figs.push(+n); return ''; }).replace(/[ \t]{2,}/g, ' ').trim();
    p.question = takeFigs(p.question);
    p.choices.forEach((c) => { c.text = takeFigs(c.text); });
    const passageFigs = [];
    String(p.passage).replace(RE_FIG_MARK, (_, n) => { passageFigs.push(+n); return ''; });
    passageFigs.forEach((n) => { if (!figs.includes(n)) figs.push(n); });
    p.passage = String(p.passage).replace(RE_FIG_MARK, '').trim();

    // 문제 없이 정답·해설만 있는 항목
    if (!p.question && !p.passage && !p.choices.length && !figs.length) {
      if (p.answer || p.explanation) keys.push({ section: p.section, number: p.number, answer: oddSymToDigits(p.answer), explanation: p.explanation });
      return;
    }

    p.answer = oddSymToDigits(p.answer);
    const moveBack = () => {
      if (!p.choices.length) return;
      p.question = [p.question, ...p.choices.map((c) => c.raw)].filter(Boolean).join('\n');
      p.choices = [];
    };
    const toExplanation = (s) => { if (String(s || '').trim()) p.explanation = [String(s).trim(), p.explanation].filter(Boolean).join('\n'); };
    let type = p.typeHint;
    if (type && type !== 'mcq') moveBack();
    const firstLine = p.answer.split('\n')[0].trim();
    const choiceLike = !!choiceAnswerOf(firstLine) || isLetterAnswer(firstLine);
    if (!type) {
      if (p.choices.length >= 2 && (!p.answer || choiceLike)) type = 'mcq';
      else {
        moveBack();
        if (p.answer && choiceLike && liftListChoices(p)) type = 'mcq';
        else if (RE_OX_ANS.test(firstLine)) type = 'ox';
        else if (/서술|논술|약술|설명하시오|논하시오/.test(p.question)
          || (!p.answer.includes('|') && (p.answer.length > 50 || p.answer.includes('\n')))) type = 'essay';
        else type = 'short';
      }
    } else if (type === 'mcq' && p.choices.length < 2) {
      liftListChoices(p);
    }
    if (type === 'ox') {
      const om = RE_OX_ANS.exec(p.answer);
      if (om) { p.answer = om[1]; toExplanation(om[2]); }
    }
    if (type === 'mcq') {
      // 객관식 정답은 번호만, 뒤에 붙은 말·다음 줄은 해설 앞으로
      const ls = p.answer.split('\n');
      const ca = choiceAnswerOf(ls[0]);
      let first = ls[0].trim();
      const more = ls.slice(1);
      if (ca) { first = ca.head; if (ca.rest) more.unshift(ca.rest); } else if (isLetterAnswer(first)) first = letterToNum(first);
      toExplanation(more.join('\n'));
      p.answer = first;
      if (!p.multi && /모두\s*(고르|골라|선택)|(\d|두|세|네)\s*개를?\s*(고르|골라|선택)/.test(p.question)) p.multi = true;
    }
    items.push({
      number: p.number,
      section: p.section,
      type,
      passage: p.passage,
      question: p.question,
      choices: p.choices.map((c) => c.text),
      multi: !!p.multi,
      answer: p.answer,
      explanation: p.explanation,
      figs,
    });
  };

  for (let i = 0; i < L; i++) {
    const raw = lines[i];
    const line = raw.replace(/\s+$/, '');
    const prevBlank = i === 0 || !lines[i - 1].trim();
    let m;

    // 코드 블록 안: 그대로 담음
    if (code) {
      const closing = code.end === 'marker' ? RE_CODE_CLOSE.test(line) : isFence(line);
      if (closing) {
        appendTo(code.field, code.end === 'marker' ? '```' : raw);
        code = null;
      } else if (code.field) appendTo(code.field, raw);
      continue;
    }
    // 지문 모으는 중
    if (pbuf) {
      if (RE_PASSAGE_CLOSE.test(line)) { closePassage(); continue; }
      const pm = probOf(line);
      const autoClose = (pm && (pbuf.from == null || +pm.num === pbuf.from) && (!hasAnswers || answerAhead(i)))
        || RE_META.test(line) || RE_PASSAGE_OPEN.test(line) || RE_RANGE_HEAD.test(line);
      if (!autoClose) {
        if (!isFence(line)) pbuf.text += `${raw}\n`;
        continue;
      }
      closePassage(); // 닫는 표시를 빠뜨린 경우 → 이 줄은 아래에서 처리
    }

    if (isFence(line)) {
      // 채팅 AI 결과 상자의 시작·끝 표시는 버리고, 언어 이름이 붙은 문제 속 코드(```c 등)만 살림
      const lang = (/^\s*(?:```|~~~)\s*([\w+#.-]*)/.exec(line)?.[1] || '').toLowerCase();
      const k = nextIdx(i);
      if (cur && lang && !RE_TEXT_LANG.test(lang) && k >= 0 && !structural(lines[k])) {
        code = { field: fieldFor(mode), end: 'fence' };
        appendTo(code.field, raw);
      } else {
        wrapper = wrapper === 'open' ? 'closed' : 'open';
      }
      continue;
    }
    // 결과 상자가 닫힌 뒤의 잡담("필요하면 이어서 써 드릴게요" 등)은 다음 문제 줄까지 건너뜀
    if (wrapper === 'closed') {
      if (!line.trim()) continue;
      if (!structural(line)) { stray.push({ n: i + 1, text: line.trim() }); continue; }
      wrapper = null;
    }
    if (RE_CODE_OPEN.test(line)) {
      code = { field: cur ? fieldFor(mode) : null, end: 'marker' };
      if (cur) appendTo(code.field, '```');
      continue;
    }
    if (RE_CODE_CLOSE.test(line)) continue;
    if ((m = RE_PASSAGE_OPEN.exec(line))) {
      finish();
      pbuf = { text: '', from: m[1] ? +m[1] : null, to: m[2] ? +m[2] : null };
      continue;
    }
    if ((m = RE_RANGE_HEAD.exec(line))) {
      finish();
      pbuf = { text: m[3] ? `${m[3]}\n` : '', from: +m[1], to: +m[2] };
      continue;
    }
    if (RE_PASSAGE_END.test(line)) { finish(); passage = null; continue; }
    if (RE_PASSAGE_CLOSE.test(line)) continue;
    if ((m = RE_META.exec(line))) {
      const key = m[1];
      const val = cleanBold(m[2]).trim();
      if (key === '제목') { if (!title) title = val; } else if (key === '단원' || key === '과목') { finish(); section = val; passage = null; } else if (key === '출처') { if (!source) source = val; }
      continue; // 그 밖의 @줄(@이어서 등)은 메모로 보고 무시
    }
    const pm = probOf(line);
    if (!cur && !title && !pm && (m = /^\s*#\s+(.+)$/.exec(line))) { title = cleanBold(m[1]).trim(); continue; }
    if (pm && startsProblem(i, pm, prevBlank)) {
      finish();
      startProblem(pm, i);
      continue;
    }
    if ((m = RE_HEADING.exec(line))) {
      const k = nextIdx(i);
      if (k >= 0 && stops(lines[k])) { finish(); section = cleanBold(m[1]).trim(); passage = null; continue; }
    }
    if (!cur) {
      if (line.trim()) stray.push({ n: i + 1, text: line.trim() });
      continue;
    }
    const f = pm ? null : fieldOf(line);
    if (f) { applyField(f, raw); continue; }
    if ((mode === 'q' || mode === 'choice') && RE_CHOICE.test(line)) {
      const sp = splitMarks(line);
      if (sp) {
        cur.choices.push(...sp.choices);
        mode = 'choice';
        continue;
      }
    }
    if (mode === 'q') appendTo('question', raw);
    else if (mode === 'choice') {
      const c = cur.choices[cur.choices.length - 1];
      if (line.trim()) { c.text += ` ${line.trim()}`; c.raw += `\n${raw}`; }
    } else if (mode === 'exp') appendTo('explanation', raw);
    else if (mode === 'ans') appendTo('answer', raw);
  }
  if (pbuf) closePassage();
  finish();

  // 같은 문제가 두 번 들어간 경우(나눠 받은 결과를 겹쳐 붙여넣기 등) 하나로
  const seen = new Map();
  const problems = [];
  let dup = 0;
  const qk = (s) => String(s || '').normalize('NFKC').replace(/\s+/g, '').toLowerCase().slice(0, 40);
  for (const p of items) {
    const k = `${p.section}#${p.number}#${qk(p.question)}`;
    const prev = p.number ? seen.get(k) : null;
    if (prev) {
      for (const f of ['passage', 'answer', 'explanation']) if (!prev[f] && p[f]) prev[f] = p[f];
      if (prev.choices.length < p.choices.length) prev.choices = p.choices;
      dup++;
      continue;
    }
    seen.set(k, p);
    problems.push(p);
  }

  // Word 자동 번호 때문에 번호가 모두 1로 나온 경우 → 순서대로 다시 매김
  if (problems.length >= 3 && problems.filter((p) => p.number === '1').length > problems.length / 2) {
    const bySec = new Map();
    for (const p of problems) {
      const n = (bySec.get(p.section) || 0) + 1;
      bySec.set(p.section, n);
      p.number = String(n);
    }
  }

  // 안내 문구의 번호는 나오는 순서 번호(화면에 보이는 번호와 같음)
  const numsOf = (test) => problems.map((p, i) => (test(p) ? startNo + i : 0)).filter(Boolean);
  const listNums = (nums) => `${nums.slice(0, 12).join(', ')}${nums.length > 12 ? ' …' : ''}번`;
  const noAnswer = numsOf((p) => !p.answer);
  if (noAnswer.length) warnings.unshift(`정답이 비어 있는 문제 ${noAnswer.length}개 (${listNums(noAnswer)}) — 등록한 뒤 편집에서 넣거나, 정답·해설만 따로 붙여넣어 연결할 수 있어요`);
  const empty = numsOf((p) => !p.question && !p.passage && !p.figs.length);
  if (empty.length) warnings.push(`문제 내용이 비어 있는 문제: ${listNums(empty)}`);
  const badAnswer = numsOf((p) => p.type === 'mcq' && p.choices.length
    && (p.answer.normalize('NFKC').match(/\d+/g) || []).some((n) => +n > p.choices.length));
  if (badAnswer.length) warnings.push(`정답 번호가 보기 수보다 큰 문제: ${listNums(badAnswer)} — 보기가 빠졌는지 확인해 주세요`);
  if (dup) warnings.push(`같은 문제가 두 번 들어 있어서 하나로 합쳤어요 (${dup}개)`);
  if (stray.length) {
    const ex = stray[0];
    warnings.push(`문제 밖에 있는 줄 ${stray.length}개는 건너뛰었어요 (예: ${ex.n}번째 줄 “${ex.text.slice(0, 28)}${ex.text.length > 28 ? '…' : ''}”)`);
  }
  return { title, source, problems, keys, warnings };
}

/** 채팅 AI(ChatGPT·Gemini·Claude 등)에게 문제집을 이 형식으로 옮겨 달라고 할 때 쓰는 명령어 */
export const AI_PROMPT = `첨부한 문제집의 문제를 아래 [형식] 그대로 옮겨 적어 주세요. 결과는 프로그램이 그대로 읽어서 문제로 등록하니 형식을 꼭 지켜 주세요.

[규칙]
1. 문제·보기·정답·해설을 원문 그대로 빠짐없이 옮기세요. 요약하거나 고쳐 쓰지 말고, "이하 생략"이나 "…"로 건너뛰지 마세요.
2. 2단으로 된 쪽은 왼쪽 단을 끝까지 읽은 다음 오른쪽 단을 읽으세요. 흐려서 읽을 수 없는 글자는 짐작하지 말고 [?]로 쓰세요.
3. 문제마다 "번호. 문제" → 보기(①②③④⑤, 한 줄에 하나씩) → "정답: " → "해설: " 순서로 쓰고, 문제 사이는 빈 줄로 띄우세요.
4. "정답:" 줄은 모든 문제에 꼭 넣으세요. 책 뒤쪽에 있는 정답·해설은 번호를 맞춰 각 문제 밑에 넣으세요. 책에서 정답을 찾을 수 없으면 직접 풀지 말고 "정답:" 뒤를 비워 두세요. 해설이 없으면 "해설:" 줄은 빼도 돼요.
5. 객관식 정답은 ③처럼, 정답이 여러 개면 ②, ④처럼 쓰세요. OX 문제는 O 또는 X로 쓰세요. 단답형은 정답만 쓰고, 인정되는 답이 여러 개면 " | "로 나누세요. 서술형은 "유형: 서술형" 줄을 넣고 "정답:"에 모범답안을 쓰세요.
6. 여러 문제가 함께 보는 지문은 [지문 3~4] 줄과 [/지문] 줄 사이에 넣어 그 문제들 바로 앞에 두세요.
7. 수식은 $x^2$처럼 LaTeX로, 표는 마크다운 표로 쓰세요. 프로그램 코드는 [코드] 줄과 [/코드] 줄 사이에 넣으세요. 그림이 있어야 풀 수 있는 문제는 문제 끝에 "(그림 있음)"이라고 쓰세요.
8. 맨 첫 줄에 "@제목: 문제집 이름"을 쓰고, 단원(과목)이 바뀌면 "@단원: 단원 이름" 줄을 넣으세요.
9. 인사말이나 설명 없이 결과 전체를 코드 블록 하나에 넣으세요. 한 번에 문제 20개 정도까지만 쓰고, 문제가 더 남았으면 마지막 줄에 "@이어서: 21번부터"처럼 쓰고 멈추세요. 제가 "계속"이라고 하면 그다음 문제부터 같은 형식으로 이어서 써 주세요.

[형식]
@제목: 문제집 이름
@단원: 1과목 단원 이름

1. 문제 내용
① 보기 1
② 보기 2
③ 보기 3
④ 보기 4
정답: ②
해설: 해설 내용

2. TCP는 연결형 프로토콜이다.
정답: O
해설: 해설 내용

[지문 3~4]
여러 문제가 함께 보는 지문 내용
[/지문]

3. 위 글의 주제로 알맞은 것은?
① 보기 1
② 보기 2
③ 보기 3
④ 보기 4
정답: ①

4. 위 글에서 밑줄 친 낱말의 뜻을 쓰시오.
정답: 정답 단어 | 다른 표현

5. 정규화의 목적을 서술하시오.
유형: 서술형
정답: 모범답안
해설: 채점 기준`;

/** 책 뒤쪽 정답·해설만 따로 옮길 때 쓰는 명령어 (이미 등록한 문제에 번호로 연결) */
export const AI_PROMPT_ANSWERS = `첨부한 정답·해설 부분을 아래 [형식] 그대로 옮겨 적어 주세요. 결과는 프로그램이 문제 번호에 맞춰 연결하니 형식을 꼭 지켜 주세요.

[규칙]
1. 번호마다 "번호. 정답: 답"을 한 줄로 쓰고, 해설이 있으면 바로 다음 줄에 "해설: "로 이어 쓰세요. 번호 사이는 빈 줄로 띄우세요.
2. 객관식은 ③처럼, 정답이 여러 개면 ②, ④처럼, OX는 O 또는 X로 쓰세요. 단답형은 정답만 쓰고 인정되는 답이 여러 개면 " | "로 나누세요.
3. 해설은 원문 그대로 빠짐없이 옮기세요. 수식은 $x^2$처럼 LaTeX로, 표는 마크다운 표로 쓰세요. 흐려서 읽을 수 없는 글자는 [?]로 쓰세요.
4. 2단으로 된 쪽은 왼쪽 단을 끝까지 읽은 다음 오른쪽 단을 읽으세요.
5. 단원(과목)마다 번호가 1번부터 다시 시작하면, 단원이 바뀔 때 "@단원: 단원 이름" 줄을 넣으세요.
6. 인사말이나 설명 없이 결과 전체를 코드 블록 하나에 넣으세요. 길면 마지막 줄에 "@이어서: 41번부터"처럼 쓰고 멈췄다가, 제가 "계속"이라고 하면 이어서 써 주세요.

[형식]
1. 정답: ③
해설: 해설 내용

2. 정답: ②, ④

3. 정답: O
해설: 해설 내용

4. 정답: 정답 단어 | 다른 표현`;

/** 손으로 채워 쓰는 빈 양식 */
export const TEMPLATE_TEXT = `@제목: 여기에 문제집 이름
@단원: 1단원 (없으면 이 줄을 지우세요)

1. 첫 번째 문제를 여기에 쓰세요.
① 보기 1
② 보기 2
③ 보기 3
④ 보기 4
정답: ①
해설: 해설을 여기에 쓰세요. 여러 줄도 돼요.

2. OX 문제는 이렇게 써요.
정답: O
해설:

3. 단답형 문제는 이렇게 써요.
정답: 정답 | 다른 정답도 인정
해설:

[지문 4~5]
여러 문제가 함께 보는 지문은 이렇게 감싸요.
[/지문]

4. 지문을 보고 푸는 문제
① 보기 1
② 보기 2
③ 보기 3
④ 보기 4
정답: ③

5. 서술형 문제는 이렇게 써요.
유형: 서술형
정답: 모범답안
해설: 채점할 때 볼 핵심 단어
`;

// 개발자 응원(후원) 링크: config.js의 APP_CONFIG.support에 넣은 주소만 보여 줌 (비어 있으면 아무것도 안 보임)
const KINDS = [
  ['toss', '토스로 응원하기', '토스'],
  ['kakaopay', '카카오페이로 응원하기', '카카오페이'],
];

/** 문의 이메일 { email, href } — config.js의 contact가 없거나 이메일 모양이 아니면 null */
export function contactInfo(subject = '[시험판] 문의') {
  const email = String(window.APP_CONFIG?.contact || '').trim();
  if (!/^[^\s@"'<>?&]+@[^\s@"'<>?&]+\.[^\s@"'<>?&]+$/.test(email)) return null;
  return { email, href: `mailto:${email}?subject=${encodeURIComponent(subject)}` };
}

/** [{ label, short, url }] — https 주소만 */
export function supportLinks() {
  const cfg = window.APP_CONFIG?.support || {};
  return KINDS
    .map(([key, label, short]) => ({ label, short, url: String(cfg[key] || '').trim() }))
    .filter((l) => /^https:\/\/[^\s"'<>]+$/i.test(l.url));
}

// 개발자 응원(후원) 링크: config.js의 APP_CONFIG.support에 넣은 주소만 보여 줌 (비어 있으면 아무것도 안 보임)
const KINDS = [
  ['toss', '토스로 응원하기', '토스'],
  ['kakaopay', '카카오페이로 응원하기', '카카오페이'],
];

/** [{ label, short, url }] — https 주소만 */
export function supportLinks() {
  const cfg = window.APP_CONFIG?.support || {};
  return KINDS
    .map(([key, label, short]) => ({ label, short, url: String(cfg[key] || '').trim() }))
    .filter((l) => /^https:\/\/[^\s"'<>]+$/i.test(l.url));
}

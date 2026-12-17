// 광고 자리: config.js의 APP_CONFIG.ads를 채워야만 나와요. 비어 있으면 광고 코드를 아예 불러오지 않아요.
// - 공부 흐름을 끊지 않게 홈(문제집이 있을 때)·오답노트(문제가 있을 때)·풀이 결과 화면의 맨 아래에만, 한 번에 1개
//   (문제 푸는 화면·등록·편집·설정에는 안 넣음)
// - 화면 밖 상자(index.html의 #adDock)에 넣어서, 동기화로 화면을 새로 그려도 광고가 저절로 바뀌지 않게.
//   사용자가 다른 화면으로 옮길 때만 새 광고를 불러요 (사용자 행동 없이 광고를 새로고침하면 정책 위반)
// - 애드센스 스크립트는 ?client= 없이 불러서, 자동 광고가 풀이 화면에 끼어들지 않게 해요

const ADSENSE_SRC = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js';
const ADFIT_SRC = 'https://t1.kakaocdn.net/kas/static/ba.min.js';
const ADFIT_FAIL = '__siheompanAdFail'; // 애드핏이 광고를 못 채우면 부르는 함수 이름

let route = ''; // 지금 화면 이름 (main.js가 알려 줌)
let shown = null; // 떠 있는 광고 { place, route, kind, unit }
let observer = null;
let adsenseRequested = false;
let failed = false; // 광고 차단기 등으로 스크립트를 못 받으면 이번 실행 동안은 다시 시도 안 함

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** config.js의 광고 설정 — 값이 올바르면 { kind, … }, 비었거나 이상하면 null */
export function adConfig() {
  const a = window.APP_CONFIG?.ads || {};
  const start = String(a.start || '').trim();
  if (start && !/^\d{4}-\d{2}-\d{2}$/.test(start)) return null; // 날짜를 잘못 적으면 안전하게 끔
  const client = String(a.adsense?.client || '').trim();
  const slot = String(a.adsense?.slot || '').trim();
  if (/^ca-pub-\d{10,20}$/.test(client) && /^\d{5,20}$/.test(slot)) return { kind: 'adsense', client, slot, start };
  const unit = String(a.adfit?.unit || '').trim();
  if (/^DAN-[\w-]+$/.test(unit)) {
    const size = (v, d) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : d);
    return { kind: 'adfit', unit, width: size(a.adfit.width, 320), height: size(a.adfit.height, 100), start };
  }
  return null;
}

function canShow(c) {
  return !!c && !failed && (!c.start || today() >= c.start) && navigator.onLine !== false;
}

/** 화면을 그릴 때마다 main.js가 부름: 다른 화면으로 옮기면 광고를 치움 (같은 화면을 다시 그릴 때는 그대로) */
export function adRoute(name) {
  if (name === route) return;
  route = name;
  hideAd();
}

/** 지금 화면 맨 아래에 광고 1개 — 같은 화면에 이미 떠 있으면 그대로 둠 */
export function showAd(place) {
  const c = adConfig();
  const dock = document.getElementById('adDock');
  if (!dock || !canShow(c)) { hideAd(); return; }
  if (shown && shown.place === place && shown.route === route) return;
  hideAd();

  const box = document.createElement('div');
  box.className = 'ad-box';
  const label = document.createElement('div');
  label.className = 'ad-label';
  label.textContent = '광고';
  box.appendChild(label);
  const ins = document.createElement('ins');
  box.appendChild(ins);
  shown = { place, route, kind: c.kind, unit: c.unit || c.slot };

  if (c.kind === 'adsense') {
    ins.className = 'adsbygoogle';
    ins.style.display = 'block';
    ins.dataset.adClient = c.client;
    ins.dataset.adSlot = c.slot;
    ins.dataset.adFormat = 'auto';
    ins.dataset.fullWidthResponsive = 'true';
    open(dock, box);
    if (!adsenseRequested) {
      adsenseRequested = true;
      addScript(document.head, ADSENSE_SRC, true);
    }
    try {
      (window.adsbygoogle = window.adsbygoogle || []).push({});
    } catch (err) {
      console.warn('광고를 불러오지 못했어요', err);
      hideAd();
      return;
    }
    // 채울 광고가 없으면(unfilled) 빈 자리를 남기지 않고 닫음
    observer = new MutationObserver(() => {
      if (ins.getAttribute('data-ad-status') === 'unfilled') hideAd();
    });
    observer.observe(ins, { attributes: true, attributeFilter: ['data-ad-status'] });
  } else {
    // 카카오 애드핏 공식 설치 코드와 같은 모양: <ins class="kakao_ad_area"> 바로 뒤에 스크립트
    ins.className = 'kakao_ad_area';
    ins.style.display = 'none';
    ins.style.width = '100%';
    ins.dataset.adUnit = c.unit;
    ins.dataset.adWidth = String(c.width);
    ins.dataset.adHeight = String(c.height);
    ins.dataset.adOnfail = ADFIT_FAIL;
    window[ADFIT_FAIL] = () => hideAd();
    open(dock, box);
    addScript(box, ADFIT_SRC, false);
  }
}

/** 광고를 치움 (화면을 옮기거나, 광고가 없거나, 불러오지 못했을 때) */
export function hideAd() {
  if (shown?.kind === 'adfit') {
    try { window.adfit?.destroy?.(shown.unit); } catch { /* 무시 */ }
  }
  observer?.disconnect();
  observer = null;
  shown = null;
  const dock = document.getElementById('adDock');
  if (dock) {
    dock.replaceChildren();
    dock.hidden = true;
  }
  document.body.classList.remove('ad-on');
}

function open(dock, box) {
  dock.replaceChildren(box);
  dock.hidden = false;
  document.body.classList.add('ad-on');
}

function addScript(parent, src, anonymous) {
  const s = document.createElement('script');
  s.async = true;
  if (anonymous) s.crossOrigin = 'anonymous';
  s.src = src;
  s.onerror = () => {
    failed = true;
    hideAd();
  };
  parent.appendChild(s);
}

// 앱으로 설치(홈 화면에 추가) 도우미
import { openModal, toast } from './ui.js';

let deferred = null; // 안드로이드·PC 크롬이 주는 '설치하기' 기회
export const installEvents = new EventTarget();
const notify = () => installEvents.dispatchEvent(new Event('change'));

export function isStandalone() {
  return !!(window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true);
}

export function isIOS() {
  const ua = navigator.userAgent || '';
  return /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

export function isMobile() {
  return isIOS() || /Android|Mobile/i.test(navigator.userAgent || '');
}

/** 'installed'(앱으로 실행 중) | 'promptable'(버튼 한 번으로 설치) | 'ios'(공유 메뉴 안내) | 'manual'(메뉴 안내) */
export function installState() {
  if (isStandalone()) return 'installed';
  if (deferred) return 'promptable';
  if (isIOS()) return 'ios';
  return 'manual';
}

export function initInstall() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e;
    notify();
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    notify();
    toast('앱으로 설치했어요! 홈 화면의 시험판 아이콘으로 열 수 있어요', 'ok', 4000);
  });
}

export async function promptInstall() {
  if (deferred) {
    const e = deferred;
    deferred = null;
    try {
      await e.prompt();
      const choice = await e.userChoice;
      notify();
      return choice?.outcome === 'accepted';
    } catch {
      notify();
    }
  }
  showInstallGuide();
  return false;
}

export function showInstallGuide() {
  const ios = isIOS();
  const body = ios
    ? `
      <ol class="guide">
        <li><b>사파리</b>로 이 주소를 열어 주세요.</li>
        <li>아래쪽(아이패드는 위쪽)의 <b>공유 버튼</b> <span style="font-size:1.1em">⬆︎</span>을 눌러요.</li>
        <li>목록을 내려서 <b>'홈 화면에 추가'</b>를 누르고, 오른쪽 위 <b>'추가'</b>를 눌러요.</li>
      </ol>`
    : `
      <ol class="guide">
        <li><b>크롬</b>으로 이 주소를 열어 주세요. (삼성 인터넷: 메뉴 ≡ → '현재 페이지 추가' → '홈 화면')</li>
        <li>오른쪽 위 <b>⋮ 메뉴</b>를 눌러요.</li>
        <li><b>'앱 설치'</b> 또는 <b>'홈 화면에 추가'</b> → <b>'설치'</b>를 눌러요.</li>
      </ol>
      <p class="small muted">PC 크롬·엣지에서는 주소창 오른쪽의 설치 아이콘을 누르면 돼요.</p>`;
  return openModal({
    title: '앱으로 설치하기',
    body: `${body}
      <p class="small" style="margin-top:10px">설치하면 홈 화면에 <b>시험판</b> 아이콘이 생기고, 주소창 없이 앱처럼 열려요. 한 번 열어 둔 뒤에는 인터넷이 없어도 문제를 풀 수 있어요.</p>`,
    actions: [{ label: '확인', primary: true, value: null }],
  });
}

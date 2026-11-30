// 아주 작은 해시 라우터
let leaveGuard = null;

export function go(hash) {
  if (location.hash === hash) window.dispatchEvent(new HashChangeEvent('hashchange'));
  else location.hash = hash;
}

/** 화면을 떠날 때 확인이 필요하면 async () => boolean 함수를 등록 */
export function setLeaveGuard(fn) {
  leaveGuard = fn;
}

export function getLeaveGuard() {
  return leaveGuard;
}

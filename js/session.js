// 풀이 세션(지금 풀고 있는 문제 목록) — 이 기기에만 저장
import * as db from './db.js';
import { uid, shuffle } from './util.js';
import { go } from './router.js';
import { toast } from './ui.js';

/** kkamji: 문제마다 먼저 문제·정답을 보고 여러 번 써 본(깜지) 다음 풀기 */
export async function startSession({ title, pids, mode = 'all', setId = null, random = false, startIndex = 0, kkamji = false }) {
  if (!pids?.length) {
    toast('풀 문제가 없어요');
    return false;
  }
  const order = random ? shuffle(pids) : pids.slice();
  await db.kvSet('session', {
    id: uid('ss'),
    title,
    mode,
    setId,
    pids: order,
    index: Math.max(0, Math.min(startIndex, order.length - 1)),
    results: {},
    ...(kkamji ? { kkamji: true, kk: {} } : {}),
    startedAt: Date.now(),
    finished: false,
  });
  if (setId) db.touchSet(setId);
  go('#/solve');
  return true;
}

export const getSession = () => db.kvGet('session');

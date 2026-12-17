// Firebase(무료 Spark 요금제) 동기화: 이메일 로그인 + Firestore
// 기기 안 저장소가 기본이고, 바뀐 것만 서버로 보내고(push) 서버에서 바뀐 것만 받아옴(pull).
import * as db from './db.js';
import { debounce } from './util.js';

const FB = 'https://www.gstatic.com/firebasejs/10.14.1';

export const RULES = `rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /users/{userId}/{document=**} {
      allow read, write: if request.auth != null && request.auth.uid == userId;
    }
  }
}`;

let fb = null; // { app, auth, fs, A, F }
let user = null;
let initPromise = null;
const state = { status: 'off', lastSync: 0, lastPullAt: 0, error: '', pending: 0 };
export const syncEvents = new EventTarget();

function setStatus(status, extra = {}) {
  Object.assign(state, { status }, extra);
  syncEvents.dispatchEvent(new CustomEvent('status', { detail: getState() }));
}

export function getState() {
  return { ...state, ready: !!fb, user: user ? { email: user.email, uid: user.uid } : null };
}

/** 콘솔에서 복사한 firebaseConfig(자바스크립트 코드든 JSON이든) → 객체 */
export function parseFirebaseConfig(text) {
  const s = String(text || '');
  const cfg = {};
  for (const key of ['apiKey', 'authDomain', 'projectId', 'storageBucket', 'messagingSenderId', 'appId']) {
    const m = s.match(new RegExp(`["']?${key}["']?\\s*:\\s*["'\`]([^"'\`]+)["'\`]`));
    if (m) cfg[key] = m[1].trim();
  }
  if (!cfg.apiKey || !cfg.projectId) return null;
  if (!cfg.authDomain) cfg.authDomain = `${cfg.projectId}.firebaseapp.com`;
  return cfg;
}

export async function currentConfig() {
  const s = await db.getSettings();
  return s.firebaseConfig || window.APP_CONFIG?.firebase || null;
}

export function initSync() {
  return (initPromise ??= doInit());
}

async function doInit() {
  const cfg = await currentConfig();
  if (!cfg?.apiKey || !cfg?.projectId) {
    setStatus('off');
    return;
  }
  try {
    const [appMod, A, F] = await Promise.all([
      import(`${FB}/firebase-app.js`),
      import(`${FB}/firebase-auth.js`),
      import(`${FB}/firebase-firestore-lite.js`),
    ]);
    const app = appMod.getApps().length ? appMod.getApp() : appMod.initializeApp(cfg);
    const auth = A.initializeAuth(app, { persistence: [A.indexedDBLocalPersistence, A.browserLocalPersistence] });
    const fs = F.getFirestore(app);
    fb = { app, auth, fs, A, F };
    state.lastSync = (await db.kvGet('sync.last')) || 0;
    setStatus('signed-out');
    A.onAuthStateChanged(auth, (u) => {
      user = u;
      if (u) onLogin(u).catch((e) => setStatus('error', { error: describe(e) }));
      else setStatus('signed-out');
    });
    db.events.addEventListener('local-change', schedulePush);
    window.addEventListener('online', () => request('full'));
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && Date.now() - state.lastPullAt > 30000) request('full');
    });
  } catch (e) {
    setStatus('error', { error: 'Firebase를 시작하지 못했어요: ' + (e?.message || e) });
  }
}

async function onLogin(u) {
  const prevUid = await db.kvGet('sync.uid');
  if (prevUid !== u.uid) {
    // 이 기기에서 이 계정으로 처음 로그인: 기기에 있던 데이터를 모두 올리고, 서버 데이터를 처음부터 받음.
    // 설정은 서버 쪽을 우선(로그인 전에 쌓인 이 기기 설정 변경이 서버 설정을 덮어쓰지 않게) — 서버에 없을 때만 이 기기 설정을 올림
    await db.outboxDrop(['meta/settings']);
    await db.enqueueAll({ includeSettings: false });
    await db.kvSet('sync.since', {});
    await db.kvSet('sync.uid', u.uid);
  }
  await request('full');
}

// ---------- 실행 관리 ----------
let running = null;
let queued = null; // 'push' | 'full'
let deleting = false; // 계정을 지우는 동안은 동기화를 멈춤

function request(kind) {
  if (!fb || !user || deleting) return Promise.resolve(false);
  if (running) {
    queued = queued === 'full' || kind === 'full' ? 'full' : 'push';
    return running;
  }
  running = (async () => {
    let k = kind;
    let ok = true;
    try {
      while (k) {
        setStatus('syncing');
        await pushAll();
        if (k === 'full') await pullAll();
        k = queued;
        queued = null;
      }
      const now = Date.now();
      await db.kvSet('sync.last', now);
      setStatus('ok', { lastSync: now, error: '', pending: await db.outboxCount() });
    } catch (e) {
      ok = false;
      console.error('[sync]', e);
      setStatus(navigator.onLine === false ? 'offline' : 'error', { error: describe(e), pending: await db.outboxCount().catch(() => 0) });
    } finally {
      running = null;
    }
    return ok;
  })();
  return running;
}

export const syncNow = () => request('full');
const schedulePush = debounce(() => request('push'), 2500);

// ---------- 보내기 ----------
function toRemote(rec) {
  const o = JSON.parse(JSON.stringify(rec)); // undefined 제거
  delete o.id;
  delete o.pid;
  delete o.updatedAt;
  o.deleted = false;
  return o;
}

async function pushAll() {
  const { F, fs } = fb;
  const base = `users/${user.uid}`;
  for (let round = 0; round < 2000; round++) {
    const entries = await db.outboxPeek(300);
    if (!entries.length) return;
    let batch = F.writeBatch(fs);
    let ops = 0;
    let bytes = 0;
    let inBatch = [];
    const cascades = [];
    const flush = async () => {
      if (!ops) return;
      await batch.commit();
      await db.outboxRemove(inBatch);
      batch = F.writeBatch(fs);
      ops = 0;
      bytes = 0;
      inBatch = [];
    };
    for (const e of entries) {
      let data;
      if (e.coll === 'meta') {
        data = await db.getSyncedSettings();
      } else {
        const rec = await db.get(e.coll, e.id);
        if (rec) data = toRemote(rec);
        else {
          data = { deleted: true, setId: e.setId ?? null };
          if (e.coll === 'sets') cascades.push(e.id);
        }
      }
      const size = JSON.stringify(data).length + 300;
      if (size > 1_000_000) {
        console.warn('[sync] 문서가 너무 커서 동기화하지 않음:', e.key);
        await db.outboxRemove([e]);
        continue;
      }
      if (ops >= 400 || bytes + size > 4_000_000) await flush();
      data.updatedAt = F.serverTimestamp();
      batch.set(F.doc(fs, `${base}/${e.coll}/${e.id}`), data);
      ops++;
      bytes += size;
      inBatch.push(e);
    }
    await flush();
    for (const sid of cascades) await cascadeDelete(sid);
  }
}

/** 삭제된 문제집에 딸린 서버 문서 정리 */
async function cascadeDelete(setId) {
  const { F, fs } = fb;
  const base = `users/${user.uid}`;
  for (const coll of ['problems', 'figures', 'stats']) {
    for (let i = 0; i < 200; i++) {
      const snap = await F.getDocs(F.query(F.collection(fs, `${base}/${coll}`), F.where('setId', '==', setId), F.limit(300)));
      if (snap.empty) break;
      const b = F.writeBatch(fs);
      snap.docs.forEach((d) => b.delete(d.ref));
      await b.commit();
      if (snap.size < 300) break;
    }
  }
}

// ---------- 받기 ----------
const tsGreater = (a, b) => a.seconds > b.seconds || (a.seconds === b.seconds && a.nanoseconds > b.nanoseconds);

async function pullAll() {
  const { F, fs } = fb;
  const base = `users/${user.uid}`;
  const since = (await db.kvGet('sync.since')) || {};
  const pending = new Set(await db.outboxKeys()); // 아직 못 보낸 내 변경이 있으면 내 쪽을 우선
  for (const coll of ['sets', 'problems', 'figures', 'stats']) {
    const start = since[coll] ? new F.Timestamp(since[coll].s, since[coll].n) : null;
    let maxTs = start;
    let cursor = null;
    const pageSize = coll === 'figures' ? 40 : 300;
    for (let i = 0; i < 100000; i++) {
      const cons = [];
      if (start) cons.push(F.where('updatedAt', '>', start));
      cons.push(F.orderBy('updatedAt'));
      if (cursor) cons.push(F.startAfter(cursor));
      cons.push(F.limit(pageSize));
      const snap = await F.getDocs(F.query(F.collection(fs, `${base}/${coll}`), ...cons));
      const recs = [];
      for (const d of snap.docs) {
        const data = d.data();
        if (data.updatedAt && (!maxTs || tsGreater(data.updatedAt, maxTs))) maxTs = data.updatedAt;
        if (pending.has(`${coll}/${d.id}`)) continue;
        recs.push({ id: d.id, data });
      }
      await db.applyRemote(coll, recs);
      if (snap.size < pageSize) break;
      cursor = snap.docs[snap.docs.length - 1];
    }
    if (maxTs) {
      since[coll] = { s: maxTs.seconds, n: maxTs.nanoseconds };
      await db.kvSet('sync.since', since);
    }
  }
  if (!pending.has('meta/settings')) {
    const snap = await F.getDoc(F.doc(fs, `${base}/meta/settings`));
    if (snap.exists()) {
      if (await db.applyRemoteSettings(snap.data())) await pushAll();
    } else {
      await db.enqueueSettings();
      await pushAll();
    }
  }
  state.lastPullAt = Date.now();
}

// ---------- 콘솔 설정 점검 (로그인 없이) ----------
/**
 * Authentication 시작 여부, Firestore 데이터베이스 존재, 보안 규칙 잠김 여부를 확인.
 * 결과: { auth: 'ok'|'not-started'|'bad-key'|'network'|'error', firestore: 'ok'|'missing'|'bad-key'|'network'|'error', rules: 'locked'|'open'|null, detail: [] }
 */
export async function checkSetup(cfg) {
  cfg ||= await currentConfig();
  const res = { auth: 'error', firestore: 'error', rules: null, detail: [] };
  if (!cfg?.apiKey || !cfg?.projectId) return { ...res, auth: 'no-config', firestore: 'no-config' };
  const key = encodeURIComponent(cfg.apiKey);
  try {
    const r = await fetch(`https://identitytoolkit.googleapis.com/v1/projects?key=${key}`);
    const j = await r.json().catch(() => ({}));
    const m = String(j?.error?.message || '');
    if (r.ok) res.auth = 'ok';
    else if (/API key not valid|API_KEY_INVALID/i.test(m)) res.auth = 'bad-key';
    else if (/CONFIGURATION_NOT_FOUND/i.test(m)) res.auth = 'not-started';
    else res.detail.push(`Auth ${r.status}: ${m}`);
  } catch {
    res.auth = 'network';
  }
  try {
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}/databases/(default)/documents/users/_setup_check/meta/settings?key=${key}`;
    const r = await fetch(url);
    const j = await r.json().catch(() => ({}));
    const m = String(j?.error?.message || '');
    const reasons = (j?.error?.details || []).map((d) => d?.reason).filter(Boolean).join(' ');
    if (/API_KEY_INVALID/.test(reasons) || /API key not valid/i.test(m)) res.firestore = 'bad-key';
    else if (/CONSUMER_INVALID/.test(reasons)) res.firestore = 'bad-project'; // 프로젝트가 없거나 키와 안 맞음
    else if (/SERVICE_DISABLED/.test(reasons) || /has not been used|is disabled|does not exist for project|database.*does not exist/i.test(m)) res.firestore = 'missing';
    else if (r.status === 403 && /insufficient permissions/i.test(m)) { res.firestore = 'ok'; res.rules = 'locked'; } // 규칙이 막음 = 정상
    else if (r.status === 404 || r.ok) { res.firestore = 'ok'; res.rules = 'open'; } // 로그인 없이도 읽기가 허용됨
    else res.detail.push(`Firestore ${r.status}: ${m}`);
  } catch {
    res.firestore = 'network';
  }
  return res;
}

// ---------- 로그인 ----------
async function ready() {
  await initSync();
  if (!fb) throw new Error('먼저 Firebase 설정을 저장해 주세요.');
  return fb;
}

export async function signIn(email, password) {
  const { A, auth } = await ready();
  try { await A.signInWithEmailAndPassword(auth, email.trim(), password); } catch (e) { throw new Error(describe(e)); }
}

export async function signUp(email, password) {
  const { A, auth } = await ready();
  try { await A.createUserWithEmailAndPassword(auth, email.trim(), password); } catch (e) { throw new Error(describe(e)); }
}

export async function resetPassword(email) {
  const { A, auth } = await ready();
  try { await A.sendPasswordResetEmail(auth, email.trim()); } catch (e) { throw new Error(describe(e)); }
}

export async function signOutUser() {
  if (!fb) return;
  await fb.A.signOut(fb.auth);
}

// ---------- 계정 삭제 ----------
/**
 * 비밀번호로 본인 확인 → 서버의 내 동기화 데이터(문제집·문제·그림·기록·설정) 삭제 → 계정 삭제.
 * 이 기기의 문제집 데이터는 그대로 두고, 이 기기의 동기화 기록(보낼 목록·마지막 동기화)만 비움.
 */
export async function deleteAccount(password) {
  const { A, F, fs, auth } = await ready();
  const u = auth.currentUser;
  if (!u) throw new Error('먼저 로그인해 주세요.');
  if (deleting) throw new Error('이미 계정을 지우는 중이에요.');
  deleting = true;
  queued = null;
  let wiped = false; // 서버 데이터를 지우기 시작했는지
  let settingsGone = false;
  try {
    while (running) await running; // 돌고 있던 동기화가 끝난 뒤에 지움
    const cred = A.EmailAuthProvider.credential(u.email, password);
    await A.reauthenticateWithCredential(u, cred); // 비밀번호가 틀리면 여기서 멈추고 아무것도 안 지움
    const base = `users/${u.uid}`;
    wiped = true;
    for (const coll of ['sets', 'problems', 'figures', 'stats']) {
      const size = coll === 'figures' ? 40 : 300; // 그림 문서는 커서 조금씩
      for (let i = 0; i < 100000; i++) {
        const snap = await F.getDocs(F.query(F.collection(fs, `${base}/${coll}`), F.limit(size)));
        if (snap.empty) break;
        const b = F.writeBatch(fs);
        snap.docs.forEach((d) => b.delete(d.ref));
        await b.commit();
        if (snap.size < size) break;
      }
    }
    await F.deleteDoc(F.doc(fs, `${base}/meta/settings`));
    settingsGone = true;
    await A.reauthenticateWithCredential(u, cred); // 데이터가 많아 오래 걸렸어도 '방금 로그인한 상태'로 계정 삭제
    await A.deleteUser(u);
  } catch (e) {
    // 계정이 남았는데 서버 데이터만 일부 지워졌으면, 다음 동기화 때 이 기기의 데이터로 서버를 되살림
    if (wiped) await db.enqueueAll({ includeSettings: settingsGone }).catch(() => {});
    const code = String(e?.code || '');
    if (/^auth\/(wrong-password|invalid-credential|invalid-login-credentials)$/.test(code)) throw new Error('비밀번호가 맞지 않아요.');
    throw new Error(describe(e));
  } finally {
    deleting = false;
  }
  user = null;
  await db.outboxDrop(await db.outboxKeys());
  await Promise.all(['sync.uid', 'sync.since', 'sync.last'].map((k) => db.kvDel(k)));
  setStatus('signed-out', { lastSync: 0, lastPullAt: 0, error: '', pending: 0 });
}

const MESSAGES = {
  'auth/invalid-email': '이메일 형식이 올바르지 않아요.',
  'auth/missing-email': '이메일을 입력해 주세요.',
  'auth/missing-password': '비밀번호를 입력해 주세요.',
  'auth/weak-password': '비밀번호는 6자 이상이어야 해요.',
  'auth/email-already-in-use': '이미 가입된 이메일이에요. [로그인]을 눌러 주세요.',
  'auth/invalid-credential': '이메일 또는 비밀번호가 맞지 않아요.',
  'auth/invalid-login-credentials': '이메일 또는 비밀번호가 맞지 않아요.',
  'auth/wrong-password': '비밀번호가 맞지 않아요.',
  'auth/user-not-found': '가입되지 않은 이메일이에요. [계정 만들기]를 눌러 주세요.',
  'auth/too-many-requests': '시도가 너무 많아요. 잠시 후 다시 해 주세요.',
  'auth/requires-recent-login': '보안을 위해 로그아웃했다가 다시 로그인한 뒤에 해 주세요.',
  'auth/user-token-expired': '로그인이 풀렸어요. 다시 로그인해 주세요.',
  'auth/user-mismatch': '지금 로그인한 계정의 비밀번호를 넣어 주세요.',
  'auth/network-request-failed': '인터넷 연결을 확인해 주세요.',
  'auth/operation-not-allowed': 'Firebase 콘솔 → Authentication → 로그인 방법에서 "이메일/비밀번호"를 사용 설정해 주세요.',
  'auth/configuration-not-found': 'Firebase 콘솔에서 Authentication을 [시작하기]로 켜고, "이메일/비밀번호" 로그인을 사용 설정해 주세요.',
  'auth/invalid-api-key': 'Firebase 설정의 apiKey가 올바르지 않아요. 설정을 다시 붙여 넣어 주세요.',
  'auth/api-key-not-valid.-please-pass-a-valid-api-key.': 'Firebase 설정의 apiKey가 올바르지 않아요. 설정을 다시 붙여 넣어 주세요.',
  'permission-denied': 'Firestore 보안 규칙 때문에 막혔어요. 설정 화면의 안내대로 규칙을 붙여 넣고 [게시]해 주세요.',
  'not-found': 'Firestore 데이터베이스가 아직 없어요. Firebase 콘솔에서 [Firestore Database → 데이터베이스 만들기]를 해 주세요.',
  'failed-precondition': 'Firestore 데이터베이스 설정을 확인해 주세요.',
  'unavailable': '서버에 연결할 수 없어요. 인터넷 연결을 확인해 주세요.',
  'resource-exhausted': 'Firebase 무료 사용량을 넘었어요. 내일 다시 동기화돼요.',
  'unauthenticated': '로그인이 풀렸어요. 다시 로그인해 주세요.',
};

function describe(e) {
  const code = String(e?.code || '');
  return MESSAGES[code] || MESSAGES[code.replace(/^firestore\//, '')] || e?.message || String(e);
}

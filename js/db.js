// 기기 안 저장소(IndexedDB) + 동기화할 변경 기록(outbox)
import { uid } from './util.js';
import { cleanProblem } from './model.js';

const DB_NAME = 'siheompan';
const DB_VERSION = 1;
const SYNCED = new Set(['sets', 'problems', 'stats', 'figures']);

export const events = new EventTarget();
const emit = (type, detail = {}) => events.dispatchEvent(new CustomEvent(type, { detail }));

let dbPromise = null;

export function openDB() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        const mk = (name, keyPath, indexes = []) => {
          if (db.objectStoreNames.contains(name)) return;
          const s = db.createObjectStore(name, { keyPath });
          indexes.forEach((i) => s.createIndex(i, i));
        };
        mk('sets', 'id');
        mk('problems', 'id', ['setId']);
        mk('stats', 'pid', ['setId']);
        mk('figures', 'id', ['setId']);
        mk('files', 'id', ['setId']); // 원본 파일(PDF 등) — 이 기기에만 저장
        mk('kv', 'k');
        mk('outbox', 'key'); // 아직 서버로 보내지 않은 변경
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => { db.close(); location.reload(); };
        resolve(db);
      };
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('다른 탭에서 앱이 열려 있어요. 다른 탭을 닫고 새로고침해 주세요.'));
    });
  }
  return dbPromise;
}

const reqP = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

async function run(stores, mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    let result;
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('저장이 취소됐어요'));
    let p;
    try { p = fn(tx); } catch (e) { try { tx.abort(); } catch {} reject(e); return; }
    Promise.resolve(p).then((r) => { result = r; }).catch((err) => { try { tx.abort(); } catch {} reject(err); });
  });
}

export const get = (store, key) => run([store], 'readonly', (tx) => reqP(tx.objectStore(store).get(key)));
export const getAll = (store) => run([store], 'readonly', (tx) => reqP(tx.objectStore(store).getAll()));
export const getAllBy = (store, index, value) => run([store], 'readonly', (tx) => reqP(tx.objectStore(store).index(index).getAll(value)));
const getMany = (store, keys) => run([store], 'readonly', (tx) => Promise.all(keys.map((k) => reqP(tx.objectStore(store).get(k)))));

// ---------- kv ----------
export async function kvGet(k, def = null) {
  const r = await get('kv', k);
  return r ? r.v : def;
}
export const kvSet = (k, v) => run(['kv'], 'readwrite', (tx) => { tx.objectStore('kv').put({ k, v }); });
export const kvDel = (k) => run(['kv'], 'readwrite', (tx) => { tx.objectStore('kv').delete(k); });

// ---------- 변경 기록 ----------
const keyOf = (coll, r) => (coll === 'stats' ? r.pid : r.id);

function enqueue(tx, coll, id, setId = null) {
  tx.objectStore('outbox').put({ key: `${coll}/${id}`, coll, id, setId, at: Date.now(), v: uid() });
}

async function putRecords(coll, recs, { fromSync = false, keepTime = false } = {}) {
  if (!recs.length) return;
  const now = Date.now();
  const track = !fromSync && SYNCED.has(coll);
  await run(track ? [coll, 'outbox'] : [coll], 'readwrite', (tx) => {
    const s = tx.objectStore(coll);
    for (const r of recs) {
      if (!fromSync && !(keepTime && r.updatedAt)) r.updatedAt = now;
      s.put(r);
      if (track) enqueue(tx, coll, keyOf(coll, r), coll === 'sets' ? r.id : r.setId);
    }
  });
  emit(fromSync ? 'remote-change' : 'local-change', { coll });
}

async function deleteRecords(coll, ids, setId = null, { fromSync = false } = {}) {
  if (!ids.length) return;
  const track = !fromSync && SYNCED.has(coll);
  await run(track ? [coll, 'outbox'] : [coll], 'readwrite', (tx) => {
    const s = tx.objectStore(coll);
    for (const id of ids) {
      s.delete(id);
      if (track) enqueue(tx, coll, id, setId);
    }
  });
  emit(fromSync ? 'remote-change' : 'local-change', { coll });
}

// ---------- 설정 ----------
export const DEFAULT_SETTINGS = {
  geminiKey: '',
  model: '',
  fallbackModel: '',
  autoFallback: true,
  wrongRule: 1, // 오답노트에서 빠지는 기준: 1 = 1번 맞히면, 2 = 2번 연속, 0 = 직접 뺄 때까지
  instantGrade: false,
  showExplainOnCorrect: false,
  showTimer: true,
  shuffleChoices: false, // 객관식 보기 순서를 풀 때마다 섞기
  askProvider: 'gemini', // 해설 화면 'AI에게 질문'에 쓸 AI: gemini | claude
  claudeKey: '',
  claudeModel: 'claude-opus-5-5',
  chunkSize: 4,
  sendPdfText: true,
  syncKey: false,
  firebaseConfig: null,
};
const SYNCED_SETTING_KEYS = ['model', 'fallbackModel', 'autoFallback', 'wrongRule', 'instantGrade', 'showExplainOnCorrect', 'showTimer', 'shuffleChoices', 'askProvider', 'claudeModel', 'chunkSize', 'sendPdfText', 'syncKey'];
// 'API 키도 동기화'를 켰을 때만 내 Firebase로 옮기는 키
const SECRET_KEYS = ['geminiKey', 'claudeKey'];

export async function getSettings() {
  return { ...DEFAULT_SETTINGS, ...(await kvGet('settings', {})) };
}

export async function updateSettings(patch, { fromSync = false } = {}) {
  const cur = await kvGet('settings', {});
  const next = { ...cur, ...patch };
  const touchesSynced = Object.keys(patch).some((k) => SYNCED_SETTING_KEYS.includes(k) || (SECRET_KEYS.includes(k) && next.syncKey));
  const track = !fromSync && touchesSynced;
  await run(track ? ['kv', 'outbox'] : ['kv'], 'readwrite', (tx) => {
    tx.objectStore('kv').put({ k: 'settings', v: next });
    if (track) enqueue(tx, 'meta', 'settings', null);
  });
  emit(fromSync ? 'remote-change' : 'local-change', { coll: 'meta' });
  return { ...DEFAULT_SETTINGS, ...next };
}

export async function getSyncedSettings() {
  const s = await getSettings();
  const out = {};
  for (const k of SYNCED_SETTING_KEYS) out[k] = s[k] ?? null;
  for (const k of SECRET_KEYS) out[k] = s.syncKey ? (s[k] || '') : null;
  return out;
}

/** 서버 설정 반영. 이 기기의 설정을 서버로 올려야 하면 true를 돌려줌 */
export async function applyRemoteSettings(data) {
  const local = await getSettings();
  const patch = {};
  for (const k of SYNCED_SETTING_KEYS) if (data[k] !== undefined && data[k] !== null) patch[k] = data[k];
  for (const k of SECRET_KEYS) if (data.syncKey && data[k]) patch[k] = data[k];
  if (Object.keys(patch).length) await updateSettings(patch, { fromSync: true });
  // 'API 키도 동기화'는 켜져 있는데 서버에 키가 없고 이 기기엔 키가 있으면 → 이 기기의 키를 올림
  if (data.syncKey && SECRET_KEYS.some((k) => !data[k] && local[k])) {
    await enqueueSettings();
    return true;
  }
  return false;
}

// ---------- 문제집 ----------
export async function listSets() {
  const all = await getAll('sets');
  return all.sort((a, b) => (b.lastStudiedAt || b.createdAt || 0) - (a.lastStudiedAt || a.createdAt || 0));
}
export const getSet = (id) => get('sets', id);
export const saveSet = (set) => putRecords('sets', [set]);

export async function refreshSetCount(setId) {
  const set = await getSet(setId);
  if (!set) return null;
  const n = (await getAllBy('problems', 'setId', setId)).length;
  if (set.problemCount !== n) {
    set.problemCount = n;
    await saveSet(set);
  }
  return set;
}

export async function touchSet(setId) {
  const set = await getSet(setId);
  if (set) { set.lastStudiedAt = Date.now(); await saveSet(set); }
}

export async function deleteSet(setId, { fromSync = false } = {}) {
  const [problems, stats, figures, files, outbox] = await Promise.all([
    getAllBy('problems', 'setId', setId),
    getAllBy('stats', 'setId', setId),
    getAllBy('figures', 'setId', setId),
    getAllBy('files', 'setId', setId),
    getAll('outbox'),
  ]);
  const deleted = new Set(await kvGet('deletedSets', []));
  deleted.add(setId);
  await run(['sets', 'problems', 'stats', 'figures', 'files', 'outbox', 'kv'], 'readwrite', (tx) => {
    tx.objectStore('sets').delete(setId);
    problems.forEach((r) => tx.objectStore('problems').delete(r.id));
    stats.forEach((r) => tx.objectStore('stats').delete(r.pid));
    figures.forEach((r) => tx.objectStore('figures').delete(r.id));
    files.forEach((r) => tx.objectStore('files').delete(r.id));
    const ob = tx.objectStore('outbox');
    outbox.filter((e) => e.setId === setId).forEach((e) => ob.delete(e.key));
    if (!fromSync) enqueue(tx, 'sets', setId, setId); // 서버에 '삭제됨' 표시를 보내면 다른 기기도 지움
    const kv = tx.objectStore('kv');
    kv.put({ k: 'deletedSets', v: [...deleted].slice(-1000) });
    kv.delete('answerKey:' + setId);
  });
  const session = await kvGet('session');
  if (session?.setId === setId) await kvDel('session');
  emit(fromSync ? 'remote-change' : 'local-change', { coll: 'sets' });
}

// ---------- 문제 ----------
export async function getProblems(setId) {
  const list = await getAllBy('problems', 'setId', setId);
  return list.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}
/**
 * 화면에 보이는 문제 번호: 문제집 안에서 나오는 순서대로 1, 2, 3 … (Map: 문제 id → 번호)
 * 저장하지 않고 그때그때 세므로 문제를 지우면 뒤 번호가 당겨지고, 마지막 번호가 총 문제 수가 됨.
 * 문제지에 적힌 번호(p.number)는 정답·해설을 따로 붙여넣을 때 문제를 찾는 데만 씀.
 */
export async function getNumbers(setIds) {
  const m = new Map();
  for (const id of new Set(setIds)) (await getProblems(id)).forEach((p, i) => m.set(p.id, i + 1));
  return m;
}
export async function getProblemsByIds(ids) {
  const list = await getMany('problems', ids);
  const m = new Map();
  list.forEach((p) => p && m.set(p.id, p));
  return m;
}
export const getProblem = (id) => get('problems', id);
export const saveProblems = (list) => putRecords('problems', list);

export async function deleteProblem(p) {
  const figIds = [...(p.figureIds || []), ...(p.noteId ? [p.noteId] : [])]; // 문제 그림 + 해설 칸 필기
  if (figIds.length) await deleteRecords('figures', figIds, p.setId);
  if (await get('stats', p.id)) await deleteRecords('stats', [p.id], p.setId);
  await deleteRecords('problems', [p.id], p.setId);
  await refreshSetCount(p.setId);
}

// ---------- 풀이 기록 ----------
export const getAllStats = () => getAll('stats');
export async function getStatsMap(setId) {
  const list = setId ? await getAllBy('stats', 'setId', setId) : await getAll('stats');
  return new Map(list.map((s) => [s.pid, s]));
}
export async function getStatsFor(pids) {
  const list = await getMany('stats', pids);
  const m = new Map();
  list.forEach((s) => s && m.set(s.pid, s));
  return m;
}

function blankStat(p) {
  return { pid: p.id, setId: p.setId, attempts: 0, correct: 0, wrongCount: 0, streak: 0, inWrong: false, starred: false };
}

/** 채점 결과 기록. 되돌리기용으로 이전 상태(prev)도 돌려줌 */
export async function recordAnswer(p, correct) {
  const settings = await getSettings();
  const prev = await get('stats', p.id);
  const st = prev ? { ...prev } : blankStat(p);
  st.setId = p.setId;
  st.attempts = (st.attempts || 0) + 1;
  st.lastAt = Date.now();
  st.lastResult = correct ? 'correct' : 'wrong';
  if (correct) {
    st.correct = (st.correct || 0) + 1;
    st.streak = (st.streak || 0) + 1;
    const rule = Number(settings.wrongRule);
    if (st.inWrong && rule > 0 && st.streak >= rule) {
      st.inWrong = false;
      st.clearedAt = Date.now();
    }
  } else {
    st.wrongCount = (st.wrongCount || 0) + 1;
    st.streak = 0;
    st.inWrong = true;
    st.lastWrongAt = Date.now();
  }
  await putRecords('stats', [st]);
  return { prev: prev ? { ...prev } : null, stat: st };
}

export async function restoreStat(p, prev) {
  if (prev) await putRecords('stats', [{ ...prev }]);
  else if (await get('stats', p.id)) await deleteRecords('stats', [p.id], p.setId);
}

export async function patchStat(p, patch) {
  const cur = (await get('stats', p.id)) || blankStat(p);
  const st = { ...cur, ...patch, setId: p.setId };
  await putRecords('stats', [st]);
  return st;
}

export async function resetSetStats(setId) {
  const list = await getAllBy('stats', 'setId', setId);
  await deleteRecords('stats', list.map((s) => s.pid), setId);
}

// ---------- 그림 ----------
export async function getFiguresMap(ids) {
  if (!ids?.length) return new Map();
  const list = await getMany('figures', ids);
  const m = new Map();
  list.forEach((f) => f && m.set(f.id, f));
  return m;
}
export const saveFigures = (list) => putRecords('figures', list);
export const deleteFigures = (ids, setId) => deleteRecords('figures', ids, setId);

// ---------- 해설 칸 필기: 그림 한 장(figures)으로 저장하고 문제의 noteId로 연결 → 동기화·백업에 같이 실림 ----------
export async function getNote(p) {
  return p?.noteId ? (await get('figures', p.noteId)) || null : null;
}
/** 필기 저장. dataUrl이 없으면(다 지웠으면) 필기를 지움 */
export async function saveNote(p, img) {
  if (!img?.dataUrl) {
    if (!p.noteId) return null;
    await deleteRecords('figures', [p.noteId], p.setId);
    delete p.noteId;
    await putRecords('problems', [p]);
    return null;
  }
  const id = p.noteId || uid('n');
  await putRecords('figures', [{ id, setId: p.setId, kind: 'note', dataUrl: img.dataUrl, w: img.w, h: img.h }]);
  if (p.noteId !== id) {
    p.noteId = id;
    await putRecords('problems', [p]);
  }
  return id;
}

// ---------- 원본 파일(이 기기 전용) ----------
export const saveFile = (rec) => run(['files'], 'readwrite', (tx) => { tx.objectStore('files').put(rec); });
export const getFile = (id) => get('files', id);
export const getFilesBySet = (setId) => getAllBy('files', 'setId', setId);
export const deleteFile = (id) => run(['files'], 'readwrite', (tx) => { tx.objectStore('files').delete(id); });

// ---------- 정답표(가져오기 중 문제 번호와 맞추는 용도, 이 기기 전용) ----------
export const getAnswerKey = (setId) => kvGet('answerKey:' + setId, []);
export const setAnswerKey = (setId, keys) => kvSet('answerKey:' + setId, keys);

// ---------- 동기화용 ----------
const PRIORITY = { sets: 0, problems: 1, figures: 2, stats: 3, meta: 4 };

export async function outboxPeek(n = 300) {
  const all = await getAll('outbox');
  all.sort((a, b) => (PRIORITY[a.coll] ?? 9) - (PRIORITY[b.coll] ?? 9) || a.at - b.at);
  return all.slice(0, n);
}
export const outboxCount = () => run(['outbox'], 'readonly', (tx) => reqP(tx.objectStore('outbox').count()));
export const outboxKeys = () => run(['outbox'], 'readonly', (tx) => reqP(tx.objectStore('outbox').getAllKeys()));

/** 보낸 항목 지우기 — 보내는 사이에 다시 바뀐 항목은 남겨 둠 */
export async function outboxRemove(entries) {
  if (!entries.length) return;
  await run(['outbox'], 'readwrite', async (tx) => {
    const s = tx.objectStore('outbox');
    for (const e of entries) {
      const cur = await reqP(s.get(e.key));
      if (cur && cur.v === e.v) s.delete(e.key);
    }
  });
}

/** 처음 로그인한 기기: 가지고 있는 데이터를 모두 보낼 목록에 넣기 */
export async function enqueueAll({ includeSettings = false } = {}) {
  const [sets, problems, stats, figures] = await Promise.all(['sets', 'problems', 'stats', 'figures'].map((c) => getAll(c)));
  await run(['outbox'], 'readwrite', (tx) => {
    sets.forEach((r) => enqueue(tx, 'sets', r.id, r.id));
    problems.forEach((r) => enqueue(tx, 'problems', r.id, r.setId));
    figures.forEach((r) => enqueue(tx, 'figures', r.id, r.setId));
    stats.forEach((r) => enqueue(tx, 'stats', r.pid, r.setId));
    if (includeSettings) enqueue(tx, 'meta', 'settings', null);
  });
}
export const enqueueSettings = () => run(['outbox'], 'readwrite', (tx) => enqueue(tx, 'meta', 'settings', null));
export const outboxDrop = (keys) => run(['outbox'], 'readwrite', (tx) => { keys.forEach((k) => tx.objectStore('outbox').delete(k)); });

/** 서버에서 받은 문서를 반영 (outbox에 남지 않음) */
export async function applyRemote(coll, recs) {
  if (!recs.length) return;
  const deletedSets = new Set(await kvGet('deletedSets', []));
  let deletedChanged = false;
  const puts = [];
  const dels = [];
  const setDeletes = [];
  for (const { id, data } of recs) {
    const { updatedAt, deleted, ...rest } = data;
    if (coll === 'sets') {
      if (deleted) { setDeletes.push(id); continue; }
      if (deletedSets.delete(id)) deletedChanged = true;
    } else if (rest.setId && deletedSets.has(rest.setId)) {
      continue;
    }
    if (deleted) { dels.push(id); continue; }
    const rec = { ...rest, updatedAt: typeof updatedAt?.toMillis === 'function' ? updatedAt.toMillis() : Date.now() };
    rec[coll === 'stats' ? 'pid' : 'id'] = id;
    puts.push(rec);
  }
  if (puts.length || dels.length) {
    await run([coll], 'readwrite', (tx) => {
      const s = tx.objectStore(coll);
      puts.forEach((r) => s.put(r));
      dels.forEach((id) => s.delete(id));
    });
  }
  if (deletedChanged) await kvSet('deletedSets', [...deletedSets]);
  for (const sid of setDeletes) await deleteSet(sid, { fromSync: true });
  emit('remote-change', { coll });
}

// ---------- 내보내기 / 가져오기 ----------
export async function exportBackup({ includeKey = false } = {}) {
  const [sets, problems, stats, figures, settings] = await Promise.all([
    getAll('sets'), getAll('problems'), getAll('stats'), getAll('figures'), getSettings(),
  ]);
  const s = { ...settings };
  delete s.firebaseConfig;
  if (!includeKey) for (const k of SECRET_KEYS) delete s[k];
  return { format: 'siheompan-backup', version: 1, exportedAt: new Date().toISOString(), sets, problems, stats, figures, settings: s };
}

/** 백업 병합: 같은 항목은 더 최근에 바뀐 쪽을 남김 */
export async function importBackup(data) {
  const counts = {};
  for (const coll of ['sets', 'figures', 'problems', 'stats']) {
    const incoming = Array.isArray(data[coll]) ? data[coll] : [];
    const existing = new Map((await getAll(coll)).map((r) => [keyOf(coll, r), r]));
    const toPut = incoming.filter((r) => {
      const k = keyOf(coll, r);
      if (!k) return false;
      const cur = existing.get(k);
      return !cur || (r.updatedAt || 0) > (cur.updatedAt || 0);
    });
    await putRecords(coll, toPut, { keepTime: true });
    counts[coll] = toPut.length;
  }
  const ids = new Set((data.sets || []).map((s) => s.id));
  const deleted = (await kvGet('deletedSets', [])).filter((id) => !ids.has(id));
  await kvSet('deletedSets', deleted);
  if (data.settings) {
    const patch = { ...data.settings };
    delete patch.firebaseConfig;
    for (const k of SECRET_KEYS) if (!patch[k]) delete patch[k];
    await updateSettings(patch);
  }
  return counts;
}

/** 문제집 하나를 JSON으로 (그림 포함) */
export async function exportSet(setId) {
  const set = await getSet(setId);
  const problems = await getProblems(setId);
  const figs = await getFiguresMap(problems.flatMap((p) => [...(p.figureIds || []), ...(p.noteId ? [p.noteId] : [])]));
  return {
    format: 'siheompan-set',
    version: 1,
    title: set?.title || '',
    source: set?.sourceName || '',
    problems: problems.map((p) => ({
      number: p.number, section: p.section, type: p.type, passage: p.passage, question: p.question,
      choices: p.choices, choiceN: p.choiceN, multi: p.multi, answer: p.answer, explanation: p.explanation, page: p.page,
      figures: (p.figureIds || []).map((id) => figs.get(id)?.dataUrl).filter(Boolean),
      ...(p.noteId && figs.get(p.noteId)?.dataUrl ? { note: figs.get(p.noteId).dataUrl } : {}),
    })),
  };
}

/** JSON(문제집 형식 또는 문제 배열) → 새 문제집. 백업 형식이면 병합 */
export async function importSetJson(data, fallbackTitle = '가져온 문제집') {
  if (data?.format === 'siheompan-backup') {
    await importBackup(data);
    return null;
  }
  const list = Array.isArray(data) ? data : data?.problems;
  if (!Array.isArray(list) || !list.length) throw new Error('JSON에서 문제 목록(problems)을 찾지 못했어요.');
  const setId = uid('s');
  const figures = [];
  const problems = list.map((r, i) => {
    const p = { ...cleanProblem(r), id: uid('p'), setId, order: i, fileId: null };
    p.figureIds = (Array.isArray(r.figures) ? r.figures : [])
      .filter((x) => typeof x === 'string' && x.startsWith('data:image/'))
      .map((dataUrl) => {
        const f = { id: uid('f'), setId, dataUrl };
        figures.push(f);
        return f.id;
      });
    if (typeof r.note === 'string' && r.note.startsWith('data:image/')) { // 해설 칸 필기
      const n = { id: uid('n'), setId, kind: 'note', dataUrl: r.note };
      figures.push(n);
      p.noteId = n.id;
    }
    return p;
  });
  const set = {
    id: setId,
    title: String(data?.title || fallbackTitle),
    createdAt: Date.now(),
    sourceName: data?.source || 'JSON 파일',
    problemCount: problems.length,
    sources: [],
  };
  await putRecords('figures', figures);
  await putRecords('problems', problems);
  await putRecords('sets', [set]);
  return setId;
}

export async function clearEverything() {
  const db = await openDB();
  db.close();
  dbPromise = null;
  await new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => resolve();
  });
}

export async function storageInfo() {
  try {
    const est = await navigator.storage?.estimate?.();
    const persisted = await navigator.storage?.persisted?.();
    return { usage: est?.usage || 0, quota: est?.quota || 0, persisted: !!persisted };
  } catch {
    return { usage: 0, quota: 0, persisted: false };
  }
}

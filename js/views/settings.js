// 설정: Gemini 키·모델, Firebase 동기화, 풀이 규칙, 백업
import * as db from '../db.js';
import * as sync from '../sync.js';
import { $, esc, fmtAgo, downloadFile, pickFiles, decodeText, copyText } from '../util.js';
import { toast, confirmDialog, openModal } from '../ui.js';
import { listModels, pickModel, pickDefaultModel, PREFERRED_FALLBACKS, explainError } from '../gemini.js';
import { listClaudeModels, CLAUDE_MODELS, CLAUDE_DEFAULT_MODEL } from '../claude.js';
import { installState, promptInstall } from '../install.js';
import { supportLinks, contactInfo } from '../support.js';

export default async function settingsView(root) {
  let s = await db.getSettings();
  const support = supportLinks();
  const contact = contactInfo();

  root.innerHTML = `
    <div class="page-head"><h1>설정</h1></div>

    <div class="section-title">AI — Google Gemini (무료 API)</div>
    <div class="card">
      <div class="field">
        <label for="key">API 키</label>
        <div class="row nowrap">
          <input type="password" id="key" value="${esc(s.geminiKey)}" placeholder="AIza…" autocomplete="off" spellcheck="false">
          <button type="button" class="btn" data-act="toggle-key" style="flex:none;white-space:nowrap">보기</button>
        </div>
        <div class="hint"><a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">Google AI Studio → API 키 만들기</a>에서 구글 계정으로 무료 발급 → 복사해서 붙여넣기. 카드 등록은 필요 없어요.</div>
      </div>
      <button type="button" class="btn btn-primary" data-act="save-key">저장하고 연결 확인</button>
      <div id="keyStatus" class="small" style="margin-top:8px"></div>
      <hr>
      <div class="field"><label for="model">문제 읽기 모델</label><select id="model"></select></div>
      <div class="field"><label for="fallback">한도 초과 시 대체 모델</label><select id="fallback"></select></div>
      <label class="check"><input type="checkbox" id="autoFallback" ${s.autoFallback ? 'checked' : ''}><span>오늘 무료 한도를 다 쓰면 대체 모델로 자동 전환</span></label>
      <div class="notice info small" style="margin:8px 0 0">무료 등급에서는 보낸 내용이 Google 서비스 개선에 쓰일 수 있어요. 개인정보가 담긴 파일은 올리지 마세요. 모델별 하루 사용 한도는 <a href="https://aistudio.google.com/" target="_blank" rel="noopener">AI Studio</a>에서 볼 수 있어요.</div>
    </div>

    <div class="section-title" id="ask-section">AI에게 질문 · Claude 키</div>
    <div class="card">
      <div class="field">
        <label for="askProvider">질문에 쓸 AI</label>
        <select id="askProvider">
          <option value="gemini" ${s.askProvider !== 'claude' ? 'selected' : ''}>Gemini — 위의 무료 키 사용</option>
          <option value="claude" ${s.askProvider === 'claude' ? 'selected' : ''}>Claude — 내 Anthropic API 키 (유료)</option>
        </select>
        <div class="hint">풀이 화면에서 채점한 뒤 해설 아래 <b>🤖 AI에게 질문</b>을 누르면, 문제·정답·해설을 같이 보내서 물어볼 수 있어요. 서술형의 <b>🤖 AI에게 채점 받기</b>도 여기서 고른 AI가 해요.</div>
      </div>
      <div id="claudeBox">
        <hr>
        <div class="field">
          <label for="ckey">Claude API 키</label>
          <div class="row nowrap">
            <input type="password" id="ckey" value="${esc(s.claudeKey)}" placeholder="sk-ant-…" autocomplete="off" spellcheck="false">
            <button type="button" class="btn" data-act="toggle-ckey" style="flex:none;white-space:nowrap">보기</button>
          </div>
          <div class="hint"><a href="https://platform.claude.com/settings/keys" target="_blank" rel="noopener">Claude Console → API Keys</a>에서 키를 만들어 붙여넣어요. Claude Pro 같은 월 구독과는 따로, Console의 <a href="https://platform.claude.com/settings/billing" target="_blank" rel="noopener">결제(Billing)</a>에 크레딧을 넣어 두면 쓴 만큼 빠져나가요. 위에서 Claude를 고를 때, 그리고 사진·파일 읽기에서 <b>읽을 AI</b>를 Claude로 고를 때 이 키를 써요.</div>
        </div>
        <button type="button" class="btn btn-primary" data-act="save-ckey">저장하고 연결 확인</button>
        <div id="ckeyStatus" class="small" style="margin-top:8px"></div>
        <div class="field" style="margin-top:12px">
          <label for="claudeModel">Claude 모델</label>
          <select id="claudeModel"></select>
          <div class="hint">Opus가 가장 정확하고, Sonnet·Haiku로 갈수록 값이 싸고 빨라요. 질문·채점·사진 읽기에 같이 써요.</div>
        </div>
      </div>
    </div>

    <div class="section-title" id="sync-section">기기 간 동기화 · 백업 (선택)</div>
    <div class="card" id="syncCard"></div>

    <div class="section-title">문제 풀이</div>
    <div class="card">
      <div class="field">
        <label for="wrongRule">오답노트에서 빼는 기준</label>
        <select id="wrongRule">
          <option value="1">다시 풀어서 1번 맞히면 빼기</option>
          <option value="2">2번 연속 맞히면 빼기</option>
          <option value="0">직접 뺄 때까지 두기</option>
        </select>
      </div>
      <label class="check"><input type="checkbox" id="instantGrade" ${s.instantGrade ? 'checked' : ''}><span>보기를 누르면 바로 채점 <span class="small muted">(끄면 고른 뒤 [채점하기]를 눌러요)</span></span></label>
      <label class="check"><input type="checkbox" id="showExplain" ${s.showExplainOnCorrect ? 'checked' : ''}><span>맞힌 문제도 해설 펼쳐 보기 <span class="small muted">(틀린 문제는 항상 펼쳐져요)</span></span></label>
      <label class="check"><input type="checkbox" id="showTimer" ${s.showTimer !== false ? 'checked' : ''}><span>풀 때 시계 보이기 <span class="small muted">(꺼도 걸린 시간은 결과 화면에 나와요. 시계를 누르면 일시정지)</span></span></label>
      <label class="check"><input type="checkbox" id="shuffleChoices" ${s.shuffleChoices ? 'checked' : ''}><span>객관식 보기 순서 섞기 <span class="small muted">(풀 때마다 순서가 바뀌어 위치로 외우지 않게 돼요. 풀이 화면의 🔀로도 켜고 끌 수 있어요)</span></span></label>
    </div>

    <div class="section-title">데이터</div>
    <div class="card">
      <div class="small muted" id="storage">저장공간 확인 중…</div>
      <div class="action-grid" style="margin-top:10px">
        <button type="button" class="btn" data-act="export">전체 백업 내보내기</button>
        <button type="button" class="btn" data-act="import">백업 가져오기 (합치기)</button>
      </div>
      <label class="check"><input type="checkbox" id="exportKey"><span class="small">백업 파일에 API 키도 넣기</span></label>
      <hr>
      <button type="button" class="btn btn-danger btn-sm" data-act="wipe">이 기기의 데이터 모두 지우기</button>
    </div>

    ${support.length ? `
    <div class="section-title">☕ 개발자 응원하기</div>
    <div class="card small">
      <p>시험판이 공부에 도움이 됐다면 커피 한 잔 값으로 응원해 주세요. 응원하지 않아도 모든 기능을 똑같이 쓸 수 있어요.</p>
      <div class="row">${support.map((l) => `<a class="btn btn-sm" href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label)}</a>`).join('')}</div>
    </div>` : ''}

    <div class="section-title">앱</div>
    <div class="card small">
      <p><b>시험판</b> — 문제집 풀이 앱</p>
      ${installState() === 'installed'
        ? '<p class="st-ok">✅ 앱으로 설치해서 실행 중이에요.</p>'
        : '<p class="muted">홈 화면에 설치하면 아이콘으로 바로 열리고, 인터넷이 없어도 풀 수 있어요.</p>'}
      <div class="row">
        ${installState() === 'installed' ? '' : '<button type="button" class="btn btn-primary btn-sm" data-act="install">📲 앱으로 설치</button>'}
        <button type="button" class="btn btn-sm" data-act="share">🔗 친구에게 알려 주기</button>
        <button type="button" class="btn btn-sm" data-act="update">최신 버전으로 새로고침</button>
      </div>
      ${contact ? `<p style="margin-top:10px">문의·오류 알리기: <a href="${esc(contact.href)}">${esc(contact.email)}</a></p>` : ''}
      <p class="muted" style="margin-top:${contact ? 4 : 10}px"><a href="guide.html" target="_blank" rel="noopener">사용법</a> · <a href="faq.html" target="_blank" rel="noopener">자주 묻는 질문</a> · <a href="privacy.html" target="_blank" rel="noopener">개인정보처리방침</a></p>
    </div>`;

  $('#wrongRule', root).value = String(s.wrongRule);

  // ---------- 모델 목록 ----------
  async function fillModels() {
    const models = (await db.kvGet('models', [])) || [];
    const ids = models.map((m) => m.id);
    const mk = (cur, auto) => {
      const opts = [`<option value="">${auto}</option>`];
      const list = [...ids];
      if (cur && !list.includes(cur)) list.unshift(cur);
      for (const id of list) {
        const m = models.find((x) => x.id === id);
        opts.push(`<option value="${esc(id)}" ${id === cur ? 'selected' : ''}>${esc(m?.name && m.name !== id ? `${m.name} (${id})` : id)}</option>`);
      }
      return opts.join('');
    };
    $('#model', root).innerHTML = mk(s.model, '자동 선택 (추천 모델)');
    $('#fallback', root).innerHTML = mk(s.fallbackModel, '자동 선택 (가벼운 모델)');
  }
  await fillModels();

  // ---------- Claude 모델 목록 ----------
  async function fillClaudeModels() {
    const list = (await db.kvGet('claudeModels', null)) || CLAUDE_MODELS;
    const cur = s.claudeModel || CLAUDE_DEFAULT_MODEL;
    const all = list.some((m) => m.id === cur) ? list : [{ id: cur, name: cur }, ...list];
    $('#claudeModel', root).innerHTML = all
      .map((m) => `<option value="${esc(m.id)}" ${m.id === cur ? 'selected' : ''}>${esc(m.name && m.name !== m.id ? `${m.name} (${m.id})` : m.id)}</option>`).join('');
  }
  await fillClaudeModels();

  async function checkClaudeKey() {
    const statusEl = $('#ckeyStatus', root);
    const key = $('#ckey', root).value.trim();
    s = await db.updateSettings({ claudeKey: key });
    if (!key) { statusEl.textContent = '키를 지웠어요.'; return; }
    statusEl.innerHTML = '<span class="muted">연결 확인 중…</span>';
    try {
      const models = await listClaudeModels(key);
      if (models.length) await db.kvSet('claudeModels', models);
      await fillClaudeModels();
      statusEl.innerHTML = `<span class="st-ok">✅ 연결됐어요${models.length ? ` · 쓸 수 있는 모델 ${models.length}개` : ''}</span>`;
    } catch (e) {
      statusEl.innerHTML = `<span class="st-bad">❌ ${esc(e.message)}</span>`;
    }
  }

  async function checkKey() {
    const statusEl = $('#keyStatus', root);
    const key = $('#key', root).value.trim();
    s = await db.updateSettings({ geminiKey: key });
    if (!key) { statusEl.textContent = '키를 지웠어요.'; return; }
    statusEl.innerHTML = '<span class="muted">연결 확인 중…</span>';
    try {
      const models = await listModels(key);
      await db.kvSet('models', models);
      const patch = {};
      if (!s.model || !models.some((m) => m.id === s.model)) patch.model = pickDefaultModel(models);
      if (!s.fallbackModel || !models.some((m) => m.id === s.fallbackModel)) patch.fallbackModel = pickModel(models, PREFERRED_FALLBACKS);
      if (Object.keys(patch).length) s = await db.updateSettings(patch);
      await fillModels();
      statusEl.innerHTML = `<span class="st-ok">✅ 연결됐어요 · 쓸 수 있는 모델 ${models.length}개</span>`;
    } catch (e) {
      statusEl.innerHTML = `<span class="st-bad">❌ ${esc(explainError(e))}</span>`;
    }
  }

  // ---------- 동기화 카드 ----------
  const syncCard = $('#syncCard', root);
  async function renderSync() {
    const st = sync.getState();
    const cfg = await sync.currentConfig();
    const fromFile = !s.firebaseConfig && !!window.APP_CONFIG?.firebase;
    if (!cfg) {
      syncCard.innerHTML = `
        <p class="small">PC와 휴대폰에서 같은 문제집·오답 기록을 쓰려면 무료 Firebase 프로젝트를 한 번 만들어 연결해요. (처음 한 번, 10분쯤)</p>
        <button type="button" class="btn btn-sm" data-act="guide">설정 방법 보기</button>
        <div class="field" style="margin-top:12px">
          <label for="fbcfg">Firebase 설정 붙여넣기</label>
          <textarea id="fbcfg" rows="6" placeholder="const firebaseConfig = {&#10;  apiKey: &quot;…&quot;,&#10;  authDomain: &quot;…&quot;,&#10;  projectId: &quot;…&quot;,&#10;  …&#10;};"></textarea>
        </div>
        <button type="button" class="btn btn-primary" data-act="save-fb">저장하고 연결</button>
        <p class="small muted" style="margin-top:8px">동기화 없이도 앱은 이 기기 안에서 그대로 동작해요.</p>`;
      return;
    }
    const proj = esc(cfg.projectId || '');
    if (!st.ready && st.status === 'error') {
      syncCard.innerHTML = `<div class="notice err">${esc(st.error)}</div>
        <div class="row"><button type="button" class="btn btn-sm" data-act="check-fb">연결 점검</button><button type="button" class="btn btn-sm" data-act="change-fb">Firebase 설정 다시 넣기</button></div>
        <div id="fbCheck" class="small stack" style="margin-top:8px"></div>`;
      return;
    }
    if (!st.user) {
      syncCard.innerHTML = `
        <p class="small">계정을 만들면 PC·휴대폰에서 같은 문제집과 오답 기록을 쓰고, 이 기기의 데이터가 지워져도 로그인해서 다시 불러올 수 있어요. <b>계정 없이도 모든 기능을 쓸 수 있어요.</b></p>
        ${st.error ? `<div class="notice err small">${esc(st.error)}</div>` : ''}
        <div class="field"><label for="email">이메일</label><input type="email" id="email" autocomplete="username"></div>
        <div class="field"><label for="pw">비밀번호 <span class="muted">(6자 이상)</span></label><input type="password" id="pw" autocomplete="current-password"></div>
        <div class="row">
          <button type="button" class="btn btn-primary" data-act="login">로그인</button>
          <button type="button" class="btn" data-act="signup">계정 만들기</button>
          <button type="button" class="btn btn-ghost btn-sm" data-act="reset-pw">비밀번호 재설정 메일</button>
        </div>
        <p class="small muted" style="margin-top:8px">처음이면 [계정 만들기]를 누르세요. 다른 기기에서는 같은 이메일로 로그인만 하면 돼요.</p>
        <p class="small muted">계정을 만들면 <a href="privacy.html" target="_blank" rel="noopener">개인정보처리방침</a>(이메일과 동기화 데이터를 Firebase 서버에 저장)에 동의하는 것으로 봐요.</p>
        ${syncAdvanced(proj, fromFile, '<button type="button" class="btn btn-sm" data-act="check-fb">콘솔 설정 점검</button>')}`;
      return;
    }
    const statusText = { syncing: '동기화 중…', ok: '동기화됨', error: '오류', offline: '오프라인', 'signed-out': '로그아웃' }[st.status] || st.status;
    syncCard.innerHTML = `
      <p>✅ <b>${esc(st.user.email)}</b> 로그인됨</p>
      <div class="small muted">상태: ${statusText} · 마지막 동기화 ${st.lastSync ? fmtAgo(st.lastSync) : '-'}${st.pending ? ` · 보낼 변경 ${st.pending}개` : ''}</div>
      ${st.error ? `<div class="notice err small" style="margin-top:8px">${esc(st.error)}</div>` : ''}
      <div class="row" style="margin-top:10px">
        <button type="button" class="btn btn-primary btn-sm" data-act="sync-now" ${st.status === 'syncing' ? 'disabled' : ''}>지금 동기화</button>
        <button type="button" class="btn btn-sm" data-act="logout">로그아웃</button>
      </div>
      <label class="check"><input type="checkbox" id="syncKey" ${s.syncKey ? 'checked' : ''}><span>API 키(Gemini·Claude)도 동기화 <span class="small muted">(동기화 서버(Firebase)에 같이 저장돼서 다른 기기에서 키를 다시 안 넣어도 돼요)</span></span></label>
      ${syncAdvanced(proj, fromFile, '<button type="button" class="btn btn-sm" data-act="check-fb">연결 점검</button>', `
        <div class="small">보안 규칙</div>
        <pre class="code">${esc(sync.RULES)}</pre>
        <div class="small">내 사용자 ID: <code>${esc(st.user.uid)}</code></div>`)}
      <hr>
      <button type="button" class="btn btn-danger btn-sm" data-act="delete-account">계정 삭제</button>`;
  }
  // 고급 메뉴: 연결 점검, 내 Firebase 프로젝트로 바꾸기 등 — 대부분은 안 써도 되니 접어 둠 (다시 그려도 펼친 상태 유지)
  let syncAdvOpen = false;
  function syncAdvanced(proj, fromFile, checkBtn, extra = '') {
    return `
      <details class="sync-adv" ${syncAdvOpen ? 'open' : ''}>
        <summary class="small muted">고급: 연결 점검 · 내 Firebase 프로젝트 쓰기</summary>
        <p class="small muted">지금 연결된 Firebase 프로젝트: <b>${proj}</b>${fromFile ? ' (config.js에 들어 있는 설정)' : ''}</p>
        ${extra}
        <div class="row">${checkBtn}<button type="button" class="btn btn-ghost btn-sm" data-act="change-fb">Firebase 설정 바꾸기·끄기</button></div>
        <div id="fbCheck" class="small stack" style="margin-top:8px"></div>
      </details>`;
  }
  syncCard.addEventListener('toggle', (e) => { if (e.target.classList?.contains('sync-adv')) syncAdvOpen = e.target.open; }, true);
  await renderSync();
  const onSyncStatus = () => { if (!syncCard.contains(document.activeElement) || document.activeElement === document.body) renderSync(); };
  sync.syncEvents.addEventListener('status', onSyncStatus);

  // ---------- 저장공간 ----------
  db.storageInfo().then(({ usage, quota, persisted }) => {
    const mb = (n) => (n / 1024 / 1024).toFixed(n > 1024 * 1024 * 100 ? 0 : 1);
    const el = $('#storage', root);
    if (el) el.innerHTML = `이 기기 사용량 ${mb(usage)}MB${quota ? ` / ${mb(quota)}MB` : ''} · ${persisted ? '영구 저장 허용됨' : '저장공간이 모자라면 브라우저가 지울 수 있어요 (홈 화면에 추가하거나 동기화를 켜 두면 안전해요)'}`;
  });

  // ---------- 이벤트 ----------
  root.addEventListener('change', async (e) => {
    const id = e.target.id;
    if (id === 'model') s = await db.updateSettings({ model: e.target.value });
    else if (id === 'fallback') s = await db.updateSettings({ fallbackModel: e.target.value });
    else if (id === 'autoFallback') s = await db.updateSettings({ autoFallback: e.target.checked });
    else if (id === 'wrongRule') s = await db.updateSettings({ wrongRule: Number(e.target.value) });
    else if (id === 'instantGrade') s = await db.updateSettings({ instantGrade: e.target.checked });
    else if (id === 'showExplain') s = await db.updateSettings({ showExplainOnCorrect: e.target.checked });
    else if (id === 'showTimer') s = await db.updateSettings({ showTimer: e.target.checked });
    else if (id === 'shuffleChoices') s = await db.updateSettings({ shuffleChoices: e.target.checked });
    else if (id === 'askProvider') s = await db.updateSettings({ askProvider: e.target.value });
    else if (id === 'claudeModel') s = await db.updateSettings({ claudeModel: e.target.value });
    else if (id === 'syncKey') {
      s = await db.updateSettings({ syncKey: e.target.checked });
      toast(e.target.checked ? 'API 키도 동기화할게요' : 'API 키는 이 기기에만 둘게요');
    } else return;
    if (id !== 'syncKey') toast('저장했어요');
  });

  root.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'toggle-key') {
      const input = $('#key', root);
      input.type = input.type === 'password' ? 'text' : 'password';
      b.textContent = input.type === 'password' ? '보기' : '숨기기';
    } else if (act === 'save-key') {
      b.disabled = true;
      await checkKey();
      b.disabled = false;
    } else if (act === 'toggle-ckey') {
      const input = $('#ckey', root);
      input.type = input.type === 'password' ? 'text' : 'password';
      b.textContent = input.type === 'password' ? '보기' : '숨기기';
    } else if (act === 'save-ckey') {
      b.disabled = true;
      await checkClaudeKey();
      b.disabled = false;
    } else if (act === 'guide') {
      showGuide();
    } else if (act === 'save-fb') {
      const cfg = sync.parseFirebaseConfig($('#fbcfg', root).value);
      if (!cfg) { toast('apiKey와 projectId가 들어 있는 설정을 붙여 넣어 주세요', 'err', 3500); return; }
      await db.updateSettings({ firebaseConfig: cfg });
      toast('저장했어요. 다시 시작할게요');
      setTimeout(() => location.reload(), 600);
    } else if (act === 'change-fb') {
      changeFirebase();
    } else if (act === 'check-fb') {
      const box = $('#fbCheck', root);
      if (!box) return;
      b.disabled = true;
      box.innerHTML = '<span class="muted">점검 중…</span>';
      box.innerHTML = setupReport(await sync.checkSetup());
      b.disabled = false;
    } else if (act === 'login' || act === 'signup') {
      const email = $('#email', root).value;
      const pw = $('#pw', root).value;
      if (!email || !pw) { toast('이메일과 비밀번호를 넣어 주세요', 'err'); return; }
      b.disabled = true;
      try {
        if (act === 'login') await sync.signIn(email, pw);
        else await sync.signUp(email, pw);
        toast(act === 'login' ? '로그인했어요. 동기화를 시작해요' : '계정을 만들었어요. 동기화를 시작해요', 'ok');
      } catch (err) {
        toast(err.message, 'err', 4500);
        b.disabled = false;
      }
    } else if (act === 'reset-pw') {
      const email = $('#email', root).value;
      if (!email) { toast('이메일을 먼저 넣어 주세요', 'err'); return; }
      try { await sync.resetPassword(email); toast('비밀번호 재설정 메일을 보냈어요', 'ok'); } catch (err) { toast(err.message, 'err', 4000); }
    } else if (act === 'logout') {
      if (await confirmDialog('로그아웃할까요? 이 기기의 데이터는 그대로 남고, 다시 로그인하면 이어서 동기화돼요.', { ok: '로그아웃' })) {
        await sync.signOutUser();
      }
    } else if (act === 'delete-account') {
      deleteAccountFlow();
    } else if (act === 'sync-now') {
      b.disabled = true;
      const ok = await sync.syncNow();
      toast(ok ? '동기화했어요' : '동기화하지 못했어요', ok ? 'ok' : 'err');
      renderSync();
    } else if (act === 'export') {
      const data = await db.exportBackup({ includeKey: $('#exportKey', root).checked });
      const d = new Date();
      const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
      downloadFile(`시험판-백업-${stamp}.json`, JSON.stringify(data));
      toast('백업 파일을 저장했어요', 'ok');
    } else if (act === 'import') {
      const [file] = await pickFiles({ accept: '.json,application/json' });
      if (!file) return;
      try {
        const data = JSON.parse(decodeText(await file.arrayBuffer()));
        if (data?.format === 'siheompan-backup') {
          const c = await db.importBackup(data);
          toast(`합쳤어요 · 문제집 ${c.sets} · 문제 ${c.problems} · 기록 ${c.stats}`, 'ok', 3500);
        } else {
          await db.importSetJson(data, file.name.replace(/\.json$/i, ''));
          toast('문제집을 가져왔어요', 'ok');
        }
      } catch (err) {
        toast('가져오지 못했어요: ' + err.message, 'err', 4000);
      }
    } else if (act === 'wipe') {
      const st = sync.getState();
      const msg = st.user
        ? '이 기기에 저장된 문제집·기록·설정을 모두 지울까요?\n서버(Firebase)에 있는 데이터는 남아 있어서, 다시 로그인하면 내려받아요.'
        : '이 기기에 저장된 문제집·기록·설정을 모두 지울까요?\n동기화나 백업을 안 했다면 되돌릴 수 없어요.';
      if (await confirmDialog(msg, { ok: '모두 지우기', danger: true })) {
        await sync.signOutUser().catch(() => {});
        await db.clearEverything();
        location.hash = '#/';
        location.reload();
      }
    } else if (act === 'install') {
      promptInstall();
    } else if (act === 'share') {
      // 친구에게 앱 주소 알려 주기: 휴대폰은 공유 창(카톡 등), 안 되면 주소 복사
      const url = location.origin + location.pathname;
      const data = { title: '시험판 — 문제집 풀이 앱', text: '문제집을 넣으면 한 문제씩 풀고 바로 채점·해설·오답노트까지 해 주는 무료 앱이에요.', url };
      if (navigator.share && navigator.canShare?.(data) !== false) {
        try { await navigator.share(data); return; } catch (err) { if (err?.name === 'AbortError') return; }
      }
      if (await copyText(url)) toast('앱 주소를 복사했어요. 카톡이나 문자에 붙여넣어 보내 주세요', 'ok', 4000);
      else toast(`복사하지 못했어요. 이 주소를 알려 주세요: ${url}`, 'err', 6000);
    } else if (act === 'update') {
      try {
        const reg = await navigator.serviceWorker?.getRegistration();
        await reg?.update();
      } catch { /* 무시 */ }
      location.reload();
    }
  });

  async function deleteAccountFlow() {
    const st = sync.getState();
    if (!st.user) return;
    const ok = await confirmDialog(
      `${st.user.email} 계정을 지울까요?\n\n`
      + '• 동기화 서버(Firebase)에 저장된 문제집·풀이 기록·필기·설정과 계정이 지워지고, 되돌릴 수 없어요.\n'
      + '• 이 기기에 있는 문제집과 기록은 그대로 남아요. 다른 기기에 있는 것도 그 기기에 남아요.\n'
      + '• 다른 기기에도 이 계정으로 로그인해 두었다면, 그 기기에서 먼저 로그아웃해 주세요.',
      { title: '계정 삭제', ok: '계속', danger: true },
    );
    if (!ok) return;
    const pw = await openModal({
      title: '비밀번호 확인',
      body: '<input type="password" class="prompt-input" autocomplete="current-password" aria-label="비밀번호"><div class="small muted" style="margin-top:6px">본인 확인을 위해 이 계정의 비밀번호를 넣어 주세요.</div>',
      actions: [
        { label: '취소', value: null },
        { label: '계정 삭제', danger: true, value: (b) => b.querySelector('.prompt-input').value },
      ],
      onMount: (b, close) => {
        const input = b.querySelector('.prompt-input');
        input.focus();
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') close(input.value); });
      },
    });
    if (pw === null || pw === undefined) return;
    if (!pw) { toast('비밀번호를 넣어 주세요', 'err'); return; }
    let closeBusy = null;
    openModal({
      body: '<p>계정을 지우는 중이에요… 끝날 때까지 이 창을 닫지 말아 주세요.</p>',
      actions: [],
      dismissible: false,
      onMount: (_, close) => { closeBusy = close; },
    });
    try {
      await sync.deleteAccount(pw);
      toast('계정을 지웠어요. 이 기기의 문제집은 그대로 있어요', 'ok', 4500);
    } catch (err) {
      toast(err.message, 'err', 5000);
    } finally {
      closeBusy?.(null);
    }
    renderSync();
  }

  async function changeFirebase() {
    const cur = await sync.currentConfig();
    const fromFile = !s.firebaseConfig && !!window.APP_CONFIG?.firebase;
    const v = await openModal({
      title: 'Firebase 설정',
      body: `
        <div class="field"><label>firebaseConfig</label><textarea class="cfg" rows="7">${esc(cur ? JSON.stringify(cur, null, 2) : '')}</textarea></div>
        ${fromFile ? '<p class="small muted">지금은 config.js 파일의 설정을 쓰고 있어요. 여기서 저장하면 이 기기에서는 이 설정이 우선해요.</p>' : ''}`,
      actions: [
        { label: '동기화 끄기', danger: true, value: 'off' },
        { label: '취소', value: null },
        { label: '저장', primary: true, value: (body) => body.querySelector('.cfg').value },
      ],
    });
    if (v === null || v === undefined) return;
    if (v === 'off') {
      await sync.signOutUser().catch(() => {});
      await db.updateSettings({ firebaseConfig: null });
      toast(fromFile ? 'config.js의 설정은 파일에서 지워야 완전히 꺼져요' : '동기화를 껐어요', 'ok', 3500);
      setTimeout(() => location.reload(), 900);
      return;
    }
    const cfg = sync.parseFirebaseConfig(v);
    if (!cfg) { toast('설정을 읽지 못했어요', 'err'); return; }
    await db.updateSettings({ firebaseConfig: cfg });
    location.reload();
  }

  return () => sync.syncEvents.removeEventListener('status', onSyncStatus);
}

function setupReport(r) {
  const AUTH = {
    ok: '✅ Authentication 켜짐',
    'not-started': '❌ Authentication이 아직 시작되지 않았어요 → 콘솔에서 [Authentication → 시작하기] 후 [이메일/비밀번호]를 사용 설정해 주세요',
    'bad-key': '❌ apiKey가 올바르지 않아요 → 콘솔의 firebaseConfig를 다시 복사해 붙여넣어 주세요',
    network: '⚠️ 인터넷 연결을 확인해 주세요',
    'no-config': '❌ Firebase 설정이 아직 없어요',
    error: '⚠️ Authentication 상태를 확인하지 못했어요',
  };
  const STORE = {
    ok: '✅ Firestore 데이터베이스 있음',
    missing: '❌ Firestore 데이터베이스가 아직 없어요 → 콘솔에서 [Firestore Database → 데이터베이스 만들기]',
    'bad-key': '',
    'bad-project': '❌ projectId가 맞지 않거나 프로젝트를 찾을 수 없어요 → 콘솔의 firebaseConfig를 다시 복사해 붙여넣어 주세요',
    network: '',
    'no-config': '',
    error: '⚠️ Firestore 상태를 확인하지 못했어요',
  };
  if (r.auth === 'bad-key' && r.firestore === 'bad-project') r = { ...r, firestore: 'bad-key' }; // 같은 원인은 한 번만 표시
  const RULES = {
    locked: '✅ 보안 규칙: 로그인 없이는 아무도 못 읽어요',
    open: '⚠️ 보안 규칙이 열려 있어서 누구나 읽을 수 있어요 → [규칙] 탭에 안내된 규칙을 붙여넣고 [게시]해 주세요',
  };
  const lines = [AUTH[r.auth], STORE[r.firestore], r.rules ? RULES[r.rules] : ''].filter(Boolean);
  if (r.auth === 'ok' && r.firestore === 'ok') lines.push('<span class="muted">이메일/비밀번호 로그인이 켜졌는지는 [계정 만들기]를 눌러 보면 확인돼요.</span>');
  lines.push(...r.detail.map((d) => `<span class="muted">${esc(d)}</span>`));
  return lines.map((l) => `<div>${l}</div>`).join('');
}

function showGuide() {
  const body = document.createElement('div');
  body.innerHTML = `
    <ol class="guide small">
      <li><a href="https://console.firebase.google.com/" target="_blank" rel="noopener">Firebase 콘솔</a>에 구글 계정으로 들어가 <b>프로젝트 만들기</b> (이름은 자유, Google 애널리틱스는 꺼도 돼요)</li>
      <li>왼쪽 메뉴 <b>빌드 → Authentication → 시작하기</b> → 로그인 방법에서 <b>이메일/비밀번호</b>를 사용 설정하고 저장</li>
      <li><b>빌드 → Firestore Database → 데이터베이스 만들기</b> → 위치는 <code>asia-northeast3 (서울)</code>, <b>프로덕션 모드</b>로 시작 (버전을 물으면 기본값)</li>
      <li>Firestore의 <b>규칙</b> 탭에 아래 내용을 통째로 붙여 넣고 <b>게시</b>
        <pre class="code">${esc(sync.RULES)}</pre>
        <button type="button" class="btn btn-sm" data-copy>규칙 복사</button></li>
      <li>톱니바퀴 → <b>프로젝트 설정</b> → 아래쪽 <b>내 앱</b>에서 웹 아이콘(<code>&lt;/&gt;</code>) → 앱 닉네임 입력 → <b>앱 등록</b> (호스팅은 체크하지 않아도 돼요)</li>
      <li>나오는 <code>const firebaseConfig = { … }</code> 부분을 복사해서 이 앱의 <b>Firebase 설정 붙여넣기</b> 칸에 넣고 저장</li>
      <li>이메일·비밀번호로 <b>계정 만들기</b> → 다른 기기에서는 같은 계정으로 <b>로그인</b>만 하면 끝!</li>
    </ol>
    <p class="small muted">무료(Spark) 요금제로 충분해요: 저장 1GB, 하루 읽기 5만·쓰기 2만 회. 결제 수단을 등록하지 않으면 요금이 나가지 않아요.<br>원본 PDF는 용량 때문에 동기화하지 않고 처음 올린 기기에만 남아요(문제·그림·기록은 동기화돼요).</p>`;
  body.querySelector('[data-copy]').addEventListener('click', async () => {
    toast((await copyText(sync.RULES)) ? '복사했어요' : '복사하지 못했어요');
  });
  openModal({ title: 'Firebase 동기화 설정 방법', body, wide: true, actions: [{ label: '닫기', value: null, primary: true }] });
}

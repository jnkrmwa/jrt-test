// JRT App - installable web app. Talks to the Apps Script API (config.js). Keeps only a session token, never the password.
(function () {
  'use strict';
  const $ = s => document.querySelector(s);
  const view = $('#view');
  let me = null, fundView = 'temple', tab = 'home', expTower = null, reqById = {}, balMonth = '', adminView = 'members', memberFilter = 'all', upiPrefill = null, apOpen = false;

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const rupees = n => '₹ ' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  // storage names: the main app keeps its jrt_ names; a test copy (config.js JRT_INSTANCE, e.g. 'prodtest') gets
  // its own, so both on the same site never share a login
  const K = n => 'jrt_' + (window.JRT_INSTANCE ? window.JRT_INSTANCE + '_' : '') + n;
  const token = () => localStorage.getItem(K('token')) || '';

  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(() => { t.hidden = true; }, 3500);
  }

  // Fast pages: what a page only READS is kept (this phone, this login) and shown at once next time; a fresh copy
  // loads quietly behind it and the page is redrawn if anything changed. Any save clears it all, so the page after
  // a change is always fresh. Google takes 2-3 s for every call - this hides that wait when moving between pages.
  const API_READ = new Set(['me', 'myPayments', 'notices', 'myDues', 'myTasks', 'expenseRequests', 'expenses', 'collections',
    'collectionsHistory', 'balance', 'dues', 'fund', 'buildingTasks', 'buildingLog', 'buildingServices', 'buildingTemplates',
    'buildingActivity', 'gateMine', 'maintNotes', 'adminNotices', 'adminScheduled', 'autoPay', 'adminMembers', 'activity']);
  const API_NOCLEAR = new Set(['buildingTaskPhoto', 'noticeImage', 'receipt', 'gateAskNow', 'gateBoard', 'gateLog', 'gateAskStatus', 'gateCheck', 'gateFlat',
    'gateCompanies', 'expenseForm', 'requestCode', 'statementStatus']);                     // reads that are not kept - they change nothing
  const API_FRESH_MS = 5e3, API_KEEP_MS = 3 * 864e5;                   // no re-check within 5 s; nothing older than 3 days is shown
  const apiCKey = (action, data) => K('c_') + String(token() || '').slice(-12) + '|' + action + '|' + JSON.stringify(data || {});
  function apiCacheClear() { Object.keys(localStorage).filter(k => k.startsWith(K('c_'))).forEach(k => localStorage.removeItem(k)); }
  let apiGen = 0, apiRedraw = null;                                       // apiGen: +1 on every page change / save
  // the reads each page makes are remembered (per login), so after the app opens - and after a save - they are
  // fetched in the background, a few at a time: the first tap on a page then shows it at once too
  const apiPlanKey = () => K('plan_') + String(token() || '').slice(-12);
  let apiPlan = null, apiWarmT = null;
  function apiRemember(action, data) {
    if (!apiPlan) { try { apiPlan = JSON.parse(localStorage.getItem(apiPlanKey()) || '{}'); } catch (e) { apiPlan = {}; } }
    const k = action + '|' + JSON.stringify(data || {});
    if (apiPlan[k]) return;
    apiPlan[k] = 1; const ks = Object.keys(apiPlan); if (ks.length > 30) delete apiPlan[ks[0]];   // e.g. months looked at once: the oldest go
    try { localStorage.setItem(apiPlanKey(), JSON.stringify(apiPlan)); } catch (e) { /* only a hint */ }
  }
  function apiWarm(delay) {
    clearTimeout(apiWarmT);
    apiWarmT = setTimeout(async () => {
      if (!token() || document.visibilityState === 'hidden') return;
      if (!apiPlan) apiRemember('me', {});
      const todo = Object.keys(apiPlan).filter(k => { const i = k.indexOf('|'), key = apiCKey(k.slice(0, i), JSON.parse(k.slice(i + 1)));
        try { const c = JSON.parse(localStorage.getItem(key) || 'null'); return !c || Date.now() - c.at > 120e3; } catch (e) { return true; } });
      const one = async () => { for (let k; (k = todo.shift());) { const i = k.indexOf('|'), a = k.slice(0, i), d = JSON.parse(k.slice(i + 1));
        try { const s = JSON.stringify(await apiNet(a, d)); apiPut(apiCKey(a, d), s); } catch (e) { if (/LOGIN|log in/i.test(e.message)) return; delete apiPlan[k]; } } };
      await Promise.all([one(), one(), one()]);                           // 3 at a time - Google is slow, not busy
    }, delay);
  }
  async function api(action, data) {
    if (API_READ.has(action)) apiRemember(action, data);
    if (!API_READ.has(action)) { const r = await apiNet(action, data); if (!API_NOCLEAR.has(action)) { apiCacheClear(); apiGen++; apiWarm(4e3); } return r; }
    const key = apiCKey(action, data);
    let c = null; try { c = JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) { /* none */ }
    if (c && Date.now() - c.at < API_KEEP_MS) {
      if (Date.now() - c.at > API_FRESH_MS) {
        const gen = apiGen, page = tab;
        apiNet(action, data).then(d => {
          const s = JSON.stringify(d); apiPut(key, s);
          if (s === c.s) return;
          if (action === 'me') { if (me) Object.assign(me, d); return; }
          clearTimeout(apiRedraw);                                        // redraw once, after the other calls of this page are in
          apiRedraw = setTimeout(() => {
            if (gen === apiGen && page === tab && apiIdle()) show(tab, true);
          }, 250);
        }).catch(() => { /* keep showing the copy */ });
      }
      return JSON.parse(c.s);
    }
    const d = await apiNet(action, data); apiPut(key, JSON.stringify(d)); return d;
  }
  // safe to redraw the page: it is still the page show() drew (not a form opened from it), nothing is being typed,
  // and no popup is open except an idle task popup (it is drawn again with the new data)
  let showSeq = 0;
  function apiIdle() {
    const a = document.activeElement;
    if (a && /INPUT|TEXTAREA|SELECT/.test(a.tagName)) return false;
    if (!view.querySelector('[data-shown="' + showSeq + '"]')) return false;
    return [...document.querySelectorAll('.modal')].every(m => { if (!m.classList.contains('tmodal')) return false;
      const i = m.querySelector('[data-cnew]'), p = m.querySelector('[data-cprev]'); return !(i && i.value.trim()) && !(p && !p.hidden); });
  }
  function apiPut(key, s) {
    if (s.length > 400e3) return;                                         // a very large answer is not kept
    try { localStorage.setItem(key, JSON.stringify({ at: Date.now(), s })); }
    catch (e) { apiCacheClear(); }                                        // phone storage full: start again
  }
  async function apiNet(action, data) {
    if (!window.JRT_API_URL) throw new Error('App is not configured yet');
    const res = await fetch(window.JRT_API_URL, {
      method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(Object.assign({ action, token: token() }, data || {})),
    });
    // Google sometimes answers with an HTML error page (e.g. right after a new version is published)
    const text = await res.text();
    let j;
    try { j = JSON.parse(text); } catch (e) {
      throw new Error('The server did not answer properly. Please check the list - your change may already be saved - then try again.');
    }
    if (!j.ok) {
      if (j.error === 'LOGIN') { logoutLocal(); throw new Error('Please log in again'); }
      throw new Error(j.error || 'Something went wrong');
    }
    return j.data;
  }

  // ---------------------------------------------------------------- login screens
  function showLogin(msg) {
    $('#topbar').hidden = true; $('#tabs').hidden = true;
    view.innerHTML = `
      <div class="login-logo">🏢</div>
      <h1 class="center">Janaki Rama Towers</h1>
      <div class="card">
        <label for="lid">Flat code</label>
        <input id="lid" placeholder="T1-101" autocapitalize="characters" autocomplete="username" value="${esc(localStorage.getItem(K('last')) || '')}">
        <label for="pwd">Password</label>
        <input id="pwd" type="password" autocomplete="current-password">
        <button class="btn" id="go">Log in</button>
        <div class="err" id="err">${esc(msg || '')}</div>
      </div>
      <div class="card">
        <p class="muted">New here, or forgot your password?</p>
        <button class="btn secondary" id="first">📲 Get a code on WhatsApp</button>
      </div>
      <p class="muted center">Your flat code is T1 or T2, a dash, and your flat number - for example T1-101.<br>Tenants: add -T, for example T1-101-T.</p>
      <div id="installBox"></div>`;
    renderInstall();
    $('#go').onclick = async () => {
      const b = $('#go'); b.disabled = true; $('#err').textContent = '';
      try {
        const r = await api('login', { loginId: $('#lid').value, password: $('#pwd').value });
        signedIn(r);
      } catch (e) { $('#err').textContent = e.message; } finally { b.disabled = false; }
    };
    $('#pwd').onkeydown = e => { if (e.key === 'Enter') $('#go').click(); };
    $('#first').onclick = () => showRequestCode($('#lid').value);
  }

  function showRequestCode(prefill) {
    view.innerHTML = `
      <h1>Set your password</h1>
      <div class="card">
        <p class="muted">We will send a 6-digit code on WhatsApp to the mobile number registered for your flat.</p>
        <label for="lid">Flat code</label>
        <input id="lid" placeholder="T1-101" autocapitalize="characters" value="${esc(prefill || '')}">
        <button class="btn" id="send">Send code</button>
        <div class="err" id="err"></div>
      </div>
      <button class="btn secondary" id="back">Back to log in</button>`;
    $('#back').onclick = () => showLogin();
    $('#send').onclick = async () => {
      const b = $('#send'); b.disabled = true; $('#err').textContent = '';
      try {
        const r = await api('requestCode', { loginId: $('#lid').value });
        showSetPassword($('#lid').value, r);
      } catch (e) { $('#err').textContent = e.message; } finally { b.disabled = false; }
    };
  }

  function showSetPassword(loginId, info) {
    view.innerHTML = `
      <h1>Enter the code</h1>
      <div class="card">
        <p class="muted">Code sent on WhatsApp to ${esc(info.sentTo)}. It is valid for ${esc(info.minutes)} minutes.</p>
        <label for="code">6-digit code</label>
        <input id="code" inputmode="numeric" maxlength="6" autocomplete="one-time-code">
        <label for="p1">New password (at least 6 characters)</label>
        <input id="p1" type="password" autocomplete="new-password">
        <label for="p2">Repeat new password</label>
        <input id="p2" type="password" autocomplete="new-password">
        <button class="btn" id="save">Save and log in</button>
        <div class="err" id="err"></div>
      </div>
      <button class="btn secondary" id="back">Back</button>`;
    $('#back').onclick = () => showRequestCode(loginId);
    $('#save').onclick = async () => {
      $('#err').textContent = '';
      if ($('#p1').value !== $('#p2').value) { $('#err').textContent = 'The two passwords are not the same.'; return; }
      const b = $('#save'); b.disabled = true;
      try {
        const r = await api('setPassword', { loginId, code: $('#code').value, password: $('#p1').value });
        toast('Password saved ✅'); signedIn(r);
      } catch (e) { $('#err').textContent = e.message; } finally { b.disabled = false; }
    };
  }

  function signedIn(r) {
    localStorage.setItem(K('token'), r.token);
    localStorage.setItem(K('last'), r.me.loginId);
    me = r.me; startApp();
  }

  function logoutLocal() { localStorage.removeItem(apiPlanKey()); apiPlan = null; localStorage.removeItem(K('token')); apiCacheClear(); me = null; setTheme(''); }

  // tower colours: T1 blue, T2 green. body = own tower (top bar, tabs, phone status bar); #view = tower shown
  const THEME_COLOR = { T1: '#2962a8', T2: '#34654f' };
  function setTheme(tower) {
    if (tower) { document.body.dataset.tower = tower; view.dataset.tower = tower; }
    else { delete document.body.dataset.tower; delete view.dataset.tower; }
    const m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute('content', THEME_COLOR[tower] || '#1f3864');
  }

  // ---------------------------------------------------------------- main app
  function startApp() {
    if (me.isSecurity) return startGuard();                 // gate phone: guard screens only
    $('#topbar').hidden = false; $('#tabs').hidden = false;
    $('#whoName').textContent = me.name || me.loginId;
    $('#whoFlat').textContent = me.name ? me.loginId : '';
    $('#modeBadge').hidden = me.mode !== 'mock' && !window.JRT_INSTANCE;
    if (window.JRT_INSTANCE) $('#modeBadge').textContent = me.mode === 'prod' ? 'PROD TEST' : String(window.JRT_INSTANCE).toUpperCase();
    expTower = me.tower;
    setTheme(me.tower);
    if (!me.isTenant) { ['myPayments', 'notices'].forEach(a => apiRemember(a, {}));   // the main pages, before they are first opened
      if (me.building) { apiRemember('buildingLog', { tower: me.tower }); apiRemember('buildingTasks', { tower: me.tower }); apiRemember('buildingServices', {}); } }
    apiWarm(3e3);                                           // the other pages, in the background
    setTimeout(checkGateAsk, 400);                          // a delivery waiting at the gate: its answer screen first
    $('#tabs [data-tab="admin"]').hidden = !me.isAdmin;
    $('#tabs [data-tab="dues"]').hidden = !((me.groups || []).includes('Association') && !me.isAdmin);   // Association: own tower (admins: Admin > Dues)
    $('#tabs [data-tab="bank"]').hidden = !(me.canUploadStatement || me.canAutoPay);   // Association: only the auto-pay reminders
    // tenant login (T1-110-T): no Balance sheet, Expenses or Temple (the server refuses them too)
    ['balance', 'expenses', 'temple'].forEach(t => { $('#tabs [data-tab="' + t + '"]').hidden = !!me.isTenant; });
    // LegelIssueFlats (Setup): no Balance sheet / Expenses for this flat (the server refuses them too)
    if (me.finance === false) ['balance', 'expenses'].forEach(t => { $('#tabs [data-tab="' + t + '"]').hidden = true; });
    $('#tabs [data-tab="gate"]').hidden = !me.gate;
    $('#tabs [data-tab="building"]').hidden = !me.building;     // only once the server has the Building tab (me.building)          // only once the server has the gate pass (me.gate)
    fitTabs();
    openLink((location.hash || '').slice(1));             // opened from a popup / WhatsApp link: #notices / #building-services-plumber
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
    pushRefresh();
  }

  document.querySelectorAll('#tabs button').forEach(b => b.onclick = () => show(b.dataset.tab));
  // all tabs on screen, no sideways scrolling: one row up to 6 tabs, else two even rows (admin 10 = 5+5, member 8 = 4+4);
  // the page keeps enough room at the bottom so the last card is not hidden behind the tabs
  function fitTabs() {
    const n = [...document.querySelectorAll('#tabs button')].filter(b => !b.hidden).length || 1;
    const tabs = $('#tabs');
    tabs.style.setProperty('--cols', n <= 6 ? n : Math.ceil(n / 2));
    requestAnimationFrame(() => {
      // a single word wider than its tab (e.g. "Maintenance" on a narrow phone): shrink that label instead of breaking the word
      tabs.querySelectorAll('button').forEach(b => {
        if (b.hidden) return;
        b.style.fontSize = '';
        for (let fs = 11; fs > 8 && b.scrollWidth > b.clientWidth + 1; fs -= 0.5) b.style.fontSize = fs + 'px';
      });
      const h = tabs.offsetHeight; if (h) document.documentElement.style.setProperty('--tabs-h', h + 'px');
    });
  }
  window.addEventListener('resize', fitTabs);
  $('#logoutBtn').onclick = async () => {
    await pushOff();
    try { await api('logout'); } catch (e) { /* ignore */ }
    logoutLocal(); showLogin('Logged out.');
  };

  // the app version = the name of the offline copy (sw.js: jrt-shell-vNN), shown small at the bottom of Home
  async function appVersion() {
    try {                                                   // the members' app and the test copy share one site: take the copy holding OUR app.js
      const mine = new URL('app.js', location.href).href;
      for (const n of (await caches.keys()).filter(n => /^jrt-shell-v\d+$/.test(n)))
        if (await (await caches.open(n)).match(mine)) return n.replace(/^jrt-shell-/, '');
    } catch (e) { /* no offline copy */ }
    return '';
  }
  async function show(t, quiet) {                          // quiet: redraw with fresh data (no Loading…, keep the scroll)
    if (t !== 'expenses' && me && expTower && !me.towers.includes(expTower)) expTower = me.tower;   // bank team's other-tower view: Expenses only
    if (me && me.isSecurity) return startGuard();           // the gate login never sees member pages
    if (t === 'temple' && tab !== 'temple') fundView = 'temple';   // Temple page opens on Saibaba Temple
    if (!quiet) apiGen++;
    tab = t;
    const PAGE_TITLES = { home: '🏠 Home', payments: '💳 My Payments', grid: '✅ Maintenance', balance: '📒 Balance Sheet',
      expenses: '🧾 Expenses', notices: '📢 Notices', temple: '🛕 Temple', gate: '🚪 Gate', building: '🏢 Building', bank: '🏦 Bank Account', dues: '💰 Dues', admin: '🛠️ Admin' };
    $('#pageTitle').textContent = PAGE_TITLES[t] ? '· ' + PAGE_TITLES[t] : '';
    document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === t));
    fitTabs();                                              // the bold active label may need a smaller font
    const y = window.scrollY;
    if (!quiet) view.innerHTML = '<div class="spinner">Loading…</div>';
    view.dataset.tower = ['grid', 'balance', 'expenses', 'admin', 'building'].includes(t) ? (expTower || me.tower) : me.tower;
    try {
      if (t === 'home') await renderHome();
      if (t === 'payments') await renderPayments();
      if (t === 'expenses') await renderExpenses();
      if (t === 'grid') await renderGrid();
      if (t === 'balance') await renderBalance();
      if (t === 'admin') await renderAdmin();
      if (t === 'dues') await renderAdminDues('');
      if (t === 'bank') await renderBank();
      if (t === 'notices') await renderNotices();
      if (t === 'temple') await renderTemple();
      if (t === 'gate') await renderGate();
      if (t === 'building') await renderBuilding();
      if (view.firstElementChild) view.firstElementChild.dataset.shown = String(++showSeq);   // see apiIdle
      if (t === 'home') appVersion().then(v => { if (v && tab === 'home' && !view.querySelector('.appver')) view.insertAdjacentHTML('beforeend', `<p class="appver">App ${esc(v)}</p>`); });
      if (quiet) window.scrollTo(0, y);
    } catch (e) {
      if (quiet) return;                                    // a failed quiet redraw keeps the page as it is
      if (!token()) return showLogin(e.message);
      view.innerHTML = `<div class="card"><div class="err">${esc(e.message)}</div><button class="btn" id="retry">Try again</button></div>`;
      $('#retry').onclick = () => show(t);
    }
  }

  const statusChip = s => s === 'paid' ? '<span class="chip ok">✅ Paid</span>'
    : s === 'pending' ? '<span class="chip warn">⏳ Pending</span>' : '<span class="chip">–</span>';

  async function renderHome() {
    const [pay, notices, dues, q, mt] = await Promise.all([api('myPayments'), api('notices'), api('myDues').catch(() => null),
      me.canApproveExpense ? api('expenseRequests', {}).catch(() => null) : null,   // no tower = every tower I approve
      me.building ? api('myTasks').catch(() => null) : null]);
    // approvers: expenses waiting for MY decision (both towers for admins), with Approve / Reject right here
    const waiting = q ? q.pending.filter(x => x.canDecide) : [];
    waiting.forEach(x => { reqById[x.id] = x; });
    setBadge('expenses', waiting.length);
    const last = pay.payments[0];
    const unseen = noticeUnseen(notices);
    setBadge('notices', unseen.size);
    view.innerHTML = `
      <h1>Welcome, ${esc(me.name || me.loginId)}</h1>
      ${me.name ? `<p class="muted" style="margin-top:-10px">Flat ${esc(me.loginId)}</p>` : ''}
      ${(mt && mt.asks || []).map(t => `<div class="card mytask"><b>🤝 ${esc(t.from)} asks: can you do “${esc(t.title)}”?</b>
        <div class="muted" style="font-size:14px">${t.dueDay ? '🎯 Target ' + esc(t.dueDay) : ''}</div>
        <div class="actions" style="margin-top:8px"><button class="btn small ok" data-swyes="${esc(t.id)}">✅ Yes, I'll do it</button><button class="btn small secondary" data-swno="${esc(t.id)}">❌ Sorry, can't</button></div></div>`).join('')}
      ${(mt ? mt.tasks : []).map(t => `<div class="card mytask${t.late ? ' late' : ''}" data-mytask="${esc(t.id)}" role="button" tabindex="0"><div class="row"><div>
        <b>${t.turn ? '🔄 Your turn' : '📋 Your task'}: ${esc(t.title)}</b>
        <div class="muted" style="font-size:14px">${t.dueDay ? (t.late ? '🚩 Late - target was ' : '🎯 Target ') + esc(t.dueDay) : 'No target date yet'}${t.waiting ? '<br>🤝 Waiting for an answer from ' + esc(t.waiting) : ''}</div></div><span style="font-size:22px">›</span></div></div>`).join('')}
      <div class="card"><div class="row"><div><div class="muted">This month's maintenance</div>
        <div style="margin-top:6px">${statusChip(pay.thisMonth)}</div></div>
        <div class="center"><div class="muted">Last payment</div><div class="amt">${last ? rupees(last.amount) : '–'}</div>
        <div class="muted">${last ? esc(last.date) : ''}</div></div></div></div>
      ${waiting.length ? `<h2>🔔 Waiting for you (${waiting.length})</h2>
        <div class="card list">${waiting.map(x => reqCard(x, true, true)).join('')}</div>` : ''}
      ${duesCard(dues)}
      <h2>📢 Latest notices</h2>
      ${notices.length ? notices.slice(0, 3).map(n => noticeCard(n, false, unseen.has(n), true)).join('')
        + (notices.length > 3 ? '<button class="btn secondary" id="allNotices" style="margin-top:-4px;margin-bottom:12px">See all notices</button>' : '')
        : '<div class="card muted">No notices.</div>'}
      ${me.building ? '<button class="btn secondary" id="homeReport" style="width:100%;margin-bottom:12px">⚠️ Report a problem in the building</button>' : ''}
      <button class="btn secondary" id="homeVeh" style="width:100%;margin-bottom:12px">🚗 Vehicles</button>
      <div id="pushBox"></div>
      <div id="installBox"></div>`;
    if ($('#allNotices')) $('#allNotices').onclick = () => show('notices');
    view.querySelectorAll('.nshort').forEach(card => {                   // "Read more" only when the text is cut
      const t = card.querySelector('.ntext'), b = card.querySelector('.nmore');
      if (t.scrollHeight > t.clientHeight + 2) b.hidden = false;
      b.onclick = () => { const open = card.classList.toggle('nopen'); b.textContent = open ? 'Show less ▴' : 'Read more ▾'; };
    });
    if ($('#homeReport')) $('#homeReport').onclick = () => { bldSec = 'tasks'; bldReportNow = true; show('building'); };
    $('#homeVeh').onclick = () => openVehicles(false);
    [['swyes', 'swapYes', '🙏 Thank you! The task is yours.'], ['swno', 'swapNo', 'OK - they are told']].forEach(([k, op, msg]) =>
      view.querySelectorAll('[data-' + k + ']').forEach(b => b.onclick = async () => { b.disabled = true;
        try { await api('buildingTaskAction', { id: b.dataset[k], op }); toast(msg); } catch (e) { toast(e.message); }
        show('home'); }));
    view.querySelectorAll('[data-mytask]').forEach(el => {
      el.onclick = () => { bldSec = 'tasks'; bldTF = 'active'; bldTW = 'all'; bldOpenTask = el.dataset.mytask; expTower = me.tower; show('building'); };
      el.onkeydown = e => { if (e.key === 'Enter') el.onclick(); };
    });
    bindRequestButtons(() => show('home'));
    renderInstall();
    renderPush();
  }

  // small count on a tab button (e.g. expenses waiting for my approval); 0 removes it
  function setBadge(tabName, n) {
    const b = $('#tabs [data-tab="' + tabName + '"]');
    if (!b) return;
    let el = b.querySelector('.badge');
    if (!n) { if (el) el.remove(); return; }
    if (!el) { el = document.createElement('b'); el.className = 'badge'; b.appendChild(el); }
    el.textContent = n > 9 ? '9+' : String(n);
  }

  // pending maintenance of the member's own flat (last month still unpaid + this month not paid yet)
  // one-time levies (owners only, from myDues): Corpus Fund / Bore, shown while something is left
  const LEVIES = [['corpus', '🏦 Corpus Fund'], ['bore', '🚰 Bore motor amount']];
  const leviesDue = d => LEVIES.filter(([k]) => d && d[k] && d[k].left > 0).map(([k, label]) => Object.assign({ key: k, label }, d[k]));
  function duesCard(d) {
    if (!d || !d.known) return '';
    const flat = `<div class="muted" style="font-size:12px">Flat ${esc(me.flat || '')}</div>`;
    const lv = leviesDue(d);
    if (!d.items.length && !lv.length) return `<div class="card row"><span>✅ No pending dues${flat}</span><span class="muted">Thank you!</span></div>`;
    const later = `<div class="muted" style="margin-top:8px">Already paid? It shows here once the bank statement is updated.</div>`;
    const maint = !d.items.length ? '' : `<div class="card" style="border-left:4px solid var(--bad)">
      <div class="row"><div><b>⚠️ Maintenance due</b>${flat}</div><span class="amt out">${rupees(d.total)}</span></div>
      ${d.items.map(x => `<div class="row" style="margin-top:6px"><span>${esc(x.month)}${x.late ? ' <span class="chip bad">overdue</span>' : ''}</span>
        <span>${rupees(x.amount)}</span></div>`).join('')}
      ${upiPay(d.total, 'Maintenance ' + (me.flat || '') + ' ' + d.items.map(x => x.month).join(' + '))}${later}</div>`;
    // Corpus Fund / Bore: paid in parts, so the amount can be changed before the UPI app opens
    const levy = x => `<div class="card" style="border-left:4px solid var(--warn, #e8a33d)">
      <div class="row"><div><b>${x.label} due</b>${flat}</div><span class="amt out">${rupees(x.left)}</span></div>
      <div class="muted" style="margin-top:4px">Paid ${rupees(x.paid)} of ${rupees(x.due)}</div>
      ${upiPay(x.left, (x.key === 'corpus' ? 'Corpus Fund ' : 'Bore motor ') + (me.flat || ''), true)}${later}</div>`;
    return maint + lv.map(levy).join('');
  }

  // pay by UPI: the phone's UPI apps open with payee, amount and a note filled in (association account,
  // same UPI ID as the WhatsApp reminders); Copy works everywhere. edit = amount box (Corpus Fund instalments)
  const UPI_ID = 'janakiramawelfare@sbi', UPI_NAME = 'Janaki Rama Welfare Association';
  // 2027-01-01: UPI apps refuse payments opened from a upi://pay link to this (non-merchant) UPI ID (NPCI P2P intent
  // rule) -> Pay button hidden (user). true = show it again, e.g. once the association has a merchant UPI ID.
  const UPI_LINK = false;
  const showPay = () => UPI_LINK && isPhone();
  const upiLink = (amount, note) => 'upi://pay?pa=' + encodeURIComponent(UPI_ID) + '&pn=' + encodeURIComponent(UPI_NAME) +
    (amount > 0 ? '&am=' + Number(amount).toFixed(2) : '') + '&cu=INR&tn=' + encodeURIComponent(flatNote(note));
  // the UPI note = the flat number WITHOUT the hyphen, '1106' (user 2027-01-01: a '-' in the note may not be allowed);
  // the phone reads '1106' / '1-106' / 'T1106' in the note as flat 1-106 (jrt_maint note_flat)
  const flatNote = note => { const m = String(note).match(/\b(\d)-(\d{3})\b/); return m ? m[1] + m[2] : String(note).slice(0, 50); };
  function upiPay(amount, note, edit) {
    const box = edit ? `<div class="row" style="margin-top:10px;gap:8px;justify-content:flex-start"><label class="muted">Amount ₹</label>
        <input type="number" inputmode="numeric" min="1" step="1" value="${Number(amount)}" data-upiamt data-max="${Number(amount)}" style="width:120px"></div>
      <div class="muted" style="font-size:12px">Paying in parts? Change the amount (e.g. 5000) before you tap ${showPay() ? 'Pay' : 'Copy amount'}.</div>` : '';
    const flat = (String(note).match(/\b\d-\d{3}\b/) || [''])[0].replace('-', '');     // '1106': no hyphen in the note
    const or = `<div style="display:flex;align-items:center;gap:10px;margin:16px 0 12px"><hr style="flex:1;border:0;border-top:2px solid #999">
        <b style="font-size:20px">OR</b><hr style="flex:1;border:0;border-top:2px solid #999"></div>`;
    return `${box}<div data-qrbox data-amt="${Math.round(Number(amount) || 0)}" data-upinote="${esc(flatNote(note))}" style="text-align:center;margin-top:12px"></div>
      ${or}<div class="actions" style="margin-top:4px">
        ${showPay() ? `<a class="btn small ok" href="${esc(upiLink(amount, note))}" data-upinote="${esc(note)}"${edit ? ' data-upiedit' : ''}>💳 Pay ${edit ? '' : rupees(amount) + ' '}by UPI</a>` : ''}
        <button class="btn small ${showPay() ? 'secondary' : 'ok'}" data-copyupi>📋 Copy UPI ID</button>
        ${amount > 0 ? `<button class="btn small secondary" data-copyamt="${Math.round(Number(amount))}">📋 Copy amount</button>` : ''}</div>
      <div class="muted" style="margin-top:4px">UPI ID: <b>${esc(UPI_ID)}</b></div>
      <div class="muted" style="margin-top:6px;font-size:13px">${showPay() ? 'Or pay by UPI ID:' : 'To pay:'}<br>
        1️⃣ Tap <b>Copy UPI ID</b> → open PhonePe / GPay / Paytm → <b>Pay to UPI ID</b> → paste<br>
        2️⃣ Come back, tap <b>Copy amount</b> → paste it as the amount<br>
        3️⃣ Note: ${flat ? `<b>${esc(flat)}</b> (your flat number, no hyphen)` : 'your flat number, no hyphen (e.g. <b>1106</b>)'}<br>
        4️⃣ Check the name is <b>JANAKIRAMA WELFARE ASSOCIATION</b> before the PIN</div>`;
  }
  // Pay card QR (user 2027-01-01: a scanned QR works, the Pay link does not), shown at once: UPI ID + amount + note
  // (flat number) filled in. Scan it from another phone (a screenshot scanned from the gallery fails for this UPI ID).
  // Amount = the amount box if the card has one; redrawn when it changes.
  function drawQr(box) {
    const card = box.closest('.card'), amtBox = card && card.querySelector('[data-upiamt]');
    const amt = Math.round(Number(amtBox ? amtBox.value : box.dataset.amt) || 0);
    const link = 'upi://pay?pa=' + UPI_ID + '&pn=' + encodeURIComponent(UPI_NAME) + (amt > 0 ? '&am=' + amt.toFixed(2) : '') +
      '&cu=INR&tn=' + encodeURIComponent(box.dataset.upinote);
    const qr = qrcode(0, 'M'); qr.addData(link); qr.make();
    box.dataset.done = '1';
    box.innerHTML = `<div style="display:inline-block;background:#fff;padding:10px;border-radius:12px;width:170px;max-width:60%">${qr.createSvgTag({ cellSize: 6, margin: 2, scalable: true })}</div>
      <div class="muted" style="font-size:13px;margin-top:6px">${amt > 0 ? rupees(amt) + ' · ' : ''}note ${esc(box.dataset.upinote)}<br>
      Scan with PhonePe / GPay / Paytm from <b>another phone</b> (e.g. a family member's)<br>
      <b style="display:block;margin:4px 0">or</b>
      Take a <b>screenshot</b> of this QR → open your UPI app → <b>Scan</b> → 🖼️ gallery → pick the screenshot.</div>`;
  }
  let qrLib = null;
  const fillQrs = () => {
    const todo = document.querySelectorAll('[data-qrbox]:not([data-done])');
    if (!todo.length) return;
    if (typeof qrcode === 'function') return todo.forEach(drawQr);
    qrLib = qrLib || loadScript('lib/qrcode.js').then(fillQrs, () => todo.forEach(b => { b.dataset.done = '1'; b.nextElementSibling && b.nextElementSibling.remove(); }));
  };
  new MutationObserver(fillQrs).observe(document.body, { childList: true, subtree: true });
  // amount box: the Pay link and the QR follow it (empty or 0 = the UPI app asks for the amount)
  document.addEventListener('input', e => {
    const box = e.target.closest('[data-upiamt]');
    if (!box) return;
    const a = box.closest('.card').querySelector('[data-upiedit]');
    if (a) a.href = upiLink(Math.round(Number(box.value) || 0), a.dataset.upinote);
    const qb = box.closest('.card').querySelector('[data-qrbox]');
    if (qb && typeof qrcode === 'function') drawQr(qb);
  });
  // Copy amount: the amount box if the card has one (part payment), else the amount due - digits only, for pasting
  document.addEventListener('click', async e => {
    const b = e.target.closest('[data-copyamt]');
    if (!b) return;
    const box = b.closest('.card') && b.closest('.card').querySelector('[data-upiamt]');
    const amt = String(Math.round(Number(box ? box.value : b.dataset.copyamt) || 0));
    if (amt === '0') return toast('Enter the amount first');
    try { await navigator.clipboard.writeText(amt); toast('Amount copied ✅ ₹' + amt); } catch (err) { prompt('Copy the amount:', amt); }
  });
  document.addEventListener('click', async e => {
    if (!e.target.closest('[data-copyupi]')) return;
    try { await navigator.clipboard.writeText(UPI_ID); toast('UPI ID copied ✅ ' + UPI_ID); } catch (err) { prompt('Copy the UPI ID:', UPI_ID); }
  });

  // My Payments: one card per levy (paid in full / part paid / not paid) with the payments known
  function levyCards(d) {
    return LEVIES.filter(([k]) => d && d[k]).map(([k, label]) => {
      const x = d[k];
      const chip = x.left <= 0 ? '<span class="chip ok">✅ Paid in full</span>' : x.paid > 0 ? `<span class="chip warn">${rupees(x.left)} due</span>`
        : `<span class="chip bad">${rupees(x.left)} due</span>`;
      const pays = (x.pays || []).map(p => `<div class="row"><span class="muted">${esc(p.date)}</span><span>${rupees(p.amount)}</span></div>`).join('');
      const parts = (x.parts || []).map(p => `<div class="row"><span class="muted">Bore ${p.part}</span>${p.paid >= p.due
        ? `<span>✅ ${rupees(p.paid)}</span>` : `<span class="amt out">${rupees(p.due - p.paid)} due</span>`}</div>`).join('');
      return `<div class="card"><div class="row"><b>${label}</b>${chip}</div>
        <div class="muted" style="margin:4px 0">Paid ${rupees(x.paid)} of ${rupees(x.due)}</div>${parts}${pays}</div>`;
    }).join('');
  }

  // payments as a sheet-style table: Date | Month | Mode | Amount (newest first)
  function payTable(list, title) {
    if (!list.length) return '<div class="card muted">No payments found in the bank statement yet.</div>';
    return `<div class="card ledger-card">
      ${title ? `<div class="row ledger-title"><b>${title}</b><span class="muted">newest first</span></div>` : ''}
      <div class="ledger-wrap"><table class="ledger pay">
        <thead><tr><th class="d">Date</th><th>For month</th><th class="c">Mode</th><th class="n">Amount</th></tr></thead>
        <tbody>${list.map(p => `<tr><td class="d">${esc(/^\d{2} [A-Za-z]{3} \d{4}$/.test(p.date) ? p.date.slice(0, 6) + " '" + p.date.slice(9) : p.date)}</td>
          <td>${esc(p.month)}</td><td class="c">${esc(p.mode)}</td>
          <td class="n">${Math.round(p.amount).toLocaleString('en-IN')}</td></tr>`).join('')}</tbody>
        <tfoot><tr><td class="d"></td><td colspan="2">Total (${list.length})</td>
          <td class="n">${Math.round(list.reduce((a, p) => a + p.amount, 0)).toLocaleString('en-IN')}</td></tr></tfoot>
      </table></div></div>`;
  }

  async function renderPayments() {
    const [pay, dues] = await Promise.all([api('myPayments'), api('myDues').catch(() => null)]);
    view.innerHTML = `
      <h1>My payments</h1>
      <div class="card row"><div>This month</div>${statusChip(pay.thisMonth)}</div>
      ${levyCards(dues)}
      ${payTable(pay.payments, 'Last 12 months')}
      <p class="muted">Payments appear here once the bank statement is processed.</p>`;
  }

  const towerName = t => (t === 'T1' ? 'Tower 1' : 'Tower 2');
  const towerSeg = (cur, list) => ((list = list || me.towers).length > 1 ? `<div class="seg">${list.map(t =>
    `<button data-t="${t}" class="${t === cur ? 'on' : ''}">${towerName(t)}</button>`).join('')}</div>` : '');

  const reqChip = s => ({ pending: '<span class="chip warn">⏳ Waiting approval</span>',
    added: '<span class="chip ok">✅ Added</span>', rejected: '<span class="chip bad">❌ Rejected</span>',
    cancelled: '<span class="chip">Withdrawn</span>' }[s] || `<span class="chip">${esc(s)}</span>`);

  function reqCard(x, admin, pending) {
    return `<div class="item">
      <div class="row"><div><b>${esc(x.description)}</b></div><div class="amt">${rupees(x.amount)}</div></div>
      <div class="row"><div class="muted">${esc(x.date)} · ${esc(x.paidBy)}${x.ratio ? ' · split ' + esc(x.ratio) : ''}${me.towers.length > 1 ? ' · ' + esc(towerName(x.tower)) : ''}</div>${reqChip(x.status)}</div>
      ${admin ? `<div class="muted">By ${esc(x.byName || '')} ${esc(x.by)} on ${esc(x.created)}</div>` : ''}
      ${x.note ? `<div class="muted">📝 ${esc(x.note)}</div>` : ''}
      ${x.reason ? `<div class="muted">Reason: ${esc(x.reason)}</div>` : ''}
      <div class="actions">
        ${x.hasReceipt ? `<button class="btn small secondary" data-receipt="${esc(x.id)}">🧾 Receipt</button>` : ''}
        ${x.canDecide ? `<button class="btn small ok" data-approve="${esc(x.id)}">Approve</button>
                              <button class="btn small bad" data-reject="${esc(x.id)}">Reject</button>` : ''}
        ${x.canDecide && x.phone ? `<a class="btn small secondary" href="tel:${esc(/^\+/.test(x.phone) ? x.phone : '+91' + x.phone)}" title="Call ${esc(x.byName || x.by)} to confirm">📞 Call</a>` : ''}
        ${x.canEdit ? `<button class="btn small secondary" data-edit="${esc(x.id)}">✏️ Edit</button>` : ''}
        ${pending && x.mine ? `<button class="btn small secondary" data-cancel="${esc(x.id)}">Withdraw</button>` : ''}
      </div></div>`;
  }

  // expense sheet note: each ' · ' part on its own line ('Entered in app by …' / 'expense approved by …' / the member's note)
  function expNote(note) {
    return String(note).split(' · ').map(p => p.trim()).filter(Boolean).map(p =>
      /^Entered in app by /.test(p) ? `<div class="sub">✍️ ${esc(p)}</div>`
      : /^expense approved by /.test(p) ? `<div class="sub">✅ ${esc('E' + p.slice(1))}</div>`
      : `<div class="sub">📝 ${esc(p)}</div>`).join('');
  }

  let expDays = 30;                      // Expenses list: last N days (+30 per "Show older"); waiting-for-transfer ones always shown
  async function renderExpenses() {
    const [r, q] = await Promise.all([api('expenses', { tower: expTower }),
      (me.canAddExpense || me.canApproveExpense ? api('expenseRequests', { tower: expTower || me.tower }) : Promise.resolve(null))]);
    const seg = towerSeg(r.tower, me.expenseTowers || me.towers);     // bank team: both towers
    const ownTower = me.towers.includes(r.tower);
    const cutoff = Date.now() - expDays * 864e5;
    const shownExp = r.expenses.filter(e => !e.transferred || !e.ts || e.ts >= cutoff);   // undated rows: always shown (cannot be put in a month)
    const olderCount = r.expenses.length - shownExp.length;
    const admin = q && q.isAdmin;
    reqById = {};
    if (q) q.pending.concat(q.recent).forEach(x => { reqById[x.id] = x; });
    const reqHtml = !q ? '' : `
      ${q.pending.length ? `<h2>${q.approver ? 'Waiting for your approval' : admin ? 'Waiting for approval' : 'Sent for approval'} (${q.pending.length})</h2>
        <div class="card list">${q.pending.map(x => reqCard(x, admin, true)).join('')}</div>` : ''}
      ${q.recent.length ? `<details class="card"><summary><b>${admin ? 'Recent app entries' : 'My entries'}</b> (${q.recent.length})</summary>
        <div class="list">${q.recent.map(x => reqCard(x, admin, false)).join('')}</div></details>` : ''}`;
    // ⏳ waiting for transfer, grouped by who paid (how much to send each person) and by step: not started yet /
    // 🔄 initiated (waiting for the 2nd bank person). Bank team: 1️⃣ Initiated, then 2️⃣ Approved – money sent.
    const byWho = {};
    r.expenses.filter(e => !e.transferred).forEach(e => { const k = (e.initiated ? '1' : '0') + (e.paidBy || '–'); (byWho[k] = byWho[k] || []).push(e); });
    const rs = n => '₹ ' + Math.round(n).toLocaleString('en-IN');
    const whoList = Object.entries(byWho).map(([k, l]) => ({ who: k.slice(1), init: k[0] === '1', l: l.sort((a, b) => a.ts - b.ts), total: l.reduce((s, e) => s + e.amount, 0),
      by: [...new Set(l.map(e => e.initiatedBy).filter(Boolean))] }))
      .sort((a, b) => (b.init - a.init) || (b.total - a.total));
    const short = d => esc(/^\d{2} [A-Za-z]{3} \d{4}$/.test(d) ? d.slice(0, 6) : (d || '–'));
    const waitHtml = !whoList.length ? '' : `<h2>⏳ Waiting for transfer (${r.pendingCount}) · ${rs(r.pendingAmount)}</h2>
      <div class="card list">${whoList.map((g, gi) => `<div class="item${g.init ? ' winit' : ''}" data-wgrp="${gi}">
        <div class="row"><b>👤 ${esc(g.who)}</b><span class="wtotal">${rs(g.total)}</span></div>
        <div class="muted" style="font-size:13px">${g.init ? `🔄 <b>Transfer initiated</b>${g.by.length ? ' by ' + esc(g.by.join(', ')) : ''} – waiting for approval`
          : `${g.l.length} expense${g.l.length > 1 ? 's' : ''} · send <b>${rs(g.total)}</b> in one transfer`}</div>
        ${g.l.map(e => `<label class="${r.canMark && !g.init ? 'check' : ''} wline">${r.canMark && !g.init ? `<input type="checkbox" checked data-wrow="${e.row}">` : (g.init ? '🔄' : '•')}
          <span>${short(e.date)} · ${esc(e.description)}</span><span class="wamt">${rs(e.amount)}</span></label>`).join('')}
        ${r.canMark ? `<div class="wsteps">
          <label class="check wstep"><input type="checkbox" data-winit="${gi}"${g.init ? ' checked' : ''}> 1️⃣ Initiated <span class="muted">(sent for approval)</span></label>
          <label class="check wstep${g.init ? '' : ' off'}"><input type="checkbox" data-wmark="${gi}"${g.init ? '' : ' disabled'}> 2️⃣ Approved – money sent</label>
        </div>` : ''}</div>`).join('')}</div>
      ${r.canMark ? '<div class="hint" style="padding:0 4px 10px"><div>1️⃣ After starting the transfer in online banking, tick the expenses and tick <b>Initiated</b> – the member and the bank group get a message.</div><div style="margin-top:4px">2️⃣ Once it is approved in online banking, tick <b>Approved – money sent</b> – the member gets a message to check their bank account.</div></div>' : ''}`;
    view.innerHTML = `
      <h1>Expenses · ${towerName(r.tower)}</h1>${seg}
      ${me.canAddExpense && ownTower ? '<button class="btn add-btn" id="addExp">➕ Add expense</button>' : ''}
      ${reqHtml}
      ${waitHtml}
      ${r.expenses.length ? `<div class="card ledger-card">
        <div class="row ledger-title"><b>Expenses · last ${expDays} days</b><span class="muted">newest first${r.monthLimit ? ` · 🗓️ max ${r.monthLimit} months` : ''}</span></div>
        <div class="ledger-wrap"><table class="ledger exp">
          <thead><tr><th class="d">Date</th><th>Description</th><th>Paid by</th><th class="n">Amount</th><th class="s" title="Transferred">✓</th></tr></thead>
          <tbody>${shownExp.map(e => `<tr class="${e.transferred ? '' : 'pend'}">
            <td class="d">${esc(/^\d{2} [A-Za-z]{3} \d{4}$/.test(e.date) ? e.date.slice(0, 6) : (e.date || '–'))}</td>
            <td>${esc(e.description)}${e.note ? expNote(e.note) : ''}</td>
            <td class="who">${esc(e.paidBy)}</td>
            <td class="n">${Math.round(e.amount).toLocaleString('en-IN')}</td>
            <td class="s">${e.transferred ? '<span class="in">✓</span>' : e.initiated ? '<span title="Transfer initiated – waiting for approval">🔄</span>' : '⏳'}</td></tr>`).join('')}
          </tbody>
          ${r.pendingCount ? `<tfoot><tr><td class="d"></td><td colspan="2">⏳ Waiting for transfer (${r.pendingCount})</td>
            <td class="n">${Math.round(r.pendingAmount).toLocaleString('en-IN')}</td><td></td></tr></tfoot>` : ''}
        </table></div>
        ${olderCount ? `<button class="btn secondary" id="expOlder" style="margin-top:10px">⬇ Show older (30 more days) · ${olderCount} older</button>` : ''}
        <div class="hint" style="padding:6px 4px 0">✓ = money transferred · 🔄 = transfer initiated, waiting for bank approval · ⏳ = waiting for transfer (always shown, even if older)</div>
      </div>` : '<div class="card muted">No expenses.</div>'}`;
    if ($('#expOlder')) $('#expOlder').onclick = () => { const y = window.scrollY; expDays += 30; show('expenses').then(() => window.scrollTo(0, y)); };
    view.querySelectorAll('.seg button').forEach(b => b.onclick = () => { expTower = b.dataset.t; show('expenses'); });
    if ($('#addExp')) $('#addExp').onclick = () => showAddExpense(expTower || me.tower);
    const byRow = {};
    r.expenses.forEach(e => { byRow[e.row] = e; });
    const sendItems = l => l.map(e => ({ row: e.row, description: e.description, amount: e.amount }));
    // 1️⃣ Initiated (untick before step 2 = undo)
    view.querySelectorAll('[data-winit]').forEach(b => b.onchange = async () => {
      const g = whoList[b.dataset.winit];
      const picked = g.init ? g.l : [...b.closest('.item').querySelectorAll('[data-wrow]:checked')].map(x => byRow[x.dataset.wrow]);
      const total = picked.reduce((s, e) => s + e.amount, 0), list = picked.map(e => '• ' + e.description + ' – ' + rs(e.amount)).join('\n');
      if (!g.init && !picked.length) { b.checked = false; toast('Tick the expenses in this transfer.'); return; }
      const ok = g.init
        ? confirm('Undo "Initiated" for ' + g.who + '?\n\n' + list + '\n\nOnly if the transfer was NOT started. Nobody gets a message.')
        : confirm('Transfer initiated to ' + g.who + '?\n\n' + list + '\n\nTotal ' + rs(total) +
            '\n\n' + g.who + ' gets a message that the transfer has started, and the bank group is asked to approve it.');
      if (!ok) { b.checked = g.init; return; }
      b.disabled = true;
      try {
        const x = await api('expenseInitiate', { tower: r.tower, undo: g.init, items: sendItems(picked) });
        toast(!x.done ? 'Already done' : g.init ? 'Initiated undone' : '🔄 Initiated · bank group asked to approve' + (x.informed.length ? ' · Told: ' + x.informed.join(', ') : ''));
        if (x.notFound && x.notFound.length) alert('Initiated 🔄 but could not find who to tell (please inform them yourself):\n\n' + x.notFound.join('\n'));
        show('expenses');
      } catch (e) { toast(e.message); b.checked = g.init; b.disabled = false; }
    });
    // 2️⃣ Approved – money sent: every expense of this initiated transfer
    view.querySelectorAll('[data-wmark]').forEach(b => b.onchange = async () => {
      const g = whoList[b.dataset.wmark], picked = g.l;
      const total = picked.reduce((s, e) => s + e.amount, 0);
      if (!confirm('Approved – money sent to ' + g.who + '?\n\n' + picked.map(e => '• ' + e.description + ' – ' + rs(e.amount)).join('\n') +
        '\n\nTotal ' + rs(total) + '\n\nTick this only after the transfer is approved in online banking. ' + g.who + ' gets a message to check their bank account.')) { b.checked = false; return; }
      b.disabled = true;
      try {
        const x = await api('expenseMarkTransferred', { tower: r.tower, items: sendItems(picked) });
        toast(x.marked ? 'Money sent ✅' + (x.informed.length ? ' · Told: ' + x.informed.join(', ') : '') : 'Already marked');
        if (x.notFound && x.notFound.length) alert('Marked ✅ but could not find who to tell (please inform them yourself):\n\n' + x.notFound.join('\n'));
        show('expenses');
      } catch (e) { toast(e.message); b.checked = false; b.disabled = false; }
    });
    bindRequestButtons(() => show('expenses'));
  }

  function bindRequestButtons(refresh) {
    view.querySelectorAll('[data-receipt]').forEach(b => b.onclick = () => openReceipt(b.dataset.receipt, b));
    view.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => {
      const x = reqById[b.dataset.edit];
      if (x) showAddExpense(x.tower, x);
    });
    view.querySelectorAll('[data-approve]').forEach(b => b.onclick = async () => {
      const card = b.closest('.item');
      if (!confirm('Approve this expense? It will be added to the expenses sheet.\n\n' + card.querySelector('.row').innerText)) return;
      await decide(b, { id: b.dataset.approve, decision: 'approve' }, 'Approved and added ✅', refresh);
    });
    view.querySelectorAll('[data-reject]').forEach(b => b.onclick = async () => {
      const reason = prompt('Reason for rejecting (sent to the person who entered it):');
      if (reason === null) return;
      if (!reason.trim()) { toast('Please give a reason.'); return; }
      await decide(b, { id: b.dataset.reject, decision: 'reject', reason }, 'Rejected', refresh);
    });
    view.querySelectorAll('[data-cancel]').forEach(b => b.onclick = async () => {
      if (!confirm('Withdraw this expense?')) return;
      b.disabled = true;
      try { await api('cancelExpense', { id: b.dataset.cancel }); toast('Withdrawn'); refresh(); }
      catch (e) { toast(e.message); b.disabled = false; }
    });
  }

  async function decide(b, data, okMsg, refresh) {
    b.closest('.actions').querySelectorAll('button').forEach(x => { x.disabled = true; });
    try {
      await api('decideExpense', data); toast(okMsg);
      const el = $('#tabs [data-tab="expenses"] .badge');            // one fewer waiting for me
      if (el) setBadge('expenses', Math.max(0, (parseInt(el.textContent, 10) || 1) - 1));
      refresh();
    }
    catch (e) { toast(e.message); b.closest('.actions').querySelectorAll('button').forEach(x => { x.disabled = false; }); }
  }

  async function openReceipt(id, b) {
    if (b) b.disabled = true;
    try {
      const r = await api('receipt', { id });
      const bytes = Uint8Array.from(atob(r.data), c => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: r.mime }));
      if (r.mime === 'application/pdf') { window.open(url, '_blank'); return; }
      const m = document.createElement('div');
      m.className = 'modal';
      m.innerHTML = `<button class="close" aria-label="Close">×</button><img alt="Receipt" src="${url}">`;
      m.onclick = () => { m.remove(); URL.revokeObjectURL(url); };
      document.body.appendChild(m);
    } catch (e) { toast(e.message); } finally { if (b) b.disabled = false; }
  }

  // ---------------------------------------------------------------- 🚗 Whose vehicle? (2026-12-27)
  // photo of the number plate (read on the server by Google OCR) or the typed number -> the flat + name; ask the owner to
  // move it (WhatsApp + popup, the owner's number never shown) or tell security about an unregistered vehicle.
  // Below: My vehicles (each flat keeps its own); association / admins: all vehicles of the tower.
  let vehLast = null, vAllF = 'all', vAllT = '';                // 📋 All vehicles (admins): filter + tower, kept across reloads
  const VEH_LOOKUP = true;         // "JRT vehicle?" for everyone (user 2026-12-30; was Tower 1 admins only). On: also VEH_LOOKUP_ON in Vehicles.js
  async function openVehicles(guard) {
    const look = VEH_LOOKUP || (!!me.isAdmin && me.tower === 'T1');   // for now: Tower 1 admins only (user 2026-12-27)
    // 📷 Check ALL vehicles in a photo (user 2027-01-01, security round): admins only (user 2027-01-02); the one-plate
    // look-up above stays for every resident and the gate phone
    const canScan = look && !guard && !!me.isAdmin;
    const back = () => (guard ? startGuard() : show('home'));
    let d = { mine: [], all: [], canManage: false, kinds: { car: '🚗 Car', bike: '🛵 Bike / scooter', other: '🚙 Other' }, flats: [] };
    view.dataset.tower = me.tower;                            // own tower's colour (admins: the tower picked in All vehicles)
    view.innerHTML = '<div class="spinner">Loading…</div>'; window.scrollTo(0, 0);   // opened from lower down the home page
    if (!guard) { try { d = await api('vehicles', {}); } catch (e) { toast(e.message); } }
    // one line per vehicle (user 2026-12-27): number · type · model, ✕ to remove
    const vline = (v, edit) => `<div class="item row" style="gap:6px;padding:6px 0;flex-wrap:nowrap"><div style="flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">
        <b>${esc(v.plate)}</b> ${esc(v.kindLabel.replace(' / scooter', ''))}${v.desc ? ` <span class="muted">· ${esc(v.desc)}</span>` : ''}${v.relation ? ` <span class="chip">🤝 ${esc(v.relation)}</span>` : ''}${edit === 'view' ? ` <span class="muted">· 🏠 ${esc(v.flat)}</span>` : ''}</div>
        ${edit === 'mine' ? `<button class="linkbtn" data-ved="${esc(v.id)}" title="Edit" style="float:none;font-size:16px;padding:0 6px">✏️</button><button class="linkbtn" data-vrm="${esc(v.id)}" title="Remove" style="float:none;font-size:17px;padding:0 6px">✕</button>` : ''}</div>`;
    const kindSel = id => `<select id="${id}">${Object.entries(d.kinds).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select>`;
    view.innerHTML = `<div class="row"><h1 style="margin:0">🚗 ${look ? 'JRT vehicle?' : 'My vehicles'}</h1><button class="btn small secondary" id="vBack">← Back</button></div>
      <div class="card" style="margin-top:10px" ${look ? '' : 'hidden'}>${look && !VEH_LOOKUP ? '<div class="hint" style="margin:0 0 6px">👑 Tower 1 admins only for now - hidden for everyone else until the flats register.</div>' : ''}
        <p class="muted" style="margin:0 0 8px">Take a photo of the <b>number plate</b>, or type the number (the last 4 digits are enough).</p>
        <label class="btn" style="display:block;text-align:center">📷 Photo of the number plate<input type="file" id="vPh" accept="image/*" capture="environment" hidden></label>
        ${canScan ? `<label class="btn secondary" style="display:block;text-align:center;margin-top:8px">📷 Check ALL vehicles in a photo<input type="file" id="vScan" accept="image/*" capture="environment" hidden></label>
          <div class="hint" style="margin:2px 0 0">Security round: one photo of the parking - every readable number is checked.</div>` : ''}
        <div class="row" style="gap:6px;margin-top:8px"><input id="vNo" maxlength="14" placeholder="e.g. TS09AB1234 or 1234" style="flex:1;text-transform:uppercase"><button class="btn small" id="vFind">🔍 Find</button></div>
        <div id="vRes"></div></div>
      ${guard ? '' : `${look ? '<h2>' : '<h2 style="margin-top:6px">'}🏠 My vehicles${d.myFlat ? ' · ' + esc(d.myFlat) : ''}</h2><div class="card">
        ${d.mine.length ? `<div class="list">${d.mine.map(v => vline(v, 'mine')).join('')}</div>` : '<div class="muted">No vehicles yet - add yours, so neighbours can reach you when it blocks the way.</div>'}
        <details style="margin-top:8px" ${d.mine.length ? '' : 'open'}><summary><b>➕ Add vehicle</b></summary>
          <label for="vaP">Number</label><input id="vaP" maxlength="14" placeholder="TS 09 AB 1234" style="text-transform:uppercase">
          <label for="vaK">Type</label>${kindSel('vaK')}
          <label for="vaD">Model / colour (optional)</label><input id="vaD" maxlength="80" placeholder="e.g. white Swift / black Activa">
          ${(d.relations || []).length ? `<label for="vaR">🤝 Relation <span class="muted">(admins only - empty = the flat's own vehicle)</span></label>
            <div class="row" style="gap:6px;flex-wrap:nowrap"><select id="vaRs" style="flex:0 0 42%"><option value="">– pick –</option>${d.relations.map(x => `<option>${esc(x)}</option>`).join('')}</select>
            <input id="vaR" maxlength="40" placeholder="e.g. Friend - Ravi" style="flex:1"></div>
            <div class="hint" style="margin-top:2px">Seen only by admins, the association and security - not by the residents; not in the flat's My vehicles.</div>` : ''}
          ${d.canPickFlat ? `<label for="vaF">Flat</label><select id="vaF">${d.flats.map(f => `<option ${f === d.myFlat ? 'selected' : ''}>${esc(f)}</option>`).join('')}</select>`
            : `<label>Flat</label><div class="muted" style="padding:6px 0">🏠 <b>${esc(d.myFlat || '')}</b> (your flat)</div>`}
          <div class="err" id="vaErr"></div><button class="btn" id="vaSave" style="margin-top:6px">Save</button> <button class="btn secondary" id="vaCancel" style="margin-top:6px" hidden>Cancel</button></details></div>
      ${d.canManage ? `<h2>📋 All vehicles <span class="muted" style="font-size:14px">admin</span></h2><div id="vAll"></div>` : ''}`}
      ${look ? '' : '<p class="hint">Please add your vehicles, so that neighbours and security can reach you when your vehicle blocks the way.</p>'}
      <p class="hint" ${look ? '' : 'hidden'}>The owner's phone number is never shown. "Ask the owner" sends them a WhatsApp with your photo. Not registered? Tap 📞 Call security.</p>`;
    window.scrollTo(0, 0);
    $('#vBack').onclick = back;
    const res = $('#vRes');
    const showRes = r => {
      vehLast = r;
      const why = r.matches.length ? `<label style="margin-top:8px">Why?</label><div class="filters" id="vWhy" style="margin:0">${[['way', '🚧 Blocking the way'], ['slot', "🅿️ In someone else's parking"], ['other', '💬 Other']]
        .map(([k, l]) => `<button type="button" class="chip" data-why="${k}">${l}</button>`).join('')}</div>` : '';
      const where = why + `<input id="vWhere" maxlength="150" placeholder="${r.matches.length ? 'Where / note (optional) - e.g. in parking slot 12, near the lift' : 'Where? e.g. near the lift'}" style="margin-top:8px">`;
      res.innerHTML = `<div class="card" style="margin:10px 0 0;border-left:4px solid ${r.matches.length ? 'var(--ok)' : 'var(--bad)'}">
        <div>${r.read ? '📷 Read from the photo: ' : '🔍 '}<b>${esc(r.plate)}</b>${r.read && !r.sure ? ' <span class="chip warn">check it</span>' : ''}</div>
        ${r.read && !r.sure ? '<div class="hint">If a letter is wrong, type the right number above and tap Find.</div>' : ''}
        ${r.matches.length ? r.matches.map(m => `<div class="item" style="margin-top:6px">
            <div>✅ <b>${esc(m.flat)}</b> · ${esc(m.name || '')}</div><div class="muted" style="font-size:13px">${esc(m.plate)} · ${esc(m.kindLabel)}${m.desc ? ' · ' + esc(m.desc) : ''}</div>${m.relation ? `<div style="font-size:13px">🤝 <b>${esc(m.relation)}</b> of this flat (not the resident's own vehicle)</div>` : ''}
            ${r.how !== 'exact' ? '<div class="hint">A close match - please check the number.</div>' : ''}
            <button class="btn small" data-vmove="${esc(m.id)}" style="margin-top:6px">📣 Ask the owner to move it</button></div>`).join('') + where
          : `<div style="margin-top:6px">⚠️ This vehicle is <b>not in the JRT list</b>.<br>It may belong to a guest or someone from outside.</div>${where}`}
        ${guard ? '' : `<div class="row" style="gap:6px;flex-wrap:wrap;justify-content:flex-start;margin-top:8px">
          <button class="btn small ${r.matches.length ? 'secondary' : 'bad'}" id="vSec">📞 Call security</button>
          ${(r.watch || []).map(w => `<a class="btn small secondary" href="tel:${esc(w.phone)}" style="text-decoration:none">📞 Call watchman${r.watch.length > 1 ? ' · ' + esc(w.name.split(/[\s(]/)[0]) : ''}</a>`).join('')}</div>`}
        <div class="err" id="vErr"></div></div>`;
      let reason = '';
      res.querySelectorAll('[data-why]').forEach(c => c.onclick = () => { reason = c.dataset.why; res.querySelectorAll('[data-why]').forEach(x => x.classList.toggle('on', x === c)); });
      res.querySelectorAll('[data-vmove]').forEach(b => b.onclick = async () => {
        if (!reason) { $('#vErr').textContent = 'Choose why: blocking the way, someone else\'s parking, or other.'; return; }
        if (reason === 'other' && !$('#vWhere').value.trim()) { $('#vErr').textContent = 'Write a short note for "Other".'; return; }
        b.disabled = true;
        try { await api('vehicleNotify', { lookupId: r.lookupId, op: 'move', vehicleId: b.dataset.vmove, reason, where: $('#vWhere').value });
          b.textContent = '✅ Owner asked (WhatsApp)'; toast('The owner got a WhatsApp and a popup'); }
        catch (e) { $('#vErr').textContent = e.message; b.disabled = false; }
      });
      if ($('#vSec')) $('#vSec').onclick = async () => {
        const b = $('#vSec'); b.disabled = true;
        try { const x = await api('vehicleNotify', { lookupId: r.lookupId, op: 'security', where: $('#vWhere').value });
          location.href = 'tel:' + x.tel; b.textContent = '📞 Call security again'; }
        catch (e) { $('#vErr').textContent = e.message; }
        b.disabled = false;
      };
    };
    const find = async (data, b) => {
      res.innerHTML = '<div class="spinner" style="margin-top:10px">' + (data.photo ? 'Reading the number plate…' : 'Looking…') + '</div>';
      if (b) b.disabled = true;
      try { showRes(await api('vehicleLookup', data)); }
      catch (e) { res.innerHTML = `<div class="err" style="margin-top:10px">${esc(e.message)}</div>`; }
      finally { if (b) b.disabled = false; }
    };
    $('#vFind').onclick = () => { const n = $('#vNo').value.trim(); if (!n) return toast('Type the number, or take a photo'); find({ plate: n }, $('#vFind')); };
    $('#vNo').onkeydown = e => { if (e.key === 'Enter') $('#vFind').onclick(); };
    if ($('#vScan')) $('#vScan').onchange = async e => {
      const f = e.target.files[0]; if (!f) return;
      e.target.value = '';
      res.innerHTML = '<div class="spinner" style="margin-top:10px">Reading all number plates… (up to 40 s)</div>';
      try {
        const tiles = await photoTiles(f);                           // whole photo + 4 quarters: small plates stay readable
        const x = await api('vehicleScan', { photo: tiles[0], parts: tiles.slice(1) });
        if (!x.rows.length) { res.innerHTML = '<div class="err" style="margin-top:10px">No number plate could be read - take the photo a little closer.</div>'; return; }
        res.innerHTML = `<div class="card" style="margin:10px 0 0;border-left:4px solid ${x.unknown ? 'var(--bad)' : 'var(--ok)'}">
          <div><b>${x.rows.length}</b> number${x.rows.length > 1 ? 's' : ''} read · ✅ ${x.registered} JRT · ${x.unknown ? `⚠️ <b>${x.unknown} not registered</b>` : 'all registered'}</div>
          <div class="list" style="margin-top:6px">${x.rows.map(r => `<div class="item" style="padding:6px 0">
            ${r.matches.length ? `✅ <b>${esc(r.plate)}</b>${r.part ? ' <span class="muted">(last digits)</span>' : ''} · 🏠 <b>${esc(r.matches.map(m => m.flat).join(' / '))}</b> ${esc(r.matches[0].name || '')}
                <div class="muted" style="font-size:13px">${esc(r.matches[0].kindLabel)}${r.matches[0].desc ? ' · ' + esc(r.matches[0].desc) : ''}${r.matches[0].relation ? ' · 🤝 ' + esc(r.matches[0].relation) : ''}${r.how !== 'exact' ? ' · <b>close match - check the number</b>' : ''}</div>`
              : `⚠️ <b>${esc(r.plate)}</b>${r.part ? ' <span class="muted">(last digits)</span>' : ''} · <b>not in the JRT list</b>`}</div>`).join('')}</div>
          <div class="hint">A plate that could not be read is not in the list - take a closer photo of those. Tip: a sharp photo in good light, the highest camera quality.</div></div>`;
      } catch (x) { res.innerHTML = `<div class="err" style="margin-top:10px">${esc(x.message)}</div>`; }
    };
    $('#vPh').onchange = async e => {
      const f = e.target.files[0]; if (!f) return;
      try { const p = await shrinkImage(f); find({ photo: { mime: p.mime, data: p.data } }); } catch (x) { toast(x.message); }
      e.target.value = '';
    };
    let vEdit = '';                                                   // admins: ✏️ fills the form above with that vehicle
    const vEditFill = id => {
      const v = (d.all || []).concat(d.mine || []).find(x => x.id === id); if (!v) return;
      vEdit = v.id; $('#vaP').value = v.plate; $('#vaK').value = v.kind; $('#vaD').value = v.desc;
      if ($('#vaR')) { $('#vaR').value = v.relation || ''; $('#vaRs').value = ''; }
      if ($('#vaF')) { if (![...$('#vaF').options].some(o => o.value === v.flat)) $('#vaF').add(new Option(v.flat, v.flat)); $('#vaF').value = v.flat; }
      const det = $('#vaP').closest('details'); det.open = true; det.querySelector('summary b').textContent = '✏️ Edit ' + v.plate + ' (' + v.flat + ')';
      $('#vaSave').textContent = 'Save changes'; $('#vaCancel').hidden = false; det.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    // 📋 All vehicles: one row per flat of the tower (Setup), like Admin > Members (user 2026-12-27)
    const allBox = $('#vAll');
    const renderAll = () => {
      const st = (d.status || []), t = st.some(s => s.tower === vAllT) ? vAllT : (st.some(s => s.tower === me.tower) ? me.tower : (st[0] || {}).tower);
      const s = st.find(x => x.tower === t); if (!s) { allBox.innerHTML = ''; return; }
      vAllT = t; view.dataset.tower = t;                         // the whole page: Tower 1 blue, Tower 2 green - as Admin > Members
      const by = {}; d.all.forEach(v => { (by[v.flat] = by[v.flat] || []).push(v); });
      const rows = s.rows.map(r => Object.assign({ v: by[r.flat] || [] }, r)).map(r => Object.assign(r, { st: r.v.some(v => !v.relation) ? 'reg' : 'miss' }));   // a friend's vehicle does not register the flat
      const n = k => rows.filter(r => r.st === k).length;
      const f = [['all', 'All', rows.length], ['reg', 'Registered', n('reg')], ['miss', 'Not registered', n('miss')]].filter(x => x[0] === 'all' || x[2]);
      if (!f.some(x => x[0] === vAllF)) vAllF = 'all';
      const shown = rows.filter(r => vAllF === 'all' || r.st === vAllF);
      allBox.innerHTML = `${towerSeg(t, st.map(x => x.tower))}
        <div class="row" style="gap:8px;margin:4px 0"><span class="hint" style="margin:0">${s.done} of ${s.total} flats registered</span>${n('miss') ? `<button class="btn small" id="vRemind">📣 Remind not registered (${n('miss')})</button>` : ''}</div>
        <div class="filters">${f.map(x => `<button class="chip ${x[0] === vAllF ? 'on' : ''}" data-vf="${x[0]}">${x[1]} ${x[2]}</button>`).join('')}</div>
        <input id="vAllQ" placeholder="Search flat, name or number" style="margin-bottom:10px">
        <div class="card ledger-card"><div class="ledger-wrap"><table class="ledger members vtab">
          <thead><tr><th class="d">Flat</th><th>Name</th><th>Number</th><th>Type</th><th>Model</th><th>🤝 Relation</th><th></th></tr></thead>
          ${shown.map(r => {                                    // one <tbody> per flat: a row per vehicle, flat + name span them
            const q = esc((r.flat + ' ' + r.name + ' ' + r.v.map(v => v.plate + ' ' + v.plate.replace(/ /g, '') + ' ' + v.kindLabel + ' ' + v.desc + ' ' + (v.relation || '')).join(' ')).toLowerCase());
            const fc = n => `<td class="d" rowspan="${n}"><b>${esc(r.flat.replace(/^T/, ''))}</b></td><td rowspan="${n}">${esc(r.name || '–')}</td>`;
            if (!r.v.length) return `<tbody data-q="${q}"><tr>${fc(1)}<td colspan="5"><span class="muted">⏳ Not registered</span></td></tr></tbody>`;
            return `<tbody data-q="${q}">` + r.v.map((v, k) => `<tr>${k ? '' : fc(r.v.length)}<td style="white-space:nowrap"><b>${esc(v.plate)}</b></td>
              <td>${esc(v.kindLabel.replace(' / scooter', ''))}</td><td>${esc(v.desc || '–')}</td><td>${v.relation ? '🤝 ' + esc(v.relation) : ''}</td>
              <td style="white-space:nowrap"><button class="linkbtn" data-ted="${esc(v.id)}" title="Edit" style="padding:0 6px">✏️</button><button class="linkbtn" data-trm="${esc(v.id)}" title="Remove" style="padding:0 6px">✕</button></td></tr>`).join('') + '</tbody>';
          }).join('')}
        </table></div><div class="hint" style="padding:6px 4px 0">✏️ edit (number, type, flat, relation) · ✕ remove · add for any flat with ➕ Add vehicle above</div></div>`;
      allBox.querySelectorAll('.seg button[data-t]').forEach(b => b.onclick = () => { vAllT = b.dataset.t; renderAll(); });
      allBox.querySelectorAll('[data-vf]').forEach(b => b.onclick = () => { vAllF = b.dataset.vf; renderAll(); });
      if ($('#vRemind')) $('#vRemind').onclick = async () => {
        const b = $('#vRemind'); b.disabled = true;
        try {
          const c = await api('vehicleRemind', { tower: t, dry: true });
          const skip = [c.recent ? c.recent + ' reminded in the last 3 days' : '', c.noMobile ? c.noMobile + ' with no mobile in Setup' : ''].filter(Boolean).join(', ');
          if (!c.toSend) { toast('Nobody to remind now' + (skip ? ' (' + skip + ')' : '')); b.disabled = false; return; }
          if (!confirm('Send a WhatsApp to ' + c.toSend + ' flat' + (c.toSend > 1 ? 's' : '') + ' of ' + towerName(t) + ' asking them to register their vehicles?' + (skip ? '\n\nSkipped: ' + skip + '.' : '') + '\n\n(Tenant if the flat has one, else the owner.)')) { b.disabled = false; return; }
          const x = await api('vehicleRemind', { tower: t });
          toast('📣 ' + x.sent + ' WhatsApp reminder' + (x.sent > 1 ? 's' : '') + ' queued'); b.textContent = '✅ Reminded';
        } catch (e) { toast(e.message); b.disabled = false; }
      };
      $('#vAllQ').oninput = e => { const q = e.target.value.trim().toLowerCase(); allBox.querySelectorAll('tbody[data-q]').forEach(tb => { tb.hidden = q && !tb.dataset.q.includes(q); }); };
    };
    if (allBox) {
      renderAll();
      allBox.onclick = async e => {
        const b = e.target.closest('[data-ted],[data-trm]'); if (!b) return;
        if (b.dataset.ted) return vEditFill(b.dataset.ted);
        const call = ['vehicleRemove', { id: b.dataset.trm }, 'Remove this vehicle?', 'Removed'];
        if (!confirm(call[2])) return;
        b.disabled = true;
        try { await api(call[0], call[1]); toast(call[3]); openVehicles(guard); } catch (x) { toast(x.message); b.disabled = false; }
      };
    }
    if ($('#vaCancel')) $('#vaCancel').onclick = () => openVehicles(guard);
    if ($('#vaRs')) $('#vaRs').onchange = e => { if (e.target.value) { $('#vaR').value = e.target.value; $('#vaR').focus(); } };   // the pick fills the text
    if ($('#vaSave')) $('#vaSave').onclick = async () => {
      const b = $('#vaSave'); b.disabled = true;
      const rel = $('#vaR') ? { relation: $('#vaR').value } : {};        // 🤝 admins only
      try { await api('vehicleSave', Object.assign({ id: vEdit, plate: $('#vaP').value, kind: $('#vaK').value, desc: $('#vaD').value, flat: $('#vaF') ? $('#vaF').value : '' }, rel));
        toast('Saved ✅'); openVehicles(guard); }
      catch (e) { $('#vaErr').textContent = e.message; b.disabled = false; }
    };
    view.querySelectorAll('[data-ved]').forEach(b => b.onclick = () => vEditFill(b.dataset.ved));   // members edit their own (user 2026-12-29)
    view.querySelectorAll('[data-vrm]').forEach(b => b.onclick = async () => {
      if (!confirm('Remove this vehicle?')) return;
      try { await api('vehicleRemove', { id: b.dataset.vrm }); toast('Removed'); openVehicles(guard); } catch (e) { toast(e.message); }
    });
  }

  // ---------------------------------------------------------------- add expense
  // photos are shrunk on the phone (max 1600 px, JPEG) before upload: fast on mobile data, small in Drive
  // 📷 scan: the whole photo (small) + 4 overlapping quarters at full detail (user 2027-01-01: the plates at the back
  // were too small to read when the whole photo is shrunk). [{mime, data}] - the first is the whole photo.
  function photoTiles(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file), img = new Image();
      img.onload = () => {
        const W = img.width, H = img.height, out = [];
        const cut = (x, y, w, h, max) => {
          const s = Math.min(1, max / Math.max(w, h)), c = document.createElement('canvas');
          c.width = Math.round(w * s); c.height = Math.round(h * s);
          c.getContext('2d').drawImage(img, x, y, w, h, 0, 0, c.width, c.height);
          out.push({ mime: 'image/jpeg', data: c.toDataURL('image/jpeg', 0.85).split(',')[1] });
        };
        cut(0, 0, W, H, 1568);
        const tw = Math.round(W * 0.6), th = Math.round(H * 0.6);                    // 60 % each way = 20 % overlap
        [[0, 0], [W - tw, 0], [0, H - th], [W - tw, H - th]].forEach(([x, y]) => cut(x, y, tw, th, 2000));   // high detail
        URL.revokeObjectURL(url); resolve(out);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('This photo could not be read. Try a JPG/PNG photo.')); };
      img.src = url;
    });
  }
  function shrinkImage(file, max, q) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file), img = new Image();
      img.onload = () => {
        const s = Math.min(1, (max || 1600) / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        const d = c.toDataURL('image/jpeg', q || 0.75);
        resolve({ mime: 'image/jpeg', data: d.split(',')[1], preview: d });
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('This photo could not be read. Try a JPG/PNG photo.')); };
      img.src = url;
    });
  }

  function readPdf(file) {
    return new Promise((resolve, reject) => {
      if (file.size > 4 * 1024 * 1024) { reject(new Error('PDF is too large (max 4 MB).')); return; }
      const fr = new FileReader();
      fr.onload = () => resolve({ mime: 'application/pdf', data: String(fr.result).split(',')[1] });
      fr.onerror = () => reject(new Error('The PDF could not be read.'));
      fr.readAsDataURL(file);
    });
  }

  // Add expense: common items - choosing one fills in "What was it for?" (it can still be edited). 2026-12-29
  const EXP_PRESETS = ['Bleaching powder', 'Bore overhead tank cleaning', 'Bore sump cleaning', 'Cleaning items (brooms, mop, liquid)', 'Diesel for generator',
    'Festival / event expenses', 'Gate flowers for festival', 'Manjeera overhead tank cleaning', 'Manjeera sump cleaning', 'Water tanker'];   // A-Z (user 2026-12-29)

  // 'Paid by' default for a new expense: the logged-in owner's name from the list (exact, else the list name that
  // starts with the first name, e.g. 'Chandra107'); none found -> 'Choose…'. The member can still pick another name.
  function myPayer(list) {
    const n = String(me.name || '').trim().toLowerCase();
    if (!n) return '';
    const first = n.split(/\s+/)[0];
    return list.find(v => v.trim().toLowerCase() === n) || list.find(v => { const w = v.trim().toLowerCase(); return w.startsWith(first) && !/[a-z]/.test(w.charAt(first.length)); }) || '';
  }

  // add a new expense, or edit one (x = an entry from the list: waiting for approval, or added - admins only)
  async function showAddExpense(tower, x, pre) {     // pre: prefill a new expense (from the Building log)
    pre = (!x && pre) || {};
    $('#tabs').querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset.tab === 'expenses'));
    view.innerHTML = '<div class="spinner">Loading…</div>';
    let f;
    view.dataset.tower = tower;
    try { f = await api('expenseForm', { tower }); }
    catch (e) { view.innerHTML = `<div class="card"><div class="err">${esc(e.message)}</div></div>`; return; }
    let receipt = null;
    const saveLabel = x ? 'Save changes' : (f.needsApproval ? 'Send for approval' : 'Add to expenses sheet');
    const opt = (v, sel) => `<option value="${esc(v)}"${v === sel ? ' selected' : ''}>${esc(v)}</option>`;
    view.innerHTML = `
      <h1>${x ? 'Edit expense' : 'Add expense'} · ${towerName(f.tower)}</h1>${x ? '' : towerSeg(f.tower)}
      ${x && x.status === 'added' ? `<div class="card muted">✏️ This corrects row ${esc(x.row)} in the ${towerName(f.tower)} expenses sheet.</div>` : ''}
      <div class="card">
        <label for="xDate">Date the money was spent</label>
        <input id="xDate" type="date" max="${esc(f.today)}" value="${esc(x ? x.iso : (pre.iso && pre.iso <= f.today ? pre.iso : f.today))}">
        <label for="xPre">Common expenses (optional)</label>
        <select id="xPre"><option value="">Choose to fill in below…</option>${EXP_PRESETS.map(v => `<option>${esc(v)}</option>`).join('')}</select>
        <label for="xDesc">What was it for?</label>
        <input id="xDesc" maxlength="150" placeholder="e.g. Lift AMC - December" value="${esc(x ? x.description : (pre.description || ''))}">
        <label for="xAmt">Amount (₹)</label>
        <input id="xAmt" inputmode="decimal" placeholder="0" value="${esc(x ? x.amount : (pre.amount || ''))}">
        <label for="xPaid">Paid by / Pay to</label>
        ${f.paidBy.length ? `<select id="xPaid"><option value="">Choose…</option>${f.paidBy.map(v => opt(v, x ? x.paidBy : myPayer(f.paidBy))).join('')}</select>`
                          : `<input id="xPaid" maxlength="60" value="${esc(x ? x.paidBy : (me.name || ''))}">`}
        ${f.paidBy.some(v => /watchman/i.test(v)) ? '<div class="hint">The member who paid (the money is paid back to them), or 💂 Watchman - Tower 1 / Tower 2 when the association pays the watchman directly.</div>' : ''}
        ${f.ratios.length ? `<label for="xRatio">Split between towers</label>
          <select id="xRatio"><option value="">Only ${towerName(f.tower)}</option>${f.ratios.map(v => opt(v, x && x.ratio)).join('')}</select>
          <div class="hint">e.g. 6040 = 60% Tower 1, 40% Tower 2</div>` : ''}
        <label for="xNote">Note (optional)</label>
        <textarea id="xNote" maxlength="200">${esc(x ? x.note : (pre.note || ''))}</textarea>
        ${pre.taskId ? `<div class="okbox" style="margin-top:12px">📋 For the task: <b>${esc(pre.taskTitle)}</b></div>` : ''}
        ${(pre.photos || []).length ? `<label>🧾 Receipt - tap the photo of the bill</label><input type="hidden" id="xFrom" value="${esc(pre.photos[0].id)}">
          <div class="pickgrid">${pre.photos.map((p, i) => `<button type="button" class="pick${i ? '' : ' on'}" data-pick="${esc(p.id)}" title="${esc(p.label)}"><span class="pimg">📎</span><span class="plab">${esc(p.label)}</span></button>`).join('')}
          <button type="button" class="pick none" data-pick=""><span class="pimg">➕</span><span class="plab">Another file, or no receipt</span></button></div>` : ''}
        <label for="xFile" id="xFileL">${x && x.hasReceipt ? 'Replace the receipt (optional)' : 'Receipt / bill - photo or PDF (optional)'}</label>
        <input id="xFile" type="file" accept="image/*,application/pdf">
        <div id="xPrev"></div>
        <button class="btn" id="xSave">${saveLabel}</button>
        <div class="err" id="err"></div>
        ${f.needsApproval && !x ? '<p class="hint">An Association member (or a Committee Member, up to ₹ 2,000) approves it first; you get a message when it is approved.</p>' : ''}
      </div>
      <button class="btn secondary" id="xBack">Cancel</button>`;
    view.querySelectorAll('.seg button').forEach(b => b.onclick = () => { expTower = b.dataset.t; showAddExpense(b.dataset.t); });
    const backTo = () => { if (pre.taskId) { bldSec = 'tasks'; bldOpenTask = pre.taskId; expTower = f.tower; show('building'); } else show('expenses'); };
    $('#xBack').onclick = backTo;
    if ($('#xFrom')) {                                                    // the task's photos as small pictures: tap the bill (works without any comment)
      const sync = () => { const id = $('#xFrom').value; $('#xFileL').hidden = $('#xFile').hidden = !!id;
        view.querySelectorAll('[data-pick]').forEach(b => b.classList.toggle('on', b.dataset.pick === id)); };
      view.querySelectorAll('[data-pick]').forEach(async b => {
        b.onclick = () => { $('#xFrom').value = b.dataset.pick; sync(); };
        const id = b.dataset.pick; if (!id) return;
        try { if (!bldPhotoCache[id]) { const p = await api('buildingTaskPhoto', { commentId: id }); bldPhotoCache[id] = 'data:' + p.mime + ';base64,' + p.data; }
              b.querySelector('.pimg').innerHTML = `<img alt="${esc(b.title)}" src="${bldPhotoCache[id]}">`; } catch (e) { /* the label stays */ }
      });
      sync();
    }
    $('#xFile').onchange = async () => {
      const file = $('#xFile').files[0];
      receipt = null; $('#xPrev').innerHTML = ''; $('#err').textContent = '';
      if (!file) return;
      try {
        receipt = file.type === 'application/pdf' ? await readPdf(file) : await shrinkImage(file);
        $('#xPrev').innerHTML = receipt.preview ? `<img class="receipt-prev" alt="Receipt" src="${receipt.preview}">`
                                                : `<div class="hint">📄 ${esc(file.name)}</div>`;
      } catch (e) { $('#err').textContent = e.message; $('#xFile').value = ''; }
    };
    $('#xPre').onchange = () => { const v = $('#xPre').value; if (v) { $('#xDesc').value = v; $('#xAmt').focus(); } };
    $('#xSave').onclick = async () => {
      const b = $('#xSave'); $('#err').textContent = '';
      const data = { tower: f.tower, date: $('#xDate').value, description: $('#xDesc').value, amount: $('#xAmt').value,
                     paidBy: $('#xPaid').value, ratio: $('#xRatio') ? $('#xRatio').value : '', note: $('#xNote').value };
      if (!data.date) { $('#err').textContent = 'Please enter the date.'; return; }
      if (!data.description.trim()) { $('#err').textContent = 'Please describe the expense.'; return; }
      if (!(Number(String(data.amount).replace(/[₹,\s]/g, '')) > 0)) { $('#err').textContent = 'Please enter the amount.'; return; }
      if (!data.paidBy) { $('#err').textContent = 'Please choose who paid, or whom to pay.'; return; }
      if (receipt) data.receipt = { mime: receipt.mime, data: receipt.data };
      if (pre.taskId) { data.taskId = pre.taskId; if (!receipt && $('#xFrom') && $('#xFrom').value) data.receiptFrom = $('#xFrom').value; }
      b.disabled = true; b.textContent = 'Saving…';
      try {
        if (x) {
          data.id = x.id;
          const r = await api('editExpense', data);
          toast(r.row ? `Row ${r.row} corrected ✅` : 'Changes saved ✅');
        } else {
          const r = await api('addExpense', data);
          toast(r.status === 'added' ? `Added to the ${towerName(f.tower)} expenses sheet ✅` : 'Sent for approval ✅');
        }
        expTower = f.tower; if (pre.taskId) return backTo(); show('expenses');
      } catch (e) {
        $('#err').textContent = e.message; b.disabled = false;
        b.textContent = saveLabel;
      }
    };
  }

  // ---------------------------------------------------------------- temple funds (read-only for all; add: see server)
  async function renderTemple() {
    const r = await api('fund', { fund: fundView });
    const seg = `<div class="seg">${[['temple', '🛕 Saibaba Temple'], ['ganesh', '🐘 Ganesh Fund']].map(([v, l]) =>
      `<button data-f="${v}" class="${v === fundView ? 'on' : ''}">${l}</button>`).join('')}</div>`;
    const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    view.innerHTML = `
      <h1>Temple · ${esc(r.title)}</h1>${seg}
      <div class="card"><div class="muted">Available balance</div>
        <div class="big ${r.balance < 0 ? 'out' : 'in'}">${rupees(r.balance)}</div></div>
      ${r.canAdd ? `<div class="card"><button class="btn secondary" id="fShow">➕ Add entry</button>
        <div id="fForm" hidden>
          <label for="fDate">Date</label><input id="fDate" type="date" max="${today}" value="${today}">
          <label for="fKind">Type</label>
          <select id="fKind"><option value="debit">Debit – money spent</option><option value="credit">Credit – money received</option></select>
          <label for="fDesc">Description</label><input id="fDesc" maxlength="200" placeholder="e.g. Pooja items">
          <label for="fAmt">Amount (₹)</label><input id="fAmt" inputmode="decimal" placeholder="0">
          ${r.hasNote ? '<label for="fNote">Note (optional)</label><input id="fNote" maxlength="300">' : ''}
          <button class="btn" id="fSave">Add to ${esc(r.title)} sheet</button><div class="err" id="fErr"></div>
        </div></div>` : ''}
      <div class="card" style="padding:0;overflow-x:auto"><table class="ledger">
        <thead><tr><th class="d">Date</th><th>Description</th><th class="n">Debit</th><th class="n">Credit</th><th class="n">Balance</th></tr></thead>
        <tbody>${r.rows.length ? r.rows.map(x => `<tr${x.credit ? ' class="cr"' : ''}>
          <td class="d">${esc(x.date)}</td><td>${esc(x.desc)}${x.note ? `<div class="sub">${esc(x.note)}</div>` : ''}</td>
          <td class="n">${x.debit ? rupees(x.debit) : ''}</td><td class="n">${x.credit ? rupees(x.credit) : ''}</td>
          <td class="n">${x.balance === null ? '' : rupees(x.balance)}</td></tr>`).join('')
          : '<tr><td colspan="5" class="muted">No entries yet.</td></tr>'}</tbody></table></div>
      <p class="hint">Newest first${r.monthLimit ? ` · 🗓️ last ${r.monthLimit} months` : ''}${r.total > r.rows.length ? ` · showing the latest ${r.rows.length} of ${r.total}` : ''}.</p>`;
    view.querySelectorAll('.seg button').forEach(b => b.onclick = () => { fundView = b.dataset.f; show('temple'); });
    if (!r.canAdd) return;
    $('#fShow').onclick = () => { $('#fForm').hidden = false; $('#fShow').hidden = true; $('#fDesc').focus(); };
    $('#fSave').onclick = async () => {
      const b = $('#fSave'), amount = $('#fAmt').value.trim(), desc = $('#fDesc').value.trim();
      $('#fErr').textContent = '';
      if (!desc || !(Number(amount.replace(/,/g, '')) > 0)) return ($('#fErr').textContent = 'Please fill the description and amount.');
      const kind = $('#fKind').value;
      if (!confirm(`Add to ${r.title}?\n\n${kind === 'credit' ? 'Credit (received)' : 'Debit (spent)'}: ₹ ${amount}\n${desc}`)) return;
      b.disabled = true; b.textContent = 'Saving…';
      try {
        await api('fundAdd', { fund: fundView, date: $('#fDate').value, kind, desc, amount, note: $('#fNote') ? $('#fNote').value : '' });
        toast('Added ✅'); show('temple');
      } catch (e) { $('#fErr').textContent = e.message; b.disabled = false; b.textContent = 'Add to ' + r.title + ' sheet'; }
    };
  }

  // ---------------------------------------------------------------- maintenance grid (this month)
  async function renderGrid() {
    const flatView = localStorage.getItem('jrt_grid_view') !== '3d';     // flat grid by default (user 2026-12-30); 🧊 3D on request
    const [r, nt, hist] = await Promise.all([api('collections', { tower: expTower }),
      api('maintNotes', { tower: expTower || me.tower }).catch(() => null),
      flatView ? null : api('collectionsHistory', { tower: expTower }).catch(() => null)]);
    const use3d = !!(hist && hist.months && hist.months.length > 1);
    const head = `<tr><th>Floor</th>${r.header.map(h => `<th>${esc(h)}</th>`).join('')}</tr>`;
    const body = r.floors.map(f => `<tr><th>${esc(f.floor)}</th>${f.cells.map(c => {
      if (c.state === 'none') return '<td class="g-none"></td>';
      const mine = c.flat === r.myFlat ? ' g-mine' : '';
      return `<td class="g-${c.state}${mine}" title="${esc(c.flat)}">${c.state === 'paid' ? '✓' : ''}</td>`;
    }).join('')}</tr>`).join('');
    view.innerHTML = `
      <h1>Maintenance · ${towerName(r.tower)}</h1>${towerSeg(r.tower)}
      <div class="card">
        <div class="row"><b>${esc(r.month)}</b><span class="muted">${r.updated ? 'Updated ' + esc(r.updated) : ''}</span></div>
        ${r.received && r.received.total !== null ? `<div class="received">
          <div><div class="muted">Maintenance received</div><div class="big in">${rupees(r.received.total)}</div></div>
          <div class="muted" style="text-align:right">${r.received.count !== null ? esc(r.received.count) + ' flats paid' : ''}
            ${r.received.perFlat ? '<br>' + rupees(r.received.perFlat) + ' per flat' : ''}
            ${r.received.perFlat && r.due ? `<br>Pending ${r.due} × ${rupees(r.received.perFlat)} = <b class="out">${rupees(r.due * r.received.perFlat)}</b>` : ''}</div>
        </div>` : ''}
        ${use3d ? stack3dHtml(hist) : `<table class="grid">${head}${body}</table>`}
        <div class="row" style="margin-top:6px;justify-content:flex-end">
          <button class="btn small secondary" id="gView">${flatView || !use3d ? '🧊 3D months view' : '▦ Flat view'}</button></div>
        <div class="row" style="margin-top:10px">
          <span><span class="chip ok">✓ Paid ${r.paid}</span> <span class="chip warn">Pending ${r.due}</span></span>
        </div>
        ${r.myFlat ? '<p class="hint">Your flat has an orange border.</p>' : ''}
      </div>
      <p class="muted">Ticked when the payment shows in the bank statement (checked every morning).</p>
      ${nt ? notesHtml(nt) : ''}`;
    view.querySelectorAll('.seg button').forEach(b => b.onclick = () => { expTower = b.dataset.t; show('grid'); });
    $('#gView').onclick = () => { localStorage.setItem('jrt_grid_view', flatView || !use3d ? '3d' : 'flat'); show('grid'); };
    if (use3d) bindStack3d(hist);
    if (nt) bindNotes(nt);
  }

  // ---- 3D months view: one grid per month stacked like cards - this month in front, older months behind
  // (x = flat number, y = floor, z = month). ◀ ▶ / slider / swipe bring a month to the front; tap a flat = its history.
  const mShort = l => { const p = String(l).split(' '); return p[0].slice(0, 3) + ' ' + (p[1] || '').slice(2); };
  function stack3dHtml(h) {
    const layer = (m, i) => `<div class="layer src-${m.source}" data-i="${i}">
        <div class="layer-title">${esc(m.label)}${m.source === 'bank' ? ' <span>· from bank statement</span>' : ''}</div>
        <table class="grid g3"><tr><th></th>${h.header.map(u => `<th>${esc(u)}</th>`).join('')}</tr>
        ${h.layout.map(f => `<tr><th>${esc(f.floor)}</th>${f.units.map(fl => {
          if (!fl) return '<td class="g-none"></td>';
          const st = m.cells[fl] || 'due';
          return `<td class="g-${st}${fl === h.myFlat ? ' g-mine' : ''}" data-flat="${esc(fl)}">${st === 'paid' ? '✓' : ''}</td>`;
        }).join('')}</tr>`).join('')}</table></div>`;
    return `<div class="stack-ctrl">
        <button class="btn small secondary" id="stOlder">◀ Older</button>
        <div class="st-label"><b id="stLabel"></b><div class="muted" id="stCount"></div></div>
        <button class="btn small secondary" id="stNewer">Newer ▶</button></div>
      <div class="stack3d" id="stack3d"><div class="scene">${h.months.map(layer).join('')}</div></div>
      <div class="row" style="gap:8px;margin-top:4px">
        <button class="btn small secondary" id="stPlay">▶ Play</button>
        <input type="range" id="stRange" min="0" max="${h.months.length - 1}" value="${h.months.length - 1}" style="flex:1" aria-label="Month">
      </div>
      <div class="row muted" style="font-size:12px"><span>${esc(mShort(h.months[h.months.length - 1].label))}</span><span>${esc(mShort(h.months[0].label))}</span></div>
      <div id="stFlat" class="hint"></div>`;
  }
  function bindStack3d(h) {
    const n = h.months.length, layers = [...view.querySelectorAll('#stack3d .layer')];
    const STEP_X = 7, STEP_Y = 14, STEP_Z = 45, DEPTH = 6;
    let k = 0, timer = null;
    const box = $('#stack3d');
    const place = () => {
      layers.forEach((el, i) => {
        const d = i - k;
        if (d < 0) { el.style.transform = 'translate3d(0, 60px, 160px)'; el.style.opacity = 0; el.style.pointerEvents = 'none'; return; }
        el.style.transform = `translate3d(${d * STEP_X}px, ${-d * STEP_Y}px, ${-d * STEP_Z}px)`;
        el.style.opacity = d === 0 ? 1 : d > DEPTH ? 0 : Math.max(0.25, 0.85 - d * 0.1);
        el.style.zIndex = n - d; el.style.pointerEvents = d === 0 ? 'auto' : 'none';
        el.classList.toggle('front', d === 0);
      });
      const m = h.months[k], cells = Object.values(m.cells);
      $('#stLabel').textContent = m.label;
      $('#stCount').textContent = '✓ ' + cells.filter(s => s === 'paid').length + ' paid · ' + cells.filter(s => s !== 'paid').length + ' pending';
      $('#stRange').value = n - 1 - k;
      $('#stOlder').disabled = k >= n - 1; $('#stNewer').disabled = k <= 0;
    };
    const fit = () => {                                  // room above the front card for the older ones peeking out
      const pt = Math.round(Math.min(n - 1, DEPTH) * STEP_Y * 0.45), f = layers[0];
      layers.forEach(el => { el.style.top = pt + 'px'; });
      if (f) box.style.height = (f.offsetHeight + pt + 8) + 'px';
    };
    const go = i => { k = Math.max(0, Math.min(n - 1, i)); place(); };
    const stop = () => { if (timer) { clearInterval(timer); timer = null; $('#stPlay').textContent = '▶ Play'; } };
    $('#stOlder').onclick = () => { stop(); go(k + 1); };
    $('#stNewer').onclick = () => { stop(); go(k - 1); };
    $('#stRange').oninput = e => { stop(); go(n - 1 - Number(e.target.value)); };
    $('#stPlay').onclick = () => {                                   // towards the newest, one month a second
      if (timer) return stop();
      if (k <= 0) go(n - 1);                                         // at the newest: start again from the oldest, else go on from here
      $('#stPlay').textContent = '⏸ Stop';
      timer = setInterval(() => { if (k <= 0 || !document.body.contains(box)) return stop(); go(k - 1); }, 1000);
    };
    let x0 = null;
    box.addEventListener('touchstart', e => { x0 = e.touches[0].clientX; }, { passive: true });
    box.addEventListener('touchend', e => { if (x0 === null) return; const dx = e.changedTouches[0].clientX - x0; x0 = null;
      if (Math.abs(dx) > 40) { stop(); go(dx > 0 ? k + 1 : k - 1); } });
    // tap a flat on the front month: its paid history over all months (the z axis)
    box.addEventListener('click', e => {
      const td = e.target.closest('td[data-flat]'); if (!td) return;
      const fl = td.dataset.flat;
      view.querySelectorAll('#stack3d td.g-sel').forEach(x => x.classList.remove('g-sel'));
      view.querySelectorAll('#stack3d td[data-flat="' + fl + '"]').forEach(x => x.classList.add('g-sel'));
      $('#stFlat').innerHTML = '<b>Flat ' + esc(fl) + '</b>: ' + h.months.slice().reverse().map(m =>
        esc(mShort(m.label)) + ' ' + (m.cells[fl] === 'paid' ? '✅' : '⏳')).join(' · ');
    });
    fit(); place();
  }

  // ---- notes on the Maintenance page: admins + the tower's Association members write; everyone of the tower reads
  const noteItem = n => `<div class="item" data-note="${esc(n.id)}">
      <div style="white-space:pre-wrap">${esc(n.text)}</div>
      <div class="row" style="margin-top:4px"><span class="muted">${esc(n.byName || n.by)} · ${esc(n.date)} ${esc(n.time)}${n.edited ? ' · edited' : ''}</span>
        ${n.canEdit ? `<span><button class="btn small secondary" data-nedit2="${esc(n.id)}">✏️</button>
          <button class="btn small secondary" data-ndel2="${esc(n.id)}">🗑️</button></span>` : ''}</div></div>`;

  function notesHtml(nt) {
    return `<h2>📝 Notes</h2>
      ${nt.canAdd ? `<div class="card" id="noteForm">
        <textarea id="nText" rows="3" maxlength="1000" placeholder="Add a note (e.g. 1-305 paid in cash to the treasurer)"></textarea>
        <div class="row" style="margin-top:8px"><span class="muted" id="nEditing"></span>
          <span><button class="btn small secondary" id="nCancel" hidden>Cancel</button> <button class="btn small" id="nSave">Save note</button></span></div>
      </div>` : ''}
      ${nt.notes.length ? `<div class="card list">${nt.notes.map(noteItem).join('')}</div>`
        : `<div class="card muted">No notes yet.</div>`}`;
  }

  function bindNotes(nt) {
    const byId = {};
    nt.notes.forEach(n => { byId[n.id] = n; });
    let editing = null;
    const reset = () => { editing = null; $('#nText').value = ''; $('#nEditing').textContent = '';
                          $('#nCancel').hidden = true; $('#nSave').textContent = 'Save note'; };
    if ($('#nSave')) {
      $('#nCancel').onclick = reset;
      $('#nSave').onclick = async () => {
        const b = $('#nSave'); b.disabled = true;
        try {
          await api('maintNoteSave', { tower: nt.tower, id: editing, text: $('#nText').value });
          toast(editing ? 'Note updated ✅' : 'Note saved ✅'); show('grid');
        } catch (e) { toast(e.message); b.disabled = false; }
      };
    }
    view.querySelectorAll('[data-nedit2]').forEach(b => b.onclick = () => {
      const n = byId[b.dataset.nedit2];
      if (!$('#nText')) return toast('Only admins and association members of this tower can edit here.');
      editing = n.id; $('#nText').value = n.text;
      $('#nEditing').textContent = 'Editing a note'; $('#nCancel').hidden = false; $('#nSave').textContent = 'Update note';
      $('#noteForm').scrollIntoView({ behavior: 'smooth' }); $('#nText').focus();
    });
    view.querySelectorAll('[data-ndel2]').forEach(b => b.onclick = async () => {
      if (!confirm('Delete this note?')) return;
      b.disabled = true;
      try { await api('maintNoteDelete', { id: b.dataset.ndel2 }); toast('Note deleted'); show('grid'); }
      catch (e) { toast(e.message); b.disabled = false; }
    });
  }

  // bank vs JRT books (Association of the tower + admins only - the server sends it only to them)
  // Whole rupees; up to ₹ 2 difference counts as matched (user 2026-12-24; same RECON_TOLERANCE in jrt_maint.py validate)
  const RECON_TOLERANCE = 2;
  function reconCard(x) {
    if (!x) return '';
    const n = v => (v === null || v === undefined ? '–' : '₹ ' + Math.round(Number(v)).toLocaleString('en-IN'));
    const ok = x.difference !== null && Math.abs(x.difference) <= RECON_TOLERANCE;
    return `<div class="card ledger-card" style="border-left:4px solid ${ok ? 'var(--ok)' : 'var(--bad)'}">
      <div class="row ledger-title"><b>🏦 Bank vs JRT accounts</b>${ok ? '<span class="chip ok">✅ Matched</span>' : '<span class="chip bad">⚠️ Difference</span>'}</div>
      <div class="ledger-wrap"><table class="ledger summary"><tbody>
        <tr><td>Balance in bank account</td><td class="n">${n(x.bank)}</td></tr>
        <tr><td>Amount as per JRT data</td><td class="n">${n(x.books)}</td></tr>
        ${x.adjustment ? `<tr><td>Adjustment</td><td class="n">${n(x.adjustment)}</td></tr>` : ''}
        <tr class="tot"><td>Difference</td><td class="n ${ok ? 'in' : 'out'}">${n(x.difference)}</td></tr>
      </tbody></table></div>
      <div class="hint" style="padding:6px 4px 0">As of today, from the balance sheet. Should be ₹ 0 after the month-end clearance (up to ₹ 2 is fine). Visible to association members only.</div>
    </div>`;
  }

  // ---------------------------------------------------------------- balance sheet (one month)
  const amt = n => (n === null || n === undefined ? '' : '₹ ' + Math.round(Number(n)).toLocaleString('en-IN'));   // balance sheet: whole rupees
  async function renderBalance() {
    const r = await api('balance', { tower: expTower, month: balMonth });
    const i = r.months.indexOf(r.month);
    const older = i >= 0 ? r.months[i + 1] : r.months[0];
    const newer = i > 0 ? r.months[i - 1] : '';
    const n0 = v => (v === null || v === undefined || v === 0 ? '' : Math.round(v).toLocaleString('en-IN'));
    const sec = s => `
      <div class="card ledger-card">
        <div class="row ledger-title"><b>${esc(s.title)}</b><span class="amt">${amt(s.closing)}</span></div>
        <div class="ledger-wrap"><table class="ledger">
          <thead><tr><th class="d">Date</th><th>Description</th><th class="n">Debit</th><th class="n">Credit</th><th class="n">Balance</th></tr></thead>
          <tbody>
            ${s.opening !== null ? `<tr class="open"><td class="d"></td><td>Opening balance</td><td></td><td></td><td class="n">${n0(s.opening)}</td></tr>` : ''}
            ${s.rows.length ? s.rows.map(x => `<tr class="${x.credit ? 'cr' : ''}">
              <td class="d">${esc(String(x.date).slice(0, 6))}</td><td>${esc(x.desc)}</td>
              <td class="n">${n0(x.debit)}</td><td class="n">${n0(x.credit)}</td><td class="n">${n0(x.bal)}</td></tr>`).join('')
              : '<tr><td></td><td class="muted" colspan="4">No entries this month</td></tr>'}
          </tbody>
          <tfoot><tr><td class="d"></td><td>Total · closing</td><td class="n">${n0(s.out)}</td><td class="n">${n0(s.in)}</td><td class="n">${n0(s.closing)}</td></tr></tfoot>
        </table></div>
      </div>`;
    view.innerHTML = `
      <h1>Balance sheet · ${towerName(r.tower)}</h1>${towerSeg(r.tower)}
      <div class="card row">
        <button class="btn small secondary" id="mOlder" ${older ? '' : 'disabled style="visibility:hidden"'}>‹</button>
        <b>${esc(r.monthName)}</b>
        <button class="btn small secondary" id="mNewer" ${newer ? '' : 'disabled style="visibility:hidden"'}>›</button>
      </div>${r.monthLimit ? `<div class="hint" style="margin:-6px 4px 10px">🗓️ Last ${r.monthLimit} months</div>` : ''}
      ${r.summary.length ? `<div class="card ledger-card"><div class="ledger-wrap"><table class="ledger summary">
        <thead><tr><th>Balances today</th><th class="n">₹</th></tr></thead>
        <tbody>${r.summary.map(x => `<tr class="${/total/i.test(x.label) ? 'tot' : ''}"><td>${esc(x.label)}</td><td class="n">${Math.round(x.value).toLocaleString('en-IN')}</td></tr>`).join('')}</tbody>
        </table></div></div>` : ''}
      ${reconCard(r.reconcile)}
      ${r.sections.map(sec).join('')}`;
    view.querySelectorAll('.seg button').forEach(b => b.onclick = () => { expTower = b.dataset.t; show('balance'); });
    if (older) $('#mOlder').onclick = () => { balMonth = older; show('balance'); };
    if (newer) $('#mNewer').onclick = () => { balMonth = newer; show('balance'); };
  }

  // ---------------------------------------------------------------- admin: members & logins, notices
  const stateChip = s => ({ active: '<span class="chip ok">Active</span>', 'not joined': '<span class="chip">Not joined</span>',
    invited: '<span class="chip warn">Code sent</span>', locked: '<span class="chip bad">Locked</span>',
    disabled: '<span class="chip bad">Disabled</span>' }[s] || esc(s));

  async function renderAdmin() {
    const sub = `<div class="seg wrap admseg">${[['members', '👥 Members'], ['dues', '💰 Dues'], ['notices', '📢 Notices'], ['scheduled', '🗓️ Scheduled'], ...(me.gate ? [['gate', '🚪 Gate']] : []), ['activity', '📜 Activity']].map(([v, l]) =>
      `<button data-v="${v}" class="${v === adminView ? 'on' : ''}">${l}</button>`).join('')}</div>`;
    if (adminView === 'notices') { view.dataset.tower = me.tower; return renderAdminNotices(sub); }   // notices: own colour
    if (adminView === 'dues') return renderAdminDues(sub);
    if (adminView === 'scheduled') { view.dataset.tower = me.tower; return renderAdminScheduled(sub); }
    if (adminView === 'activity') { view.dataset.tower = me.tower; return renderActivity(sub); }
    if (adminView === 'gate') { view.dataset.tower = me.tower; return renderGateLog(sub); }
    const r = await api('adminMembers', { tower: expTower || me.tower });
    const c = r.counts;
    const filters = [['all', 'All', c.total], ['active', 'Active', c.active], ['not joined', 'Not joined', c.notJoined],
      ['invited', 'Code sent', c.invited], ['locked', 'Locked', c.locked], ['disabled', 'Disabled', c.disabled]]
      .filter(f => f[0] === 'all' || f[2]);
    const shown = r.members.filter(m => memberFilter === 'all' || m.state === memberFilter);
    view.innerHTML = `
      <div class="row"><h1>Admin · ${towerName(r.tower)}</h1></div>${sub}${towerSeg(r.tower)}
      <div class="filters">${filters.map(f => `<button class="chip ${f[0] === memberFilter ? 'on' : ''}" data-f="${esc(f[0])}">${f[1]} ${f[2]}</button>`).join('')}</div>
      <input id="mSearch" placeholder="Search flat or name" style="margin-bottom:10px">
      <div class="card ledger-card"><div class="ledger-wrap"><table class="ledger members">
        <thead><tr><th class="d">Flat</th><th>Name</th><th class="c">Login</th><th class="c">Role</th></tr></thead>
        <tbody>${shown.map(m => `<tr data-login="${esc(m.login)}" data-q="${esc((m.login + ' ' + m.name).toLowerCase())}">
          <td class="d"><b>${esc(m.isSecurity ? '🚪' : m.flat)}</b>${m.isTenant ? '<div class="sub">tenant</div>' : ''}${m.isSecurity ? '<div class="sub">gate</div>' : ''}</td>
          <td>${esc(m.name || '–')}${m.hasMobile ? '' : '<div class="sub out">no mobile in Setup</div>'}</td>
          <td class="c">${stateChip(m.state)}</td>
          <td class="c role">${[[m.isSecurity, '👮', 'gate phone'], [m.isTenant, '🏠', 'tenant'], [m.admin, '🛠️', 'admin'], [m.association, '🏛️', 'association'],
            [m.bank, '🏦', 'bank'], [m.team, '👥', 'committee member'], [m.temple, '🛕', 'temple']].filter(x => x[0]).map(x => `<span title="${x[2]}">${x[1]}</span>`).join('')}</td></tr>`).join('')}</tbody>
      </table></div><div class="hint" style="padding:6px 4px 0">Tap a flat to manage it · 🛠️ admin · 🏛️ association (approves any expense) · 🏦 bank (uploads statement) · 👥 committee member (approves expenses up to ₹ 2,000) · 🛕 temple (adds temple entries) · 🏠 tenant (login T1-101-T: no balance sheet, expenses or temple) · 👮 gate phone (login SECURITY)</div></div>`;
    view.querySelectorAll('.seg button[data-v]').forEach(b => b.onclick = () => { adminView = b.dataset.v; show('admin'); });
    view.querySelectorAll('.seg button[data-t]').forEach(b => b.onclick = () => { expTower = b.dataset.t; show('admin'); });
    view.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { memberFilter = b.dataset.f; show('admin'); });
    $('#mSearch').oninput = e => {
      const q = e.target.value.trim().toLowerCase();
      view.querySelectorAll('tr[data-q]').forEach(tr => { tr.hidden = q && !tr.dataset.q.includes(q); });
    };
    const byLogin = {};
    r.members.forEach(m => { byLogin[m.login] = m; });
    view.querySelectorAll('tr[data-login]').forEach(tr => tr.onclick = () => showMember(byLogin[tr.dataset.login]));
  }

  // ➕ UPI info (2026-12-24): one new row in Setup > UPI (FlatNo | Type | Value), so the statement run finds the flat of a
  // payment from a new UPI id. Opened from the admin's "Flat No. Unknown" WhatsApp / popup (filled in) or the button.
  const UPI_HINT = {
    'UPI-ID': 'As in the bank statement: "…/PALLA DU/<b>DBSS/prasadpall</b>/…" → <b>prasadpall@dbss</b> (the id part, then the bank code).',
    'Name': 'The name exactly as in the bank statement, e.g. <b>PALLA DU</b> (at least 5 letters).',
    'MobileNo': '10-digit mobile number (for UPI ids like 98xxxxxxxx@ybl). It also gets this flat\'s dues WhatsApp reminders.'
  };
  function showUpiAdd(p) {
    const m = document.createElement('div');
    m.className = 'modal';
    const type = Object.keys(UPI_HINT).includes(p.type) ? p.type : 'UPI-ID';
    m.innerHTML = `<div class="sheet" role="dialog" aria-label="Add UPI info" style="max-height:92vh;overflow:auto">
      <div class="row"><h2 style="margin:0">➕ UPI info</h2><button class="linkbtn" data-x aria-label="Close" style="font-size:24px">✕</button></div>
      <div class="hint" style="margin:6px 0 10px">Adds one row to Setup → UPI. The next statement run then finds this flat by itself.</div>
      <label for="uFlat">Flat No</label><select id="uFlat"><option value="">Loading flats…</option></select>
      <label for="uType" style="margin-top:10px">Type</label>
      <select id="uType">${Object.keys(UPI_HINT).map(t => `<option ${t === type ? 'selected' : ''}>${t}</option>`).join('')}</select>
      <label for="uVal" style="margin-top:10px">Value</label><input id="uVal" autocomplete="off" value="${esc(p.value || '')}">
      <div class="hint" id="uHint" style="margin-top:6px"></div>
      <div class="err" id="uErr"></div>
      <button class="btn" id="uSave" style="margin-top:10px">Save to Setup</button>
      <div id="uSug"></div></div>`;
    document.body.appendChild(m);
    const close = () => m.remove();
    m.onclick = e => { if (e.target === m) close(); };
    m.querySelector('[data-x]').onclick = close;
    const hint = () => { m.querySelector('#uHint').innerHTML = UPI_HINT[m.querySelector('#uType').value]; };
    m.querySelector('#uType').onchange = hint; hint();
    const sel = m.querySelector('#uFlat');
    api('adminSetupUpi', { list: 1 }).then(r => {
      const opts = chosen => '<option value="">– choose the flat –</option>' + r.flats.map(f =>
        `<option value="${esc(f.flat)}" ${f.flat === chosen ? 'selected' : ''}>${esc(f.flat)}${f.name ? ' · ' + esc(f.name) : ''}</option>`).join('');
      sel.innerHTML = opts(p.flat);
      upiSuggest(m, r.suggestions || [], opts);
    }).catch(e => { m.querySelector('#uErr').textContent = e.message; });
    m.querySelector('#uSave').onclick = async () => {
      const b = m.querySelector('#uSave'), err = m.querySelector('#uErr');
      b.disabled = true; err.textContent = '';
      try {
        const r = await api('adminSetupUpi', { flat: m.querySelector('#uFlat').value, type: m.querySelector('#uType').value, value: m.querySelector('#uVal').value });
        close(); toast(`✅ Saved: ${r.flat} · ${r.type} ${r.value} - the statement is checked again now`);
      } catch (e) { err.textContent = e.message; b.disabled = false; }
    };
  }

  // Suggested from recent payments (user 2027-01-01): the phone's no-flat check (credits of a maintenance amount with no
  // flat) with a guessed flat and the UPI id / name to add - tick any number, correct them, Save selected (one call).
  function upiSuggest(m, list, opts) {
    const box = m.querySelector('#uSug');
    // one card per payment (key = date|amount|text, then |Type): its flat + a checkbox line per Type (UPI-ID first, Name)
    const groups = [];
    list.forEach(x => {
      const k = String(x.key).split('|').slice(0, 3).join('|');
      let g = groups.find(y => y.k === k);
      if (!g) groups.push(g = { k, x, lines: [] });
      g.lines.push(x);
    });
    groups.forEach(g => g.lines.sort((a, b) => (a.type === 'UPI-ID' ? 0 : 1) - (b.type === 'UPI-ID' ? 0 : 1)));
    if (!groups.length) { box.innerHTML = ''; return; }
    const line = (y, gi, li) => `<div class="row" data-line="${gi}-${li}" style="gap:6px;margin-top:6px;justify-content:flex-start">
        <input type="checkbox" data-c style="width:20px;height:20px;flex:none">
        <select data-t style="width:auto;flex:none">${Object.keys(UPI_HINT).map(t => `<option ${t === y.type ? 'selected' : ''}>${t}</option>`).join('')}</select>
        <input data-v autocomplete="off" value="${esc(y.value)}" style="flex:1;min-width:0"></div><div class="err" data-e></div>`;
    box.innerHTML = `<hr style="margin:18px 0 10px;border:0;border-top:2px solid #999">
      <h3 style="margin:0 0 4px">💡 Suggested from recent payments (${groups.length})</h3>
      <div class="hint" style="margin-bottom:8px">Maintenance received, but no flat found. Check the flat, tick the UPI-ID and/or Name to add, then Save selected.</div>
      ${groups.map((g, gi) => `<div class="card" data-sug="${gi}" style="padding:10px;margin:8px 0">
        <b>${esc(g.x.date)} · ${rupees(g.x.amount)}</b>
        <div class="muted" style="font-size:12px;word-break:break-all;margin:4px 0">${esc(g.x.desc)}</div>
        ${g.x.why ? `<div class="muted" style="font-size:12px">🤔 ${esc(g.x.why)}${g.x.alt ? ' · or ' + esc(g.x.alt) + '?' : ''}</div>` : '<div class="muted" style="font-size:12px">🤔 no guess - choose the flat</div>'}
        <select data-f style="margin-top:6px">${opts(g.x.flat)}</select>
        ${g.lines.map((y, li) => line(y, gi, li)).join('')}</div>`).join('')}
      <button class="btn" id="uSaveAll" style="margin-top:6px" disabled>💾 Save selected (0)</button>`;
    const btn = box.querySelector('#uSaveAll');
    const picked = () => [...box.querySelectorAll('[data-line]')].filter(l => l.querySelector('[data-c]').checked);
    const count = () => { const n = picked().length; btn.textContent = `💾 Save selected (${n})`; btn.disabled = !n; };
    box.addEventListener('change', e => { if (e.target.matches('[data-c]')) count(); });
    box.addEventListener('input', e => {                          // editing a line ticks it
      const l = e.target.closest('[data-line]');
      if (l && !e.target.matches('[data-c]')) { l.querySelector('[data-c]').checked = true; count(); }
    });
    btn.onclick = async () => {
      const lines = picked();
      const items = lines.map(l => ({ flat: l.closest('[data-sug]').querySelector('[data-f]').value,
        type: l.querySelector('[data-t]').value, value: l.querySelector('[data-v]').value }));
      btn.disabled = true; btn.textContent = 'Saving…';
      try {
        const r = await api('adminSetupUpi', { items });
        let ok = 0;
        r.results.forEach((x, i) => {
          const l = lines[i], err = l.nextElementSibling;
          if (x.ok) { ok++; const card = l.closest('[data-sug]'); err.remove(); l.remove(); if (!card.querySelector('[data-line]')) card.remove(); }
          else err.textContent = '❌ ' + x.error;
        });
        toast((ok === items.length ? `✅ Saved ${ok} to Setup` : `Saved ${ok} of ${items.length} - see the ❌ lines`) + (ok ? ' - the statement is checked again now' : ''));
        if (!box.querySelector('[data-sug]')) box.innerHTML = '<div class="hint" style="margin-top:14px">✅ All suggestions saved.</div>';
        else count();
      } catch (e) { toast(e.message); count(); }
    };
  }

  function showMember(m) {
    const canAdminToggle = !m.fixedAdmin && !m.me;
    view.innerHTML = `
      <h1>${esc(m.login)}</h1>
      <div class="card">
        <div class="row"><b>${esc(m.name || '–')}</b>${stateChip(m.state)}</div>
        ${m.tenant ? `<div class="muted">Tenant: ${esc(m.tenant)}</div>` : ''}
        <div class="muted">${m.hasMobile ? 'WhatsApp ******' + esc(m.mobileEnd) : '⚠️ No mobile number in the Setup tab - cannot get WhatsApp codes'}</div>
        <div class="muted">${m.lastLogin ? 'Last login ' + esc(m.lastLogin) : 'Never logged in'}</div>
      </div>
      ${m.isSecurity ? `<div class="card"><b>Role</b><div class="muted">👮 Gate phone - fixed access: gate passes, visitors, deliveries
        and parcels only. Log in once on the gate phone with SECURITY (code goes to the Setup "security" mobile); it stays logged in
        for 6 months. Guard names come from the Setup row "security" (Owner column, separated by /).</div></div>` : m.isTenant ? `<div class="card"><b>Role</b><div class="muted">🏠 Tenant - fixed access: own flat's payments and dues,
        Maintenance and Notices. No Balance sheet, Expenses or Temple; no other roles.<br>To remove the tenant, delete the
        Setup row (or disable the login below).</div></div>` : `<div class="card">
        <b>Role</b>
        <label class="check"><input type="checkbox" id="gAdmin" ${m.admin ? 'checked' : ''} ${canAdminToggle ? '' : 'disabled'}> 🛠️ Admin - members, notices, both towers (approving expenses needs Association or Committee Member)</label>
        ${m.fixedAdmin ? '<div class="hint">Permanent admin (set in the app settings).</div>' : ''}
        <label class="check"><input type="checkbox" id="gAssoc" ${m.association ? 'checked' : ''}> 🏛️ Association - can approve / reject expenses of their tower (any amount)</label>
        <label class="check"><input type="checkbox" id="gBank" ${m.bank ? 'checked' : ''}> 🏦 Bank - can upload the bank statement</label>
        <label class="check"><input type="checkbox" id="gTeam" ${m.team ? 'checked' : ''}> 👥 Committee Member - can approve expenses of their tower up to ₹ 2,000</label>
        <label class="check"><input type="checkbox" id="gTemple" ${m.temple ? 'checked' : ''}> 🛕 Temple - can add Saibaba Temple fund entries</label>
        <button class="btn small" id="gSave" style="margin-top:10px">Save role</button>
      </div>`}
      <div class="card">
        <b>Login</b>
        <div class="actions">
          ${m.state === 'locked' ? '<button class="btn small" id="aUnlock">🔓 Unlock now</button>' : ''}
          ${m.state === 'disabled' ? '<button class="btn small ok" id="aEnable">Enable login</button>'
            : (m.me || m.fixedAdmin ? '' : '<button class="btn small bad" id="aDisable">Disable login</button>')}
        </div>
        ${m.me ? '' : `<label for="aPwd">Set a password for this flat (for members who cannot get the WhatsApp code)</label>
        <input id="aPwd" type="text" autocomplete="off" placeholder="at least 6 characters">
        <button class="btn small" id="aSetPwd" style="margin-top:8px">Set password</button>
        <div class="hint">Tell the member this password; they can change it later with "Get a code on WhatsApp".</div>`}
        <div class="err" id="err"></div>
      </div>
      <button class="btn secondary" id="mBack">Back to members</button>`;
    $('#mBack').onclick = () => show('admin');
    const run = async (b, data, okMsg, confirmMsg) => {
      if (confirmMsg && !confirm(confirmMsg)) return;
      b.disabled = true; $('#err').textContent = '';
      try { await api('adminMember', Object.assign({ loginId: m.login }, data)); toast(okMsg); show('admin'); }
      catch (e) { $('#err').textContent = e.message; b.disabled = false; }
    };
    if ($('#gSave')) $('#gSave').onclick = () => run($('#gSave'), { op: 'groups', team: $('#gTeam').checked, bank: $('#gBank').checked, association: $('#gAssoc').checked, temple: $('#gTemple').checked, admin: $('#gAdmin').checked }, 'Role saved ✅');
    if ($('#aUnlock')) $('#aUnlock').onclick = () => run($('#aUnlock'), { op: 'unlock' }, 'Unlocked ✅');
    if ($('#aEnable')) $('#aEnable').onclick = () => run($('#aEnable'), { op: 'enable' }, 'Login enabled ✅');
    if ($('#aDisable')) $('#aDisable').onclick = () => run($('#aDisable'), { op: 'disable' }, 'Login disabled',
      'Disable ' + m.login + '? They are logged out and cannot log in until enabled again.');
    if ($('#aSetPwd')) $('#aSetPwd').onclick = () => run($('#aSetPwd'), { op: 'password', password: $('#aPwd').value },
      'Password set ✅ - tell the member', 'Set this password for ' + m.login + '? Their current password stops working.');
  }

  // ---------------------------------------------------------------- bank page (admins + 'Bank' role only; the server checks it)
  // how far the statement is loaded, is an upload due, the last lines, upload (check first, nothing saved), recent uploads
  const PDF_STATUS = { waiting: '⏳ waiting to be loaded', loaded: '✅ loaded', failed: '❌ could not be opened – please upload again' };
  // ---------------------------------------------------------------- Bank > 🔁 Auto-pay reminders (2026-12-25)
  // The salaries / charges paid by the bank's auto pay (set up for 12 months): the next reminder date of each. Admins change
  // it; the Association and the bank team see it. Every Saturday the bank team is told about the ones whose date has come.
  const AP_CHIP = { due: '<span class="chip bad">🔴 Renew now</span>', soon: '<span class="chip warn">🟡 Within 30 days</span>',
    ok: '<span class="chip ok">🟢 Scheduled</span>', none: '<span class="chip">No date yet</span>' };
  const apNice = d => d ? new Date(d + 'T12:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '–';
  async function autoPayCard() {
    const r = await api('autoPay');
    const due = r.items.filter(x => x.state === 'due').length, soon = r.items.filter(x => x.state === 'soon').length, none = r.items.filter(x => x.state === 'none').length;
    const next = r.items.find(x => x.date && x.state !== 'due');
    return { r, html: `<div class="card">
      <div class="row"><b>🔁 Auto-pay reminders</b>${due ? `<span class="chip bad">🔴 ${due} to renew</span>` : soon ? `<span class="chip warn">🟡 ${soon} within 30 days</span>` : none ? `<span class="chip">${none} without a date</span>` : '<span class="chip ok">🟢 All scheduled</span>'}</div>
      <p class="muted" style="margin:6px 0 10px">Salaries and charges paid by the bank's auto pay (set up for 12 months). Every Saturday the bank team is reminded of those whose date has come.${next ? ` Next: <b>${esc(next.name)}</b> on ${esc(apNice(next.date))}.` : ''}</p>
      <button class="btn small" id="apOpen">${r.canEdit ? '📅 Set dates' : '📅 Open'}</button></div>` };
  }
  function openAutoPay(r) {
    document.querySelectorAll('.modal.apmodal').forEach(m => m.remove());
    const today = r.today, plus12 = () => { const d = new Date(today + 'T12:00:00'); d.setFullYear(d.getFullYear() + 1); return d.toLocaleDateString('en-CA'); };
    const m = document.createElement('div');
    m.className = 'modal apmodal';
    const row = x => `<div class="card" data-ap="${esc(x.id)}" style="margin:8px 0">
        <div class="row"><b>${esc(x.name)}</b><span data-apchip>${AP_CHIP[x.state] || ''}</span></div>
        ${r.canEdit ? `<label>Next reminder date</label>
          <div class="row" style="gap:6px"><input type="date" data-apdate value="${esc(x.date)}" style="flex:1"><button type="button" class="btn small secondary" data-ap12 title="12 months from today">📅 +12 months</button></div>
          <label>Note (optional)</label><input data-apnote maxlength="300" value="${esc(x.note)}" placeholder="e.g. standing instruction no. / day of the month">
          <div class="actions"><button class="btn small" data-apsave disabled>${x.date ? '✅ Saved' : 'Save'}</button><button class="btn small secondary" data-apdel>🗑️ Remove</button></div>`
        : `<div style="margin-top:4px">📅 Next reminder: <b>${esc(apNice(x.date))}</b></div>${x.note ? `<div class="muted" style="margin-top:4px">${esc(x.note)}</div>` : ''}`}
        ${x.updated ? `<div class="hint" style="margin-top:4px">Updated ${esc(x.updated)}${x.by && x.by !== 'app' ? ' · ' + esc(x.by) : ''}</div>` : ''}
      </div>`;
    m.innerHTML = `<div class="sheet" role="dialog" aria-label="Auto-pay reminders">
      <div class="row"><h2 style="margin:0">🔁 Auto-pay reminders</h2><button type="button" class="btn small secondary" data-apclose>✕ Close</button></div>
      <p class="hint">${r.canEdit ? 'Enter the next reminder date of each payment (when its 12-month auto pay must be renewed).' : 'View only - admins set the dates.'} On Saturdays the bank team gets a WhatsApp and a popup for each payment whose date has come, until a new date is entered.</p>
      ${r.items.map(row).join('')}
      ${r.canEdit ? `<div class="card" style="margin:8px 0"><b>➕ Add a payment</b>
        <input id="apNewName" maxlength="80" placeholder="e.g. Lift AMC" style="margin-top:6px">
        <div class="row" style="gap:6px;margin-top:6px"><input type="date" id="apNewDate" style="flex:1"><button class="btn small" id="apAdd">Add</button></div></div>` : ''}
    </div>`;
    document.body.appendChild(m);
    const close = () => m.remove();
    m.onclick = e => { if (e.target === m) close(); };
    m.querySelector('[data-apclose]').onclick = close;
    const call = async (data, b, msg) => {
      b.disabled = true;
      try { await api('autoPaySave', data); toast(msg); apOpen = true; close(); show('bank'); }
      catch (e) { toast(e.message); b.disabled = false; }
    };
    // Save is off until the date (or the note) is changed; after saving it shows ✅ Saved and is off again (user 2026-12-25)
    const apStateOf = d => { if (!d) return 'none'; if (d <= today) return 'due';
      return (new Date(d + 'T12:00:00') - new Date(today + 'T12:00:00')) / 864e5 <= 30 ? 'soon' : 'ok'; };
    m.querySelectorAll('[data-ap]').forEach(c => {
      const id = c.dataset.ap, x = r.items.find(i => i.id === id);
      const bs = c.querySelector('[data-apsave]'), di = c.querySelector('[data-apdate]'), ni = c.querySelector('[data-apnote]');
      const dirty = () => { if (!bs) return;
        const changed = di.value !== (x.date || '') || ni.value.trim() !== (x.note || '').trim();
        bs.disabled = !changed || !di.value; bs.textContent = changed ? 'Save' : x.date ? '✅ Saved' : 'Save'; };
      if (di) { di.oninput = dirty; di.onchange = dirty; }
      if (ni) ni.oninput = dirty;
      const b12 = c.querySelector('[data-ap12]'); if (b12) b12.onclick = () => { di.value = plus12(); dirty(); };
      if (bs) bs.onclick = async () => { const d = di.value;
        if (!d) return toast('Pick the next reminder date');
        bs.disabled = true; bs.textContent = 'Saving…';
        try {
          await api('autoPaySave', { act: 'save', id, date: d, note: ni.value });
          x.date = d; x.note = ni.value.trim(); x.state = apStateOf(d);
          c.querySelector('[data-apchip]').innerHTML = AP_CHIP[x.state] || '';
          bs.textContent = '✅ Saved'; toast(x.name + ' saved ✅');
          show('bank');                                     // the card behind the popup (the popup stays open)
        } catch (e) { toast(e.message); dirty(); }
      };
      const bd = c.querySelector('[data-apdel]');
      if (bd) bd.onclick = () => { if (confirm('Remove "' + x.name + '" from the reminders?')) call({ act: 'delete', id }, bd, 'Removed'); };
    });
    if ($('#apAdd')) $('#apAdd').onclick = () => { const n = $('#apNewName').value.trim();
      if (!n) return toast('Enter the name of the payment');
      call({ act: 'add', name: n, date: $('#apNewDate').value }, $('#apAdd'), 'Added ✅'); };
  }
  async function bindAutoPay(ap) {
    $('#apOpen').onclick = () => openAutoPay(ap.r);
    if (apOpen) { apOpen = false; openAutoPay(ap.r); }
  }

  async function renderBank() {
    if (!me.canUploadStatement) {                          // Association (not bank team): only the auto-pay reminders, view only
      const ap = await autoPayCard();
      view.innerHTML = `<div class="row"><h1>Bank</h1><button class="btn small secondary" id="bRefresh">↻ Refresh</button></div>${ap.html}`;
      $('#bRefresh').onclick = () => show('bank');
      return bindAutoPay(ap);
    }
    const [st, ap] = await Promise.all([api('statementStatus'), autoPayCard().catch(() => null)]);
    const light = { ok: ['ok', '🟢 Up to date', 'No upload needed yet.'],
      due: ['warn', '🟡 Upload due', 'Please upload a new statement.'],
      overdue: ['bad', '🔴 Upload overdue', 'Please upload a new statement now.'],
      needed: ['bad', '🔴 Upload needed', 'The bank balance is different from the loaded statement - the bank has newer transactions. Please upload a new statement.'] }[st.level];
    const bk = st.bank, signed = n => (n > 0 ? '+' : '−') + rupees(Math.abs(n));
    const ago = d => d === 0 ? 'today' : d === 1 ? 'yesterday' : d + ' days ago';
    view.innerHTML = `
      <div class="row"><h1>Bank statement</h1><div class="row" style="gap:6px">${me.isAdmin
        ? '<button class="btn small" id="bUpiAdd" title="Add a UPI id / name / mobile of a flat to Setup">➕ UPI info</button>' : ''}
        <button class="btn small secondary" id="bRefresh">↻ Refresh</button></div></div>
      ${ap ? ap.html : ''}
      <div class="card">
        <div class="row"><div><div class="muted">Loaded up to</div>
          <div class="amt" style="font-size:1.25em">${st.last ? esc(st.last.date) : '–'}</div>
          ${st.last ? `<div class="muted">${ago(st.last.days)} · balance ${rupees(st.last.bal)}</div>` : ''}</div>
          <span class="chip ${st.waiting ? 'warn' : light[0]}">${st.waiting ? '⏳ Waiting' : light[1]}</span></div>
        <p style="margin:10px 0 0">${st.waiting
          ? `Uploaded by <b>${esc(st.waiting.by)}</b> on ${esc(st.waiting.when)} – ${st.autoImport ? 'it is being imported into the accounts (a few minutes)' : 'it will be loaded into the accounts at the next daily update (morning / evening)'}. No need to upload again.`
          : esc(light[2])}</p>
      </div>
      ${st.canBalance ? `<div class="card">
        <b>🏦 Bank account balance</b>
        <p class="muted" style="margin:6px 0 8px">Type the balance shown in the bank's app or passbook. If it is not the same as the loaded statement, the bank has newer transactions and a new statement is needed.</p>
        ${bk ? `<div class="row"><div><div class="amt" style="font-size:1.25em">${rupees(bk.bal)}</div>
            <div class="muted">entered ${esc(bk.at)}${bk.by ? ' · ' + esc(bk.by) : ''}</div></div>
            ${bk.needed ? `<span class="chip bad">${signed(bk.diff)} vs statement</span>` : st.last && Math.abs(bk.diff) < 0.01 ? '<span class="chip ok">✅ Matches the statement</span>' : '<span class="chip">older than the statement</span>'}</div>` : ''}
        <div class="row" style="gap:6px;margin-top:10px"><input id="bBal" inputmode="decimal" placeholder="Balance today, e.g. 245000.50" style="flex:1">
          <button class="btn small" id="bBalSave">Save</button></div>
      </div>` : ''}
      <div class="card">
        <b>Upload a statement</b>
        <p class="muted" style="margin:6px 0 10px">Download the statement from the bank as <b>XLS</b> or <b>PDF</b>, starting on or before
          <b>${st.last ? esc(st.last.date) : 'the last loaded date'}</b> up to today. Then choose the file here.
          A PDF needs the passcode you set when downloading it.</p>
        <input type="file" id="bFile" accept=".xls,.txt,.tsv,.pdf,application/vnd.ms-excel,text/plain,application/pdf">
        <div id="bResult" style="margin-top:10px"></div>
        <details style="margin-top:12px"><summary class="muted">PDF saved in the Drive folder directly? Enter its passcode</summary>
          <div class="row" style="gap:6px;margin-top:8px"><input type="password" id="bDrivePass" autocomplete="off" placeholder="PDF passcode" style="flex:1">
            <button class="btn small" id="bDriveSave">Save</button></div>
          <div class="hint">For the newest PDF in the statements folder. Kept only until the statement is loaded; never shown again.</div>
        </details>
      </div>
      <h2>Last lines in the statement</h2>
      ${st.rows.length ? `<div class="card ledger-card"><div class="ledger-wrap"><table class="ledger stmt">
        <thead><tr><th class="c" title="Processed">✓</th><th>Flat</th><th class="d">Date</th><th>Description</th><th class="n">Debit</th><th class="n">Credit</th><th class="n">Balance</th></tr></thead>
        <tbody>${st.rows.map(r => `<tr><td class="c">${r.done ? '✅' : ''}</td><td style="white-space:nowrap">${esc(r.flat)}</td>
          <td class="d">${esc(String(r.date).replace(/ \d{4}$/, ''))}</td>
          <td class="desc">${esc(r.desc)}</td>
          <td class="n">${r.debit ? Math.round(r.debit).toLocaleString('en-IN') : ''}</td>
          <td class="n">${r.credit ? Math.round(r.credit).toLocaleString('en-IN') : ''}</td>
          <td class="n">${Math.round(r.bal).toLocaleString('en-IN')}</td></tr>`).join('')}</tbody>
      </table></div><div class="hint" style="padding:6px 4px 0">Newest first · view only · ✅ = processed (Y in the statement tab) · Flat = payment matched to that flat</div></div>` : '<div class="card muted">No statement lines yet.</div>'}
      <h2>Recent uploads from the app</h2>
      ${st.uploads.length ? `<div class="card ledger-card"><div class="ledger-wrap"><table class="ledger">
        <thead><tr><th class="d">Uploaded</th><th>Period</th><th class="c">New</th><th class="n">Credits</th></tr></thead>
        <tbody>${st.uploads.map(u => `<tr><td class="d">${esc(u.when)}<div class="sub">${esc(u.byName || u.by)}</div></td>
          <td>${u.pdf && !u.from ? '📄 PDF' : esc(u.from) + ' – ' + esc(u.to)}${u.pdf ? `<div class="sub">${esc(PDF_STATUS[u.pdfStatus] || u.pdfStatus)}</div>` : ''}</td>
          <td class="c">${u.pdf && !u.from ? '' : u.newRows}</td><td class="n">${u.pdf && !u.from ? '' : rupees(u.credits)}</td></tr>`).join('')}</tbody>
      </table></div></div>` : '<div class="card muted">No uploads from the app yet.</div>'}`;
    if ($('#bUpiAdd')) $('#bUpiAdd').onclick = () => showUpiAdd({});   // unknown UPI payments are found here (user 2027-01-01)
    if (upiPrefill && me.isAdmin) { const p = upiPrefill; upiPrefill = null; showUpiAdd(p); }   // from the 'which flat?' popup
    $('#bRefresh').onclick = () => show('bank');
    if (ap) bindAutoPay(ap);
    if ($('#bBalSave')) $('#bBalSave').onclick = async () => {
      const v = $('#bBal').value.trim();
      if (!v) return toast('Enter the bank balance');
      $('#bBalSave').disabled = true;
      try { const r = await api('bankBalanceSave', { balance: v }); toast(r.needed ? 'Saved - statement upload needed 🔴' : 'Saved ✅'); show('bank'); }
      catch (err) { toast(err.message); $('#bBalSave').disabled = false; }
    };
    $('#bDriveSave').onclick = async () => {
      const pass = $('#bDrivePass').value.trim();
      if (!pass) return toast('Enter the passcode');
      try { const r = await api('statementPasscode', { passcode: pass }); $('#bDrivePass').value = ''; toast('Saved 🔒 for ' + r.name); show('bank'); }
      catch (err) { toast(err.message); }
    };
    let file = null;
    const out = $('#bResult');
    const send = confirm => api('statementUpload', { file, confirm });
    $('#bFile').onchange = async e => {
      const f = e.target.files[0];
      out.innerHTML = '';
      if (!f) return;
      if (f.size > 3 * 1024 * 1024) { out.innerHTML = '<div class="err">The file is too large (max 3 MB).</div>'; return; }
      out.innerHTML = '<div class="spinner">Checking the statement…</div>';
      try {
        file = await new Promise((resolve, reject) => {
          const fr = new FileReader();
          fr.onload = () => resolve({ name: f.name, data: String(fr.result).split(',')[1] || '' });
          fr.onerror = () => reject(new Error('The file could not be read.'));
          fr.readAsDataURL(f);
        });
        if (/\.pdf$/i.test(f.name) || f.type === 'application/pdf') {
          // PDF: the server cannot open it (password protected) - passcode + upload in one step, checked by the daily job
          out.innerHTML = `<div class="muted">📄 ${esc(f.name)} · PDF statement</div>
            <label style="display:block;margin-top:8px">PDF passcode<div class="row" style="gap:6px">
              <input type="password" id="bPass" autocomplete="off" placeholder="the passcode set when downloading" style="flex:1">
              <button class="btn small secondary" id="bEye" type="button" title="Show / hide">👁</button></div></label>
            <div class="hint">Saved only until the statement is loaded, then deleted. Nobody can see it in the app.</div>
            <button class="btn" id="bSave" style="margin-top:8px">⬆️ Upload PDF statement</button>`;
          $('#bEye').onclick = () => { const i = $('#bPass'); i.type = i.type === 'password' ? 'text' : 'password'; };
          $('#bSave').onclick = async () => {
            const passcode = $('#bPass').value.trim();
            if (!passcode) return toast('Enter the PDF passcode');
            $('#bSave').disabled = true; $('#bSave').textContent = 'Uploading…';
            try {
              const r = await api('statementUpload', { file, confirm: true, passcode });
              toast(r.autoImport === false ? 'PDF uploaded ✅ It is checked and loaded at the next daily update' : 'PDF uploaded ✅ Importing – you get a popup when done');
              show('bank');
            } catch (err) { out.insertAdjacentHTML('beforeend', `<div class="err" style="margin-top:6px">${esc(err.message)}</div>`);
                            $('#bSave').disabled = false; $('#bSave').textContent = '⬆️ Upload PDF statement'; }
          };
          return;
        }
        const p = await send(false);
        const facts = `<div class="muted">${esc(p.from)} – ${esc(p.to)} · ${p.rows} transactions${p.account ? ' · a/c …' + esc(p.account) : ''}</div>`;
        if (p.problem) { out.innerHTML = facts + `<div class="err" style="margin-top:6px">${esc(p.problem)}</div>`; return; }
        out.innerHTML = facts + `<div class="card" style="margin:8px 0;background:var(--bg)">
            <b>${p.newRows} new transaction${p.newRows === 1 ? '' : 's'}</b> from ${esc(p.newFrom)}<br>
            Credits ${rupees(p.credits)} · Debits ${rupees(p.debits)}</div>
          <button class="btn" id="bSave">⬆️ Upload statement</button>`;
        $('#bSave').onclick = async () => {
          $('#bSave').disabled = true; $('#bSave').textContent = 'Uploading…';
          try {
            const r = await send(true);
            if (r.problem) throw new Error(r.problem);
            toast(r.autoImport === false ? 'Statement uploaded ✅ It is loaded at the next daily update' : 'Statement uploaded ✅ Importing – you get a popup when done');
            show('bank');
          } catch (err) { out.insertAdjacentHTML('beforeend', `<div class="err" style="margin-top:6px">${esc(err.message)}</div>`);
                          $('#bSave').disabled = false; $('#bSave').textContent = '⬆️ Upload statement'; }
        };
      } catch (err) { out.innerHTML = `<div class="err">${esc(err.message)}</div>`; }
    };
  }

  // ---- activity log (Audit tab in plain words), read-only
  let actType = '', actQ = '', actDays = 30;
  const ACT_ICON = { login: '🔑', expense: '🧾', admin: '🛠️', notice: '📢', bank: '🏦', dues: '💰', note: '📝', fund: '🛕', other: '•' };
  async function renderActivity(sub) {
    const r = await api('activity', { type: actType, q: actQ, days: actDays });
    const types = [['', 'All'], ['login', '🔑 Logins'], ['expense', '🧾 Expenses'], ['admin', '🛠️ Admin'], ['notice', '📢 Notices'],
      ['bank', '🏦 Bank'], ['dues', '💰 Dues'], ['note', '📝 Notes'], ['fund', '🛕 Funds']];
    view.innerHTML = `
      <div class="row"><h1 style="margin:0">Admin · Activity</h1><button class="btn small secondary" id="aRef" title="Refresh" aria-label="Refresh" style="font-size:18px">🔄</button></div>${sub}
      <div class="filters">${types.map(([v, l]) => `<button class="chip ${v === actType ? 'on' : ''}" data-at="${v}">${l}</button>`).join('')}</div>
      <div class="row" style="gap:8px;margin-bottom:10px"><input id="aQ" placeholder="Flat, name or word (e.g. 1-305, Bulbs)" value="${esc(actQ)}">
        <button class="btn small" id="aGo">Search</button></div>
      ${r.entries.length ? `<div class="card ledger-card"><div class="ledger-wrap"><table class="ledger activity">
        <thead><tr><th class="d">When</th><th>Who</th><th>What</th></tr></thead>
        <tbody>${r.entries.map(x => `<tr><td class="d">${esc(x.date.slice(0, 6))}<div class="sub">${esc(x.time)}</div></td>
          <td>${esc(x.name || x.who)}${x.name ? `<div class="sub">${esc(x.who)}</div>` : ''}</td>
          <td>${ACT_ICON[x.kind] || '•'} ${esc(x.text)}</td></tr>`).join('')}</tbody>
      </table></div><div class="hint" style="padding:6px 4px 0">Last ${r.days} days · newest first${r.more ? ' · showing the latest 300' : ''} · read-only</div></div>`
      : `<div class="card muted">No activity in the last ${r.days} days${actType || actQ ? ' for this filter' : ''}.</div>`}
      ${actDays < 3650 ? `<button class="btn secondary" id="aMore">Show ${actDays < 90 ? 'last 90 days' : actDays < 365 ? 'last year' : 'everything'}</button>` : ''}`;
    view.querySelectorAll('.seg button[data-v]').forEach(b => b.onclick = () => { adminView = b.dataset.v; show('admin'); });
    view.querySelectorAll('[data-at]').forEach(b => b.onclick = () => { actType = b.dataset.at; show('admin'); });
    const go = () => { actQ = $('#aQ').value.trim(); show('admin'); };
    $('#aGo').onclick = go;
    $('#aQ').onkeydown = e => { if (e.key === 'Enter') go(); };
    $('#aRef').onclick = () => {                                     // 🔄 fresh from the server now, not the copy kept on the phone (user 2026-12-28)
      $('#aRef').disabled = true;
      localStorage.removeItem(apiCKey('activity', { type: actType, q: actQ, days: actDays }));
      show('admin').then(() => toast('Refreshed ✅'));
    };
    if ($('#aMore')) $('#aMore').onclick = () => { actDays = actDays < 90 ? 90 : actDays < 365 ? 365 : 3650; show('admin'); };
  }

  // tower's flats with pending maintenance; reminder by WhatsApp (+ popup) per flat
  async function renderAdminDues(sub) {
    const r = await api('dues', { tower: expTower || me.tower });
    const m = r.months, n0 = v => Math.round(v || 0).toLocaleString('en-IN');
    view.innerHTML = `
      <h1>${tab === 'admin' ? 'Admin · ' : ''}Dues · ${towerName(r.tower)}</h1><div class="sub">Flats with maintenance not yet paid</div>${sub}${towerSeg(r.tower)}
      <div class="card ledger-card"><div class="ledger-wrap"><table class="ledger summary">
        <thead><tr><th>Pending</th><th class="c">Flats</th><th class="n">₹</th></tr></thead>
        <tbody><tr><td>${esc(m.lastMonth)} <span class="chip bad">overdue</span></td><td class="c">${r.lastCount}</td><td class="n">${n0(r.lastTotal)}</td></tr>
          <tr><td>${esc(m.thisMonth)} (not paid yet)</td><td class="c">${r.thisCount}</td><td class="n">${n0(r.thisTotal)}</td></tr></tbody>
        <tfoot><tr><td>Total</td><td></td><td class="n">${n0(r.lastTotal + r.thisTotal)}</td></tr></tfoot>
      </table></div></div>
      ${r.list.length ? `<div class="card ledger-card"><div class="ledger-wrap"><table class="ledger">
        <thead><tr><th class="d">Flat</th><th>Name</th><th class="c">${esc(m.lastMonth.slice(0, 3))}</th><th class="c">${esc(m.thisMonth.slice(0, 3))}</th><th class="n">Total</th><th></th></tr></thead>
        <tbody>${r.list.map(x => `<tr><td class="d"><b>${esc(x.flat)}</b></td><td>${esc(x.name || '–')}</td>
          <td class="c">${x.lastDue ? '❌' : ''}</td><td class="c">${x.thisDue ? '⏳' : ''}</td><td class="n">${n0(x.total)}</td>
          <td class="c">${x.reminded ? `<span class="sub">🔔 Sent${x.reminded.time ? ' ' + esc(x.reminded.time) : ''}${x.reminded.by ? '<br>' + esc(x.reminded.by) : ''}</span>`
            : x.hasMobile ? `<button class="btn small secondary" data-remind="${esc(x.flat)}">🔔</button>` : '<span class="sub out">no mobile</span>'}</td></tr>`).join('')}</tbody>
      </table></div><div class="hint" style="padding:6px 4px 0">❌ last month unpaid · ⏳ this month not paid yet · 🔔 send a WhatsApp reminder (one per flat every 6 hours)</div></div>`
      : '<div class="card muted">✅ No pending dues in this tower.</div>'}`;
    view.querySelectorAll('.seg button[data-v]').forEach(b => b.onclick = () => { adminView = b.dataset.v; show('admin'); });
    view.querySelectorAll('.seg button[data-t]').forEach(b => b.onclick = () => { expTower = b.dataset.t; show(tab); });
    view.querySelectorAll('[data-remind]').forEach(b => b.onclick = async () => {
      const f = b.dataset.remind;
      if (!confirm('Send a WhatsApp maintenance reminder to flat ' + f + '?')) return;
      b.disabled = true;
      try { await api('duesRemind', { flat: f }); toast('Reminder queued for ' + f + ' ✅'); b.textContent = '🔔 Sent'; }
      catch (e) { toast(e.message); b.disabled = false; }
    });
  }

  async function renderAdminNotices(sub) {
    const list = await api('adminNotices');
    const tl = t => ({ T1: 'Tower 1', T2: 'Tower 2', ALL: 'Both towers' }[t] || t);
    view.innerHTML = `
      <h1>Admin · Notices</h1>${sub}
      <button class="btn add-btn" id="nNew">➕ New notice</button>
      ${list.length ? list.map(n => `<div class="card">
        <div class="row"><b>${esc(n.title)}</b><span class="chip">${esc(tl(n.tower))}</span></div>
        <div style="white-space:pre-wrap;margin-top:6px">${waFmt(esc(n.text))}</div>${noticeImg(n)}
        <div class="muted" style="margin-top:6px">${esc(n.date)}${n.by ? ' · ' + esc(n.by) : ''}</div>
        <div class="actions">${n.link && linkLabel(n.link) ? `<button class="btn small" data-nlink="${esc(n.link)}">👉 ${esc(linkLabel(n.link))}</button>` : ''}
          <button class="btn small secondary" data-nedit="${n.row}">✏️ Edit</button>
          <button class="btn small secondary" data-ndel="${n.row}">🗑️ Delete</button></div></div>`).join('')
        : '<div class="card muted">No notices yet.</div>'}`;
    view.querySelectorAll('.seg button[data-v]').forEach(b => b.onclick = () => { adminView = b.dataset.v; show('admin'); });
    const byRow = {};
    list.forEach(n => { byRow[n.row] = n; });
    $('#nNew').onclick = () => showNoticeForm(null);
    view.querySelectorAll('[data-nedit]').forEach(b => b.onclick = () => showNoticeForm(byRow[b.dataset.nedit]));
    view.querySelectorAll('[data-ndel]').forEach(b => b.onclick = async () => {
      const n = byRow[b.dataset.ndel];
      if (!confirm('Delete the notice "' + n.title + '"?')) return;
      b.disabled = true;
      try { await api('adminDeleteNotice', { row: n.row, oldTitle: n.title }); toast('Notice deleted'); show('admin'); }
      catch (e) { toast(e.message); b.disabled = false; }
    });
  }

  // Admin > 🗓️ Scheduled (admins only): notices that go out later by themselves - the yearly greetings the app adds
  // (Claude writes them, or the admins when the text is missing) and any the admins add. App notice + popup; WhatsApp only
  // if a WhatsApp time is set. Greetings added by the app can be skipped, not deleted (they would come back).
  const SCHED_CHIP = { waiting: '<span class="chip ok">⏳ Waiting</span>', missing: '<span class="chip bad">✍️ Text missing</span>',
    skipped: '<span class="chip">⏭️ Skipped</span>', posted: '<span class="chip ok">✅ Posted</span>', missed: '<span class="chip warn">⚠️ Missed</span>' };
  const schedWhen = x => {
    const d = new Date(x.date + 'T00:00:00');
    return d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) + ' · ' + x.noticeAt;
  };
  async function renderAdminScheduled(sub) {
    const r = await api('adminScheduled');
    const tl = t => ({ T1: 'Tower 1', T2: 'Tower 2', ALL: 'Both towers' }[t] || t);
    const card = (x, open) => `<div class="card">
        <div class="row"><b>${esc(x.title)}</b>${SCHED_CHIP[x.state] || ''}</div>
        <div class="muted" style="margin-top:4px">🗓️ ${esc(schedWhen(x))} · ${esc(tl(x.tower))}${x.whatsappAt ? ' · 📲 WhatsApp ' + esc(x.whatsappAt) : ''}</div>
        ${x.text ? `<div style="white-space:pre-wrap;margin-top:6px">${waFmt(esc(x.text))}</div>`
                 : '<div class="err" style="margin-top:6px">No text yet - nothing goes out until it is written.</div>'}
        ${open ? `<div class="actions">
          <button class="btn small${x.state === 'missing' ? '' : ' secondary'}" data-sedit="${x.row}">✏️ ${x.state === 'missing' ? 'Write it' : 'Edit'}</button>
          ${x.state === 'skipped' ? `<button class="btn small secondary" data-sact="unskip" data-srow="${x.row}">↩️ Don't skip</button>`
            : `<button class="btn small secondary" data-sact="skip" data-srow="${x.row}">⏭️ Skip</button>`}
          ${x.auto ? '' : `<button class="btn small secondary" data-sact="delete" data-srow="${x.row}">🗑️ Delete</button>`}</div>` : ''}
      </div>`;
    view.innerHTML = `
      <h1>Admin · Scheduled notices</h1>${sub}
      <div class="hint">These go out by themselves as an app notice with a popup, at the time shown. Greetings are added a month ahead.</div>
      <button class="btn add-btn" id="sNew">➕ Schedule a notice</button>
      <h2>Coming up</h2>
      ${r.open.length ? r.open.map(x => card(x, true)).join('') : '<div class="card muted">Nothing scheduled.</div>'}
      ${r.done.length ? '<h2>Gone out (last 60 days)</h2>' + r.done.map(x => card(x, false)).join('') : ''}`;
    view.querySelectorAll('.seg button[data-v]').forEach(b => b.onclick = () => { adminView = b.dataset.v; show('admin'); });
    const byRow = {};
    r.open.forEach(x => { byRow[x.row] = x; });
    $('#sNew').onclick = () => showSchedForm(null);
    view.querySelectorAll('[data-sedit]').forEach(b => b.onclick = () => showSchedForm(byRow[b.dataset.sedit]));
    view.querySelectorAll('[data-sact]').forEach(b => b.onclick = async () => {
      const x = byRow[b.dataset.srow], act = b.dataset.sact;
      const q = { skip: 'Skip "' + x.title + '"? It will not go out (you can undo this before the day).',
        delete: 'Delete "' + x.title + '"?' }[act];
      if (q && !confirm(q)) return;
      b.disabled = true;
      try { await api('adminSaveScheduled', { act, row: x.row, oldTitle: x.title });
        toast({ skip: 'Skipped', unskip: 'It will go out again', delete: 'Deleted' }[act] + ' ✅'); show('admin'); }
      catch (e) { toast(e.message); b.disabled = false; }
    });
  }

  function showSchedForm(x) {
    view.dataset.tower = me.tower;
    const tomorrow = new Date(Date.now() + 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const opts = [['ALL', 'Both towers'], ['T1', 'Tower 1'], ['T2', 'Tower 2']]
      .map(([v, l]) => `<option value="${v}" ${(x ? x.tower : 'ALL') === v ? 'selected' : ''}>${l}</option>`).join('');
    view.innerHTML = `
      <h1>${x ? (x.state === 'missing' ? 'Write the scheduled notice' : 'Edit scheduled notice') : 'Schedule a notice'}</h1>
      <div class="card">
        <label for="sDate">Date</label><input type="date" id="sDate" min="${new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })}" value="${esc(x ? x.date : tomorrow)}">
        <label for="sTime">Time (the notice appears in the app with a popup)</label><input type="time" id="sTime" value="${esc(x ? x.noticeAt : '07:00')}">
        <label for="sTower">For</label><select id="sTower">${opts}</select>
        <label for="sTitle">Title</label><input id="sTitle" maxlength="80" value="${esc(x ? x.title : '')}">
        <label for="sText">Message</label><textarea id="sText" maxlength="4000" style="min-height:160px">${esc(x ? x.text : '')}</textarea>
        <div class="hint">*bold* and _italic_ work, as in WhatsApp.</div>
        <label class="check"><input type="checkbox" id="sWa" ${x && x.whatsappAt ? 'checked' : ''}> 📲 Also send on WhatsApp to the tower group</label>
        <div id="sWaBox" ${x && x.whatsappAt ? '' : 'hidden'}><label for="sWaT">WhatsApp time</label><input type="time" id="sWaT" value="${esc(x && x.whatsappAt ? x.whatsappAt : '08:00')}">
          <div class="hint">${me.mode === 'mock' ? 'MOCK: the WhatsApp copy goes only to the test group.' : 'Sent after the notice is posted.'}</div></div>
        <button class="btn" id="sSave">${x ? 'Save' : 'Schedule it'}</button>
        <div class="err" id="err"></div>
      </div>
      <button class="btn secondary" id="sBack">Cancel</button>`;
    $('#sWa').onchange = () => { $('#sWaBox').hidden = !$('#sWa').checked; };
    $('#sBack').onclick = () => show('admin');
    $('#sSave').onclick = async () => {
      const b = $('#sSave'); $('#err').textContent = '';
      const data = { act: 'save', date: $('#sDate').value, time: $('#sTime').value, tower: $('#sTower').value,
        title: $('#sTitle').value, text: $('#sText').value, whatsappAt: $('#sWa').checked ? $('#sWaT').value : '' };
      if (x) { data.row = x.row; data.oldTitle = x.title; }
      b.disabled = true;
      try { await api('adminSaveScheduled', data); toast((x ? 'Saved' : 'Scheduled') + ' ✅'); adminView = 'scheduled'; show('admin'); }
      catch (e) { $('#err').textContent = e.message; b.disabled = false; }
    };
  }

  function showNoticeForm(n) {
    const back = tab === 'notices' ? 'notices' : 'admin';      // Association: Notices page; admins: also Admin > Notices
    view.dataset.tower = me.tower;
    const both = me.towers.length > 1;
    const opts = (both ? [['ALL', 'Both towers'], ['T1', 'Tower 1'], ['T2', 'Tower 2']] : [[me.tower, towerName(me.tower)]])
      .map(([v, l]) => `<option value="${v}" ${(n ? n.tower : (both ? 'ALL' : me.tower)) === v ? 'selected' : ''}>${l}</option>`).join('');
    view.innerHTML = `
      <h1>${n ? 'Edit notice' : 'New notice'}</h1>
      <div class="card">
        <label for="nTower">For</label><select id="nTower">${opts}</select>
        <label for="nTitle">Title</label><input id="nTitle" maxlength="80" placeholder="e.g. Water supply stopped on Sunday" value="${esc(n ? n.title : '')}">
        <label for="nText">Message</label><textarea id="nText" maxlength="4000" style="min-height:140px">${esc(n ? n.text : '')}</textarea>
        <div class="hint" id="nCount" style="text-align:right"></div>
        <label>📷 Picture (optional)</label>
        <div id="nImgPrev" class="cprev" hidden></div>
        <label class="btn small secondary" id="nImgPick" style="cursor:pointer;display:inline-block;margin-top:6px">📷 ${n && n.image ? 'Replace the picture' : 'Add a picture'}<input type="file" accept="image/*" id="nImgFile" hidden></label>
        <label for="nLink">🔗 Link to (popup, WhatsApp and a button on the notice)</label>
        <select id="nLink">${NOTICE_PAGES.map(([v, l]) => `<option value="${v}" ${(n ? n.link || '' : '') === v ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
        <label class="check"><input type="checkbox" id="nWa"> 📲 Also send on WhatsApp to the tower group</label>
        <div class="hint" id="nWaHint"></div>
        <button class="btn" id="nSave">${n ? 'Save changes' : 'Post notice'}</button>
        <div class="err" id="err"></div>
      </div>
      <button class="btn secondary" id="nBack">Cancel</button>`;
    const hint = () => { $('#nWaHint').textContent = me.mode === 'mock'
      ? 'MOCK: the WhatsApp copy goes only to the test group.'
      : ({ ALL: 'Goes to both tower groups.', T1: 'Goes to the Tower 1 group.', T2: 'Goes to the Tower 2 group.' }[$('#nTower').value]); };
    hint(); $('#nTower').onchange = hint;
    $('#nBack').onclick = () => show(back);
    const nCount = () => { const l = $('#nText').value.length;          // emojis count as 2 (same as the server check)
      $('#nCount').textContent = l.toLocaleString('en-IN') + ' / 4,000' + (l >= 4000 ? ' – limit reached, the rest was cut' : ''); };
    let linkTouched = !!(n && n.link);                       // suggest a Services link from the words (plumber, leak, AC ...)
    $('#nLink').onchange = () => { linkTouched = true; };
    const suggest = () => {
      if (linkTouched) return;
      const words = $('#nTitle').value + ' ' + $('#nText').value;
      const k = Object.keys(SVC_WORDS).find(c => SVC_WORDS[c].test(words));
      $('#nLink').value = k ? 'building-services-' + k : '';
    };
    $('#nText').oninput = () => { nCount(); suggest(); }; $('#nTitle').oninput = suggest; nCount();
    // picture: new one (shrunk here), or the notice's current one (kept unless removed / replaced)
    let img = null, dropOld = false;
    const prev = $('#nImgPrev');
    const showPrev = (src, label) => {
      prev.hidden = false;
      prev.innerHTML = `<img alt="${label}" src="${src}"><button type="button" class="linkbtn" id="nImgX">✕ Remove</button>`;
      $('#nImgX').onclick = () => { if (img) img = null; else dropOld = true; prev.hidden = true; prev.innerHTML = '';
        $('#nImgPick').firstChild.textContent = '📷 Add a picture'; };
    };
    if (n && n.image) noticeImgData(n.image).then(src => { if (!img && !dropOld) showPrev(src, 'Current picture'); }).catch(() => {});
    $('#nImgFile').onchange = async e => {
      const f = e.target.files[0]; e.target.value = '';
      if (!f) return;
      try { img = await shrinkImage(f); } catch (er) { toast(er.message); return; }
      showPrev(img.preview, 'Picture to post'); $('#nImgPick').firstChild.textContent = '📷 Replace the picture';
    };
    $('#nSave').onclick = async () => {
      const b = $('#nSave'); $('#err').textContent = '';
      const data = { tower: $('#nTower').value, title: $('#nTitle').value, text: $('#nText').value, link: $('#nLink').value, whatsapp: $('#nWa').checked };
      if (img) data.image = { mime: img.mime, data: img.data };
      else if (dropOld) data.removeImage = true;
      if (n) { data.row = n.row; data.oldTitle = n.title; }
      if (data.whatsapp && !confirm('Also send this notice on WhatsApp now?')) return;
      b.disabled = true;
      try {
        const r = await api('adminSaveNotice', data);
        toast((n ? 'Notice saved' : 'Notice posted') + (r.whatsapp ? ' + WhatsApp queued' : '') + ' ✅');
        show(back);
      } catch (e) { $('#err').textContent = e.message; b.disabled = false; }
    };
  }

  // app links (popups, WhatsApp, notice buttons): tab, or building[-log|-tasks|-services[-<service type>]]
  const SVC_TYPES = {
    ac: '❄️ AC / fridge repair', appliance: '🔌 Appliance repair', carpenter: '🪚 Carpenter', cctv: '📹 CCTV', cleaning: '🧹 Cleaning',
    electrician: '💡 Electrician', gas: '🔥 Gas stove / cylinder', generator: '⚡ Generator', gym: '🏋️ Gym', internet: '📶 Internet / cable TV',
    lift: '🛗 Lift', mason: '🧱 Mason / tiles', painter: '🎨 Painter', pest: '🐜 Pest control', plumber: '🚰 Plumber',
    ro: '💧 RO / water purifier', security: '👮 Security', other: '🛠️ Other',
  };    // = server BLD_SVC_CATS
  const SVC_WORDS = { plumber: /plumb|leak|tap |blockage|drain/i, electrician: /electric|wiring|switch|fan repair/i, carpenter: /carpent|furniture/i,
    painter: /paint/i, ac: /\bac\b|a\.c\.|fridge|refrigerator/i, ro: /\bro\b|purifier/i, pest: /pest|termite|cockroach/i,
    cleaning: /clean/i, mason: /mason|tile/i, gas: /gas stove|cylinder/i, internet: /internet|wifi|wi-fi|cable tv/i };
  const NOTICE_PAGES = [['', 'None (just the notice)'], ['home', '💳 Pay maintenance'], ['expenses', '🧾 Expenses'],
    ['balance', '📒 Balance sheet'], ['gate', '🚪 Gate'], ['building-log', '📓 Building log'], ['building-tasks', '✅ Building tasks'], ['building-store', '🗃️ Store room'],
    ['building-services', '📞 Services – all']].concat(Object.entries(SVC_TYPES).map(([k, l]) => ['building-services-' + k, '📞 Services – ' + l]));
  const linkLabel = v => (NOTICE_PAGES.find(p => p[0] === v) || [, ''])[1];
  function linkTab(link) {                                  // sets the Building section / service filter; returns the tab
    if (link === 'bank-autopay') { apOpen = true; return 'bank'; }               // Saturday 'auto pay to renew' popup / WhatsApp
    if (link === 'admin-scheduled') { adminView = 'scheduled'; return 'admin'; }   // greeting ready / please write popups
    if (/^admin-upi([~/]|$)/.test(String(link || ''))) {     // #admin-upi/<flat>/<type>/<value>: Bank > ➕ UPI info, filled in
      const q = String(link).split(/[~/]/).slice(1).map(x => { try { return decodeURIComponent(x); } catch (e) { return x; } });
      upiPrefill = { flat: q[0] || '', type: q[1] || '', value: q[2] || '' };
      return 'bank';
    }
    const p = String(link || '').split('-');
    if (p[0] === 'building' && ['log', 'tasks', 'services', 'store'].includes(p[1])) {
      bldSec = p[1];
      if (p[1] === 'services') { svcCat = SVC_TYPES[p[2]] ? p[2] : ''; svcQ = ''; }
      return 'building';
    }
    return p[0] === 'building' ? 'building' : String(link || '');
  }
  // open an app link (popup, WhatsApp, notice button) on its page; pages this login cannot see -> Home
  function openLink(link) {
    if (link === 'vehicles' && !me.isSecurity) return openVehicles(false);   // 📣 register-your-vehicle WhatsApp
    const t = linkTab(link);
    const ok = [...(me.gate ? ['gate'] : []), ...(me.building ? ['building'] : []), 'home', 'notices', 'expenses', 'payments', 'grid', 'balance', 'admin', 'bank']
      .includes(t) && (t !== 'admin' || me.isAdmin) && (t !== 'bank' || me.canUploadStatement || me.canAutoPay) && !((me.isTenant || me.finance === false) && ['expenses', 'balance'].includes(t));
    return show(ok ? t : 'home');
  }
  document.addEventListener('click', e => {                 // 👉 button on a notice
    const b = e.target.closest('[data-nlink]');
    if (b) openLink(b.dataset.nlink);
  });
  // popup tapped while the app is already open (in the background): go to that popup's page
  const openFromPopup = link => { if (me && !me.isSecurity && link) openLink(link); };
  window.addEventListener('hashchange', () => {
    const h = (location.hash || '').slice(1);
    if (!h) return;
    history.replaceState(null, '', location.pathname + location.search);
    openFromPopup(h);
  });
  if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', e => {
    if (e.data && e.data.open) openFromPopup(e.data.open);
    if (e.data && (e.data.ask || e.data.open === 'gate')) checkGateAsk();
  });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkGateAsk(); });
  setInterval(() => { if (!$('#askScreen')) checkGateAsk(); }, 15e3);   // backup while the app is on screen (the push message may not reach an open app)

  // 🛵 full-screen "delivery at the gate" screen, like a call screen (2026-12-23): Send back / Leave at gate / Allow.
  // Shown when the alert arrives while the app is open, when the popup is tapped, or when the app is opened while the guard waits.
  let askBusy = false, askShown = '';
  async function checkGateAsk() {
    if (!me || me.isSecurity || !me.gate || askBusy || document.visibilityState !== 'visible') return;
    askBusy = true;
    try { const r = await api('gateAskNow'); const a = (r.asks || [])[0]; if (a) showAskScreen(a, r.replies || {}); } catch (e) { /* quiet: the popup and the Gate page still work */ }
    askBusy = false;
  }
  function showAskScreen(a, replies) {
    if ($('#askScreen')) { if (askShown === a.id) return; $('#askScreen').remove(); }
    askShown = a.id;
    const d = document.createElement('div');
    d.id = 'askScreen'; d.className = 'askscreen';
    d.innerHTML = `<button class="askx" aria-label="Close">✕</button>
      <div class="askflat">Flat ${esc(me.flat || me.loginId)}</div>
      <div class="askcard"><div class="askicon">🛵</div>
        <h2>Your ${esc(a.company)} delivery is at the gate</h2>
        <div class="muted">${a.guard ? '👮 ' + esc(a.guard) + ' · ' : ''}asked at ${esc(a.time)}</div>
        <div class="askleft" id="askLeft"></div></div>
      <div class="askbtns">
        <button data-ans="back"><span class="c no">✕</span>Send<br>back</button>
        <button data-ans="gate"><span class="c gate">📦</span>Leave<br>at gate</button>
        <button data-ans="up"><span class="c yes">✓</span>Allow</button></div>`;
    document.body.appendChild(d);
    const end = Date.now() + Math.max(0, 120 - (a.age || 0)) * 1000;
    const buzz = on => { try { if (navigator.vibrate) navigator.vibrate(on ? [500, 250, 500] : 0); } catch (e) { /* not allowed yet */ } };
    let iv = 0;
    const stop = () => { clearInterval(iv); buzz(false); };
    const tick = () => {
      if (!document.body.contains(d)) return stop();
      const s = Math.round((end - Date.now()) / 1000);
      $('#askLeft').textContent = s > 0 ? '⏱ The guard waits ' + Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0') : '⏱ The guard will call you – you can still answer here';
      if (s > 0 && s % 3 === 0) buzz(true);                                // rings (vibrates) every 3 s while the guard waits
    };
    iv = setInterval(tick, 1000); tick();
    const close = () => { stop(); d.remove(); };
    d.querySelector('.askx').onclick = close;
    d.querySelectorAll('[data-ans]').forEach(b => b.onclick = async () => {
      d.querySelectorAll('button').forEach(x => { x.disabled = true; }); stop();
      try {
        const r = await api('gateReply', { id: a.id, answer: b.dataset.ans });
        close();
        toast(r && r.already ? 'Someone in your flat already answered.' : 'Told the gate: ' + (replies[b.dataset.ans] || '') + ' ✅');
        if (tab === 'gate') show('gate', true);
      } catch (e) { toast(e.message); d.querySelectorAll('button').forEach(x => { x.disabled = false; }); }
    });
  }
  // short (Home): first 3 lines + a small picture, "Read more" opens it in place; the Notices page shows it all
  const noticeCard = (n, edit, fresh, short) => `<div class="card${fresh ? ' nnew' : ''}${short ? ' nshort' : ''}"><div class="row"><b>${fresh ? '<span class="chip ok">🆕 New</span> ' : ''}${esc(n.title)}</b><span class="muted">${esc(n.date)}</span></div>
    <div class="ntext" style="white-space:pre-wrap;margin-top:6px">${waFmt(esc(n.text))}</div>${short ? '<button class="linkbtn nmore" hidden>Read more ▾</button>' : ''}${noticeImg(n)}${(n.link && linkLabel(n.link)) || (n.row && edit)
      ? `<div class="actions">${n.link && linkLabel(n.link) ? `<button class="btn small" data-nlink="${esc(n.link)}">👉 ${esc(linkLabel(n.link))}</button>` : ''}
        ${n.row && edit ? `<button class="btn small secondary" data-nedit="${n.row}">✏️ Edit</button><button class="btn small secondary" data-ndel="${n.row}">🗑️ Delete</button>` : ''}</div>` : ''}</div>`;

  // WhatsApp formatting in notice text (2026-12-24): *bold*, _italic_, ~strike~ - the same text reads right in the app and
  // in the WhatsApp copy. Applied to already-escaped text; a marker counts only at a word edge (like WhatsApp: 5*3*2 stays)
  const waFmt = s => s
    .replace(/(^|[^\w*])\*(?=\S)([^*\n]*?\S)\*(?![\w*])/g, '$1<b>$2</b>')
    .replace(/(^|[^\w_])_(?=\S)([^_\n]*?\S)_(?![\w_])/g, '$1<i>$2</i>')
    .replace(/(^|[^\w~])~(?=\S)([^~\n]*?\S)~(?![\w~])/g, '$1<s>$2</s>');
  // notice pictures (2026-12-24): loaded once per visit, shown under the text; tap = full size
  const noticeImgCache = {};
  const noticeImg = n => n.image ? `<button class="tphoto" data-nimg="${esc(n.image)}" aria-label="Open the picture"><span class="muted">📷 Loading picture…</span></button>` : '';
  async function noticeImgData(id) {
    if (!noticeImgCache[id]) { const p = await api('noticeImage', { id }); noticeImgCache[id] = 'data:' + p.mime + ';base64,' + p.data; }
    return noticeImgCache[id];
  }
  function loadNoticeImgs(root) {
    (root || document).querySelectorAll('[data-nimg]:not([data-nimgdone])').forEach(async b => {
      b.dataset.nimgdone = '1';
      try {
        const src = await noticeImgData(b.dataset.nimg);
        b.innerHTML = `<img alt="Notice picture" src="${src}">`;
        b.onclick = () => { const m = document.createElement('div'); m.className = 'modal';
          m.innerHTML = `<button class="close" aria-label="Close">×</button><img alt="Notice picture" src="${src}">`;
          m.onclick = () => m.remove(); document.body.appendChild(m); };
      } catch (e) { b.innerHTML = '<span class="muted">📷 Picture could not be loaded</span>'; }
    });
  }
  new MutationObserver(() => loadNoticeImgs(view)).observe(view, { childList: true, subtree: true });   // Home, Notices, Admin > Notices

  // 🆕 notices not seen yet (2026-12-24: members did not scroll down to them): posted in the last 14 days and after the
  // last visit to the Notices page (per phone). Home shows a "New" chip + a count on the Notices tab; the Notices page clears it.
  const NOTICE_NEW_DAYS = 14;
  function noticeUnseen(list) {
    const seen = Number(localStorage.getItem(K('noticeSeen')) || 0), cut = Date.now() - NOTICE_NEW_DAYS * 864e5;
    return new Set(list.filter(n => n.ts > seen && n.ts > cut));
  }
  function noticeMarkSeen(list) {
    const top = Math.max(0, ...list.map(n => n.ts || 0));
    if (top > Number(localStorage.getItem(K('noticeSeen')) || 0)) localStorage.setItem(K('noticeSeen'), String(top));
    setBadge('notices', 0);
  }

  async function renderNotices() {
    const list = await api('notices');
    noticeMarkSeen(list);
    view.innerHTML = `<h1>Notices</h1>${me.canNotice ? '<button class="btn add-btn" id="nNew">➕ New notice</button>' : ''}
      ${list.length ? list.map(n => noticeCard(n, true)).join('') : '<div class="card muted">No notices.</div>'}
      <p class="hint">Notices are removed by themselves after 3 months.</p>`;
    if (!me.canNotice) return;
    const byRow = {};
    list.forEach(n => { if (n.row) byRow[n.row] = Object.assign({}, n, { tower: String(n.tower).toUpperCase() }); });
    $('#nNew').onclick = () => showNoticeForm(null);
    view.querySelectorAll('[data-nedit]').forEach(b => b.onclick = () => showNoticeForm(byRow[b.dataset.nedit]));
    view.querySelectorAll('[data-ndel]').forEach(b => b.onclick = async () => {
      const n = byRow[b.dataset.ndel];
      if (!confirm('Delete the notice "' + n.title + '"?')) return;
      b.disabled = true;
      try { await api('adminDeleteNotice', { row: n.row, oldTitle: n.title }); toast('Notice deleted'); show('notices'); }
      catch (e) { toast(e.message); b.disabled = false; }
    });
  }

  // ---------------------------------------------------------------- install as an app
  // Chrome/Edge (Android, PC): 'beforeinstallprompt' -> our own Install button. iPhone: Safari > Share > Add to Home Screen.
  // Opened inside WhatsApp / a QR scanner / Lens (in-app browser): install is impossible there -> say so.
  let installEvt = null;
  const standalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; renderInstall(); });
  window.addEventListener('appinstalled', () => { installEvt = null; toast('JRT App installed ✅ Now open the JRT icon on your home screen'); renderInstall(); });

  function renderInstall() {
    const box = $('#installBox');
    if (!box) return;
    if (standalone() || !/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) { box.innerHTML = ''; return; }
    const ua = navigator.userAgent;
    const ios = /iPhone|iPad|iPod/i.test(ua);
    const inApp = /FBAN|FBAV|Instagram|WhatsApp|Line\/|; wv\)|GSA\//i.test(ua);
    let html;
    if (installEvt) {
      html = '<button class="btn" id="installBtn">📲 Install JRT App on this phone</button>';
    } else if (ios) {
      html = /CriOS|FxiOS|EdgiOS/i.test(ua)
        ? '<p class="muted">To install: open this page in <b>Safari</b>, then tap <b>Share</b> → <b>Add to Home Screen</b>.</p>'
        : '<p class="muted">To install: tap <b>Share</b> (□↑) → <b>Add to Home Screen</b> → <b>Add</b>.</p>';
    } else if (inApp) {
      html = '<p class="muted">To install the app: tap ⋮ (top right) → <b>Open in Chrome</b>, then use the Install button there.</p>';
    } else {
      html = '<p class="muted"><b>Already installed?</b> Open the <b>JRT</b> icon on your home screen.<br>' +
             'Not yet: in Chrome tap ⋮ (top right) → <b>Install app</b> / <b>Add to Home screen</b>.</p>';
    }
    box.innerHTML = `<div class="card center">${html}</div>`;
    const b = $('#installBtn');
    if (b) b.onclick = async () => {
      const ev = installEvt; installEvt = null;
      ev.prompt();
      try { await ev.userChoice; } catch (e) { /* ignore */ }
      renderInstall();
    };
  }

  // ---- phones must use the INSTALLED app (home-screen icon), not a browser tab; PCs may use the browser.
  // Admin escape hatch for troubleshooting on a phone: open the link with ?browser=1 (this tab only).
  if (/[?&]browser=1\b/.test(location.search)) sessionStorage.setItem(K('browser'), '1');
  const isPhone = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);              // iPad reports itself as a Mac
  const mustInstall = () => isPhone() && !standalone() && sessionStorage.getItem(K('browser')) !== '1';

  function showInstallGate() {
    $('#topbar').hidden = true; $('#tabs').hidden = true;
    view.innerHTML = `
      <div class="login-logo">🏢</div>
      <h1 class="center">Janaki Rama Towers</h1>
      <div class="card">
        <h2 style="margin-top:0">📲 Install JRT App</h2>
        <p>On a phone the JRT App works only when it is installed - it then opens from the <b>JRT</b> icon on your
          home screen, keeps you logged in and can show notifications.</p>
      </div>
      <div id="installBox"></div>
      <div class="card">
        <p class="muted" style="margin-top:0"><b>Already installed?</b> Close this page and open the <b>JRT</b> icon on your home screen.</p>
        <button class="btn secondary" id="copyLink">🔗 Copy the app link</button>
        <p class="hint">Useful if this page opened inside WhatsApp or another app: paste the link in <b>Chrome</b> (Android) or <b>Safari</b> (iPhone).</p>
      </div>`;
    renderInstall();
    $('#copyLink').onclick = async () => {
      const url = location.origin + location.pathname;
      try { await navigator.clipboard.writeText(url); toast('Link copied ✅'); } catch (e) { prompt('Copy this link:', url); }
    };
  }

  // ---------------------------------------------------------------- phone popups (Web Push)
  // Android Chrome: works in the browser or installed app. iPhone: only in the installed app (iOS 16.4+).
  const pushOk = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && !!window.JRT_PUSH_KEY;
  function keyBytes(b64) {
    const s = atob((b64 + '='.repeat((4 - b64.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(s, c => c.charCodeAt(0));
  }
  async function pushSub(create) {
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub && create) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(window.JRT_PUSH_KEY) });
    return sub;
  }
  // already allowed: re-register quietly at each start (the phone may have changed its address)
  async function pushRefresh() {
    if (!pushOk() || Notification.permission !== 'granted' || localStorage.getItem(K('push')) === 'off') return;
    try {
      const sub = await pushSub(true);
      if (sub) { await api('pushSubscribe', { sub: sub.toJSON() }); localStorage.setItem(K('push_ok'), me.loginId); }
    } catch (e) { localStorage.removeItem(K('push_ok')); pushErr = e.message || String(e); }
  }
  let pushErr = '';
  async function pushOff() {
    if (!pushOk()) return;
    try {
      const sub = await pushSub(false);
      localStorage.removeItem(K('push_ok'));
      if (sub) { await api('pushUnsubscribe', { endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe(); }
    } catch (e) { /* ignore */ }
  }
  function renderPush() {
    const box = $('#pushBox');
    if (!box) return;
    const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent);
    if (!pushOk()) {
      box.innerHTML = ios && !standalone() ? '<div class="card muted">🔔 To get notice popups on iPhone, install the app first (below), then open it from the home screen.</div>' : '';
      return;
    }
    // 'on' only after the server saved this phone (jrt_push_ok = the flat it was saved for)
    const p = Notification.permission, on = p === 'granted' && localStorage.getItem(K('push')) !== 'off' &&
      localStorage.getItem(K('push_ok')) === me.loginId;
    if (p === 'denied') { box.innerHTML = '<div class="card muted">🔕 Popups are blocked for this app. To allow: phone Settings → Apps → Chrome (or JRT) → Notifications.</div>'; return; }
    box.innerHTML = on
      ? '<div class="card row"><span>🔔 Popups are on for this phone</span><button class="btn secondary small" id="pushBtn">Turn off</button></div>'
      : '<div class="card center"><p style="margin-top:0">Get a popup on this phone for new notices' + (me.canAddExpense ? ' and expense updates' : '') + '.</p>' +
        '<button class="btn" id="pushBtn">🔔 Turn on notifications</button>' +
        (pushErr ? `<div class="err" style="margin-top:8px">Could not turn on: ${esc(pushErr)}</div>` : '') + '</div>';
    $('#pushBtn').onclick = async () => {
      const b = $('#pushBtn'); b.disabled = true;
      try {
        if (on) { await pushOff(); localStorage.setItem(K('push'), 'off'); toast('Popups turned off'); }
        else {
          if (await Notification.requestPermission() !== 'granted') throw new Error('Popups were not allowed.');
          const sub = await pushSub(true);
          if (!sub) throw new Error('the browser gave no push address');
          await api('pushSubscribe', { sub: sub.toJSON() });
          localStorage.removeItem(K('push')); localStorage.setItem(K('push_ok'), me.loginId); pushErr = '';
          toast('Popups turned on ✅');
        }
      } catch (e) { pushErr = e.message || String(e); localStorage.removeItem(K('push_ok')); }
      renderPush();
    };
  }

  // ---------------------------------------------------------------- gate pass
  const GATE_KIND = { visitor: '🎫', walkin: '🚶', delivery: '🛵' };
  const GATE_ACT = { entry: 'Entered', denied: 'Not allowed', noanswer: 'No answer - not let in', sent: 'Sent', kept: 'Kept at gate', };
  function gateLine(r, flatToo) {
    const who = r.kind === 'delivery' ? (r.company || 'Delivery') : (r.name || 'Visitor');
    let act = GATE_ACT[r.action] || r.action;
    if (r.kind === 'delivery' && r.action === 'kept' && r.exit) act = 'Collected ' + r.exit;
    else if (r.action === 'entry' && r.exit) act += ' · left ' + r.exit;
    return `<b>${GATE_KIND[r.kind] || ''} ${esc(who)}</b>${flatToo ? ' → ' + esc(r.flat) + (r.flatName ? ' <span class="muted">' + esc(r.flatName) + '</span>' : '') : ''}
      <div class="muted">${esc(r.day ? r.day + ' ' : '')}${esc(r.time)} · ${esc(act)}${r.kind === 'visitor' ? ' (pass)' : ''}${r.called ? ' · 📞 called' : ''} · ${esc(r.guard)}</div>`;
  }
  const passChip = s => ({ active: '<span class="chip ok">Valid</span>', upcoming: '<span class="chip warn">Upcoming</span>', used: '<span class="chip">Used</span>',
    expired: '<span class="chip">Expired</span>', cancelled: '<span class="chip bad">Cancelled</span>' }[s] || '');

  // ---------------------------------------------------------------- Building tab (step 1: building diary + asset cards)
  let bldSec = 'log', bldAsset = '', bldQ = '';
  let bldTQ = '';                                                          // tasks search text
  let bldTSort = 'person';                                                 // tasks: lanes by assignee (default, user 2026-12-27) | A-Z | target date
  const bldOpen = new Set();          // Log: expanded item cards
  const bStatus = c => ({ ok: '<span class="chip ok">✅ OK</span>', soon: `<span class="chip warn">⚠️ Due in ${c.dueIn} d</span>`,
    overdue: `<span class="chip bad">❌ Overdue ${-c.dueIn} d</span>`, unknown: '<span class="chip">No service logged</span>' }[c.status] || '');
  const bAgo = d => d === 0 ? 'today' : d === 1 ? 'yesterday' : d < 60 ? d + ' days ago' : Math.round(d / 30) + ' months ago';
  const bLine = (x, l) => x ? `<div class="muted" style="font-size:13px">${esc(l || x.label)} · ${esc(x.day)} <span style="opacity:.75">(${bAgo(x.ago)})</span></div>` : '';

  // ---- Building step 2: Tasks
  const isoToday = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);   // today in India
  let bldTF = 'active', bldTW = 'all', bldOpenTask = ''   /* bldTW: who (all / help / mine), bldTF: status (active / done / all) - two choices (user 2026-12-27) */, bldReportNow = false;
  const bldLaneShut = new Set();
  const bldPhotoCache = {};                                                // task photos already loaded: {comment id: data url}                                           // person lanes folded on the Tasks page
  // 🗃️ Store room: association / committee members of the tower and admins only (= server bldCanEdit)
  const bldCanStore = tower => !!me.isAdmin || ((me.groups || []).some(g => g === 'Association' || g === 'Team') && me.tower === tower);
  function bldTop(tower) {
    return `<h1>Building · ${towerName(tower)}</h1>${towerSeg(tower)}<div class="seg bseg" style="margin-bottom:12px">
      <button class="${bldSec === 'log' ? 'on' : ''}" data-bsec="log">📓 Log</button>
      <button class="${bldSec === 'tasks' ? 'on' : ''}" data-bsec="tasks">✅ Tasks</button>
      <button class="${bldSec === 'services' ? 'on' : ''}" data-bsec="services">📞 Services</button>
      ${bldCanStore(tower) ? `<button class="${bldSec === 'store' ? 'on' : ''}" data-bsec="store">🗃️ Store room</button>` : ''}</div>`;
  }
  function bindBldTop() {
    view.querySelectorAll('.seg button[data-t]').forEach(b => b.onclick = () => { expTower = b.dataset.t; bldAsset = ''; bldOpen.clear(); bldOpenTask = ''; show('building'); });
    view.querySelectorAll('[data-bsec]').forEach(b => b.onclick = () => { bldSec = b.dataset.bsec; storeSort = false; bldTSort = 'person'; bldTQ = ''; show('building'); });
  }

  // random-pick task: marks who had a turn in this round (still selectable)
  const hadTurn = (t, m) => (t && (t.had || []).includes(m.login) ? ' ✔ had a turn' : '');
  // 💬 a task's ready message with the fill-ins (2026-12-28): {date} {tower} {me} {who}
  const waFill = (m, t, r) => String(m || '').replace(/\{date\}/gi, t.due ? new Date(t.due + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : '___')
    .replace(/\{tower\}/gi, towerName(r.tower)).replace(/\{me\}/gi, me.name || me.loginId).replace(/\{who\}/gi, t.assigned ? (t.assigned.name || t.assigned.label) : '___');
  async function renderBuildingTasks(tower) {
    const r = await api('buildingTasks', { tower });
    const act = t => t.status === 'open' || t.status === 'doing';
    // 🔍 search: title, details, the people (name / flat), comments, status (2026-12-27)
    const tq = bldTQ.trim().toLowerCase(), wh = w => (w ? (w.label || '') + ' ' + (w.name || '') : '');
    if (tq) r.tasks = r.tasks.filter(t => [t.title, t.details, t.statusLabel, t.dueDay, wh(t.assigned), wh(t.helper), wh(t.createdBy)]
      .concat((t.comments || []).map(c => c.text + ' ' + wh(c.by))).join(' ').toLowerCase().includes(tq));
    // who: everyone / nobody on it yet / mine (assigned to me or the 2nd person, not tasks I created); status: open / done / all
    const whoF = { all: () => true, help: t => !t.assigned || (act(t) && t.helperFree), mine: t => t.mine };
    const statF = { active: act, done: t => !act(t), all: () => true };
    if (!whoF[bldTW]) bldTW = 'all';
    if (!statF[bldTF]) bldTF = 'active';
    const groups = { [bldTF]: r.tasks.filter(t => whoF[bldTW](t) && statF[bldTF](t)) };
    const order = t => (t.overdue ? 0 : 1) * 10 + (t.urgent ? 0 : 1) * 5 + (t.due ? 0 : 1);
    // cards: nobody yet (red), in progress (orange), done (green), cancelled (grey) - in that order
    const stat = t => (act(t) ? (t.assigned ? 'doing' : 'open') : t.status === 'done' ? 'done' : 'cancel');
    const rank = t => ['open', 'doing', 'done', 'cancel'].indexOf(stat(t));
    const list = groups[bldTF].slice().sort((a, b) => rank(a) - rank(b) || (act(a) ? order(a) - order(b) || (a.due || '').localeCompare(b.due || '') || b.ts - a.ts : b.ts - a.ts));
    const chip = (k, l) => `<button class="chip ${bldTF === k ? 'on' : ''}" data-tf="${k}">${l} (${r.tasks.filter(t => whoF[bldTW](t) && statF[k](t)).length})</button>`;
    const wchip = (k, l) => `<button class="chip ${bldTW === k ? 'on' : ''}" data-tw="${k}">${l} (${r.tasks.filter(t => whoF[k](t) && statF[bldTF](t)).length})</button>`;
    const who = w => w ? esc(w.label) : '';
    const card = t => {
      const open = true;                                                    // the full task: in the popup
      const badges = [t.private ? '<span class="chip bad">🔒 Association only</span>' : '', t.overdue ? `<span class="chip redflag">🚩 Late by ${t.lateDays} day${t.lateDays === 1 ? '' : 's'}</span>` : '', t.canPass ? '<span class="chip warn">🔄 Your turn</span>' : t.regular ? '<span class="chip">🔁 Regular</span>' : '', t.reported ? '<span class="chip warn">⚠️ Reported</span>' : '', t.urgent ? '<span class="chip bad">🔥 Urgent</span>' : '', t.help && !t.assigned && act(t) ? '<span class="chip warn">🙋 Volunteers wanted</span>' : '',
        `<span class="chip ${t.status === 'done' ? 'ok' : ''}">${esc(t.statusLabel)}</span>`].join(' ');
      const meta = [t.asset ? esc(t.asset) : '', t.due ? (t.overdue ? `<b style="color:var(--bad)">📅 Target ${esc(t.dueDay)}</b>` : `📅 Target ${esc(t.dueDay)}`) : (act(t) ? '📅 No target date yet' : ''),
        t.assigned ? `👤 ${who(t.assigned)}${t.helper ? ` + ${who(t.helper)}` : t.helperFree && act(t) ? ' + <b>one more person needed</b>' : ''}` : (act(t) ? (t.people === 2 ? '👥 Nobody yet - needs 2 people' : '👤 Nobody yet') : ''), t.comments.length ? `💬 ${t.comments.length}` : ''].filter(Boolean).join(' · ');
      let body = '';
      if (open) {
        body = `<div class="tbody">
          ${t.details ? `<div style="white-space:pre-wrap;margin:6px 0">${esc(t.details)}</div>` : ''}
          ${t.contact ? `<div class="row" style="gap:6px;margin:6px 0;justify-content:flex-start;flex-wrap:wrap"><a class="btn small" href="tel:${esc(t.contact.phone)}">📞 Call ${esc(t.contact.name)}</a>
            <a class="btn small secondary" href="https://wa.me/91${esc(t.contact.phone.slice(-10))}" target="_blank" rel="noopener">💬 WhatsApp</a></div>` : ''}
          ${act(t) && (t.needs || t.mine || r.canManage) ? `<div class="claim waiting row" style="margin:6px 0;gap:8px;align-items:flex-start">
            <span style="white-space:pre-wrap;flex:1">🧰 <b>${t.needs ? 'Get ready:' : 'Things needed:'}</b> ${t.needs ? esc(t.needs) : '<span class="muted">none yet</span>'}</span>
            ${t.mine || r.canManage ? '<button class="btn small secondary" data-top="needs">✏️</button>' : ''}</div>` : ''}
          ${t.waMsg && act(t) && !me.isSecurity ? `<div class="okbox" style="margin:6px 0"><b>💬 Ready WhatsApp message</b>
            <div style="white-space:pre-wrap;font-size:13px;line-height:1.3;margin:4px 0;max-height:11em;overflow:auto">${esc(waFill(t.waMsg, t, r)).split(/\n[ \t]*\n/).map(x => `<div style="margin:0 0 4px">${x}</div>`).join('')}</div>
            <div class="row" style="gap:6px;justify-content:flex-start;flex-wrap:wrap">
              <button class="btn small secondary" data-wacopy>📋 Copy</button>
              ${t.assigned && (r.canManage || t.mine) ? `<button class="btn small secondary" data-top="waSend">📨 ${t.assigned.login === r.me ? 'Send me' : 'Send to ' + who(t.assigned)}</button>` : ''}
              <a class="btn small" href="https://wa.me/?text=${encodeURIComponent(waFill(t.waMsg, t, r))}" target="_blank" rel="noopener">💬 Open WhatsApp</a></div>
            </div>` : ''}
          <div class="hint" style="margin:4px 0">Added by ${who(t.createdBy)} · ${esc(t.createdAgo)}${t.doneAt ? ` · ${t.status === 'done' ? 'done' : 'closed'} ${esc(t.doneAt)}` : ''}</div>
          ${t.doneNote ? `<div class="okbox">📝 ${esc(t.doneNote)}</div>` : ''}
          ${(t.claims || []).map(c => `<div class="claim ${c.state}">🧾 Expense ${rupees(c.amount)} · ${{ waiting: '⏳ waiting for approval', approved: '✅ approved – waiting for transfer', paid: '💸 paid', rejected: '❌ rejected' }[c.state]} · ${esc(c.by ? c.by.label : '')}</div>`).join('')}
          ${t.swap ? `<div class="okbox">🤝 ${t.swap.forMe ? `<b>${who(t.swap.from)}</b> asks: can you take this task?` : `Waiting for an answer from <b>${who(t.swap.to)}</b>. Until then the task is yours.`}
            <div class="actions" style="margin-top:8px">${t.swap.forMe ? `<button class="btn small" data-top="swapYes">✅ Yes, I'll do it</button><button class="btn small secondary" data-top="swapNo">❌ Sorry, can't</button>`
              : `<button class="btn small secondary" data-top="swapCancel">✕ Take back the request</button>`}</div></div>` : ''}
          <div class="actions" style="flex-wrap:wrap;gap:6px;margin:8px 0">
            ${t.canVolunteer ? `<button class="btn small" data-top="volunteer">${t.assigned ? '🙋 I\'ll help (2nd person)' : '🙋 I\'ll take this'}</button>` : ''}
            ${t.canPick ? `<button class="btn small secondary" data-top="pick">🎲 Pick at random</button>` : ''}
            ${t.canDone ? `<button class="btn small" data-top="done">✅ Mark done</button>` : ''}
            ${t.canSwap && (r.swapWith || []).length ? `<select data-tswap style="max-width:290px"><option value="">🤝 Ask someone to swap…</option>${r.swapWith.filter(m => !t.private || (r.assoc || []).includes(m.login)).map(m => `<option value="${esc(m.login)}">${esc(m.label)}${hadTurn(t, m)}</option>`).join('')}</select>` : ''}
            ${t.canPass ? `<button class="btn small secondary" data-top="pass">➡️ I can't this time, pass it on</button>` : ''}
            ${t.canUnassign && (!t.canPass || t.isHelper) ? `<button class="btn small secondary" data-top="unassign">${t.isHelper ? '↩️ Give back my place' : t.mine ? '↩️ Give it back' : '↩️ Unassign'}</button>` : ''}
            ${t.canAssign ? `<select data-tassign style="max-width:290px"><option value="">👤 Assign to…</option>${r.members.filter(m => !t.private || (r.assoc || []).includes(m.login)).map(m => `<option value="${esc(m.login)}" ${t.assigned && t.assigned.login === m.login ? 'selected' : ''}>${esc(m.label)}${hadTurn(t, m)}</option>`).join('')}</select>` : ''}
            ${t.canAssign && t.people === 2 && t.assigned ? `<select data-tassign2 style="max-width:290px"><option value="">👥 ${t.helper ? 'Change the 2nd person…' : 'Choose the 2nd person…'}</option>${r.members.filter(m => m.login !== t.assigned.login && (!t.private || (r.assoc || []).includes(m.login))).map(m => `<option value="${esc(m.login)}" ${t.helper && t.helper.login === m.login ? 'selected' : ''}>${esc(m.label)}${hadTurn(t, m)}</option>`).join('')}${t.helper ? `<option value="-">✕ Take ${esc(t.helper.label)} off</option>` : ''}</select>` : ''}
            ${t.canDue ? `<button class="btn small secondary" data-top="due">📅 ${t.due ? 'Change target date' : 'Set target date'}</button>` : ''}
            ${t.canClaim && !act(t) ? `<button class="btn small" data-top="claim">🧾 ${(t.claims || []).some(c => c.state !== 'rejected') ? 'Claim another expense' : 'Claim expense'}</button>` : ''}
            ${t.canEdit && act(t) ? `<button class="btn small secondary" data-top="edit">✏️ Edit</button>` : ''}
            ${t.canCancel ? `<button class="btn small secondary" data-top="cancel">⚪ Cancel task</button>` : ''}
            ${t.canReopen ? `<button class="btn small secondary" data-top="reopen">🔄 Reopen</button>` : ''}
            ${t.canDelete ? `<button class="btn small secondary" data-top="delete">🗑️</button>` : ''}
          </div>
          <div data-duebox hidden class="row" style="gap:6px;margin:6px 0;justify-content:flex-start"><input type="date" data-duein aria-label="Target date" value="${esc(t.due)}" min="${isoToday()}" style="max-width:190px"><button class="btn small" data-duesave>Save date</button></div>
          <div class="tcomments">${t.comments.map(c => `<div class="tcomment"><b>${esc(c.by ? c.by.label : '')}</b> <span class="muted" style="font-size:12px">${esc(c.when)}</span>
            ${c.canDelete ? `<button class="linkbtn" data-cdel="${esc(c.id)}" title="Delete">✕</button>` : ''}${c.text ? `<div style="white-space:pre-wrap">${esc(c.text)}</div>` : ''}
            ${c.photo ? `<button class="tphoto" data-photo="${esc(c.id)}" aria-label="Open the photo"><span class="muted">📎 Loading photo…</span></button>` : ''}</div>`).join('')}</div>
          ${r.canHelp ? `<div data-cprev class="cprev" hidden></div><div class="row" style="gap:6px;margin-top:6px"><label class="btn small secondary" title="Add a photo" style="cursor:pointer">📎<input type="file" accept="image/*" data-cfile hidden></label><input data-cnew maxlength="1000" placeholder="💬 Add a comment / update (Ex: Receipt)" style="flex:1"><button class="btn small" data-csend>Send</button></div>` : ''}
        </div>`;
      }
      return `<div class="item task${open ? ' open' : ''}${t.overdue ? ' overdue' : ''}" data-task="${esc(t.id)}">
        <div class="thead"><div class="row"><b style="font-size:17px">${esc(t.title)}</b><button class="linkbtn" data-tclose aria-label="Close" style="float:none;font-size:22px;color:#111">✕</button></div>
        <div style="margin:4px 0">${badges}</div><div class="muted" style="font-size:13px">${meta}</div></div>${body}</div>`;
    };
    const avatar = w => (w ? `<span class="tav" title="${esc(w.label)}">${esc(String(w.login).replace(/^T\d-/, ''))}</span>` : '<span class="tav none" title="Nobody yet">?</span>');
    // the person's name on a task card (user 2026-12-27: names, not flats), first 10 letters
    const tName = w => { if (!w) return '<span class="tnm none">🙋 Nobody</span>';
      const n = String(w.name || w.login || '').trim(), sh = n.length > 10 ? n.slice(0, 10) + '…' : n;
      return `<span class="tnm${w.login === r.me ? ' me' : ''}">${esc(sh)}</span>`; };
    const tile = t => {
      const flags = [t.overdue && act(t) ? `<span title="Late by ${t.lateDays} days">🚩</span>` : '', t.urgent ? '<span title="Urgent">🔥</span>' : '',
        t.canPass ? '<span title="Your turn">🔄</span>' : '', t.swap && t.swap.forMe ? '<span title="Someone asks you">🤝</span>' : '',
        t.reported ? '<span title="Reported">⚠️</span>' : '', t.help && !t.assigned && act(t) ? '<span title="Volunteers wanted">🙋</span>' : '',
        t.helperFree && act(t) ? '<span title="One more person needed">👥</span>' : '', t.private ? '<span title="Association only">🔒</span>' : '',
        t.comments.length ? `<span title="Comments">💬${t.comments.length}</span>` : ''].filter(Boolean).join('');
      const s = stat(t), label = { open: 'Nobody yet', doing: 'In progress', done: 'Done', cancel: 'Cancelled' }[s];
      return `<button class="tcard s-${s}" data-tcard="${esc(t.id)}"><span class="ttitle">${esc(t.title)}</span>
        <span class="tfoot"><span>${t.due ? (t.overdue && act(t) ? `<b style="color:var(--bad)">${esc(t.dueDay.replace(/ \d{4}$/, ''))}</b>` : esc(t.dueDay.replace(/ \d{4}$/, ''))) : ''}${flags ? ` <span class="tflags">${flags}</span>` : ''}</span><span class="twho" title="${label}${t.assigned ? ' · ' + who(t.assigned) : ''}${t.helper ? ' + ' + who(t.helper) : ''}">${tName(t.assigned)}${t.helper ? tName(t.helper) : ''}</span></span></button>`;
    };
    // swimlanes as Jira: nobody yet first, then one lane per person (me first, then by flat), each with its cards
    const lanes = ls => {
      const by = {};
      ls.forEach(t => { const k = t.assigned ? t.assigned.login : ''; (by[k] = by[k] || []).push(t);
        if (t.helper) (by[t.helper.login] = by[t.helper.login] || []).push(t); });          // a 2-person task: in both lanes
      const pn = k => { const t = by[k][0], p = t.assigned && t.assigned.login === k ? t.assigned : t.helper; return String((p && (p.name || p.label)) || k).toLowerCase(); };
      const keys = Object.keys(by).sort((x, y) => (x === '' ? -1 : 0) - (y === '' ? -1 : 0) || pn(x).localeCompare(pn(y)));   // nobody yet, then by name
      return keys.map(k => {
        const ts = by[k], shut = bldLaneShut.has(k), p = k ? (ts[0].assigned.login === k ? ts[0].assigned : ts[0].helper) : null;
        return `<div class="tlane"><button class="tlhead" data-lane="${esc(k)}"><span class="tcaret">${shut ? '▸' : '▾'}</span>${k ? avatar(p) : '<span class="tav none">?</span>'}
          <b>${k ? who(p) : 'Nobody yet'}</b>${k === r.me ? ' <span class="muted">(you)</span>' : ''}<span class="tcount">${ts.length}</span></button>
          ${shut ? '' : `<div class="tgrid">${ts.map(tile).join('')}</div>`}</div>`;
      }).join('');
    };
    view.innerHTML = bldTop(tower) +
      `${r.canManage ? '<button class="btn add-btn" id="tAdd">➕ New task</button>' : ''}
      ${r.canTemplates ? '<button class="btn secondary" id="tTpl" style="width:100%;margin-top:8px">📋 Task Templates</button><button class="btn secondary" id="tTeam" style="width:100%;margin-top:8px">👥 Team activity</button>' : ''}
      ${r.canHelp ? `<button class="btn ${r.canManage ? 'secondary' : 'add-btn'}" id="tReport" style="width:100%;margin-top:8px">⚠️ Report a problem</button>${r.canManage ? '' : '<div class="hint">Something broken or not working (a corridor light, a leak, the lift)? Report it - the association and committee members get a popup, and you get one when it is fixed.</div>'}` : ''}
      <div class="filters" style="margin-top:10px"><span class="fgroup">${wchip('all', '👥 All')}${wchip('mine', '👤 Mine')}${wchip('help', '🙋 Nobody')}</span><span class="fgroup g2">${chip('all', '📚 All')}${chip('active', '📋 Open')}${chip('done', '✅ Done')}</span></div>
      <input id="tQ" placeholder="🔍 Search tasks (title, name, comment…)" value="${esc(bldTQ)}" style="margin:8px 0 6px">
      <div class="filters" style="margin-top:2px"><span class="fgroup g3"><span class="muted" style="font-size:13px;align-self:center;padding-left:4px">Sort:</span>${[['person', '👤 Assignee'], ['task', '📋 Task'], ['due', '📅 Target date']].map(([k, l]) =>
        `<button class="chip ${bldTSort === k ? 'on' : ''}" data-tsort="${k}">${l}</button>`).join('')}</span></div>
      ${list.length ? (bldTSort === 'person' ? lanes(list) : `<div class="tlane"><div class="tgrid">${list.slice().sort(bldTSort === 'task'
          ? (a, b) => String(a.title).localeCompare(String(b.title))
          : (a, b) => (a.due ? 0 : 1) - (b.due ? 0 : 1) || String(a.due || '').localeCompare(String(b.due || '')) || String(a.title).localeCompare(String(b.title))).map(tile).join('')}</div></div>`) :
        tq ? `<div class="card muted">No task matches “${esc(bldTQ)}”${bldTF !== 'all' || bldTW !== 'all' ? ' here - try 👥 All and 📚 All' : ''}.</div>` : `<div class="card muted">${bldTW === 'help' ? 'Every task has someone on it. 👍' : bldTW === 'mine' ? (bldTF === 'done' ? 'Nothing of yours finished in the last 90 days.' : 'Nothing for you right now.') : { active: 'No open tasks. 🎉', done: 'Nothing finished in the last 90 days.', all: 'No tasks yet.' }[bldTF]}</div>`}
      <p class="hint">🟥 Nobody yet · 🟧 In progress · 🟩 Done · date = target · the circle = flat of the person doing it · 🚩 late · 🔥 urgent · ⚠️ reported · 🙋 volunteers wanted · 🔄 your turn · 🤝 someone asks you. Tap a task to see details and comments. Anyone in the tower can volunteer (🙋) and comment. Association members, committee members and admins add and assign tasks. Finished tasks show for 90 days.</p>`;
    bindBldTop();
    view.querySelectorAll('[data-tf]').forEach(b => b.onclick = () => { bldTF = b.dataset.tf; show('building'); });
    view.querySelectorAll('[data-tw]').forEach(b => b.onclick = () => { bldTW = b.dataset.tw; show('building'); });
    let tqt = null;
    $('#tQ').oninput = e => { clearTimeout(tqt); tqt = setTimeout(() => { bldTQ = e.target.value; const pos = e.target.selectionStart;
      show('building').then(() => { const i = $('#tQ'); if (i) { i.focus(); i.setSelectionRange(pos, pos); } }); }, 400); };
    view.querySelectorAll('[data-tsort]').forEach(b => b.onclick = () => { bldTSort = b.dataset.tsort; show('building'); });
    if ($('#tAdd')) $('#tAdd').onclick = () => showTaskForm(r, null);
    if ($('#tTpl')) $('#tTpl').onclick = () => showTemplates(r);
    if ($('#tTeam')) $('#tTeam').onclick = () => showTeam(r);
    if ($('#tReport')) $('#tReport').onclick = () => showTaskForm(r, null, true);
    if (bldReportNow) { bldReportNow = false; if (r.canHelp) return showTaskForm(r, null, true); }
    const byId = {}; r.tasks.forEach(t => { byId[t.id] = t; });
    const act2 = async (data, b, msg) => { if (b) b.disabled = true;
      try { await api('buildingTaskAction', data); toast(msg); show('building'); } catch (e) { toast(e.message); if (b) b.disabled = false; } };
    // the popup with the whole task; it stays open after an action (the page is drawn again with bldOpenTask)
    const drop = () => document.querySelectorAll('.modal.tmodal').forEach(m => m.remove());
    const closeTask = () => { bldOpenTask = ''; drop(); };
    view.querySelectorAll('[data-lane]').forEach(b => b.onclick = () => { const k = b.dataset.lane; bldLaneShut.has(k) ? bldLaneShut.delete(k) : bldLaneShut.add(k); show('building'); });
    view.querySelectorAll('[data-tcard]').forEach(b => b.onclick = () => { bldOpenTask = b.dataset.tcard; openTask(); });
    openTask();
    function openTask() {
      drop();
      const t0 = byId[bldOpenTask];
      if (!t0) { bldOpenTask = ''; return; }
      const m = document.createElement('div');
      m.className = 'modal tmodal';
      m.innerHTML = '<div class="sheet" role="dialog" aria-label="Task">' + card(t0) + '</div>';
      document.body.appendChild(m);
      m.onclick = e => { if (e.target === m) closeTask(); };
      bindTask(m.querySelector('[data-task]'));
    }
    function bindTask(el) {
      const t = byId[el.dataset.task];
      el.querySelector('[data-tclose]').onclick = closeTask;
      const wc = el.querySelector('[data-wacopy]');
      if (wc) wc.onclick = async () => { const s = waFill(t.waMsg, t, r);
        try { await navigator.clipboard.writeText(s); toast('Message copied ✅ - paste it in WhatsApp'); } catch (e) { prompt('Copy the message:', s); } };
      el.querySelectorAll('[data-top]').forEach(b => b.onclick = () => {
        const op = b.dataset.top;
        if (op === 'waSend') return confirm('Send this ready message to ' + (t.assigned.login === r.me ? 'you' : t.assigned.label) + ' on WhatsApp, to forward it from their own number?\n\nIt takes about a minute to arrive.') &&
          act2({ id: t.id, op }, b, '📨 Sent - it comes on WhatsApp in about a minute');
        if (op === 'pick') return confirm('Let the app pick ' + (t.assigned || t.people !== 2 ? 'someone' : 'two people') + ' at random for this task? ' +
            'It picks from those with the fewest tasks and none recently, and tells them by popup and WhatsApp.') && (async () => {
          b.disabled = true;
          try { const x = await api('buildingTaskAction', { id: t.id, op }); toast('🎲 Picked: ' + x.picked.join(' + ')); show('building'); }
          catch (e) { toast(e.message); b.disabled = false; } })();
        if (op === 'needs') { const v = prompt('🧰 Things needed for this task (e.g. Bleaching powder):', t.needs || ''); if (v === null) return;
          return act2({ id: t.id, op, needs: v }, b, 'Saved ✅'); }
        if (op === 'edit') { drop(); return showTaskForm(r, t); }
        if (op === 'done') { closeTask(); return showTaskDone(r, t); }
        if (op === 'claim') {
          if ((t.claims || []).some(c => c.state !== 'rejected') && !confirm('An expense was already claimed for this task. Claim another one (for example a second bill)?')) return;
          drop(); return claimTask(r, t);
        }
        if (op === 'due') { const x = el.querySelector('[data-duebox]'); x.hidden = !x.hidden; return; }
        if (op === 'volunteer') return act2({ id: t.id, op }, b, t.assigned ? '🙏 Thank you! You do it together with ' + t.assigned.label : '🙏 Thank you! The task is yours.');
        if (op === 'pass') return confirm('Pass this task on to another member? Your turn comes again soon.') && (async () => {
          b.disabled = true;
          try { const x = await api('buildingTaskAction', { id: t.id, op }); toast(x.to ? 'Passed on to ' + x.to : 'Everyone has passed - the committee will assign it'); show('building'); }
          catch (e) { toast(e.message); b.disabled = false; } })();
        if (op === 'swapYes') return act2({ id: t.id, op }, b, '🙏 Thank you! The task is yours.');
        if (op === 'swapNo') return act2({ id: t.id, op }, b, 'OK - they are told');
        if (op === 'swapCancel') return act2({ id: t.id, op }, b, 'Request taken back');
        if (op === 'unassign') return confirm(t.isHelper ? 'Give back your place? Someone else can take it.' : t.helper ? 'Give this task back? ' + t.helper.label + ' keeps it.' : 'Leave this task open for someone else?') &&
          act2({ id: t.id, op }, b, t.isHelper || t.helper ? 'Done - one more person needed' : 'The task is open again');
        if (op === 'cancel') { const n = prompt('Cancel this task? Reason (optional):'); if (n === null) return; return act2({ id: t.id, op, note: n }, b, 'Cancelled'); }
        if (op === 'reopen') return act2({ id: t.id, op }, b, 'Reopened');
        if (op === 'delete') return confirm('Delete this task for good?') && act2({ id: t.id, op }, b, 'Deleted');
      });
      const ds = el.querySelector('[data-duesave]');
      if (ds) ds.onclick = () => { const v = el.querySelector('[data-duein]').value;
        if (!v) return toast('Choose the target date.');
        act2({ id: t.id, op: 'due', due: v }, ds, 'Target date saved ✅'); };
      const sw = el.querySelector('[data-tswap]');
      if (sw) sw.onchange = () => { if (!sw.value) return;
        if (!confirm('Ask ' + sw.selectedOptions[0].text + ' to take this task? They get a popup and a WhatsApp. It stays yours until they say yes.')) { sw.value = ''; return; }
        act2({ id: t.id, op: 'swapAsk', login: sw.value }, sw, 'Asked ✅ - you get a popup with the answer'); };
      const sel = el.querySelector('[data-tassign]');
      if (sel) sel.onchange = () => sel.value && act2({ id: t.id, op: 'assign', login: sel.value }, sel, 'Assigned ✅ - they get a popup');
      const sel2 = el.querySelector('[data-tassign2]');                   // the second person of a 2-person task
      if (sel2) sel2.onchange = () => !sel2.value ? null : sel2.value === '-' ? act2({ id: t.id, op: 'unassign', slot: 'helper' }, sel2, 'Taken off - one more person needed')
        : act2({ id: t.id, op: 'assign', slot: 'helper', login: sel2.value }, sel2, 'Added ✅ - they get a popup');
      el.querySelectorAll('[data-cdel]').forEach(b => b.onclick = async () => {
        if (!confirm(b.closest('.tcomment').querySelector('[data-photo]') ? 'Delete this photo and its comment?' : 'Delete this comment?')) return;
        try { await api('buildingTaskComment', { op: 'delete', commentId: b.dataset.cdel }); show('building'); } catch (e) { toast(e.message); } });
      // photos: small pictures in the comments (loaded once, kept for this visit); tap = full size
      el.querySelectorAll('[data-photo]').forEach(async b => {
        try {
          const id = b.dataset.photo;
          if (!bldPhotoCache[id]) { const p = await api('buildingTaskPhoto', { commentId: id }); bldPhotoCache[id] = 'data:' + p.mime + ';base64,' + p.data; }
          b.innerHTML = `<img alt="Photo from ${esc(b.closest('.tcomment').querySelector('b').textContent)}" src="${bldPhotoCache[id]}">`;
          b.onclick = () => { const m = document.createElement('div'); m.className = 'modal';
            m.innerHTML = `<button class="close" aria-label="Close">×</button><img alt="Photo" src="${bldPhotoCache[id]}">`;
            m.onclick = () => m.remove(); document.body.appendChild(m); };
        } catch (e) { b.innerHTML = '<span class="muted">📎 Photo could not be loaded</span>'; }
      });
      const send = el.querySelector('[data-csend]'), inp = el.querySelector('[data-cnew]'), cfile = el.querySelector('[data-cfile]'), cprev = el.querySelector('[data-cprev]');
      let photo = null;
      if (cfile) cfile.onchange = async () => {
        const f = cfile.files[0]; cfile.value = ''; if (!f) return;
        try { photo = await shrinkImage(f); } catch (e) { toast(e.message); return; }
        cprev.hidden = false;
        cprev.innerHTML = `<img alt="Photo to send" src="${photo.preview}"><button class="linkbtn" data-cpx title="Remove the photo">✕ Remove</button>`;
        cprev.querySelector('[data-cpx]').onclick = () => { photo = null; cprev.hidden = true; cprev.innerHTML = ''; inp.placeholder = '💬 Add a comment / update (Ex: Receipt)'; };
        inp.placeholder = '💬 What is this photo? Ex: Receipt (needed)'; inp.focus();
      };
      if (send) {
        const go = async () => { if (!inp.value.trim()) { if (photo) { toast('Write a line about the photo, e.g. Receipt'); inp.focus(); } return; } send.disabled = true;
          try { await api('buildingTaskComment', { id: t.id, text: inp.value, photo: photo ? { mime: photo.mime, data: photo.data } : undefined });
                if (photo) toast('Photo added ✅'); show('building'); } catch (e) { toast(e.message); send.disabled = false; } };
        send.onclick = go; inp.onkeydown = e => { if (e.key === 'Enter') go(); };
      }
    }
  }

  // the item a task is about, from its title ('Manjeera water tank cleaning' -> Water tank); '' = none
  const ITEM_WORDS = [[/generator/i, /generator|diesel|\bdg\b/i], [/lift/i, /\blifts?\b|elevator/i], [/tank/i, /\btanks?\b/i], [/pump/i, /pumps?\b|motor|borewell/i],
    [/cctv/i, /cctv|camera/i], [/gym/i, /\bgym\b|treadmill/i], [/garden/i, /garden|lawn|plants?\b/i], [/corridor/i, /corridor/i], [/common.*light/i, /common.*light|parking light/i]];
  const guessItem = (assets, title) => {
    const s = String(title || '').toLowerCase();
    const hit = assets.find(a => a.name && s.includes(a.name.toLowerCase())) ||
      assets.find(a => { const w = ITEM_WORDS.find(([name]) => name.test(a.name)); return w && w[1].test(s); });
    return hit ? hit.id : '';
  };
  // fills 'Related to' while the title is typed, until the person chooses it
  function suggestItem(assets, titleEl, sel, isNew) {
    let touched = !isNew || !!sel.value;
    sel.onchange = () => { touched = true; };
    titleEl.addEventListener('input', () => { if (!touched) sel.value = guessItem(assets, titleEl.value); });
  }

  // 'Who to call': the contacts of Building > Services (same people for both towers)
  const contactSelect = (id, list, cur) => `<label for="${id}">📞 Who to call (from Services)</label><select id="${id}"><option value="">–</option>${(list || []).map(s =>
    `<option value="${esc(s.id)}" ${cur && cur.id === s.id ? 'selected' : ''}>${esc(s.name)} · ${esc(s.type)}</option>`).join('')}</select>`;

  // ready-made ad-hoc tasks: picking one fills the form (user 2026-12-30); all fields stay editable
  const TASK_PRESETS = [{
    title: 'Book water tanker', urgent: true, today: true,
    can: { T1: '620982726', T2: '620979867' },                       // water board CAN number of each tower (for booking)
    details: 'Water shortage - please book a water tanker.\nCAN number: {can}\n📱 Book in the HMWSSB mobile app: register this CAN number with your mobile number (one time), then book the tanker.\nHow much: 5000 L (about ₹550) or 12000 L (about ₹2400)\nTanker number / driver: ___',
    needs: 'Sump lid open, someone to receive the tanker at the gate',
    msg: '💧 *JRT {tower} – Water tanker*\n\nDear all,\n\nDue to a water shortage, a water tanker has been booked for *{date}*.\n🚿 Please use water carefully.\n\n🙏 Thanks for your cooperation.\n\n– {me}'
  }];
  function showTaskForm(r, t, report) {
    report = report || (t && t.reported && !r.canManage);
    view.innerHTML = `<h1>${t ? (report ? 'Edit report' : 'Edit task') : (report ? '⚠️ Report a problem' : 'New task')} · ${towerName(r.tower)}</h1><div class="card">
      ${!t && !report && r.canManage ? `<label for="kPre">📋 Choose a common task (optional)</label><select id="kPre"><option value="">– Select or type below –</option>${TASK_PRESETS.map((x, i) => `<option value="${i}">${esc(x.title)}</option>`).join('')}</select>` : ''}
      <label for="kT">${report ? 'What is the problem?' : 'What needs to be done'}</label><input id="kT" maxlength="120" value="${esc(t ? t.title : '')}" placeholder="${report ? 'e.g. Corridor light not working - 3rd floor' : 'e.g. Diesel for generator'}">
      <label for="kD">Details (optional)</label><textarea id="kD" maxlength="2000" placeholder="Quotes, measurements, who to call…">${esc(t ? t.details : '')}</textarea>
      ${r.canManage && !report ? `<label for="kN">🧰 Things needed / preparation (optional)</label><textarea id="kN" maxlength="500" rows="2" placeholder="${t && t.needs && !t.needsOwn ? 'Empty = the repeating task’s list' : 'e.g. Bleaching powder'}">${esc(t ? t.needsOwn || '' : '')}</textarea>` : ''}
      ${r.canManage && !report ? `<label for="kM">💬 Ready WhatsApp message (optional)</label><textarea id="kM" maxlength="2000" rows="5" placeholder="${t && t.waMsg && !t.waOwn ? 'Empty = the repeating task’s message' : 'A message the member can send from their own WhatsApp'}">${esc(t ? t.waOwn || '' : '')}</textarea><div class="hint">Fill-ins: {date} = the target date · {tower} · {me} = the person sending it · {who} = the person doing the task</div>` : ''}
      <label for="kA">Related to${report ? ' (optional)' : ' (when done, it goes into this item’s log)'}</label><select id="kA"><option value="">–</option>${r.assets.map(a => `<option value="${esc(a.id)}" ${t && t.assetId === a.id ? 'selected' : ''}>${esc(a.icon)} ${esc(a.name)}</option>`).join('')}</select>
      ${r.canManage && !report ? contactSelect('kC', r.contacts, t && t.contact) : ''}
      ${report ? '' : `<label for="kDue">🎯 Target date</label><input id="kDue" type="date" required value="${esc(t ? t.due : '')}" ${t && t.due && t.due < isoToday() ? '' : `min="${isoToday()}"`}>`}
      ${r.canManage && !report ? `<label>👥 People needed</label><div class="filters" style="margin:0"><button type="button" class="chip" data-kn="1">👤 1 person</button><button type="button" class="chip" data-kn="2">👥 2 persons</button></div>
        <label for="kW">Assign to (optional)</label><select id="kW"><option value="">Nobody yet</option>${r.members.map(m => `<option value="${esc(m.login)}" ${t && t.assigned && t.assigned.login === m.login ? 'selected' : ''}>${esc(m.label)}${hadTurn(t, m)}</option>`).join('')}</select>
        <div id="kW2b"><label for="kW2">Second person (optional)</label><select id="kW2"><option value="">Nobody yet - someone can volunteer</option>${r.members.map(m => `<option value="${esc(m.login)}" ${t && t.helper && t.helper.login === m.login ? 'selected' : ''}>${esc(m.label)}${hadTurn(t, m)}</option>`).join('')}</select></div>` : ''}
      <label class="check"><input type="checkbox" id="kU" ${t && t.urgent ? 'checked' : ''}> 🔥 Urgent</label>
      ${r.canPrivate && !report ? `<label class="check"><input type="checkbox" id="kP" ${t && t.private ? 'checked' : ''}> 🔒 Association only - hidden from everyone else (committee members too)</label>` : ''}
      ${report ? `<div class="hint">The association and committee members of ${towerName(r.tower)} get a popup. You get one when it is fixed.</div>` : `<label class="check"><input type="checkbox" id="kH" ${t && t.help ? 'checked' : ''}> 🙋 Ask for volunteers${t ? '' : ' (everyone in the tower gets a popup if nobody is assigned)'}</label>`}
      <div class="err" id="kErr"></div>
      <div class="actions"><button class="btn" id="kSave">${t ? 'Save changes' : report ? '⚠️ Send report' : 'Add task'}</button><button class="btn secondary" id="kBack">Cancel</button></div></div>`;
    suggestItem(r.assets, $('#kT'), $('#kA'), !t);
    if ($('#kPre')) $('#kPre').onchange = e => {
      const x = TASK_PRESETS[e.target.value]; if (!x) return;
      $('#kT').value = x.title; $('#kD').value = (x.details || '').replace('{can}', (x.can || {})[r.tower] || '___');
      if ($('#kN')) $('#kN').value = x.needs || '';
      if ($('#kM')) $('#kM').value = x.msg || '';
      if ($('#kU')) $('#kU').checked = !!x.urgent;
      if (x.today && $('#kDue')) $('#kDue').value = isoToday();
      $('#kT').dispatchEvent(new Event('input'));                       // 'Related to' guess, as when typed
    };
    let people = t && t.people === 2 ? 2 : 1;
    const drawPeople = () => { view.querySelectorAll('[data-kn]').forEach(b => b.classList.toggle('on', Number(b.dataset.kn) === people)); if ($('#kW2b')) $('#kW2b').hidden = people !== 2; };
    view.querySelectorAll('[data-kn]').forEach(b => b.onclick = () => { people = Number(b.dataset.kn); drawPeople(); }); drawPeople();
    const drawPriv = () => {                                              // association only: only association members can be chosen
      const p = $('#kP') && $('#kP').checked;
      ['#kW', '#kW2'].forEach(s => { const el = $(s); if (!el) return;
        [...el.options].forEach(o => { o.hidden = p && !!o.value && !(r.assoc || []).includes(o.value); });
        if (el.selectedOptions[0] && el.selectedOptions[0].hidden) el.value = ''; });
      if ($('#kH')) { $('#kH').disabled = !!p; if (p) $('#kH').checked = false; }
    };
    if ($('#kP')) { $('#kP').onchange = drawPriv; drawPriv(); }
    $('#kBack').onclick = () => show('building');
    $('#kSave').onclick = async () => {
      const b = $('#kSave'); $('#kErr').textContent = '';
      if ($('#kDue') && r.canManage && !$('#kDue').value) { $('#kErr').textContent = 'Choose the target date.'; return; }
      if (people === 2 && $('#kW2') && $('#kW2').value && $('#kW2').value === $('#kW').value) { $('#kErr').textContent = 'Choose two different people.'; return; }
      b.disabled = true;
      try {
        const res = await api('buildingTaskSave', { tower: r.tower, id: t ? t.id : '', title: $('#kT').value, details: $('#kD').value, assetId: $('#kA').value, contactId: $('#kC') ? $('#kC').value : undefined,
          due: $('#kDue') ? $('#kDue').value : (t ? t.due : ''), assignTo: $('#kW') ? $('#kW').value : '', priority: $('#kU').checked ? 'high' : '',
          help: $('#kH') ? $('#kH').checked : !!(t && t.help), report: !!report, waMsg: $('#kM') ? $('#kM').value : undefined, needs: $('#kN') ? $('#kN').value : undefined,
          private: $('#kP') ? $('#kP').checked : undefined,
          people: $('#kW2') ? people : undefined, assignTo2: $('#kW2') ? (people === 2 ? $('#kW2').value : '') : undefined });
        bldOpenTask = res.id; bldTF = 'active'; bldTW = 'all'; toast(t ? 'Saved ✅' : report ? 'Reported ✅ - the committee has been told' : 'Task added ✅'); show('building');
      } catch (e) { $('#kErr').textContent = e.message; b.disabled = false; }
    };
  }

  // 📋 Task Templates (popup; Association of the tower + admins): regular tasks, made a week before
  const NTH = ['', '1st', '2nd', '3rd', '4th'];
  async function showTemplates(r) {
    const m = document.createElement('div');
    m.className = 'modal'; m.id = 'tplModal';
    m.innerHTML = '<div class="sheet" role="dialog" aria-label="Task Templates"><div class="card muted">Loading…</div></div>';
    document.body.appendChild(m);
    const box = m.firstChild;
    let made = false;
    const close = () => { m.remove(); if (made) show('building'); };
    const load = async () => {
      let d;
      try { d = await api('buildingTemplates', { tower: r.tower }); }
      catch (e) { box.innerHTML = `<div class="err">${esc(e.message)}</div><button class="btn secondary" id="pX">Close</button>`; $('#pX').onclick = close; return; }
      box.innerHTML = `<div class="row"><h2 style="margin:0">📋 Task Templates · ${towerName(r.tower)}</h2><button class="linkbtn" id="pX" aria-label="Close" style="font-size:24px">✕</button></div>
        <p class="hint">A template makes the task by itself, on the Saturday at least one week before its date. The association, the committee and the person assigned get a popup.</p>
        <button class="btn" id="pAdd">➕ New template</button>
        ${d.templates.length > 3 ? '<input id="pQ" type="search" placeholder="🔍 Search templates (name, person, details)" style="margin-top:10px">' : ''}
        ${d.templates.map(x => `<div class="item" data-pq="${esc([x.title, x.details, x.asset, x.everyLabel, x.when, x.assignTo ? x.assignTo.label : '', (x.turns || []).map(o => o.label).join(' '), x.waMsg || ''].join(' ').toLowerCase())}" style="padding:10px 0"><div class="row"><b>${esc(x.title)}</b><span class="chip ${x.active ? 'ok' : ''}">${x.active ? '🔁 ' + esc(x.everyLabel) : '⏸️ Paused'}</span></div>
          <div class="muted" style="font-size:13px">${['📅 ' + esc(x.when), x.people === 2 ? '👥 2 persons' : '', x.asset ? esc(x.asset) : '', x.contact ? '📞 ' + esc(x.contact.name) : '', (x.turns || []).length ? '' : x.assignTo ? '👤 ' + esc(x.assignTo.label) : '👤 Nobody yet'].filter(Boolean).join(' · ')}</div>
          ${x.next ? `<div style="font-size:14px">🎯 Next: <b>${esc(x.next)}</b> <span class="muted">· task made on ${esc(x.createOn)}</span></div>` : ''}
          ${x.random ? `<div class="turnline">🎲 <b>Random pick:</b> ${x.turns.map(o => (o.had ? '✔️ ' : '') + esc(o.label)).join(', ')}${x.turns.some(o => o.had) ? ' <span class="muted">(✔️ = had a turn in this round)</span>' : ''}</div>` : (x.turns || []).length ? `<div class="turnline">🔄 <b>Take turns:</b> ${x.turns.map(o => esc(o.label) + (o.date ? ` <span class="muted">(${esc(o.date.slice(0, 6))})</span>` : '')).join(' → ')}</div>` : ''}
          <div class="actions"><button class="btn small secondary" data-pedit="${esc(x.id)}">✏️ Edit</button><button class="btn small secondary" data-pdel="${esc(x.id)}">🗑️ Delete</button></div></div>`).join('')
          || '<div class="muted" style="margin-top:12px">No templates yet. Example: “Manjeera water tank cleaning”, every month.</div>'}`;
      $('#pX').onclick = close;
      if ($('#pQ')) $('#pQ').oninput = e => { const q = e.target.value.trim().toLowerCase();   // 🔍 (2026-12-28)
        box.querySelectorAll('[data-pq]').forEach(el => { el.hidden = !!q && !el.dataset.pq.includes(q); }); };
      $('#pAdd').onclick = () => form(d, null);
      box.querySelectorAll('[data-pedit]').forEach(b => b.onclick = () => form(d, d.templates.find(x => x.id === b.dataset.pedit)));
      box.querySelectorAll('[data-pdel]').forEach(b => b.onclick = async () => {
        const x = d.templates.find(y => y.id === b.dataset.pdel);
        if (!confirm('Delete the template "' + x.title + '"? Tasks already made stay.')) return;
        b.disabled = true;
        try { await api('buildingTemplateDelete', { tower: r.tower, id: x.id }); toast('Template deleted'); load(); } catch (e) { toast(e.message); b.disabled = false; }
      });
    };
    const form = (d, x) => {
      box.innerHTML = `<h2 style="margin:0">${x ? 'Edit template' : 'New template'} · ${towerName(r.tower)}</h2>
        <label for="pT">What needs to be done</label><input id="pT" maxlength="120" value="${esc(x ? x.title : '')}" placeholder="e.g. Manjeera water tank cleaning">
        <label for="pD">Details (optional)</label><textarea id="pD" maxlength="2000" placeholder="Steps, who to call, usual cost…">${esc(x ? x.details : '')}</textarea>
        <label for="pN">🧰 Things needed / preparation (optional)</label><textarea id="pN" maxlength="500" rows="2" placeholder="e.g. Bleaching powder">${esc(x ? x.needs || '' : '')}</textarea>
        <label for="pM">💬 Ready WhatsApp message (optional)</label><textarea id="pM" maxlength="2000" rows="6" placeholder="A message the member doing it can send from their own WhatsApp">${esc(x ? x.waMsg || '' : '')}</textarea><div class="hint">Fill-ins: {date} = the target date · {tower} · {me} = the person sending it · {who} = the person doing the task</div>
        <label for="pXa">🧾 Expense when done (optional)</label>
        <div class="row" style="gap:8px"><select id="pXp" style="flex:2;min-width:0"><option value="">No expense</option>${['Watchman - Tower 1', 'Watchman - Tower 2'].map(v => `<option${x && x.expPayTo === v ? ' selected' : ''}>${v}</option>`).join('')}</select>
          <input id="pXa" type="number" inputmode="decimal" min="0" step="1" placeholder="₹ amount" value="${x && x.expAmount ? esc(x.expAmount) : ''}" style="flex:1;min-width:0"></div>
        <div class="hint">When the task is marked done, this expense is sent for approval by itself (Pay to + amount), then to the bank team.</div>
        <label for="pDb">📅 Make the task … days before the date (optional)</label><input id="pDb" type="number" inputmode="numeric" min="1" max="30" step="1" value="${x && x.daysBefore ? esc(x.daysBefore) : ''}" placeholder="Empty = on the Saturday about a week before">
        <label for="pE">🔁 Repeat every</label>
        <div class="row" style="gap:8px"><input id="pE" type="number" inputmode="numeric" min="1" max="60" step="1" value="${x ? x.every : 1}" style="flex:1;min-width:0">
          <select id="pU" aria-label="Weeks or months" style="flex:2;min-width:0"><option value="week">week(s)</option><option value="month" ${x && x.unit === 'week' ? '' : 'selected'}>month(s)</option></select></div>
        <div class="hint" id="pEh"></div>
        <div id="pNbox"><label>In which week of the month</label><div class="filters" style="margin:0">${[1, 2, 3, 4].map(k => `<button type="button" class="chip" data-wk="${k}">${NTH[k]}</button>`).join('')}</div></div>
        <label for="pD2">Weekday</label><select id="pD2">${d.weekdays.map((w, i) => `<option value="${i + 1}" ${(x ? x.weekday : 7) === i + 1 ? 'selected' : ''}>${esc(w)}</option>`).join('')}</select>
        <label for="pS" id="pSl"></label><select id="pS"></select>
        <label for="pA">Related to (when done, it goes into this item’s log)</label><select id="pA"><option value="">–</option>${r.assets.map(a => `<option value="${esc(a.id)}" ${x && x.assetId === a.id ? 'selected' : ''}>${esc(a.icon)} ${esc(a.name)}</option>`).join('')}</select>
        ${contactSelect('pC', d.contacts, x && x.contact)}
        <label>Assign to</label><div class="filters" id="pMode" style="margin:0">${[['none', 'Nobody yet'], ['one', '👤 One person'], ['turns', '🔄 Take turns'], ['random', '🎲 Random pick']].map(([k, l]) => `<button type="button" class="chip" data-am="${k}">${l}</button>`).join('')}</div>
        <div id="pTurn" hidden></div>
        <label>👥 People needed</label><div class="filters" style="margin:0"><button type="button" class="chip" data-pn="1">👤 1 person</button><button type="button" class="chip" data-pn="2">👥 2 persons</button></div>
        <div class="hint" id="pNh"></div>
        <select id="pW" aria-label="Person" style="margin-top:8px"><option value="">Choose…</option>${r.members.map(o => `<option value="${esc(o.login)}" ${x && x.assignTo && x.assignTo.login === o.login ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>
        ${x ? `<label class="check"><input type="checkbox" id="pP" ${x.active ? '' : 'checked'}> ⏸️ Pause (no new tasks)</label><div class="hint">Changes apply to the next tasks. Tasks already made are not changed.</div>` : ''}
        <div class="err" id="pErr"></div>
        <div class="actions"><button class="btn" id="pSave">${x ? 'Save changes' : 'Add template'}</button><button class="btn secondary" id="pBack">Cancel</button></div>
        ${x ? `<div class="card" style="margin-top:12px;background:#f8fafc"><b>➕ Need one more time, outside the schedule?</b>
          <div class="hint">Makes one task of this template now, for the date you choose. It is given out the same way (${x.random ? '🎲 random pick' : (x.turns || []).length ? '🔄 next in turn' : x.assignTo ? '👤 ' + esc(x.assignTo.label) : 'nobody yet'}${x.people === 2 ? ', 2 persons' : ''}). The regular dates do not change.</div>
          <button type="button" class="btn secondary" id="pNow" style="width:100%;margin-top:8px">➕ Create a task now</button>
          <div id="pNowBox" hidden><label for="pNowD">🎯 Target date</label><input id="pNowD" type="date" min="${isoToday()}">
            <div class="actions"><button type="button" class="btn" id="pNowGo">Create task</button></div></div></div>` : ''}`;
      box.scrollTop = 0;
      suggestItem(r.assets, $('#pT'), $('#pA'), !x);
      const wks = new Set(x ? x.weeks : [1]);
      const evHint = () => { const n = Number($('#pE').value), u = $('#pU').value, l = [...wks].sort(), wd = d.weekdays[$('#pD2').value - 1];
        box.querySelectorAll('[data-wk]').forEach(b => b.classList.toggle('on', wks.has(Number(b.dataset.wk))));
        $('#pEh').textContent = !(Number.isInteger(n) && n >= 1 && n <= 60) ? 'Enter a whole number from 1 to 60.'
          : (n === 1 ? 'Every ' + u : 'Every ' + n + ' ' + u + 's') + ', on ' + (u === 'week' ? wd : 'the ' + l.map(k => NTH[k]).join(', ') + ' ' + wd)
            + (u === 'month' && l.length > 1 ? ` - ${l.length} tasks: “part 1 of ${l.length}”, “part 2 of ${l.length}”…` : ''); };
      const starts = () => {                                  // months: with the date(s) in it; weeks: the coming dates of that weekday
        const u = $('#pU').value, wd = $('#pD2').value - 1, keep = Number($('#pS').value) || (x && x.unit === u ? x.start : 0), t0 = new Date(d.today + 'T00:00:00Z');
        const f = (dt, o) => dt.toLocaleDateString('en-GB', Object.assign({ timeZone: 'UTC' }, o)), list = [];
        const y = t0.getUTCFullYear(), m0 = t0.getUTCMonth();
        for (let i = 0; i < 13; i++) {
          if (u === 'week') { const q = new Date(Date.UTC(y, m0, t0.getUTCDate() + (wd - t0.getUTCDay() + 7) % 7 + 7 * i));
            list.push([Number(q.toISOString().slice(0, 10).replace(/-/g, '')), f(q, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })]); continue; }
          const m1 = new Date(Date.UTC(y, m0 + i, 1)), ds = [...wks].sort().map(k => new Date(Date.UTC(y, m0 + i, 1 + (wd - m1.getUTCDay() + 7) % 7 + 7 * (k - 1))));
          if (ds[0] >= t0) list.push([m1.getUTCFullYear() * 100 + m1.getUTCMonth() + 1, f(m1, { month: 'long', year: 'numeric' }) + ' (' + f(ds[0], { weekday: 'short' }) + ' ' + ds.map(q => f(q, { day: 'numeric', month: 'short' })).join(', ') + ')']);
        }
        if (x && x.unit === u && keep === x.start && !list.some(o => o[0] === keep) && (u === 'month' || wd === x.weekday - 1)) {      // an old template: its first date has passed
          const s = String(keep), q = new Date(Date.UTC(+s.slice(0, 4), s.slice(4, 6) - 1, +s.slice(6) || 1));
          list.unshift([keep, f(q, u === 'week' ? { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' } : { month: 'long', year: 'numeric' })]);
        }
        $('#pNbox').hidden = u === 'week';
        $('#pSl').textContent = u === 'week' ? 'First date' : 'First month';
        $('#pS').innerHTML = list.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('');
        if (list.some(o => o[0] === keep)) $('#pS').value = keep;       // changing the week / weekday keeps the chosen month
      };
      starts(); evHint(); $('#pE').oninput = evHint; $('#pU').onchange = $('#pD2').onchange = () => { starts(); evHint(); };
      box.querySelectorAll('[data-wk]').forEach(b => b.onclick = () => { const k = Number(b.dataset.wk);
        if (wks.has(k)) { if (wks.size === 1) return toast('Choose at least one week.'); wks.delete(k); } else wks.add(k);
        starts(); evHint(); });
      // nobody / one person / take turns (the members in order; the first one gets the next task, then goes last)
      let mode = x && (x.turns || []).length ? (x.random ? 'random' : 'turns') : x && x.assignTo ? 'one' : 'none', turns = x ? (x.turns || []).map(o => o.login) : [];
      const nameOf = l => (r.members.find(o => o.login === l) || { label: l }).label;
      const drawAssign = () => {
        box.querySelectorAll('[data-am]').forEach(b => b.classList.toggle('on', b.dataset.am === mode));
        $('#pW').hidden = mode !== 'one'; $('#pTurn').hidden = mode !== 'turns' && mode !== 'random';
        const rest = r.members.filter(o => !turns.includes(o.login)), team = (d.team || []).filter(l => !turns.includes(l));
        const rnd = mode === 'random';
        $('#pTurn').innerHTML = `${turns.map((l, i) => `<div class="turnrow"><span class="turnno">${rnd ? '🎲' : i + 1}</span><span style="flex:1">${esc(nameOf(l))}${i || rnd ? '' : ' <span class="chip ok">next</span>'}</span>
            ${rnd ? '' : `<button type="button" class="linkbtn" data-tup="${i}" ${i ? '' : 'disabled'} aria-label="Move up">⬆️</button>`}<button type="button" class="linkbtn" data-tdel="${i}" aria-label="Remove">✕</button></div>`).join('')}
          ${rest.length ? `<select id="pTadd" aria-label="Add a member" style="margin-top:8px"><option value="">➕ Add a member…</option>${rest.map(o => `<option value="${esc(o.login)}">${esc(o.label)}</option>`).join('')}</select>` : ''}
          ${team.length ? `<button type="button" class="btn small secondary" id="pTall" style="margin-top:8px">➕ Add all Association and committee members (${team.length})</button>` : ''}
          <div class="hint">${rnd ? 'The app picks by chance when the task is made (one member, or two for a 2-person task) and tells them by popup and WhatsApp. It picks from the half of the members who had the fewest tasks in the last 12 months, and of those the ones whose last task was longest ago. Anyone who had a task in the last 30 days comes last, and never the same person twice in a row for this template. Someone who cannot do it passes it on, and the app picks another.'
            : 'Each new task goes to the next member, who gets a popup and a WhatsApp. Someone who cannot do it passes it on and gets the turn after that.'}</div>`;
        $('#pTurn').querySelectorAll('[data-tup]').forEach(b => b.onclick = () => { const i = Number(b.dataset.tup); [turns[i - 1], turns[i]] = [turns[i], turns[i - 1]]; drawAssign(); });
        $('#pTurn').querySelectorAll('[data-tdel]').forEach(b => b.onclick = () => { turns.splice(Number(b.dataset.tdel), 1); drawAssign(); });
        if ($('#pTadd')) $('#pTadd').onchange = e => { if (e.target.value) { turns.push(e.target.value); drawAssign(); } };
        if ($('#pTall')) $('#pTall').onclick = () => { turns = turns.concat(team); drawAssign(); };
      };
      box.querySelectorAll('[data-am]').forEach(b => b.onclick = () => { mode = b.dataset.am; drawAssign(); drawPpl(); });
      drawAssign();
      let ppl = x && x.people === 2 ? 2 : 1;                              // big jobs (garden, grass): two people each time
      const drawPpl = () => { box.querySelectorAll('[data-pn]').forEach(b => b.classList.toggle('on', Number(b.dataset.pn) === ppl));
        $('#pNh').textContent = ppl === 1 ? '' : mode === 'turns' || mode === 'random' ? 'Two members get each task, ' + (mode === 'random' ? 'picked' : 'in turn') + ' the same way. It counts as a turn for both.'
          : mode === 'one' ? 'The person above gets it; a second one can volunteer or be added on the task.' : 'Two people can take it: the second one volunteers or is added on the task.'; };
      box.querySelectorAll('[data-pn]').forEach(b => b.onclick = () => { ppl = Number(b.dataset.pn); drawPpl(); }); drawPpl();
      $('#pBack').onclick = load;
      if ($('#pNow')) {                                                   // one task now, outside the schedule
        $('#pNow').onclick = () => { $('#pNowBox').hidden = !$('#pNowBox').hidden; if (!$('#pNowBox').hidden) $('#pNowD').focus(); };
        $('#pNowGo').onclick = async () => {
          const b = $('#pNowGo'), due = $('#pNowD').value; $('#pErr').textContent = '';
          if (!due) { toast('Choose the target date.'); return; }
          b.disabled = true;
          try { const res = await api('buildingTemplateTask', { tower: r.tower, id: x.id, due });
                made = true; toast('Task created ✅' + (res.assigned ? ' - ' + res.assigned + ' told' : ' - nobody assigned yet')); load(); }
          catch (e) { toast(e.message); b.disabled = false; }
        };
      }
      $('#pSave').onclick = async () => {
        const b = $('#pSave'); $('#pErr').textContent = '';
        if (mode === 'one' && !$('#pW').value) { $('#pErr').textContent = 'Choose the person.'; return; }
        if ((mode === 'turns' || mode === 'random') && turns.length < 2) { $('#pErr').textContent = 'Choose at least two members.'; return; }
        b.disabled = true;
        try {
          const res = await api('buildingTemplateSave', { tower: r.tower, id: x ? x.id : '', title: $('#pT').value, details: $('#pD').value, every: Number($('#pE').value), unit: $('#pU').value, weeks: [...wks], weekday: Number($('#pD2').value),
            start: Number($('#pS').value), assetId: $('#pA').value, contactId: $('#pC').value, assignTo: mode === 'one' ? $('#pW').value : '', turns: mode === 'turns' || mode === 'random' ? turns : [], random: mode === 'random', people: ppl, active: !($('#pP') && $('#pP').checked), waMsg: $('#pM').value, needs: $('#pN').value,
            expPayTo: $('#pXp').value, expAmount: $('#pXp').value ? $('#pXa').value : '', daysBefore: $('#pDb').value });
          if (res.created) made = true;
          toast(res.created ? 'Saved ✅ - the first task is made now' : 'Template saved ✅'); load();
        } catch (e) { $('#pErr').textContent = e.message; b.disabled = false; }
      };
    };
    load();
  }

  // 👥 Team activity (popup; Association of the tower + admins): who takes tasks. Never on Home, never in a WhatsApp group
  const TEAM_STATE = { active: '<span class="chip ok">✅ Active</span>', doing: '<span class="chip ok">🔵 Has a task</span>', late: '<span class="chip bad">🚩 Late</span>',
    helps: '', none: '<span class="chip warn">🙋 No task yet</span>' };
  async function showTeam(r) {
    const m = document.createElement('div');
    m.className = 'modal';
    m.innerHTML = '<div class="sheet" role="dialog" aria-label="Team activity"><div class="card muted">Loading…</div></div>';
    document.body.appendChild(m);
    const box = m.firstChild, open = r.tasks.filter(t => (t.status === 'open' || t.status === 'doing') && !t.assigned);
    let months = 6, given = false;
    const close = () => { m.remove(); if (given) show('building'); };
    const load = async () => {
      let d;
      try { d = await api('buildingActivity', { tower: r.tower, months }); }
      catch (e) { box.innerHTML = `<div class="err">${esc(e.message)}</div><button class="btn secondary" data-x>Close</button>`; box.querySelector('[data-x]').onclick = close; return; }
      box.innerHTML = `<div class="row"><h2 style="margin:0">👥 Team activity · ${towerName(r.tower)}</h2><button class="linkbtn" data-x aria-label="Close" style="font-size:24px">✕</button></div>
        <div class="filters" style="margin:10px 0">${[3, 6, 12].map(n => `<button class="chip ${n === months ? 'on' : ''}" data-mon="${n}">${n} months</button>`).join('')}</div>
        ${d.since ? `<div class="hint">Tasks are in the app only since ${esc(d.since)}, so this is not a full ${months} months yet.</div>` : ''}
        ${d.members.map(x => `<div class="item" style="padding:10px 0"><div class="row"><b>${esc(x.label)}</b>${TEAM_STATE[x.state]}</div>
          <div class="muted" style="font-size:14px">${esc(x.role)} · Taken ${x.taken} · Done ${x.done} · Late ${x.late}${x.passed ? ' · Passed on ' + x.passed : ''} · 💬 ${x.helped}<br>Last activity: ${x.last ? esc(x.last) : 'none in ' + months + ' months'}</div>
          ${['none', 'helps'].includes(x.state) && open.length ? `<select data-give="${esc(x.login)}" aria-label="Give a task to ${esc(x.label)}" style="margin-top:6px"><option value="">📋 Give a task…</option>${open.map(t => `<option value="${esc(t.id)}">${esc(t.title)}${t.dueDay ? ' · ' + esc(t.dueDay) : ''}</option>`).join('')}</select>` : ''}</div>`).join('')
          || '<div class="muted">No Association or committee members in this tower yet.</div>'}
        <p class="hint">💬 = comments, log entries and tasks added. Work done without the app does not show here. Only the Association and admins see this page.</p>`;
      box.querySelector('[data-x]').onclick = close;
      box.querySelectorAll('[data-mon]').forEach(b => b.onclick = () => { months = Number(b.dataset.mon); load(); });
      box.querySelectorAll('[data-give]').forEach(s => s.onchange = async () => {
        if (!s.value) return;
        const t = open.find(o => o.id === s.value);
        if (!confirm('Give "' + t.title + '" to ' + d.members.find(x => x.login === s.dataset.give).label + '? They get a popup.')) { s.value = ''; return; }
        s.disabled = true;
        try { await api('buildingTaskAction', { id: t.id, op: 'assign', login: s.dataset.give }); given = true; open.splice(open.indexOf(t), 1); toast('Assigned ✅ - they get a popup'); load(); }
        catch (e) { toast(e.message); s.disabled = false; }
      });
    };
    load();
  }

  function showTaskDone(r, t) {
    const linked = r.assets.some(a => a.id === t.assetId), item = linked ? t.assetId : guessItem(r.assets, t.title);
    const kind = ([['cleaning', /clean|wash|sweep/i], ['diesel', /diesel/i], ['battery', /batter/i], ['inspection', /inspect|check|test/i], ['service', /servic|\bamc\b|mainten|oil change/i]]
      .find(k => k[1].test(t.title)) || ['repair'])[0];                    // = server bldLogKind
    view.innerHTML = `<h1>✅ Mark done</h1><div class="card"><b>${esc(t.title)}</b>
      <label for="dN">What was done (optional)</label><textarea id="dN" maxlength="500" placeholder="e.g. 50 L diesel bought, ₹ 4,600 - bill given to the treasurer"></textarea>
      <label for="dA">📓 Goes into the log of</label><select id="dA" ${linked ? 'disabled' : ''}>${linked ? '' : '<option value="">– no item</option>'}${r.assets.map(a =>
        `<option value="${esc(a.id)}" ${a.id === item ? 'selected' : ''}>${esc(a.icon)} ${esc(a.name)}</option>`).join('')}</select>
      ${t.canClaim ? `<label for="dM">💰 Amount spent (optional)</label><input id="dM" inputmode="decimal" placeholder="₹ - if you paid, the expense form opens next">` : ''}
      <div id="dKbox"><label for="dK">As</label><select id="dK">${[['service', '🔧 Service'], ['repair', '🛠️ Repair'], ['cleaning', '🧽 Cleaning'], ['inspection', '🔍 Inspection'], ['diesel', '⛽ Diesel'], ['battery', '🔋 Battery change'], ['note', '📝 Note']]
        .map(([v, l]) => `<option value="${v}" ${v === kind ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      ${(r.store || []).length ? `<div id="dStore"></div>` : ''}
      <div class="err" id="dErr"></div>
      <div class="actions"><button class="btn" id="dSave">✅ Done</button><button class="btn secondary" id="dBack">Cancel</button></div></div>`;
    // 🗃️ store room things used for it: the items linked to the task's item first, the rest folded (managers only - r.store)
    const used = {};
    const storeBox = () => {
      const el = $('#dStore'); if (!el) return;
      const rel = r.store.filter(i => i.assetId && i.assetId === $('#dA').value), rest = r.store.filter(i => !rel.includes(i));
      const inp = i => `<div class="row" style="gap:6px;margin-top:4px"><span style="flex:1">${esc(i.icon)} ${esc(i.name)} <span class="muted" style="font-size:12px">(${i.qty} in stock)</span></span>
        <input type="number" min="0" max="${i.qty}" data-su="${esc(i.id)}" value="${used[i.id] || ''}" placeholder="0" style="width:70px"></div>`;
      el.innerHTML = `<label>🗃️ Used from the store room</label>${rel.map(inp).join('')}
        ${rest.length ? `<details ${rel.length ? '' : 'open'} style="margin-top:4px"><summary class="muted">${rel.length ? 'Other things' : 'Choose what was used (optional)'}</summary>${rest.map(inp).join('')}</details>` : ''}`;
      el.querySelectorAll('[data-su]').forEach(x => x.oninput = () => { used[x.dataset.su] = x.value; });
    };
    const kbox = () => { $('#dKbox').hidden = !$('#dA').value; storeBox(); };
    kbox(); $('#dA').onchange = kbox;
    $('#dBack').onclick = () => show('building');
    $('#dSave').onclick = async () => {
      const b = $('#dSave'); b.disabled = true;
      const a = r.assets.find(o => o.id === $('#dA').value);
      const amt = $('#dM') ? Number(String($('#dM').value).replace(/[₹,\s]/g, '')) : 0;
      if ($('#dM') && $('#dM').value.trim() && !(amt > 0)) { $('#dErr').textContent = 'Check the amount, or leave it empty.'; b.disabled = false; return; }
      const storeUse = Object.entries(used).map(([id, n]) => ({ id, n: Math.round(Number(n) || 0) })).filter(u => u.n > 0);
      const over = storeUse.find(u => { const i = r.store.find(o => o.id === u.id); return i && u.n > i.qty; });
      if (over) { $('#dErr').textContent = 'More than in stock: ' + r.store.find(o => o.id === over.id).name; b.disabled = false; return; }
      try { const res = await api('buildingTaskAction', { id: t.id, op: 'done', note: $('#dN').value, logAsset: a ? a.id : '', logKind: a ? $('#dK').value : '', storeUse });
        toast((a ? 'Done ✅ - added to the log of ' + a.name : 'Marked done ✅') +
              (res && res.expense ? ' · 🧾 Expense ' + rupees(res.expense.amount) + ' for ' + res.expense.payTo + ' sent for approval' : ''));
        if (amt > 0) return claimTask(r, t, amt, $('#dN').value);
        show('building');
      } catch (e) { $('#dErr').textContent = e.message; b.disabled = false; }
    };
  }

  // a task's expense (2026-12-22): the normal Add expense form, filled in, with the task's photos offered as the receipt
  function claimTask(r, t, amount, note) {
    // newest first, but a photo whose comment says bill / receipt / invoice comes first: it is the receipt, not a design or a picture of the work
    const isBill = c => /bill|receipt|invoice|రశీదు|బిల్లు|रसीद|बिल/i.test(c.text);
    const photos = t.comments.filter(c => c.photo).reverse().sort((a, b) => isBill(b) - isBill(a)).map((c, i) => ({ id: c.id,
      label: '📎 ' + (c.text ? '“' + c.text.slice(0, 40) + (c.text.length > 40 ? '…' : '') + '”' : 'Photo ' + (i + 1)) + ' · ' + (c.by ? c.by.login : '') + ' · ' + c.when }));
    showAddExpense(r.tower, null, { iso: isoToday(), amount: amount || '', description: String(t.title).slice(0, 150), note: String(note || '').slice(0, 200),
                                    taskId: t.id, taskTitle: t.title, photos });
  }

  // ---- Building: 🗃️ Store room (2026-12-26) - counts of bulbs, brooms, chairs…; managers change them, all see them
  const STORE_SUGGEST = [['💡', 'Corridor bulb', /corridor/i], ['🧹', 'Broom', null], ['🧽', 'Mop', null], ['🧴', 'Phenyl / floor cleaner', null],
    ['🗑️', 'Garbage bags', null], ['🪑', 'Chairs', null], ['🪵', 'Tables', null], ['🔦', 'Torch / emergency light', null], ['⛽', 'Diesel level - Generator', /generator/i, 'meter']];
  // one-line bar: boxes (one per item up to 'full at', colour by level), a meter (red | yellow | green band), or just the number
  // colour by the box's place on the bar (user 2026-12-26): first 20 % red, next 20 % yellow, next 40 % green, last 20 % blue
  const storeBand = (k, max) => { const f = (k + 1) / max; return f <= 0.2 ? 'bad' : f <= 0.4 ? 'warn' : f <= 0.8 ? 'ok' : 'full'; };
  // ⛽ meter like the generator's own fuel gauge (user photo 2026-12-26): dark bezel, E red | yellow | green F, blue needle (user: not mixed with the bands)
  function storeGauge(pct) {
    const x = 9 + pct * 0.82;
    return `<svg class="stbar stgauge" viewBox="0 0 100 30" preserveAspectRatio="none" role="img" aria-label="${Math.round(pct)}% full">
      <rect x="0.5" y="0.5" width="99" height="29" rx="7" fill="#374151"/><rect x="3" y="3" width="94" height="24" rx="5" fill="#f8fafc"/>
      <rect x="9" y="6" width="13" height="6" fill="#dc2626"/><rect x="25" y="6" width="22" height="6" fill="#f59e0b"/><rect x="52" y="6" width="39" height="6" fill="#16a34a"/>
      <line x1="9" y1="18" x2="91" y2="18" stroke="#9ca3af" stroke-width="0.8"/>
      ${[0, 1, 2, 3, 4, 5, 6, 7, 8].map(k => `<line x1="${9 + k * 10.25}" y1="${k % 4 ? 16.5 : 15}" x2="${9 + k * 10.25}" y2="18" stroke="#9ca3af" stroke-width="0.8"/>`).join('')}
      <text x="5" y="25" font-size="6" fill="#6b7280" font-weight="700">E</text><text x="91" y="25" font-size="6" fill="#6b7280" font-weight="700">F</text>
      <line x1="${x}" y1="5" x2="${x}" y2="24" stroke="#1d4ed8" stroke-width="2.6" stroke-linecap="round"/>
      <rect x="3" y="3" width="94" height="9" rx="5" fill="#ffffff" opacity="0.25"/></svg>`;
  }
  function storeBar(i, manage) {
    const n = `<span class="stnum ${i.low ? 'bad' : ''}">${i.style === 'count' ? i.qty : `${i.qty}<small>/${i.max}</small>`}</span>`;
    if (i.style === 'count') return `<span class="stbar"></span>${manage ? `<button class="stbtn" data-step="-1" aria-label="One less">−</button><button class="stbtn" data-step="1" aria-label="One more">+</button>` : ''}${n}`;
    const pct = Math.max(0, Math.min(100, i.qty / i.max * 100));
    const bar = i.style === 'meter' ? storeGauge(pct) : i.max > 20
      ? `<span class="stbar stmeter"><span class="stempty" style="width:${100 - pct}%"></span></span>`
      : `<span class="stbar stboxes">${Array.from({ length: i.max }, (_, k) => `<span class="${k < i.qty ? storeBand(k, i.max) : ''}"></span>`).join('')}</span>`;
    return manage ? `<button class="stbtn" data-step="-1" aria-label="One less">−</button>${bar}<button class="stbtn" data-step="1" aria-label="One more">+</button>${n}` : bar + n;
  }
  // − / + : the bar changes at once, the save runs behind it (one at a time); Undo for a wrong tap
  let storeQ = Promise.resolve();
  function storeStep(r, i, el, d, undo) {
    if (d < 0 && i.qty <= 0) return toast('None left');
    i.qty += d; i.low = !!(i.alert && i.qty <= i.alert);
    const nw = new Date(), mo = nw.toLocaleString('en-GB', { month: 'short' });
    i.updated = String(nw.getDate()).padStart(2, '0') + ' ' + mo + ' ' + nw.getFullYear() + ', ' + nw.toTimeString().slice(0, 5);
    i.updatedBy = me.name || me.loginId || '';
    const up = el.querySelector('[data-supd]'); if (up) up.textContent = storeUpd(i);
    const line = el.querySelector('.stline'), nm = line.querySelector('[data-sname]').outerHTML;
    line.innerHTML = nm + storeBar(i, true);
    line.querySelector('[data-sname]').onclick = () => showStoreForm(r, i);
    line.querySelectorAll('[data-step]').forEach(b => b.onclick = e => { e.stopPropagation(); storeStep(r, i, el, Number(b.dataset.step)); });
    storeQ = storeQ.then(() => api('buildingStoreMove', { id: i.id, op: d < 0 ? 'use' : 'add', n: 1, note: undo ? 'undo' : '' }))
      .catch(e => { toast(e.message); show('building'); });
    if (undo) return toast(i.name + ': ' + i.qty + ' (undone)');
    const t = $('#toast');
    t.innerHTML = `${esc(i.name)}: <b>${i.qty}</b> ${d < 0 ? '(one used)' : '(one added)'} <button class="linkbtn" id="stUndo" style="color:#fff;text-decoration:underline;margin-left:8px">Undo</button>`;
    t.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(() => { t.hidden = true; }, 5000);
    $('#stUndo').onclick = () => { t.hidden = true; storeStep(r, i, el, -d, true); };
  }
  const storeUpd = i => (i.updated || '') + (i.updatedBy ? (i.updated ? ' · ' : '') + 'by ' + i.updatedBy : '');
  let storeSort = false;                                                    // ↕️ Reorder mode: ▲ ▼ in place of − / +
  async function renderBuildingStore(tower) {
    const r = await api('buildingStore', { tower });
    if (!r.canManage) storeSort = false;
    const low = r.items.filter(i => i.low);
    // one line per item; the note (Edit) shows small under it. Tap the name: Edit (managers)
    const card = i => `<div class="item" data-st="${esc(i.id)}">
        <div class="stline"><span class="stname" data-sname>${esc(i.icon)} ${esc(i.name)}${i.both ? ' <span class="chip" style="font-size:11px;padding:1px 6px">🏢 Both</span>' : ''}</span>${storeSort
          ? `<span class="stbar"></span><button class="stbtn" data-mv="-1" aria-label="Move up">▲</button><button class="stbtn" data-mv="1" aria-label="Move down">▼</button>`
          : storeBar(i, r.canManage)}</div>
        <div class="muted" style="font-size:12px;margin-top:2px">${i.notes ? esc(i.notes) + ' · ' : ''}<span data-supd>${esc(storeUpd(i))}</span></div></div>`;
    view.innerHTML = bldTop(tower) + `
      ${r.canManage ? `<div class="row" style="gap:8px;margin-bottom:12px">${storeSort ? '<span class="muted">Move items with ▲ ▼, then tap Done.</span><button class="btn small" id="stSort">✅ Done</button>'
        : `<button class="btn add-btn" id="stAdd" style="margin:0;flex:1">➕ Add an item</button>${r.items.length > 1 ? '<button class="btn small secondary" id="stSort">↕️ Reorder</button>' : ''}`}</div>` : ''}
      ${low.length ? `<div class="card" style="border-left:4px solid var(--bad)"><b>⚠️ Running low</b><div style="margin-top:4px">${low.map(i => `${esc(i.icon)} ${esc(i.name)}: <b>${i.qty}</b>`).join(' · ')}</div></div>` : ''}
      ${r.items.length ? `<div class="card list">${r.items.map(card).join('')}</div>` :
        `<div class="card muted">Nothing in the store room list yet.${r.canManage ? ' Add corridor bulbs, brooms, chairs… with how many there are.' : ''}</div>`}
      <p class="hint">${r.canManage ? 'Tap − when one is used, + when one is added. Tap a name to edit it or add a note. When a count falls to its alert level, the committee gets a popup and a WhatsApp.' : 'What the building has in the store room. The committee keeps the counts up to date.'}</p>`;
    bindBldTop();
    if ($('#stAdd')) $('#stAdd').onclick = () => showStoreForm(r, null);
    if ($('#stSort')) $('#stSort').onclick = async () => {
      if (!storeSort) { storeSort = true; return show('building'); }
      const b = $('#stSort'); b.disabled = true;
      const ids = [...view.querySelectorAll('[data-st]')].map(el => el.dataset.st);
      try { if (ids.join() !== r.items.map(i => i.id).join()) await api('buildingStoreOrder', { tower: r.tower, ids }); storeSort = false; toast('Order saved ✅'); show('building'); }
      catch (e) { toast(e.message); b.disabled = false; }
    };
    view.querySelectorAll('[data-mv]').forEach(b => b.onclick = e => {   // moves the line on screen; Done saves the order
      e.stopPropagation();
      const el = b.closest('[data-st]'), to = Number(b.dataset.mv) < 0 ? el.previousElementSibling : el.nextElementSibling;
      if (to) { if (Number(b.dataset.mv) < 0) el.parentNode.insertBefore(el, to); else el.parentNode.insertBefore(to, el); }
    });
    view.querySelectorAll('[data-st]').forEach(el => {
      const i = r.items.find(x => x.id === el.dataset.st);
      if (r.canManage && !storeSort) el.querySelector('[data-sname]').onclick = () => showStoreForm(r, i);
      el.querySelectorAll('[data-step]').forEach(b => b.onclick = e => { e.stopPropagation(); storeStep(r, i, el, Number(b.dataset.step)); });
    });
  }
  function showStoreForm(r, i) {
    const have = r.items.map(x => x.name.toLowerCase()), sugg = i ? [] : STORE_SUGGEST.filter(s => !have.includes(s[1].toLowerCase()));
    view.innerHTML = `<h1>${i ? 'Edit item' : '➕ Add to the store room'} · ${towerName(r.tower)}</h1><div class="card">
      ${sugg.length ? `<div class="filters" style="margin:0 0 6px">${sugg.map((s, k) => `<button type="button" class="chip" data-sg="${k}">${s[0]} ${esc(s[1])}</button>`).join('')}</div>` : ''}
      <div class="row" style="gap:6px"><div style="width:70px"><label for="oI">Icon</label><input id="oI" maxlength="4" value="${esc(i ? i.icon : '📦')}"></div>
        <div style="flex:1"><label for="oN">Item</label><input id="oN" maxlength="60" value="${esc(i ? i.name : '')}" placeholder="e.g. Corridor bulb"></div></div>
      <label style="display:flex;justify-content:flex-start;align-items:center;gap:8px;margin-top:8px;cursor:pointer"><input type="checkbox" id="oB" style="width:auto;margin:0" ${i && i.both ? 'checked' : ''}>🏢 Both towers</label>
      ${i ? '' : `<label for="oQ">How many are there now</label><input id="oQ" type="number" min="0" value="0">`}
      <label>Show as</label><div class="filters" id="oS" style="margin:0">${[['boxes', '🔲 Boxes'], ['meter', '⛽ Meter'], ['count', '🔢 Just the number']].map(([k, l]) =>
        `<button type="button" class="chip ${(i ? i.style : 'boxes') === k ? 'on' : ''}" data-sty="${k}">${l}</button>`).join('')}</div>
      <div id="oMaxBox"><label for="oM">Full at (the end of the bar)</label><input id="oM" type="number" min="1" max="9999" value="${i ? i.max : 10}"></div>
      <label for="oL">⚠️ Alert when only this many are left (optional)</label><input id="oL" type="number" min="0" value="${i && i.alert != null ? i.alert : ''}" placeholder="empty = no alert (e.g. chairs, tables)">
      <label for="oA">Related to (optional - its tasks ask how many were used)</label><select id="oA"><option value="">–</option>${r.assets.map(a =>
        `<option value="${esc(a.id)}" ${i && i.assetId === a.id ? 'selected' : ''}>${esc(a.icon)} ${esc(a.name)}</option>`).join('')}</select>
      <label for="oT">Notes (optional)</label><input id="oT" maxlength="300" value="${esc(i ? i.notes : '')}" placeholder="e.g. 9W LED, B22 cap · kept in the meter room · 5 more ordered">
      <div class="err" id="oErr"></div>
      <div class="actions"><button class="btn" id="oSave">${i ? 'Save' : 'Add'}</button><button class="btn secondary" id="oBack">Cancel</button>${i ? '<button class="btn secondary" id="oRm">🗑️ Remove</button>' : ''}</div></div>`;
    if ($('#oRm')) $('#oRm').onclick = async () => {
      if (!confirm('Remove ' + i.name + ' from the store room list?')) return;
      try { await api('buildingStoreMove', { id: i.id, op: 'remove' }); toast('Removed'); show('building'); } catch (e) { toast(e.message); } };
    view.querySelectorAll('[data-sg]').forEach(b => b.onclick = () => {
      const s = sugg[Number(b.dataset.sg)];
      $('#oI').value = s[0]; $('#oN').value = s[1];
      if (/chair|table/i.test(s[1])) sty = 'count'; else if (s[3]) sty = s[3]; styShow();
      if (s[2]) { const a = r.assets.find(x => s[2].test(x.name)); if (a) $('#oA').value = a.id; }
    });
    let sty = i ? i.style : 'boxes';
    const styShow = () => { view.querySelectorAll('[data-sty]').forEach(x => x.classList.toggle('on', x.dataset.sty === sty)); $('#oMaxBox').hidden = sty === 'count'; };
    view.querySelectorAll('[data-sty]').forEach(x => x.onclick = () => { sty = x.dataset.sty; styShow(); });
    styShow();
    $('#oBack').onclick = () => show('building');
    $('#oSave').onclick = async () => {
      const b = $('#oSave'); b.disabled = true;
      try { const x = await api('buildingStoreSave', { id: i ? i.id : '', tower: r.tower, icon: $('#oI').value, name: $('#oN').value,
                                                     qty: $('#oQ') ? $('#oQ').value : '', alert: $('#oL').value, assetId: $('#oA').value, notes: $('#oT').value,
                                                     style: sty, max: sty === 'count' ? 10 : $('#oM').value, both: $('#oB').checked });
        toast(i ? 'Saved ✅' : 'Added ✅'); show('building');
      } catch (e) { $('#oErr').textContent = e.message; b.disabled = false; }
    };
  }

  // ---- Building step 3: Services (one directory for both towers) + reviews
  let svcCat = '', svcQ = '', svcOpen = '';
  const starsTxt = n => '★★★★★'.slice(0, Math.round(n)) + '☆☆☆☆☆'.slice(0, 5 - Math.round(n));
  const starPick = (id, val) => `<div class="stars" data-stars="${id}" data-val="${val || 0}">${[1, 2, 3, 4, 5].map(i =>
    `<button type="button" data-s="${i}" class="${i <= (val || 0) ? 'on' : ''}">★</button>`).join('')}</div>`;
  function bindStars(root) {
    root.querySelectorAll('[data-stars]').forEach(w => w.querySelectorAll('[data-s]').forEach(b => b.onclick = e => {
      e.stopPropagation(); w.dataset.val = b.dataset.s;
      w.querySelectorAll('[data-s]').forEach(o => o.classList.toggle('on', Number(o.dataset.s) <= Number(b.dataset.s))); }));
  }

  async function renderBuildingServices(tower) {
    const r = await api('buildingServices', {});
    const q = svcQ.trim().toLowerCase();
    const counts = {}; r.services.forEach(s => { counts[s.cat] = (counts[s.cat] || 0) + 1; });
    const list = r.services.filter(s => (!svcCat || s.cat === svcCat) &&
        (!q || [s.name, s.catLabel, s.area, s.notes, s.phone].concat(s.reviews.map(v => v.text)).join(' ').toLowerCase().includes(q)))
      .sort((a, b) => (b.avg * Math.min(b.count, 3)) - (a.avg * Math.min(a.count, 3)) || b.count - a.count || a.name.localeCompare(b.name));
    const chips = `<button class="chip ${!svcCat ? 'on' : ''}" data-scat="">All (${r.services.length})</button>` +
      Object.entries(r.categories).filter(([k]) => counts[k]).map(([k, l]) => `<button class="chip ${svcCat === k ? 'on' : ''}" data-scat="${k}">${esc(l)} (${counts[k]})</button>`).join('');
    const card = s => {
      const open = svcOpen === s.id;
      return `<div class="item svc${open ? ' open' : ''}" data-svc="${esc(s.id)}">
        <div class="shead"><div class="row"><b>${esc(s.name)}</b><span class="bcaret">${open ? '▴' : '▾'}</span></div>
          <div class="muted" style="font-size:13px">${esc(s.catLabel)}${s.area ? ' · 📍 ' + esc(s.area) : ''}</div>
          <div style="font-size:14px;margin-top:2px">${s.count ? `<span class="gold">${starsTxt(s.avg)}</span> <b>${s.avg}</b> <span class="muted">(${s.count} ${s.count === 1 ? 'review' : 'reviews'})</span>` : '<span class="muted">No reviews yet</span>'}</div></div>
        <div class="row" style="gap:6px;margin-top:6px;justify-content:flex-start">
          <a class="btn small" href="tel:${esc(s.phone)}">📞 Call</a>
          <a class="btn small secondary" href="https://wa.me/91${esc(s.phone.slice(-10))}" target="_blank" rel="noopener">💬 WhatsApp</a>
          ${s.phone2 ? `<a class="btn small secondary" href="tel:${esc(s.phone2)}">📞 2nd no.</a>` : ''}
          <span class="muted" style="font-size:13px">${esc(s.phone)}</span></div>
        ${open ? `<div class="bbody">
          ${s.notes ? `<div style="white-space:pre-wrap;margin-bottom:6px">${esc(s.notes)}</div>` : ''}
          <div class="hint" style="margin:0 0 6px">Added by ${esc(s.addedBy ? s.addedBy.label : '')} · ${esc(s.added)}</div>
          <div class="myrev"><b>${s.mine ? 'Your review' : '⭐ Rate this service'}</b>${starPick('r_' + s.id, s.mine ? s.mine.stars : 0)}
            <input data-rtext maxlength="500" placeholder="How was the work? Price, on time, quality…" value="${esc(s.mine ? s.mine.text : '')}">
            <div class="actions" style="margin-top:6px"><button class="btn small" data-rsave>${s.mine ? 'Update review' : 'Post review'}</button></div></div>
          ${s.reviews.map(v => `<div class="tcomment"><span class="gold">${starsTxt(v.stars)}</span> <b>${esc(v.by ? v.by.label : '')}</b>
            <span class="muted" style="font-size:12px">${esc(v.when)}</span>${v.canDelete ? `<button class="linkbtn" data-rdel="${esc(v.id)}" title="Delete">✕</button>` : ''}
            ${v.text ? `<div style="white-space:pre-wrap">${esc(v.text)}</div>` : ''}</div>`).join('')}
          ${s.canEdit ? `<div class="actions" style="margin-top:8px"><button class="btn small secondary" data-sedit>✏️ Edit</button><button class="btn small secondary" data-srm>🗑️ Remove</button></div>` : ''}
        </div>` : ''}</div>`;
    };
    view.innerHTML = bldTop(tower) + `
      <button class="btn add-btn" id="sAdd">➕ Add a service person</button>
      <input id="sQ" placeholder="🔍 Search (name, area, 'leak', 'AC'…)" value="${esc(svcQ)}" style="margin:10px 0 8px">
      <div class="filters">${chips}</div>
      ${list.length ? `<div class="card list">${list.map(card).join('')}</div>` :
        `<div class="card muted">${r.services.length ? 'Nobody matches.' : 'No service people yet. Add a plumber, electrician or anyone you trust - with a review - to help your neighbours.'}</div>`}
      <p class="hint">One list for both towers. Anyone can add a person and leave one review per person (you can change it later). Best rated first. Tap a name for details and reviews.</p>`;
    bindBldTop();
    view.querySelectorAll('[data-scat]').forEach(b => b.onclick = () => { svcCat = b.dataset.scat; show('building'); });
    $('#sAdd').onclick = () => showServiceForm(r, null);
    let qt = null;
    $('#sQ').oninput = e => { clearTimeout(qt); qt = setTimeout(() => { svcQ = e.target.value; const pos = e.target.selectionStart;
      show('building').then(() => { const i = $('#sQ'); if (i) { i.focus(); i.setSelectionRange(pos, pos); } }); }, 400); };
    const byId = {}; r.services.forEach(s => { byId[s.id] = s; });
    bindStars(view);
    view.querySelectorAll('[data-svc]').forEach(el => {
      const s = byId[el.dataset.svc];
      el.querySelector('.shead').onclick = () => { svcOpen = svcOpen === s.id ? '' : s.id; show('building'); };
      const save = el.querySelector('[data-rsave]');
      if (save) save.onclick = async () => {
        const stars = Number(el.querySelector('[data-stars]').dataset.val);
        if (!stars) return toast('Tap 1 to 5 stars');
        save.disabled = true;
        try { await api('buildingReview', { serviceId: s.id, stars, text: el.querySelector('[data-rtext]').value }); toast('Thanks for the review ⭐'); show('building'); }
        catch (e) { toast(e.message); save.disabled = false; }
      };
      el.querySelectorAll('[data-rdel]').forEach(b => b.onclick = async () => {
        if (!confirm('Delete this review?')) return;
        try { await api('buildingReview', { op: 'delete', id: b.dataset.rdel }); show('building'); } catch (e) { toast(e.message); } });
      if (el.querySelector('[data-sedit]')) el.querySelector('[data-sedit]').onclick = () => showServiceForm(r, s);
      if (el.querySelector('[data-srm]')) el.querySelector('[data-srm]').onclick = async () => {
        if (!confirm('Remove ' + s.name + ' from the list?')) return;
        try { await api('buildingServiceRemove', { id: s.id }); svcOpen = ''; toast('Removed'); show('building'); } catch (e) { toast(e.message); } };
    });
  }

  function showServiceForm(r, s) {
    view.innerHTML = `<h1>${s ? 'Edit service person' : 'Add a service person'}</h1><div class="card">
      <label for="vC">Service</label><select id="vC"><option value="">Choose…</option>${Object.entries(r.categories).map(([k, l]) =>
        `<option value="${k}" ${(s ? s.cat : svcCat) === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
      <label for="vN">Name</label><input id="vN" maxlength="60" value="${esc(s ? s.name : '')}" placeholder="e.g. Ramesh (Sri Sai Electricals)">
      <label for="vP">Phone</label><input id="vP" type="tel" inputmode="tel" maxlength="16" value="${esc(s ? s.phone : '')}" placeholder="10-digit mobile">
      <label for="vP2">2nd phone (optional)</label><input id="vP2" type="tel" inputmode="tel" maxlength="16" value="${esc(s ? s.phone2 : '')}">
      <label for="vA">Area (optional)</label><input id="vA" maxlength="60" value="${esc(s ? s.area : '')}" placeholder="e.g. Kukatpally">
      <label for="vT">Notes (optional)</label><textarea id="vT" maxlength="500" placeholder="Timings, charges, speaks Telugu/Hindi…">${esc(s ? s.notes : '')}</textarea>
      ${s ? '' : `<label>Your rating (optional)</label>${starPick('new', 0)}<input id="vR" maxlength="500" placeholder="Your experience (optional)">`}
      <div class="err" id="vErr"></div>
      <div class="actions"><button class="btn" id="vSave">${s ? 'Save changes' : 'Add'}</button><button class="btn secondary" id="vBack">Cancel</button></div></div>`;
    bindStars(view);
    $('#vBack').onclick = () => show('building');
    $('#vSave').onclick = async () => {
      const b = $('#vSave'); b.disabled = true; $('#vErr').textContent = '';
      try {
        const st = view.querySelector('[data-stars="new"]');
        const res = await api('buildingServiceSave', { id: s ? s.id : '', category: $('#vC').value, name: $('#vN').value, phone: $('#vP').value,
          phone2: $('#vP2').value, area: $('#vA').value, notes: $('#vT').value, stars: st ? Number(st.dataset.val) : 0, review: $('#vR') ? $('#vR').value : '' });
        svcOpen = res.id; svcQ = ''; toast(s ? 'Saved ✅' : 'Added ✅ - thank you!'); show('building');
      } catch (e) { $('#vErr').textContent = e.message; b.disabled = false; }
    };
  }

  async function renderBuilding() {
    const tower = expTower || me.tower;
    if (bldSec === 'tasks') return renderBuildingTasks(tower);
    if (bldSec === 'services') return renderBuildingServices(tower);
    if (bldSec === 'store' && !bldCanStore(tower)) bldSec = 'log';
    if (bldSec === 'store') return renderBuildingStore(tower);
    const r = await api('buildingLog', { tower });
    const entryHtml = (e, withAsset) => `<div class="item bentry">
        <div class="row"><b>${esc(e.kindLabel)}${withAsset ? ` · ${esc(e.icon)} ${esc(e.asset)}` : ''}</b>${e.cost ? `<span class="amt">${rupees(e.cost)}</span>` : ''}</div>
        <div class="muted" style="font-size:13px">${esc(e.when)}${e.litres ? ' · ' + e.litres + ' L' : ''}${e.doneBy ? ' · by ' + esc(e.doneBy) : ''}</div>
        ${e.notes ? `<div style="white-space:pre-wrap;margin-top:4px">${esc(e.notes)}</div>` : ''}
        <div class="row" style="margin-top:4px"><span class="hint" style="margin:0">Written by ${esc(e.byName || e.by)}${e.edited ? ' · edited' : ''}</span>
          ${e.canEdit ? `<span>${e.cost && me.canAddExpense ? `<button class="btn small secondary" data-bexp="${esc(e.id)}" title="Send as an expense for approval">🧾</button> ` : ''}<button class="btn small secondary" data-bedit="${esc(e.id)}">✏️</button> <button class="btn small secondary" data-bdel="${esc(e.id)}">🗑️</button></span>` : ''}</div>
      </div>`;
    const byMonth = (list, withAsset) => { let month = ''; return list.map(e =>
      (e.month !== month ? `<div class="bmonth">${esc(month = e.month)}</div>` : '') + entryHtml(e, withAsset)).join(''); };
    const known = {}; r.cards.forEach(c => { known[c.id] = 1; });
    const removed = r.entries.filter(e => !known[e.assetId]);
    const cardHtml = c => {
      const open = bldOpen.has(c.id), mine = r.entries.filter(e => e.assetId === c.id);
      return `<div class="item bcard${open ? ' on' : ''}" data-bcard="${esc(c.id)}">
        <div class="bhead"><div class="row"><b>${esc(c.icon)} ${esc(c.name)}</b><span class="row" style="gap:6px">${bStatus(c)}<span class="bcaret">${open ? '▴' : '▾'}</span></span></div>
        ${bLine(c.service, '🔧 Last service')}${bLine(c.diesel)}${bLine(c.battery)}${!c.service && c.repair ? bLine(c.repair) : ''}
        <div class="hint" style="margin:2px 0 0">${c.count ? `📓 ${c.count} ${c.count === 1 ? 'entry' : 'entries'}` : 'Nothing logged yet'}${c.interval ? ` · service every ${c.interval} days` : ''}</div></div>
        ${open ? `<div class="bbody">${r.canEdit ? `<button class="btn small" data-badd="${esc(c.id)}">➕ Add for ${esc(c.name)}</button>` : ''}
          ${mine.length ? byMonth(mine, false) : '<div class="muted" style="padding:8px 0">No entries yet.</div>'}</div>` : ''}</div>`;
    };
    const q = bldQ.trim().toLowerCase();
    const found = q ? r.entries.filter(e => [e.asset, e.kindLabel, e.notes, e.doneBy, e.byName, e.month].join(' ').toLowerCase().includes(q)) : [];
    const removedCard = removed.length ? `<div class="item bcard${bldOpen.has('_removed') ? ' on' : ''}" data-bcard="_removed">
        <div class="bhead"><div class="row"><b>🗂️ Removed items</b><span class="bcaret">${bldOpen.has('_removed') ? '▴' : '▾'}</span></div>
        <div class="hint" style="margin:2px 0 0">📓 ${removed.length} old entries</div></div>
        ${bldOpen.has('_removed') ? `<div class="bbody">${byMonth(removed, true)}</div>` : ''}</div>` : '';
    view.innerHTML = `${bldTop(r.tower)}
      <div class="row" style="gap:8px;margin:0 0 10px"><input id="bQ" placeholder="🔍 Search the log (e.g. diesel, battery, Ramesh)" value="${esc(bldQ)}" style="flex:1">
        ${q ? '<button class="btn small secondary" id="bClr">✕ Clear</button>' : ''}</div>
      ${q ? (found.length ? `<div class="hint">${found.length} found</div><div class="card list">${byMonth(found, true)}</div>` : '<div class="card muted">No entries match.</div>')
          : `<div class="card list">${r.cards.map(cardHtml).join('')}${removedCard}</div>
             ${r.canEdit ? '<button class="btn add-btn" id="bAdd">➕ Add log entry</button>' : ''}
             <button class="btn ${r.canEdit ? 'secondary' : 'add-btn'}" id="bReport" style="width:100%;margin-top:8px">⚠️ Report a problem</button>`}
      ${r.canAssets ? bldAssetEditor(r) : ''}
      <p class="hint">Tap an item to see its log. Everyone in the tower can read the log. Association members, committee members and admins add entries.</p>`;
    bindBldTop();
    view.querySelectorAll('[data-bcard]').forEach(el => el.querySelector('.bhead').onclick = () => {
      const id = el.dataset.bcard; bldOpen.has(id) ? bldOpen.delete(id) : bldOpen.add(id); show('building'); });
    view.querySelectorAll('[data-badd]').forEach(b => b.onclick = () => { bldAsset = b.dataset.badd; showBuildingForm(r, null); });
    if ($('#bClr')) $('#bClr').onclick = () => { bldQ = ''; show('building'); };
    if ($('#bReport')) $('#bReport').onclick = () => { bldSec = 'tasks'; bldReportNow = true; show('building'); };
    let qt = null;
    $('#bQ').oninput = e => { clearTimeout(qt); qt = setTimeout(() => { bldQ = e.target.value; const pos = e.target.selectionStart;
      show('building').then(() => { const i = $('#bQ'); if (i) { i.focus(); i.setSelectionRange(pos, pos); } }); }, 400); };
    if ($('#bAdd')) $('#bAdd').onclick = () => { bldAsset = ''; showBuildingForm(r, null); };
    const byId = {}; r.entries.forEach(e => { byId[e.id] = e; });
    view.querySelectorAll('[data-bedit]').forEach(b => b.onclick = () => showBuildingForm(r, byId[b.dataset.bedit]));
    view.querySelectorAll('[data-bexp]').forEach(b => b.onclick = () => { const e = byId[b.dataset.bexp];
      showAddExpense(r.tower, null, bldExpensePre(r, e.assetId, e.kind, e.iso, e.cost, e.notes, e.doneBy)); });
    view.querySelectorAll('[data-bdel]').forEach(b => b.onclick = async () => {
      if (!confirm('Delete this log entry?')) return;
      b.disabled = true;
      try { await api('buildingLogDelete', { id: b.dataset.bdel }); toast('Deleted'); show('building'); } catch (e) { toast(e.message); b.disabled = false; }
    });
    bindAssetEditor(r);
  }

  function bldAssetEditor(r) {
    return `<details class="card" style="margin-top:12px"><summary><b>⚙️ Items and service intervals</b></summary>
      <div class="list" style="margin-top:8px">${r.cards.map(c => `<div class="item row" style="gap:6px">
        <span style="flex:1">${esc(c.icon)} ${esc(c.name)}</span>
        <input type="number" min="0" max="3650" value="${c.interval || 0}" data-bint="${esc(c.id)}" style="width:80px" title="Service every N days (0 = no reminder)">
        <span class="muted" style="font-size:12px">days</span>
        <button class="btn small secondary" data-bsave="${esc(c.id)}">Save</button>
        <button class="btn small secondary" data-brm="${esc(c.id)}" title="Remove">✕</button></div>`).join('')}</div>
      <div class="row" style="gap:6px;margin-top:10px">
        <input id="baIcon" maxlength="4" placeholder="🏢" style="width:56px;text-align:center">
        <input id="baName" maxlength="40" placeholder="New item, e.g. Borewell motor" style="flex:1">
        <input id="baInt" type="number" min="0" max="3650" placeholder="days" style="width:76px">
        <button class="btn small" id="baAdd">➕</button></div>
      <div class="hint">Service interval in days: the card shows ⚠️ / ❌ when a service, inspection or cleaning is due. 0 = no reminder. Admins and association members can change this list.</div></details>`;
  }
  function bindAssetEditor(r) {
    const run = async (data, b, msg) => { if (b) b.disabled = true;
      try { await api('buildingAsset', Object.assign({ tower: r.tower }, data)); toast(msg); show('building'); } catch (e) { toast(e.message); if (b) b.disabled = false; } };
    view.querySelectorAll('[data-bsave]').forEach(b => b.onclick = () => run({ op: 'edit', id: b.dataset.bsave,
      interval: view.querySelector(`[data-bint="${b.dataset.bsave}"]`).value }, b, 'Saved ✅'));
    view.querySelectorAll('[data-brm]').forEach(b => b.onclick = () => { if (confirm('Remove this item? Its old log entries stay.')) run({ op: 'remove', id: b.dataset.brm }, b, 'Removed'); });
    if ($('#baAdd')) $('#baAdd').onclick = () => run({ op: 'add', icon: $('#baIcon').value.trim(), name: $('#baName').value.trim(), interval: $('#baInt').value }, $('#baAdd'), 'Added ✅');
  }

  // a log entry with a cost -> the normal Add expense form (approval, receipt, WhatsApp), filled in
  function bldExpensePre(r, assetId, kind, date, cost, notes, doneBy) {
    const c = r.cards.find(a => a.id === assetId) || {};
    const what = (r.kinds[kind] || '').replace(/^\S+\s/, '');
    return { iso: String(date || '').slice(0, 10), amount: cost, description: ((c.name || 'Building') + ' - ' + what + (doneBy ? ' (' + doneBy + ')' : '')).slice(0, 150),
             note: String(notes || '').slice(0, 200) };
  }
  function offerExpense(r, assetId, kind, date, cost, notes, doneBy) {
    const pre = bldExpensePre(r, assetId, kind, date, cost, notes, doneBy);
    view.innerHTML = `<h1>✅ Added to the log</h1><div class="card">
      <p style="margin-top:0">This entry has a cost of <b>${rupees(cost)}</b>. If the association paid for it, send it to the expenses for approval too - the form opens filled in (add the bill photo there).</p>
      <div class="muted" style="margin-bottom:10px">📝 ${esc(pre.description)}</div>
      <div class="actions"><button class="btn" id="oYes">🧾 Add as expense</button><button class="btn secondary" id="oNo">No, only the log</button></div></div>`;
    $('#oYes').onclick = () => showAddExpense(r.tower, null, pre);
    $('#oNo').onclick = () => show('building');
  }

  function showBuildingForm(r, x) {
    const now = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    let kind = x ? x.kind : 'service';
    view.innerHTML = `<h1>${x ? 'Edit log entry' : 'Add log entry'} · ${towerName(r.tower)}</h1>
      <div class="card">
        <label for="fA">For</label>
        <select id="fA">${r.cards.map(c => `<option value="${esc(c.id)}" ${(x ? x.assetId : bldAsset) === c.id ? 'selected' : ''}>${esc(c.icon)} ${esc(c.name)}</option>`).join('')}</select>
        <label>What was done</label>
        <div class="filters" id="fK">${Object.entries(r.kinds).map(([k, l]) => `<button class="chip ${k === kind ? 'on' : ''}" data-k="${esc(k)}">${esc(l)}</button>`).join('')}</div>
        <label for="fD">Date and time</label><input id="fD" type="datetime-local" max="${now}" value="${esc(x ? x.iso : now)}">
        <div id="fLit" ${kind === 'diesel' ? '' : 'hidden'}><label for="fL">Litres</label><input id="fL" type="number" inputmode="decimal" min="0" step="0.5" value="${x && x.litres ? x.litres : ''}" placeholder="e.g. 50"></div>
        <label for="fC">Cost ₹ (optional)</label><input id="fC" type="number" inputmode="decimal" min="0" value="${x && x.cost ? x.cost : ''}" placeholder="e.g. 4600">
        <label for="fB">Done by (optional)</label><input id="fB" maxlength="80" value="${esc(x ? x.doneBy : '')}" placeholder="e.g. Sri Sai Generators / watchman Ramu">
        <label for="fN">Notes</label><textarea id="fN" maxlength="1000" placeholder="e.g. Oil and filter changed. Next service due in June.">${esc(x ? x.notes : '')}</textarea>
        ${x ? '' : `<label class="check"><input type="checkbox" id="fNotify"> 📢 Notify residents (popup to everyone in ${towerName(r.tower)})</label>
        <div class="hint" style="margin-top:2px">Use it for things residents notice - lift repair, water tank cleaning, power work. Leave it off for routine entries like diesel.</div>`}
        <div class="err" id="fErr"></div>
        <div class="actions"><button class="btn" id="fSave">${x ? 'Save changes' : 'Add to log'}</button><button class="btn secondary" id="fBack">Cancel</button></div>
      </div>`;
    view.querySelectorAll('#fK [data-k]').forEach(b => b.onclick = () => { kind = b.dataset.k;
      view.querySelectorAll('#fK [data-k]').forEach(o => o.classList.toggle('on', o === b)); $('#fLit').hidden = kind !== 'diesel'; });
    $('#fBack').onclick = () => show('building');
    $('#fSave').onclick = async () => {
      const b = $('#fSave'); b.disabled = true; $('#fErr').textContent = '';
      try {
        await api('buildingLogSave', { tower: r.tower, id: x ? x.id : '', assetId: $('#fA').value, kind, date: $('#fD').value,
          litres: kind === 'diesel' ? $('#fL').value : '', cost: $('#fC').value, doneBy: $('#fB').value, notes: $('#fN').value, notify: !x && $('#fNotify').checked });
        toast(x ? 'Saved ✅' : ($('#fNotify') && $('#fNotify').checked ? 'Added ✅ - residents get a popup' : 'Added to the log ✅'));
        const cost = Number($('#fC').value) || 0;
        if (!x && cost > 0 && me.canAddExpense) return offerExpense(r, $('#fA').value, kind, $('#fD').value, cost, $('#fN').value, $('#fB').value);
        show('building');
      } catch (e) { $('#fErr').textContent = e.message; b.disabled = false; }
    };
  }

  // admins + Association: the guard's delivery company buttons (Gate page)
  async function companyEditor() {
    const box = $('#coEdit');
    let c;
    try { c = await api('gateCompanies', {}); } catch (e) { return; }            // older server: no list to edit
    if (!c.canEdit || !document.body.contains(box)) return;
    box.innerHTML = `<h2>🛵 Delivery companies (guard's list)</h2><div class="card">
        <div class="filters">${c.companies.map(n => `<span class="chip">${esc(n)} <a href="#" data-corm="${esc(n)}" title="Remove" style="text-decoration:none">✕</a></span>`).join('')}</div>
        <div class="row" style="margin-top:8px;gap:8px"><input id="coNew" maxlength="25" placeholder="New company, e.g. Dunzo" style="flex:1">
          <button class="btn small" id="coAdd">➕ Add</button></div>
        <div class="hint">The guard sees these buttons (plus "Other") when a delivery comes. Admins and association members can change them.</div></div>`;
    const save = async (op, name, el) => {
      if (el) el.disabled = true;
      try { await api('gateCompanies', { op, name }); toast(op === 'add' ? 'Added ✅' : 'Removed'); companyEditor(); }
      catch (e) { toast(e.message); if (el) el.disabled = false; }
    };
    $('#coAdd').onclick = () => save('add', $('#coNew').value.trim(), $('#coAdd'));
    box.querySelectorAll('[data-corm]').forEach(a => a.onclick = e => { e.preventDefault();
      if (confirm('Remove ' + a.dataset.corm + ' from the guard\'s list?')) save('remove', a.dataset.corm); });
  }

  // residents (owners + tenants): passes, delivery preference, parcels, log
  async function renderGate() {
    const r = await api('gateMine');
    const pref = r.pref;
    view.innerHTML = `
      <h1>Gate · Flat ${esc(r.flat)}</h1>
      ${(r.asks || []).map(a => `<div class="card" style="border-left:5px solid var(--warn)">
        <div><b>🛵 ${esc(a.company)} delivery at the gate</b></div>
        <div class="muted">Asked at ${esc(a.time)} · <span data-askleft="${Date.now() + (120 - (a.age || 0)) * 1000}"></span></div>
        <div class="actions">${Object.entries(r.replies).map(([k, l]) =>
          `<button class="btn small ${k === 'up' ? 'ok' : k === 'back' ? 'bad' : ''}" data-reply="${esc(k)}" data-ask="${esc(a.id)}">${esc(l)}</button>`).join('')}</div></div>`).join('')}
      ${r.parcels.length ? `<h2>📦 Parcels at the gate (${r.parcels.length})</h2><div class="card list">${r.parcels.map(p => `
        <div class="item row"><div>${gateLine(p)}</div><button class="btn small" data-col="${esc(p.id)}">Collected</button></div>`).join('')}</div>` : ''}
      <div class="card"><b>🎫 Invite a visitor</b>
        <div class="muted">Share a 6-digit code - the guard lets them in without calling you.</div>
        <button class="btn" id="newPass">➕ New gate pass</button></div>
      <h2>🛵 Deliveries</h2>
      <div class="card">
        ${pref.expecting ? `<div class="row"><span>✅ Expecting${pref.expecting.what ? ' ' + esc(pref.expecting.what) : ' a delivery'} until <b>${esc(pref.expecting.until)}</b> - the guard lets it in without calling</span>
            <button class="btn secondary small" id="expOff">Stop</button></div>`
          : `<div class="muted">Expecting a delivery now? The guard lets it in without calling you.</div>
            <div class="actions">${[[60, '1 hour'], [120, '2 hours'], [240, '4 hours']].map(([m, l]) => `<button class="btn small" data-exp="${m}">Expecting · ${l}</button>`).join('')}</div>`}
        <label>Other deliveries</label>
        <div class="seg wrap">${Object.entries(r.prefs).map(([k, l]) => `<button data-pref="${esc(k)}" class="${k === pref.delivery ? 'on' : ''}">${esc(l)}</button>`).join('')}</div>
      </div>
      <div id="coEdit"></div>
      <h2>My gate passes</h2>
      ${r.passes.length ? `<div class="card list">${r.passes.map(p => `<div class="item">
        <div class="row"><b>${esc(p.visitor)}</b>${passChip(p.status)}</div>
        <div class="muted">${esc(p.purpose ? p.purpose + ' · ' : '')}${esc(p.from)}${p.to !== p.from ? ' – ' + esc(p.to) : ''}${p.multi ? ' · any number of entries' : ' · one entry'}${p.uses ? ' · used ' + p.uses + '×' : ''}</div>
        ${p.code ? `<div class="row" style="margin-top:6px"><span class="big" style="letter-spacing:3px">${esc(p.code)}</span>
          <span class="actions" style="margin:0"><button class="btn small" data-share="${esc(p.id)}">Share</button><button class="btn secondary small" data-cancel="${esc(p.id)}">Cancel</button></span></div>` : ''}
        </div>`).join('')}</div>` : '<div class="card muted">No passes yet.</div>'}
      <h2>Gate log · last 30 days</h2>
      ${r.log.length ? `<div class="card list">${r.log.map(x => `<div class="item">${gateLine(x)}</div>`).join('')}</div>` : '<div class="card muted">Nothing yet.</div>'}`;
    const run = async (b, fn, msg) => { b.disabled = true; try { await fn(); if (msg) toast(msg); show('gate'); } catch (e) { toast(e.message); b.disabled = false; } };
    $('#newPass').onclick = () => showNewPass();
    // live countdown: the guard's screen waits 2 minutes for the answer, then the guard calls
    const ticks = [...view.querySelectorAll('[data-askleft]')];
    if (ticks.length) {
      const tick = () => {
        if (!document.body.contains(ticks[0])) return clearInterval(t);
        ticks.forEach(el => { const s = Math.round((Number(el.dataset.askleft) - Date.now()) / 1000);
          el.textContent = s > 0 ? '⏱ the guard waits ' + Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0') + ' more' : '⏱ the guard will call you now - you can still answer here'; });
      };
      const t = setInterval(tick, 1000); tick();
    }
    view.querySelectorAll('[data-reply]').forEach(b => b.onclick = () => run(b, () => api('gateReply', { id: b.dataset.ask, answer: b.dataset.reply }), 'Told the gate ✅'));
    view.querySelectorAll('[data-col]').forEach(b => b.onclick = () => run(b, () => api('gateCollected', { id: b.dataset.col }), 'Marked collected ✅'));
    view.querySelectorAll('[data-exp]').forEach(b => b.onclick = () => run(b, () => api('gateExpect', { minutes: Number(b.dataset.exp) }), 'The gate knows ✅'));
    if ($('#expOff')) $('#expOff').onclick = () => run($('#expOff'), () => api('gateExpect', { minutes: 0 }));
    view.querySelectorAll('[data-pref]').forEach(b => b.onclick = () => run(b, () => api('gatePref', { delivery: b.dataset.pref }), 'Saved ✅'));
    view.querySelectorAll('[data-cancel]').forEach(b => b.onclick = () => { if (confirm('Cancel this gate pass?')) run(b, () => api('gatePassCancel', { id: b.dataset.cancel }), 'Pass cancelled'); });
    if (me.isAdmin || (me.groups || []).includes('Association')) companyEditor();
    const byId = {}; r.passes.forEach(p => { byId[p.id] = p; });
    view.querySelectorAll('[data-share]').forEach(b => b.onclick = () => sharePass(Object.assign({ flat: r.flat }, byId[b.dataset.share])));
  }

  function passText(p) {
    return `Hi ${p.visitor}, your gate pass for Janaki Rama Towers (flat ${p.flat}):\n\n*${p.code}*\n\nValid ${p.from}${p.to !== p.from ? ' to ' + p.to : ''}` +
      `${p.multi ? '' : ' (one entry)'}. Please show this code to the security guard at the main gate.`;
  }
  // the pass as a picture (canvas -> PNG), shared with a short caption; falls back to plain text
  // the building photo (icons/building.jpg round icon, icons/building_band.jpg header), loaded early: sharing must follow the tap
  const passIcon = new Image(); passIcon.src = 'icons/building.jpg';
  const passBand = new Image(); passBand.src = 'icons/building_band.jpg';
  const imgOk = i => i.complete && i.naturalWidth > 0;
  // load a script from lib/ once, when first needed (QR maker for passes, QR reader for the gate phone)
  const scriptLoads = {};
  const loadScript = src => scriptLoads[src] || (scriptLoads[src] = new Promise((res, rej) => {
    const el = document.createElement('script'); el.src = src; el.onload = res;
    el.onerror = () => { delete scriptLoads[src]; rej(new Error('Could not load ' + src)); }; document.head.appendChild(el); }));
  const PASS_QR = 'JRTPASS:';                               // QR text = PASS_QR + the 6-digit code (the guard's scanner reads it)
  async function passImage(p) {
    try { await loadScript('lib/qrcode.js'); } catch (e) { /* no QR: the pass still has the code */ }
    const hasQr = typeof qrcode === 'function', Q = hasQr ? 340 : 0;   // room for the QR under the code
    const W = 720, H = 1440 + Q, Y = 400, c = document.createElement('canvas'); c.width = W; c.height = H;
    const x = c.getContext('2d');
    const css = getComputedStyle(document.body), navy = (css.getPropertyValue('--navy') || '#1f3864').trim();
    const font = (w, s) => w + ' ' + s + 'px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
    const fit = (t, w, s, max) => { x.font = font(w, s); while (x.measureText(t).width > max && s > 14) { s -= 2; x.font = font(w, s); } };
    const centre = (t, y, w, s, col) => { fit(t, w, s, W - 100); x.fillStyle = col; x.textAlign = 'center'; x.fillText(t, W / 2, y); };
    const round = (rx, ry, rw, rh, r) => { x.beginPath(); x.moveTo(rx + r, ry); x.arcTo(rx + rw, ry, rx + rw, ry + rh, r); x.arcTo(rx + rw, ry + rh, rx, ry + rh, r);
      x.arcTo(rx, ry + rh, rx, ry, r); x.arcTo(rx, ry, rx + rw, ry, r); x.closePath(); };
    // background: tower colour band on top, warm card below
    x.fillStyle = '#f6f1e7'; x.fillRect(0, 0, W, H);
    // header: the building photo under a tower-colour veil, round photo icon, name
    const HH = 590;                                                     // header height
    x.fillStyle = navy; x.fillRect(0, 0, W, HH);
    if (imgOk(passBand)) { x.drawImage(passBand, 0, 0, W, HH); x.globalAlpha = .62; x.fillStyle = navy; x.fillRect(0, 0, W, HH); x.globalAlpha = 1; }
    // the whole building (portrait photo, rounded, white frame)
    const ph = 470, pw = imgOk(passIcon) ? Math.round(ph * passIcon.naturalWidth / passIcon.naturalHeight) : 273, px = (W - pw) / 2, py = 30;
    round(px - 7, py - 7, pw + 14, ph + 14, 22); x.fillStyle = '#fff'; x.fill();
    if (imgOk(passIcon)) { x.save(); round(px, py, pw, ph, 16); x.clip(); x.drawImage(passIcon, px, py, pw, ph); x.restore(); }
    x.shadowColor = 'rgba(0,0,0,.45)'; x.shadowBlur = 6;
    centre('JANAKI RAMA TOWERS', 560, '800', 30, '#fff');
    x.shadowColor = 'transparent'; x.shadowBlur = 0;
    centre((me.name || me.loginId) + ' has invited you', 270 + Y, '700', 38, '#1f2937');
    centre(p.visitor ? 'For ' + p.visitor + (p.purpose ? ' · ' + p.purpose : '') : '', 318 + Y, '500', 26, '#4b5563');
    centre(hasQr ? 'Show this code or the QR to the security guard at the main gate' : 'Show this code to the security guard at the main gate', 380 + Y, '500', 24, '#6b7280');
    // the code
    round(110, 420 + Y, W - 220, 150, 26); x.fillStyle = navy; x.fill();
    x.font = font('800', 96); x.fillStyle = '#fff'; x.textAlign = 'center';
    const code = String(p.code), gap = 14; let cw = 0; for (const ch of code) cw += x.measureText(ch).width + gap; cw -= gap;
    let cx = W / 2 - cw / 2; x.textAlign = 'left'; for (const ch of code) { x.fillText(ch, cx, 530 + Y); cx += x.measureText(ch).width + gap; }
    // the same code as a QR (white card, quiet zone) - the guard scans it with the gate phone
    if (hasQr) {
      const qr = qrcode(0, 'M'); qr.addData(PASS_QR + code); qr.make();
      const n = qr.getModuleCount(), box = 300, bx = (W - box) / 2, by = 600 + Y, cell = Math.floor((box - 40) / n), qs = cell * n;
      round(bx, by, box, box, 18); x.fillStyle = '#fff'; x.fill();
      x.fillStyle = '#111'; const ox = bx + (box - qs) / 2, oy = by + (box - qs) / 2;
      for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) if (qr.isDark(r, k)) x.fillRect(ox + k * cell, oy + r * cell, cell, cell);
    }
    // validity + place
    centre('Valid ' + (p.to && p.to !== p.from ? p.from + '  to  ' + p.to : p.from), 650 + Y + Q, '700', 32, '#1f2937');
    centre(p.multi ? 'Any number of entries' : 'One entry', 696 + Y + Q, '500', 26, '#4b5563');
    x.strokeStyle = '#d6cdbb'; x.lineWidth = 2; x.beginPath(); x.moveTo(110, 750 + Y + Q); x.lineTo(W - 110, 750 + Y + Q); x.stroke();
    centre('Janaki Rama Towers', 812 + Y + Q, '700', 34, navy);
    const t = String(p.flat || '').split('-');
    centre('Flat ' + p.flat + (t[0] ? '  ·  Tower ' + t[0] : ''), 860 + Y + Q, '600', 28, '#374151');
    centre('Pass by JRT App', H - 50, '600', 20, '#9ca3af');
    return new Promise(res => c.toBlob(res, 'image/png'));
  }
  async function sharePass(p) {
    const text = passText(p);
    try {
      const blob = await passImage(p);
      const file = new File([blob], 'JRT-gate-pass-' + p.code + '.png', { type: 'image/png' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], text: `Gate pass for ${p.visitor}: code ${p.code}. Show it to the guard at the main gate.` });
        return;
      }
    } catch (e) { if (e && e.name === 'AbortError') return; }          // closed the share sheet
    if (navigator.share) navigator.share({ text }).catch(() => {});
    else window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank');
  }

  function showNewPass() {
    const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60e3).toISOString().slice(0, 10);
    view.innerHTML = `
      <h1>New gate pass</h1>
      <div class="card">
        <label for="pV">Visitor's name</label><input id="pV" placeholder="Ravi Kumar" autocapitalize="words">
        <label for="pP">Purpose</label>
        <select id="pP">${['Guest', 'Family', 'Cab / driver', 'Repair / service', 'Maid / cook', 'Other'].map(x => `<option>${x}</option>`).join('')}</select>
        <label for="pD">Date</label><input id="pD" type="date" value="${today}" min="${today}">
        <label for="pN">Valid for</label>
        <select id="pN">${[1, 2, 3, 4, 5, 6, 7].map(n => `<option value="${n}">${n === 1 ? '1 day (one entry)' : n + ' days (any number of entries)'}</option>`).join('')}</select>
        <button class="btn" id="pGo">Create pass</button>
        <div class="err" id="err"></div>
      </div>
      <button class="btn secondary" id="back">Back</button>`;
    $('#back').onclick = () => show('gate');
    $('#pGo').onclick = async () => {
      const b = $('#pGo'); b.disabled = true; $('#err').textContent = '';
      try {
        const p = await api('gatePassCreate', { visitor: $('#pV').value, purpose: $('#pP').value, date: $('#pD').value, days: Number($('#pN').value) });
        view.innerHTML = `
          <h1>Gate pass ready ✅</h1>
          <div class="card center"><div class="muted">${esc(p.visitor)} · ${esc(p.from)}${p.to !== p.from ? ' – ' + esc(p.to) : ''}</div>
            <div class="big" style="font-size:40px;letter-spacing:6px;margin:10px 0">${esc(p.code)}</div>
            <div class="muted">Send this code to your visitor. The guard checks it at the gate and lets them in.</div>
            <img id="passPrev" alt="" style="width:100%;max-width:300px;border-radius:12px;margin-top:12px;box-shadow:0 2px 8px rgba(0,0,0,.15)" hidden>
            <button class="btn" id="share">📤 Share on WhatsApp</button></div>
          <button class="btn secondary" id="done">Done</button>`;
        $('#share').onclick = () => sharePass(p);
        passImage(p).then(b => { const im = $('#passPrev'); if (im && b) { im.src = URL.createObjectURL(b); im.hidden = false; } });
        $('#done').onclick = () => show('gate');
      } catch (e) { $('#err').textContent = e.message; b.disabled = false; }
    };
  }

  // gate phone (login SECURITY): guard on duty + big buttons for the three cases
  let board = null;
  // the guard may not read English: every button has its own colour, and a busy button turns into a spinning circle
  async function busy(btn, fn) {
    const sp = document.createElement('div'); sp.className = 'gspin'; sp.setAttribute('aria-label', 'Please wait');
    const box = btn.closest('.actions') || btn;              // a row of buttons: hide the whole row (no double taps)
    box.style.display = 'none'; box.after(sp);
    try { return await fn(); } finally { sp.remove(); box.style.display = ''; }
  }
  const CO_COLORS = { swiggy: ['#fc8019', '#fff'], zomato: ['#e23744', '#fff'], amazon: ['#ff9900', '#111'], flipkart: ['#2874f0', '#fff'],
    zepto: ['#5a189a', '#fff'], blinkit: ['#f8cb46', '#111'], bigbasket: ['#84c225', '#111'], urbanclap: ['#111', '#fff'], 'urban company': ['#111', '#fff'],
    courier: ['#8b5a2b', '#fff'], 'milk / paper': ['#0ea5e9', '#fff'], dunzo: ['#00d290', '#111'], other: ['#e5e7eb', '#111'] };
  const CO_EMOJI = { swiggy: '🍔', zomato: '🍕', amazon: '📦', flipkart: '🛍️', zepto: '⚡', blinkit: '🛒', bigbasket: '🥦', urbanclap: '🧰',
    'urban company': '🧰', courier: '✉️', 'milk / paper': '🥛', dunzo: '🛵', other: '❓' };
  const coEmoji = c => CO_EMOJI[String(c).toLowerCase()] || '🛵';
  const coStyle = c => { const k = String(c).toLowerCase(), x = CO_COLORS[k] ||
    [['#0f766e', '#fff'], ['#be185d', '#fff'], ['#4d7c0f', '#fff'], ['#9a3412', '#fff']][[...k].reduce((s, ch) => s + ch.charCodeAt(0), 0) % 4];
    return `background:${x[0]};color:${x[1]};border-color:${x[0]}`; };
  const guardName = () => { const g = localStorage.getItem(K('guard')) || ''; return me && me.guards.includes(g) ? g : ''; };
  function startGuard() {
    $('#topbar').hidden = false; $('#tabs').hidden = true;
    $('#modeBadge').hidden = me.mode !== 'mock' && !window.JRT_INSTANCE;
    $('#pageTitle').textContent = '· 🚪 Main gate';
    setTheme('');
    guardHome();
  }
  function setGuardTop() { $('#whoName').textContent = guardName() || 'Main gate'; $('#whoFlat').textContent = guardName() ? 'on duty' : ''; }
  function guardPick() {
    setGuardTop();
    view.innerHTML = `<h1>Who is on duty?</h1>
      ${me.guards.length ? `<div class="card">${me.guards.map(g => `<button class="btn" data-g="${esc(g)}"><span class="ge">👮</span> ${esc(g)}</button>`).join('')}</div>`
        : '<div class="card err">No guard names yet. Ask the admin to add them in the Setup tab (row "security", names separated by /).</div>'}`;
    view.querySelectorAll('[data-g]').forEach(b => b.onclick = () => { localStorage.setItem(K('guard'), b.dataset.g); guardHome(); });
  }
  async function guardHome() {
    if (!guardName()) return guardPick();
    setGuardTop();
    view.innerHTML = '<div class="spinner">Loading…</div>';
    try { board = await api('gateBoard'); me.guards = board.guards; } catch (e) {
      if (!token()) return showLogin(e.message);
      view.innerHTML = `<div class="card"><div class="err">${esc(e.message)}</div><button class="btn" id="retry">Try again</button></div>`;
      $('#retry').onclick = guardHome; return;
    }
    if (!guardName()) return guardPick();
    const b = board;
    view.innerHTML = `
      <div class="row"><h1 style="margin:0">👮 ${esc(guardName())}</h1><button class="link" id="chg" style="color:var(--navy)">🔄 Change guard</button></div>
      <div class="gate-big">
        <button id="gCode"><span>🎫</span>Visitor <b>with code</b></button>
        <button id="gWalk"><span>🚶</span>Visitor <b>no code</b></button>
        <button id="gDel"><span>🛵</span><b>Delivery</b></button>
      </div>
      ${b.expected.length ? `<h2>✅ Expecting a delivery (allow)</h2><div class="card list">${b.expected.map(x => `<div class="item row">
        <div><b>${esc(x.flat)}</b> <span class="muted">${esc(x.flatName)}</span>${x.what ? '<div class="muted">' + esc(x.what) + '</div>' : ''}</div><span class="muted">till ${esc(x.until)}</span></div>`).join('')}</div>` : ''}
      ${b.inside.length ? `<h2>🏠 Visitors inside (${b.inside.length})</h2><div class="card list">${b.inside.map(x => `<div class="item row">
        <div>${gateLine(x, true)}</div><button class="btn small gate-left" data-exit="${esc(x.id)}"><span class="ge">🚶</span> Left</button></div>`).join('')}</div>` : ''}
      ${b.parcels.length ? `<h2>📦 Parcels at the gate (${b.parcels.length})</h2><div class="card list">${b.parcels.map(x => `<div class="item row">
        <div>${gateLine(x, true)}</div><button class="btn small ok" data-col="${esc(x.id)}"><span class="ge">🤝</span> Handed over</button></div>`).join('')}</div>` : ''}
      <h2>Today</h2>
      ${b.today.length ? `<div class="card list">${b.today.map(x => `<div class="item">${gateLine(x, true)}</div>`).join('')}</div>` : '<div class="card muted">No entries yet today.</div>'}
      <button class="btn secondary" id="gVeh" style="margin-bottom:8px" ${VEH_LOOKUP ? '' : 'hidden'}><span class="ge">🚗</span> JRT vehicle?</button>
      <button class="btn secondary" id="gRef"><span class="ge">🔄</span> Refresh</button>`;
    $('#gVeh').onclick = () => openVehicles(true);
    $('#chg').onclick = () => { localStorage.removeItem(K('guard')); guardPick(); };
    $('#gRef').onclick = guardHome;
    $('#gCode').onclick = guardCode;
    $('#gWalk').onclick = () => guardFlat('walkin');
    $('#gDel').onclick = () => guardFlat('delivery');
    const run = (btn, action, data, msg) => busy(btn, async () => {
      try { await api(action, Object.assign({ guard: guardName() }, data)); toast(msg); guardHome(); } catch (e) { toast(e.message); } });
    view.querySelectorAll('[data-exit]').forEach(x => x.onclick = () => run(x, 'gateExit', { id: x.dataset.exit }, 'Marked as left'));
    view.querySelectorAll('[data-col]').forEach(x => x.onclick = () => run(x, 'gateCollected', { id: x.dataset.col }, 'Handed over ✅'));
  }

  // camera QR reader for the gate pass: Chrome's built-in detector, else lib/jsQR.js. Resolves the 6-digit code, or '' if closed
  async function scanPassQr() {
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false }); }
    catch (e) { toast('📷 Camera not allowed - allow the camera for this app, or type the code'); return ''; }
    const ov = document.createElement('div'); ov.className = 'qr-scan';
    ov.innerHTML = `<video playsinline muted></video><div class="qr-frame"></div>
      <div class="qr-hint">📷 ➜ 🔳 Point at the QR on the pass</div><button class="btn bad" id="qrClose"><span class="ge">✖️</span> Close</button>`;
    document.body.appendChild(ov);
    const video = ov.querySelector('video'); video.srcObject = stream;
    try { await video.play(); } catch (e) { /* autoplay: muted + playsinline is allowed */ }
    let detect = null;
    try {
      if ('BarcodeDetector' in window && (await BarcodeDetector.getSupportedFormats()).includes('qr_code')) {
        const bd = new BarcodeDetector({ formats: ['qr_code'] });
        detect = async () => { const r = await bd.detect(video); return r.length ? r[0].rawValue : ''; };
      }
    } catch (e) { detect = null; }
    if (!detect) {
      try { await loadScript('lib/jsQR.js'); } catch (e) { /* handled below */ }
      if (typeof jsQR === 'function') {
        const cv = document.createElement('canvas'), cx = cv.getContext('2d', { willReadFrequently: true });
        detect = async () => {
          const w = video.videoWidth, h = video.videoHeight; if (!w) return '';
          const k = Math.min(1, 640 / Math.max(w, h)); cv.width = Math.round(w * k); cv.height = Math.round(h * k);
          cx.drawImage(video, 0, 0, cv.width, cv.height);
          const r = jsQR(cx.getImageData(0, 0, cv.width, cv.height).data, cv.width, cv.height, { inversionAttempts: 'dontInvert' });
          return r ? r.data : '';
        };
      }
    }
    return new Promise(res => {
      let done = false;
      const finish = v => { if (done) return; done = true; stream.getTracks().forEach(t => t.stop()); ov.remove(); res(v); };
      ov.querySelector('#qrClose').onclick = () => finish('');
      if (!detect) { toast('This phone cannot read QR codes here - type the code'); return finish(''); }
      const tick = async () => {
        if (done) return;
        try {
          const txt = String(await detect() || '');
          const m = txt.startsWith(PASS_QR) ? txt.slice(PASS_QR.length).match(/^\d{6}$/) : txt.match(/^\s*(\d{6})\s*$/);
          if (m) { if (navigator.vibrate) navigator.vibrate(150); return finish(m[1] || m[0]); }
          if (txt) ov.querySelector('.qr-hint').textContent = '⛔ Not a JRT gate pass QR';
        } catch (e) { /* frame not ready */ }
        setTimeout(tick, 200);
      };
      tick();
    });
  }

  function guardCode() {
    view.innerHTML = `<h1>🎫 Visitor with code</h1>
      <div class="card"><button class="btn gate-blue" id="scan" style="font-size:20px;padding:16px"><span class="ge">📷</span> Scan QR</button>
        <label for="c">or type the 6-digit code from the visitor</label>
        <input id="c" inputmode="numeric" maxlength="6" style="font-size:28px;letter-spacing:6px;text-align:center">
        <button class="btn gate-blue" id="chk"><span class="ge">🔍</span> Check</button><div id="res"></div></div>
      <button class="btn secondary" id="back"><span class="ge">⬅️</span> Back</button>`;
    $('#back').onclick = guardHome;
    $('#c').onkeydown = e => { if (e.key === 'Enter') $('#chk').click(); };
    $('#scan').onclick = async () => { const code = await scanPassQr(); if (code) { $('#c').value = code; $('#chk').click(); } };
    $('#chk').onclick = () => busy($('#chk'), async () => {
      try {
        const r = await api('gateCheck', { code: $('#c').value });
        const p = r.pass;
        const info = p ? `<div style="margin-top:6px"><b>${esc(p.visitor)}</b> → flat <b>${esc(p.flat)}</b> <span class="muted">${esc(p.flatName || '')}</span></div>
          <div class="muted">${esc(p.purpose || '')}${p.purpose ? ' · ' : ''}${esc(p.from)}${p.to !== p.from ? ' – ' + esc(p.to) : ''}${p.multi ? ' · multi-entry' : ''}</div>` : '';
        $('#res').innerHTML = r.valid
          ? `<div class="gate-res ok">✅ Valid pass${info}<button class="btn ok" id="letIn"><span class="ge">✅</span> Let in</button></div>`
          : `<div class="gate-res bad">⛔ ${esc(r.reason)}${info}<div class="muted" style="margin-top:6px">Use "Visitor no code" to call the flat.</div></div>`;
        if (r.valid) $('#letIn').onclick = () => busy($('#letIn'), async () => {
          try { await api('gateEntry', { passId: p.id, guard: guardName() }); toast('Entry recorded ✅ - the flat is told'); guardHome(); }
          catch (e) { toast(e.message); }
        });
      } catch (e) { $('#res').innerHTML = `<div class="err">${esc(e.message)}</div>`; }
    });
  }

  // walk-in visitor / delivery: which flat -> names, call buttons, preference -> outcome
  function guardFlat(kind) {
    const del = kind === 'delivery';
    // from the app sheet (admins + Association edit them on their Gate page); fixed list on an older server
    const companies = ((board && board.companies) || ['Swiggy', 'Zomato', 'Amazon', 'Flipkart', 'Zepto', 'Blinkit', 'BigBasket', 'UrbanClap', 'Courier', 'Milk / paper'])
      .filter(c => c !== 'Other').concat('Other');
    view.innerHTML = `<h1>${del ? '🛵 Delivery' : '🚶 Visitor without code'}</h1>
      <div class="card">
        ${del ? `<label>Company</label><div class="filters" id="co">${companies.map(c => `<button class="chip co" data-c="${esc(c)}" style="${coStyle(c)}"><span class="ge">${coEmoji(c)}</span> ${esc(c)}</button>`).join('')}</div>`
              : `<label for="nm">Visitor's name</label><input id="nm" autocapitalize="words">`}
        <label for="fl">Flat</label>
        <select id="fl"><option value="">- choose the flat -</option>${(board && board.flats || []).map(g => `<optgroup label="${g.tower === 'T1' ? 'Tower 1' : 'Tower 2'}">${g.flats.map(f =>
          `<option value="${esc(f.flat)}">${esc(f.flat)} · ${esc(f.name || '')}</option>`).join('')}</optgroup>`).join('')}</select>
        <button class="btn gate-blue" id="find"><span class="ge">🔍</span> Find flat</button><div class="err" id="err"></div>
      </div><div id="res"></div>
      <button class="btn secondary" id="back"><span class="ge">⬅️</span> Back</button>`;
    let company = '';
    $('#back').onclick = guardHome;
    view.querySelectorAll('[data-c]').forEach(b => b.onclick = () => {
      company = b.dataset.c === 'Other' ? (prompt('Company name') || 'Other') : b.dataset.c;
      view.querySelectorAll('[data-c]').forEach(x => x.classList.toggle('on', x === b));
    });
    $('#fl').onchange = () => { if ($('#fl').value) $('#find').click(); };   // choosing the flat shows it at once
    $('#find').onclick = async () => {
      $('#err').textContent = '';
      if (!$('#fl').value) { $('#err').textContent = 'Choose the flat.'; return; }
      if (del && !company) { $('#err').textContent = 'Choose the company.'; return; }
      if (!del && !$('#nm').value.trim()) { $('#err').textContent = "Enter the visitor's name."; return; }
      await busy($('#find'), async () => { try {
        const f = await api('gateFlat', { flat: $('#fl').value });
        let called = false;
        const pref = f.pref;
        const advice = del ? (pref.expecting ? `<div class="gate-res ok">✅ Expecting${pref.expecting.what ? ' ' + esc(pref.expecting.what) : ' a delivery'} till ${esc(pref.expecting.until)} - <b>allow</b></div>`
          : `<div class="gate-res ${pref.delivery === 'allow' ? 'ok' : pref.delivery === 'gate' ? 'warn' : 'call'}">Saved preference: <b>${esc(pref.label)}</b></div>`)
          : '<div class="gate-res call">📞 Call the flat and ask</div>';
        const rec = del ? (pref.expecting || pref.delivery === 'allow' ? 'sent' : pref.delivery === 'gate' ? 'kept' : '') : '';
        $('#res').innerHTML = `<div class="card">
          <div><b>${esc(f.flat)}</b> · ${esc(f.name)}</div>${advice}
          ${del && me.gateAsk ? `<button class="btn gate-ask" id="ask" style="margin-top:10px"><span class="ge">🔔</span> Ask resident (popup)</button><div id="askRes"></div>` : ''}
          <div class="actions">${f.contacts.length ? f.contacts.map(c => `<a class="btn small gate-blue" data-call href="tel:${esc(c.tel)}"><span class="ge">📞</span> ${esc(c.label)} · ${esc(c.name)}</a>`).join('')
            : '<span class="muted">No phone number in Setup</span>'}</div>
          <div class="actions" style="margin-top:14px">${del
            ? [['sent', 'ok', '🛵 Sent'], ['kept', 'warn', '📦 Keep at gate'], ['denied', 'bad', '⛔ Sent back']].map(([a, c, l]) =>
                `<button class="btn small ${c}" data-act="${a}" style="${a === rec ? 'outline:3px solid #f59e0b' : ''}"><span class="ge">${l.split(' ')[0]}</span> ${l.split(' ').slice(1).join(' ')}</button>`).join('')
            : [['allowed', 'ok', '✅ Let in'], ['denied', 'bad', '⛔ Not allowed'], ['noanswer', 'gate-grey', '📵 No answer']].map(([a, c, l]) =>
                `<button class="btn small ${c}" data-act="${a}"><span class="ge">${l.split(' ')[0]}</span> ${l.split(' ').slice(1).join(' ')}</button>`).join('')}</div></div>`;
        $('#res').querySelectorAll('[data-call]').forEach(a => a.addEventListener('click', () => { called = true; }));
        // ask the resident: popup with Allow / Leave at gate; this screen shows the answer as soon as it comes
        let askId = '';
        if ($('#ask')) $('#ask').onclick = async () => {
          const b = $('#ask');
          try {
            const a = await busy(b, () => api('gateAsk', { guard: guardName(), flat: f.flat, company }));
            b.disabled = true;
            askId = a.id; b.textContent = '🔔 Asked - waiting for the answer…';
            $('#askRes').innerHTML = `<div class="gate-res call">⏳ Waiting for ${esc(f.flat)} to answer${a.phones ? ` (popup on ${a.phones} phone${a.phones > 1 ? 's' : ''})` : ''}…</div>
              ${a.phones ? '' : '<div class="gate-res warn">⚠️ This flat has no app popups turned on - please call.</div>'}`
              + '<div class="gpie-wrap"><div class="gpie" id="askPie"></div><div class="gpie-t" id="askPieT">2:00</div></div>';
            const started = Date.now(), box = $('#askRes');
            // countdown pie: full circle -> empties to white over the 2 minutes the guard waits
            const pieTick = setInterval(() => {
              const pie = $('#askPie');
              if (!pie || !document.body.contains(pie)) return clearInterval(pieTick);   // answered / timed out / left the screen
              const left = Math.max(0, 120 - (Date.now() - started) / 1000);
              pie.style.setProperty('--p', (left / 120 * 100).toFixed(2) + '%');
              $('#askPieT').textContent = Math.floor(left / 60) + ':' + String(Math.floor(left % 60)).padStart(2, '0');
              if (!left) clearInterval(pieTick);
            }, 250);
            const poll = async () => {
              if (!document.body.contains(box)) return;                      // guard left this screen
              if (Date.now() - started > 2 * 60e3) {                         // no answer: big picture - call; call not answered -> keep at gate
                box.innerHTML = `<div class="gate-answer call"><div class="ga-ico">📵 ➜ 📞</div><div class="ga-txt">NO RESPONSE – CALL</div>
                  <div class="ga-at">No response in 2 minutes. Call the flat.</div></div>
                  <div class="gate-answer warn ga-small"><div class="ga-ico">📞❌ ➜ 📦</div><div class="ga-at">Call not answered? Keep it at the gate.</div></div>`;
                b.style.display = 'none';
                $('#res').querySelectorAll('[data-call]').forEach(x => x.classList.add('ga-pick'));
                $('#res').querySelectorAll('[data-act]').forEach(x => { x.style.outline = ''; x.classList.toggle('ga-dim', x.dataset.act !== 'kept');
                  x.classList.toggle('ga-mark', x.dataset.act === 'kept'); });
                if (navigator.vibrate) navigator.vibrate([400, 150, 400]);
                box.scrollIntoView({ behavior: 'smooth', block: 'center' });
                return;
              }
              try {
                const s = await api('gateAskStatus', { id: askId });
                if (s.reply) {
                  const map = { up: ['ok', 'sent', 'ALLOW', '✅🛵'], gate: ['warn', 'kept', 'LEAVE AT GATE', '📦'], back: ['bad', 'denied', 'SEND BACK', '⛔'] }[s.reply];
                  // the guard may not read: a big solid-colour panel with a big picture, and the matching button pulses
                  box.innerHTML = `<div class="gate-answer ${map[0]}"><div class="ga-ico">${map[3]}</div><div class="ga-txt">${map[2]}</div>
                    <div class="ga-at">Resident answered · ${esc(s.at)}</div></div>`;
                  b.style.display = 'none';
                  $('#res').querySelectorAll('[data-act]').forEach(x => {
                    const hit = x.dataset.act === map[1];
                    x.style.outline = ''; x.classList.toggle('ga-pick', hit); x.classList.toggle('ga-dim', !hit);
                  });
                  box.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
                  return;
                }
              } catch (e) { /* network hiccup: try again */ }
              setTimeout(poll, 3000);
            };
            setTimeout(poll, 3000);
          } catch (e) { toast(e.message); b.disabled = false; }
        };
        $('#res').querySelectorAll('[data-act]').forEach(b => b.onclick = () => busy(b, async () => {
          try {
            if (del) await api('gateDelivery', { guard: guardName(), flat: f.flat, company, result: b.dataset.act, called, askId });
            else await api('gateWalkin', { guard: guardName(), flat: f.flat, name: $('#nm').value, outcome: b.dataset.act, called });
            toast('Saved ✅ - the flat is told'); guardHome();
          } catch (e) { toast(e.message); }
        }));
      } catch (e) { $('#err').textContent = e.message; } });
    };
  }

  // Admin > Gate: full log
  async function renderGateLog(sub) {
    const r = await api('gateLog', { days: 7 });
    view.innerHTML = `<h1>Admin · Gate log</h1>${sub}
      <p class="muted">Last ${r.days} days, both towers (${r.rows.length} entries).</p>
      ${r.rows.length ? `<div class="card list">${r.rows.map(x => `<div class="item">${gateLine(x, true)}</div>`).join('')}</div>` : '<div class="card muted">Nothing yet.</div>'}`;
    view.querySelectorAll('.seg button[data-v]').forEach(b => b.onclick = () => { adminView = b.dataset.v; show('admin'); });
  }

  // ---------------------------------------------------------------- start
  if ('serviceWorker' in navigator) {
    // self-update: a member may keep the app open for days. Look for a new version when the app comes to the front
    // (and every 5 min while it is on screen, e.g. the gate phone); once the new service worker takes over, reload ONCE on
    // the same page - but never while someone is typing / has filled a form, or the guard is waiting for an answer.
    const hadSW = !!navigator.serviceWorker.controller;      // first install also "changes" the controller: no reload then
    let swReg = null, lastCheck = 0, updateReady = false;
    navigator.serviceWorker.register('sw.js').then(r => { swReg = r; }).catch(() => {});
    const checkUpdate = () => {
      if (!swReg || Date.now() - lastCheck < 5 * 60e3) return;
      lastCheck = Date.now(); swReg.update().catch(() => {});
    };
    const formBusy = () => {
      const a = document.activeElement;
      if (a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable)) return true;
      if (document.querySelector('#askPie, .gspin, #tplModal, #askScreen')) return true;                 // guard waiting / a button still working
      return [...document.querySelectorAll('#view input, #view textarea, #view select')].some(el =>
        el.tagName === 'SELECT' ? [...el.options].some(o => o.selected !== o.defaultSelected)
          : /^(checkbox|radio)$/.test(el.type) ? el.checked !== el.defaultChecked : el.value !== el.defaultValue);
    };
    const reloadIfSafe = () => {
      if (!updateReady || formBusy()) return;
      updateReady = false;
      const page = me && !me.isSecurity && tab ? '#' + tab : '';                  // reopen on the same page
      history.replaceState(null, '', location.pathname + location.search + page);
      location.reload();
    };
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadSW) { updateReady = true; reloadIfSafe(); } });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { checkUpdate(); apiWarm(1500); } reloadIfSafe(); });
    setInterval(() => { checkUpdate(); reloadIfSafe(); }, 30e3);   // update check itself at most every 5 min (checkUpdate)
  }
  if (mustInstall()) {
    showInstallGate();          // phone browser tab: install first (the installed app opens normally)
  } else if (token()) {
    api('me').then(m => { me = m; startApp(); }).catch(e => showLogin(token() ? e.message : ''));
  } else {
    showLogin();
  }
})();

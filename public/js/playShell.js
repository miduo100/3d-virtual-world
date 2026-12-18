/**
 * playShell.js — AI 游戏接入：外壳页逻辑（/play/<slug> 与首页=游戏时复用）
 *
 * 职责：
 *   1. 解析当前要跑哪个场景（/play/<slug> 或 首页 active_scene）
 *   2. 未登录时显示登录/注册/游客遮罩（authMode: required | guestAllowed | none）
 *   3. 登录后用 sandbox iframe（不带 allow-same-origin）加载游戏页面 —— 游戏拿不到登录态
 *   4. postMessage RPC 桥：把 window.Genesis 的每个方法翻译成 /api/scene/* 请求（场景令牌只在本页内存里）
 *   5. 传送（站内）：收到 teleport.go 后跳走
 *
 * 安全：场景令牌 / 用户信息只存在本页闭包里；发给 iframe 的只有游戏需要的只读数据。
 *       只接受来自当前 iframe（event.source === iframe.contentWindow）的 RPC。
 */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var enc = encodeURIComponent;

  var state = {
    slug: null,
    cfg: null,        // { appId, slug, name, authMode, enabled }
    token: null,
    user: null,
    character: null,
    isGuest: false
  };
  var tokenKey = null;
  var guestIdKey = null;
  var iframe = null;
  var pendingLogin = null; // { source, id }  游戏里调 Genesis.login() 后等外壳登录完再回复
  var questionsLoaded = false;

  function store(key, val) {
    try { if (val === null || val === undefined) localStorage.removeItem(key); else localStorage.setItem(key, val); } catch (e) { /* ignore */ }
  }
  function read(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }

  function ApiError(code, message) {
    this.code = code || 'ERROR';
    this.message = message || '请求失败';
  }

  async function apiFetch(path, opts) {
    opts = opts || {};
    var headers = { 'Accept': 'application/json' };
    if (opts.auth !== false && state.token) headers['Authorization'] = 'Bearer ' + state.token;
    if (opts.headers) Object.keys(opts.headers).forEach(function (k) { headers[k] = opts.headers[k]; });
    var init = { method: opts.method || 'GET', headers: headers };
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    var res;
    try {
      res = await fetch(path, init);
    } catch (e) {
      throw new ApiError('OFFLINE', '网络不可用，请稍后重试');
    }
    var data = null;
    try { data = await res.json(); } catch (e) { /* 非 JSON */ }
    if (!res.ok || (data && data.success === false)) {
      var code = (data && data.code) || (res.status === 401 ? 'AUTH_REQUIRED' : 'ERROR');
      var msg = (data && (data.error || data.message)) || ('请求失败（HTTP ' + res.status + '）');
      throw new ApiError(code, msg);
    }
    return data || {};
  }

  // ==================== 视图切换 ====================

  function showOverlay() { $('overlay').style.display = 'flex'; }
  function hideOverlay() { $('overlay').style.display = 'none'; }

  function showView(name) {
    showOverlay();
    ['viewLoading', 'viewError', 'viewAuth'].forEach(function (id) {
      var el = $(id);
      if (el) el.style.display = (id === name) ? 'block' : 'none';
    });
  }

  function showFatal(msg) {
    showView('viewError');
    $('errorText').textContent = msg;
  }

  function setMsg(text) { $('authMsg').textContent = text || ''; }

  // ==================== 启动 ====================

  async function boot() {
    try {
      var m = location.pathname.match(/^\/play\/([a-z0-9-]+)\/?$/);
      var slug = m ? m[1] : null;
      if (!slug) {
        var act = await fetch('/api/scene/active').then(function (r) { return r.json(); }).catch(function () { return { active: 'genesis' }; });
        if (!act || !act.active || act.active === 'genesis') { location.replace('/world'); return; }
        slug = act.active;
      }
      state.slug = slug;
      tokenKey = 'gs_token_' + slug;
      guestIdKey = 'gs_guest_' + slug;

      var pub;
      try {
        pub = await apiFetch('/api/scene/public/' + enc(slug), { auth: false });
      } catch (e) {
        if (e.code === 'NOT_FOUND') return showFatal('这个游戏不存在或已删除');
        return showFatal('无法读取游戏配置：' + e.message);
      }
      state.cfg = pub.scene;
      document.title = state.cfg.name + ' · 创世';
      $('sceneName').textContent = state.cfg.name;

      if (!state.cfg.enabled) return showFatal('这个游戏已停用');

      // 联邦到达：/?teleport=true&token=<联邦令牌> → 换成场景会话（成功就直接进游戏）
      try {
        var _qs = new URLSearchParams(location.search);
        if (_qs.get('teleport') === 'true' && _qs.get('token')) {
          try {
            var _arr = await apiFetch('/api/scene/teleport/receive', {
              method: 'POST', auth: false,
              body: { appId: state.cfg.appId, teleportToken: _qs.get('token') }
            });
            onAuthed(_arr.token, _arr.user);
            state.arrival = _arr.arrival || null;
            try { history.replaceState(null, '', location.pathname); } catch (e) { /* ignore */ }
            try { await loadSession(); } catch (e) { /* 用到达返回的身份继续 */ }
            return enterGame();
          } catch (eArr) {
            console.warn('[playShell] 联邦到达失败:', eArr && eArr.message);
          }
        }
      } catch (eQs) { /* ignore */ }

      // 已有令牌 → 试会话
      state.token = read(tokenKey);
      if (state.token) {
        try {
          await loadSession();
          return enterGame();
        } catch (e) {
          state.token = null;
          store(tokenKey, null);
        }
      }

      // 同源单点登录：主世界已登录（localStorage.token）→ 换一张本场景令牌，免重复登录
      try {
        var mainTok = read('token');
        if (mainTok) {
          try {
            var ex = await apiFetch('/api/scene/auth/exchange', {
              method: 'POST', auth: false,
              headers: { 'Authorization': 'Bearer ' + mainTok },
              body: { appId: state.cfg.appId }
            });
            onAuthed(ex.token, ex.user);
            try { await loadSession(); } catch (e) { /* 用 exchange 返回的身份继续 */ }
            return enterGame();
          } catch (eEx) { console.warn('[playShell] 主世界单点登录失败，走普通登录:', eEx && eEx.message); }
        }
      } catch (eSs) { /* ignore */ }

      if (state.cfg.authMode === 'none') {
        try { await guestLogin(); return enterGame(); } catch (e) { /* 落到登录层 */ }
      }
      showAuth();
    } catch (e) {
      console.error('[playShell] boot 失败', e);
      showFatal('初始化失败：' + ((e && e.message) || e));
    }
  }

  async function loadSession() {
    var s = await apiFetch('/api/scene/session');
    state.user = s.user || null;
    state.character = s.character || null;
    state.isGuest = !!s.isGuest;
    if (s.scene && s.scene.authMode) state.cfg.authMode = s.scene.authMode;
  }

  // ==================== 登录层 ====================

  function showAuth() {
    showView('viewAuth');
    setMsg('');
    var mode = state.cfg.authMode || 'guestAllowed';
    $('sceneSub').textContent = mode === 'required' ? '该游戏需要登录后进入' : '登录后进入游戏，或使用游客身份';
    $('guestBox').style.display = mode === 'required' ? 'none' : 'block';
    setTab('login');
  }

  function setTab(which) {
    var isLogin = which === 'login';
    $('tabLogin').classList.toggle('active', isLogin);
    $('tabRegister').classList.toggle('active', !isLogin);
    $('loginForm').style.display = isLogin ? 'block' : 'none';
    $('registerForm').style.display = isLogin ? 'none' : 'block';
    setMsg('');
    if (!isLogin) ensureQuestions();
  }

  async function ensureQuestions() {
    if (questionsLoaded) return;
    questionsLoaded = true;
    try {
      var res = await fetch('/api/auth/security-questions').then(function (r) { return r.json(); });
      var sel = $('regQuestion');
      sel.innerHTML = '';
      var qs = (res && res.questions) || [];
      if (!qs.length) {
        var o0 = document.createElement('option');
        o0.value = '';
        o0.textContent = '（安全问题列表未配置）';
        sel.appendChild(o0);
        return;
      }
      qs.forEach(function (q) {
        var o = document.createElement('option');
        o.value = String(q.id);
        o.textContent = q.question_text;
        sel.appendChild(o);
      });
    } catch (e) {
      questionsLoaded = false;
    }
  }

  function onAuthed(token, user) {
    state.token = token;
    store(tokenKey, token);
    state.user = user || null;
    state.isGuest = !!(user && user.guest);
  }

  // 在外壳页登录/注册成功后，把主世界登录态也写进同源 localStorage（/world 与其它游戏免重复登录）
  function saveMainSession(res) {
    try {
      if (res && res.mainToken) store('token', res.mainToken);
      if (res && res.user && res.user.id) store('userId', res.user.id);
      if (res && res.characterId) store('characterId', res.characterId);
    } catch (e) { /* ignore */ }
  }

  async function afterAuthSuccess() {
    try { await loadSession(); } catch (e) { /* 用已有 user 继续 */ }
    if (pendingLogin) {
      var pl = pendingLogin;
      pendingLogin = null;
      reply(pl.source, pl.id, true, { user: state.user, character: state.character });
      updateHud();
      hideOverlay();
      return;
    }
    enterGame();
  }

  async function guestLogin() {
    var body = { appId: state.cfg.appId };
    var gid = read(guestIdKey);
    if (gid) body.guestId = gid;
    var res = await apiFetch('/api/scene/auth/guest', { method: 'POST', auth: false, body: body });
    if (res.user && res.user.id) store(guestIdKey, res.user.id);
    onAuthed(res.token, res.user);
      saveMainSession(res);
    state.character = null;
    state.isGuest = true;
    try { await loadSession(); } catch (e) { /* ignore */ }
    return res;
  }

  async function doLogout() {
    try { await apiFetch('/api/scene/auth/logout', { method: 'POST' }); } catch (e) { /* ignore */ }
    state.token = null;
    state.user = null;
    state.character = null;
    state.isGuest = false;
    store(tokenKey, null);
    // 退出登录 = 所有游戏一起退：清掉本浏览器所有场景令牌（否则切到去过的游戏会被旧场景令牌自动登进去）
    try { Object.keys(localStorage).forEach(function (k) { if (k.indexOf('gs_token_') === 0) localStorage.removeItem(k); }); } catch (e) { /* ignore */ }
    // 同源单点登录：退出游戏 = 退出主世界（清主世界令牌），否则换个游戏又自动登进去了
    store('token', null);
    store('userId', null);
    store('characterId', null);
    store('userInfo', null);
    if (iframe) {
      try { iframe.src = 'about:blank'; } catch (e) { /* ignore */ }
      iframe.style.display = 'none';
      iframe = null;
    }
    $('hud').style.display = 'none';
    showAuth();
  }

  // ==================== 进入游戏 ====================

  function updateHud() {
    var name = state.user ? (state.user.nickname || state.user.username) : '玩家';
    $('hudUser').textContent = name + (state.isGuest ? '（游客）' : '');
    $('hud').style.display = 'flex';
  }

  function enterGame() {
    hideOverlay();
    updateHud();
    if (!iframe) {
      iframe = $('gameFrame');
      iframe.setAttribute(
        'sandbox',
        'allow-scripts allow-forms allow-pointer-lock allow-popups'
      );
      iframe.setAttribute('allow', 'fullscreen; pointer-lock');
      iframe.src = '/scenes/' + enc(state.slug) + '/index.html';
    }
    iframe.style.display = 'block';
  }

  function buildInitPayload() {
    return {
      scene: {
        appId: state.cfg.appId,
        slug: state.cfg.slug,
        name: state.cfg.name,
        authMode: state.cfg.authMode
      },
      world: null,
      authMode: state.cfg.authMode,
      isGuest: state.isGuest,
      user: state.user,
      character: state.character,
      arrival: state.arrival || null,
      standalone: false
    };
  }

  // ==================== postMessage RPC ====================

  function reply(source, id, ok, payload) {
    try {
      source.postMessage({
        __genesis: 1,
        kind: 'rpc-result',
        id: id,
        ok: ok,
        result: ok ? payload : undefined,
        error: ok ? undefined : payload
      }, '*');
    } catch (e) { /* iframe 可能已销毁 */ }
  }

  window.addEventListener('message', function (ev) {
    var d = ev.data;
    if (!d || typeof d !== 'object' || d.__genesis !== 1 || d.kind !== 'rpc') return;
    if (!iframe || ev.source !== iframe.contentWindow) return;
    handleRpc(d.id, d.method, d.params || {}, ev.source);
  });

  async function handleRpc(id, method, params, source) {
    try {
      switch (method) {
        case 'init':
          reply(source, id, true, buildInitPayload());
          return;

        case 'login':
          if (state.user && !state.isGuest) {
            reply(source, id, true, { user: state.user, character: state.character });
            return;
          }
          pendingLogin = { source: source, id: id };
          showAuth();
          return; // 登录成功后由 afterAuthSuccess() 回复

        case 'logout':
          reply(source, id, true, { ok: true });
          setTimeout(function () { doLogout(); }, 80);
          return;

        case 'save': {
          var r1 = await apiFetch('/api/scene/saves/' + enc(String(params.slot)), { method: 'PUT', body: params.data });
          reply(source, id, true, { slot: r1.slot, updatedAt: r1.updatedAt, version: r1.version });
          return;
        }
        case 'load': {
          var r2 = await apiFetch('/api/scene/saves/' + enc(String(params.slot)));
          reply(source, id, true, (r2.data === undefined ? null : r2.data));
          return;
        }
        case 'saves.list': {
          var r3 = await apiFetch('/api/scene/saves');
          reply(source, id, true, r3.saves || []);
          return;
        }
        case 'saves.delete': {
          var r4 = await apiFetch('/api/scene/saves/' + enc(String(params.slot)), { method: 'DELETE' });
          reply(source, id, true, !!r4.deleted);
          return;
        }

        case 'leaderboard.submit': {
          var r5 = await apiFetch('/api/scene/leaderboard', {
            method: 'POST',
            body: { score: params.score, board: params.board || 'default', meta: params.meta || {} }
          });
          reply(source, id, true, { best: r5.best, rank: r5.rank });
          return;
        }
        case 'leaderboard.top': {
          var qs1 = 'board=' + enc(params.board || 'default') + '&period=' + enc(params.period || 'all') + '&limit=' + enc(String(params.limit || 10));
          var r6 = await apiFetch('/api/scene/leaderboard?' + qs1);
          reply(source, id, true, r6.entries || []);
          return;
        }
        case 'leaderboard.me': {
          var r7 = await apiFetch('/api/scene/leaderboard/me?board=' + enc(params.board || 'default'));
          reply(source, id, true, r7.me || null);
          return;
        }

        case 'shared.put': {
          var r8 = await apiFetch('/api/scene/shared/' + enc(String(params.key)), { method: 'PUT', body: { value: params.value } });
          reply(source, id, true, { ok: true, updatedAt: r8.updatedAt });
          return;
        }
        case 'shared.get': {
          var r9 = await apiFetch('/api/scene/shared/' + enc(String(params.key)));
          reply(source, id, true, (r9.value === undefined ? null : r9.value));
          return;
        }
        case 'shared.list': {
          var r10 = await apiFetch('/api/scene/shared?prefix=' + enc(params.prefix || '') + '&limit=' + enc(String(params.limit || 50)));
          reply(source, id, true, r10.items || []);
          return;
        }

        case 'teleport.options': {
          var r11 = await apiFetch('/api/scene/teleport/options');
          reply(source, id, true, { genesis: r11.genesis, scenes: r11.scenes || [], worlds: r11.worlds || [] });
          return;
        }
        case 'teleport.go': {
          var o = params.opts || {};
          var r12 = await apiFetch('/api/scene/teleport/prepare', {
            method: 'POST',
            body: { scene: params.scene, worldId: params.worldId, worldUrl: params.worldUrl, data: o.data, position: o.position }
          });
          reply(source, id, true, { url: r12.url });
          setTimeout(function () { location.href = r12.url; }, 80);
          return;
        }

        default:
          reply(source, id, false, { code: 'UNSUPPORTED', message: '暂不支持该能力：' + method });
      }
    } catch (e) {
      reply(source, id, false, { code: e.code || 'ERROR', message: e.message || '请求失败' });
    }
  }

  // ==================== 事件绑定 ====================

  $('tabLogin').addEventListener('click', function () { setTab('login'); });
  $('tabRegister').addEventListener('click', function () { setTab('register'); });

  $('loginForm').addEventListener('submit', async function (ev) {
    ev.preventDefault();
    setMsg('');
    var btn = $('loginSubmit');
    btn.disabled = true;
    try {
      var res = await apiFetch('/api/scene/auth/login', {
        method: 'POST', auth: false,
        body: {
          appId: state.cfg.appId,
          username: $('loginUsername').value.trim(),
          password: $('loginPassword').value
        }
      });
      onAuthed(res.token, res.user);
      saveMainSession(res);
      await afterAuthSuccess();
    } catch (e) {
      setMsg(e.message || '登录失败');
    } finally {
      btn.disabled = false;
    }
  });

  $('registerForm').addEventListener('submit', async function (ev) {
    ev.preventDefault();
    setMsg('');
    var btn = $('regSubmit');
    btn.disabled = true;
    try {
      var res = await apiFetch('/api/scene/auth/register', {
        method: 'POST', auth: false,
        body: {
          appId: state.cfg.appId,
          username: $('regUsername').value.trim(),
          email: $('regEmail').value.trim(),
          password: $('regPassword').value,
          securityQuestionId: $('regQuestion').value,
          securityAnswer: $('regAnswer').value.trim()
        }
      });
      onAuthed(res.token, res.user);
      saveMainSession(res);
      await afterAuthSuccess();
    } catch (e) {
      setMsg(e.message || '注册失败');
    } finally {
      btn.disabled = false;
    }
  });

  $('btnGuest').addEventListener('click', async function () {
    setMsg('');
    var btn = $('btnGuest');
    btn.disabled = true;
    try {
      await guestLogin();
      await afterAuthSuccess();
    } catch (e) {
      setMsg(e.message || '游客进入失败');
    } finally {
      btn.disabled = false;
    }
  });

  $('hudLogout').addEventListener('click', function () { doLogout(); });

  // ==================== 平台面板：背包 / 传送 ====================

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function openPanel(title) {
    $('panelTitle').textContent = title;
    $('panelBody').innerHTML = '';
    $('panelMsg').textContent = '';
    $('panelMask').style.display = 'flex';
  }
  function closePanel() { $('panelMask').style.display = 'none'; }
  function panelMsg(t) { $('panelMsg').textContent = t || ''; }

  // ==================== 背包：复用主世界「我的物品」面板（同款 DOM/CSS/交互） ====================
  // 数据来自 GET /api/scene/inventory（字段与主世界 /api/inventory/bag/:userId 完全同款）

  async function openInventoryPage() {
    var inventoryPage = document.getElementById('inventory-page');
    if (!inventoryPage) return;
    inventoryPage.style.display = 'flex';
    closePanel();

    if (state.isGuest) {
      var le = document.getElementById('inventory-list');
      if (le) {
        le.innerHTML = '<div style="grid-column: 1 / -1; text-align: center; padding: 40px; color: #888;">' +
          '<div style="font-size: 48px; margin-bottom: 15px;">📭</div><div>游客身份没有背包</div>' +
          '<div style="font-size: 12px; margin-top: 10px;">登录创世账号后，在世界里获得的奖励会出现在这里</div></div>';
      }
      setInventoryStatsCounts(0, 0, 0);
      return;
    }
    await loadInventoryData();
  }

  function closeInventoryPage() {
    var inventoryPage = document.getElementById('inventory-page');
    if (inventoryPage) inventoryPage.style.display = 'none';
  }

  function setInventoryStatsCounts(total, unused, used) {
    var t = document.getElementById('inv-total-count');
    var u = document.getElementById('inv-unused-count');
    var d = document.getElementById('inv-used-count');
    if (t) t.textContent = total;
    if (u) u.textContent = unused;
    if (d) d.textContent = used;
  }

  async function loadInventoryData() {
    var listEl = document.getElementById('inventory-list');
    if (listEl) {
      listEl.innerHTML = '<div style="grid-column: 1 / -1; text-align: center; padding: 40px;"><div style="font-size: 32px; margin-bottom: 10px;">⏳</div><div>加载中...</div></div>';
    }
    try {
      var data = await apiFetch('/api/scene/inventory');
      var items = (data && data.items) || [];
      renderInventoryItems(items);
      updateInventoryStats(items);
    } catch (e) {
      if (listEl) {
        listEl.innerHTML = '<div style="grid-column: 1 / -1; text-align: center; padding: 40px; color: #ff4444;"><div style="font-size: 32px; margin-bottom: 10px;">❌</div><div>加载失败：' + esc(e.message || '请重试') + '</div></div>';
      }
    }
  }

  function renderInventoryItems(items) {
    var listEl = document.getElementById('inventory-list');
    if (!listEl) return;
    if (!items || items.length === 0) {
      listEl.innerHTML =
        '<div style="grid-column: 1 / -1; text-align: center; padding: 40px; color: #888;">' +
          '<div style="font-size: 48px; margin-bottom: 15px;">📭</div>' +
          '<div>背包空空如也</div>' +
          '<div style="font-size: 12px; margin-top: 10px;">在虚拟世界中探索，获得丰厚奖励！</div>' +
        '</div>';
      return;
    }
    listEl.innerHTML = '';
    items.forEach(function (item) {
      var itemEl = document.createElement('div');
      itemEl.className = 'inventory-item' + (item.is_used ? ' used' : '');
      var icon = '🎁';
      var nm = String(item.reward_name || '');
      if (nm.indexOf('金币') >= 0) icon = '🪙';
      else if (nm.indexOf('装备') >= 0) icon = '⚔️';
      else if (nm.indexOf('皮肤') >= 0) icon = '👕';
      else if (nm.indexOf('道具') >= 0) icon = '🧪';
      else if (nm.indexOf('VIP') >= 0) icon = '👑';
      itemEl.innerHTML =
        '<div class="inventory-item-icon">' + icon + '</div>' +
        '<div class="inventory-item-name">' + esc(item.reward_name || '未知物品') + '</div>' +
        '<div class="inventory-item-desc">' + (item.is_used ? '已使用' : '未使用') + '</div>';
      itemEl.addEventListener('click', function () { showItemDetail(item); });
      listEl.appendChild(itemEl);
    });
  }

  function updateInventoryStats(items) {
    var total = (items && items.length) || 0;
    var unused = 0, used = 0;
    (items || []).forEach(function (i) { if (i.is_used) used++; else unused++; });
    setInventoryStatsCounts(total, unused, used);
  }

  function showItemDetail(item) {
    var modal = document.createElement('div');
    modal.style.cssText = 'position: fixed; top: 0; left: 0; width: 100%; height: 100%; background: rgba(0, 0, 0, 0.8); display: flex; justify-content: center; align-items: center; z-index: 3000;';
    var safeUrl = /^https?:\/\//i.test(String(item.platform_url || '')) ? item.platform_url : '';
    var acquired = item.acquired_at ? new Date(item.acquired_at).toLocaleString('zh-CN') : '-';
    modal.innerHTML =
      '<div style="background: rgba(0, 0, 0, 0.95); border: 3px solid #ffc107; border-radius: 15px; padding: 30px; max-width: 400px; width: 90%; color: #ffc107; font-family: \'Courier New\', monospace;">' +
        '<div style="text-align: center; margin-bottom: 20px;">' +
          '<div style="font-size: 48px; margin-bottom: 10px;">🎁</div>' +
          '<div style="font-size: 20px; font-weight: bold;">' + esc(item.reward_name || '未知物品') + '</div>' +
        '</div>' +
        '<div style="background: rgba(255, 193, 7, 0.1); border-radius: 8px; padding: 15px; margin-bottom: 20px;">' +
          '<div style="margin-bottom: 10px;"><span style="color: #888;">描述：</span><span style="color: #ffeb3b;">' + esc(item.reward_desc || '暂无描述') + '</span></div>' +
          '<div style="margin-bottom: 10px;"><span style="color: #888;">状态：</span><span style="color: ' + (item.is_used ? '#888' : '#00ff00') + ';">' + (item.is_used ? '已使用' : '未使用') + '</span></div>' +
          '<div style="margin-bottom: 10px;"><span style="color: #888;">获得时间：</span><span>' + esc(acquired) + '</span></div>' +
          (safeUrl ? '<div style="margin-bottom: 10px;"><span style="color: #888;">兑换平台：</span><a href="' + esc(safeUrl) + '" target="_blank" rel="noopener" style="color: #00ffff;">点击访问</a></div>' : '') +
          (item.code ? '<div style="margin-top: 15px; padding: 10px; background: rgba(0, 0, 0, 0.5); border-radius: 5px;"><div style="color: #888; font-size: 11px; margin-bottom: 5px;">兑换码：</div><div style="font-size: 18px; font-weight: bold; color: #00ff00; letter-spacing: 2px;">' + esc(item.code) + '</div></div>' : '') +
        '</div>' +
        '<div style="display: flex; gap: 10px;">' +
          ((!item.is_used && item.code) ? '<button id="copy-code-btn" style="flex: 1; padding: 12px; background: #00ff00; color: #000; border: none; border-radius: 5px; font-weight: bold; cursor: pointer; font-family: \'Courier New\', monospace;">📋 复制兑换码</button>' : '') +
          '<button id="close-detail-btn" style="flex: 1; padding: 12px; background: transparent; color: #ffc107; border: 2px solid #ffc107; border-radius: 5px; font-weight: bold; cursor: pointer; font-family: \'Courier New\', monospace;">关闭</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(modal);

    var copyBtn = modal.querySelector('#copy-code-btn');
    if (copyBtn && item.code) {
      copyBtn.addEventListener('click', function () {
        navigator.clipboard.writeText(item.code).then(function () {
          copyBtn.textContent = '✅ 已复制！';
          setTimeout(function () { copyBtn.textContent = '📋 复制兑换码'; }, 2000);
        }).catch(function () {});
      });
    }
    var closeBtn = modal.querySelector('#close-detail-btn');
    if (closeBtn) closeBtn.addEventListener('click', function () { modal.remove(); });
    modal.addEventListener('click', function (e) { if (e.target === modal) modal.remove(); });
  }

  async function openTeleportPanel() {
    openPanel('🌐 传送');
    $('panelBody').innerHTML = '<div class="panel-empty">加载中…</div>';
    try {
      var opt = await apiFetch('/api/scene/teleport/options');
      var html = '<div class="panel-sub">本地 / 站内（' + (1 + (opt.scenes || []).length) + '）</div>';
      html += '<div class="panel-item"><div><b>' + esc((opt.genesis && opt.genesis.name) || '创世主世界') + '</b><small>回到原 3D 创世世界</small></div>' +
        '<button class="panel-btn" type="button" data-tp-genesis="1">传送</button></div>';
      (opt.scenes || []).forEach(function (sc) {
        html += '<div class="panel-item"><div><b>' + esc(sc.name) + '</b><small>' + esc(sc.slug) + '</small></div>' +
          '<button class="panel-btn" type="button" data-tp-scene="' + esc(sc.slug) + '">传送</button></div>';
      });
      if (!(opt.scenes || []).length) html += '<div class="panel-empty">本世界暂无其它已上传的游戏</div>';

      html += '<div class="panel-sub">跨世界（联邦）（' + (opt.worlds || []).length + '）</div>';
      if (!(opt.worlds || []).length) {
        html += '<div class="panel-empty">还没有已握手的世界：去创世后台「联邦与传送」和对方世界建立信任后，这里就会出现。</div>';
      } else {
        (opt.worlds || []).forEach(function (w) {
          html += '<div class="panel-item"><div><b>' + esc(w.worldName || w.worldId) + '</b><small>' + esc(w.worldUrl || '') + '</small></div>' +
            '<button class="panel-btn" type="button" data-tp-world="' + esc(w.worldId) + '">传送</button></div>';
        });
      }
      $('panelBody').innerHTML = html;
    } catch (e) {
      $('panelBody').innerHTML = '<div class="panel-empty">读取传送列表失败：' + esc(e.message || e) + '</div>';
    }
  }

  async function doTeleport(body) {
    panelMsg('正在准备传送…');
    try {
      var r = await apiFetch('/api/scene/teleport/prepare', { method: 'POST', body: body });
      if (r && r.url) { location.href = r.url; return; }
      panelMsg('传送失败：缺少目标地址');
    } catch (e) {
      panelMsg(e.message || '传送失败');
    }
  }

  $('hudBag').addEventListener('click', openInventoryPage);
  $('hudTeleport').addEventListener('click', openTeleportPanel);
  var _invClose = document.getElementById('close-inventory-btn');
  if (_invClose) _invClose.addEventListener('click', closeInventoryPage);
  var _invRefresh = document.getElementById('refresh-inventory-btn');
  if (_invRefresh) _invRefresh.addEventListener('click', loadInventoryData);
  $('panelClose').addEventListener('click', closePanel);
  $('panelMask').addEventListener('click', function (ev) { if (ev.target === $('panelMask')) closePanel(); });
  $('panelBody').addEventListener('click', function (ev) {
    var b = ev.target && ev.target.closest ? ev.target.closest('button[data-tp-genesis],button[data-tp-scene],button[data-tp-world]') : null;
    if (!b) return;
    if (b.hasAttribute('data-tp-genesis')) return doTeleport({ scene: 'genesis' });
    if (b.hasAttribute('data-tp-scene')) return doTeleport({ scene: b.getAttribute('data-tp-scene') });
    if (b.hasAttribute('data-tp-world')) return doTeleport({ worldId: b.getAttribute('data-tp-world') });
  });

  // ==================== 个人中心：复用主世界「角色模板 / 基本资料 / 账号信息」面板 ====================
  // DOM/CSS 来自 index.html 的 #profile-page（同款）；数据走 /api/scene/profile + /api/public/character-templates
  var _PROFILE_ANIM_KEYS = ['idle','walk','run','jump','attack1','attack2','attack3','hit','death','turn_left','turn_right','attack_stab','attack_slash','attack_swing','attack_uppercut','draw_sword','sheath'];

  function showToast(text) {
    var t = document.createElement('div');
    t.textContent = text;
    t.style.cssText = 'position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:5000;background:rgba(12,16,24,.92);color:#e8f1ff;border:1px solid #2b3d5c;border-radius:999px;padding:8px 18px;font-size:13px;max-width:80vw;text-align:center;';
    document.body.appendChild(t);
    setTimeout(function () { try { t.remove(); } catch (e) {} }, 2200);
  }

  async function openProfilePanel() {
    var profilePage = document.getElementById('profile-page');
    if (!profilePage) return;
    closePanel();
    closeInventoryPage();
    if (state.isGuest) { showToast('游客身份没有个人资料，请登录创世账号'); return; }
    profilePage.style.display = 'flex';
    var navFirst = document.querySelector('#profile-nav button[data-page="0"]');
    if (navFirst) navFirst.click();
    await loadProfileData();
  }

  function closeProfilePanel() {
    var profilePage = document.getElementById('profile-page');
    if (profilePage) profilePage.style.display = 'none';
  }

  async function loadProfileData() {
    try {
      var data = await apiFetch('/api/scene/profile');
      var u = data.user || {};
      var c = data.character || {};
      var setVal = function (id, v) { var el = document.getElementById(id); if (el) el.value = v == null ? '' : v; };
      setVal('profile-nickname', c.name || '');
      setVal('profile-realname', c.realname || '');
      setVal('profile-email', u.email || '');
      setVal('profile-bio', c.bio || '');
      var uidEl = document.getElementById('profile-userid');
      if (uidEl) uidEl.textContent = String(data.userId || u.id || '').slice(0, 8) + '...';
      var lvEl = document.getElementById('profile-level');
      if (lvEl) lvEl.textContent = c.level || 1;
      var jdEl = document.getElementById('profile-joindate');
      if (jdEl) jdEl.textContent = c.createdAt ? new Date(c.createdAt).toLocaleDateString('zh-CN') : '-';
      var nameEl = document.getElementById('pf-name-text');
      if (nameEl) nameEl.textContent = c.name || u.username || '-';
    } catch (e) {
      showToast('加载个人资料失败：' + (e.message || e));
    }
    await loadProfileTemplates();
  }

  async function loadProfileTemplates() {
    var grid = document.getElementById('template-grid');
    var loadingEl = document.getElementById('template-loading');
    if (loadingEl) loadingEl.style.display = 'block';
    try {
      var res = await fetch('/api/public/character-templates').then(function (r) { return r.json(); });
      if (loadingEl) loadingEl.style.display = 'none';
      var templates = (res && res.templates) || [];
      var totalEl = document.getElementById('pf-tpl-total');
      if (totalEl) totalEl.textContent = String(templates.length);
      if (!grid) return;
      grid.innerHTML = '';
      if (!templates.length) {
        grid.innerHTML = '<div class="panel-empty" style="grid-column:1/-1">暂无可用角色模板</div>';
        return;
      }
      templates.forEach(function (tpl) {
        var el = document.createElement('div');
        el.className = 'template-option';
        var cur = localStorage.getItem('selectedTemplateId');
        if (cur && String(cur) === String(tpl.id)) el.classList.add('on');
        el.innerHTML = '<div class="pf-tpl-thumb">' + esc(tpl.icon || '🎭') + '</div><div class="pf-tpl-name">' + esc(tpl.name || '未命名') + '</div>';
        el.addEventListener('click', function () { selectProfileTemplate(tpl, el); });
        grid.appendChild(el);
      });
    } catch (e) {
      if (loadingEl) loadingEl.style.display = 'none';
      if (grid) grid.innerHTML = '<div class="panel-empty" style="grid-column:1/-1">加载模板失败</div>';
    }
  }

  function selectProfileTemplate(tpl, el) {
    document.querySelectorAll('#template-grid .template-option').forEach(function (x) { x.classList.remove('on'); });
    if (el) el.classList.add('on');
    var oldId = localStorage.getItem('selectedTemplateId');
    if (oldId && String(oldId) !== String(tpl.id)) {
      _PROFILE_ANIM_KEYS.forEach(function (k) { localStorage.removeItem('selectedTemplateAnim_' + k); });
      localStorage.removeItem('selectedTemplateSkillAnims');
    }
    try {
      localStorage.setItem('selectedTemplateId', tpl.id);
      var validGlb = (tpl.glb_url && tpl.glb_url !== 'null') ? tpl.glb_url : '';
      localStorage.setItem('selectedTemplateGlbUrl', validGlb);
      localStorage.setItem('selectedTemplateName', tpl.name || '');
      localStorage.setItem('selectedTemplateHeight', tpl.target_height || tpl.height || 1.8);
      _PROFILE_ANIM_KEYS.forEach(function (k) {
        localStorage.setItem('selectedTemplateAnim_' + k, tpl['anim_' + k + '_url'] || '');
      });
      localStorage.setItem('selectedTemplateWalkUrl', tpl.anim_walk_url || '');
      localStorage.setItem('selectedTemplateRunUrl', tpl.anim_run_url || '');
      localStorage.setItem('selectedTemplateBoneMap', JSON.stringify(tpl.bone_mapping_config || {}));
      localStorage.setItem('selectedTemplateWeaponSocket', JSON.stringify(tpl.weapon_socket_config || {}));
      localStorage.setItem('selectedTemplateCalibration', JSON.stringify(tpl.calibration_config || {}));
      localStorage.setItem('selectedTemplateFitConfig', JSON.stringify(tpl.fit_config || {}));
      localStorage.setItem('selectedTemplateWeaponConfig', JSON.stringify(tpl.weapon_config || {}));
    } catch (e) { /* ignore */ }
    var infoEl = document.getElementById('template-selected-info');
    if (infoEl) infoEl.textContent = '已选择: ' + (tpl.name || '');
    showToast('已选择角色模板：' + (tpl.name || ''));
  }

  function initProfileTabsShell() {
    var main = document.getElementById('pf-main');
    var nav = document.getElementById('profile-nav');
    var scroll = document.getElementById('profile-scroll');
    if (!main || !nav) return;
    var pages = main.querySelectorAll('.pf-page');
    var buttons = nav.querySelectorAll('button[data-page]');
    var saveBtn = document.getElementById('save-profile-btn');
    var updateFade = function () {
      if (!scroll || !main) return;
      main.classList.toggle('has-more', scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight > 6);
    };
    var show = function (idx) {
      main.setAttribute('data-page', String(idx));
      pages.forEach(function (p) { p.classList.toggle('on', parseInt(p.getAttribute('data-page'), 10) === idx); });
      buttons.forEach(function (b) { b.classList.toggle('on', parseInt(b.getAttribute('data-page'), 10) === idx); });
      if (saveBtn) saveBtn.classList.toggle('is-hidden', idx === 0);
      if (scroll) scroll.scrollTop = 0;
      updateFade();
    };
    buttons.forEach(function (btn) {
      btn.addEventListener('click', function () { show(parseInt(btn.getAttribute('data-page'), 10) || 0); });
    });
    if (scroll) scroll.addEventListener('scroll', updateFade);
    window.addEventListener('resize', updateFade);
  }

  async function saveProfileDataShell() {
    var val = function (id) { var el = document.getElementById(id); return el ? el.value : ''; };
    try {
      await apiFetch('/api/scene/profile', {
        method: 'PUT',
        body: {
          name: val('profile-nickname').trim(),
          realname: val('profile-realname'),
          bio: val('profile-bio'),
          email: val('profile-email')
        }
      });
      showToast('个人资料已保存');
      closeProfilePanel();
    } catch (e) {
      showToast('保存失败：' + (e.message || e));
    }
  }

  $('hudUser').addEventListener('click', openProfilePanel);
  (function bindProfilePanel() {
    var b = document.getElementById('profile-close-btn'); if (b) b.addEventListener('click', closeProfilePanel);
    b = document.getElementById('back-to-world-btn'); if (b) b.addEventListener('click', closeProfilePanel);
    b = document.getElementById('save-profile-btn'); if (b) b.addEventListener('click', function (e) { e.preventDefault(); saveProfileDataShell(); });
    b = document.getElementById('logout-btn'); if (b) b.addEventListener('click', function () { closeProfilePanel(); doLogout(); });
    b = document.getElementById('portal-manager-btn'); if (b) b.addEventListener('click', function () { closeProfilePanel(); openTeleportPanel(); });
    initProfileTabsShell();
  })();

  // ==================== 启动 ====================
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();

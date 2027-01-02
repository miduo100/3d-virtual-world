/**
 * playShell.js — AI 作品接入：外壳页逻辑（/play/<slug> 与首页=作品时复用）
 *
 * 职责：
 *   1. 解析当前要跑哪个场景（/play/<slug> 或 首页 active_scene）
 *   2. 未登录时显示登录/注册/游客遮罩（authMode: required | guestAllowed | none）
 *   3. 登录后用 sandbox iframe（不带 allow-same-origin）加载作品页面 —— 作品拿不到登录态
 *   4. postMessage RPC 桥：把 window.Genesis 的每个方法翻译成 /api/scene/* 请求（场景令牌只在本页内存里）
 *   5. 传送（站内）：收到 teleport.go 后跳走
 *
 * 安全：场景令牌 / 用户信息只存在本页闭包里；发给 iframe 的只有作品需要的只读数据。
 *       只接受来自当前 iframe（event.source === iframe.contentWindow）的 RPC。
 */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var enc = encodeURIComponent;

  var state = {
    slug: null,
    cfg: null,        // { appId, slug, name, authMode, enabled, manifest }
    token: null,
    user: null,
    character: null,
    isGuest: false,
    // Scene Host 运行时状态
    loading: false,
    readyShown: false,
    errorShown: false,
    dead: false,
    heartbeatAt: 0,
    gotProgress: false,
    lastEscAt: 0,
    retryCount: 0,
    running: false,       // 运行态：场景已 ready（加载层已收起），与 loading 分开，避免 sceneReady 后看门狗被 state.loading=false 关掉
    runtimeGoneAt: 0,     // 运行态心跳丢失起点（心跳恢复清零）；=0 表示当前心跳正常
    runtimeWarned: false,  // 运行态失联提示是否已弹（避免每秒重复提示）
    // 场景奖励待领取（作品申请 → 用户点「领取」→ 入背包）
    pendingRewards: [],
    rewardDismissed: {},
    currentRewardId: null
  };
  var host = { loadTimer: null, watchTimer: null, noProgressHide: null, loadStartedAt: 0, progTimer: null };
  // 加载进度条：场景的真实进度（Genesis.loading 上报）与估算进度取大者，只前进不后退。
  // 没上报进度的场景也一直有动静；等待期间最高只爬到 95%，100% 留给真正的「已就绪」。
  var prog = { val: 0, real: null, realAt: 0, bound: 0.55, stage: PlayerText.t("等待场景启动…") };
  var tokenKey = null;
  var guestIdKey = null;
  var iframe = null;
  var pendingLogin = null; // { source, id }  作品里调 Genesis.login() 后等外壳登录完再回复
  var questionsLoaded = false;

  function store(key, val) {
    try { if (val === null || val === undefined) localStorage.removeItem(key); else localStorage.setItem(key, val); } catch (e) { /* ignore */ }
  }
  function read(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }

  function ApiError(code, message) {
    this.code = code || 'ERROR';
    this.message = message || PlayerText.t("请求失败");
  }

  async function apiFetch(path, opts) {
    opts = opts || {};
    var headers = { 'Accept': 'application/json' };
    if (opts.auth !== false && state.token) headers['Authorization'] = 'Bearer ' + state.token;
    if (opts.headers) Object.keys(opts.headers).forEach(function (k) { headers[k] = opts.headers[k]; });
    var init = { method: opts.method || 'GET', headers: headers };
    if (path.startsWith('/api/scene/teleport/') || path === '/api/scene/profile' || path === '/api/scene/session') {
      init.mode = 'same-origin';
      init.redirect = 'error';
      init.cache = 'no-store';
      if (path === '/api/scene/teleport/receive') init.credentials = 'omit';
    }
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    var res;
    try {
      res = await fetch(path, init);
    } catch (e) {
      throw new ApiError('OFFLINE', PlayerText.t("网络不可用，请稍后重试"));
    }
    var data = null;
    try { data = await res.json(); } catch (e) { /* 非 JSON */ }
    if (!res.ok || (data && data.success === false)) {
      var code = (data && data.code) || (res.status === 401 ? 'AUTH_REQUIRED' : 'ERROR');
      var msg = (data && PlayerText.message(data.error || data.message, data.code)) || (PlayerText.t("请求失败（HTTP") + ' ' + res.status + '）');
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

  // ==================== Scene Host：加载进度 / 看门狗 / 退出 ====================
  // 宪法：不催（活着的场景等多久都行）、不代做决定、失败隔离、错误原文显示、不吞异常。
  // 判死只看「心跳彻底丢失」，绝不按加载时长判死。

  function isEmbedded() {
    try { return window.parent !== window && /[?&]embed=1(&|$)/.test(location.search); } catch (e) { return false; }
  }

  function manifestPointerMode() {
    var m = state.cfg && state.cfg.manifest;
    if (!m || typeof m !== 'object') return '';
    return String((m.input && m.input.pointer) || m.pointer || '');
  }

  function sandboxForScene() {
    var m = state.cfg && state.cfg.manifest;
    var rt = (m && typeof m === 'object' && m.runtime) || {};
    var api = Array.isArray(rt.api) ? rt.api.map(String) : [];
    // base：允许脚本与表单；绝不加 allow-same-origin（不透明源，拿不到登录态）
    var perms = ['allow-scripts', 'allow-forms'];
    // 旧场景（无 manifest）保持旧行为；有 manifest 时按声明开口子
    var wantsPointer = !m
      || api.indexOf('pointerLock') >= 0 || api.indexOf('pointer-lock') >= 0
      || manifestPointerMode() === 'desktop-only'
      || (m.character && m.character.mode === 'full');
    if (wantsPointer) perms.push('allow-pointer-lock');
    if (api.indexOf('popups') >= 0 || api.indexOf('window.open') >= 0) perms.push('allow-popups');
    return perms.join(' ');
  }

  function renderProgress() {
    var bar = $('loadBar');
    var s = $('loadStage');
    var v = Math.max(0, Math.min(1, prog.val));
    var pct = Math.round(v * 100);
    if (bar) { bar.style.display = 'block'; bar.style.width = pct + '%'; }
    if (s) s.textContent = (prog.stage ? prog.stage + ' · ' : '') + pct + '%';
  }

  // 只抬高估算上限，不直接改当前值 —— 让进度条平滑爬过去，不跳变
  function bumpProgress(bound, stage) {
    if (!state.loading) return;
    if (bound > prog.bound) prog.bound = Math.min(0.95, bound);
    if (stage) prog.stage = stage;
    renderProgress();
  }

  function progressTick() {
    if (!state.loading || state.readyShown) return;
    var freshReal = prog.real !== null && (Date.now() - prog.realAt) < 4000;
    if (freshReal) {
      prog.val = Math.max(prog.val, prog.real);
    } else if (prog.val < prog.bound) {
      // 没有真实进度（或已停更 4 秒）：向当前阶段上限渐进逼近，一直动、永不越界
      prog.val += (prog.bound - prog.val) * 0.055;
    }
    renderProgress();
  }

  function updateLoadingUi(stage, progress) {
    if (stage) prog.stage = stage;
    if (progress !== null && progress !== undefined && Number.isFinite(Number(progress))) {
      var p = Math.max(0, Math.min(1, Number(progress)));
      prog.real = p;
      prog.realAt = Date.now();
      prog.val = Math.max(prog.val, p);
      prog.bound = Math.max(prog.bound, Math.min(0.95, p));
    }
    renderProgress();
  }

  function startLoadingUi() {
    state.loading = true;
    state.readyShown = false;
    state.dead = false;
    state.errorShown = false;
    state.heartbeatAt = 0;
    state.gotProgress = false;
    state.running = false;
    state.runtimeGoneAt = 0;
    state.runtimeWarned = false;
    hideRuntimeWarn();
    host.noProgressHide = null;
    host.loadStartedAt = Date.now();
    prog.val = 0.03;
    prog.real = null;
    prog.realAt = 0;
    prog.bound = 0.55;
    prog.stage = PlayerText.t("等待场景启动…");
    showView('viewLoading');
    showOverlay();
    renderProgress();
    if (!host.progTimer) host.progTimer = setInterval(progressTick, 120);
    var el = $('loadElapsed');
    if (el) el.textContent = PlayerText.t("已等待 0 秒");
    if (!host.loadTimer) host.loadTimer = setInterval(function () {
      if (!state.loading) return;
      var sec = Math.max(0, Math.round((Date.now() - host.loadStartedAt) / 1000));
      var e = $('loadElapsed');
      if (e) e.textContent = PlayerText.t("已等待") + ' ' + sec + ' ' + PlayerText.t("秒");
    }, 500);
    if (!host.watchTimer) host.watchTimer = setInterval(watchdogTick, 1000);
  }

  function watchdogTick() {
    var now = Date.now();
    if (state.dead || state.errorShown) return;
    if (!state.loading && !state.running) return; // 既不在加载也不在运行（登录层/空闲），不检查
    if (document.hidden) return; // 切后台时两个定时器都被节流，不能按墙钟误判
    if (state.loading) {
      // 加载态：还没 ready，心跳断了是硬故障 → 全屏错误页
      if (state.heartbeatAt) {
        if (now - state.heartbeatAt > 15000) {
          markDead(PlayerText.t("场景在 15 秒内没有任何心跳（可能已崩溃、卡死或被浏览器终止）"));
        }
      } else if (now - host.loadStartedAt > 30000) {
        markDead(PlayerText.t("场景在 30 秒内没有启动（没有收到 SDK 心跳）；可能页面脚本没加载出来，或场景包不完整"));
      }
    } else if (state.running) {
      // 运行态：场景已 ready、画面可能还是好的，SDK 心跳断了不盖全屏错误页（那会毁掉可玩的画面），
      // 改为非阻断提示 + 重试/返回，心跳恢复自动撤销。见 showRuntimeWarn / clearRuntimeWarn。
      if (state.heartbeatAt) {
        if (now - state.heartbeatAt > 15000) {
          if (!state.runtimeGoneAt) state.runtimeGoneAt = state.heartbeatAt;
          if (!state.runtimeWarned) showRuntimeWarn(now - state.runtimeGoneAt);
        } else {
          if (state.runtimeGoneAt || state.runtimeWarned) clearRuntimeWarn();
        }
      }
    }
  }

  function markDead(reason) {
    if (state.dead) return;
    state.dead = true;
    showHostError(PlayerText.t("场景没有响应"), reason);
  }

  // 运行态 SDK 心跳丢失：非阻断提示，不覆盖场景画面（画面本身可能正常，只是 SDK 脚本崩了）
  function showRuntimeWarn(goneMs) {
    if (state.runtimeWarned) return;
    state.runtimeWarned = true;
    var el = $('runtimeWarn');
    if (!el) return;
    var sec = Math.max(0, Math.round((goneMs || 0) / 1000));
    var t = $('runtimeWarnText');
    if (t) t.textContent = PlayerText.t("场景连接已中断约") + ' ' + sec + ' ' + PlayerText.t("秒，画面可能已停止响应。可重试或点右上「返回」离开。");
    el.style.display = 'flex';
  }

  function clearRuntimeWarn() {
    state.runtimeGoneAt = 0;
    state.runtimeWarned = false;
    hideRuntimeWarn();
  }

  function hideRuntimeWarn() {
    var el = $('runtimeWarn');
    if (el) el.style.display = 'none';
  }

  function showHostError(title, detail) {
    state.loading = false;
    state.running = false;
    state.errorShown = true;
    clearRuntimeWarn();
    showOverlay();
    showView('viewError');
    var t = $('errorText');
    if (t) t.textContent = (title || PlayerText.t("场景出错了")) + (detail ? '\n' + detail : '');
  }

  function sceneReady() {
    if (state.readyShown) return;
    state.readyShown = true;
    state.loading = false;
    state.running = true;        // 进入运行态：看门狗继续查心跳，但失联改为非阻断提示
    state.runtimeGoneAt = 0;
    // 进度条先走到 100% 再收起加载层，让「已就绪」看得见
    prog.real = 1;
    prog.realAt = Date.now();
    prog.val = 1;
    prog.stage = PlayerText.t("场景已就绪");
    renderProgress();
    setTimeout(function () {
      if (state.readyShown && !state.errorShown && !state.dead) hideOverlay();
    }, 280);
    updateHud();
    const bag = FederationTravel.bagMessage(state.legacyBagResult);
    state.legacyBagResult = null;
    if (bag) showToast(bag, 8000);
  }

  function exitScene() {
    // 标记「回流」：退出场景回主世界。用独立 HTTP 通道（不依赖 WS leave 时序），
    // 供后台「数据」页签统计回流率（returned_to_world）。
    if (state.token) {
      try { apiFetch('/api/scene/return', { method: 'POST' }).catch(function () { /* ignore */ }); } catch (e) { /* ignore */ }
    }
    if (sceneWs) {
      try { sceneWs.send(JSON.stringify({ type: 'leave' })); } catch (e) { /* ignore */ }
      try { sceneWs.close(); } catch (e) { /* ignore */ }
      sceneWs = null;
    }
    try { if (iframe) iframe.src = 'about:blank'; } catch (e) { /* ignore */ }
    state.running = false;   // 退出后停止运行态心跳检查，避免嵌入式模式下 about:blank 触发失联误报
    state.loading = false;
    clearRuntimeWarn();
    if (isEmbedded()) {
      try { window.parent.postMessage({ __genesisHost: 1, kind: 'exit', slug: state.slug }, '*'); } catch (e) { /* ignore */ }
    } else {
      location.href = '/world';
    }
  }

  function askExit() {
    if (window.confirm(PlayerText.t("退出当前场景并返回主世界？"))) exitScene();
  }

  function handleEsc(d) {
    // 带指针锁的那一次 Esc 只是浏览器释放指针锁，不算「确认退出」
    if (d && d.pointerLocked) { state.lastEscAt = 0; return; }
    var now = Date.now();
    if (now - (state.lastEscAt || 0) < 2500) {
      state.lastEscAt = 0;
      askExit();
    } else {
      state.lastEscAt = now;
      showToast(PlayerText.t("再按一次 Esc 退出场景并返回主世界"));
    }
  }

  // ==================== P1.5 同场：场景房间 WS 中继（token 只留壳里） ====================
  // 场景 iframe 拿不到场景令牌（不透明源），所以 /ws/scene 这条连接由宿主壳持有 token 去连，
  // 服务端消息经 postMessage 转成 sync-event 发给 iframe；iframe 的 SDK 再按 roomId 分发。
  var sceneWs = null;
  var sceneWsRoom = null;
  var sceneWsPending = []; // 连接建立前排队的 join 请求

  function sceneWsUrl() {
    var proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
    return proto + location.host + '/ws/scene?token=' + encodeURIComponent(state.token || '');
  }

  function ensureSceneWs() {
    if (sceneWs && (sceneWs.readyState === WebSocket.OPEN || sceneWs.readyState === WebSocket.CONNECTING)) return;
    try { sceneWs = new WebSocket(sceneWsUrl()); } catch (e) { sceneWs = null; return; }
    sceneWs.onopen = function () {
      for (var i = 0; i < sceneWsPending.length; i++) {
        var j = sceneWsPending[i];
        sceneWsRoom = j.roomId;
        sceneWsSend({ type: 'join', payload: { roomId: j.roomId, opts: j.opts || {} } });
        reply(j.source, j.id, true, { ack: true });
      }
      sceneWsPending.length = 0;
    };
    sceneWs.onmessage = function (ev) {
      var d;
      try { d = JSON.parse(ev.data); } catch (e) { return; }
      sendToScene('sync-event', { roomId: sceneWsRoom, event: d.type, data: d.payload || {} });
    };
    sceneWs.onclose = function () { sceneWs = null; sceneWsPending.length = 0; };
    sceneWs.onerror = function () { try { if (sceneWs) sceneWs.close(); } catch (e) { /* ignore */ } sceneWs = null; sceneWsPending.length = 0; };
  }

  function sceneWsSend(obj) {
    if (!sceneWs || sceneWs.readyState !== WebSocket.OPEN) return false;
    try { sceneWs.send(JSON.stringify(obj)); return true; } catch (e) { return false; }
  }

  function sendToScene(kind, payload) {
    if (!iframe) return;
    try {
      var msg = { __genesis: 1, kind: kind };
      if (payload) for (var k in payload) if (Object.prototype.hasOwnProperty.call(payload, k)) msg[k] = payload[k];
      iframe.contentWindow.postMessage(msg, '*');
    } catch (e) { /* ignore */ }
  }

  // ==================== 启动 ====================

  async function boot() {
    var mainExpired = false;
    try {
      var m = location.pathname.match(/^\/play\/([a-z0-9-]+)\/?$/);
      var slug = m ? m[1] : null;
      if (!slug) {
        var act = await fetch('/api/scene/active').then(function (r) { return r.json(); }).catch(function () { return { active: 'genesis' }; });
        if (!act || !act.active || act.active === 'genesis') { FederationTravel.fallbackToWorld(); return; }
        slug = act.active;
      }
      state.slug = slug;
      tokenKey = 'gs_token_' + slug;
      guestIdKey = 'gs_guest_' + slug;

      var pub;
      try {
        pub = await apiFetch('/api/scene/public/' + enc(slug), { auth: false });
      } catch (e) {
        if (e.code === 'NOT_FOUND') return showFatal(PlayerText.t("这个作品不存在或已删除"));
        return showFatal(PlayerText.t("无法读取作品配置：") + e.message);
      }
      state.cfg = pub.scene;
      document.title = PlayerText.content('scene', state.cfg.name) + ' · ' + PlayerText.t("创世");
      $('sceneName').textContent = PlayerText.content('scene', state.cfg.name);

      if (!state.cfg.enabled) return showFatal(PlayerText.t("这个作品已停用"));

      // 联邦到达优先于已有登录。凭证只由外壳接收，不传入作品 iframe。
      var ticket = FederationTravel.takeArrival();
      if (ticket) {
        try {
          var arrived = await apiFetch('/api/scene/teleport/receive', {
            method: 'POST', auth: false,
            ...FederationTravel.receiveRequest(ticket, state.cfg.appId)
          });
          const homeToken = await FederationTravel.homeLoginOnReturn(arrived);
          if (homeToken) {
            try {
              const ex = await apiFetch('/api/scene/auth/exchange', {
                method: 'POST', auth: false, headers: { Authorization: 'Bearer ' + homeToken },
                body: { appId: state.cfg.appId }
              });
              if (ex.token && ex.user?.id === arrived.user.id && read('token') === homeToken) {
                arrived.mainToken = homeToken;
                arrived.token = ex.token;
                arrived.inventoryInfo = null;
              }
            } catch (_) { /* 仅使用已核验的到达会话 */ }
          }
          onAuthed(arrived.token, arrived.user);
          saveMainSession(arrived);
          state.legacyBagResult = arrived.legacyBagResult;
          state.arrival = arrived.arrival || null;
          try { await loadSession(); } catch (_) { /* 使用本次到达的身份 */ }
          return enterGame();
        } catch (error) {
          return showAuth(FederationTravel.errorMessage(error));
        }
      }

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
          } catch (eEx) {
            console.warn('[playShell] 主世界单点登录失败，走普通登录:', eEx && eEx.message);
            if (eEx && (eEx.code === 'AUTH_REQUIRED' || eEx.status === 401)) mainExpired = true;
          }
        }
      } catch (eSs) { /* ignore */ }

      if (state.cfg.authMode === 'none') {
        try { await guestLogin(); return enterGame(); } catch (e) { /* 落到登录层 */ }
      }
      showAuth(mainExpired ? PlayerText.t("主世界登录已过期，请重新登录") : '');
    } catch (e) {
      console.error('[playShell] boot 失败', e);
      showFatal(PlayerText.t("初始化失败：") + ((e && e.message) || e));
    }
  }

  // state.user 会经 SDK 交给作品。邮箱与审批内容仅供外壳的个人资料面板读取。
  function publicUser(user) {
    if (!user) return null;
    const { id, username, nickname, role, guest } = user;
    return { id, username, nickname, role, guest };
  }

  async function loadSession() {
    var s = await apiFetch('/api/scene/session');
    window.HomeProfile?.mark(s.profilePolicy);
    state.user = publicUser(s.user);
    state.character = s.character || null;
    state.isGuest = !!s.isGuest;
    if (s.scene && s.scene.authMode) state.cfg.authMode = s.scene.authMode;
  }

  // ==================== 登录层 ====================

  function showAuth(msg) {
    showView('viewAuth');
    var mode = state.cfg.authMode || 'guestAllowed';
    $('sceneSub').textContent = mode === 'required' ? PlayerText.t("该作品需要登录后进入") : PlayerText.t("登录后进入作品，或使用游客身份");
    $('guestBox').style.display = mode === 'required' ? 'none' : 'block';
    setTab('login');
    setMsg(msg || '');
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
        o0.textContent = PlayerText.t("（安全问题列表未配置）");
        sel.appendChild(o0);
        return;
      }
      qs.forEach(function (q) {
        var o = document.createElement('option');
        o.value = String(q.id);
        PlayerText.bind(o, q.question_text);
        sel.appendChild(o);
      });
    } catch (e) {
      questionsLoaded = false;
    }
  }

  function onAuthed(token, user) {
    state.token = token;
    store(tokenKey, token);
    state.user = publicUser(user);
    state.isGuest = !!(user && user.guest);
  }

  // 在外壳页登录/注册成功后，把主世界登录态也写进同源 localStorage（/world 与其它作品免重复登录）
  function saveMainSession(res) {
    try {
      if (!res?.mainToken || !res.user?.id) return;
      FederationTravel.newSession(res.inventoryInfo, res.user.id, tokenKey);
      store('token', res.mainToken);
      store('userId', res.user.id);
      store('characterId', res.characterId);
      window.i18n?.syncAccount?.();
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
    state.character = null;
    state.isGuest = true;
    try { await loadSession(); } catch (e) { /* ignore */ }
    return res;
  }

  async function doLogout() {
    state.legacyBagResult = null;
    window.HomeProfile?.mark(null);
    closeProfilePanel();
    try { await apiFetch('/api/scene/auth/logout', { method: 'POST' }); } catch (e) { /* ignore */ }
    state.token = null;
    state.user = null;
    state.character = null;
    state.isGuest = false;
    state.pendingRewards = [];
    state.rewardDismissed = {};
    renderRewardBar();
    store(tokenKey, null);
    // 退出登录 = 所有作品一起退：清掉本浏览器所有场景令牌（否则切到去过的作品会被旧场景令牌自动登进去）
    try { Object.keys(localStorage).forEach(function (k) { if (k.indexOf('gs_token_') === 0) localStorage.removeItem(k); }); } catch (e) { /* ignore */ }
    // 同源单点登录：退出作品 = 退出主世界（清主世界令牌），否则换个作品又自动登进去了
    FederationTravel.resetInventory();
    store('token', null);
    store('userId', null);
    store('characterId', null);
    store('userInfo', null);
    window.i18n?.syncAccount?.();
    if (iframe) {
      try { iframe.src = 'about:blank'; } catch (e) { /* ignore */ }
      iframe.style.display = 'none';
      iframe = null;
    }
    $('hud').style.display = 'none';
    showAuth();
  }

  // ==================== 进入作品 ====================

  function updateHud() {
    var name = state.character?.name || (state.user ? (state.user.nickname || state.user.username) : PlayerText.t("玩家"));
    $('hudUser').textContent = name + (state.isGuest ? PlayerText.t("（游客）") : '');
    $('hud').style.display = 'flex';
    window.HomeProfile?.remind();
  }

  async function enterGame() {
    // WebGPU 硬门槛作品：进 iframe 前先检测浏览器能力，避免玩家看到作品自己弹的英文报错
    if (state.cfg && state.cfg.requiresWebgpu) {
      let gpuOk = false;
      try {
        gpuOk = !!(navigator.gpu && await navigator.gpu.requestAdapter());
      } catch (e) { gpuOk = false; }
      if (!gpuOk) {
        return showFatal(PlayerText.t("这个作品需要 WebGPU 支持\n请使用最新版 Chrome 或 Edge（113+）桌面浏览器打开\n手机、Safari、Firefox 及旧版浏览器暂不支持"));
      }
    }
    // 先盖加载层再装 iframe：场景资源再多、再慢也先看到「已等待 X 秒 + 放弃」，
    // 而不是白屏/主世界画面 —— 加载层收起由场景进度（progress=1）或首心跳兜底决定。
    startLoadingUi();
    refreshPendingRewards();
    if (!iframe) {
      iframe = $('gameFrame');
    }
    iframe.setAttribute('sandbox', sandboxForScene());
    iframe.setAttribute('allow', 'fullscreen; pointer-lock');
    iframe.style.display = 'block';
    iframe.onload = function () {
      if (state.loading && !state.readyShown) bumpProgress(0.82, PlayerText.t("场景页面已载入，正在启动…"));
    };
    iframe.src = '/scenes/' + enc(state.slug) + '/index.html' + (state.retryCount ? '?retry=' + state.retryCount : '');
  }

  function retryScene() {
    state.retryCount = (state.retryCount || 0) + 1;
    enterGame();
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
    if (!d || typeof d !== 'object' || d.__genesis !== 1) return;
    if (!iframe || ev.source !== iframe.contentWindow) return;

    if (d.kind === 'rpc') {
      handleRpc(d.id, d.method, d.params || {}, ev.source);
      return;
    }

    if (d.kind === 'progress') {
      state.heartbeatAt = Date.now();
      if (state.runtimeGoneAt || state.runtimeWarned) clearRuntimeWarn(); // 心跳恢复，撤销运行态失联提示
      state.gotProgress = true;
      bumpProgress(0.95);
      var prog = d.progress === null || d.progress === undefined ? null : Number(d.progress);
      updateLoadingUi(String(d.stage || ''), prog);
      if ((prog !== null && Number.isFinite(prog) && prog >= 1) || /^(ready|done|完成|就绪)$/i.test(String(d.stage || ''))) {
        sceneReady();
      }
      return;
    }

    if (d.kind === 'heartbeat') {
      state.heartbeatAt = Date.now();
      if (state.runtimeGoneAt || state.runtimeWarned) clearRuntimeWarn(); // 心跳恢复，撤销运行态失联提示
      bumpProgress(0.95);
      // 场景压根没报 loading 进度：SDK 握手完成后给 3 秒宽限，仍无进度就收起加载层
      // （不判死、不催；真卡住会由后续心跳丢失触发看门狗）
      if (d.state === 'ready' && !state.readyShown && !state.gotProgress && !state.errorShown) {
        if (!host.noProgressHide) {
          host.noProgressHide = setTimeout(function () {
            if (!state.readyShown && !state.gotProgress && !state.errorShown && !state.dead) sceneReady();
          }, 3000);
        }
      }
      return;
    }

    if (d.kind === 'scene-error') {
      // 场景自己报的错：原文显示，不改写成平台统一的「加载失败」
      showHostError(PlayerText.t("场景报告错误") + (d.code ? '（' + String(d.code) + '）' : ''), String(d.message || PlayerText.t("场景未提供错误说明")));
      return;
    }

    if (d.kind === 'esc') {
      handleEsc(d);
      return;
    }

    if (d.kind === 'quality-report') {
      return; // 场景自报的画质事实：只接收，不据此下命令
    }
  });

  async function handleRpc(id, method, params, source) {
    try {
      switch (method) {
        case 'init': {
          bumpProgress(0.9);
          var initPayload = buildInitPayload();
          // 已领过的奖励 ruleKey，随 init 一次送达，作品据此隐藏已领宝箱（刷新不再撞 409）
          try {
            var mineInit = await apiFetch('/api/scene/rewards/mine');
            initPayload.claimedRewardKeys = (mineInit && mineInit.ruleKeys) || [];
          } catch (e) { initPayload.claimedRewardKeys = []; }
          initPayload.locale = PlayerText.locale();
          reply(source, id, true, initPayload);
          return;
        }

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
          // 保存后顺手查一次待领取奖励（作品申请过奖励时，保存后给用户一个领取入口）
          refreshPendingRewards();
          return;
        }
        case 'reward.request': {
          var rw = await apiFetch('/api/scene/rewards/request', { method: 'POST', body: { ruleKey: String(params.ruleKey || '') } });
          upsertPendingReward(rw);
          reply(source, id, true, {
            pending: true, claimId: rw.claimId, ruleKey: rw.ruleKey, title: PlayerText.content('reward', rw.title),
            desc: PlayerText.content('reward', rw.desc) || null, expiresAt: rw.expiresAt, deduped: !!rw.deduped
          });
          return;
        }
        case 'reward.mine': {
          var mine = await apiFetch('/api/scene/rewards/mine');
          reply(source, id, true, { ruleKeys: (mine && mine.ruleKeys) || [] });
          return;
        }
        case 'reward.claim': {
          // 作品在 PointerLock / 手机无鼠标场景，用按键通知外壳领当前待领取奖励（等价用户点「领取」）
          var list = visiblePendingRewards();
          var target = null;
          if (params.ruleKey) {
            for (var ci = 0; ci < list.length; ci++) {
              if (list[ci].ruleKey === params.ruleKey) { target = list[ci]; break; }
            }
          } else if (list.length) target = list[0];
          if (target) {
            await claimReward(target.claimId);
            reply(source, id, true, { claimed: true, claimId: target.claimId });
          } else {
            reply(source, id, false, { code: 'NO_PENDING', message: PlayerText.t("当前没有可领取的奖励") });
          }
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

        case 'exitScene': {
          reply(source, id, true, { ok: true });
          setTimeout(function () { exitScene(); }, 60);
          return;
        }

        case 'sync.join': {
          if (!state.token) { reply(source, id, false, { code: 'AUTH_REQUIRED', message: PlayerText.t("未登录，无法加入同场房间") }); return; }
          var _roomId = String(params.roomId || 'default');
          ensureSceneWs();
          if (!sceneWs) {
            reply(source, id, false, { code: 'OFFLINE', message: PlayerText.t("同场服务不可用，请稍后重试") });
            return;
          }
          if (sceneWs.readyState === WebSocket.OPEN) {
            sceneWsRoom = _roomId;
            sceneWsSend({ type: 'join', payload: { roomId: _roomId, opts: params.opts || {} } });
            reply(source, id, true, { ack: true });
          } else {
            // CONNECTING：排队，onopen 后补发
            sceneWsPending.push({ source: source, id: id, roomId: _roomId, opts: params.opts || {} });
          }
          return;
        }
        case 'sync.leave': {
          sceneWsSend({ type: 'leave' });
          reply(source, id, true, { ok: true });
          return;
        }
        case 'sync.send': {
          if (!sceneWsSend({ type: 'state', payload: { state: params.state } })) {
            reply(source, id, false, { code: 'OFFLINE', message: PlayerText.t("尚未加入同场房间") });
            return;
          }
          reply(source, id, true, { ok: true });
          return;
        }
        case 'sync.chat': {
          if (!sceneWsSend({ type: 'chat', payload: { text: params.text } })) {
            reply(source, id, false, { code: 'OFFLINE', message: PlayerText.t("尚未加入同场房间") });
            return;
          }
          reply(source, id, true, { ok: true });
          return;
        }

        case 'teleport.options': {
          var r11 = await apiFetch('/api/scene/teleport/options');
          reply(source, id, true, { genesis: r11.genesis, scenes: r11.scenes || [], worlds: r11.worlds || [] });
          return;
        }
        case 'teleport.go': {
          var o = params.opts || {};
          var url = await prepareTravel({
            scene: params.scene, worldId: params.worldId, worldUrl: params.worldUrl, data: o.data, position: o.position
          });
          // 作品只收到结果。不能将含有传送凭证的 URL 交给 iframe。
          reply(source, id, true, { success: true });
          setTimeout(function () { followTravel(url); }, 80);
          return;
        }

        default:
          reply(source, id, false, { code: 'UNSUPPORTED', message: PlayerText.t("暂不支持该能力：") + method });
      }
    } catch (e) {
      reply(source, id, false, { code: e.code || 'ERROR', message: e.message || PlayerText.t("请求失败") });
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
      setMsg(e.message || PlayerText.t("登录失败"));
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
      setMsg(e.message || PlayerText.t("注册失败"));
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
      setMsg(e.message || PlayerText.t("游客进入失败"));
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
          '<div style="font-size: 48px; margin-bottom: 15px;">📭</div><div data-pt="游客身份没有背包">' + PlayerText.t("游客身份没有背包") + '</div>' +
          '<div style="font-size: 12px; margin-top: 10px;" data-pt="登录创世账号后，在世界里获得的奖励会出现在这里">' + PlayerText.t("登录创世账号后，在世界里获得的奖励会出现在这里") + '</div></div>';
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
      listEl.innerHTML = '<div style="grid-column: 1 / -1; text-align: center; padding: 40px;"><div style="font-size: 32px; margin-bottom: 10px;">⏳</div><div data-pt="加载中...">' + PlayerText.t("加载中...") + '</div></div>';
    }
    try {
      var data = await apiFetch('/api/scene/inventory');
      var items = (data && data.items) || [];
      renderInventoryItems(items);
      updateInventoryStats(items);
    } catch (e) {
      if (listEl) {
        listEl.innerHTML = '<div style="grid-column: 1 / -1; text-align: center; padding: 40px; color: #ff4444;"><div style="font-size: 32px; margin-bottom: 10px;">❌</div><div>' + PlayerText.t("加载失败：") + esc(e.message || PlayerText.t("请重试")) + '</div></div>';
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
          '<div data-pt="背包空空如也">' + PlayerText.t("背包空空如也") + '</div>' +
          '<div style="font-size: 12px; margin-top: 10px;" data-pt="在虚拟世界中探索，获得丰厚奖励！">' + PlayerText.t("在虚拟世界中探索，获得丰厚奖励！") + '</div>' +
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
        '<div class="inventory-item-name">' + PlayerText.contentHtml('reward', item.reward_name, '未知物品') + '</div>' +
        '<div class="inventory-item-desc">' + PlayerText.labelHtml(item.is_used ? '已使用' : '未使用') + '</div>';
      FederationTravel.labelVoucher(itemEl, item);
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
    var safeUrl = !item.legacy_external && /^https?:\/\//i.test(String(item.platform_url || '')) ? item.platform_url : '';
    var acquired = item.acquired_at ? new Date(item.acquired_at).toLocaleString(PlayerText.locale()) : '-';
    modal.innerHTML =
      '<div style="background: rgba(0, 0, 0, 0.95); border: 3px solid #ffc107; border-radius: 15px; padding: 30px; max-width: 400px; width: 90%; box-sizing:border-box; max-height:90vh; overflow:auto; overflow-wrap:anywhere; color: #ffc107; font-family: \'Courier New\', monospace;">' +
        '<div data-voucher-origin style="text-align: center; margin-bottom: 20px;">' +
          '<div style="font-size: 48px; margin-bottom: 10px;">🎁</div>' +
          '<div style="font-size: 20px; font-weight: bold;">' + PlayerText.contentHtml('reward', item.reward_name, '未知物品') + '</div>' +
        '</div>' +
        '<div style="background: rgba(255, 193, 7, 0.1); border-radius: 8px; padding: 15px; margin-bottom: 20px;">' +
          '<div style="margin-bottom: 10px;"><span style="color: #888;" data-pt="描述：">' + PlayerText.t("描述：") + '</span><span style="color: #ffeb3b;">' + PlayerText.rewardDescHtml(item) + '</span></div>' +
          '<div style="margin-bottom: 10px;"><span style="color: #888;" data-pt="状态：">' + PlayerText.t("状态：") + '</span><span style="color: ' + (item.is_used ? '#888' : '#00ff00') + ';">' + PlayerText.labelHtml(item.is_used ? '已使用' : '未使用') + '</span></div>' +
          '<div style="margin-bottom: 10px;"><span style="color: #888;" data-pt="获得时间：">' + PlayerText.t("获得时间：") + '</span><span>' + esc(acquired) + '</span></div>' +
          (safeUrl ? '<div style="margin-bottom: 10px;"><span style="color: #888;" data-pt="兑换平台：">' + PlayerText.t("兑换平台：") + '</span><a href="' + esc(safeUrl) + '" target="_blank" rel="noopener" style="color: #00ffff;" data-pt="点击访问">' + PlayerText.t("点击访问") + '</a></div>' : '') +
          (item.code ? '<div style="margin-top: 15px; padding: 10px; background: rgba(0, 0, 0, 0.5); border-radius: 5px;"><div style="color: #888; font-size: 11px; margin-bottom: 5px;" data-pt="兑换码：">' + PlayerText.t("兑换码：") + '</div><div style="font-size: 18px; font-weight: bold; color: #00ff00; letter-spacing: 2px;">' + esc(item.code) + '</div></div>' : '') +
        '</div>' +
        '<div style="display: flex; gap: 10px;">' +
          ((!item.is_used && item.code) ? '<button id="copy-code-btn" style="flex: 1; padding: 12px; background: #00ff00; color: #000; border: none; border-radius: 5px; font-weight: bold; cursor: pointer; font-family: \'Courier New\', monospace;" data-pt="📋 复制兑换码">' + PlayerText.t("📋 复制兑换码") + '</button>' : '') +
          '<button id="close-detail-btn" style="flex: 1; padding: 12px; background: transparent; color: #ffc107; border: 2px solid #ffc107; border-radius: 5px; font-weight: bold; cursor: pointer; font-family: \'Courier New\', monospace;" data-pt="关闭">' + PlayerText.t("关闭") + '</button>' +
        '</div>' +
      '</div>';
    FederationTravel.labelVoucher(modal.querySelector('[data-voucher-origin]'), item, true);
    document.body.appendChild(modal);

    var copyBtn = modal.querySelector('#copy-code-btn');
    if (copyBtn && item.code) {
      copyBtn.addEventListener('click', () => FederationTravel.copyCode(copyBtn, item.code));
    }
    var closeBtn = modal.querySelector('#close-detail-btn');
    if (closeBtn) closeBtn.addEventListener('click', function () { modal.remove(); });
    modal.addEventListener('click', function (e) { if (e.target === modal) modal.remove(); });
  }

  async function openTeleportPanel() {
    openPanel('🌐 ' + PlayerText.t("传送"));
    $('panelBody').innerHTML = '<div class="panel-empty" data-pt="加载中…">' + PlayerText.t("加载中…") + '</div>';
    try {
      var opt = await apiFetch('/api/scene/teleport/options');
      var scenes = opt.scenes || [];
      var worlds = opt.worlds || [];
      var html = '<div class="tp-sub">' + PlayerText.t("本地 / 站内（") + (1 + scenes.length) + '）</div>';
      // 主世界：整行金色突出卡片（主要去处，优先级最高）
      html += '<div class="tp-main">' +
        '<span class="tp-main-ico"><svg viewBox="0 0 24 24" fill="none" stroke="#ffd97f" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11l9-7 9 7"/><path d="M5 10v9h14v-9"/><path d="M10 19v-5h4v5"/></svg></span>' +
        '<div class="tp-main-tx"><b>' + PlayerText.contentHtml('scene', opt.genesis?.name, '创世主世界') + '</b><span class="tp-badge" data-pt="主世界">' + PlayerText.t("主世界") + '</span>' +
        '<small data-pt="回到原 3D 创世世界 · 主场景">' + PlayerText.t("回到原 3D 创世世界 · 主场景") + '</small></div>' +
        '<button class="tp-btn tp-btn-gold" type="button" data-tp-genesis="1" data-pt="传送">' + PlayerText.t("传送") + '</button></div>';
      // 其余小世界：两列紧凑网格，不突出
      if (scenes.length) {
        html += '<div class="tp-grid">';
        scenes.forEach(function (sc) {
          html += '<div class="tp-cell"><div class="tx"><b>' + PlayerText.contentHtml('scene', sc.name) + '</b><small>' + esc(sc.slug) + '</small></div>' +
            '<button class="tp-btn" type="button" data-tp-scene="' + esc(sc.slug) + '" data-pt="传送">' + PlayerText.t("传送") + '</button></div>';
        });
        html += '</div>';
      } else {
        html += '<div class="tp-empty" data-pt="本世界暂无其它已上传的作品">' + PlayerText.t("本世界暂无其它已上传的作品") + '</div>';
      }

      html += '<div class="tp-div"></div><div class="tp-sub">' + PlayerText.t("跨世界（联邦）（") + worlds.length + '）</div>';
      if (!worlds.length) {
        html += '<div class="tp-empty" data-pt="还没有已握手的世界：去创世后台「联邦与传送」和对方世界建立信任后，这里就会出现。">' + PlayerText.t("还没有已握手的世界：去创世后台「联邦与传送」和对方世界建立信任后，这里就会出现。") + '</div>';
      } else {
        html += '<div class="tp-grid">';
        worlds.forEach(function (w) {
          html += '<div class="tp-cell"><div class="tx"><b>' + esc(w.worldName || w.worldId) + '</b><small>' + esc(w.worldUrl || '') + '</small></div>' +
            '<button class="tp-btn" type="button" data-tp-world="' + esc(w.worldId) + '" data-pt="传送">' + PlayerText.t("传送") + '</button></div>';
        });
        html += '</div>';
      }
      $('panelBody').innerHTML = html;
    } catch (e) {
      $('panelBody').innerHTML = '<div class="panel-empty">' + PlayerText.t("读取传送列表失败：") + esc(e.message || e) + '</div>';
    }
  }

  // 旧世界的主世界从签名中的模板引用加载角色。只取外壳中当前玩家选择的模型。
  function selectedTravelModel() {
    if (!state.user?.id || read('userId') !== String(state.user.id)) return null;
    const local = read('selectedTemplateId');
    const templateId = local || read('fedSourceTemplateId');
    const sourceWorldUrl = local ? location.origin : read('fedSourceWorldUrl');
    const model = read('selectedTemplateGlbUrl');
    let glbUrl = null;
    if (model && model !== 'null') {
      try {
        const u = new URL(model, location.origin);
        if (['http:', 'https:'].includes(u.protocol) && !u.username && !u.password) glbUrl = u.href;
      } catch (_) { /* 仍可通过模板引用回源 */ }
    }
    const templateRef = templateId && sourceWorldUrl ? { sourceWorldUrl, templateId } : null;
    return templateRef || glbUrl ? {
      templateRef, glbUrl, sourceWorldUrl: location.origin,
      templateName: read('selectedTemplateName'), modelHeight: read('selectedTemplateHeight')
    } : null;
  }

  async function prepareTravel(body) {
    const remote = Boolean(body.worldId || body.worldUrl);
    let url;
    if (remote) {
      url = await FederationTravel.prepareRemote(body.worldUrl, body.worldId, (allowLegacyAccount, allowLegacyInventoryView, allowLegacyDirect) =>
        apiFetch('/api/scene/teleport/prepare', { method: 'POST', body: {
          ...body, travelVersion: 2, allowLegacyAccount, allowLegacyInventoryView,
          allowLegacyDirect: allowLegacyDirect || undefined, allowLegacyBagCopy: allowLegacyInventoryView || undefined,
          characterConfig: allowLegacyAccount ? selectedTravelModel() : null
        } }), null, state.isGuest ? null : state.user?.id || null);
    } else {
      const data = await apiFetch('/api/scene/teleport/prepare', { method: 'POST', body: body });
      if (/^\/(?:world|play\/[a-z0-9-]+)$/.test(data.url)) url = data.url;
      else throw new ApiError('BAD_REQUEST', PlayerText.t('传送失败：缺少目标地址'));
    }
    if (!url) throw new ApiError('CANCELLED', PlayerText.locale() === 'en-US' ? 'Teleport cancelled.' : '已取消传送。');
    return url;
  }

  function followTravel(url) {
    // 同源作品覆盖层跨世界时替换主窗口，避免在嵌套页面中加载另一站。
    if (window.parent !== window && /^https?:/.test(url)) {
      try {
        if (window.parent.location.origin === location.origin) {
          window.parent.location.href = url;
          return;
        }
      } catch (_) { /* 非同源宿主留在当前窗口 */ }
    }
    location.href = url;
  }

  async function doTeleport(body) {
    panelMsg(PlayerText.t("正在准备传送…"));
    try {
      followTravel(await prepareTravel(body));
    } catch (e) {
      panelMsg(FederationTravel.errorMessage(e));
    }
  }

  // ==================== 场景奖励：待领取条（作品申请 → 用户点「领取」→ 入背包） ====================
  // 作品（不可信）只能申请；这里展示 + 用户点击后才调 claim，服务端认领券写 player_inventory。

  function upsertPendingReward(r) {
    if (!r || !r.claimId) return;
    for (var i = 0; i < state.pendingRewards.length; i++) {
      if (state.pendingRewards[i].claimId === r.claimId) {
        state.pendingRewards[i] = Object.assign({}, state.pendingRewards[i], r);
        renderRewardBar();
        return;
      }
    }
    state.pendingRewards.push(r);
    renderRewardBar();
  }

  function visiblePendingRewards() {
    return state.pendingRewards.filter(function (x) { return !state.rewardDismissed[x.claimId]; });
  }

  function renderRewardBar() {
    var bar = $('rewardBar');
    if (!bar) return;
    var list = visiblePendingRewards();
    if (!list.length) {
      bar.style.display = 'none';
      state.currentRewardId = null;
      return;
    }
    var next = list[0];
    state.currentRewardId = next.claimId;
    $('rewardBarText').textContent = '🎁 ' + (PlayerText.content('reward', next.title) || PlayerText.t('奖励')) + ' ' + PlayerText.t("待领取") + (list.length > 1 ? PlayerText.t("（共") + ' ' + list.length + ' ' + PlayerText.t("个）") : '');
    $('rewardBarText').title = PlayerText.content('reward', next.desc) || '';
    var btn = $('rewardBarClaim');
    if (btn) { btn.disabled = false; btn.textContent = PlayerText.t("领取"); }
    bar.style.display = 'flex';
  }

  async function refreshPendingRewards() {
    if (!state.token || state.isGuest) {
      state.pendingRewards = [];
      renderRewardBar();
      return;
    }
    try {
      var r = await apiFetch('/api/scene/rewards/pending');
      state.pendingRewards = (r && r.items) || [];
      renderRewardBar();
    } catch (e) { /* 查询失败不影响作品 */ }
  }

  async function claimReward(claimId) {
    if (!claimId) return;
    var btn = $('rewardBarClaim');
    if (btn) { btn.disabled = true; btn.textContent = PlayerText.t("领取中…"); }
    try {
      var r = await apiFetch('/api/scene/rewards/' + enc(claimId) + '/claim', { method: 'POST', body: {} });
      state.pendingRewards = state.pendingRewards.filter(function (x) { return x.claimId !== claimId; });
      renderRewardBar();
      var nm = PlayerText.content('reward', (r.item && r.item.rewardName) || r.title) || PlayerText.t("奖励");
      if (r.pending) showToast(PlayerText.locale() === 'en-US'
        ? 'Saved here. Delivery to your home inventory is pending.' : '奖励已存当地，等待同步到家园。');
      else showToast('🎉 ' + PlayerText.t("已领取「") + nm + PlayerText.t("」，已放入背包") + ' 🎒');
      var invPage = document.getElementById('inventory-page');
      if (invPage && invPage.style.display === 'flex') loadInventoryData();
    } catch (e) {
      if (btn) { btn.disabled = false; btn.textContent = PlayerText.t("领取"); }
      if (e && (e.code === 'CLAIM_EXPIRED' || e.code === 'NOT_FOUND')) {
        state.pendingRewards = state.pendingRewards.filter(function (x) { return x.claimId !== claimId; });
        renderRewardBar();
        refreshPendingRewards();
      }
      showToast(PlayerText.t("领取失败：") + ((e && e.message) || e));
    }
  }

  function dismissReward(claimId) {
    if (!claimId) return;
    state.rewardDismissed[claimId] = true;
    renderRewardBar();
  }

  var _rbClaim = $('rewardBarClaim');
  if (_rbClaim) _rbClaim.addEventListener('click', function () { claimReward(state.currentRewardId); });
  var _rbLater = $('rewardBarLater');
  if (_rbLater) _rbLater.addEventListener('click', function () { dismissReward(state.currentRewardId); });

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

  function showToast(text, duration = 2200) {
    var t = document.createElement('div');
    t.textContent = text;
    t.style.cssText = 'position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:5000;background:rgba(12,16,24,.92);color:#e8f1ff;border:1px solid #2b3d5c;border-radius:999px;padding:8px 18px;font-size:13px;max-width:80vw;text-align:center;';
    document.body.appendChild(t);
    setTimeout(function () { try { t.remove(); } catch (e) {} }, duration);
  }

  async function openProfilePanel() {
    var profilePage = document.getElementById('profile-page');
    if (!profilePage) return;
    closePanel();
    closeInventoryPage();
    if (state.isGuest) { showToast(PlayerText.t("游客身份没有个人资料，请登录创世账号")); return; }
    profilePage.style.display = 'flex';
    var navFirst = document.querySelector('#profile-nav button[data-page="0"]');
    if (navFirst) navFirst.click();
    await loadProfileData();
  }

  function closeProfilePanel() {
    window.HomeProfile?.close();
    var profilePage = document.getElementById('profile-page');
    if (profilePage) profilePage.style.display = 'none';
  }

  async function loadProfileData() {
    const token = state.token;
    await Promise.all([loadProfileTemplates(), HomeProfile.open({
      read: () => apiFetch('/api/scene/profile'),
      write: body => {
        if (token !== state.token) throw new Error(PlayerText.t('请重新登录'));
        return apiFetch('/api/scene/profile', { method: 'PUT', body });
      },
      updatePublic(name, bio) {
        if (state.character) Object.assign(state.character, { name, bio });
        if (state.user) state.user.nickname = name;
        updateHud();
      },
      close: closeProfilePanel
    })]);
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
      var infoEl = document.getElementById('template-selected-info');
      var cur = localStorage.getItem('selectedTemplateId');
      if (infoEl) infoEl.innerHTML = '';
      if (!templates.length) {
        grid.innerHTML = '<div class="panel-empty" style="grid-column:1/-1" data-pt="暂无可用角色模板">' + PlayerText.t("暂无可用角色模板") + '</div>';
        return;
      }
      templates.forEach(function (tpl) {
        var el = document.createElement('div');
        el.className = 'template-option';
        if (cur && cur === String(tpl.id)) {
          el.classList.add('on');
          if (infoEl) infoEl.innerHTML = PlayerText.templateInfoHtml(tpl);
        }
        el.innerHTML = '<div class="pf-tpl-thumb">' + esc(tpl.icon || '🎭') + '</div><div class="pf-tpl-name">' + PlayerText.contentHtml('character', tpl.name, '未命名') + '</div>';
        el.addEventListener('click', function () { selectProfileTemplate(tpl, el); });
        grid.appendChild(el);
      });
    } catch (e) {
      if (loadingEl) loadingEl.style.display = 'none';
      if (grid) grid.innerHTML = '<div class="panel-empty" style="grid-column:1/-1" data-pt="加载模板失败">' + PlayerText.t("加载模板失败") + '</div>';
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
    if (infoEl) infoEl.innerHTML = PlayerText.templateInfoHtml(tpl);
    showToast(PlayerText.t("已选择角色模板：") + PlayerText.content('character', tpl.name || ''));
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

  $('hudUser').addEventListener('click', openProfilePanel);
  var _hudBack = $('hudBack'); if (_hudBack) _hudBack.addEventListener('click', askExit);
  var _giveUp = $('giveUpBtn'); if (_giveUp) _giveUp.addEventListener('click', askExit);
  var _errRetry = $('errRetry'); if (_errRetry) _errRetry.addEventListener('click', retryScene);
  var _errBack = $('errBack'); if (_errBack) _errBack.addEventListener('click', exitScene);
  var _rwRetry = $('runtimeWarnRetry'); if (_rwRetry) _rwRetry.addEventListener('click', function () { clearRuntimeWarn(); retryScene(); });
  (function bindProfilePanel() {
    var b = document.getElementById('profile-close-btn'); if (b) b.addEventListener('click', closeProfilePanel);
    b = document.getElementById('back-to-world-btn'); if (b) b.addEventListener('click', closeProfilePanel);
    b = document.getElementById('logout-btn'); if (b) b.addEventListener('click', doLogout);
    b = document.getElementById('portal-manager-btn'); if (b) b.addEventListener('click', function () { closeProfilePanel(); openTeleportPanel(); });
    initProfileTabsShell();
  })();

  // ==================== 启动 ====================
  function updateLanguage() {
    const lang = PlayerText.locale();
    $('play-locale').textContent = lang === 'zh-CN' ? 'English' : '中文';
    for (const attr of ['data-i18n', 'data-i18n-placeholder', 'data-i18n-title']) {
      document.querySelectorAll('[' + attr + ']').forEach(el => {
        const key = el.getAttribute(attr);
        const value = window.i18n.t(key);
        if (value && value !== key) el[attr === 'data-i18n' ? 'textContent' : attr.slice(10)] = value;
      });
    }
    if (state.cfg) {
      const name = PlayerText.content('scene', state.cfg.name);
      document.title = name + ' · ' + PlayerText.t('创世');
      $('sceneName').textContent = name;
      $('sceneSub').textContent = PlayerText.t(state.cfg.authMode === 'required' ? '该作品需要登录后进入' : '登录后进入作品，或使用游客身份');
    } else {
      document.title = PlayerText.t('创世') + ' · ' + PlayerText.t('作品');
      $('sceneName').textContent = PlayerText.t('作品');
      $('sceneSub').textContent = PlayerText.t('登录后进入作品');
    }
    if ($('hud').style.display === 'flex') updateHud();
    if (state.pendingRewards.length && !$('rewardBarClaim').disabled) renderRewardBar();
    if (iframe?.contentWindow) iframe.contentWindow.postMessage({ __genesis: 1, kind: 'locale', locale: lang }, '*');
  }
  window.addEventListener('genesis:locale', updateLanguage);
  $('play-locale').onclick = async () => {
    const locale = PlayerText.locale() === 'zh-CN' ? 'en-US' : 'zh-CN';
    if (await window.i18n.setLocaleLocal(locale) && window.parent !== window) {
      window.parent.postMessage({ __genesisHost: 1, kind: 'locale', locale }, location.origin);
    }
  };
  async function startShell() {
    try { await window.i18n.init(); }
    finally { boot(); }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startShell, { once: true });
  else startShell();
})();

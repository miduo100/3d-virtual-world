/**
 * genesis-sdk.js — AI 作品接入 SDK（v0.1 · 2026-12-15）
 * 契约：docs/创世作品接入规范.md §3
 *
 * 用法（作品页 <head> 里一行，必须在作品脚本之前）：
 *   <script src="/sdk/genesis-sdk.js"></script>
 *
 * 工作方式：
 *   - 在外壳页的 sandbox iframe 里（无 allow-same-origin，拿不到登录态）：
 *     所有能力通过 postMessage 请外壳页代办（/api/scene/*）
 *   - 被单独打开（没有外壳）：Promise 全部拒绝（code=OFFLINE），ready 仍会 resolve 一个
 *     standalone 上下文 —— 作品应降级为纯单机继续可玩
 *
 * 注意：本文件是「不可信作品页」与「平台」之间唯一的桥；任何 token / 主世界接口都不在这里出现。
 */
(function () {
  'use strict';
  if (window.Genesis) return;

  var VERSION = '0.2.0';
  var RPC_TIMEOUT_MS = 15000;

  var embedded = false;
  try { embedded = window.parent !== window && !!window.parent; } catch (e) { embedded = true; }

  var _seq = 0;
  var _pending = {};
  var _events = {};
  var _syncRooms = {};      // roomId -> room（P1.5 同场）
  var _lsShim = null;      // 仅 sandbox 里 localStorage 不可用时创建
  var _ssShim = null;

  function makeErr(code, message) {
    var e = new Error(message || code || 'ERROR');
    e.code = code || 'ERROR';
    return e;
  }

  function cloneJson(v) {
    if (v === undefined) return undefined;
    return JSON.parse(JSON.stringify(v));
  }

  // ==================== liveness: localStorage / sessionStorage 垫片 ====================
  // sandbox iframe（不透明源）里访问 localStorage 会抛 SecurityError，很多现成作品启动即读它。
  // 这里在 SDK 加载时（已插在 <head> 最前）换成内存实现：
  //   - localStorage 变化会防抖写回云存档槽 __ls_local（换设备/刷新可恢复，best-effort）
  //   - sessionStorage 仅内存
  // 注意：只垫「被隔离的 sandbox」；外壳页本身不加载本 SDK，不受影响。

  function createMemoryStorage(store) {
    return {
      getItem: function (k) { k = String(k); return Object.prototype.hasOwnProperty.call(store.data, k) ? store.data[k] : null; },
      setItem: function (k, v) { store.data[String(k)] = String(v); store.schedule(); },
      removeItem: function (k) { delete store.data[String(k)]; store.schedule(); },
      clear: function () { store.data = {}; store.schedule(); },
      key: function (i) { var ks = Object.keys(store.data); return i >= 0 && i < ks.length ? ks[i] : null; },
      get length() { return Object.keys(store.data).length; }
    };
  }

  function makeShim(persist) {
    var st = { data: {}, timer: null };
    st.schedule = function () {
      if (!persist) return;
      clearTimeout(st.timer);
      st.timer = setTimeout(function () {
        if (!embedded) return;
        bridgeCall('save', { slot: '__ls_local', data: st.data }).catch(function () {});
      }, 800);
    };
    var api = createMemoryStorage(st);
    return { api: api, st: st };
  }

  function storageUsable(name) {
    try { var s = window[name]; return !!s && typeof s.getItem === 'function'; } catch (e) { return false; }
  }

  function installStorageShims() {
    if (!embedded) return;
    if (!storageUsable('localStorage')) {
      _lsShim = makeShim(true);
      try {
        Object.defineProperty(window, 'localStorage', { configurable: true, get: function () { return _lsShim.api; } });
      } catch (e) { try { window.localStorage = _lsShim.api; } catch (e2) {} }
    }
    if (!storageUsable('sessionStorage')) {
      _ssShim = makeShim(false);
      try {
        Object.defineProperty(window, 'sessionStorage', { configurable: true, get: function () { return _ssShim.api; } });
      } catch (e) { try { window.sessionStorage = _ssShim.api; } catch (e2) {} }
    }
  }
  installStorageShims();

  // ==================== RPC ====================

  function bridgeCall(method, params) {
    return new Promise(function (resolve, reject) {
      if (!embedded) return reject(makeErr('OFFLINE', '未在外壳页内运行（单机模式）'));
      var id = ++_seq;
      _pending[id] = { resolve: resolve, reject: reject };
      try {
        window.parent.postMessage({ __genesis: 1, kind: 'rpc', id: id, method: method, params: params || {} }, '*');
      } catch (e) {
        delete _pending[id];
        return reject(makeErr('OFFLINE', '无法连接外壳页'));
      }
      setTimeout(function () {
        if (_pending[id]) { delete _pending[id]; reject(makeErr('TIMEOUT', '请求超时')); }
      }, RPC_TIMEOUT_MS);
    });
  }

  window.addEventListener('message', function (ev) {
    var d = ev.data;
    if (!d || typeof d !== 'object' || d.__genesis !== 1) return;
    if (d.kind === 'locale') {
      if (!embedded || ev.source !== window.parent || !['en-US','zh-CN'].includes(d.locale)) return;
      context.locale = d.locale;
      emit('locale', d.locale);
    } else if (d.kind === 'rpc-result') {
      var p = _pending[d.id];
      if (!p) return;
      delete _pending[d.id];
      if (d.ok) p.resolve(d.result);
      else p.reject(makeErr((d.error && d.error.code) || 'ERROR', (d.error && d.error.message) || '请求失败'));
    } else if (d.kind === 'sync-event') {
      var room = _syncRooms[d.roomId];
      if (!room) return;
      var ev = d.event;
      var data = d.data || {};
      if (ev === 'joined') {
        room.self = data.self || null;
        room.players = data.players || [];
        room.maxPlayers = data.maxPlayers;
      } else if (ev === 'player_joined') {
        if (!room.players.some(function (x) { return x.playerId === data.playerId; })) {
          room.players.push({ playerId: data.playerId, name: data.name, isGuest: data.isGuest, state: data.state || null });
        }
      } else if (ev === 'player_left') {
        room.players = room.players.filter(function (x) { return x.playerId !== data.playerId; });
      } else if (ev === 'state') {
        var target = room.players.find(function (x) { return x.playerId === data.playerId; });
        if (target) target.state = data.state;
      }
      var list = room._events[ev] || [];
      for (var i = 0; i < list.length; i++) {
        try { list[i](data); } catch (e) { /* 场景回调异常不影响 SDK */ }
      }
    } else if (d.kind === 'event') {
      var list = _events[d.name] || [];
      for (var i = 0; i < list.length; i++) {
        try { list[i](d.data); } catch (e) { /* 作品回调异常不影响 SDK */ }
      }
    }
  });

  // ==================== 宿主事件（加载进度 / 心跳 / 错误 / 退出） ====================

  function postHost(kind, payload) {
    if (!embedded) return;
    try {
      var msg = { __genesis: 1, kind: kind };
      if (payload) for (var k in payload) if (Object.prototype.hasOwnProperty.call(payload, k)) msg[k] = payload[k];
      window.parent.postMessage(msg, '*');
    } catch (e) { /* ignore */ }
  }

  // 心跳独立于 rAF：场景下载大资源 / 切后台时 rAF 会停，setInterval 仍能告诉宿主「还活着」
  var _hbState = 'loading';
  function sendHeartbeat() { postHost('heartbeat', { state: _hbState, t: Date.now() }); }
  setInterval(sendHeartbeat, 1000);
  sendHeartbeat();

  // Esc：指针锁状态由浏览器自己释放；回到未锁定时 SDK 上报宿主 → 宿主二次确认退出
  window.addEventListener('keydown', function (ev) {
    if (ev && ev.key === 'Escape') postHost('esc', { pointerLocked: !!document.pointerLockElement });
  });

  // ==================== 状态 ====================

  var context = {
    locale: /^en\b/i.test(window.navigator?.language || '') ? 'en-US' : 'zh-CN',
    scene: null, world: null, authMode: 'none', isGuest: false,
    user: null, character: null, arrival: null, standalone: true
  };

  function emit(name, data) {
    var list = _events[name] || [];
    for (var i = 0; i < list.length; i++) {
      try { list[i](data); } catch (e) { /* ignore */ }
    }
  }

  function applyContext(ctx) {
    if (!ctx || typeof ctx !== 'object') return context;
    context = {
      locale: ['en-US','zh-CN'].includes(ctx.locale) ? ctx.locale : context.locale,
      scene: ctx.scene || null,
      world: ctx.world || null,
      authMode: ctx.authMode || (ctx.scene && ctx.scene.authMode) || 'none',
      isGuest: !!ctx.isGuest,
      user: ctx.user || null,
      character: ctx.character || null,
      arrival: ctx.arrival || null,
      claimedRewardKeys: ctx.claimedRewardKeys || [],
      standalone: false
    };
    return context;
  }

  var ready = embedded
    ? bridgeCall('init', {}).then(function (ctx) {
        // 握手完成即算「宿主侧已就绪」：场景若完全不报 loading 进度，宿主会在短暂宽限后直接展示画面
        // （不判死、不催；场景若报进度，宿主以进度到 100% 为准）
        _hbState = 'ready';
        applyContext(ctx);
        // 垫片：把上次存下的 localStorage 内容灌回来（失败忽略）
        if (_lsShim) {
          return bridgeCall('load', { slot: '__ls_local' }).then(function (data) {
            if (data && typeof data === 'object' && !Array.isArray(data)) {
              Object.keys(data).forEach(function (k) {
                if (!Object.prototype.hasOwnProperty.call(_lsShim.st.data, k)) _lsShim.st.data[k] = String(data[k]);
              });
            }
          }).catch(function () {}).then(function () { return context; });
        }
        return context;
      }).catch(function () {
        // 外壳没应答：降级为单机，ready 仍 resolve
        return context;
      })
    : Promise.resolve(context);

  // ==================== 对外 API ====================

  function rpc(method, params) {
    return bridgeCall(method, params);
  }

  function on(event, cb) {
    if (typeof cb !== 'function') return function () {};
    (_events[event] = _events[event] || []).push(cb);
    return function () {
      var list = _events[event] || [];
      var i = list.indexOf(cb);
      if (i >= 0) list.splice(i, 1);
    };
  }

  var Genesis = {
    version: VERSION,
    ready: ready,
    get context() { return context; },
    get user() { return context.user; },
    get character() { return context.character; },
    get isGuest() { return context.isGuest; },
    get standalone() { return context.standalone; },
    get arrival() { return context.arrival; },

    on: on,

    // -------- 加载阶段协议（Scene Host） --------
    loading: function (info) {
      info = info || {};
      var p = info.progress === undefined || info.progress === null ? null : Number(info.progress);
      if (p !== null && Number.isFinite(p)) p = Math.max(0, Math.min(1, p));
      var stage = info.stage === undefined || info.stage === null ? '' : String(info.stage);
      if ((p !== null && p >= 1) || /^(ready|done|完成|就绪)$/i.test(stage)) _hbState = 'ready';
      postHost('progress', { stage: stage, progress: p });
      emit('loading', { stage: stage, progress: p });
    },

    // 场景自己报错：宿主原文显示给玩家（不改写、不吞）
    error: function (code, message) {
      var c = String(code || 'ERROR');
      var m = String(message || code || '场景发生错误');
      postHost('scene-error', { code: c, message: m });
      emit('error', { code: c, message: m });
    },

    // 用户手势后申请浏览器能力（全屏由场景自己决定；指针锁由场景在 canvas 上自行 requestPointerLock）
    enter: function (opts) {
      opts = opts || {};
      var res = { fullscreen: false, pointerLock: false };
      if (opts.fullscreen !== false) {
        try {
          var el = document.documentElement;
          if (el && typeof el.requestFullscreen === 'function') {
            var p = el.requestFullscreen();
            if (p && typeof p.catch === 'function') p.catch(function () {});
            res.fullscreen = true;
          }
        } catch (e) { /* ignore */ }
      }
      return Promise.resolve(res);
    },

    returnTo: function (opts) {
      return rpc('exitScene', opts || {}).then(function (r) { return r || { ok: true }; });
    },

    // 画质只是事实：平台只报现实（手机 / 切后台了 / 离线了），降不降档由场景自己决定
    quality: {
      get: function () {
        var ua = navigator.userAgent || '';
        var isMobile = /Mobi|Android|iPhone|iPad|iPod/i.test(ua);
        return {
          platform: isMobile ? 'mobile' : 'desktop',
          isMobile: isMobile,
          isTouch: !!(navigator.maxTouchPoints > 0),
          online: typeof navigator.onLine === 'boolean' ? navigator.onLine : true,
          hidden: !!document.hidden,
          screen: { width: window.innerWidth || 0, height: window.innerHeight || 0, dpr: window.devicePixelRatio || 1 }
        };
      },
      changed: function (cb) {
        if (typeof cb !== 'function') return function () {};
        var fire = function () { try { cb(Genesis.quality.get()); } catch (e) { /* ignore */ } };
        document.addEventListener('visibilitychange', fire);
        window.addEventListener('resize', fire);
        window.addEventListener('online', fire);
        window.addEventListener('offline', fire);
        return function () {
          document.removeEventListener('visibilitychange', fire);
          window.removeEventListener('resize', fire);
          window.removeEventListener('online', fire);
          window.removeEventListener('offline', fire);
        };
      },
      report: function (metrics) {
        postHost('quality-report', { metrics: metrics || {} });
        return Promise.resolve(true);
      }
    },

    // -------- 同场（P1.5）--------
    // 连接由宿主壳持有场景令牌去建立；本 SDK 只做「房间对象 + postMessage 中继」。
    // 用法：
    //   const room = await Genesis.sync.join('default', { maxPlayers: 8 });
    //   room.on('joined', ({ self, players }) => {});
    //   room.on('player_joined', ({ playerId, name, state }) => {});
    //   room.on('player_left', ({ playerId }) => {});
    //   room.on('state', ({ playerId, state }) => {});
    //   room.on('chat', ({ playerId, name, text }) => {});
    //   room.send({ x, y, z, ry });   room.chat('hi');   room.leave();
    sync: {
      join: function (roomId, opts) {
        roomId = String(roomId || 'default');
        var room = {
          id: roomId,
          self: null,
          players: [],
          maxPlayers: null,
          _events: {},
          on: function (ev, cb) {
            if (typeof cb !== 'function') return function () {};
            (room._events[ev] = room._events[ev] || []).push(cb);
            return function () {
              var l = room._events[ev] || [];
              var i = l.indexOf(cb);
              if (i >= 0) l.splice(i, 1);
            };
          },
          send: function (st) { return rpc('sync.send', { roomId: roomId, state: st }); },
          chat: function (text) { return rpc('sync.chat', { roomId: roomId, text: String(text) }); },
          leave: function () { delete _syncRooms[roomId]; return rpc('sync.leave', { roomId: roomId }); }
        };
        _syncRooms[roomId] = room;
        return rpc('sync.join', { roomId: roomId, opts: opts || {} }).then(function () {
          return room; // joined 数据稍后经 sync-event 到达，填 self/players 并触发 'joined'
        });
      }
    },

    login: function () {
      return rpc('login', {}).then(function (res) {
        if (res && res.user) { context.user = res.user; context.isGuest = false; emit('auth', { user: context.user }); }
        if (res && res.character) { context.character = res.character; emit('character', context.character); }
        return context.user;
      });
    },

    logout: function () {
      return rpc('logout', {}).then(function () {
        context.user = null; context.character = null; context.isGuest = false;
        emit('auth', { user: null });
      });
    },

    // -------- 云存档 --------
    save: function (slot, data) {
      var clean;
      try { clean = cloneJson(data); } catch (e) { return Promise.reject(makeErr('BAD_DATA', 'data 必须是可序列化为 JSON 的数据')); }
      return rpc('save', { slot: String(slot), data: clean });
    },
    load: function (slot) {
      return rpc('load', { slot: String(slot) });
    },
    saves: {
      list: function () { return rpc('saves.list', {}); },
      delete: function (slot) { return rpc('saves.delete', { slot: String(slot) }); }
    },

    // -------- 排行榜 --------
    leaderboard: {
      submit: function (score, opts) {
        opts = opts || {};
        return rpc('leaderboard.submit', { score: score, board: opts.board || 'default', meta: opts.meta || {} }).then(function (res) {
          return res || { best: score, rank: null };
        });
      },
      top: function (opts) {
        opts = opts || {};
        return rpc('leaderboard.top', { board: opts.board || 'default', period: opts.period || 'all', limit: opts.limit || 10 });
      },
      me: function (opts) {
        opts = opts || {};
        return rpc('leaderboard.me', { board: opts.board || 'default' });
      }
    },

    // -------- 世界级共享数据 --------
    shared: {
      put: function (key, value) {
        var clean;
        try { clean = cloneJson(value === undefined ? null : value); } catch (e) { return Promise.reject(makeErr('BAD_DATA', 'value 必须是可序列化为 JSON 的数据')); }
        return rpc('shared.put', { key: String(key), value: clean });
      },
      get: function (key) { return rpc('shared.get', { key: String(key) }); },
      list: function (opts) {
        opts = opts || {};
        return rpc('shared.list', { prefix: opts.prefix || '', limit: opts.limit || 50 });
      }
    },

    // -------- 传送 --------
    teleport: {
      options: function () { return rpc('teleport.options', {}); },
      go: function (target, opts) {
        var t = target || {};
        var p = { opts: opts || {} };
        if (t.scene) p.scene = String(t.scene);
        else if (t.worldId) p.worldId = String(t.worldId);
        else if (t.worldUrl) p.worldUrl = String(t.worldUrl);
        else return Promise.reject(makeErr('BAD_REQUEST', 'teleport.go 需要 {scene} 或 {worldId}/{worldUrl}'));
        if (opts && opts.position) p.position = opts.position;
        if (opts && opts.data) p.data = opts.data;
        return rpc('teleport.go', p);
      }
    },

    // -------- 奖励（作品内触发 → 外壳页用户点「领取」→ 进背包） --------
    // 作品只传 ruleKey（后台配好的奖励规则名）；奖池/次数/有效期全由服务端规则决定，作品不能指定。
    // 返回 { pending:true, claimId, ruleKey, title, desc, expiresAt }；
    // 这里只生成「待领取」，玩家在外壳页点一次「领取」才真正入包（游客/超次数会被拒）。
  reward: {
    request: function (ruleKey) {
      if (!ruleKey || typeof ruleKey !== 'string') {
        return Promise.reject(makeErr('BAD_REQUEST', 'reward.request 需要 ruleKey（字符串）'));
      }
      return rpc('reward.request', { ruleKey: String(ruleKey) }).then(function (res) {
        emit('reward', res);
        return res;
      });
    },
    mine: function () {
      return rpc('reward.mine', {});
    },
    // 请求外壳页认领当前待领取奖励（等价用户点「领取」按钮，供无鼠标 / PointerLock 场景按键触发）
    claim: function (ruleKey) {
      return rpc('reward.claim', { ruleKey: ruleKey ? String(ruleKey) : null });
    }
  },

    // -------- 可选能力（v1 占位，作品接不接都不影响） --------
    presence: {
      count: function () {
        return rpc('presence.count', {}).then(function (r) { return r && typeof r.count === 'number' ? r.count : r; });
      }
    },
    chat: {
      send: function () { return Promise.reject(makeErr('UNSUPPORTED', '聊天将在后续版本开放')); },
      onMessage: function (cb) { return on('chat', cb); }
    }
  };

  try {
    Object.defineProperty(window, 'Genesis', { value: Genesis, writable: false, configurable: false });
  } catch (e) {
    window.Genesis = Genesis;
  }
})();

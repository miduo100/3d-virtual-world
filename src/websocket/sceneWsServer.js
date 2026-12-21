/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 */
/**
 * sceneWsServer.js — AI 场景适配（P1.5 同场）：/ws/scene 场景房间 WebSocket
 *
 * 设计（规划 §3 三条数据流 + 我在第一轮的结论）：
 *   - 场景令牌（scope='scene'）只留在宿主壳（playShell）里；iframe 永远拿不到。
 *     因此 /ws/scene 这条连接**由宿主壳持有 token 去连**，再经 postMessage 把消息
 *     中继给沙箱 iframe（token 不进 iframe 的原则不破）。
 *   - 鉴权：HTTP upgrade 时校验场景令牌（jwt 验签 + scope='scene' + appId 对应场景存在且启用）。
 *     主世界 token（无 scope）一律 401 拒 —— 场景永远当不了主世界身份。
 *   - 房间：key = appId + ':' + roomId；playerId = userId（不映射 characterId，没角色的游客不掉线）。
 *   - 化身：服务端只转发不透明 state JSON（≤1KB）+ 昵称/isGuest；替身渲染是场景侧责任。
 *   - 限流：单连接 state/chat 20 条/秒（token bucket）；房间 32 人上限。
 *   - 广播不保证顺序与必达（同一条连接内顺序保证；不做可靠投递）。
 *
 * 红线：不改 upgradeRouter 的兜底分支、不改 wsServer.js。
 */
const WebSocket = require('ws');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const { query } = require('../database/db');
const sceneStore = require('../services/sceneStore');
const wsServer = require('./wsServer'); // 聊天合并 / 进出场景提示 → 转发主世界人类 WS

const wss = new WebSocket.Server({ noServer: true, maxPayload: 64 * 1024 }); // state ≤1KB，64KB 富余

const ROOM_MAX = 32;              // 每房间在线上限
const MSG_PER_SEC = 20;           // 单连接 state/chat 限流（覆盖 10Hz 上报 + 富余）
const MAX_STATE_BYTES = 1024;     // 不透明状态 JSON 上限
const MAX_CHAT_CHARS = 500;       // 聊天文本上限
const ROOM_ID_RE = /^[a-zA-Z0-9_-]{1,32}$/;

const HEARTBEAT_INTERVAL_MS = 30000;
const HEARTBEAT_TIMEOUT_MS = 70000;

// roomKey -> { roomId, slug, appId, players: Map(playerId -> connId), createdAt }
const rooms = new Map();
// connId -> state
const connections = new Map();

// ==================== 鉴权（upgrade 时） ====================

async function authenticateUpgrade(request) {
  let token = null;
  const auth = request.headers['authorization'] || '';
  if (auth.startsWith('Bearer ')) token = auth.slice(7).trim();
  if (!token) {
    // 浏览器 WHATWG WebSocket 不能设自定义头，用 ?token= 降级（与 agentWsServer 同口径）
    try {
      const url = new URL(request.url, 'http://localhost');
      const q = url.searchParams.get('token');
      if (q) token = q.trim();
    } catch (e) { /* ignore */ }
  }
  if (!token) return { ok: false, code: 'SCENE_TOKEN_MISSING' };

  let decoded;
  try { decoded = jwt.verify(token, process.env.JWT_SECRET); }
  catch (e) { return { ok: false, code: 'SCENE_TOKEN_INVALID' }; }

  // 只认场景令牌；主世界令牌（无 scope / scope 不是 scene）一律拒
  if (!decoded || decoded.scope !== 'scene' || !decoded.appId || !decoded.userId) {
    return { ok: false, code: 'SCENE_TOKEN_INVALID' };
  }
  let scene;
  try {
    scene = await sceneStore.getSceneByAppId(decoded.appId);
  } catch (e) {
    return { ok: false, code: 'SCENE_LOOKUP_ERROR' };
  }
  if (!scene) return { ok: false, code: 'SCENE_NOT_FOUND' };
  if (!scene.enabled) return { ok: false, code: 'SCENE_DISABLED' };

  return {
    ok: true,
    appId: decoded.appId,
    slug: scene.slug,
    sceneName: scene.name,
    userId: String(decoded.userId),
    guest: decoded.guest === true,
  };
}

function handleUpgrade(request, socket, head) {
  authenticateUpgrade(request).then((result) => {
    if (!result.ok) {
      try { socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n'); } catch (e) { /* ignore */ }
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request, result);
    });
  }).catch((err) => {
    console.error('[SceneWs] upgrade 鉴权异常:', err.message);
    try { socket.write('HTTP/1.1 500 Internal Server Error\r\n\r\n'); } catch (e) { /* ignore */ }
    socket.destroy();
  });
}

// ==================== 名字解析（guest / 真用户） ====================

function guestName(userId) {
  return '游客' + String(userId || '').slice(-4);
}

async function resolveName(userId, guest) {
  if (guest) return guestName(userId);
  try {
    const r = await query('SELECT username FROM users WHERE id = $1', [userId]);
    if (r.rows[0] && r.rows[0].username) return r.rows[0].username;
  } catch (e) { /* ignore */ }
  return '玩家';
}

/** 确保昵称已解析（join 收尾 / 提示需要真实昵称，避免短暂显示"游客xxxx"） */
function ensureName(state) {
  if (state.name) return Promise.resolve();
  return resolveName(state.userId, state.guest).then((n) => { if (!state.name) state.name = n; });
}

// ==================== 连接生命周期 ====================

wss.on('connection', (ws, request, auth) => {
  const connId = uuidv4();
  const state = {
    ws, connId,
    appId: auth.appId, slug: auth.slug, sceneName: auth.sceneName,
    userId: auth.userId, guest: auth.guest,
    name: null,
    roomKey: null,
    playerId: null,
    lastState: null,
    bucket: { tokens: MSG_PER_SEC, lastRefill: Date.now() },
    lastPong: Date.now(),
    closed: false,
  };
  connections.set(connId, state);

  ws.on('message', (data) => handleMessage(connId, data));
  ws.on('close', () => handleClose(connId));
  ws.on('error', (err) => console.error('[SceneWs] ws error:', err.message));
  ws.on('pong', () => { state.lastPong = Date.now(); });

  resolveName(auth.userId, auth.guest).then((name) => {
    state.name = name;
    send(connId, { type: 'ready', payload: { slug: auth.slug, isGuest: auth.guest, name } });
  }).catch(() => {
    state.name = guestName(auth.userId);
    send(connId, { type: 'ready', payload: { slug: auth.slug, isGuest: auth.guest, name: state.name } });
  });
});

// ==================== 消息处理 ====================

function handleMessage(connId, data) {
  const state = connections.get(connId);
  if (!state || state.closed) return;
  let msg;
  try { msg = JSON.parse(data.toString()); } catch (e) {
    send(connId, { type: 'error', payload: { code: 'BAD_JSON', message: '消息不是合法 JSON' } });
    return;
  }
  const type = msg.type;
  const payload = msg.payload || {};

  switch (type) {
    case 'join': {
      const roomId = String(payload.roomId || 'default');
      if (!ROOM_ID_RE.test(roomId)) {
        send(connId, { type: 'error', payload: { code: 'BAD_ROOM', message: 'roomId 只能包含字母数字下划线连字符，1-32 位' } });
        return;
      }
      joinRoom(connId, roomId, payload.opts || {});
      return;
    }
    case 'leave': {
      leaveRoom(connId);
      return;
    }
    case 'state': {
      if (!state.roomKey) return;
      const raw = payload.state;
      if (raw === undefined || raw === null || typeof raw !== 'object') {
        send(connId, { type: 'error', payload: { code: 'BAD_STATE', message: 'state 必须是 JSON 对象' } });
        return;
      }
      let bytes;
      try { bytes = Buffer.byteLength(JSON.stringify(raw)); } catch (e) { return; }
      if (bytes > MAX_STATE_BYTES) {
        send(connId, { type: 'error', payload: { code: 'STATE_TOO_LARGE', message: 'state 超过 1KB 上限' } });
        return;
      }
      if (!acquireToken(state)) return; // 超频静默丢（不保证必达）
      state.lastState = raw; // 新加入者快照用（最近一次位置/朝向）
      broadcastToRoom(state.roomKey, connId, { type: 'state', payload: { playerId: state.playerId, state: raw } });
      return;
    }
    case 'chat': {
      if (!state.roomKey) return;
      const text = String(payload.text || '').slice(0, MAX_CHAT_CHARS);
      if (!text.trim()) return;
      if (!acquireToken(state)) return;
      broadcastToRoom(state.roomKey, null, { type: 'chat', payload: { playerId: state.playerId, name: state.name, text, isGuest: state.guest } });
      // 坑 A「聊天合并」：场景里说的话，主世界广场的朋友也听得到（带 sceneName 标签）
      toMainWorld({
        type: 'CHAT',
        payload: {
          sender: state.name || guestName(state.userId),
          characterId: null,
          message: text,
          sceneName: state.sceneName || state.slug,
          timestamp: new Date(),
        },
      });
      return;
    }
    case 'ping':
      send(connId, { type: 'pong', payload: { t: Date.now() } });
      return;
    default:
      send(connId, { type: 'error', payload: { code: 'UNKNOWN_TYPE', message: '未知消息类型: ' + type } });
  }
}

// ==================== 房间 ====================

function joinRoom(connId, roomId, opts) {
  const state = connections.get(connId);
  if (!state || state.closed) return;
  const roomKey = state.appId + ':' + roomId;

  // 先离开旧房间（同连接只在一个房间）
  if (state.roomKey && state.roomKey !== roomKey) leaveRoom(connId, true);

  let room = rooms.get(roomKey);
  if (!room) {
    room = { roomKey, roomId, slug: state.slug, appId: state.appId, players: new Map(), createdAt: Date.now() };
    rooms.set(roomKey, room);
  }

  // 同一 playerId 已在房间（重连/顶替）：踢掉旧连接（静默，不广播 player_left，避免闪断）
  const existingConn = room.players.get(state.userId);
  if (existingConn && existingConn !== connId) {
    const old = connections.get(existingConn);
    if (old) { old.roomKey = null; old.playerId = null; try { old.ws.close(4000, 'replaced'); } catch (e) { /* ignore */ } }
    room.players.delete(state.userId);
  }

  if (room.players.size >= ROOM_MAX && !room.players.has(state.userId)) {
    send(connId, { type: 'error', payload: { code: 'ROOM_FULL', message: '房间已满（' + ROOM_MAX + ' 人上限）' } });
    return;
  }

  room.players.set(state.userId, connId);
  state.roomKey = roomKey;
  state.playerId = state.userId;

  // 埋点：进门（scene_arrivals；peak_players 用当前房间人数近似）
  trackArrival(state, room.players.size);

  // 异步收尾：等昵称解析完再回执 joined / 广播 player_joined / 发主世界进入提示。
  // roomKey 已同步设置，期间到达的 state 消息照常收发（不依赖昵称）。
  ensureName(state).then(() => {
    if (state.closed || state.roomKey !== roomKey) return; // 期间可能已离开/换房

    // 快照：房间内其他人（含其最近一次 state，供新加入者立即画出替身）
    const players = [];
    for (const [pid, cid] of room.players.entries()) {
      if (pid === state.userId) continue;
      const c = connections.get(cid);
      players.push({ playerId: pid, name: (c && c.name) || guestName(pid), isGuest: !!(c && c.guest), state: (c && c.lastState) || null });
    }

    // 广播 player_joined 给房间其他人（不含自己）
    broadcastToRoom(roomKey, connId, { type: 'player_joined', payload: { playerId: state.userId, name: state.name, isGuest: state.guest, state: null } });

    send(connId, {
      type: 'joined',
      payload: {
        roomId,
        self: { playerId: state.userId, name: state.name, isGuest: state.guest },
        players,
        maxPlayers: ROOM_MAX,
      },
    });

    // 坑 B「别人知道你在场景里」：主世界系统消息提示（引发"那是什么，我也去看看"）
    toMainWorld({
      type: 'CHAT',
      payload: {
        sender: '系统',
        characterId: null,
        message: state.name + ' 进入了「' + (state.sceneName || state.slug) + '」场景',
        system: true,
        timestamp: new Date(),
      },
    });
  });
}

function leaveRoom(connId, silent) {
  const state = connections.get(connId);
  if (!state || !state.roomKey) return;
  const roomKey = state.roomKey;
  const room = rooms.get(roomKey);
  if (room) {
    if (room.players.get(state.userId) === connId) room.players.delete(state.userId);
    if (!silent) {
      broadcastToRoom(roomKey, connId, { type: 'player_left', payload: { playerId: state.userId } });
      trackDeparture(state);
      toMainWorld({
        type: 'CHAT',
        payload: {
          sender: '系统',
          characterId: null,
          message: (state.name || guestName(state.userId)) + ' 离开了「' + (state.sceneName || state.slug) + '」场景',
          system: true,
          timestamp: new Date(),
        },
      });
    }
    if (room.players.size === 0) rooms.delete(roomKey);
  }
  state.roomKey = null;
  state.playerId = null;
}

function handleClose(connId) {
  const state = connections.get(connId);
  if (!state) return;
  state.closed = true;
  leaveRoom(connId, false);
  connections.delete(connId);
}

// ==================== 广播 / 发送 / 限流 ====================

function broadcastToRoom(roomKey, excludeConnId, message) {
  const room = rooms.get(roomKey);
  if (!room) return;
  const str = JSON.stringify(message);
  for (const [pid, cid] of room.players.entries()) {
    if (cid === excludeConnId) continue;
    const c = connections.get(cid);
    if (!c || c.closed) continue;
    try { c.ws.send(str); } catch (e) { /* ignore */ }
  }
}

function send(connId, message) {
  const state = connections.get(connId);
  if (!state || state.closed) return;
  try { state.ws.send(JSON.stringify(message)); } catch (e) { /* ignore */ }
}

function acquireToken(state) {
  const now = Date.now();
  const elapsed = (now - state.bucket.lastRefill) / 1000;
  state.bucket.tokens = Math.min(MSG_PER_SEC, state.bucket.tokens + elapsed * MSG_PER_SEC);
  state.bucket.lastRefill = now;
  if (state.bucket.tokens >= 1) { state.bucket.tokens -= 1; return true; }
  return false;
}

// ==================== 主世界合并（坑 A/B） ====================

/** 把场景消息转发到主世界人类 WS 总线（聊天合并 / 进出场景提示） */
function toMainWorld(message) {
  try { wsServer.broadcastToAll(message); } catch (e) {
    console.error('[SceneWs] 转发主世界失败:', e.message);
  }
}

// ==================== 埋点（scene_arrivals，供后台「数据」页签） ====================

function trackArrival(state, peakPlayers) {
  try {
    query(
      'INSERT INTO scene_arrivals (slug, user_id, entered_at, peak_players) VALUES ($1, $2, NOW(), $3)',
      [state.slug, String(state.userId), Math.max(1, Number(peakPlayers) || 1)]
    ).catch(function (e) { /* 埋点失败不影响同场 */ });
  } catch (e) { /* ignore */ }
}

function trackDeparture(state) {
  try {
    query(
      'UPDATE scene_arrivals SET left_at = NOW() WHERE slug = $1 AND user_id = $2 AND left_at IS NULL',
      [state.slug, String(state.userId)]
    ).catch(function (e) { /* ignore */ });
  } catch (e) { /* ignore */ }
}

// ==================== 心跳 ====================

function startHeartbeat() {
  setInterval(() => {
    const now = Date.now();
    for (const [connId, state] of connections.entries()) {
      if (state.closed) continue;
      if (now - state.lastPong > HEARTBEAT_TIMEOUT_MS) {
        try { state.ws.terminate(); } catch (e) { /* ignore */ }
        continue;
      }
      try { state.ws.ping(); } catch (e) { /* ignore */ }
    }
  }, HEARTBEAT_INTERVAL_MS).unref();
}

// ==================== 观测（供 presence 端点 / 后台 runtime） ====================

/** 按 slug 汇总在线房间（内存值，重启即失真） */
function getRoomsBySlug(slug) {
  const out = [];
  for (const [, room] of rooms.entries()) {
    if (room.slug !== slug) continue;
    const members = [];
    for (const [pid, cid] of room.players.entries()) {
      const c = connections.get(cid);
      members.push({ playerId: pid, name: (c && c.name) || guestName(pid), isGuest: !!(c && c.guest) });
    }
    out.push({ roomId: room.roomId, slug: room.slug, count: members.length, members });
  }
  return out;
}

function getActiveCount() { return connections.size; }
function getRoomCount() { return rooms.size; }

// ==================== 启动 ====================

let started = false;
function start() {
  if (started) return;
  started = true;
  startHeartbeat();
  console.log('[SceneWs] 场景房间 WebSocket 服务已启动（/ws/scene · 房间 32 人 · 20 条/秒）');
}

module.exports = {
  handleUpgrade,
  start,
  getActiveCount,
  getRoomCount,
  getRoomsBySlug,
  SCENE_WS_PATH: '/ws/scene',
};

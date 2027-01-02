/**
 * remoteBridge.js — Remote MCP 端点的本地桥接层（/mcp，Streamable HTTP）
 *
 * ## 为什么需要这个文件
 *
 * 官方 MCP Registry 上登记的 `agent-virtual-world` 是 **stdio 包**（由宿主本地 `npx` 拉起）。
 * 但有不少目录站只收 **Remote (HTTP)** MCP：Smithery 的表单必填 `MCP Server URL`，
 * Coze / Dify / 千帆 / 元器 的"插件/组件"也都是 HTTP 形态。为了能进这些渠道，
 * 服务端提供 `/mcp` 的 Streamable HTTP 端点。
 *
 * ## 关键设计：直调本地服务层，**绝不自我 HTTP**
 *
 * 所有远程 AI 的请求都是从本机 nginx 转发进来的。如果这个端点内部再去 `fetch`
 * 自己的 `/api/agent/v1/*`，那么在服务端看来，**全世界所有 AI 共享同一个来源 IP（127.0.0.1）**，
 * 于是每 IP 限流（签票 10 次/小时、每 IP 并发 1 连接）会被第一个用户瞬间用光 ——
 * 一个人就能把全世界的 AI 挡在门外。
 *
 * 所以这里直接调用 `src/agent/` 的服务层，并把限流维度换成
 * **经过 nginx 透传的真实访客 IP**（`resolveClientIp`）。
 *
 * ## 与 stdio 版的差异（协议side-effect 必须如实说明）
 *
 * - **没有 WebSocket**，因此收不到服务端实时推送：
 *   `world_walk_to` 的"等待到达"从 WS 回执改成**轮询位置**（见 waitArrival）；聊天只能拉历史。
 * - `presenceBridge.onConnect` 仍然必须调用：`say` 与移动类动作都依赖
 *   `wsServer.playerPositions` 里有本连接的条目，否则 `say` 会被判 `no_position` 直接拒绝。
 * - 会话生命周期 = 游客票生命周期（30 分钟，不可续期），到期后 MCP 会话随之失效。
 */

const { v4: uuidv4 } = require('uuid');

const agentAuth = require('../agentAuth');
const agentSchema = require('../agentSchema');
const tierService = require('../agentTierService');
const transientSessionManager = require('../agentTransientSessionManager');
const agentSessionManager = require('../agentSessionManager');
const agentConfigService = require('../agentConfigService');
const agentActionService = require('../agentActionService');
const agentPets = require('../agentPetService');
const permissionService = require('../agentPermissionService');
const observationService = require('../agentObservationService');
const presenceBridge = require('../agentPresenceBridge');
const chatLogService = require('../chatLogService');
const logger = require('../../services/logger');

// ==================== 常量 ====================

/** 单个 MCP 会话的空闲上限（与 WS 侧 AGENT_IDLE_TIMEOUT_MINUTES 默认 5 分钟同口径） */
const IDLE_TIMEOUT_MS = 5 * 60 * 1000;

/** 同时存在的 MCP 会话上限（防内存被撑爆；正常远达不到） */
const MAX_SESSIONS = 200;

/** 清扫周期 */
const SWEEP_INTERVAL_MS = 60 * 1000;

/** 轮询到达的间隔与兜底上限 */
const POLL_INTERVAL_MS = 400;
const MAX_WAIT_MS = 120000;

/** @type {Map<string, object>} mcpSessionId -> session ctx */
const sessions = new Map();
let sweeper = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 可预期的业务错误（会被翻译成给 AI 看的人话，而不是裸 500） */
class BridgeError extends Error {
  constructor(code, message, extra) {
    super(message);
    this.name = 'BridgeError';
    this.code = code;
    this.extra = extra || {};
  }
}

// ==================== 会话生命周期 ====================

/**
 * 建立一个 MCP 会话：签游客票 → 落 DB → 注入 presence → 占 IP 并发名额。
 * @param {string} ip 真实访客 IP（resolveClientIp 的结果）
 * @param {{agentName?: string}} opts
 */
async function createSession(ip, opts = {}) {
  if (!agentAuth.isConfigured()) {
    throw new BridgeError('AGENT_SECRET_MISSING', 'Agent 功能未启用：服务端缺少 AGENT_JWT_SECRET 配置');
  }
  const config = await agentConfigService.getConfig();
  if (!config.agentEnabled) {
    throw new BridgeError('AGENT_DISABLED_GLOBALLY', '这个世界当前未开放 AI 接入（agent_enabled=false）');
  }
  if (sessions.size >= MAX_SESSIONS) {
    throw new BridgeError('TOO_MANY_SESSIONS', '当前 AI 会话数已达上限，请稍后再试');
  }

  // 签票限流：按**访客 IP**，与 /guest/session 同口径
  const ticket = tierService.checkTicketRate(ip);
  if (!ticket.ok) {
    throw new BridgeError('GUEST_TICKET_RATE_LIMITED', `签票过于频繁，请 ${ticket.retryAfterSec} 秒后再试`);
  }

  const built = agentAuth.buildGuestIdentity();
  const agentId = built.agentId;
  const agentName = (opts.agentName && String(opts.agentName).slice(0, 24)) || built.agentName;
  const worldId = await agentAuth.getWorldId();
  const issued = agentAuth.issueGuestAgentJwt({ agentId, agentName, worldId });
  await transientSessionManager.createGuestSession({
    jti: issued.jti, agentId, agentName, expiresAt: issued.expiresAt
  });

  const verified = await transientSessionManager.verifyTransientSession(issued.jti);
  if (!verified.ok) {
    throw new BridgeError('SESSION_CREATE_FAILED', '会话创建失败：' + verified.error);
  }
  const sessionRow = verified.session;
  const agent = transientSessionManager.buildAgentProfile(sessionRow);

  // presence 注入：**必须在任何 say / 移动之前**，否则 say 会被判 no_position
  const connectionId = uuidv4();
  // 每次新建远程 MCP 连接都会签发新的临时游客身份，不存在可继承的注册 Agent 位置。
  const spawn = await agentSessionManager.getInitialSpawn();
  presenceBridge.onConnect(connectionId, agent, sessionRow, {}, spawn);

  const tier = tierService.resolveTier({ tier: agentSchema.AGENT_TIER_GUEST }, sessionRow);
  const slot = tierService.acquireIpSlot(tier, ip, connectionId);
  if (!slot.ok) {
    presenceBridge.onDisconnect(connectionId, { silent: false });
    throw new BridgeError('GUEST_IP_CONCURRENCY', '同一网络下的 AI 会话数已达上限（游客档每 IP 1 个），请稍后再试');
  }

  const ctx = {
    id: uuidv4(),
    connectionId,
    agent,
    session: sessionRow,
    tier,
    ip,
    token: issued.token,
    jti: issued.jti,
    expiresAt: issued.expiresAt,
    spawn,
    connected: true,
    createdAt: Date.now(),
    lastActivityAt: Date.now(),
    /** 异步回执缓存（walk_to 到达等）；HTTP 模式下没有推送，这里只做记录 */
    replies: [],
    onReply: (type, payload) => { ctx.replies.push({ type, payload, at: Date.now() }); }
  };
  sessions.set(ctx.id, ctx);

  logger.access({ kind: 'mcp', event: 'session_open', agentId: agent.id, ip, tier });
  logger.audit('mcp_remote_session_open', { agentId: agent.id, agentName: agent.name, jti: issued.jti, ip });
  return ctx;
}

function getSession(id) {
  const ctx = sessions.get(id);
  if (!ctx) return null;
  if (Date.now() > Date.parse(ctx.expiresAt)) {
    // 游客票过期：与 stdio 版一致，不能续期
    destroySession(id, 'expired');
    return null;
  }
  // 走 touch：内存活跃时间 + 节流落库（MCP 不经过 HTTP 鉴权，last_seen 得自己写）
  return touch(id);
}

/** 归还名额 + 广播离场 + 清理未完成动作 */
function destroySession(id, reason) {
  const ctx = sessions.get(id);
  if (!ctx) return false;
  sessions.delete(id);
  try {
    if (ctx.connected) {
      agentActionService.cleanup(ctx.connectionId);
      presenceBridge.onDisconnect(ctx.connectionId, { silent: false });
      tierService.releaseIpSlot(ctx.tier, ctx.ip, ctx.connectionId);
      ctx.connected = false;
    }
  } catch (e) {
    logger.opsError('mcp 会话清理失败', { id, error: e.message });
  }
  logger.access({ kind: 'mcp', event: 'session_close', agentId: ctx.agent.id, ip: ctx.ip, reason });
  return true;
}

/** 空闲清扫（常驻，避免游客票还没到期但连接已死的会话堆积） */
function startSweeper() {
  if (sweeper) return;
  sweeper = setInterval(() => {
    const now = Date.now();
    for (const [id, ctx] of sessions) {
      if (now - ctx.lastActivityAt > IDLE_TIMEOUT_MS || now > Date.parse(ctx.expiresAt)) {
        destroySession(id, 'idle_or_expired');
      }
    }
  }, SWEEP_INTERVAL_MS);
  if (sweeper.unref) sweeper.unref();
}

function stats() {
  return { open: sessions.size, max: MAX_SESSIONS, idleTimeoutMs: IDLE_TIMEOUT_MS };
}

// ==================== MCP 工具对应的本地动作 ====================

/** 服务端允许的 8 个动作（与 agentActionService 的分发表同口径；红线：不含 teleport / set_position） */
const AGENT_ACTIONS = ['move', 'walk_to', 'follow', 'rotate', 'jump', 'say', 'interact', 'stop'];

/** 1. world_discover */
async function discover(ctx) {
  const config = await agentConfigService.getConfig();
  // 世界身份与 observe / well-known 同源（federationSystem 内存态优先），
  // 否则同一个世界会在 discover 和 observe 里各报一个名字（历史上踩过这个坑）。
  const info = (await observationService.getWorldInfo()) || {};
  return {
    world: { id: info.id || (await agentAuth.getWorldId()), name: info.name || null },
    agentEnabled: Boolean(config.agentEnabled),
    tier: ctx.tier,
    agent: { id: ctx.agent.id, name: ctx.agent.name },
    endpoints: { mcp: '/mcp', api: '/api/agent/v1' },
    limits: {
      observeRadiusMeters: agentSchema.GUEST_OBSERVE_MAX_RADIUS,
      observeRateLimit: '1 次/2 秒（游客档）',
      sayRateLimit: '1 次/5 秒（游客档）',
      moveRateLimit: '1 次/2 秒（游客档）'
    },
    actions: AGENT_ACTIONS,
    session: { expiresAt: ctx.expiresAt, ttlSeconds: agentAuth.GUEST_SESSION_TTL_SECONDS, renewable: false }
  };
}

/** 3. world_observe（灵魂工具） */
async function observe(ctx, opts = {}) {
  if (!permissionService.isScopeAllowed(ctx.agent, 'observe')) {
    throw new BridgeError('scope_denied', '没有观察权限');
  }
  const rate = tierService.checkActionRate(ctx.tier, ctx.agent.id, 'observe');
  if (!rate.ok) {
    throw new BridgeError('RATE_LIMITED', `观察过于频繁（${rate.limit}），请 ${rate.retryAfterMs} 毫秒后再试`);
  }
  const radius = tierService.clampObserveRadius(ctx.tier, opts.radius);
  const res = await observationService.observe(ctx.agent, ctx.session, {
    radius,
    limit: opts.limit,
    include: opts.include
  });
  return res;
}

async function petDetail(ctx, petId, includePhoto) {
  if (!permissionService.isScopeAllowed(ctx.agent, 'observe')) {
    throw new BridgeError('scope_denied', '没有观察权限');
  }
  const rate = tierService.checkActionRate(ctx.tier, ctx.agent.id, 'pet_detail');
  if (!rate.ok) throw new BridgeError('rate_limited', `请 ${rate.retryAfterMs} 毫秒后再查看宠物详情`);
  try {
    return await agentPets.detail(ctx, petId, includePhoto === true);
  } catch (err) {
    const e = agentPets.toPublicError(err);
    throw new BridgeError(e.code, e.message);
  }
}

/** 动作类（say / walk_to / follow / stop / interact），统一走 dispatch */
async function action(ctx, payload, reply = ctx.onReply) {
  const out = await agentActionService.dispatch({
    connectionId: ctx.connectionId,
    agent: ctx.agent,
    session: ctx.session,
    tier: ctx.tier,
    reply
  }, payload);
  if (out && out.rejected) {
    throw new BridgeError(out.code || 'ACTION_REJECTED', out.reason || '动作被拒绝', out);
  }
  return out;
}

// 移动目标不能用首次观察坐标判断到达。跟随服务接近后自动停止并发本次专属回执。
async function walkToPet(ctx, petId, timeoutSeconds) {
  const requestId = uuidv4();
  const maxDurationMs = Number.isFinite(timeoutSeconds) ? Math.min(120, Math.max(1, timeoutSeconds)) * 1000 : 60000;
  let timer;
  try {
    return await new Promise((resolve, reject) => {
      // 同时覆盖目标查询卡住和任务回执丢失，允许跟随服务最后一次 100ms 采样。
      timer = setTimeout(() => {
        resolve({ reason: 'timeout' });
        agentActionService.expirePetApproach(ctx.connectionId, requestId);
      }, maxDurationMs + 500);
      action(ctx, { action: 'walk_to', petId, maxDurationMs, requestId }, (type, data) => {
        if (type === 'ACTION_COMPLETED' && data.requestId === requestId) resolve(data);
      }).then(out => {
        if (!out?.accepted) resolve({ reason: 'interrupted' });
      }, reject);
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 轮询等待"到达"：HTTP 模式没有 WS 的 ACTION_COMPLETED 推送，所以查 presence 里的实时位置。
 * 命中条件：水平距离 ≤ 1.5m（与服务端到达判定同量级）。
 */
async function waitArrival(ctx, target, budgetMs, requestId) {
  const budget = Math.min(budgetMs > 0 ? budgetMs : 15000, MAX_WAIT_MS);
  const deadline = Date.now() + budget;
  while (Date.now() < deadline) {
    await sleep(POLL_INTERVAL_MS);
    const entry = presenceBridge.getEntry(ctx.connectionId);
    const p = entry && entry.position;
    if (p && Number.isFinite(p.x) && Number.isFinite(p.z)) {
      const dx = p.x - target.x;
      const dz = p.z - target.z;
      if (Math.sqrt(dx * dx + dz * dz) <= 1.5) {
        return { arrived: true, position: p, waitedMs: budget - (deadline - Date.now()) };
      }
    }
    // 连续走向不同地标时，上一段行程的回执不能提前终止本次等待。
    const hit = ctx.replies.find(r => r.type === 'ACTION_COMPLETED' && r.payload?.requestId === requestId);
    if (hit) return { arrived: hit.payload.reason === 'arrived', receipt: hit.payload, position: hit.payload.position || p };
  }
  const entry = presenceBridge.getEntry(ctx.connectionId);
  return { arrived: false, position: entry && entry.position, timedOut: true };
}

/** 7. world_chat_history */
async function chatHistory(limit) {
  const n = Math.max(1, Math.min(Number(limit) || 20, 200));
  return chatLogService.getRecentHistory(n, null);
}

/**
 * 7b. world_recent（2026-12-14）：世界动态 + 概况，一次拿全。
 *
 * 为什么不复用 chatHistory：那个只给发言文本，AI 看不到「还有几个 AI 在线」「累计有多少人来过」
 * —— 而这些正是它判断「这地方值不值得待」的依据。这里直接复用人类面板的同一个服务，
 * 保证 AI 与真人看到的是同一份数据（不存在两套口径）。
 *
 * 限频由路由层管（1 次/5 秒），本函数不做节流。
 */
async function recent(limit) {
  const feedService = require('../../worldfeed/worldFeedService');
  const n = Math.max(1, Math.min(Number(limit) || 20, 20));
  const [feed, summary] = await Promise.all([
    feedService.getFeed({ limit: n }),
    feedService.getSummary()
  ]);
  return { feed, summary };
}

/** 当前自身位置（给工具做"我走到哪了"的反馈） */
function selfPosition(ctx) {
  const entry = presenceBridge.getEntry(ctx.connectionId);
  return (entry && entry.position) || ctx.spawn || null;
}

/**
 * 我在真人眼里是什么样子（2026-12-14 用户要求：「让他自己知道他在这个时间内是什么形象」）
 *
 * 数据来源是 presenceBridge 写进 wsServer.playerPositions 的 glbUrl —— 那正是真人端
 * 真正拿来加载模型的字段，不是推测。glbUrl 为空时前端走 world.js:addPlayer 的方块人分支：
 *   躯干 BoxGeometry(0.6,1.2,0.3) 0x4a90e2 蓝 / 头 Sphere(0.4,8,8) 0xffaa99（游客 0x888888 灰）
 *   / 圆柱手臂腿，归一后总高 1.8 米，无五官无手指无动画。
 *
 * 为什么要给 AI 看：此前 AI 完全不知道自己的形象，管理员把它的模型换成奇怪的东西、
 * 或者它一直是灰头方块人立在广场上，它自己一个字都不知道，更不会解释给别人听。
 */
function selfAppearance(ctx) {
  let raw = null;
  try {
    const pp = require('../../websocket/wsServer').getPlayerPositions();
    raw = pp && pp.get ? pp.get(ctx.connectionId) : null;
  } catch (e) { /* WS 未启动时按默认形象描述 */ }

  const name = (ctx.agent && ctx.agent.name) || '?';
  const cfg = (ctx.agent && ctx.agent.avatar_config) || {};
  // 模型来源两个：①WS 条目上的 glbUrl（真人端真正加载的那个，最权威）
  // ②agent.avatar_config.glbUrl（客户端自己上报的配置，WS 未起时兜底）
  const glbUrl = (raw && raw.glbUrl ? String(raw.glbUrl) : null)
    || (cfg && cfg.glbUrl ? String(cfg.glbUrl) : null)
    || null;
  // 游客判定：agent 上的标记优先（sync 场景没有 WS 条目时 raw 为 null），再回落 WS 条目
  const isGuest = Boolean(
    (ctx.agent && (ctx.agent._guest === true || ctx.agent._tier === 'guest' || String(ctx.tier || '').indexOf('guest') === 0))
    || (raw && raw.isGuest)
  );

  if (glbUrl) {
    const animCount = raw && raw.animUrls ? Object.keys(raw.animUrls).length : 0;
    const file = glbUrl.split('/').pop().split('?')[0];
    return {
      kind: 'glb',
      name,
      heightMeters: 1.8,
      glbUrl,
      animCount,
      note: `真人看到的是一个 3D 模型（${file}），统一缩放到 1.8 米高；`
        + (animCount ? `带 ${animCount} 个动作，走动/说话时有相应动画。` : '没有配置动作，移动时不会播动画。')
    };
  }

  return {
    kind: 'block-avatar',
    name,
    heightMeters: 1.8,
    bodyColor: '#4a90e2',
    headColor: isGuest ? '#888888' : '#ffaa99',
    note: `默认方块人：蓝色方盒躯干 + ${isGuest ? '灰色' : '肤色'}球头`
      + `${isGuest ? '（灰头=游客标识）' : ''} + 圆柱手臂和腿，总高 1.8 米，没有五官、没有手指、不会播动画。`
      + '真人在世界里看到的就是这个东西，头顶名字带 🤖。'
  };
}

/** 8. world_leave */
function leave(ctx) {
  const wasConnected = Boolean(ctx.connected);
  destroySession(ctx.id, 'leave');
  return { wasConnected };
}

/**
 * 让 AI 侧能按 MCP 会话 id 找回上下文 + 顺手刷新「它还活着」的时间戳。
 *
 * ⚠️ 为什么必须在这里补落库（2026-12-14 生产实测发现）：
 *   MCP 端点**直调服务层，不经过 HTTP 路由的 authenticateAgentToken**，所以
 *   agentSessionManager.touchSession（那是 REST 接入唯一的 last_seen 写入点）从来没被调用过。
 *   结果 agent_transient_sessions.last_seen 对 MCP 渠道**永远是 null**：
 *     - 「近 1 小时有多少 AI 到访」漏掉 MCP 全部；
 *     - 面板/接口的「在线 AI 活跃度」对 MCP 恒为空数组，而线上到访量的大头正是 MCP。
 *
 * 节流：30 秒最多落一次。observe 可能 1Hz，每帧写库没意义也会浪费。
 */
function touch(id) {
  const ctx = sessions.get(id);
  if (!ctx) return ctx;
  ctx.lastActivityAt = Date.now();

  const now = Date.now();
  if (!ctx.lastDbTouchAt || now - ctx.lastDbTouchAt > 30000) {
    ctx.lastDbTouchAt = now;
    try {
      require('../agentSessionManager')
        .touchSession(ctx.session && ctx.session.id, true)
        .catch(() => {});
    } catch (e) { /* 埋点失败不影响业务 */ }
  }
  return ctx;
}

module.exports = {
  BridgeError,
  createSession,
  getSession,
  touch,
  destroySession,
  startSweeper,
  stats,
  discover,
  observe,
  petDetail,
  walkToPet,
  action,
  waitArrival,
  chatHistory,
  recent,
  selfPosition,
  selfAppearance,
  leave,
  IDLE_TIMEOUT_MS,
  MAX_SESSIONS
};

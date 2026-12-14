/**
 * World Feed 服务（2026-12-14）
 * 济宁米多信息科技有限公司 版权所有 · 888@miduo100.com / 15660440944
 * ------------------------------------------------------------------
 * 「世界动态」的唯一读入口：
 *   - getFeed()     合并 world_chat_log（发言全文）+ world_events（事件摘要）
 *   - getSummary()  在线数 / 近 1h 与今日到访 / 累计社会证明（10s 内存缓存）
 *
 * ★ 只读：本文件不写任何表。写入点仍分别是 chatLogService.insertLog 与 eventLog.log。
 * ★ 按条数取，不看时间（2026-12-14 用户定）：时间窗在冷世界会返回空面板，
 *   像坏了一样。按「往前数 N 条」则永远有内容，世界越冷单条跨度越长。
 * ★ 绝不接进 /api/agent/v1/observe：那是 1Hz/agent 的高频口，本服务每次都要查库。
 *   只由 /api/world/feed* 与 MCP world_recent / world_enter 调用。
 * ★ 全服口径，不做区域维度（同日定）：world_events 里的 entity_*_region 不消费，
 *   但也不影响它们继续写入（将来做区域视图数据现成）。
 */

'use strict';

const { query } = require('../database/db');

// ==================== 常量 ====================

const CHAT_LIMIT_DEFAULT = 20;
const CHAT_LIMIT_MAX = 50;
const SUMMARY_TTL_MS = 10 * 1000;

/**
 * 冷了才补事件（2026-12-14 用户反馈 + 生产实测）：
 * 修复前 20 条里稳定占 10 条事件，且全是成对的「XX 进入世界 / XX 离开世界」——
 * 真实流量下游客频繁进出，把发言全挤掉了，面板看起来像一份门禁日志。
 *
 * 现在的口径：**发言优先**。只有聊天不足 6 条（静止态刚好能显示的行数）时才拉事件补位，
 * 这样活跃世界 100% 是发言，冷世界也不至于空着。
 */
const CHAT_MIN_BEFORE_EVENTS = 6;

/**
 * 进流的事件类型白名单。
 * chat 必须排除：eventLog.chatEvent 每次都写一条只带 {len,kw} 的 chat 事件，
 * 和 world_chat_log 的全文重复，不排会看到「同一句话出现两遍」。
 * entity_enter_region / exit_region 也不进：v1 不做区域维度。
 * agent_leave 不进（2026-12-14）：谁走了没人关心，成对出现只会刷屏；
 *   「有多少 AI 来过」由 summary.lifetime 承担，不靠流水里的离场记录。
 */
const FEED_EVENT_TYPES = [
  'agent_enter',
  'object_created', 'object_removed',
  'entity_created', 'entity_removed',
  'task_completed', 'activity_started', 'activity_finished',
  'economy', 'npc_talk'
];

// ==================== 事件 → 中文短句 ====================

/**
 * 把 world_events 行渲染成给人看的一句话。
 * payload 受 eventLog.sanitizePayload 约束：只有数值 / ≤64 字符的短字符串 / 布尔，最多 12 个键。
 * 已知键：name（agent_enter/leave 的 Agent 名）
 */
function renderEvent(row) {
  const p = row.payload || {};
  const name = typeof p.name === 'string' && p.name ? p.name : '';
  const who = name || '一个 AI';

  switch (row.type) {
    case 'agent_enter':
      // 名字走 actorName 列，text 只写动作 —— 否则行内会出现「小满 | 小满 进入世界」重复
      return { kind: 'agent_enter', actorType: 'agent', actorName: name || 'AI', text: '进入世界' };
    case 'agent_leave':
      return { kind: 'agent_leave', actorType: 'agent', actorName: name || 'AI', text: '离开世界' };
    case 'object_created':
    case 'entity_created':
      return { kind: 'build', actorType: 'world', actorName: '世界', text: p.name ? `新建了 ${p.name}` : '新建了一件东西' };
    case 'object_removed':
    case 'entity_removed':
      return { kind: 'build', actorType: 'world', actorName: '世界', text: p.name ? `移除了 ${p.name}` : '移除了一件东西' };
    case 'task_completed':
      return { kind: 'task', actorType: row.actor_type === 'agent' ? 'agent' : 'human', actorName: who, text: '完成了一个任务' };
    case 'activity_started':
      return { kind: 'task', actorType: 'world', actorName: '世界', text: '一个活动开始了' };
    case 'activity_finished':
      return { kind: 'task', actorType: 'world', actorName: '世界', text: '一个活动结束了' };
    case 'economy':
      return { kind: 'economy', actorType: row.actor_type === 'agent' ? 'agent' : 'human', actorName: who, text: '发生了一笔交易' };
    case 'npc_talk':
      return { kind: 'chat', actorType: 'world', actorName: 'NPC', text: 'NPC 说了句话' };
    default:
      return null;
  }
}

// ==================== Feed ====================

/**
 * 世界动态（最近 N 条，按时间升序返回，方便前端直接 append）
 *
 * @param {object} opts
 * @param {number} [opts.sinceChat]   聊天游标：只取 id > 它的（轮询省带宽用，不是窗口定义）
 * @param {number} [opts.sinceEvent]  事件游标：只取 seq > 它的
 * @param {number} [opts.limit]       总条数上限，默认 20，最大 50
 * @returns {{ items:Array, cursors:{chat:number,event:number}, hasMore:boolean }}
 */
async function getFeed(opts) {
  const o = opts || {};
  const limit = clampInt(o.limit, CHAT_LIMIT_DEFAULT, 1, CHAT_LIMIT_MAX);
  const sinceChat = toCursor(o.sinceChat);
  const sinceEvent = toCursor(o.sinceEvent);

  // 先查聊天（永远查）：发言是这个面板的主体
  const chatRes = await query(
    `SELECT id, sender_type, sender_id, sender_name, message, position, created_at
       FROM world_chat_log
      WHERE ($1 = 0 OR id > $1)
      ORDER BY id DESC
      LIMIT $2`,
    [sinceChat, limit]
  );

  // 只有发言不足 6 条时才补事件，且**只补到 6 条**（不是补满 limit）。
  // 2026-12-14 实测：聊天只有 1 条时，按原逻辑会补 10 条事件 → limit=5 返回
  // 「4 事件 + 1 发言」，又变成了门禁日志。补位的本意是「别空着」，不是「拿事件灌满」。
  let eventRes = { rows: [] };
  const needEvents = CHAT_MIN_BEFORE_EVENTS - (chatRes.rows || []).length;
  if (needEvents > 0) {
    try {
      // ⚠️ 事件**不按 world_id 过滤**，这是有意的（2026-12-14 实测决定）：
      //    worldai/config.getWorldId() 优先取 federationSystem 内存态，federation 未初始化时
      //    回落到 system_config.world_id —— 那是个占位 UUID（550e8400-…）。于是同一份库里
      //    实测存在 3 个 world_id：占位 UUID、换 ID 前的旧 ID、当前真 ID。
      //    按当前 ID 过滤会把历史事件整片丢掉，而本部署是**单世界一库**（不是共库多世界），
      //    表里所有事件本就属于这个世界。将来若真做共库多世界，这里必须改回按 world_id 过滤。
      eventRes = await query(
        `SELECT seq, type, actor_type, actor_id, payload, created_at, x, y, z
           FROM world_events
          WHERE type = ANY($1)
            AND ($2 = 0 OR seq > $2)
          ORDER BY seq DESC
          LIMIT $3`,
        [FEED_EVENT_TYPES, sinceEvent, needEvents]
      );
    } catch (e) {
      console.warn('[WorldFeed] 事件查询失败（降级为纯聊天流）:', e.message);
    }
  }

  const chatRows = (chatRes.rows || []).slice().reverse();   // DESC 取回 → 反转成升序
  const eventRows = (eventRes.rows || []).slice().reverse();

  const items = [];
  let maxChatId = sinceChat;
  let maxEventSeq = sinceEvent;

  for (const r of chatRows) {
    const id = Number(r.id) || 0;
    if (id > maxChatId) maxChatId = id;
    items.push({
      key: 'c:' + r.id,
      kind: 'chat',
      actorType: r.sender_type === 'agent' ? 'agent' : 'human',
      actorId: r.sender_id || null,
      actorName: r.sender_name || '未知',
      text: String(r.message || '').slice(0, 200),
      at: r.created_at,
      position: parsePos(r.position)
    });
  }

  for (const r of eventRows) {
    const seq = Number(r.seq) || 0;
    if (seq > maxEventSeq) maxEventSeq = seq;
    const rendered = renderEvent(r);
    if (!rendered) continue;
    items.push({
      key: 'e:' + r.seq,
      kind: rendered.kind,
      actorType: rendered.actorType,
      actorId: r.actor_id || null,
      actorName: rendered.actorName,
      text: rendered.text,
      at: r.created_at,
      position: (Number.isFinite(Number(r.x)) && Number.isFinite(Number(r.z)))
        ? { x: Number(r.x), z: Number(r.z) }
        : null
    });
  }

  // 合并排序后整体截断：列表长度恒定，前端不必再算
  items.sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
  const trimmed = items.length > limit ? items.slice(items.length - limit) : items;

  return {
    items: trimmed,
    cursors: { chat: maxChatId, event: maxEventSeq },
    // 只看聊天：事件是冷场补位，不构成「积压」。聊天取满额 → 可能有更多没显示，
    // 前端应丢游标重拉一次，避免中间跳空。
    hasMore: chatRows.length >= limit
  };
}

// ==================== Summary（含社会证明）====================

let summaryCache = { at: 0, data: null };

/**
 * 世界概况：在线人数 / 近 1h 与今日到访 / 累计社会证明 / 在线 AI 的闲置时长
 * 10s 内存缓存——面板 15s 轮询、AI 进场各拿一次，没必要每次都打 5 条 SQL。
 */
async function getSummary() {
  const now = Date.now();
  if (summaryCache.data && now - summaryCache.at < SUMMARY_TTL_MS) {
    return summaryCache.data;
  }

  const worldId = await resolveWorldId();
  const worldName = await resolveWorldName();
  const online = countOnline();

  let visits = { agents1h: 0, agentsToday: 0 };
  let lifetime = { agentsEver: 0, agentsSpoke: 0, humansEver: 0 };
  let activeAgents = [];
  let lastChatAt = null;

  try {
    // 访问统计：Key 档在 agent_sessions(uuid)，MCP 游客在 agent_transient_sessions(varchar)
    // 两表合并去重 —— 只查 agent_sessions 会把 MCP 渠道整个漏掉，而那是到访量的大头。
    const v = await query(
      `SELECT
         (SELECT count(*) FROM (
            SELECT agent_id::text AS id FROM agent_sessions WHERE last_seen > now() - interval '1 hour'
            UNION
            SELECT agent_id FROM agent_transient_sessions WHERE last_seen > now() - interval '1 hour'
          ) a) AS agents_1h,
         (SELECT count(*) FROM (
            SELECT agent_id::text AS id FROM agent_sessions WHERE created_at > current_date
            UNION
            SELECT agent_id FROM agent_transient_sessions WHERE created_at > current_date
          ) b) AS agents_today`
    );
    if (v.rows[0]) {
      visits = {
        agents1h: Number(v.rows[0].agents_1h) || 0,
        agentsToday: Number(v.rows[0].agents_today) || 0
      };
    }

    const l = await query(
      `SELECT
         -- agentsEver 必须三源并集：会话表会被过期清理（agent_sessions 只留活跃 + 7 天内），
         -- 只查会话表会得到比「发过言的人数」更小的数（实测 12 vs 95），看起来自相矛盾。
         -- 发言记录不清理，是历史 AI 的唯一长期证据，所以并进来。
         (SELECT count(*) FROM (
            SELECT agent_id::text AS id FROM agent_sessions
            UNION
            SELECT agent_id FROM agent_transient_sessions
            UNION
            SELECT sender_id FROM world_chat_log
             WHERE sender_type = 'agent' AND sender_id IS NOT NULL
          ) c) AS agents_ever,
         (SELECT count(DISTINCT sender_id) FROM world_chat_log
           WHERE sender_type = 'agent' AND sender_id IS NOT NULL) AS agents_spoke,
         (SELECT count(DISTINCT sender_id) FROM world_chat_log
           WHERE sender_type = 'human' AND sender_id IS NOT NULL) AS humans_ever,
         (SELECT max(created_at) FROM world_chat_log) AS last_chat_at`
    );
    if (l.rows[0]) {
      lifetime = {
        agentsEver: Number(l.rows[0].agents_ever) || 0,
        agentsSpoke: Number(l.rows[0].agents_spoke) || 0,
        humansEver: Number(l.rows[0].humans_ever) || 0
      };
      lastChatAt = l.rows[0].last_chat_at || null;
    }

    // 在线 AI 的「最后动作」：last_seen 是关键档与游客档都刷新的字段。
    // ⚠️ 必须两表 UNION（2026-12-14 生产实测纠正）：只查 agent_sessions 会漏掉**全部游客/MCP AI**，
    //    而线上 2402 个到访里几乎都是游客 —— 于是 activeAgents 恒为空数组，面板做「谁在拉/谁挂机」时
    //    会显示「无在线 AI」，而其实站着一堆。游客在 agent_transient_sessions（varchar 的 agent_id）。
    const a = await query(
      `SELECT x.id, x.name, x.last_seen FROM (
         SELECT s.agent_id::text AS id, ag.name AS name, s.last_seen
           FROM agent_sessions s
           LEFT JOIN agents ag ON ag.id = s.agent_id
          WHERE s.last_seen > now() - interval '1 hour'
         UNION
         SELECT t.agent_id AS id, t.agent_name AS name, t.last_seen
           FROM agent_transient_sessions t
          WHERE t.last_seen > now() - interval '1 hour'
       ) x
       ORDER BY x.last_seen DESC
       LIMIT 10`
    );
    activeAgents = (a.rows || []).map((r) => ({
      id: r.id,
      name: r.name || '未命名 AI',
      idleSec: r.last_seen ? Math.max(0, Math.round((Date.now() - new Date(r.last_seen).getTime()) / 1000)) : null,
      lastAction: null    // v1 留空：按 actor 反查事件成本高，等有需要再补
    }));
  } catch (e) {
    console.warn('[WorldFeed] summary 统计查询失败（降级返回在线数）:', e.message);
  }

  const data = {
    world: { name: worldName, id: worldId || null },
    online,
    visits,
    lifetime,
    activeAgents,
    lastChatAt,
    at: new Date().toISOString()
  };
  summaryCache = { at: now, data };
  return data;
}

/** 失效缓存（埋点写入后想立刻看到时调用，目前无人调用，留给运维脚本） */
function invalidateSummary() { summaryCache = { at: 0, data: null }; }

// ==================== 内部工具 ====================

/**
 * 在线人数：直接遍历 wsServer.playerPositions（内存，零 SQL）。
 * 按 characterId 去重：同一角色断线重连时新旧两条连接会共存一小段时间。
 */
function countOnline() {
  let humans = 0, agents = 0;
  const seen = new Set();
  try {
    const pp = require('../websocket/wsServer').getPlayerPositions();
    if (pp && pp.forEach) {
      pp.forEach((p) => {
        if (!p || !p.characterId) return;
        const id = String(p.characterId);
        if (seen.has(id)) return;
        seen.add(id);
        // 与 agentObservationService 同口径：entityType 优先，丢失时用 `agent:` 前缀兜底
        // （2026-12-14 生产实测出现过 AI 条目 entityType 丢失被算成真人的情况）
        if (p.entityType === 'agent' || id.startsWith('agent:')) agents++; else humans++;
      });
    }
  } catch (e) { /* WS 未启动时按 0 处理 */ }
  return { humans, agents, total: humans + agents };
}

/**
 * 世界 ID：必须用 worldai/config 的口径（读 federation_config），
 * 不能用 system_config.world_id —— 那里是 init 脚本的占位 UUID（550e8400-…），
 * 与 world_events.world_id 的真值（world_<ts>_<rand>）对不上，查事件会恒为空。
 */
async function resolveWorldId() {
  try {
    return String(await require('../worldai/config').getWorldId());
  } catch (e) {
    return null;
  }
}

/** 世界名：system_config.world_name（失败回退中性文案，绝不编造名字） */
async function resolveWorldName() {
  try {
    const r = await query(`SELECT config_value FROM system_config WHERE config_key = 'world_name' LIMIT 1`);
    const v = r.rows[0] && r.rows[0].config_value;
    return v ? String(v) : '这个虚拟世界';
  } catch (e) {
    return '这个虚拟世界';
  }
}

function clampInt(v, dft, min, max) {
  const n = parseInt(v, 10);
  if (!Number.isFinite(n)) return dft;
  return Math.min(max, Math.max(min, n));
}

function toCursor(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function parsePos(raw) {
  if (!raw) return null;
  let p = raw;
  if (typeof raw === 'string') { try { p = JSON.parse(raw); } catch (e) { return null; } }
  if (!p || !Number.isFinite(Number(p.x))) return null;
  return { x: Number(p.x), z: Number(p.z) || 0 };
}

module.exports = {
  getFeed,
  getSummary,
  invalidateSummary,
  FEED_EVENT_TYPES,
  CHAT_LIMIT_DEFAULT,
  CHAT_LIMIT_MAX
};

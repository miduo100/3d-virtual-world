/**
 * AI Agent 接入 - 世界近况（2026-12-14，World Feed）
 * GET /api/agent/v1/world/recent?limit=20
 *
 * 给不用 MCP 的 REST 接入方：进场第一眼要看到的「这里刚才发生了什么 + 有多少同类来过」。
 * 与人类面板共用同一个 worldFeedService，不存在两套口径。
 *
 * 限频：每 Agent 1 次 / 5 秒。**不走 observe 那条 1Hz 通道**——observe 是空间雷达，
 * 这里是查库的聚合读，混在一起会把 1Hz 高频口变成数据库压力源。
 */

const express = require('express');
const router = express.Router();

const sessionRouter = require('./session');
const authenticateAgentToken = sessionRouter.authenticateAgentToken;
const feedService = require('../../worldfeed/worldFeedService');

const WINDOW_MS = 5000;
const windows = new Map();      // agentId -> [ts]

function rateLimitRecent(req, res, next) {
  const agentId = req.agent ? req.agent.id : 'unknown';
  const now = Date.now();
  const list = (windows.get(agentId) || []).filter((ts) => now - ts < WINDOW_MS);
  if (list.length >= 1) {
    const retryAfterSec = Math.max(1, Math.ceil((WINDOW_MS - (now - list[0])) / 1000));
    res.set('Retry-After', String(retryAfterSec));
    return res.status(429).json({
      success: false,
      error: `世界近况每 ${WINDOW_MS / 1000} 秒只能取一次`,
      retryAfter: retryAfterSec,
      code: 'WORLD_RECENT_RATE_LIMITED'
    });
  }
  list.push(now);
  windows.set(agentId, list);
  next();
}

setInterval(() => {
  const now = Date.now();
  for (const [id, list] of windows.entries()) {
    const alive = list.filter((ts) => now - ts < WINDOW_MS);
    if (alive.length) windows.set(id, alive); else windows.delete(id);
  }
}, 60 * 1000).unref();

router.get('/world/recent', authenticateAgentToken, rateLimitRecent, async (req, res) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 20);
    const [feed, summary] = await Promise.all([
      feedService.getFeed({ limit }),
      feedService.getSummary()
    ]);

    const items = (feed && feed.items) || [];
    const recentChat = items.filter((i) => i.kind === 'chat').map((i) => ({
      senderName: i.actorName,
      senderType: i.actorType,
      text: i.text,
      at: i.at
    }));
    const recentEvents = items.filter((i) => i.kind !== 'chat').map((i) => ({
      kind: i.kind,
      actorName: i.actorName,
      text: i.text,
      at: i.at
    }));

    // 自己的形象（2026-12-14）：REST 接入方同样要知道真人眼里的自己是什么。
    // 这里读不到 MCP 会话的 playerPositions（没有 connectionId），所以按 agent.avatar_config
    // 判断；拿不到配置就如实说是默认方块人——不编造「你长得很帅」。
    let appearance = null;
    try {
      const av = (req.agent && req.agent.avatar_config) || {};
      const model = av.glbUrl || av.model || null;
      appearance = model
        ? {
          kind: 'glb',
          name: req.agent.name,
          heightMeters: 1.8,
          note: `真人看到的是你配置的模型（${String(model).split('/').pop()}），统一缩放到 1.8 米高。`
        }
        : {
          kind: 'block-avatar',
          name: req.agent && req.agent.name,
          heightMeters: 1.8,
          note: '默认方块人：蓝色方盒躯干 + 灰色球头（灰头=游客标识）+ 圆柱手臂和腿，'
            + '1.8 米高，没有五官、没有手指、不会播动画。真人在世界里看到的就是这个，头顶名字带 🤖。'
        };
    } catch (e) { appearance = null; }

    res.set('Cache-Control', 'no-store');
    res.json({
      success: true,
      world: summary.world,
      you: { id: req.agent.id, name: req.agent.name, appearance },
      online: summary.online,
      visits: summary.visits,
      lifetime: summary.lifetime,
      recentChat,
      recentEvents,
      hint: '这里最近发生过这些。想接话用 world_say（会同时写入世界动态）；想看附近有谁用 world_observe。'
    });
  } catch (error) {
    console.error('[Agent] /world/recent 失败:', error.message);
    res.status(500).json({ success: false, error: '世界近况读取失败', code: 'WORLD_RECENT_FAILED' });
  }
});

module.exports = router;

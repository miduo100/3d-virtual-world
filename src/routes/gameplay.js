/**
 * 真人玩法路由（/api/gameplay）—— AI World Brain · Phase 6 · 用户拍板②：真人交互前端
 * 济宁米多信息科技有限公司 版权所有 · 888@miduo100.com / 15660440944
 * ------------------------------------------------------------------
 * 前端 public/js/worldInteractions.js 调用：
 *   GET  /nearby?x=&z=            附近交互点 + 后台已发布任务（游客也可看）
 *   POST /interact                交互（玩家 JWT；服务端判定口径与 Agent 完全一致）
 *   POST /tasks/:id/claim         领取公开任务（玩家 JWT）
 *   POST /tasks/:id/reward        已完成任务领奖入包（玩家 JWT）
 *   GET  /tasks/mine              我的进行中任务
 *   POST /tasks/evaluate          以当前角色在线位置检查到达
 *   POST /tasks/:id/inspect       到场查看，按顺序推进
 *   GET  /activities?x=&z=        可加入的活动
 *   POST /activities/:id/join     加入活动（玩家 JWT）
 * 写请求走玩家 JWT（挂载层 apiWriteGuard 'user' + 路由内二次校验）。
 */
'use strict';

const express = require('express');
const rewardTransfer = require('../services/rewardTransfer');
const router = express.Router();
const { authenticateToken } = require('../middleware/auth');
const interactionService = require('../worldai/gameplay/interactionService');
const playerTasks = require('../worldai/gameplay/playerTasks');
const activityService = require('../worldai/gameplay/activityService');
const worldAiConfig = require('../worldai/config');

function myId(req) {
  return req.user && req.user.userId ? String(req.user.userId) : null;
}

// GET /api/gameplay/nearby?x=&z= —— 附近交互点 + 公开任务（公开读）
router.get('/nearby', async (req, res) => {
  try {
    const pos = { x: Number(req.query.x) || 0, z: Number(req.query.z) || 0 };
    const worldId = await worldAiConfig.getWorldId();
    const near = await interactionService.findNearby(pos, { worldId, regionKey: req.query.regionKey || undefined });
    const tasks = await playerTasks.list(worldId);
    const activities = (await activityService.listActivities({ worldId }))
      .filter((a) => ['announced', 'running'].indexOf(a.status) >= 0);
    res.json({ success: true, interactions: near.items, tasks, activities });
  } catch (e) {
    console.error('[gameplay nearby]', e.message);
    res.status(500).json({ error: '读取附近交互失败' });
  }
});

// POST /api/gameplay/interact { interactionId?, interactionKey?, x, z } —— 真人交互（玩家 JWT）
router.post('/interact', authenticateToken, async (req, res) => {
  try {
    const uid = myId(req);
    if (!uid) return res.status(401).json({ error: '未授权：缺少玩家token' });
    const cfg = await worldAiConfig.getConfig();
    const r = await interactionService.interact({
      transfer: rewardTransfer.from(req),
      actorType: 'human', actorId: uid,
      position: { x: Number(req.body.x) || 0, z: Number(req.body.z) || 0 },
      interactionKey: req.body.interactionKey || undefined,
      interactionId: req.body.interactionId || undefined,
      worldId: cfg.world_id, regionKey: req.body.regionKey || undefined,
    });
    res.status(r.ok ? 200 : 400).json({ success: r.ok, ...r });
  } catch (e) {
    if (e.status === 403) return res.status(403).json({ error: e.message });
    console.error('[gameplay interact]', e.message);
    res.status(500).json({ error: '交互失败' });
  }
});

function taskRoute(handler) {
  return async (req, res) => {
    try {
      const uid = myId(req);
      if (!uid) return res.status(401).json({ error: '请先登录' });
      const result = await handler(await worldAiConfig.getWorldId(), uid, req);
      res.json({ success: true, ...result });
    } catch (error) {
      if (error instanceof playerTasks.TaskError || error.status === 403) return res.status(error.status).json({ error: error.message });
      console.error('[gameplay tasks]', error.message);
      res.status(500).json({ error: '任务操作失败，请稍后再试' });
    }
  };
}

router.get('/tasks/mine', authenticateToken, taskRoute(async (world, uid) => ({
  tasks: await playerTasks.mine(world, uid)
})));
router.post('/tasks/:id/claim', authenticateToken, taskRoute((world, uid, req) =>
  playerTasks.claim(world, uid, req.params.id)));
router.post('/tasks/:id/reward', authenticateToken, taskRoute(async (world, uid, req) => {
  const transfer = rewardTransfer.from(req);
  const result = await playerTasks.claimReward(world, uid, req.params.id, transfer);
  return { ...result, ...await rewardTransfer.send(transfer) };
}));
router.post('/tasks/evaluate', authenticateToken, taskRoute((world, uid, req) =>
  playerTasks.advance(world, uid, req.body?.characterId)));
router.post('/tasks/:id/inspect', authenticateToken, taskRoute((world, uid, req) =>
  playerTasks.advance(world, uid, req.body?.characterId, { taskId: req.params.id, index: req.body?.index })));

// GET /api/gameplay/activities —— 可加入的活动（公开读）
router.get('/activities', async (req, res) => {
  try {
    const cfg = await worldAiConfig.getConfig();
    const rows = (await activityService.listActivities({ worldId: cfg.world_id }))
      .filter((a) => ['announced', 'running'].indexOf(a.status) >= 0);
    res.json({ success: true, activities: rows });
  } catch (e) {
    console.error('[gameplay activities]', e.message);
    res.status(500).json({ error: '读取活动失败' });
  }
});

// POST /api/gameplay/activities/:id/join —— 加入活动（玩家 JWT）
router.post('/activities/:id/join', authenticateToken, async (req, res) => {
  try {
    const uid = myId(req);
    if (!uid) return res.status(401).json({ error: '未授权：缺少玩家token' });
    const r = await activityService.join(req.params.id, 'human', uid, rewardTransfer.from(req));
    res.status(r.ok ? 200 : 400).json({ success: r.ok, ...r });
  } catch (e) {
    if (e.status === 403) return res.status(403).json({ error: e.message });
    console.error('[gameplay join]', e.message);
    res.status(500).json({ error: '加入失败' });
  }
});

module.exports = router;

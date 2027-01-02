/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * routes/worldPickups.js — 主世界定时定点发放（2026-12-23）
 * ------------------------------------------------------------------
 * 玩家端（挂 /api/world-pickups，不挂 apiWriteGuard，路由内二次校验玩家 JWT）：
 *   GET  /                当前场上可拾取的拾取物（公开读，游客也能看见）
 *   POST /:id/pick        拾取（玩家 JWT；body {x,z} 由服务端校验距离）
 *
 * 后台端（挂 /api/admin/world-pickups，必须在 /api/admin 宽前缀之前挂载）：
 *   GET    /rules               规则列表（含场上未领数/已领总数）
 *   POST   /rules               新建规则
 *   PUT    /rules/:id           编辑规则
 *   DELETE /rules/:id           删除规则（连带拾取物）
 *   POST   /rules/:id/run-now   立即开一轮
 *   POST   /rules/:id/clear     清空当前场上未拾取
 *   GET    /rules/:id/pickups   最近 50 条拾取物/领取记录
 */
'use strict';

const express = require('express');
const { authenticateToken } = require('../middleware/auth');
const { authenticateAdminToken } = require('../middleware/adminAuth');
const svc = require('../services/worldPickupService');
const rewardTransfer = require('../services/rewardTransfer');

const playerRouter = express.Router();
const adminRouter = express.Router();

// ============================================================
// 玩家端
// ============================================================
playerRouter.get('/', async (req, res) => {
  try {
    const pickups = await svc.listActivePickups();
    res.json({ pickups });
  } catch (e) {
    console.error('[world-pickups list]', e);
    res.status(500).json({ error: '获取拾取物失败' });
  }
});

playerRouter.post('/:id/pick', authenticateToken, async (req, res) => {
  try {
    const userId = req.user && req.user.userId;
    if (!userId) return res.status(401).json({ error: '未授权：缺少玩家token' });
    const { x, y, z } = req.body || {};
    const transfer = rewardTransfer.from(req);
    const r = await svc.pickPickup(req.params.id, String(userId), { x: Number(x), y: Number(y), z: Number(z) }, transfer);
    if (!r.ok) {
      const map = {
        PICKUP_NOT_FOUND: [404, r.reason || '拾取物不存在'],
        PICKUP_GONE: [410, r.reason || '已被其他玩家拾取'],
        PICKUP_EXPIRED: [410, r.reason || '拾取物已过期消失'],
        TOO_FAR: [400, r.reason || '距离太远'],
        LIMIT_ROUND: [409, r.reason || '本轮已达领取上限'],
        LIMIT_TOTAL: [409, r.reason || '已达领取上限'],
        POOL_EMPTY: [503, r.reason || '奖励已被领完'],
        USER_REQUIRED: [401, r.reason || '请先登录'],
      };
      const m = map[r.code] || [400, r.reason || '拾取失败'];
      return res.status(m[0]).json({ error: m[1], code: r.code });
    }
    res.json({ message: '拾取成功', item: r.item, ...await rewardTransfer.send(transfer) });
  } catch (e) {
    if (e.status && e.code) return res.status(e.status).json({ error: e.message, code: e.code });
    console.error('[world-pickups pick]', e.code);
    res.status(500).json({ error: '拾取失败' });
  }
});

// ============================================================
// 后台端
// ============================================================
adminRouter.use(authenticateAdminToken);

function send(r, res, okStatus) {
  if (!r || r.ok === false) {
    const map = { RULE_NOT_FOUND: 404, NO_STOCK: 409, NO_POOL: 400, RULE_DISABLED: 400 };
    const code = map[r && r.code] || 400;
    return res.status(code).json({ error: (r && r.reason) || '操作失败', code: r && r.code });
  }
  res.status(okStatus || 200).json(r);
}

adminRouter.get('/rules', async (req, res) => {
  try {
    res.json({ rules: await svc.listRules() });
  } catch (e) {
    console.error('[admin pickup rules]', e);
    res.status(500).json({ error: '获取发放规则失败' });
  }
});

adminRouter.post('/rules', async (req, res) => {
  try {
    send(await svc.createRule(req.body), res, 201);
  } catch (e) {
    if (e && e.message && !e.code) return res.status(400).json({ error: e.message });
    console.error('[admin pickup create]', e);
    res.status(500).json({ error: '创建发放规则失败' });
  }
});

adminRouter.put('/rules/:id', async (req, res) => {
  try {
    send(await svc.updateRule(req.params.id, req.body), res);
  } catch (e) {
    if (e && e.message && !e.code) return res.status(400).json({ error: e.message });
    console.error('[admin pickup update]', e);
    res.status(500).json({ error: '保存发放规则失败' });
  }
});

adminRouter.delete('/rules/:id', async (req, res) => {
  try {
    send(await svc.deleteRule(req.params.id), res);
  } catch (e) {
    console.error('[admin pickup delete]', e);
    res.status(500).json({ error: '删除发放规则失败' });
  }
});

adminRouter.post('/rules/:id/run-now', async (req, res) => {
  try {
    send(await svc.runRuleNow(req.params.id), res);
  } catch (e) {
    console.error('[admin pickup run-now]', e);
    res.status(500).json({ error: '立即发放失败' });
  }
});

adminRouter.post('/rules/:id/clear', async (req, res) => {
  try {
    send(await svc.clearRuleActive(req.params.id), res);
  } catch (e) {
    console.error('[admin pickup clear]', e);
    res.status(500).json({ error: '清空失败' });
  }
});

adminRouter.get('/rules/:id/pickups', async (req, res) => {
  try {
    res.json({ pickups: await svc.listRulePickups(req.params.id) });
  } catch (e) {
    console.error('[admin pickup history]', e);
    res.status(500).json({ error: '获取发放记录失败' });
  }
});

module.exports = { playerRouter, adminRouter };

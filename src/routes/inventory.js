/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 */
const express = require('express');
const router = express.Router();
const { v4: uuidv4 } = require('uuid');
const { query, pool } = require('../database/db');
const { authenticateToken } = require('../middleware/auth');
const { authenticateAdminToken } = require('../middleware/adminAuth');
const { inventorySelect } = require('../services/displayTranslations');

// ============================================================
// 奖励池管理
// ============================================================

// GET /api/inventory/pools  列出所有奖励池
router.get('/pools', async (req, res) => {
  try {
    const result = await query(`
      SELECT rp.*,
        COUNT(rc.id)                                         AS total_codes,
        COUNT(CASE WHEN rc.is_claimed = FALSE
                    AND (rc.expires_at IS NULL OR rc.expires_at > NOW())
                    AND NOT EXISTS (SELECT 1 FROM world_drops d WHERE d.code_id=rc.id AND NOT d.is_picked AND d.expires_at > NOW())
               THEN 1 END)                                   AS available_codes,
        COUNT(CASE WHEN rc.is_claimed = TRUE THEN 1 END)     AS claimed_codes
      FROM reward_pools rp
      LEFT JOIN reward_codes rc ON rc.pool_id = rp.id
      GROUP BY rp.id
      ORDER BY rp.created_at DESC
    `);
    res.json({ pools: result.rows });
  } catch (e) {
    console.error('[pools list]', e);
    res.status(500).json({ error: '获取奖励池失败' });
  }
});

// POST /api/inventory/pools  创建奖励池
router.post('/pools', async (req, res) => {
  try {
    const { poolName, description } = req.body;
    if (!poolName) return res.status(400).json({ error: '奖励池名称不能为空' });
    const id = uuidv4();
    await query(
      'INSERT INTO reward_pools (id, pool_name, description) VALUES ($1,$2,$3)',
      [id, poolName, description || null]
    );
    res.json({ message: '奖励池创建成功', id });
  } catch (e) {
    console.error('[pools create]', e);
    res.status(500).json({ error: '创建奖励池失败' });
  }
});

// DELETE /api/inventory/pools/:id  删除奖励池
router.delete('/pools/:id', async (req, res) => {
  let client;
  try {
    // 奖励池删除会级联删除券码和背包记录。与玩法保存时的 FOR KEY SHARE 配对。
    client = await pool.connect();
    await client.query('BEGIN');
    await client.query('SELECT id FROM reward_pools WHERE id=$1 FOR UPDATE', [req.params.id]);
    const bound = await client.query(
      `SELECT 1 FROM world_tasks WHERE source_template=$1 AND reward->>'poolId'=$2::uuid::text LIMIT 1`,
      [require('../worldai/gameplay/playerTasks').TEMPLATE, req.params.id]);
    if (bound.rowCount) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: '玩法任务正在使用该奖励池，无法删除' });
    }
    await client.query('DELETE FROM reward_pools WHERE id=$1', [req.params.id]);
    await client.query('COMMIT');
    res.json({ message: '奖励池已删除' });
  } catch (e) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    if (e.constraint === 'federation_reward_outbox_code_id_fkey') {
      return res.status(409).json({ error: '奖励池中还有待回传的奖励，暂时无法删除', code: 'HOME_DELIVERY_PENDING' });
    }
    console.error('[pools delete]', e);
    res.status(500).json({ error: '删除奖励池失败' });
  } finally {
    client?.release();
  }
});

// ============================================================
// 兑换码导入
// ============================================================

// POST /api/inventory/pools/:id/import  批量导入兑换码
// body: { codes: [ { code, rewardName, rewardDesc, platformUrl, expiresAt } ] }
router.post('/pools/:id/import', async (req, res) => {
  try {
    const { id: poolId } = req.params;
    const { codes } = req.body;
    if (!Array.isArray(codes) || !codes.length) {
      return res.status(400).json({ error: 'codes 不能为空数组' });
    }

    // 验证奖励池存在
    const poolRes = await query('SELECT id FROM reward_pools WHERE id=$1', [poolId]);
    if (!poolRes.rows.length) return res.status(404).json({ error: '奖励池不存在' });

    let imported = 0;
    let skipped = 0;
    for (const item of codes) {
      if (!item.code || !item.rewardName) { skipped++; continue; }
      const id = uuidv4();
      try {
        await query(
          `INSERT INTO reward_codes (id, pool_id, code, reward_name, reward_desc, platform_url, expires_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [id, poolId, item.code.trim(), item.rewardName, item.rewardDesc || null, item.platformUrl || null, item.expiresAt || null]
        );
        imported++;
      } catch (dupErr) {
        skipped++; // 重复 code 跳过
      }
    }

    res.json({ message: `导入完成：成功 ${imported} 条，跳过 ${skipped} 条`, imported, skipped });
  } catch (e) {
    console.error('[import codes]', e);
    res.status(500).json({ error: '导入失败' });
  }
});

// GET /api/inventory/pools/:id/codes  查看某奖励池的码列表
router.get('/pools/:id/codes', authenticateAdminToken, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const result = await query(
      `SELECT rc.*, u.username AS claimed_by_name
       FROM reward_codes rc
       LEFT JOIN users u ON u.id = rc.claimed_by
       WHERE rc.pool_id = $1
       ORDER BY rc.created_at DESC`,
      [req.params.id]
    );
    res.json({ codes: result.rows });
  } catch (e) {
    console.error('[pool codes]', e);
    res.status(500).json({ error: '获取码列表失败' });
  }
});

// ============================================================
// 世界掉落物（供客户端查询）
// ============================================================

// GET /api/inventory/drops  获取当前世界有效掉落物（未被拾取且未过期）
router.get('/drops', async (req, res) => {
  try {
    const result = await query(`
      SELECT wd.id, wd.position, wd.expires_at,
             rc.reward_name
      FROM world_drops wd
      JOIN reward_codes rc ON rc.id = wd.code_id
      WHERE wd.is_picked = FALSE AND wd.expires_at > NOW()
        AND NOT rc.is_claimed AND (rc.expires_at IS NULL OR rc.expires_at > NOW())
      ORDER BY wd.dropped_at DESC
    `);
    res.json({ drops: result.rows });
  } catch (e) {
    console.error('[drops]', e);
    res.status(500).json({ error: '获取掉落物失败' });
  }
});

const { getHome, requestHome } = require('../services/federatedHome');
const delivery = require('../services/homeDelivery');

function inventoryError(res, error, fallback) {
  // 只透传联邦层归一化的错误码，不向客户端回显请求头、数据库异常或远端原始响应。
  if (Number.isInteger(error.status) && error.status >= 400 && error.status < 600) {
    const expired = error.status === 401 || error.status === 403;
    return res.status(error.status).json({
      error: expired ? '家园授权已失效，请从家园重新传送' : '家园暂时无法访问，请稍后重试',
      code: error.code || 'HOME_UNAVAILABLE'
    });
  }
  console.warn('[Inventory]', fallback, error.code);
  return res.status(500).json({ error: fallback, code: 'INVENTORY_FAILED' });
}

function homeReceipt(res, inventoryId, rewardName) {
  const pending = !inventoryId;
  return res.status(pending ? 202 : 200).json({
    pending, message: pending ? '奖励已保留，等待家园确认' : '奖励已写入家园背包',
    item: { id: inventoryId || null, rewardName }
  });
}

// 两条路径均由当前站验登录，再按签名家园上下文发放。同一事务写当地背包和待发记录，提交后立即投递。
function pickup(legacy) {
  return async (req, res) => {
    try {
      const { dropId } = req.params;
      const userId = req.user?.userId;
      if (!userId) return res.status(401).json({ error: '请先登录', code: 'AUTH_REQUIRED' });
      const home = getHome(req);
      if (legacy && !home) {
        return res.status(409).json({ error: '请从家园重新传送', code: 'HOME_AUTH_REQUIRED' });
      }
      if (home) {
        const prior = await delivery.previousDelivery(dropId, userId, home);
        if (prior) return homeReceipt(res, prior.inventory_id, prior.reward_name);
        // 已在传送签收时校验过家园签名。短暂离线不能阻止原券入包和排队。
        if (!home.grant) return res.status(403).json({ error: '请从家园重新传送', code: 'HOME_AUTH_REQUIRED' });
        await delivery.refreshGrant(home);
      }
      const picked = await require('../worldai/gameplay/rewardService').pickDrop(dropId, userId, { home });
      if (!picked.ok) {
        if (home && picked.code === 'ALREADY_PICKED') {
          const prior = await delivery.previousDelivery(dropId, userId, home);
          if (prior) return homeReceipt(res, prior.inventory_id, prior.reward_name);
        }
        const status = { DROP_NOT_FOUND: 404, ALREADY_PICKED: 400, EXPIRED: 400, LIMIT_REACHED: 409, CODE_UNAVAILABLE: 409 };
        return res.status(status[picked.code] || 500).json({ error: picked.reason, code: picked.code });
      }
      const drop = picked.drop;
      if (home) {
        // 到这里事务已经提交。即使发送或记录回执失败，重试任务仍在，不能误报为掉落领取失败。
        const inventoryId = await delivery.deliver(drop.id).catch(() => null);
        return homeReceipt(res, inventoryId, drop.reward_name);
      }
      try {
        require('../worldai/perception/eventLog').log({
          type: 'object_interact', actorType: 'human', actorId: String(userId), targetId: String(dropId),
          payload: { action: 'pick', rewardName: String(drop.reward_name || '').slice(0, 40) }
        });
      } catch (e) { /* 埋点失败不影响已提交的领取 */ }
      res.json({
        message: '拾取成功', pending: false,
        item: {
          id: picked.inventoryId, rewardName: drop.reward_name, rewardDesc: drop.reward_desc,
          code: drop.code, platformUrl: drop.platform_url
        }
      });
    } catch (err) {
      return inventoryError(res, err, '拾取失败');
    }
  };
}

router.post('/drops/:dropId/pick', pickup(false));
router.post('/drops/:dropId/mark-picked', pickup(true));

// 旧版浏览器凭通用登录令牌自行拼装奖励，缺乏来源证明。新投递仅经服务器间验签入口。
router.post('/remote-add', (req, res) => {
  if (!req.body?.homeUserId) return res.status(400).json({ error: 'homeUserId 必填', code: 'HOME_USER_REQUIRED' });
  res.status(409).json({ error: '请升级发奖世界并从家园重新传送', code: 'HOME_UPGRADE_REQUIRED' });
});

// ============================================================
// 玩家背包
// ============================================================

// GET /api/inventory/bag/:userId  获取玩家背包
router.get('/bag/:userId', authenticateToken, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  if (!req.user?.userId || String(req.user.userId).toLowerCase() !== req.params.userId.toLowerCase()) {
    return res.status(403).json({ error: '只能查看自己的背包', code: 'BAG_FORBIDDEN' });
  }
  try {
    const home = getHome(req);
    if (home) {
      const data = await requestHome(home, 'bag', {});
      if (!Array.isArray(data?.items)) {
        return res.status(502).json({ error: '家园背包响应无效', code: 'HOME_BAG_INVALID' });
      }
      const pendingCount = await delivery.refreshGrant(home);
      return res.json({ items: data.items, pendingCount });
    }
    const result = await query(inventorySelect, [req.user.userId]);
    const items = require('../services/homeProfile').direct(req.user)
      ? await require('../services/legacyBagCopies').withCopies(req.user.userId, result.rows, true)
      : result.rows;
    res.json({ items });
  } catch (e) {
    return inventoryError(res, e, '获取背包失败');
  }
});

// POST /api/inventory/bag/:itemId/use  标记物品为已使用
// body: { userId }
router.post('/bag/:itemId/use', async (req, res) => {
  try {
    const { itemId } = req.params;
    const { userId: bodyUserId } = req.body;
    // 安全修复 D2：身份只从 token 派生（上下文无身份时保持修复前行为，便于保险丝回退）
    const userId = (req.user && req.user.userId) || bodyUserId;
    await query(
      `UPDATE player_inventory SET is_used=TRUE, used_at=NOW()
       WHERE id=$1 AND user_id=$2`,
      [itemId, userId]
    );
    res.json({ message: '已标记为使用' });
  } catch (e) {
    console.error('[use item]', e);
    res.status(500).json({ error: '操作失败' });
  }
});

// ============================================================
// 后台发放记录
// ============================================================

// GET /api/inventory/admin/issued  管理后台查看所有发放记录
router.get('/admin/issued', authenticateAdminToken, async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const result = await query(`
      SELECT pi.id, pi.acquired_at, pi.is_used, pi.used_at,
             u.username,
             rc.reward_name, rc.code, rc.pool_id,
             rp.pool_name
      FROM player_inventory pi
      JOIN users u ON u.id = pi.user_id
      JOIN reward_codes rc ON rc.id = pi.code_id
      JOIN reward_pools rp ON rp.id = rc.pool_id
      ORDER BY pi.acquired_at DESC
      LIMIT 200
    `);
    res.json({ records: result.rows });
  } catch (e) {
    console.error('[admin issued]', e);
    res.status(500).json({ error: '获取发放记录失败' });
  }
});

// POST /api/inventory/redeem  真人凭码兑换入背包（AI World Brain Phase 6 · 方案 A：Agent 发码→真人兑换）
// body: { code }；身份从玩家 JWT 派生（无 token 401）
router.post('/redeem', authenticateToken, async (req, res) => {
  try {
    if (!req.user || !req.user.userId) return res.status(401).json({ error: '未授权：缺少玩家token' });
    const rewardTransfer = require('../services/rewardTransfer');
    const transfer = rewardTransfer.from(req);
    const r = await require('../services/rewardRedeem').redeemByCode(req.user.userId, req.body && req.body.code, transfer);
    if (!r.ok) {
      const map = { CODE_REQUIRED: 400, CODE_INVALID: 400, CODE_NOT_FOUND: 404, CODE_EXPIRED: 400, CODE_ALREADY_CLAIMED: 400 };
      return res.status(map[r.code] || 500).json({ error: r.reason });
    }
    res.json({ message: r.deduped ? '该兑换码已在你的背包中' : '兑换成功', item: r.item,
      inventoryId: r.inventoryId, deduped: !!r.deduped, ...await rewardTransfer.send(transfer) });
  } catch (e) {
    if (e.status && e.code) return inventoryError(res, e, '兑换失败');
    console.error('[redeem]', e.code);
    res.status(500).json({ error: '兑换失败' });
  }
});

module.exports = router;

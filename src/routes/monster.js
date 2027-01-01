/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 */
const express = require('express');
const router = express.Router();
const { v4: uuidv4 } = require('uuid');
const { query, pool } = require('../database/db');
const { isDeepStrictEqual } = require('node:util');

const runtime = require('../services/monsterRuntime');
const { normalize, reject } = require('../services/monsterCombatConfig');
const { getAttacker, resolveHit, addExperience, tryDropReward } = require('../services/monsterCombat');

function route(fn) {
  return async (req, res) => {
    try {
      await fn(req, res);
    } catch (error) {
      if (error.status && error.status < 500) {
        return res.status(error.status).json({ error: error.message, code: error.code, ...error.details });
      }
      if (error.code === '22P02') return res.status(400).json({ error: '编号或配置格式错误' });
      console.error('[monster]', error);
      res.status(500).json({ error: '怪物操作失败，请稍后重试' });
    }
  };
}

// 管理端和战斗端均在同一行锁下读取当前血量、活动时段及复活计划。
async function withMonster(id, work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query('SELECT * FROM monsters WHERE id = $1 FOR UPDATE', [id]);
    if (!rows.length) reject(404, '怪物不存在', 'MONSTER_NOT_FOUND');
    const result = await work(client, rows[0]);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

function fieldsOf(patch) {
  // 列名只取 normalize 的白名单或本路由写入的固定字段，值全部参数化。
  const keys = Object.keys(patch);
  const values = keys.map(key => {
    const value = patch[key];
    if (value != null && (key === 'patrol_path' || key === 'spawn_position')) return JSON.stringify(value);
    return value;
  });
  return { keys, values };
}

async function validatePool(db, poolId) {
  if (!poolId) return;
  const { rows } = await db.query('SELECT id FROM reward_pools WHERE id=$1', [poolId]);
  if (!rows.length) reject(400, '奖励池不存在，请重新选择');
}

router.get('/', route(async (req, res) => {
  const result = await query(`
    SELECT m.*, rp.pool_name, COALESCE(pool.remaining,0) AS pool_remaining,
           COALESCE(d.drop_count,0) AS drop_count, COALESCE(d.picked_count,0) AS picked_count
      FROM monsters m
      LEFT JOIN reward_pools rp ON rp.id=m.drop_pool_id
      LEFT JOIN (
        SELECT pool_id, COUNT(*)::int AS remaining FROM reward_codes rc
        WHERE NOT is_claimed AND (expires_at IS NULL OR expires_at > NOW())
          AND NOT EXISTS (SELECT 1 FROM world_drops wd WHERE wd.code_id=rc.id AND NOT wd.is_picked AND wd.expires_at > NOW())
        GROUP BY pool_id
      ) pool ON pool.pool_id=m.drop_pool_id
      LEFT JOIN (
        SELECT monster_id, COUNT(*)::int AS drop_count, (COUNT(*) FILTER (WHERE is_picked))::int AS picked_count
        FROM world_drops WHERE monster_id IS NOT NULL GROUP BY monster_id
      ) d ON d.monster_id=m.id
    ORDER BY m.created_at DESC
  `);
  const now = Date.now();
  res.json({
    monsters: result.rows.map(row => ({ ...row, spawn_position: runtime.spawnOf(row), ...runtime.describe(row, now) })),
    serverTime: new Date(now).toISOString(),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone
  });
}));

router.post('/spawn', route(async (req, res) => {
  const patch = normalize(req.body);
  await validatePool({ query }, patch.drop_pool_id);
  patch.id = uuidv4();
  patch.is_active = true;
  patch.round_started_at = runtime.roundStart(patch);
  const { keys, values } = fieldsOf(patch);
  const inserted = await query(
    `INSERT INTO monsters (${keys.join(', ')}) VALUES (${keys.map((_, i) => '$' + (i + 1)).join(', ')}) RETURNING *`,
    values
  );
  runtime.sync(inserted.rows[0], { resetPosition: true });
  res.json({ message: 'Monster spawned', monsterId: patch.id });
}));

router.put('/:monsterId/transform', require('../middleware/auth').isAdmin, require('../services/actorTransform'), route(async (req,res) => {
  const row = await withMonster(req.params.monsterId, async (client,current) => {
    const result = await client.query(
      'UPDATE monsters SET spawn_position=spawn_position || $1::jsonb, updated_at=CURRENT_TIMESTAMP WHERE id=$2 RETURNING *',
      [JSON.stringify(req.actorPatch), current.id]);
    return result.rows[0];
  });
  runtime.sync(row, {resetPosition: !!req.actorPatch.manualHeight});
  res.json({success:true});
}));

router.put('/:monsterId', route(async (req, res) => {
  const { row, resetPosition } = await withMonster(req.params.monsterId, async (client, current) => {
    const patch = normalize(req.body, { ...current, spawn_position: runtime.spawnOf(current) });
    if (patch.spawn_position) patch.spawn_position = {...current.spawn_position, ...patch.spawn_position};
    await validatePool(client, patch.drop_pool_id);
    if ('schedule_mode' in patch) patch.round_started_at = runtime.roundStart({ ...current, ...patch });
    if (patch.respawn_seconds !== undefined && patch.respawn_seconds !== current.respawn_seconds && current.health <= 0) {
      patch.respawn_at = patch.respawn_seconds > 0 ? new Date(Date.now() + patch.respawn_seconds * 1000) : null;
    }
    const { keys, values } = fieldsOf(patch);
    if (!keys.length) reject(400, '请提交要更新的配置');
    const assignments = keys.map((key, i) => key + '=$' + (i + 1));
    const updated = await client.query(
      `UPDATE monsters SET ${assignments.join(', ')}, updated_at=CURRENT_TIMESTAMP WHERE id=$${keys.length + 1} RETURNING *`,
      [...values, current.id]
    );
    const resetPosition = ['spawn_position', 'move_range', 'move_speed', 'motion_enabled', 'patrol_mode', 'patrol_path']
      .some(key => key in patch && !isDeepStrictEqual(current[key], updated.rows[0][key]));
    return { row: updated.rows[0], resetPosition };
  });
  runtime.sync(row, { resetPosition });
  res.json({ message: '怪物已更新' });
}));

router.post('/:monsterId/respawn', route(async (req, res) => {
  const row = await withMonster(req.params.monsterId, async (client, current) => {
    const now = Date.now();
    const start = runtime.roundStart(current, now);
    const candidate = { ...current, round_started_at: start, health: current.max_health, is_active: true };
    if (runtime.describe(candidate, now).runtime_status !== 'alive') {
      reject(409, '仅在启用且处于出场时段时可刷新', 'MONSTER_INACTIVE');
    }
    const result = await client.query(
      `UPDATE monsters SET health=max_health, is_active=TRUE, respawn_at=NULL,
         round_started_at=$2, updated_at=CURRENT_TIMESTAMP WHERE id=$1 RETURNING *`,
      [current.id, start]
    );
    return result.rows[0];
  });
  runtime.sync(row, { resetPosition: true });
  res.json({ message: '怪物已满血刷新', currentHealth: row.health, maxHealth: row.max_health });
}));

router.delete('/:monsterId', route(async (req, res) => {
  const { rows } = await query('DELETE FROM monsters WHERE id = $1 RETURNING id', [req.params.monsterId]);
  if (!rows.length) reject(404, '怪物不存在', 'MONSTER_NOT_FOUND');
  runtime.remove(rows[0].id);
  res.json({ message: '怪物已删除' });
}));

router.post('/:monsterId/take-damage', route(async (req, res) => {
  const userId = req.user?.userId;
  const ws = require('../websocket/wsServer');
  const { row, hit } = await withMonster(req.params.monsterId, async (client, monster) => {
    const { actor, live } = await getAttacker(client, userId, req.body?.characterId, ws.getPlayerPositions());
    const now = Date.now();
    const state = runtime.describe(monster, now);
    const hit = resolveHit(monster, state, live, req.body?.damage, now, actor.attack_power);
    if (!hit.isDead) {
      const result = await client.query(
        'UPDATE monsters SET health=$1, updated_at=CURRENT_TIMESTAMP WHERE id=$2 RETURNING *',
        [hit.currentHealth, monster.id]
      );
      return { row: result.rows[0], hit };
    }

    // 只有持锁读到存活怪物并将血量降为零的请求，才会写击杀计数、经验和掉落。
    const respawnAt = monster.respawn_seconds > 0 ? new Date(now + monster.respawn_seconds * 1000) : null;
    const result = await client.query(
      `UPDATE monsters SET health=0, is_active=FALSE, kill_count=kill_count+1,
         respawn_at=$2, round_started_at=$3, updated_at=CURRENT_TIMESTAMP WHERE id=$1 RETURNING *`,
      [monster.id, respawnAt, runtime.roundStart(monster, now)]
    );
    hit.rewards = { exp: monster.reward_exp ?? 10 };
    Object.assign(hit, await addExperience(client, actor, hit.rewards.exp));
    hit.drop = await tryDropReward(client, monster, userId, state.current_position);
    return { row: result.rows[0], hit };
  });

  // 提交后才向在线玩家发布，不将事务中间状态或奖励内容广播给其他人。
  runtime.sync(row, hit.isDead ? { killed: true } : { hurt: true });
  const monsterId = row.id;
  try {
    if (hit.isDead) ws.broadcastToAll({ type: 'MONSTER_DIED', payload: { monsterId } });
    else ws.broadcastToAll({ type: 'MONSTER_HEALTH', payload: { monsterId, health: row.health, max_health: row.max_health } });
  } catch (e) { console.error('[monster] WS broadcast error:', e); }
  try {
    require('../worldai/perception/eventLog').log({
      type: 'object_interact', actorType: 'human', actorId: String(userId), targetId: String(monsterId),
      payload: { action: 'take_damage', damage: hit.effectiveDamage, health: hit.currentHealth }
    });
  } catch (e) { /* 埋点失败不影响已提交的战斗 */ }
  res.json({ message: hit.isDead ? 'Monster defeated' : 'Damage applied', ...hit });
}));

// ============================================================
// POST /api/monster/character/:characterId/take-damage  玩家受击
// ============================================================
router.post('/character/:characterId/take-damage', async (req, res) => {
  try {
    const { characterId } = req.params;
    const { damage } = req.body;

    // 安全修复 D2：只能对本人角色结算受击（上下文无身份时保持修复前行为，便于保险丝回退）
    const actorUserId = (req.user && req.user.userId) || null;
    if (actorUserId) {
      const own = await query(
        'SELECT id FROM characters WHERE id = $1 AND user_id = $2',
        [characterId, actorUserId]
      );
      if (!own.rows.length) return res.status(403).json({ error: '无权操作该角色' });
    }

    const charResult = await query(
      'SELECT health, max_health, respawn_point FROM characters WHERE id = $1',
      [characterId]
    );
    if (!charResult.rows.length) return res.status(404).json({ error: 'Character not found' });

    const character = charResult.rows[0];
    const newHealth = Math.max(0, character.health - damage);

    if (newHealth <= 0) {
      const respawnPoint = character.respawn_point || { x: 0, y: 0, z: 0 };
      await query(
        'UPDATE characters SET health=max_health, position=$1, updated_at=CURRENT_TIMESTAMP WHERE id=$2',
        [JSON.stringify(respawnPoint), characterId]
      );
      return res.json({ message: 'Character respawned', respawnPoint, health: character.max_health });
    }

    await query(
      'UPDATE characters SET health=$1, updated_at=CURRENT_TIMESTAMP WHERE id=$2',
      [newHealth, characterId]
    );
    res.json({ message: 'Character took damage', currentHealth: newHealth });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to apply damage' });
  }
});

module.exports = router;

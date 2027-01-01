const { v4: uuidv4 } = require('uuid');
const { reject } = require('./monsterCombatConfig');

// 关联在线记录，断开连接时不保留角色和冷却表。客户端连击距离 4 米，另留 2 米同步容差。
const lastAttack = new WeakMap();
const hitRange = 6;
const minIntervalMs = 150;

async function getAttacker(client, userId, characterId, players) {
  if (!userId) reject(401, '请先登录', 'AUTH_REQUIRED');
  // 锁定本人角色，保证同时命中不同怪物时经验也不会相互覆盖。
  const result = await client.query(
    `SELECT c.id, c.health, c.experience, c.level, c.attack_power,
            (SELECT pve_enabled FROM world_rules ORDER BY created_at LIMIT 1) AS pve_enabled
       FROM characters c
      WHERE c.user_id = $1 AND ($2::uuid IS NULL OR c.id = $2)
      ORDER BY c.created_at LIMIT 1 FOR UPDATE OF c`,
    [userId, characterId || null]
  );
  const actor = result.rows[0];
  if (!actor) reject(403, '无权操作该角色', 'CHARACTER_REQUIRED');
  if (actor.health <= 0) reject(409, '角色已死亡', 'CHARACTER_DEAD');
  if (actor.pve_enabled === false) {
    reject(403, '当前世界未开启打怪', 'PVE_DISABLED');
  }
  let live = null;
  for (const player of players.values()) {
    if (!player.isGuest && player.characterId === actor.id && player.position &&
        (!live || player.lastUpdate >= live.lastUpdate)) live = player;
  }
  if (!live) reject(409, '角色尚未连接世界，请稍后重试', 'PLAYER_OFFLINE');
  return { actor, live };
}

function resolveHit(monster, state, live, raw, now = Date.now(), attackPower = 10) {
  if (state.runtime_status !== 'alive' || !monster.is_active || monster.health <= 0) {
    reject(409, '怪物当前不可攻击', 'MONSTER_INACTIVE', { runtime_status: state.runtime_status });
  }
  // 普通连击随机系数为 0.9 到 1.2。用库中角色攻击力约束客户端上报值。
  if (!Number.isInteger(raw) || raw <= 0 || raw > 2147483647) reject(400, '无效的攻击伤害', 'INVALID_DAMAGE');
  const p = live.position;
  const target = state.current_position || monster.spawn_position;
  const distance = Math.hypot(p.x - target.x, p.y - target.y, p.z - target.z);
  if (!Number.isFinite(distance) || distance > hitRange) reject(409, '离怪物太远，请靠近再攻击', 'OUT_OF_RANGE');
  if (now - (lastAttack.get(live) ?? -Infinity) < minIntervalMs) reject(429, '攻击过快', 'ATTACK_COOLDOWN');
  lastAttack.set(live, now);

  const maxRoll = Math.max(1, Math.floor(attackPower * 1.2));
  const damage = Math.max(1, Math.min(raw, maxRoll) - (monster.defense ?? 0));
  const currentHealth = Math.max(0, monster.health - damage);
  return { effectiveDamage: monster.health - currentHealth, currentHealth, maxHealth: monster.max_health, isDead: currentHealth === 0 };
}

async function addExperience(client, actor, reward) {
  const experience = Math.min(2147483647, (actor.experience ?? 0) + reward);
  const level = Math.min(100, Math.floor(experience / 100) + 1);
  if (reward > 0 && level > actor.level) {
    await client.query(
      'UPDATE characters SET experience=$1, level=$2, max_health=$3, health=$3, updated_at=CURRENT_TIMESTAMP WHERE id=$4',
      [experience, level, 100 + (level - 1) * 10, actor.id]
    );
    return { levelUp: true, newLevel: level };
  }
  if (reward > 0) {
    await client.query('UPDATE characters SET experience=$1, updated_at=CURRENT_TIMESTAMP WHERE id=$2', [experience, actor.id]);
  }
  return { levelUp: false, newLevel: null };
}

// 与击杀、经验共用一个事务。保留原有 world_drops 拾取方式，不在这里直接写背包。
async function tryDropReward(client, monster, userId, position) {
  if (!monster.drop_pool_id || Math.random() >= Number(monster.drop_rate ?? 0)) return null;
  if (monster.drop_max_per_user > 0) {
    const count = await client.query(
      'SELECT COUNT(*) AS cnt FROM world_drops WHERE monster_id=$1 AND is_picked AND picked_by=$2',
      [monster.id, userId]
    );
    if (Number(count.rows[0].cnt) >= monster.drop_max_per_user) return null;
  }
  const available = await client.query(
    `SELECT rc.id, rc.reward_name FROM reward_codes rc
      WHERE rc.pool_id = $1 AND NOT rc.is_claimed
        AND (rc.expires_at IS NULL OR rc.expires_at > NOW())
        AND NOT EXISTS (SELECT 1 FROM world_drops d WHERE d.code_id=rc.id AND NOT d.is_picked AND d.expires_at > NOW())
      ORDER BY rc.created_at LIMIT 1 FOR UPDATE SKIP LOCKED`, [monster.drop_pool_id]
  );
  const code = available.rows[0];
  if (!code) return null;
  const dropId = uuidv4();
  const expireSeconds = monster.drop_expire_seconds ?? 120;
  await client.query(
    'INSERT INTO world_drops (id, code_id, monster_id, position, expires_at) VALUES ($1,$2,$3,$4,$5)',
    [dropId, code.id, monster.id, JSON.stringify(position), new Date(Date.now() + expireSeconds * 1000)]
  );
  return { dropId, position, rewardName: code.reward_name, expireSeconds };
}

module.exports = { getAttacker, resolveHit, addExperience, tryDropReward };

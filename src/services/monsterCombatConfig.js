// 管理端输入只在这里映射到允许写入的列。编辑为部分更新，未提交的字段保持原值。
const presets = {
  slime:    [20, 3, 5, 'slime', '#44ff88'],
  goblin:   [30, 5, 10, 'goblin', '#88cc44'],
  orc:      [50, 8, 20, 'golem', '#886644'],
  skeleton: [40, 6, 15, 'ghost', '#cccccc'],
  spider:   [35, 7, 12, 'spider', '#333333'],
  boss:     [300, 25, 100, 'boss', '#ff4444'],
  dragon:   [150, 20, 50, 'golem', '#cc2222']
};

function reject(status, message, code = 'INVALID_CONFIG', details) {
  throw Object.assign(new Error(message), { status, code, details });
}

function number(value, label, min, max, integer = false) {
  const n = typeof value === 'string' && value.trim() ? Number(value) : value;
  if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) {
    reject(400, `${label}须为 ${min} 至 ${max} 之间的${integer ? '整数' : '数值'}`);
  }
  return n;
}

function point(input, label) {
  const pos = {};
  for (const axis of ['x', 'y', 'z']) {
    pos[axis] = number(input?.[axis], label + ' ' + axis.toUpperCase(), -1000000, 1000000);
  }
  return pos;
}

function parseInstant(value) {
  if (value instanceof Date) return value;
  const date = typeof value === 'string' && /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}/.exec(value);
  if (!date || !Number.isFinite(Date.parse(value)) ||
      new Date(date[1]).toISOString().slice(0, 10) !== date[1]) {
    reject(400, '请填写有效的开始和结束日期时间');
  }
  return new Date(value);
}

function schedule(body, current) {
  const mode = body.scheduleMode ?? current?.schedule_mode ?? 'always';
  const fields = { schedule_mode: mode, starts_at: null, ends_at: null, daily_start: null, daily_end: null };
  if (mode === 'window') {
    fields.starts_at = parseInstant(body.startsAt ?? current?.starts_at);
    fields.ends_at = parseInstant(body.endsAt ?? current?.ends_at);
    if (fields.ends_at <= fields.starts_at) reject(400, '结束时间必须晚于开始时间');
  } else if (mode === 'daily') {
    const start = body.dailyStart ?? current?.daily_start;
    const end = body.dailyEnd ?? current?.daily_end;
    const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
    if (![start, end].every(t => typeof t === 'string' && clock.test(t)) || start === end) {
      reject(400, '每日起止时间须为不同的 HH:mm，可跨午夜');
    }
    fields.daily_start = start;
    fields.daily_end = end;
  } else if (mode !== 'always') {
    reject(400, '未知的出场时间模式');
  }
  return fields;
}

function normalize(body, current = null) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) reject(400, '请提交怪物配置');
  const create = !current;
  const patch = {};
  const name = body.monsterType === undefined ? 'slime' : body.monsterType;
  if (create || body.monsterType !== undefined) {
    if (typeof name !== 'string' || !name.trim() || [...name.trim()].length > 50) reject(400, '怪物名称须为 1 至 50 个字符');
    patch.monster_type = name.trim();
  }
  const [hp, atk, exp, shape, tint] = Object.hasOwn(presets, name) ? presets[name] : [50, 8, 10, 'slime', '#44ff88'];
  if (create || body.geometryType !== undefined) {
    const type = body.geometryType ?? shape;
    if (!['slime', 'goblin', 'golem', 'ghost', 'spider', 'boss'].includes(type)) reject(400, '请选择有效的怪物外形');
    patch.geometry_type = type;
  }
  if (create || body.geometryColor !== undefined) {
    const color = body.geometryColor ?? tint;
    if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) reject(400, '主色须为六位十六进制颜色');
    patch.geometry_color = color;
  }

  // 旧版表单只发送 health，含义同“最大血量”。只有刷新操作可以给已受伤的怪物加血。
  if (create || body.maxHealth !== undefined || body.health !== undefined) {
    patch.max_health = number(body.maxHealth ?? body.health ?? hp, '最大血量', 1, 2147483647, true);
    patch.health = create ? patch.max_health : Math.min(current.health, patch.max_health);
  }
  for (const [key, column, label, initial, min, max, integer = true] of [
    ['level', 'level', '等级', 1, 1, 999],
    ['attackPower', 'attack_power', '攻击力', atk, 0, 1000000],
    ['defense', 'defense', '防御力', 0, 0, 1000000],
    ['rewardExp', 'reward_exp', '经验奖励', exp, 0, 1000000],
    ['moveSpeed', 'move_speed', '移动速度', 2, 0, 100, false],
    ['moveRange', 'move_range', '活动半径', 10, 0, 10000, false],
    ['aggroRange', 'aggro_range', '仇恨范围', 10, 0, 10000, false],
    ['attackRange', 'attack_range', '攻击距离', 1.5, 0, 10000, false],
    ['respawnSeconds', 'respawn_seconds', '重生时间', 60, 0, 31536000],
    ['dropRate', 'drop_rate', '掉落概率', 0.3, 0, 1, false],
    ['dropExpireSeconds', 'drop_expire_seconds', '掉落保留时间', 120, 1, 604800],
    ['dropMaxPerUser', 'drop_max_per_user', '每人限领', 1, 0, 1000000]
  ]) {
    if (body[key] !== undefined) patch[column] = number(body[key], label, min, max, integer);
    else if (create) patch[column] = initial;
  }
  if (patch.drop_rate !== undefined && Math.abs(Math.round(patch.drop_rate * 100) - patch.drop_rate * 100) > 1e-8) {
    reject(400, '掉落概率请填写整数百分比');
  }
  if (body.dropPoolId !== undefined || create) {
    const pool = body.dropPoolId;
    if (pool != null && pool !== '' && (typeof pool !== 'string' ||
        !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(pool))) reject(400, '请选择有效的奖励池');
    patch.drop_pool_id = pool || null;
  }
  if (create || body.spawnPosition !== undefined) {
    patch.spawn_position = point(body.spawnPosition ?? { x: 0, y: 0, z: 0 }, '出生坐标');
  }
  for (const [key, column, initial] of [['enabled', 'enabled', true], ['motionEnabled', 'motion_enabled', false]]) {
    if (body[key] !== undefined && typeof body[key] !== 'boolean') reject(400, '启停设置须为布尔值');
    if (create || body[key] !== undefined) patch[column] = body[key] ?? initial;
  }
  if (create || body.patrolMode !== undefined) {
    patch.patrol_mode = body.patrolMode ?? 'random';
    if (!['fixed', 'random', 'patrol'].includes(patch.patrol_mode)) reject(400, '未知的巡逻模式');
  }
  if (body.patrolPath !== undefined || create) {
    const path = body.patrolPath ?? [];
    if (!Array.isArray(path) || path.length > 64) reject(400, '巡逻路径须为坐标数组，最多 64 个点');
    patch.patrol_path = path.length ? path.map((p, i) => point(p, '巡逻点 ' + (i + 1))) : null;
  }
  if (['motion_enabled', 'patrol_mode', 'patrol_path', 'spawn_position', 'move_range', 'move_speed'].some(key => key in patch)) {
    const merged = { ...current, ...patch };
    if (merged.motion_enabled && merged.patrol_mode !== 'fixed' && !(merged.move_range > 0 && merged.move_speed > 0)) {
      reject(400, '启用移动时，活动半径和速度必须大于 0');
    }
    if (merged.motion_enabled && merged.patrol_mode === 'patrol') {
      const path = merged.patrol_path;
      if (!Array.isArray(path) || path.length < 2 || path.length > 64 ||
          !path.some(p => p.x !== path[0].x || p.z !== path[0].z)) reject(400, '请设置 2 至 64 个巡逻点，至少两个水平位置不同');
      const center = merged.spawn_position;
      path.forEach((p, i) => {
        if (Math.hypot(p.x - center.x, p.z - center.z) > merged.move_range + 1e-6) {
          reject(400, `巡逻点 ${i + 1} 超出活动半径`);
        }
      });
    }
  }
  if (create || ['scheduleMode', 'startsAt', 'endsAt', 'dailyStart', 'dailyEnd'].some(key => body[key] !== undefined)) {
    Object.assign(patch, schedule(body, current));
  }
  return patch;
}

module.exports = { normalize, reject };

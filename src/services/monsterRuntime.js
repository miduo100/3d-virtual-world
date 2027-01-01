/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * 主世界怪物：出生位置是配置，当前位置仅属于本次出场。调度只在时段切换、
 * 重生到期或管理/战斗路由提交后变更状态，移动无需读写怪物表。
 */
'use strict';

const TICK_MS = 400;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const time = value => value == null ? NaN : new Date(value).getTime();
const iso = timestamp => Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;

// 每日活动用服务所在时区的自然日，跨午夜时以开始日标识本轮，不假定每天固定 24 小时。
function calendar(row, now) {
  if (!row.schedule_mode || row.schedule_mode === 'always') return { open: true };
  if (row.schedule_mode === 'window') {
    const start = time(row.starts_at), end = time(row.ends_at);
    if (!(start < end) || now >= end) return { open: false };
    if (now < start) return { open: false, next: start, end };
    return { open: true, start, end };
  }
  const from = row.daily_start, to = row.daily_end;
  if (row.schedule_mode !== 'daily' || !HHMM.test(from) || !HHMM.test(to) || from === to) {
    return { open: false };
  }
  const d = new Date(now);
  const at = (value, offset) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset,
    Number(value.slice(0, 2)), Number(value.slice(3))).getTime();
  const day = now >= at(from, 0) ? 0 : -1;
  const start = at(from, day);
  const overnight = to < from ? 1 : 0;
  const end = at(to, day + overnight), next = at(from, day + 1);
  if (now < end) return { open: true, start, end, next };
  return { open: false, next, end: at(to, day + 1 + overnight) };
}

function roundStart(row, now = new Date()) {
  const slot = calendar(row, +now);
  return slot.open && slot.start != null ? new Date(slot.start) : null;
}

function phase(row, now) {
  if (row.enabled === false) return { status: 'disabled' };
  const slot = calendar(row, now);
  if (!slot.open) return { status: slot.next != null ? 'waiting' : 'ended', ...slot };
  if (slot.start != null && time(row.round_started_at) !== slot.start) {
    return { status: 'waiting', ...slot, next: slot.start, due: true };
  }
  if (row.is_active && row.health > 0) return { status: 'alive', end: slot.end };
  const respawn = time(row.respawn_at);
  if (Number.isFinite(respawn) && (slot.end == null || respawn < slot.end)) {
    return { status: 'respawning', ...slot, next: respawn, due: now >= respawn };
  }
  return { status: 'dead', ...slot };
}

function spawnOf(row) {
  let p = row.spawn_position;
  if (typeof p === 'string') {
    try { p = JSON.parse(p); } catch { p = null; }
  }
  return { ...p, x: Number(p?.x) || 0, y: Number(p?.y) || 0, z: Number(p?.z) || 0 };
}

function originOf(row) {
  const p = spawnOf(row);
  return { x: Number(p.x) || 0, y: p.manualHeight ? p.y : Number(p.y) || 1, z: Number(p.z) || 0 };
}

function surface(sampler, point) {
  if (!sampler) return point;
  const y = sampler.groundAt(point.x, point.z);
  if (!Number.isFinite(y)) return point;
  // 默认 Y 0/1 表示地面。保留管理员指定的高台或空中位置。
  return { x: point.x, z: point.z, y: point.y === 1 ? y + 1 : Math.max(point.y, y + 1) };
}

function motionFor(row, sampler) {
  const home = originOf(row);
  const radius = Math.max(0, Number(row.move_range) || 0);
  const mode = row.motion_enabled ? row.patrol_mode : 'fixed';
  const path = mode === 'patrol' && Array.isArray(row.patrol_path) ? row.patrol_path.filter(p =>
    p && Number.isFinite(p.x) && Number.isFinite(p.z)).map(p => {
      const dx = p.x - home.x, dz = p.z - home.z;
      const k = Math.min(1, radius / (Math.hypot(dx, dz) || 1));
      return { x: home.x + k * dx, y: Number(p.y) || home.y, z: home.z + k * dz };
    }) : [];
  const speed = (mode === 'random' || path.length) && radius > 0 ? Math.max(0, Number(row.move_speed) || 0) : 0;
  return { home, path, speed, radius, index: 0, target: null, manualHeight: !!row.spawn_position?.manualHeight, position: row.spawn_position?.manualHeight ? home : surface(sampler, home), baseY: home.y };
}

function advance(m, seconds, sampler, random) {
  if (!m.speed || seconds <= 0) return false;
  if (!m.target) {
    if (m.path.length) m.target = m.path[m.index];
    else {
      const angle = 2 * Math.PI * random(), distance = m.radius * Math.sqrt(random());
      m.target = { x: m.home.x + Math.cos(angle) * distance, y: m.home.y,
        z: m.home.z + Math.sin(angle) * distance };
    }
  }
  const p = m.position, dx = m.target.x - p.x, dz = m.target.z - p.z;
  const distance = Math.hypot(dx, dz);
  const k = distance ? Math.min(1, seconds * m.speed / distance) : 1;
  const point = { x: p.x + dx * k, z: p.z + dz * k, y: m.baseY + (m.target.y - m.baseY) * k };
  // 有地块边界时不从地面走进虚空。随机活动换方向，巡逻跳到下一点。
  const blocked = sampler?.hasTerrainAt?.(p.x, p.z) && !sampler.hasTerrainAt(point.x, point.z);
  if (k === 1 || blocked) {
    if (m.path.length) m.index = (m.index + 1) % m.path.length;
    m.target = null;
  }
  if (blocked) return false;
  m.baseY = point.y;
  m.position = m.manualHeight ? point : surface(sampler, point);
  return p.x !== m.position.x || p.z !== m.position.z || p.y !== m.position.y;
}

// 到期批次统一提交。状态或活动配置在等待行锁期间发生改变时，不能覆盖新编辑或击杀。
// pg 将时间戳解码成毫秒精度的 Date，因此比较数据库时也统一为毫秒。
const RESPAWN_SQL = `
  UPDATE monsters AS m
  SET is_active = TRUE, health = m.max_health, respawn_at = NULL,
      round_started_at = d.round_start, updated_at = NOW()
  FROM jsonb_to_recordset($1::jsonb) AS d(
    id uuid, schedule_mode text, starts_at timestamptz, ends_at timestamptz,
    daily_start text, daily_end text, round_started_at timestamptz,
    respawn_at timestamptz, round_start timestamptz, kill_count integer
  )
  WHERE m.id = d.id AND m.enabled AND m.schedule_mode = d.schedule_mode AND m.kill_count = d.kill_count
    AND date_trunc('milliseconds', m.starts_at) IS NOT DISTINCT FROM d.starts_at
    AND date_trunc('milliseconds', m.ends_at) IS NOT DISTINCT FROM d.ends_at
    AND m.daily_start IS NOT DISTINCT FROM d.daily_start AND m.daily_end IS NOT DISTINCT FROM d.daily_end
    AND date_trunc('milliseconds', m.round_started_at) IS NOT DISTINCT FROM d.round_started_at
    AND date_trunc('milliseconds', m.respawn_at) IS NOT DISTINCT FROM d.respawn_at
  RETURNING m.*`;

function broadcast(type, payload) {
  const ws = require('../websocket/wsServer');
  if (ws.getWss()?.clients?.size) ws.broadcastToAll({ type, payload });
}

function createRuntime({
  clock = Date.now, random = Math.random, emit = broadcast,
  query = (...args) => require('../database/db').query(...args),
  getSampler = () => require('../worldai/assembly/terrainGround').getSampler(),
} = {}) {
  const entries = new Map();
  let timer, sampler, nextTerrainCheck = 0, lastTick = 0;

  function describe(row, now = clock()) {
    const state = phase(row, +now);
    const pos = state.status === 'alive' && entries.get(row.id)?.motion.position;
    return {
      runtime_status: state.status,
      current_position: pos || (row.spawn_position?.manualHeight ? originOf(row) : surface(sampler, originOf(row))),
      activity_ends_at: iso(state.end),
      next_spawn_at: iso(state.next),
    };
  }

  function publicRow(row, now) {
    const { id, monster_type, geometry_type, geometry_color, health, max_health, level } = row;
    return { id, monster_type, spawn_position: spawnOf(row), geometry_type, geometry_color, health, max_health, level, ...describe(row, now) };
  }

  function sync(row, { resetPosition = false, hurt = false, killed = false, silent = false } = {}) {
    const now = clock(), prev = entries.get(row.id);
    const state = phase(row, now);
    const alive = state.status === 'alive';
    const motion = !resetPosition && prev?.alive && alive ? prev.motion : motionFor(row, sampler);
    const check = Math.min(state.end ?? Infinity, state.next ?? Infinity);
    entries.set(row.id, { row, motion, alive, check });
    if (silent || hurt || killed) return;
    if (alive) emit(prev?.alive ? 'MONSTER_UPDATED' : 'MONSTER_SPAWNED', publicRow(row, now));
    else if (prev?.alive) emit('MONSTER_DIED', { monsterId: row.id, silent: true });
  }

  function remove(id) {
    const before = entries.get(id);
    entries.delete(id);
    if (before?.alive) emit('MONSTER_DIED', { monsterId: id, silent: true });
  }

  function activeMonsters() {
    const now = clock(), out = [];
    for (const entry of entries.values()) {
      if (entry.alive && now < entry.check) out.push(publicRow(entry.row, now));
    }
    return out;
  }

  async function updateTerrain(now) {
    if (now < nextTerrainCheck) return;
    nextTerrainCheck = now + 30000;
    try {
      sampler = (await getSampler()).sampler;
    } catch (error) {
      console.warn('[Monster] 地形采样失败，保留上一次地面高度', error.message);
    }
  }

  async function tick() {
    const now = clock(), due = [], moves = [];
    const seconds = Math.max(0, Math.min(1, (now - lastTick) / 1000));
    lastTick = now;
    for (const entry of entries.values()) {
      const { row, motion, check } = entry;
      if (now >= check) {
        const state = phase(row, now);
        if (state.due) due.push({ entry, round_start: iso(state.start) });
        else sync(row);
      } else if (entry.alive && advance(motion, seconds, sampler, random)) {
        moves.push({ monsterId: row.id, position: motion.position });
      }
    }
    if (moves.length) emit('MONSTERS_MOVED', { moves });
    if (due.length) {
      const expected = new Map(due.map(d => [d.entry.row.id, d.entry]));
      const records = due.map(({ entry: { row }, round_start }) => ({
        id: row.id, schedule_mode: row.schedule_mode, starts_at: row.starts_at, ends_at: row.ends_at,
        daily_start: row.daily_start, daily_end: row.daily_end, round_started_at: row.round_started_at,
        respawn_at: row.respawn_at, kill_count: row.kill_count, round_start,
      }));
      const result = await query(RESPAWN_SQL, [JSON.stringify(records)]);
      for (const row of result.rows) {
        if (entries.get(row.id) === expected.get(row.id)) sync(row, { resetPosition: true });
      }
    }
    if (entries.size) await updateTerrain(now);
  }

  async function start() {
    if (timer) return;
    const { rows } = await query('SELECT * FROM monsters');
    await updateTerrain(clock());
    for (const row of rows) sync(row, { silent: true });
    lastTick = clock();
    async function loop() {
      try { await tick(); }
      catch (error) { console.error('[Monster] 更新失败', error.message); }
      timer = setTimeout(loop, TICK_MS);
      timer.unref?.();
    }
    await loop();
  }

  function stop() { clearTimeout(timer); timer = null; }
  return { start, stop, tick, sync, describe, remove, activeMonsters, roundStart, spawnOf };
}

module.exports = { ...createRuntime(), createRuntime };

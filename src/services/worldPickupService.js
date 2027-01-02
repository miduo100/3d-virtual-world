/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * worldPickupService.js — 主世界定时定点发放拾取物（2026-12-23）
 * ------------------------------------------------------------------
 * 规则（world_pickup_rules）→ 每轮（round）生成 N 个拾取物（world_pickups）→ 玩家走近拾取。
 *
 * 关键口径：
 *   1) 生成拾取物时不占码，只记 pool_id；玩家拾取时才在事务里原子认领一条 reward_codes
 *      并写 player_inventory（未拾取的过期/清掉不消耗库存）。
 *   2) 轮换：整轮只用一个奖池，rotate_index 指向 pool_ids 里下一个要试的池；某池无可用码
 *      则顺延到后面的池，下一个成功的池之后继续往后轮。全都没码 → 本轮空过不推进轮次。
 *   3) 新一轮开始先把该规则上一轮剩余 active 置 cleared（场上最多一轮的量）。
 *   4) 调度用 setTimeout 链（项目铁律：不用 setInterval），tick 粒度 10s；重启后按 next_round_at
 *      只补当前一轮，不补停机期间的历史轮次。
 */
'use strict';

const { v4: uuidv4 } = require('uuid');
const { query, pool } = require('../database/db');
const rewardTransfer = require('./rewardTransfer');

const TICK_MS = 10 * 1000;
const PICK_RADIUS_SERVER = 4.5;   // 服务端容差（客户端在 2.5m 触发，留出移动/延迟余量；2D 水平距离）
const MIN_GAP = 1.5;              // 随机采样时的最小间距（避免拾取物叠在一起）
const HISTORY_KEEP_MS = 30 * 24 * 3600 * 1000;

let _timer = null;
let _ticking = false;
let _lastCleanupAt = 0;

function bad(code, reason) { return { ok: false, code, reason }; }

function notifyChanged() {
  try {
    const ws = require('../websocket/wsServer');
    if (ws && typeof ws.broadcastToAll === 'function') {
      ws.broadcastToAll({ type: 'WORLD_PICKUPS_CHANGED', payload: {} });
    }
  } catch (e) { /* WS 未就绪不影响主流程 */ }
}

// ============================================================
// 校验 / 规范化（后台保存规则）
// ============================================================
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function num(v, name, opt) {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`${name} 必须是数字`);
  const min = opt && opt.min !== undefined ? opt.min : -1000000;
  const max = opt && opt.max !== undefined ? opt.max : 1000000;
  if (n < min || n > max) throw new Error(`${name} 需在 ${min} ~ ${max} 之间`);
  return n;
}

function normalizeRuleInput(body, existing) {
  const b = body || {};
  const name = String(b.name || '').trim();
  if (!name) throw new Error('规则名称不能为空');
  if (name.length > 100) throw new Error('规则名称不能超过 100 字');

  // 轮换奖池
  if (!Array.isArray(b.pool_ids)) throw new Error('请至少选择一个奖池');
  const poolIds = [];
  for (const pid of b.pool_ids) {
    const s = String(pid || '').trim();
    if (!UUID_RE.test(s)) throw new Error('奖池 ID 非法');
    if (!poolIds.includes(s)) poolIds.push(s);
  }
  if (!poolIds.length) throw new Error('请至少选择一个奖池');

  // 地点策略
  const mode = String(b.location_mode || 'fixed');
  if (!['fixed', 'circle', 'rect'].includes(mode)) throw new Error('地点模式非法');
  let fixedPoints = [], center = null, radius = null, bounds = null;
  if (mode === 'fixed') {
    if (!Array.isArray(b.fixed_points) || !b.fixed_points.length) throw new Error('固定坐标模式至少填一个坐标点');
    if (b.fixed_points.length > 50) throw new Error('固定坐标最多 50 个点');
    fixedPoints = b.fixed_points.map((p, i) => {
      const yRaw = p ? p.y : null;
      return {
        x: num(p && p.x, `第 ${i + 1} 个点的 X`, { min: -100000, max: 100000 }),
        y: (yRaw === undefined || yRaw === null || yRaw === '')
          ? null
          : num(yRaw, `第 ${i + 1} 个点的 Y`, { min: -100000, max: 100000 }),
        z: num(p && p.z, `第 ${i + 1} 个点的 Z`, { min: -100000, max: 100000 }),
      };
    });
  } else if (mode === 'circle') {
    center = {
      x: num(b.center && b.center.x, '圆心 X', { min: -100000, max: 100000 }),
      z: num(b.center && b.center.z, '圆心 Z', { min: -100000, max: 100000 }),
    };
    radius = num(b.radius, '半径', { min: 1, max: 5000 });
  } else {
    bounds = {
      minX: num(b.bounds && b.bounds.minX, '矩形 minX', { min: -100000, max: 100000 }),
      maxX: num(b.bounds && b.bounds.maxX, '矩形 maxX', { min: -100000, max: 100000 }),
      minZ: num(b.bounds && b.bounds.minZ, '矩形 minZ', { min: -100000, max: 100000 }),
      maxZ: num(b.bounds && b.bounds.maxZ, '矩形 maxZ', { min: -100000, max: 100000 }),
    };
    if (bounds.maxX <= bounds.minX || bounds.maxZ <= bounds.minZ) throw new Error('矩形范围非法：maxX/maxZ 必须大于 min');
  }

  const perRoundCount = Math.floor(num(b.per_round_count, '每轮发放数量', { min: 1, max: 50 }));
  if (mode === 'fixed' && perRoundCount > fixedPoints.length) {
    throw new Error(`每轮发放数量（${perRoundCount}）不能超过固定坐标点数（${fixedPoints.length}）`);
  }
  const refreshIntervalSec = Math.floor(num(b.refresh_interval_sec, '刷新间隔', { min: 30, max: 2592000 }));
  const pickupTtlSec = b.pickup_ttl_sec === undefined || b.pickup_ttl_sec === null || b.pickup_ttl_sec === ''
    ? refreshIntervalSec
    : Math.floor(num(b.pickup_ttl_sec, '拾取物存活时间', { min: 10, max: 2592000 }));
  const perUserPerRound = Math.floor(num(b.per_user_per_round === undefined ? 1 : b.per_user_per_round, '每人每轮限领', { min: 0, max: 100 }));
  const perUserTotal = Math.floor(num(b.per_user_total === undefined ? 0 : b.per_user_total, '每人总限领', { min: 0, max: 1000 }));
  const enabled = b.enabled === undefined ? true : !!b.enabled;

  const samePools = !!(existing && JSON.stringify(existing.pool_ids || []) === JSON.stringify(poolIds));
  return {
    name, pool_ids: poolIds, location_mode: mode, fixed_points: fixedPoints, center, radius, bounds,
    per_round_count: perRoundCount, refresh_interval_sec: refreshIntervalSec, pickup_ttl_sec: pickupTtlSec,
    per_user_per_round: perUserPerRound, per_user_total: perUserTotal, enabled,
    rotate_index: existing && samePools ? Math.min(existing.rotate_index || 0, poolIds.length - 1) : 0,
  };
}

// ============================================================
// 位置采样
// ============================================================
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function round3(n) { return Math.round(n * 1000) / 1000; }

function samplePositions(rule, count) {
  const out = [];
  const pushIfFar = (x, z) => {
    for (let t = 0; t < 30; t++) {
      const xx = t === 0 ? x : x + (Math.random() - 0.5) * MIN_GAP * 2;
      const zz = t === 0 ? z : z + (Math.random() - 0.5) * MIN_GAP * 2;
      const ok = out.every(p => Math.hypot(p.x - xx, p.z - zz) >= MIN_GAP);
      if (ok) { out.push({ x: round3(xx), y: null, z: round3(zz) }); return true; }
    }
    out.push({ x: round3(x), y: null, z: round3(z) });
    return true;
  };
  if (rule.location_mode === 'fixed') {
    const pts = shuffle(rule.fixed_points || []);
    for (let i = 0; i < Math.min(count, pts.length); i++) {
      const rawY = pts[i].y;
      out.push({
        x: round3(Number(pts[i].x)),
        y: (rawY === undefined || rawY === null || rawY === '') ? null : round3(Number(rawY)),
        z: round3(Number(pts[i].z)),
      });
    }
    return out;
  }
  if (rule.location_mode === 'circle') {
    const cx = Number(rule.center && rule.center.x) || 0;
    const cz = Number(rule.center && rule.center.z) || 0;
    const R = Number(rule.radius) || 1;
    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const r = Math.sqrt(Math.random()) * R;
      pushIfFar(cx + Math.cos(ang) * r, cz + Math.sin(ang) * r);
    }
    return out;
  }
  const bd = rule.bounds || {};
  const minX = Number(bd.minX) || 0, maxX = Number(bd.maxX) || 0;
  const minZ = Number(bd.minZ) || 0, maxZ = Number(bd.maxZ) || 0;
  for (let i = 0; i < count; i++) {
    pushIfFar(minX + Math.random() * (maxX - minX), minZ + Math.random() * (maxZ - minZ));
  }
  return out;
}

// ============================================================
// 开一轮
// ============================================================
async function spawnRound(ruleId, opts) {
  const o = opts || {};
  const cli = await pool.connect();
  let result = null;
  try {
    await cli.query('BEGIN');
    const ruleRes = await cli.query('SELECT * FROM world_pickup_rules WHERE id=$1 FOR UPDATE', [ruleId]);
    if (!ruleRes.rows.length) { await cli.query('ROLLBACK'); return bad('RULE_NOT_FOUND', '规则不存在'); }
    const rule = ruleRes.rows[0];
    if (!o.force) {
      if (!rule.enabled) { await cli.query('ROLLBACK'); return bad('RULE_DISABLED', '规则已停用'); }
      if (rule.next_round_at && new Date(rule.next_round_at).getTime() > Date.now()) {
        await cli.query('ROLLBACK');
        return bad('NOT_DUE', '未到刷新时间');
      }
    }

    // 选本轮奖池：从 rotate_index 开始依次试，跳过不存在/无可用码的池
    const poolIds = Array.isArray(rule.pool_ids) ? rule.pool_ids : [];
    if (!poolIds.length) { await cli.query('ROLLBACK'); return bad('NO_POOL', '规则未配置奖池'); }
    let chosenIdx = -1;
    let chosenPoolId = null;
    for (let k = 0; k < poolIds.length; k++) {
      const idx = ((rule.rotate_index || 0) + k) % poolIds.length;
      const pid = poolIds[idx];
      if (!UUID_RE.test(String(pid))) continue;
      const chk = await cli.query(
        `SELECT p.id, (SELECT COUNT(*)::int FROM reward_codes rc
                        WHERE rc.pool_id = p.id AND rc.is_claimed = FALSE
                          AND (rc.expires_at IS NULL OR rc.expires_at > NOW())) AS avail
         FROM reward_pools p WHERE p.id = $1`, [pid]);
      if (chk.rows.length && chk.rows[0].avail > 0) {
        chosenIdx = idx; chosenPoolId = pid; break;
      }
    }
    if (!chosenPoolId) {
      // 所有池都没码：本轮空过，不推进轮次；下次刷新时间照常顺延
      const intervalMs = rule.refresh_interval_sec * 1000;
      const nowMs = Date.now();
      let next = new Date(nowMs + intervalMs);
      if (!o.force && rule.next_round_at) {
        const base = new Date(rule.next_round_at).getTime();
        next = new Date(base + intervalMs);
        if (next.getTime() <= nowMs) {
          const missed = Math.floor((nowMs - next.getTime()) / intervalMs) + 1;
          next = new Date(next.getTime() + missed * intervalMs);
        }
      }
      await cli.query('UPDATE world_pickup_rules SET next_round_at=$1, updated_at=NOW() WHERE id=$2', [next, rule.id]);
      await cli.query('COMMIT');
      return bad('NO_STOCK', '所有奖池都没有可用兑换码，本轮跳过');
    }

    const roundNo = (rule.current_round || 0) + 1;
    const positions = samplePositions(rule, rule.per_round_count || 1);

    // 清掉上一轮未拾取的（场上始终最多一轮的量）
    await cli.query(
      `UPDATE world_pickups SET status='cleared' WHERE rule_id=$1 AND status='active'`, [rule.id]);

    const ttlMs = rule.pickup_ttl_sec * 1000;
    const insertedIds = [];
    for (let i = 0; i < positions.length; i++) {
      const id = uuidv4();
      await cli.query(
        `INSERT INTO world_pickups (id, rule_id, round_no, slot, pool_id, position, spawned_at, expires_at, status)
         VALUES ($1,$2,$3,$4,$5,$6,NOW(),NOW() + ($7::bigint * INTERVAL '1 millisecond'),'active')`,
        [id, rule.id, roundNo, i, chosenPoolId, JSON.stringify(positions[i]), String(ttlMs)]);
      insertedIds.push(id);
    }

    const intervalMs = rule.refresh_interval_sec * 1000;
    const nowMs = Date.now();
    let next;
    if (o.force || !rule.next_round_at) {
      next = new Date(nowMs + intervalMs);
    } else {
      const base = new Date(rule.next_round_at).getTime();
      next = new Date(base + intervalMs);
      if (next.getTime() <= nowMs) {
        const missed = Math.floor((nowMs - next.getTime()) / intervalMs) + 1;
        next = new Date(next.getTime() + missed * intervalMs);
      }
    }
    const nextRotate = (chosenIdx + 1) % poolIds.length;
    await cli.query(
      `UPDATE world_pickup_rules
       SET current_round=$1, rotate_index=$2, last_round_at=NOW(), next_round_at=$3, updated_at=NOW()
       WHERE id=$4`, [roundNo, nextRotate, next, rule.id]);
    await cli.query('COMMIT');
    result = { ok: true, roundNo, poolId: chosenPoolId, count: insertedIds.length, pickupIds: insertedIds, nextRoundAt: next };
  } catch (e) {
    try { await cli.query('ROLLBACK'); } catch (e2) { /* 已回滚 */ }
    throw e;
  } finally {
    cli.release();
  }
  if (result && result.ok) notifyChanged();
  return result;
}

// ============================================================
// 调度 tick
// ============================================================
async function tick() {
  if (_ticking) return;
  _ticking = true;
  let changed = false;
  try {
    // 1) 过期回收
    const exp = await query(
      `UPDATE world_pickups SET status='expired'
       WHERE status='active' AND expires_at <= NOW() RETURNING id`);
    if (exp.rowCount > 0) changed = true;

    // 2) 到点开新一轮
    const due = await query(
      `SELECT id FROM world_pickup_rules
       WHERE enabled = TRUE AND (next_round_at IS NULL OR next_round_at <= NOW())
       ORDER BY created_at ASC`);
    for (const row of due.rows) {
      try {
        const r = await spawnRound(row.id, { force: false });
        if (r.ok) { changed = true; console.log(`[WorldPickup] 规则 ${row.id} 第 ${r.roundNo} 轮：${r.count} 个拾取物（池 ${r.poolId}）`); }
        else if (r.code !== 'NOT_DUE') console.log(`[WorldPickup] 规则 ${row.id} 本轮未生成：${r.reason}`);
      } catch (e) {
        console.error(`[WorldPickup] 规则 ${row.id} 开轮失败:`, e.message);
      }
    }

    // 3) 偶尔清理 30 天前的历史记录（只删非 active）
    if (Date.now() - _lastCleanupAt > 3600 * 1000) {
      _lastCleanupAt = Date.now();
      query(`DELETE FROM world_pickups WHERE status <> 'active' AND spawned_at < $1`,
        [new Date(Date.now() - HISTORY_KEEP_MS)]).catch(() => {});
    }
  } catch (e) {
    console.error('[WorldPickup] tick error:', e.message);
  } finally {
    _ticking = false;
  }
  if (changed) notifyChanged();
}

function startWorldPickupLoop() {
  if (_timer) return;
  const loop = async () => {
    try { await tick(); } catch (e) { console.error('[WorldPickup] loop error:', e.message); }
    _timer = setTimeout(loop, TICK_MS);
    if (_timer.unref) _timer.unref();
  };
  loop();
  console.log('[WorldPickup] 主世界定时发放调度已启动（tick ' + (TICK_MS / 1000) + 's）');
}

// ============================================================
// 玩家端：列表 / 拾取
// ============================================================
async function listActivePickups() {
  const r = await query(`
    SELECT p.id, p.rule_id, p.round_no, p.pool_id, p.position, p.expires_at, p.spawned_at,
           r.name AS rule_name,
           (SELECT rc.reward_name FROM reward_codes rc
             WHERE rc.pool_id = p.pool_id AND rc.is_claimed = FALSE
               AND (rc.expires_at IS NULL OR rc.expires_at > NOW())
             ORDER BY rc.created_at ASC LIMIT 1) AS reward_name
    FROM world_pickups p
    JOIN world_pickup_rules r ON r.id = p.rule_id
    WHERE p.status = 'active' AND p.expires_at > NOW() AND r.enabled = TRUE
    ORDER BY p.spawned_at ASC, p.slot ASC`);
  const pickups = [];
  for (const row of r.rows) {
    if (!row.reward_name) continue; // 池里暂时没码：不显示，免得玩家白跑
    const pos = row.position || {};
    const yNum = (pos.y === null || pos.y === undefined || pos.y === '') ? null : Number(pos.y);
    pickups.push({
      id: row.id,
      ruleId: row.rule_id,
      roundNo: row.round_no,
      position: {
        x: Number(pos.x) || 0,
        y: (yNum !== null && Number.isFinite(yNum)) ? yNum : null,
        z: Number(pos.z) || 0,
      },
      rewardName: row.reward_name,
      expiresAt: row.expires_at,
    });
  }
  return pickups;
}

/**
 * 拾取（原子）：
 * 事务内锁拾取物行 → 校验状态/过期/距离/每人限领 → 认领一条可用码 → 写 player_inventory → 标 picked。
 * 距离：拾取物带指定 Y（高处点）时按 3D 距离校验，避免地面玩家隔层拾取；未指定 Y（贴地点）按 2D 水平距离。
 * @param {string} pickupId
 * @param {string} userId
 * @param {{x:number,y?:number,z:number}} [clientPos]
 * @param {object|null} [transfer] 当前玩家会话的家园投递信息
 */
async function pickPickup(pickupId, userId, clientPos, transfer = null) {
  if (!UUID_RE.test(String(pickupId || ''))) return bad('PICKUP_NOT_FOUND', '拾取物不存在');
  if (!UUID_RE.test(String(userId || ''))) return bad('USER_REQUIRED', '用户身份无效');

  const cli = await pool.connect();
  let out = null;
  try {
    await cli.query('BEGIN');
    const pRes = await cli.query(
      `SELECT p.*, r.per_user_per_round, r.per_user_total, r.name AS rule_name
       FROM world_pickups p JOIN world_pickup_rules r ON r.id = p.rule_id
       WHERE p.id = $1 FOR UPDATE OF p`, [pickupId]);
    if (!pRes.rows.length) { await cli.query('ROLLBACK'); return bad('PICKUP_NOT_FOUND', '拾取物不存在'); }
    const p = pRes.rows[0];
    if (p.status !== 'active') { await cli.query('ROLLBACK'); return bad('PICKUP_GONE', '已被其他玩家拾取'); }
    const nowRes = await cli.query('SELECT NOW() AS now, ($1::timestamptz <= NOW()) AS expired', [p.expires_at]);
    if (nowRes.rows[0].expired) {
      await cli.query(`UPDATE world_pickups SET status='expired' WHERE id=$1`, [p.id]);
      await cli.query('COMMIT');
      return bad('PICKUP_EXPIRED', '拾取物已过期消失');
    }

    // 距离校验：指定了 Y 的拾取物按 3D 距离；贴地拾取物按 2D 水平距离（未传坐标时跳过，兼容旧调用）
    if (clientPos && Number.isFinite(Number(clientPos.x)) && Number.isFinite(Number(clientPos.z))) {
      const pos = p.position || {};
      const dx = Number(clientPos.x) - (Number(pos.x) || 0);
      const dz = Number(clientPos.z) - (Number(pos.z) || 0);
      const pyRaw = (pos.y === null || pos.y === undefined || pos.y === '') ? null : Number(pos.y);
      const cyRaw = (clientPos.y === undefined || clientPos.y === null || clientPos.y === '') ? null : Number(clientPos.y);
      let dist;
      if (pyRaw !== null && Number.isFinite(pyRaw) && cyRaw !== null && Number.isFinite(cyRaw)) {
        dist = Math.hypot(dx, Number(cyRaw) - pyRaw, dz);
      } else {
        dist = Math.hypot(dx, dz);
      }
      if (dist > PICK_RADIUS_SERVER) {
        await cli.query('ROLLBACK');
        return bad('TOO_FAR', '距离太远，走近一点再拾取');
      }
    }

    // 每人每轮限领
    if (p.per_user_per_round > 0) {
      const c = await cli.query(
        `SELECT COUNT(*)::int AS cnt FROM world_pickups
         WHERE rule_id=$1 AND round_no=$2 AND picked_by=$3 AND status='picked'`,
        [p.rule_id, p.round_no, userId]);
      if (c.rows[0].cnt >= p.per_user_per_round) { await cli.query('ROLLBACK'); return bad('LIMIT_ROUND', '本轮你已经领过了'); }
    }
    // 每人总限领
    if (p.per_user_total > 0) {
      const c = await cli.query(
        `SELECT COUNT(*)::int AS cnt FROM world_pickups
         WHERE rule_id=$1 AND picked_by=$2 AND status='picked'`,
        [p.rule_id, userId]);
      if (c.rows[0].cnt >= p.per_user_total) { await cli.query('ROLLBACK'); return bad('LIMIT_TOTAL', '该发放活动你的领取次数已用完'); }
    }

    if (!p.pool_id) { await cli.query('ROLLBACK'); return bad('POOL_EMPTY', '奖励已被领完'); }

    // 原子认领本池一条可用码（SKIP LOCKED 防并发选到同一条）
    const codeRes = await cli.query(
      `UPDATE reward_codes SET is_claimed = TRUE, claimed_by = $2, claimed_at = NOW()
       WHERE id = (
         SELECT id FROM reward_codes
         WHERE pool_id = $1 AND is_claimed = FALSE
           AND (expires_at IS NULL OR expires_at > NOW())
         ORDER BY created_at ASC LIMIT 1 FOR UPDATE SKIP LOCKED
       ) RETURNING *`, [p.pool_id, userId]);
    if (!codeRes.rows.length) { await cli.query('ROLLBACK'); return bad('POOL_EMPTY', '奖励已被领完'); }
    const code = codeRes.rows[0];

    // 写背包（幂等：同一用户同一码不重复）
    const invId = uuidv4();
    const ins = await cli.query(
      `INSERT INTO player_inventory (id, user_id, code_id) VALUES ($1,$2,$3)
       ON CONFLICT (user_id, code_id) DO NOTHING RETURNING id`, [invId, userId, code.id]);
    let inventoryId = ins.rows.length ? ins.rows[0].id : null;
    if (inventoryId) {
      await rewardTransfer.stage(cli, transfer, userId, inventoryId, code);
    } else {
      const ex = await cli.query('SELECT id FROM player_inventory WHERE user_id=$1 AND code_id=$2', [userId, code.id]);
      inventoryId = ex.rows.length ? ex.rows[0].id : null;
    }

    await cli.query(
      `UPDATE world_pickups SET status='picked', picked_by=$1, picked_at=NOW(), code_id=$2 WHERE id=$3`,
      [userId, code.id, p.id]);
    await cli.query('COMMIT');
    out = {
      ok: true,
      pickupId: p.id,
      item: {
        id: inventoryId,
        rewardName: code.reward_name,
        rewardDesc: code.reward_desc,
        code: code.code,
        platformUrl: code.platform_url,
      },
    };
  } catch (e) {
    try { await cli.query('ROLLBACK'); } catch (e2) { /* 已回滚 */ }
    throw e;
  } finally {
    cli.release();
  }
  if (out && out.ok) notifyChanged();
  return out;
}

// ============================================================
// 后台管理
// ============================================================
async function listRules() {
  const r = await query(`
    SELECT r.*,
      (SELECT COUNT(*)::int FROM world_pickups p WHERE p.rule_id=r.id AND p.status='active' AND p.expires_at > NOW()) AS active_count,
      (SELECT COUNT(*)::int FROM world_pickups p WHERE p.rule_id=r.id AND p.status='picked') AS picked_count
    FROM world_pickup_rules r
    ORDER BY r.created_at DESC`);
  return r.rows;
}

async function getRule(id) {
  if (!UUID_RE.test(String(id || ''))) return null;
  const r = await query('SELECT * FROM world_pickup_rules WHERE id=$1', [id]);
  return r.rows[0] || null;
}

async function createRule(body) {
  const n = normalizeRuleInput(body, null);
  // 校验奖池都存在
  for (const pid of n.pool_ids) {
    const chk = await query('SELECT id FROM reward_pools WHERE id=$1', [pid]);
    if (!chk.rows.length) return bad('POOL_NOT_FOUND', '所选奖池不存在，请刷新后重选');
  }
  const id = uuidv4();
  await query(
    `INSERT INTO world_pickup_rules
      (id, name, pool_ids, rotate_index, location_mode, fixed_points, center, radius, bounds,
       per_round_count, refresh_interval_sec, pickup_ttl_sec, per_user_per_round, per_user_total,
       enabled, next_round_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
    [id, n.name, JSON.stringify(n.pool_ids), n.rotate_index, n.location_mode, JSON.stringify(n.fixed_points),
     n.center ? JSON.stringify(n.center) : null, n.radius, n.bounds ? JSON.stringify(n.bounds) : null,
     n.per_round_count, n.refresh_interval_sec, n.pickup_ttl_sec, n.per_user_per_round, n.per_user_total,
     n.enabled, n.enabled ? new Date() : null]);
  return { ok: true, id };
}

async function updateRule(id, body) {
  const existing = await getRule(id);
  if (!existing) return bad('RULE_NOT_FOUND', '规则不存在');
  const n = normalizeRuleInput(body, existing);
  for (const pid of n.pool_ids) {
    const chk = await query('SELECT id FROM reward_pools WHERE id=$1', [pid]);
    if (!chk.rows.length) return bad('POOL_NOT_FOUND', '所选奖池不存在，请刷新后重选');
  }
  // 从停用→启用 或 首次排期：立刻安排一轮
  let nextRoundAt = existing.next_round_at;
  if (n.enabled && (!existing.enabled || !nextRoundAt)) nextRoundAt = new Date();
  if (!n.enabled) nextRoundAt = null;
  await query(
    `UPDATE world_pickup_rules SET
       name=$1, pool_ids=$2, rotate_index=$3, location_mode=$4, fixed_points=$5, center=$6, radius=$7, bounds=$8,
       per_round_count=$9, refresh_interval_sec=$10, pickup_ttl_sec=$11, per_user_per_round=$12, per_user_total=$13,
       enabled=$14, next_round_at=$15, updated_at=NOW()
     WHERE id=$16`,
    [n.name, JSON.stringify(n.pool_ids), n.rotate_index, n.location_mode, JSON.stringify(n.fixed_points),
     n.center ? JSON.stringify(n.center) : null, n.radius, n.bounds ? JSON.stringify(n.bounds) : null,
     n.per_round_count, n.refresh_interval_sec, n.pickup_ttl_sec, n.per_user_per_round, n.per_user_total,
     n.enabled, nextRoundAt, id]);
  if (!n.enabled) {
    const cleared = await query(`UPDATE world_pickups SET status='cleared' WHERE rule_id=$1 AND status='active'`, [id]);
    if (cleared.rowCount > 0) notifyChanged();
  }
  return { ok: true, id };
}

async function deleteRule(id) {
  if (!UUID_RE.test(String(id || ''))) return bad('RULE_NOT_FOUND', '规则不存在');
  const r = await query('DELETE FROM world_pickup_rules WHERE id=$1 RETURNING id', [id]);
  if (!r.rows.length) return bad('RULE_NOT_FOUND', '规则不存在');
  notifyChanged();
  return { ok: true };
}

async function runRuleNow(id) {
  const existing = await getRule(id);
  if (!existing) return bad('RULE_NOT_FOUND', '规则不存在');
  return spawnRound(id, { force: true });
}

async function clearRuleActive(id) {
  if (!UUID_RE.test(String(id || ''))) return bad('RULE_NOT_FOUND', '规则不存在');
  const r = await query(`UPDATE world_pickups SET status='cleared' WHERE rule_id=$1 AND status='active'`, [id]);
  notifyChanged();
  return { ok: true, cleared: r.rowCount };
}

async function listRulePickups(id) {
  if (!UUID_RE.test(String(id || ''))) return [];
  const r = await query(
    `SELECT p.id, p.round_no, p.slot, p.status, p.position, p.spawned_at, p.expires_at, p.picked_at,
            u.username AS picked_by_name, rc.reward_name, rc.code
     FROM world_pickups p
     LEFT JOIN users u ON u.id = p.picked_by
     LEFT JOIN reward_codes rc ON rc.id = p.code_id
     WHERE p.rule_id = $1
     ORDER BY p.spawned_at DESC, p.slot ASC LIMIT 50`, [id]);
  return r.rows;
}

module.exports = {
  startWorldPickupLoop,
  tick,
  listActivePickups,
  pickPickup,
  listRules,
  createRule,
  updateRule,
  deleteRule,
  runRuleNow,
  clearRuleActive,
  listRulePickups,
  normalizeRuleInput,
  samplePositions,
};

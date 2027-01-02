'use strict';

// 玩法设置使用现有任务、进度表。完成只记进度，玩家主动领奖时才分配库存。
const { pool, query } = require('../../database/db');
const { claimCode } = require('./rewardService');
const eventLog = require('../perception/eventLog');
const { isDeepStrictEqual } = require('node:util');

const TEMPLATE = 'admin_route_v1';
const MANAGED = `t.world_id=$1 AND t.source_template='${TEMPLATE}'
  AND t.origin='human' AND t.visibility='human_only'`;
const PUBLISHED = MANAGED + " AND t.status='published'";
// 已经生成的怪物掉落在过期前占用对应的码。库存统计和实际选码口径一致。
const AVAILABLE = `NOT rc.is_claimed AND (rc.expires_at IS NULL OR rc.expires_at > NOW())
  AND NOT EXISTS (SELECT 1 FROM world_drops d WHERE d.code_id=rc.id AND NOT d.is_picked AND d.expires_at > NOW())`;

class TaskError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function checkId(id) {
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) throw new TaskError('任务编号无效');
}

function cleanString(value, name, max, required = true) {
  const s = typeof value === 'string' ? value.trim() : '';
  if (required && !s) throw new TaskError('请填写' + name);
  if (s.length > max || s.includes('\0')) throw new TaskError(name + '含无效字符或超出 ' + max + ' 字');
  return s;
}

function number(value, name, min, max) {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new TaskError(name + '应在 ' + min + ' 到 ' + max + ' 之间');
  }
  return value;
}

function checkStatus(status) {
  if (!['draft', 'published'].includes(status)) throw new TaskError('请选择保存草稿或发布');
  return status;
}

function parseReward(value) {
  if (value == null) return null;
  if (typeof value.poolId !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value.poolId)) {
    throw new TaskError('请选择有效的奖励池');
  }
  return { poolId: value.poolId.toLowerCase(), label: cleanString(value.label, '奖励名称', 60) };
}

function parseForm(form, previousReward = null) {
  const title = cleanString(form.title, '任务名称', 100);
  const description = cleanString(form.description, '任务说明', 500, false);
  const status = checkStatus(form.status);
  if (!Array.isArray(form.objectives) || !form.objectives.length || form.objectives.length > 5) {
    throw new TaskError('请设置 1 到 5 个步骤');
  }
  const objectives = form.objectives.map((obj, i) => {
    const step = '第 ' + (i + 1) + ' 步的';
    if (!['reach_position', 'inspect'].includes(obj?.type)) throw new TaskError(step + '完成方式无效');
    const target = {
      type: obj.type, label: cleanString(obj.label, step + '地点名称', 80),
      x: number(obj.x, step + 'X 坐标', -100000, 100000),
      z: number(obj.z, step + 'Z 坐标', -100000, 100000),
      radius: number(obj.radius, step + '范围（米）', 1, 30),
    };
    if (obj.type === 'inspect') target.message = cleanString(obj.message, step + '查看内容', 400);
    return target;
  });
  const reward = form.reward === undefined ? previousReward : parseReward(form.reward);
  return { title, description, status, objectives, reward };
}

// 管理 MCP 确认时复用审批事务，任务写入、审批结果与审计必须一起提交或回滚。
async function transaction(work, existing) {
  if (existing) return work(existing);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function places(search, run = query) {
  // 与主世界编辑器同源，物件的数字 world_id 与联邦 ID 无关。
  const q = String(search || '').trim().slice(0, 80);
  return (await run(
    `SELECT id, name, position_x AS x, position_z AS z FROM world_objects
      WHERE visible IS NOT FALSE AND btrim(name) <> ''
        AND position_x BETWEEN -100000 AND 100000 AND position_z BETWEEN -100000 AND 100000
        AND (strpos(lower(name),lower($1))>0 OR id::text=$1)
      ORDER BY (id::text=$1) DESC, (name=$1) DESC, id DESC LIMIT 40`, [q])).rows;
}

async function rewardPools({ run = query, id = null, search = '', limit = null, offset = 0 } = {}) {
  return (await run(
    `SELECT rp.id, rp.pool_name, count(rc.id)::int AS available_codes
       FROM reward_pools rp LEFT JOIN reward_codes rc ON rc.pool_id=rp.id AND ${AVAILABLE}
      WHERE rp.pool_name <> 'remote_rewards' AND ($1::uuid IS NULL OR rp.id=$1)
        AND (strpos(lower(rp.pool_name),lower($2))>0 OR rp.id::text=$2)
      GROUP BY rp.id ORDER BY rp.created_at DESC, rp.id LIMIT $3 OFFSET $4`,
    [id, search.trim(), limit, offset])).rows;
}

async function checkPool(client, reward) {
  if (!reward) return;
  const pool = await client.query(
    "SELECT id FROM reward_pools WHERE id=$1 AND pool_name <> 'remote_rewards' FOR KEY SHARE", [reward.poolId]);
  if (!pool.rowCount) throw new TaskError('奖励池不可用，请重新选择');
}

async function adminList(worldId, { run = query, id = null, search = '', limit = null, offset = 0 } = {}) {
  return (await run(
    `SELECT t.id, t.title, t.description, t.objectives, t.status, t.updated_at, t.reward,
            count(p.id)::int AS "claimedCount",
            count(p.id) FILTER (WHERE p.status='completed')::int AS "completedCount",
            count(p.id) FILTER (WHERE p.reward_granted)::int AS "rewardedCount"
       FROM world_tasks t LEFT JOIN world_task_progress p ON p.task_id=t.id AND p.actor_type='human'
      WHERE ${MANAGED} AND ($2::uuid IS NULL OR t.id=$2) AND strpos(lower(t.title),lower($3))>0
      GROUP BY t.id ORDER BY t.updated_at DESC, t.id LIMIT $4 OFFSET $5`,
    [worldId, id, search.trim(), limit, offset])).rows;
}

async function create(worldId, form, existing) {
  const task = parseForm(form);
  return transaction(async client => {
    await checkPool(client, task.reward);
    const { rows } = await client.query(
      `INSERT INTO world_tasks
         (world_id, title, description, objectives, status, source_template, origin, visibility, reward)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6, 'human', 'human_only', $7::jsonb) RETURNING id`,
      [worldId, task.title, task.description, JSON.stringify(task.objectives), task.status, TEMPLATE, task.reward]);
    return rows[0].id;
  }, existing);
}

async function change(worldId, id, action, form, existing) {
  checkId(id);
  return transaction(async client => {
    const task = (await client.query(
      `SELECT t.status, t.updated_at, t.objectives, t.reward FROM world_tasks t WHERE ${MANAGED} AND t.id=$2 FOR UPDATE`,
      [worldId, id])).rows[0];
    if (!task) throw new TaskError('任务不存在', 404);
    if (action !== 'delete' && form.updated_at !== task.updated_at.toISOString()) {
      throw new TaskError('任务已变更，请刷新列表后重试', 409);
    }
    if (action === 'status') {
      if (form.status === 'published') await checkPool(client, task.reward);
      await client.query('UPDATE world_tasks SET status=$2, updated_at=clock_timestamp() WHERE id=$1',
        [id, checkStatus(form.status)]);
      return id;
    }
    if (task.status !== 'draft') throw new TaskError('请先下架此任务', 409);
    const next = action === 'delete' ? null : parseForm(form, task.reward);
    if (!next || !isDeepStrictEqual(task.objectives, next.objectives) || !isDeepStrictEqual(task.reward, next.reward)) {
      const taken = await client.query('SELECT 1 FROM world_task_progress WHERE task_id=$1 LIMIT 1', [id]);
      if (taken.rowCount) throw new TaskError('已有玩家接取，无法删除或修改步骤和奖励。请复制为新任务', 409);
    }
    if (!next) {
      await client.query('DELETE FROM world_tasks WHERE id=$1', [id]);
    } else {
      await checkPool(client, next.reward);
      await client.query(
        `UPDATE world_tasks SET title=$2, description=$3, objectives=$4::jsonb, status=$5,
            reward=$6::jsonb, updated_at=clock_timestamp() WHERE id=$1`,
        [id, next.title, next.description, JSON.stringify(next.objectives), next.status, next.reward]);
    }
    return id;
  }, existing);
}

// 隐藏查看正文。玩家只能在已到达并查看过的步骤中读到自己的留档。
function playerView({ reward_label, ...row }) {
  return { ...row, reward: reward_label ? { label: reward_label } : null,
    objectives: row.objectives.map(({ type, label, x, z, radius }) =>
    ({ type, label, x, z, radius })) };
}

async function list(worldId) {
  const data = await query(
    `SELECT t.id, t.title, t.description, t.objectives, t.reward->>'label' AS reward_label FROM world_tasks t
      WHERE ${PUBLISHED} ORDER BY t.created_at DESC, t.id`, [worldId]);
  return data.rows.map(playerView);
}

async function mine(worldId, actorId) {
  const data = await query(
    `SELECT t.id, t.title, t.description, t.objectives, t.reward->>'label' AS reward_label,
            p.objective_index, p.status, p.state, p.claimed_at, p.completed_at, p.reward_granted
       FROM world_tasks t JOIN world_task_progress p ON p.task_id=t.id
      WHERE ${PUBLISHED} AND p.actor_type='human' AND p.actor_id=$2
        AND p.status IN ('active','completed') ORDER BY p.status, p.claimed_at DESC`,
    [worldId, actorId]);
  return data.rows.map(playerView);
}

async function claim(worldId, actorId, taskId) {
  checkId(taskId);
  // 锁住发布版本直至个人记录写完，和下架、编辑、删除串行。
  const result = await query(
    `INSERT INTO world_task_progress (task_id, actor_type, actor_id, status, claimed_at)
     SELECT t.id, 'human', $3, 'active', NOW() FROM world_tasks t
      WHERE ${PUBLISHED} AND t.id=$2 FOR SHARE OF t
     ON CONFLICT (task_id, actor_id) DO NOTHING RETURNING id`,
    [worldId, taskId, actorId]);
  if (!result.rowCount) {
    const exists = await query(
      `SELECT 1 FROM world_tasks t JOIN world_task_progress p ON p.task_id=t.id
        WHERE ${PUBLISHED} AND t.id=$2 AND p.actor_type='human' AND p.actor_id=$3`,
      [worldId, taskId, actorId]);
    if (!exists.rowCount) throw new TaskError('任务未发布或已下架', 404);
    return { ok: true, deduped: true };
  }
  eventLog.log({ worldId, type: 'task_claimed', actorType: 'human', actorId, targetId: taskId });
  return { ok: true, deduped: false };
}

async function livePosition(actorId, characterId) {
  const owned = await query('SELECT id FROM characters WHERE user_id=$1', [actorId]);
  const ids = new Set(owned.rows.map(c => String(c.id)));
  if (!ids.size || (characterId != null && !ids.has(characterId))) {
    throw new TaskError('请使用当前账号的角色', 403);
  }
  let latest;
  for (const p of require('../../websocket/wsServer').getPlayerPositions().values()) {
    if (!p || p.isGuest || !ids.has(p.characterId) || (characterId != null && characterId !== p.characterId)) continue;
    if (!latest || p.lastUpdate >= latest.lastUpdate) latest = p;
  }
  const pos = latest?.position;
  if (!Number.isFinite(pos?.x) || !Number.isFinite(pos?.z)) throw new TaskError('角色尚未连接主世界，请稍后重试', 409);
  return pos;
}

// 只检查当前步。任务行锁与进度行锁保证下架立即暂停、并发查看不会跨步或重复计数。
async function advance(worldId, actorId, characterId, inspect) {
  if (inspect) {
    checkId(inspect.taskId);
    if (!Number.isInteger(inspect.index) || inspect.index < 0 || inspect.index > 4) throw new TaskError('查看步骤无效');
  }
  const pos = await livePosition(actorId, characterId);
  const output = await transaction(async client => {
    const { rows } = await client.query(
      `SELECT t.id, t.title, t.objectives, t.reward IS NOT NULL AS has_reward,
              p.id AS progress_id, p.objective_index, p.state
         FROM world_tasks t JOIN world_task_progress p ON p.task_id=t.id
        WHERE ${PUBLISHED} AND p.actor_type='human' AND p.actor_id=$2 AND p.status='active'
          AND ($3::uuid IS NULL OR t.id=$3) ORDER BY t.id FOR UPDATE OF t,p`,
      [worldId, actorId, inspect?.taskId || null]);
    if (inspect && !rows.length) throw new TaskError('请确认任务已领取、仍在发布且尚未完成', 409);
    const response = { ok: true, results: [] };
    for (const row of rows) {
      const index = row.objective_index;
      const target = row.objectives[index];
      if (inspect && (inspect.index !== index || target?.type !== 'inspect')) {
        throw new TaskError('当前步骤已变化，请重新查看任务', 409);
      }
      if (!inspect && target?.type !== 'reach_position') continue;
      if (Math.hypot(pos.x - target.x, pos.z - target.z) > target.radius) {
        if (inspect) throw new TaskError('请再靠近目标地点后查看', 409);
        continue;
      }
      if (inspect) {
        response.notice = target.message;
        row.state.notices = { ...row.state.notices, [index]: target.message };
      }
      const done = index + 1 === row.objectives.length;
      await client.query(
        `UPDATE world_task_progress SET state=$2::jsonb, objective_index=$3, status=$4::varchar,
                completed_at=CASE WHEN $4::varchar='completed' THEN NOW() END WHERE id=$1`,
        [row.progress_id, JSON.stringify(row.state), index + 1, done ? 'completed' : 'active']);
      if (done) await client.query('UPDATE world_tasks SET completion_count=completion_count+1 WHERE id=$1', [row.id]);
      response.results.push({ taskId: row.id, title: row.title, objectiveIndex: index + 1, advanced: true, done,
        rewardAvailable: done && row.has_reward });
    }
    return response;
  });
  for (const r of output.results) {
    eventLog.log({ worldId, type: r.done ? 'task_completed' : 'task_progress', actorType: 'human',
      actorId, targetId: r.taskId, payload: { objectiveIndex: r.objectiveIndex } });
  }
  return output;
}

// 任务和进度分别加共享锁、行锁。不同玩家可以同时领奖，同一账号的重试只会入包一次。
async function claimReward(worldId, actorId, taskId, transfer) {
  checkId(taskId);
  return transaction(async client => {
    const { rows: [row] } = await client.query(
      `SELECT t.reward, p.id, p.reward_granted
         FROM world_tasks t JOIN world_task_progress p ON p.task_id=t.id
        WHERE ${PUBLISHED} AND t.id=$2 AND p.actor_type='human' AND p.actor_id=$3 AND p.status='completed'
        FOR SHARE OF t FOR UPDATE OF p`, [worldId, taskId, actorId]);
    if (!row) throw new TaskError('请先完成任务，并确认任务仍在发布', 409);
    if (!row.reward?.poolId) throw new TaskError('此任务没有奖励', 409);
    if (row.reward_granted) return { granted: false, deduped: true };

    const available = await client.query(
      `SELECT rc.id FROM reward_codes rc WHERE rc.pool_id=$1 AND ${AVAILABLE}
        ORDER BY rc.created_at, rc.id LIMIT 1 FOR UPDATE OF rc SKIP LOCKED`, [row.reward.poolId]);
    if (!available.rowCount) throw new TaskError('奖励暂时缺货，已保留领取资格，请稍后再试', 409);
    const result = await claimCode({ client, transfer, codeId: available.rows[0].id, forUserId: actorId, writeInventory: true });
    if (!result.ok || !result.code?.id || !result.inventoryId) {
      throw new TaskError('奖励未入包，请稍后重新领取', 409);
    }
    await client.query(
      `INSERT INTO world_reward_grants (world_id,actor_type,actor_id,interaction_key,code_id,count)
       VALUES ($1,'human',$2,$3,$4,1)`, [worldId, actorId, 'task:' + taskId.toLowerCase(), result.code.id]);
    await client.query('UPDATE world_task_progress SET reward_granted=TRUE WHERE id=$1', [row.id]);
    return { granted: true, deduped: false };
  });
}

module.exports = { TEMPLATE, TaskError, places, rewardPools, adminList, parseForm, create, change, list, mine, claim, advance, claimReward };

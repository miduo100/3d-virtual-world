/**
 * interactionService —— 真人与 Agent 共用的交互点判定和派发
 * 济宁米多信息科技有限公司 版权所有 · 888@miduo100.com / 15660440944
 * ------------------------------------------------------------------
 * 规格来源：§Phase 3.5 文件清单「30m 内交互点判定 + 派发（仅 Agent 侧）」+ 判据 P35-15/16。
 *
 * 调查点的内容、标签和模型绑定只从服务端记录读取，附近清单只包含提示。
 */
'use strict';

const { query } = require('../../database/db');
const rewardService = require('./rewardService');
const microQuestService = require('./microQuestService');

/** 硬上限：即便交互点 radius 配错，也不会把 30m 以外的东西当成可交互 */
const MAX_RADIUS = 30;

function dist2d(a, b) {
  const dx = Number(a.x) - Number(b.x);
  const dz = Number(a.z) - Number(b.z);
  return Math.sqrt(dx * dx + dz * dz);
}

/** 在某点附近找可交互点（≤ min(radius, 30m)） */
async function findNearby(position, opts) {
  const o = opts || {};
  const params = [Number(position.x) || 0, Number(position.z) || 0];
  let sql = `SELECT * FROM world_interactions
              WHERE enabled = true
                AND (position->>'x')::double precision IS NOT NULL
                AND abs((position->>'x')::double precision - $1) <= $3
                AND abs((position->>'z')::double precision - $2) <= $3`;
  params.push(MAX_RADIUS);
  if (o.worldId) { params.push(String(o.worldId)); sql += ` AND world_id = $${params.length}`; }
  if (o.regionKey) { params.push(String(o.regionKey)); sql += ` AND region_key = $${params.length}`; }
  sql += ` ORDER BY ((position->>'x')::double precision - $1)^2 +
                   ((position->>'z')::double precision - $2)^2, id LIMIT 20`;
  const res = await query(sql, params);
  const list = (res.rows || []).map((r) => {
    const p = r.position || {};
    const d = dist2d(position, { x: p.x, z: p.z });
    return {
      id: r.id, key: r.key, label: r.label, type: r.interaction_type,
      position: p, distance: Math.round(d * 100) / 100,
      radius: Math.min(Number(r.radius) || 3, MAX_RADIUS),
      reachable: d <= Math.min(Number(r.radius) || 3, MAX_RADIUS),
    };
  });
  return { ok: true, items: list, maxRadius: MAX_RADIUS };
}

/**
 * 派发一次交互。
 * @param {object} o { actorType, actorId, position, interactionKey?, interactionId?, worldId, regionKey? }
 */
async function interact(o) {
  const p = o || {};
  if (p.actorType !== 'agent' && p.actorType !== 'human') {
    return { ok: false, code: 'ACTOR_TYPE_INVALID', reason: 'actorType 必须是 agent 或 human' };
  }
  // Phase 6（用户拍板②）：真人交互前端 worldInteractions.js 已上线，真人路径开放；
  // 服务端判定口径与 Agent 完全一致（同一 findNearby + reachable 判定），无任何放水。
  if (!p.actorId) return { ok: false, code: 'ACTOR_REQUIRED', reason: '缺少 actorId' };
  const position = p.position || { x: 0, z: 0 };
  const near = await findNearby(position, { regionKey: p.regionKey, worldId: p.worldId });
  // 不同类型可以同名。新版前端同时传入附近清单中的 ID，兼容原始 key 和带类型的目标标识。
  const target = near.items.find(i => {
    if (p.interactionId && i.id !== p.interactionId) return false;
    if (!p.interactionKey) return i.reachable;
    return i.key === p.interactionKey || i.type + ':' + i.key === p.interactionKey;
  });
  if (!target) {
    return { ok: false, code: 'NO_INTERACTION_IN_RANGE', reason: '附近没有可交互的点（判定半径 ≤ ' + MAX_RADIUS + 'm）', nearby: near.items };
  }
  if (!target.reachable) {
    return { ok: false, code: 'TOO_FAR', reason: '距离 ' + target.distance + 'm 超出该交互点半径 ' + target.radius + 'm', nearby: near.items };
  }

  const row = await query(`SELECT * FROM world_interactions WHERE id = $1 AND enabled = true`, [target.id]);
  const it = row.rows[0];
  if (!it || !it.position || (p.worldId && it.world_id !== p.worldId) ||
      dist2d(position, it.position) > Math.min(Number(it.radius) || 3, MAX_RADIUS)) {
    return { ok: false, code: 'NO_INTERACTION_IN_RANGE', reason: '交互点已移动或失效，请重新靠近' };
  }
  let reward = null;
  if (it.interaction_type === 'reward_grant') {
    const pl = it.payload || {};
    reward = await rewardService.grantToActor({
      transfer: p.transfer,
      worldId: p.worldId || it.world_id,
      actorType: p.actorType, actorId: p.actorId,
      interactionId: it.id, interactionKey: it.interaction_type + ':' + it.key,
      regionKey: it.region_key, code: pl.code || null, codeId: pl.codeId || null,
      poolKey: pl.poolKey || null,
      count: Number(pl.count) || 1,
    });
  }

  const inspect = it.interaction_type === 'inspect';
  const message = inspect && typeof it.payload?.message === 'string' ? it.payload.message.slice(0, 400) : '';
  const quest = await microQuestService.advanceObjectInteract({
    worldId: p.worldId || it.world_id, actorType: p.actorType, actorId: p.actorId,
    regionKey: it.region_key, interactionKey: it.interaction_type + ':' + it.key,
    worldObjectId: it.world_object_id ?? undefined,
    objectTag: inspect ? it.payload?.objectTag : undefined,
  });

  return { ok: true, interaction: target, reward, quest,
    notice: inspect ? message : reward && reward.deduped ? '重复 interact：奖励幂等，未重复发' : '' };
}

module.exports = { findNearby, interact, MAX_RADIUS };

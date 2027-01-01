/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * draftService.js — draft 生命周期 / journal / 原子发布 / 整体回滚（2026-12-16）
 *
 * 模型（规划 4.3）：draft_begin → 多次写（只进 journal）→ draft_publish（原子生效）
 *          → draft_rollback（按 journal 反向操作）。
 * 幂等：requestId 在 (draft_id, request_id) 上唯一；TTL 默认 30 分钟；单次 publish ≤200 op。
 */
'use strict';

const { query, transaction } = require('./draftDb');
const { getWorldId } = require('../worldai/config');
const audit = require('./auditService');
const broadcast = require('./realtimeBroadcast');

const DRAFT_TTL_MS = 30 * 60 * 1000;
const MAX_OPS = 200;

/** 可写工具 → 执行器 + 反向操作（undo）构造器。args 存 op.args，undo 存逆向信息。 */
const EXECUTORS = {
  ...require('./extendedDraftOps').executors,
  object_place: {
    async run(args, ctx) {
      const wl = require('./writeLayer');
      const result = await wl.placeObject({ ...args, createdBy: ctx.tokenPrefix }, ctx.groundAt);
      if (args.groupName) await require('./extendedDraftOps').attachGroup({ ...args, draftId: ctx.draftId }, result, ctx);
      return result;
    },
    async undo(op, ctx) {
      const wl = require('./writeLayer');
      await wl.deleteObject({ objectId: op.undo.id });
      if (op.undo.groupId) await require('./extendedDraftOps').dropEmptyGroup(op.undo.groupId);
    },
    buildUndo(result) { return { id: result.id, groupId: result.groupId }; },
  },
  object_describe: {
    async run(args, ctx) {
      const wl = require('./writeLayer');
      const objectId = args.objectId != null ? args.objectId : args.id;
      const prev = await wl.getObject(objectId, true);
      // T0-a 修复：之前只读 prev 就返回，从未真正写描述 → publish 后描述不落库
      await wl.describeObject({ objectId, description: args.description });
      return { id: String(objectId), prev: prev.description, description: String(args.description || '') };
    },
    async undo(op, ctx) {
      const wl = require('./writeLayer');
      await wl.describeObject({ objectId: op.undo.id, description: op.undo.prev || '' });
    },
    buildUndo(result) { return { id: result.id, prev: result.prev }; },
  },
  object_delete: {
    async run(args, ctx) {
      const id = args.objectId ?? args.id;
      // 先锁定目标，保存会被外键级联修改的关联。跟随模型的调查点在模型不存在时也停用。
      await query('SELECT id FROM world_objects WHERE id=$1::int FOR UPDATE', [id]);
      const links = await query('SELECT id, enabled FROM world_interactions WHERE world_object_id=$1::int FOR UPDATE', [id]);
      const parts = await query('SELECT * FROM world_entity_parts WHERE world_object_id=$1::int FOR UPDATE', [id]);
      if (links.rows.length) {
        await query(`UPDATE world_interactions SET world_object_id=NULL,
          enabled=CASE WHEN payload->>'followModel'='true' THEN false ELSE enabled END
          WHERE world_object_id=$1::int`, [id]);
      }
      if (parts.rows.length) await query('DELETE FROM world_entity_parts WHERE world_object_id=$1::int', [id]);
      const r = await query('DELETE FROM world_objects WHERE id=$1::int RETURNING to_jsonb(world_objects) AS snapshot', [id]);
      if (!r.rows.length) throw Object.assign(new Error('删除目标不存在'), { code: 'OBJECT_NOT_FOUND' });
      return { id: String(id), snapshot: r.rows[0].snapshot, links: links.rows, parts: parts.rows };
    },
    async undo(op, ctx) {
      const s = op.undo.snapshot;
      if (s.position_x !== undefined) {
        await query('INSERT INTO world_objects SELECT * FROM jsonb_populate_record(NULL::world_objects, $1::jsonb)', [JSON.stringify(s)]);
        if (op.undo.parts?.length) {
          await query('INSERT INTO world_entity_parts SELECT * FROM jsonb_populate_recordset(NULL::world_entity_parts, $1::jsonb)', [JSON.stringify(op.undo.parts)]);
        }
        if (op.undo.links?.length) {
          const links = await query(`UPDATE world_interactions i SET world_object_id=$1::int, enabled=l.enabled
            FROM jsonb_to_recordset($2::jsonb) AS l(id uuid, enabled boolean)
            WHERE i.id=l.id AND i.world_object_id IS NULL RETURNING i.id`, [s.id, JSON.stringify(op.undo.links)]);
          if (links.rows.length !== op.undo.links.length) throw new Error('原交互点已变更，无法恢复全部关联');
        }
        return;
      }
      // 兼容旧草稿保存的精简快照（旋转为数据库原始弧度）。
      await query(
        `INSERT INTO world_objects
           (id, type, name, model_path, position_x, position_y, position_z,
            rotation_x, rotation_y, rotation_z, scale_x, scale_y, scale_z,
            world_id, has_collision, agent_description, origin, created_by, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,1,$14,$15,$16,$17,NOW(),NOW())`,
        [Number(s.id), s.type, s.name, s.model_path,
          s.position.x, s.position.y, s.position.z,
          s.rotation.x, s.rotation.y, s.rotation.z,
          s.scale.x, s.scale.y, s.scale.z,
          s.has_collision === true, s.description || null, s.origin || 'ai', s.created_by || 'builder']
      );
    },
    buildUndo(result) { return result; },
  },
  model_describe: {
    async run(args, ctx) {
      const wl = require('./writeLayer');
      const modelId = args.modelId != null ? args.modelId : args.id;
      // T2：先读 prev（模型当前描述），回滚恢复前值而非置空
      const pr = await query('SELECT description FROM uploaded_models WHERE id = $1::int FOR UPDATE', [modelId]);
      const prev = pr.rows.length ? (pr.rows[0].description || '') : '';
      const r = await wl.describeModel(args);
      return { id: r.id, prev, description: r.description };
    },
    async undo(op, ctx) {
      const wl = require('./writeLayer');
      await wl.describeModel({ modelId: op.undo.id, description: op.undo.prev || '' });
    },
    buildUndo(result) { return { id: result.id, prev: result.prev }; },
  },
  object_move: {
    async run(args, ctx) { const wl = require('./writeTransform'); return wl.moveObject(args, ctx.groundAt); },
    async undo(op, ctx) {
      const wl = require('./writeTransform');
      await wl.moveObject({ objectId: op.undo.id, x: op.undo.x, y: op.undo.y, z: op.undo.z, snap: 'none' });
    },
    buildUndo(result) { return { id: result.id, x: result.prev.x, y: result.prev.y, z: result.prev.z }; },
  },
  object_rotate: {
    async run(args, ctx) { const wl = require('./writeTransform'); return wl.rotateObject(args); },
    async undo(op, ctx) {
      const r = await query('UPDATE world_objects SET rotation_y=$1, updated_at=NOW() WHERE id=$2::int RETURNING id', [op.undo.prev, op.undo.id]);
      if (!r.rows.length) throw new Error('待恢复旋转的对象不存在');
    },
    buildUndo(result) { return { id: result.id, prev: result.prev }; },
  },
  object_scale: {
    async run(args, ctx) { const wl = require('./writeTransform'); return wl.scaleObject(args); },
    async undo(op, ctx) {
      const wl = require('./writeTransform');
      await wl.scaleObject({ objectId: op.undo.id, scale_x: op.undo.x, scale_y: op.undo.y, scale_z: op.undo.z });
    },
    buildUndo(result) { return { id: result.id, x: result.prev.x, y: result.prev.y, z: result.prev.z }; },
  },
  object_update: {
    async run(args, ctx) { const wl = require('./writeTransform'); return wl.updateObjectFlags(args); },
    async undo(op, ctx) {
      const wl = require('./writeTransform');
      await wl.updateObjectFlags({ objectId: op.undo.id, ...op.undo.prev });
    },
    buildUndo(result) { return { id: result.id, prev: result.prev }; },
  },
  portal_create: {
    async run(args, ctx) { const ww = require('./writeWorld'); return ww.portalCreate(args); },
    async undo(op, ctx) { const ww = require('./writeWorld'); await ww.portalDelete({ portalId: op.undo.id }); },
    buildUndo(result) { return { id: result.id }; },
  },
  npc_spawn: {
    async run(args, ctx) { const ww = require('./writeWorld'); return ww.npcSpawn(args); },
    async undo(op, ctx) { const ww = require('./writeWorld'); await ww.npcDelete({ npcId: op.undo.id }); },
    buildUndo(result) { return { id: result.id }; },
  },
};

/** 开 draft。返回 draft 行。 */
async function begin({ worldId, tokenId }) {
  const wid = worldId || await getWorldId();
  const expiresAt = new Date(Date.now() + DRAFT_TTL_MS);
  const r = await query(
    `INSERT INTO mcp_build_drafts (world_id, token_id, status, expires_at)
     VALUES ($1, $2, 'open', $3) RETURNING *`,
    [wid, tokenId || null, expiresAt]
  );
  return r.rows[0];
}

/** 取 draft 并做状态/过期校验（懒过期：读到过期即标记 expired） */
async function getActiveDraft(draftId, worldId, lock = false) {
  const wid = worldId || await getWorldId();
  const r = await query(
    'SELECT * FROM mcp_build_drafts WHERE id = $1 AND world_id = $2 LIMIT 1' + (lock ? ' FOR UPDATE' : ''),
    [draftId, wid]
  );
  if (!r.rows.length) {
    const err = new Error('DRAFT_NOT_FOUND：草稿不存在');
    err.code = 'DRAFT_NOT_FOUND';
    throw err;
  }
  const d = r.rows[0];
  if (d.status === 'open' && new Date(d.expires_at).getTime() < Date.now()) {
    await query("UPDATE mcp_build_drafts SET status='expired', updated_at=NOW() WHERE id=$1 AND status='open'", [d.id]);
    d.status = 'expired';
  }
  return d;
}

/** 追加一个 op 到 draft journal（requestId 幂等：重复返回已有 op，不重跑）。 */
async function appendOp(input, ctx) {
  return transaction(() => appendLocked(input, ctx));
}

async function appendLocked({ draftId, worldId, tool, requestId, args }) {
  const d = await getActiveDraft(draftId, worldId, true);
  if (d.status !== 'open') {
    const err = new Error('DRAFT_CLOSED：草稿已发布/已回滚/已过期，不能再追加');
    err.code = 'DRAFT_CLOSED';
    throw err;
  }
  if (!Object.prototype.hasOwnProperty.call(EXECUTORS, tool)) {
    const err = new Error('NOT_IMPLEMENTED：该工具暂不支持进草稿');
    err.code = 'NOT_IMPLEMENTED';
    throw err;
  }
  // requestId 幂等：同 draft 同 requestId 已存在 → 直接返回已有 op 的摘要
  if (requestId) {
    const dup = await query(
      'SELECT id, seq, tool, args FROM mcp_build_draft_ops WHERE draft_id = $1 AND request_id = $2 LIMIT 1',
      [draftId, requestId]
    );
    if (dup.rows.length) {
      const op = dup.rows[0];
      if (tool !== op.tool || !require('node:util').isDeepStrictEqual(op.args, JSON.parse(JSON.stringify(args || {})))) {
        throw Object.assign(new Error('同一草稿的 requestId 已用于其他操作或参数'), { code: 'REQUEST_ID_CONFLICT' });
      }
      return { op, duplicate: true, draft: d };
    }
  }
  const cnt = await query('SELECT count(*)::int AS n FROM mcp_build_draft_ops WHERE draft_id = $1', [draftId]);
  if (cnt.rows[0].n >= MAX_OPS) {
    const err = new Error(`DRAFT_FULL：草稿最多 ${MAX_OPS} 步操作`);
    err.code = 'DRAFT_FULL';
    throw err;
  }
  const seq = cnt.rows[0].n + 1;
  const r = await query(
    `INSERT INTO mcp_build_draft_ops (draft_id, seq, tool, request_id, args)
     VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [draftId, seq, tool, requestId || null, JSON.stringify(args || {})]
  );
  await query(
    'UPDATE mcp_build_drafts SET op_count = $1, updated_at = NOW() WHERE id = $2',
    [seq, draftId]
  );
  return { op: r.rows[0], duplicate: false, draft: { ...d, op_count: seq } };
}

/** 回读本 draft 改了什么（给 draft_status 用） */
async function readOps(draftId, worldId) {
  const d = await getActiveDraft(draftId, worldId);
  const r = await query(
    `SELECT id, seq, tool, request_id, args,
            CASE WHEN undo IS NOT NULL THEN jsonb_strip_nulls(jsonb_build_object(
              'id', undo->'id', 'ids', undo->'ids', 'groupId', undo->'groupId')) END AS undo
       FROM mcp_build_draft_ops WHERE draft_id = $1 ORDER BY seq ASC`,
    [draftId]
  );
  return { draft: d, ops: r.rows };
}

// 追加、发布与回滚都先锁草稿行。发布过程中，操作、逆操作记录与状态同事务生效。
function affected(value) {
  if (Array.isArray(value.ids)) return value.ids;
  return value.id == null ? [] : [value.id];
}

async function changeDraft({ draftId, worldId, tokenId, tokenPrefix, expectedCount }, action) {
  const publishMode = action === 'publish';
  // 地形采样器在冷启动时自行取连接，在事务外准备，避免多个并行发布占满连接后互相等待。
  let groundAt;
  if (publishMode) {
    try {
      const { sampler } = await require('../worldai/assembly/terrainGround').getSampler();
      groundAt = (x, z) => sampler.groundAt(x, z);
    } catch (e) {
      // 与地形无关的操作仍可发布；需贴地的操作会带着原始错误整体回滚。
      groundAt = () => { throw e; };
    }
  }
  const result = await transaction(async () => {
    const d = await getActiveDraft(draftId, worldId, true);
    if (d.status !== 'open' && (publishMode || d.status !== 'published')) {
      throw Object.assign(new Error('草稿已关闭，不能执行该操作'), { code: 'DRAFT_CLOSED' });
    }
    const { rows: ops } = await query(
      'SELECT * FROM mcp_build_draft_ops WHERE draft_id = $1 ORDER BY seq ' + (publishMode ? 'ASC' : 'DESC'),
      [draftId]
    );
    if (expectedCount != null && expectedCount !== ops.length) {
      throw Object.assign(new Error(`草稿预期 ${expectedCount} 步，当前 ${ops.length} 步，请重新预览`), { code: 'DRAFT_CHANGED' });
    }
    if (publishMode && !ops.length) throw Object.assign(new Error('草稿里没有任何操作'), { code: 'DRAFT_EMPTY' });
    const ids = [], opIds = {}, objectIds = new Set(), tools = new Set();
    const ctx = { draftId: d.id, worldId: d.world_id, tokenId, tokenPrefix, groundAt };
    let undone = 0;
    if (publishMode || d.status === 'published') {
      for (const op of ops) {
        try {
          const exec = EXECUTORS[op.tool];
          if (!exec) throw new Error('未知草稿操作');
          if (publishMode) {
            const value = await exec.run(op.args || {}, ctx);
            const undo = exec.buildUndo(value);
            if (!undo) throw new Error('没有可用的回滚记录');
            await query('UPDATE mcp_build_draft_ops SET undo = $1 WHERE id = $2', [JSON.stringify(undo), op.id]);
            opIds[op.seq] = affected(value);
          } else {
            if (!op.undo) throw new Error('缺少回滚记录，未执行撤回');
            await exec.undo(op, ctx);
            opIds[op.seq] = affected(op.undo);
            undone++;
          }
          ids.push(...opIds[op.seq]);
          tools.add(op.tool);
          if (op.tool.startsWith('object_') || op.tool.startsWith('group_')) {
            for (const id of opIds[op.seq]) objectIds.add(Number(id));
          }
        } catch (e) {
          const code = publishMode ? 'PUBLISH_FAILED' : 'ROLLBACK_FAILED';
          throw Object.assign(new Error(`#${op.seq} ${op.tool}：${e.message}`), { code });
        }
      }
    }
    await query(publishMode
      ? "UPDATE mcp_build_drafts SET status='published', published_at=NOW(), updated_at=NOW() WHERE id=$1"
      : "UPDATE mcp_build_drafts SET status='rolledback', rolledback_at=NOW(), updated_at=NOW() WHERE id=$1",
    [d.id]);
    return { ids, opIds, undone, opCount: ops.length, worldId: d.world_id, objectIds: [...objectIds], tools: [...tools] };
  });

  // 提交成功后再通知客户端。通知失败不能让调用者误以为写入失败而重复发布。
  const { ids, opIds, undone, opCount } = result;
  let rev = null, warning;
  try {
    rev = await broadcast.worldObjectsChanged({ action, ids, objectIds: result.objectIds, tools: result.tools, worldId: result.worldId, tokenPrefix });
  } catch (e) {
    warning = '操作已提交，实时通知未完成，请刷新世界页面。';
    console.warn('[builder] ' + warning, e.message);
  }
  await audit.record({ worldId: result.worldId, tokenId, tokenPrefix, tool: 'draft_' + action, action,
    requestId: draftId, summary: { opCount, ids, undone, rev, warning } });
  return { ok: true, ids, opIds, rev, warning, ...(publishMode ? { published: opCount } : { undone }) };
}

function publish(options) { return changeDraft(options, 'publish'); }
function rollback(options) { return changeDraft(options, 'rollback'); }

/** 清理过期 draft（惰性；供 draft_status 或定期调用） */
async function expireStale() {
  await query("UPDATE mcp_build_drafts SET status='expired', updated_at=NOW() WHERE status='open' AND expires_at < now()");
}

// ==================== P4：发布前预览（previewOps）====================

/** 逐 op 的"before → after + warnings"纯计算（不落库、不执行）。与 EXECUTORS 平行。 */
const PREVIEWERS = {
  ...require('./extendedDraftOps').previewers,
  async object_place(a, state, seq) {
    const wl = require('./writeLayer');
    const pos = await wl.resolvePlacementArgs(a, state.get);
    const y = a.snap === 'none' ? Number(a.y || 0) : await state.ground(pos);
    const o = {
      id: '#' + seq, name: a.name, position: { ...pos, y },
      unit_radius: await wl.radiusOf(a.model_path),
      rotation: { y: Number(a.rotation_y || 0) },
      scale: { x: Number(a.scale_x) || 1, z: Number(a.scale_z) || 1 },
    };
    const warnings = await state.place(o, seq);
    const relNote = a.relativeTo != null ? `（相对 [${a.relativeTo}] ${a.relation || 'center'} ${a.distance ?? '默认距'}）` : '';
    return { kind: 'create', before: '（新建）', after: `${a.model_path} @(${pos.x.toFixed(1)}, ${y.toFixed(1)}, ${pos.z.toFixed(1)})${relNote}`, warnings, point: o.position };
  },
  async object_describe(a, state) {
    const o = await state.get(a.objectId ?? a.id);
    const before = `[${o.id}] 描述="${o.description || ''}"`;
    state.set({ ...o, description: String(a.description || '').slice(0, 500) });
    return { kind: 'modify', before, after: `描述="${String(a.description || '').slice(0, 40)}"`, warnings: [] };
  },
  async object_delete(a, state) {
    const id = a.objectId ?? a.id;
    const o = await state.get(id);
    state.remove(id);
    return { kind: 'delete', before: `[${id}] ${o.name || '(无名)'} @(${o.position.x}, ${o.position.z})`, after: '（将删除）', warnings: [] };
  },
  async object_move(a, state, seq) {
    const wl = require('./writeLayer');
    const o = await state.get(a.objectId ?? a.id);
    const pos = await wl.resolvePlacementArgs({ ...o.position, ...a }, state.get, 2);
    const y = a.snap === 'ground' ? await state.ground(pos) : Number(a.y ?? o.position.y);
    const warnings = await state.place({ ...o, position: { ...pos, y } }, seq);
    return { kind: 'modify', before: `[${o.id}] @(${o.position.x}, ${o.position.y}, ${o.position.z})`, after: `@(${pos.x.toFixed(1)}, ${y.toFixed(1)}, ${pos.z.toFixed(1)})`, warnings, point: { ...pos, y } };
  },
  async object_rotate(a, state) {
    const o = await state.get(a.objectId ?? a.id);
    state.set({ ...o, rotation: { ...o.rotation, y: Number(a.rotation_y) } });
    return { kind: 'modify', before: `[${o.id}] rotation_y=${o.rotation.y}°`, after: `rotation_y=${a.rotation_y}°`, warnings: [] };
  },
  async object_scale(a, state, seq) {
    const o = await state.get(a.objectId ?? a.id);
    const scale = {};
    for (const axis of ['x', 'y', 'z']) scale[axis] = Number(a['scale_' + axis] ?? a.uniform ?? o.scale[axis]);
    const warnings = await state.place({ ...o, scale }, seq);
    return { kind: 'modify', before: `[${o.id}] scale=(${o.scale.x}, ${o.scale.y}, ${o.scale.z})`, after: `scale=(${scale.x}, ${scale.y}, ${scale.z})`, warnings };
  },
  async object_update(a, state) {
    const o = await state.get(a.objectId ?? a.id);
    const patch = {}, before = {};
    for (const key of ['has_collision', 'visible', 'cast_shadow', 'receive_shadow', 'is_locked']) {
      if (a[key] == null) continue;
      patch[key] = !!a[key];
      before[key] = o[key];
    }
    state.set({ ...o, ...patch });
    return { kind: 'modify', before: `[${o.id}] ${JSON.stringify(before)}`, after: `flags=${JSON.stringify(patch)}`, warnings: [] };
  },
  async portal_create(a) {
    const wl = require('./writeLayer');
    const warnings = [];
    try { await wl.guardPlacement(a.x, a.z); } catch (e) { if (e && e.code) warnings.push(e.code + ': ' + e.message); }
    return { kind: 'create', before: '（新建）', after: `传送门「${a.name}」@(${a.x}, ${a.z})`, warnings };
  },
  async npc_spawn(a) {
    const wl = require('./writeLayer');
    const warnings = [];
    try { await wl.guardPlacement(a.x, a.z); } catch (e) { if (e && e.code) warnings.push(e.code + ': ' + e.message); }
    return { kind: 'create', before: '（新建）', after: `NPC「${a.name}」@(${a.x}, ${a.z})`, warnings };
  },
  async model_describe(a) {
    const wl = require('./writeLayer');
    const id = a.modelId != null ? a.modelId : a.id;
    return { kind: 'modify', before: `[模型 ${id}]`, after: `描述="${String(a.description || '').slice(0, 40)}"`, warnings: [] };
  },
};

/** 草稿内按步骤叠加坐标与变换。已变更的对象不再按数据库中的旧位置参与判定。 */
function previewState() {
  const wl = require('./writeLayer');
  const changes = new Map();
  const idOf = id => String(id);
  const radius = o => wl.footprintRadius(o.unit_radius, o.scale.x, o.scale.z);
  function set(o) { changes.set(idOf(o.id), o); }
  return {
    set,
    remove(id) { changes.set(idOf(id), null); },
    async get(id) {
      const key = idOf(id);
      if (!changes.has(key)) return wl.getObject(id);
      const o = changes.get(key);
      if (!o) throw new Error(`对象 [${id}] 已在前一步删除`);
      return o;
    },
    async ground(pos) {
      return (await require('../worldai/assembly/terrainGround').groundAt(pos.x, pos.z)) ?? 0;
    },
    async place(o, seq) {
      const { x, z } = o.position;
      await wl.guardPlacement(x, z);
      const r = radius(o);
      const ignored = [...changes.keys()].filter(id => /^\d+$/.test(id));
      const nearby = await wl.nearbyOf(x, z, Math.max(20, 2 * r), o.id, r, ignored);
      const conflicts = nearby.filter(n => n.conflict).map(n => `[${n.id}] ${n.name || '无名'}`);
      for (const other of changes.values()) {
        if (!other || idOf(o.id) === idOf(other.id)) continue;
        if (Math.hypot(x - other.position.x, z - other.position.z) < r + radius(other)) {
          conflicts.push(`${other.step ? '草稿 #' + other.step : '[' + other.id + ']'} ${other.name || '无名'}`);
        }
      }
      set({ ...o, step: seq });
      return conflicts.length ? [`可能与 ${conflicts.length} 个物体水平重叠：${conflicts.slice(0, 5).join('、')}`] : [];
    },
  };
}

/** 发布前预览：读 journal，逐 op 产出 before/after/warnings，不执行不落库。 */
async function previewOps(draftId, worldId) {
  const { draft: d, ops } = await readOps(draftId, worldId);
  const rows = [];
  const state = previewState();
  let create = 0, modify = 0, del = 0;
  for (const op of ops) {
    const p = PREVIEWERS[op.tool];
    if (!p) { rows.push({ seq: op.seq, tool: op.tool, before: '—', after: '（无法预览）', warnings: [], kind: 'unknown' }); continue; }
    try {
      const r = await p(op.args || {}, state, op.seq);
      if (r.kind === 'create') create++; else if (r.kind === 'modify') modify++; else if (r.kind === 'delete') del++;
      rows.push({ seq: op.seq, tool: op.tool, ...r });
    } catch (e) {
      rows.push({ seq: op.seq, tool: op.tool, before: '—', after: '预览失败：' + e.message, warnings: [e.message], kind: 'unknown' });
    }
  }
  return { draft: d, rows, summary: { create, modify, del } };
}

module.exports = { DRAFT_TTL_MS, MAX_OPS, begin, getActiveDraft, appendOp, readOps, publish, rollback, previewOps, expireStale };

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

const { query } = require('../database/db');
const { getWorldId } = require('../worldai/config');
const audit = require('./auditService');
const broadcast = require('./realtimeBroadcast');

const DRAFT_TTL_MS = 30 * 60 * 1000;
const MAX_OPS = 200;

/** 可写工具 → 执行器 + 反向操作（undo）构造器。args 存 op.args，undo 存逆向信息。 */
const EXECUTORS = {
  object_place: {
    async run(args, ctx) {
      const wl = require('./writeLayer');
      return wl.placeObject(Object.assign({}, args, { createdBy: ctx.tokenPrefix }));
    },
    async undo(op, ctx) {
      const wl = require('./writeLayer');
      await wl.deleteObject({ objectId: op.undo.id });
    },
    buildUndo(result) { return { id: result.id }; },
  },
  object_describe: {
    async run(args, ctx) {
      const wl = require('./writeLayer');
      const objectId = args.objectId != null ? args.objectId : args.id;
      const prev = await wl.getObject(objectId);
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
      const wl = require('./writeLayer');
      const full = await wl.getObject(args.objectId != null ? args.objectId : args.id);
      await wl.deleteObject({ objectId: args.objectId != null ? args.objectId : args.id });
      return { id: String(args.objectId != null ? args.objectId : args.id), snapshot: full };
    },
    async undo(op, ctx) {
      const wl = require('./writeLayer');
      const s = op.undo.snapshot;
      // 反向 = 按快照重建（回滚只恢复这几种关键字段，够用）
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
    buildUndo(result) { return { id: result.id, snapshot: result.snapshot }; },
  },
  model_describe: {
    async run(args, ctx) {
      const wl = require('./writeLayer');
      const modelId = args.modelId != null ? args.modelId : args.id;
      // T2：先读 prev（模型当前描述），回滚恢复前值而非置空
      const pr = await query('SELECT description FROM uploaded_models WHERE id = $1::int LIMIT 1', [modelId]);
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
    async run(args, ctx) { const wl = require('./writeTransform'); return wl.moveObject(args); },
    async undo(op, ctx) {
      const wl = require('./writeTransform');
      await wl.moveObject({ objectId: op.undo.id, x: op.undo.x, y: op.undo.y, z: op.undo.z, snap: 'none' });
    },
    buildUndo(result) { return { id: result.id, x: result.prev.x, y: result.prev.y, z: result.prev.z }; },
  },
  object_rotate: {
    async run(args, ctx) { const wl = require('./writeTransform'); return wl.rotateObject(args); },
    async undo(op, ctx) { const wl = require('./writeTransform'); await wl.rotateObject({ objectId: op.undo.id, rotation_y: op.undo.prev }); },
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
async function getActiveDraft(draftId, worldId) {
  const wid = worldId || await getWorldId();
  const r = await query(
    'SELECT * FROM mcp_build_drafts WHERE id = $1 AND world_id = $2 LIMIT 1',
    [draftId, wid]
  );
  if (!r.rows.length) {
    const err = new Error('DRAFT_NOT_FOUND：草稿不存在');
    err.code = 'DRAFT_NOT_FOUND';
    throw err;
  }
  const d = r.rows[0];
  if (d.status === 'open' && new Date(d.expires_at).getTime() < Date.now()) {
    await query("UPDATE mcp_build_drafts SET status='expired', updated_at=NOW() WHERE id=$1", [d.id]);
    d.status = 'expired';
  }
  return d;
}

/** 追加一个 op 到 draft journal（requestId 幂等：重复返回已有 op，不重跑）。 */
async function appendOp({ draftId, worldId, tool, requestId, args }, ctx) {
  const d = await getActiveDraft(draftId, worldId);
  if (d.status !== 'open') {
    const err = new Error('DRAFT_CLOSED：草稿已发布/已回滚/已过期，不能再追加');
    err.code = 'DRAFT_CLOSED';
    throw err;
  }
  if (!EXECUTORS[tool]) {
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
    if (dup.rows.length) return { op: dup.rows[0], duplicate: true, draft: d };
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
  return { op: r.rows[0], duplicate: false, draft: d };
}

/** 回读本 draft 改了什么（给 draft_status 用） */
async function readOps(draftId, worldId) {
  const d = await getActiveDraft(draftId, worldId);
  const r = await query(
    'SELECT id, seq, tool, request_id, args FROM mcp_build_draft_ops WHERE draft_id = $1 ORDER BY seq ASC',
    [draftId]
  );
  return { draft: d, ops: r.rows };
}

/**
 * 补偿式原子发布：按 seq 依次执行 op，每个 op 执行时立刻写 undo；任一 op 失败则对已执行的 op
 * 反向 undo（尽力恢复）后整体报 PUBLISH_FAILED。非数据库单事务——进程中途崩溃会留半发布状态，
 * 但 journal 里已写 undo，可事后用 draft_rollback 修复（真事务 BEGIN/COMMIT 列为 P5 备选）。
 * 全部成功后广播 WORLD_OBJECTS_CHANGED。返回 { ids, rev }。
 */
async function publish({ draftId, worldId, tokenId, tokenPrefix }) {
  const d = await getActiveDraft(draftId, worldId);
  if (d.status !== 'open') {
    const err = new Error('DRAFT_CLOSED：草稿已发布/已回滚/已过期');
    err.code = 'DRAFT_CLOSED';
    throw err;
  }
  const opsR = await query(
    'SELECT * FROM mcp_build_draft_ops WHERE draft_id = $1 ORDER BY seq ASC',
    [draftId]
  );
  if (!opsR.rows.length) {
    const err = new Error('DRAFT_EMPTY：草稿里没有任何操作');
    err.code = 'DRAFT_EMPTY';
    throw err;
  }
  return _publishExecute(d, opsR.rows, { tokenId, tokenPrefix });
}

async function _publishExecute(d, ops, ctx) {
  const results = [];
  const affectedIds = [];
  const failed = [];
  for (const op of ops) {
    const exec = EXECUTORS[op.tool];
    if (!exec) { failed.push({ seq: op.seq, tool: op.tool, error: '未知工具' }); continue; }
    try {
      const args = op.args || {};
      const result = await exec.run(args, ctx);
      const undo = exec.buildUndo(result);
      await query('UPDATE mcp_build_draft_ops SET undo = $1 WHERE id = $2', [JSON.stringify(undo), op.id]);
      results.push({ seq: op.seq, tool: op.tool, ok: true });
      if (result && result.id) affectedIds.push(result.id);
    } catch (e) {
      failed.push({ seq: op.seq, tool: op.tool, error: String(e && e.message) });
    }
  }
  if (failed.length) {
    // 有失败 → 已执行部分回滚（按 journal 反向），再抛
    for (let i = results.length - 1; i >= 0; i--) {
      const op = ops[i];
      const exec = EXECUTORS[op.tool];
      try {
        const undoR = await query('SELECT undo FROM mcp_build_draft_ops WHERE id = $1', [op.id]);
        if (undoR.rows[0] && undoR.rows[0].undo) {
          await exec.undo({ undo: undoR.rows[0].undo }, ctx);
        }
      } catch (e) { /* 回滚尽力 */ }
    }
    const err = new Error('PUBLISH_FAILED：' + failed.map((f) => `#${f.seq} ${f.tool}(${f.error})`).join('; '));
    err.code = 'PUBLISH_FAILED';
    throw err;
  }
  await query(
    "UPDATE mcp_build_drafts SET status='published', published_at=NOW(), updated_at=NOW() WHERE id=$1",
    [d.id]
  );
  const rev = await broadcast.worldObjectsChanged({ action: 'publish', ids: affectedIds, worldId: d.world_id, tokenPrefix: ctx.tokenPrefix });
  await audit.record({ worldId: d.world_id, tokenId: ctx.tokenId, tokenPrefix: ctx.tokenPrefix, tool: 'draft_publish', action: 'publish', requestId: d.id, summary: { opCount: ops.length, ids: affectedIds, rev } });
  return { ok: true, published: ops.length, ids: affectedIds, rev };
}

/** 整体回滚：按 journal 反向操作（已发布），或直接作废（未发布）。 */
async function rollback({ draftId, worldId, tokenId, tokenPrefix }) {
  const d = await getActiveDraft(draftId, worldId);
  if (d.status === 'rolledback' || d.status === 'expired') {
    const err = new Error('DRAFT_CLOSED：草稿已回滚或已过期');
    err.code = 'DRAFT_CLOSED';
    throw err;
  }
  const opsR = await query(
    'SELECT * FROM mcp_build_draft_ops WHERE draft_id = $1 ORDER BY seq DESC',
    [draftId]
  );
  let undone = 0;
  if (d.status === 'published') {
    // 已发布：反向执行 journal（有 undo 才可逆）
    for (const op of opsR.rows) {
      const exec = EXECUTORS[op.tool];
      if (!exec || !op.undo) continue;
      try { await exec.undo({ undo: op.undo }, { tokenPrefix }); undone++; } catch (e) { /* 尽力 */ }
    }
  }
  await query(
    "UPDATE mcp_build_drafts SET status='rolledback', rolledback_at=NOW(), updated_at=NOW() WHERE id=$1",
    [d.id]
  );
  const affectedIds = opsR.rows.filter((o) => o.undo).map((o) => (o.undo && o.undo.id));
  const rev = await broadcast.worldObjectsChanged({ action: 'rollback', ids: affectedIds, worldId: d.world_id, tokenPrefix });
  await audit.record({ worldId: d.world_id, tokenId, tokenPrefix, tool: 'draft_rollback', action: 'rollback', requestId: d.id, summary: { undone, opCount: opsR.rows.length, rev } });
  return { ok: true, undone, rev };
}

/** 清理过期 draft（惰性；供 draft_status 或定期调用） */
async function expireStale() {
  await query("UPDATE mcp_build_drafts SET status='expired', updated_at=NOW() WHERE status='open' AND expires_at < now()");
}

// ==================== P4：发布前预览（previewOps）====================

/** 逐 op 的"before → after + warnings"纯计算（不落库、不执行）。与 EXECUTORS 平行。 */
const PREVIEWERS = {
  async object_place(a) {
    const wl = require('./writeLayer');
    const warnings = [];
    let pos = { x: Number(a.x) || 0, z: Number(a.z) || 0 };
    try {
      pos = await wl.resolvePlacementArgs(a);
      await wl.guardPlacement(pos.x, pos.z);
    } catch (e) {
      if (e && e.code === 'OBJECT_NOT_FOUND') {
        warnings.push('相对目标是本草稿新建对象（或不存在），坐标只能发布后确定');
      } else if (e && e.code) {
        warnings.push(e.code + ': ' + e.message);
      }
    }
    let y = Number(a.y);
    if (a.snap !== 'none') {
      try { y = await require('../worldai/assembly/terrainGround').groundAt(pos.x, pos.z); } catch (e) { y = 0; }
    }
    const relNote = a.relativeTo != null ? `（相对 [${a.relativeTo}] ${a.relation || 'center'} ${a.distance || '默认距'}）` : '';
    return { kind: 'create', before: '（新建）', after: `${a.model_path} @(${pos.x.toFixed(1)}, ${Number.isFinite(y) ? y.toFixed(1) : '?'}, ${pos.z.toFixed(1)})${relNote}`, warnings };
  },
  async object_describe(a) {
    const wl = require('./writeLayer');
    const id = a.objectId != null ? a.objectId : a.id;
    const o = await wl.getObject(id);
    return { kind: 'modify', before: `[${id}] 描述="${o.description || ''}"`, after: `描述="${String(a.description || '').slice(0, 40)}"`, warnings: [] };
  },
  async object_delete(a) {
    const wl = require('./writeLayer');
    const id = a.objectId != null ? a.objectId : a.id;
    let o = null;
    try { o = await wl.getObject(id); } catch (e) { /* 不存在 */ }
    const warnings = o ? [] : ['删除目标不存在（可能已被删）'];
    const before = o ? `[${id}] ${o.name || '(无名)'} @(${o.position.x}, ${o.position.z})` : `[${id}]（不存在）`;
    return { kind: 'delete', before, after: '（将删除）', warnings };
  },
  async object_move(a) {
    const wl = require('./writeLayer');
    const wt = require('./writeTransform');
    const id = a.objectId != null ? a.objectId : a.id;
    const o = await wl.getObject(id);
    const warnings = [];
    let tx = a.x != null ? Number(a.x) : o.position.x, tz = a.z != null ? Number(a.z) : o.position.z;
    if (a.relativeTo != null) { try { const p = await wl.resolvePlacementArgs(a); tx = p.x; tz = p.z; } catch (e) { warnings.push('相对目标无法解析：' + (e && e.message)); } }
    try { await wl.guardPlacement(tx, tz); } catch (e) { if (e && e.code) warnings.push(e.code + ': ' + e.message); }
    return { kind: 'modify', before: `[${id}] @(${o.position.x}, ${o.position.z})`, after: `@(${tx.toFixed(1)}, ${tz.toFixed(1)})`, warnings };
  },
  async object_rotate(a) {
    const wl = require('./writeLayer');
    const id = a.objectId != null ? a.objectId : a.id;
    const o = await wl.getObject(id);
    return { kind: 'modify', before: `[${id}] rotation_y=${o.rotation.y}`, after: `rotation_y=${a.rotation_y}`, warnings: [] };
  },
  async object_scale(a) {
    const wl = require('./writeLayer');
    const id = a.objectId != null ? a.objectId : a.id;
    const o = await wl.getObject(id);
    const s = a.uniform != null ? `uniform=${a.uniform}` : `(${a.scale_x != null ? a.scale_x : o.scale.x}, ${a.scale_y != null ? a.scale_y : o.scale.y}, ${a.scale_z != null ? a.scale_z : o.scale.z})`;
    return { kind: 'modify', before: `[${id}] scale=(${o.scale.x}, ${o.scale.y}, ${o.scale.z})`, after: `scale=${s}`, warnings: [] };
  },
  async object_update(a) {
    const wl = require('./writeLayer');
    const id = a.objectId != null ? a.objectId : a.id;
    const o = await wl.getObject(id);
    return { kind: 'modify', before: `[${id}] ${JSON.stringify({ has_collision: o.has_collision, visible: o.visible })}`, after: `flags=${JSON.stringify(a)}`, warnings: [] };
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

/** 发布前预览：读 journal，逐 op 产出 before/after/warnings，不执行不落库。 */
async function previewOps(draftId, worldId) {
  const { draft: d, ops } = await readOps(draftId, worldId);
  const rows = [];
  let create = 0, modify = 0, del = 0;
  for (const op of ops) {
    const p = PREVIEWERS[op.tool];
    if (!p) { rows.push({ seq: op.seq, tool: op.tool, before: '—', after: '（无法预览）', warnings: [], kind: 'unknown' }); continue; }
    try {
      const r = await p(op.args || {});
      if (r.kind === 'create') create++; else if (r.kind === 'modify') modify++; else if (r.kind === 'delete') del++;
      rows.push({ seq: op.seq, tool: op.tool, ...r });
    } catch (e) {
      rows.push({ seq: op.seq, tool: op.tool, before: '—', after: '预览失败：' + (e && e.message), warnings: [], kind: 'unknown' });
    }
  }
  return { draft: d, rows, summary: { create, modify, del } };
}

module.exports = { DRAFT_TTL_MS, MAX_OPS, begin, getActiveDraft, appendOp, readOps, publish, rollback, previewOps, expireStale };

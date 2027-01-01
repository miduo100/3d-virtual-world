/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * writeLayer.js — builder 专用写层（2026-12-16）
 *
 * 只直调 DAO/service，不调 admin 路由、不走 worldWriteGuard。
 * 提供两类：读（world_info/object_list/object_get/asset_search_local/describe_missing）
 * 与写执行（placeObject/describeObject/deleteObject/describeModel，供 draftService 在 publish 时调用）。
 *
 * 贴地：复用 terrainGround.groundAt（服务端与客户端同一份地形公式，不另抄）。
 */
'use strict';

const { query } = require('./draftDb');
const { getWorldId } = require('../worldai/config');
const terrainGround = require('../worldai/assembly/terrainGround');

/** 世界硬边界（米）：与 world_ground_config 默认 2000×2000、中心原点对齐。超界一律拒绝。 */
const WORLD_HALF_EXTENT = 1000;
/** 出生点保护半径（米）：落点距出生点小于此值则拒绝（避免把建筑盖在出生台上）。 */
const SPAWN_PROTECT_RADIUS = 5;
/** 默认返回附近对象半径（米） */
const NEARBY_RADIUS = 10;

// MCP 对外统一用度；world_objects 与 Three.js 的 Euler 分量均为弧度。
function degrees(rad) { return Number(rad) * 180 / Math.PI; }
function radians(deg) {
  const angle = Number(deg) * (Math.PI / 180);
  if (!Number.isFinite(angle)) throw Object.assign(new Error('旋转角度必须是有限数值'), { code: 'ARG_INVALID' });
  return angle;
}

function footprintRadius(unitRadius, sx = 1, sz = 1) {
  return (Number(unitRadius) > 0 ? Number(unitRadius) : 1) * Math.max(Math.abs(Number(sx)) || 1, Math.abs(Number(sz)) || 1);
}

// ==================== 读 ====================

/** 世界概况：名/ID/边界/在线人数/启用的资产源 */
async function worldInfo() {
  const worldId = await getWorldId();
  const nameR = await query(
    "SELECT config_value FROM system_config WHERE config_key = 'world_name' LIMIT 1"
  );
  const name = (nameR.rows[0] && nameR.rows[0].config_value) || process.env.WORLD_NAME || '创世世界';
  let online = { total: 0, guest: 0, user: 0 };
  try {
    const ws = require('../websocket/wsServer');
    if (typeof ws.getOnlineStats === 'function') online = ws.getOnlineStats();
  } catch (e) { /* ws 未初始化 */ }
  const sources = await assetSources();
  return {
    worldId,
    name,
    bounds: { xMin: -WORLD_HALF_EXTENT, xMax: WORLD_HALF_EXTENT, zMin: -WORLD_HALF_EXTENT, zMax: WORLD_HALF_EXTENT },
    online,
    asset_sources: sources,
  };
}

/** 启用的资产源列表（默认 local 开、polyfork 关）。读 system_config 的 mcp_build_asset_sources。 */
async function assetSources() {
  const def = [{ id: 'local', enabled: true }];
  try {
    const r = await query(
      "SELECT config_value FROM system_config WHERE config_key = 'mcp_build_asset_sources' LIMIT 1"
    );
    if (!r.rows.length || !r.rows[0].config_value) return def;
    const arr = JSON.parse(r.rows[0].config_value);
    if (!Array.isArray(arr) || !arr.length) return def;
    return arr;
  } catch (e) {
    return def;
  }
}

/** 资产源是否启用 */
async function isSourceEnabled(id) {
  const sources = await assetSources();
  const hit = sources.find((s) => s.id === id);
  return !!(hit && hit.enabled);
}

/** 精简 DTO：id/type/name/model_path/pos/rot/scale/has_desc，绝不回 threejs_code 等大字段 */
function dto(row) {
  return {
    id: String(row.id),
    type: row.type,
    name: row.name || null,
    model_path: row.model_path || null,
    position: { x: Number(row.position_x), y: Number(row.position_y), z: Number(row.position_z) },
    rotation: { x: degrees(row.rotation_x), y: degrees(row.rotation_y), z: degrees(row.rotation_z) },
    scale: { x: Number(row.scale_x), y: Number(row.scale_y), z: Number(row.scale_z) },
    has_desc: !!(row.agent_description && String(row.agent_description).trim()),
  };
}

/** 对象列表（分页 + 类型/区域过滤 + 排序） */
async function listObjects({ limit = 20, offset = 0, type, region, x, z, radius } = {}) {
  const lim = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
  const off = Math.max(parseInt(offset, 10) || 0, 0);
  const conds = [];
  const params = [];
  let i = 1;
  if (type) { params.push(type); conds.push(`type = $${i++}`); }
  if (region) { params.push(region); conds.push(`region_id = $${i++}`); }
  if (x != null || z != null || radius != null) {
    if ([x, z, radius].some(v => v == null || !Number.isFinite(Number(v))) || Number(radius) <= 0) {
      throw Object.assign(new Error('半径筛选需要 x、z 和正数 radius'), { code: 'POSITION_INVALID' });
    }
    params.push(Number(x), Number(z), Number(radius));
    conds.push(`(position_x - $${i})^2 + (position_z - $${i + 1})^2 <= $${i + 2}::float8^2`);
    i += 3;
  }
  const where = conds.length ? 'WHERE ' + conds.join(' AND ') : '';
  params.push(lim, off);
  const r = await query(
    `SELECT id, type, name, model_path, position_x, position_y, position_z,
            rotation_x, rotation_y, rotation_z, scale_x, scale_y, scale_z, agent_description
       FROM world_objects ${where}
      ORDER BY id ASC
      LIMIT $${i++} OFFSET $${i}`,
    params
  );
  const totalR = await query(
    `SELECT count(*)::int AS n FROM world_objects ${where}`,
    params.slice(0, -2)
  );
  return { total: totalR.rows[0].n, offset: off, limit: lim, objects: r.rows.map(dto) };
}

/** 单对象全字段（含描述、半径、锚点、归属；threejs_code 只回长度） */
async function getObject(id, lock = false) {
  const r = await query(
    `SELECT o.*, b.unit_radius
       FROM world_objects o
       LEFT JOIN model_bounds b ON b.path = o.model_path
      WHERE o.id = $1::int LIMIT 1` + (lock ? ' FOR UPDATE OF o' : ''),
    [id]
  );
  if (!r.rows.length) {
    const err = new Error('OBJECT_NOT_FOUND：找不到该对象');
    err.code = 'OBJECT_NOT_FOUND';
    throw err;
  }
  const row = r.rows[0];
  const d = dto(row);
  d.description = row.agent_description || null;
  d.unit_radius = row.unit_radius != null ? Number(row.unit_radius) : null;
  d.is_locked = !!row.is_locked;
  d.cast_shadow = !!row.cast_shadow;
  d.receive_shadow = !!row.receive_shadow;
  d.has_collision = !!row.has_collision;
  d.visible = row.visible !== false;
  d.origin = row.origin || 'human';
  d.created_by = row.created_by || null;
  d.threejs_code_len = row.threejs_code ? String(row.threejs_code).length : 0;
  return d;
}

/** 本地资产检索：uploaded_models 的 display_name/file_name/description/category/tags */
async function searchLocalAssets({ q, cls, limit = 20 } = {}) {
  const lim = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 50);
  const conds = [];
  const params = [];
  let i = 1;
  if (q) {
    params.push(`%${String(q).slice(0, 80)}%`);
    conds.push(`(display_name ILIKE $${i} OR file_name ILIKE $${i} OR description ILIKE $${i})`); i++;
  }
  if (cls) {
    params.push(String(cls).slice(0, 50));
    conds.push(`category = $${i}`); i++;
  }
  const where = conds.length ? 'WHERE ' + conds.join(' AND ') : '';
  params.push(lim);
  const r = await query(
    `SELECT id, path, file_name, display_name, description, category, tags, file_type
       FROM uploaded_models ${where}
      ORDER BY id DESC
      LIMIT $${i}`,
    params
  );
  return r.rows.map((m) => ({
    id: String(m.id),
    model_path: m.path,
    name: m.display_name || m.file_name || null,
    category: m.category,
    description: m.description || null,
    has_desc: !!(m.description && String(m.description).trim()),
    file_type: m.file_type,
  }));
}

// ==================== 写执行（publish 时由 draftService 调用）====================

/** 出生点保护 + 世界边界校验。返回 {ok} 或抛 OUT_OF_BOUNDS / SPAWN_PROTECTED */
async function guardPlacement(x, z) {
  const fx = Number(x), fz = Number(z);
  if (!Number.isFinite(fx) || !Number.isFinite(fz)) {
    const err = new Error('POSITION_INVALID：坐标必须是数值');
    err.code = 'POSITION_INVALID';
    throw err;
  }
  if (Math.abs(fx) > WORLD_HALF_EXTENT || Math.abs(fz) > WORLD_HALF_EXTENT) {
    const err = new Error(`OUT_OF_BOUNDS：坐标超出世界边界（±${WORLD_HALF_EXTENT}m）`);
    err.code = 'OUT_OF_BOUNDS';
    throw err;
  }
  try {
    const sp = await query("SELECT config_value FROM system_config WHERE config_key = 'world_spawn_point' LIMIT 1");
    if (sp.rows.length && sp.rows[0].config_value) {
      const raw = sp.rows[0].config_value;
      const p = typeof raw === 'string' ? JSON.parse(raw) : raw;
      const pos = p.position || p;
      const px = Number(pos.x), pz = Number(pos.z);
      if (Number.isFinite(px) && Number.isFinite(pz)) {
        const d = Math.hypot(fx - px, fz - pz);
        if (d < SPAWN_PROTECT_RADIUS) {
          const err = new Error(`SPAWN_PROTECTED：落点距出生点仅 ${d.toFixed(1)}m，受保护半径 ${SPAWN_PROTECT_RADIUS}m`);
          err.code = 'SPAWN_PROTECTED';
          throw err;
        }
      }
    }
  } catch (e) {
    if (!(e instanceof SyntaxError)) throw e;
  }
  return { ok: true };
}

/** 按 model_path 取 unit_radius（用于 nearby 与相对摆放） */
async function radiusOf(modelPath) {
  if (!modelPath) return 1;
  const r = await query('SELECT unit_radius FROM model_bounds WHERE path = $1 LIMIT 1', [modelPath]);
  const v = r.rows.length ? Number(r.rows[0].unit_radius) : NaN;
  return Number.isFinite(v) && v > 0 ? v : 1;
}

/** 解析摆放坐标（绝对 或 相对 relativeTo+relation+distance）。preview 与真实执行共用同一份公式。
 *  返回 {x, z}；relativeTo 指向的对象不存在时抛 OBJECT_NOT_FOUND（供 preview 识别"相对目标未落地"）。 */
async function resolvePlacementArgs(a, lookup = getObject, fallbackDistance) {
  let x = Number(a.x), z = Number(a.z);
  if (a.relativeTo != null) {
    const rel = await lookup(a.relativeTo);
    const d = a.distance != null ? Number(a.distance) : fallbackDistance != null ? fallbackDistance :
      footprintRadius(rel.unit_radius, rel.scale.x, rel.scale.z) +
      footprintRadius(await radiusOf(a.model_path), a.scale_x, a.scale_z);
    const ry = (rel.rotation && rel.rotation.y) || 0;
    const rad = radians(ry);
    // three.js 局部 -Z 为「前方」：front=(-sin ry, -cos ry)
    const dirs = {
      center: { x: 0, z: 0 },
      front: { x: -Math.sin(rad), z: -Math.cos(rad) },
      back: { x: Math.sin(rad), z: Math.cos(rad) },
      right: { x: Math.cos(rad), z: -Math.sin(rad) },
      left: { x: -Math.cos(rad), z: Math.sin(rad) },
    };
    const relation = a.relation || 'center';
    if (!Object.prototype.hasOwnProperty.call(dirs, relation) || !Number.isFinite(d) || d < 0) {
      throw Object.assign(new Error('相对方向需为 center/front/back/left/right，距离需为非负数'), { code: 'ARG_INVALID' });
    }
    const dir = dirs[relation];
    x = rel.position.x + dir.x * d;
    z = rel.position.z + dir.z * d;
  }
  return { x, z };
}

/** 放一个对象（真正落库）。返回 { id, nearby }。 */
async function placeObject(args, groundAt = terrainGround.groundAt) {
  const a = args || {};
  const modelPath = String(a.model_path || '').trim();
  if (!modelPath) {
    const err = new Error('ARG_MISSING：model_path 必填（先用 asset_search 找一个资产）');
    err.code = 'ARG_MISSING';
    throw err;
  }
  const { x, z } = await resolvePlacementArgs(a);
  await guardPlacement(x, z);

  let y = Number(a.y);
  if (a.snap !== 'none') {
    // 默认贴地：AI 不给 y 时服务端算（历史坑：y 必须服务端权威，不抄客户端公式）
    y = (await groundAt(x, z)) ?? 0;
  } else if (!Number.isFinite(y)) {
    y = 0;
  }

  const name = String(a.name || '').slice(0, 255);
  const scaleX = Number(a.scale_x) || 1, scaleY = Number(a.scale_y) || 1, scaleZ = Number(a.scale_z) || 1;
  const rotY = radians(a.rotation_y ?? 0);
  if (![scaleX, scaleY, scaleZ].every(Number.isFinite)) {
    throw Object.assign(new Error('缩放必须是有限数值'), { code: 'ARG_INVALID' });
  }
  const desc = String(a.description || '').slice(0, 500) || null;

  const r = await query(
    `INSERT INTO world_objects
       (type, name, model_path, model_type, position_x, position_y, position_z,
        rotation_x, rotation_y, rotation_z, scale_x, scale_y, scale_z,
        world_id, has_collision, agent_description, origin, created_by, created_at, updated_at)
     VALUES ('uploaded_model', $1, $2, $3, $4, $5, $6, 0, $7, 0, $8, $9, $10,
             1, $11, $12, 'ai', $13, NOW(), NOW())
     RETURNING id`,
    [name || null, modelPath, 'glb', x, y, z, rotY, scaleX, scaleY, scaleZ,
      a.has_collision === true, desc, String(a.createdBy || 'builder')]
  );
  const id = r.rows[0].id;
  const newRadius = footprintRadius(await radiusOf(modelPath), scaleX, scaleZ);
  const nearby = await nearbyOf(x, z, NEARBY_RADIUS, String(id), newRadius);
  return { id: String(id), position: { x, y, z }, nearby };
}

/** 写实例级 agent_description（≤500 字）。返回 { id, description }。 */
async function describeObject(args) {
  const a = args || {};
  const id = a.objectId != null ? a.objectId : a.id;
  const desc = String(a.description || '').slice(0, 500);
  if (id == null) {
    const err = new Error('ARG_MISSING：objectId 必填');
    err.code = 'ARG_MISSING';
    throw err;
  }
  const r = await query(
    'UPDATE world_objects SET agent_description = $1, updated_at = NOW() WHERE id = $2::int RETURNING id',
    [desc || null, id]
  );
  if (!r.rows.length) {
    const err = new Error('OBJECT_NOT_FOUND：找不到该对象');
    err.code = 'OBJECT_NOT_FOUND';
    throw err;
  }
  return { id: String(id), description: desc };
}

/** 删对象（draft publish 时真正删除）。返回 { id }。 */
async function deleteObject(args) {
  const a = args || {};
  const id = a.objectId != null ? a.objectId : a.id;
  if (id == null) {
    const err = new Error('ARG_MISSING：objectId 必填');
    err.code = 'ARG_MISSING';
    throw err;
  }
  // 出生点是系统对象（在 system_config 里，不在本表），但仍兜底防误删
  const r = await query('DELETE FROM world_objects WHERE id = $1::int RETURNING id', [id]);
  if (!r.rows.length) {
    const err = new Error('OBJECT_NOT_FOUND：对象不存在或已删除');
    err.code = 'OBJECT_NOT_FOUND';
    throw err;
  }
  return { id: String(id) };
}

/** 写模型级 uploaded_models.description */
async function describeModel(args) {
  const a = args || {};
  const id = a.modelId != null ? a.modelId : a.id;
  const desc = String(a.description || '').slice(0, 2000);
  if (id == null) {
    const err = new Error('ARG_MISSING：modelId 必填');
    err.code = 'ARG_MISSING';
    throw err;
  }
  const r = await query(
    'UPDATE uploaded_models SET description = $1, updated_at = NOW() WHERE id = $2::int RETURNING id',
    [desc || null, id]
  );
  if (!r.rows.length) {
    const err = new Error('MODEL_NOT_FOUND：找不到该模型');
    err.code = 'MODEL_NOT_FOUND';
    throw err;
  }
  return { id: String(id), description: desc };
}

/** 扫描缺描述：实例级（world_objects.agent_description 空）与模型级（uploaded_models.description 空） */
async function describeMissing({ limit = 20 } = {}) {
  const lim = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
  const objs = await query(
    `SELECT id, type, name, model_path FROM world_objects
      WHERE (agent_description IS NULL OR trim(agent_description) = '')
      ORDER BY id ASC LIMIT $1`,
    [lim]
  );
  const models = await query(
    `SELECT id, path, display_name, file_name FROM uploaded_models
      WHERE (description IS NULL OR trim(description) = '')
      ORDER BY id ASC LIMIT $1`,
    [lim]
  );
  return {
    objects_missing: objs.rows.map((o) => ({ id: String(o.id), type: o.type, name: o.name || null })),
    models_missing: models.rows.map((m) => ({ id: String(m.id), name: m.display_name || m.file_name || null })),
  };
}

// ==================== 小工具 ====================

/** 按水平包围圆预警，优先返回冲突，避免密集区域前 20 件把冲突挤掉。 */
async function nearbyOf(x, z, radius, excludeId, newRadius, ignoredIds = []) {
  const nr = Number(newRadius) || 0;
  const r = await query(
    `SELECT o.id, o.type, o.name, o.position_x, o.position_y, o.position_z, o.rotation_y, o.agent_description,
            o.scale_x, o.scale_z, b.unit_radius
       FROM world_objects o
       LEFT JOIN model_bounds b ON b.path = o.model_path
      WHERE (o.position_x - $1)^2 + (o.position_z - $2)^2 <= $3::float8^2
        AND o.id <> $4::int
        AND NOT (o.id = ANY($5::int[]))
      ORDER BY ($6::float8 > 0 AND (o.position_x - $1)^2 + (o.position_z - $2)^2 <
        ($6 + (CASE WHEN b.unit_radius > 0 THEN b.unit_radius ELSE 1 END)
          * GREATEST(COALESCE(NULLIF(abs(o.scale_x), 0), 1), COALESCE(NULLIF(abs(o.scale_z), 0), 1)))^2) DESC,
        (o.position_x - $1)^2 + (o.position_z - $2)^2 ASC
      LIMIT 20`,
    [Number(x), Number(z), Number(radius) || NEARBY_RADIUS, Number(excludeId) || -1, ignoredIds, nr]
  );
  return r.rows.map((o) => {
    const dist = Math.hypot(o.position_x - x, o.position_z - z);
    const oRadius = footprintRadius(o.unit_radius, o.scale_x, o.scale_z);
    const conflict = nr > 0 && dist < (nr + oRadius);
    return {
      id: String(o.id),
      type: o.type,
      name: o.name || null,
      distance: Number(dist.toFixed(1)),
      direction_y: degrees(o.rotation_y),
      description: o.agent_description || null,
      ...(conflict ? { conflict: true, note: `与附近对象 [${o.id}] ${o.name || '(无名)'} 距离 ${dist.toFixed(1)}m，可能重叠（半径 ${oRadius.toFixed(1)}m）` } : {}),
    };
  });
}

module.exports = {
  WORLD_HALF_EXTENT,
  SPAWN_PROTECT_RADIUS,
  NEARBY_RADIUS,
  degrees, radians, radiusOf, footprintRadius,
  worldInfo,
  assetSources,
  isSourceEnabled,
  listObjects,
  getObject,
  searchLocalAssets,
  describeMissing,
  guardPlacement,
  placeObject,
  resolvePlacementArgs,
  describeObject,
  deleteObject,
  describeModel,
  nearbyOf,
};

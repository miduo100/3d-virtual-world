/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * writeWorld.js — builder 世界系统写层（P2/P3）（2026-12-16）
 * portal_create / npc_spawn / sky_set / terrain_set_active / terrain_list / model_generate。
 * 直调 DAO；sky/terrain 是全局配置切换（直接生效+审计），portal/npc 走 draft（可回滚）。
 */
'use strict';

const { query } = require('./draftDb');
const { portalText } = require('../services/portalLocalization');

// ==================== 传送门（P2，走 draft）====================

/** 创建单向传送门。返回 { id, name }。 */
async function portalCreate(args) {
  const a = args || {};
  const name = String(a.name || '').trim().slice(0, 100);
  if (!name) { const e = new Error('ARG_MISSING：name 必填'); e.code = 'ARG_MISSING'; throw e; }
  const x = Number(a.x), z = Number(a.z);
  if (!Number.isFinite(x) || !Number.isFinite(z)) { const e = new Error('ARG_MISSING：x/z 必填（门的世界坐标）'); e.code = 'ARG_MISSING'; throw e; }
  await require('./writeLayer').guardPlacement(x, z);
  let targetPosition = null;
  if (a.target_x != null && a.target_z != null) {
    targetPosition = { x: Number(a.target_x), y: Number(a.target_y) || 0, z: Number(a.target_z) };
  }
  const targetWorldUrl = a.target_world_url ? String(a.target_world_url).slice(0, 255) : null;
  const description = String(a.description || '').slice(0, 500) || null;
  const { source_locale } = portalText({ name, description, source_locale: a.source_locale });
  const { translations } = portalText({ name, description, source_locale, translations: {
    [source_locale === 'zh-CN' ? 'en-US' : 'zh-CN']: {
      name: a.translated_name, description: a.translated_description, locked: true
    }
  } });
  const r = await query(
    `INSERT INTO portals (name, description, source_position, target_position, target_world_url, portal_type,
                          is_bidirectional, is_active, cooldown_seconds, required_level, target_world_name, created_by, created_at, updated_at,
                          source_locale, translations)
     VALUES ($1, $2, $3, $4, $5, 'local', false, true, $6, 1, $7, NULL, NOW(), NOW(), $8, $9) RETURNING id`,
    [name, description, JSON.stringify({ x, y: Number(a.y) || 0, z }),
      targetPosition ? JSON.stringify(targetPosition) : null, targetWorldUrl,
      Math.max(0, parseInt(a.cooldown_seconds, 10) || 0), String(a.target_world_name || '').slice(0, 100) || null,
      source_locale, translations]
  );
  return { id: r.rows[0].id, name };
}

/** 删传送门（draft rollback 用） */
async function portalDelete(args) {
  const a = args || {};
  const id = a.portalId != null ? a.portalId : a.id;
  if (id == null) { const e = new Error('ARG_MISSING：portalId 必填'); e.code = 'ARG_MISSING'; throw e; }
  const r = await query('DELETE FROM portals WHERE id = $1 RETURNING id', [id]);
  if (!r.rows.length) { const e = new Error('PORTAL_NOT_FOUND：找不到该传送门'); e.code = 'PORTAL_NOT_FOUND'; throw e; }
  return { id: String(id) };
}

// ==================== NPC（P2，走 draft）====================

/** 生成一个 NPC。返回 { id, name }。 */
async function npcSpawn(args) {
  const a = args || {};
  const name = String(a.name || '').trim().slice(0, 100);
  if (!name) { const e = new Error('ARG_MISSING：name 必填'); e.code = 'ARG_MISSING'; throw e; }
  const x = Number(a.x), z = Number(a.z);
  if (!Number.isFinite(x) || !Number.isFinite(z)) { const e = new Error('ARG_MISSING：x/z 必填（NPC 位置）'); e.code = 'ARG_MISSING'; throw e; }
  await require('./writeLayer').guardPlacement(x, z);
  const y = Number(a.y) || 0;
  const modelUrl = a.model_url ? String(a.model_url).slice(0, 500) : null;
  const r = await query(
    `INSERT INTO npcs (name, description, model_url, model_type, avatar_emoji, position, rotation, scale,
                       ai_provider, ai_model, system_prompt, is_active, created_at, updated_at)
     VALUES ($1, $2, $3, 'glb', $4, $5, $6, 1, $7, $8, $9, true, NOW(), NOW()) RETURNING id`,
    [name, String(a.description || '').slice(0, 500) || null, modelUrl,
      String(a.avatar_emoji || '🧑').slice(0, 10),
      JSON.stringify({ x, y, z }), JSON.stringify({ x: 0, y: Number(a.rotation_y) || 0, z: 0 }),
      String(a.ai_provider || 'qwen').slice(0, 50), String(a.ai_model || '').slice(0, 100) || null,
      String(a.system_prompt || '').slice(0, 2000) || null]
  );
  return { id: r.rows[0].id, name };
}

/** 删 NPC（draft rollback 用） */
async function npcDelete(args) {
  const a = args || {};
  const id = a.npcId != null ? a.npcId : a.id;
  if (id == null) { const e = new Error('ARG_MISSING：npcId 必填'); e.code = 'ARG_MISSING'; throw e; }
  const r = await query('DELETE FROM npcs WHERE id = $1 RETURNING id', [id]);
  if (!r.rows.length) { const e = new Error('NPC_NOT_FOUND：找不到该 NPC'); e.code = 'NPC_NOT_FOUND'; throw e; }
  return { id: String(id) };
}

// ==================== 天空（P1 末，全局配置切换，直接生效）====================

const { isProceduralId } = require('../routes/sky');

/** 校验天空 id 合法：'default' / 'proc:xxx' / world_sky_presets.id */
async function normalizeSkyId(input) {
  if (input === undefined || input === null || input === '' || input === 'default') return { ok: true, id: 'default' };
  const raw = String(input);
  if (raw.indexOf('proc:') === 0) return isProceduralId(raw) ? { ok: true, id: raw } : { ok: false, error: '无效的天空预设' };
  const num = parseInt(raw, 10);
  if (!Number.isInteger(num)) return { ok: false, error: '无效的天空 ID' };
  const r = await query('SELECT id FROM world_sky_presets WHERE id = $1', [num]);
  if (!r.rows.length) return { ok: false, error: '选中的天空不存在' };
  return { ok: true, id: num };
}

/** 切天空：改 game_config.world_weather.sky_id + 广播 WEATHER_CHANGE。返回 { sky_id }。 */
async function skySet(args) {
  const a = args || {};
  const norm = await normalizeSkyId(a.sky_id);
  if (!norm.ok) { const e = new Error(norm.error); e.code = 'SKY_INVALID'; throw e; }
  const prev = await query("SELECT config_value FROM game_config WHERE config_key = 'world_weather'");
  let cfg = { type: 'clear', intensity: 50, wind: 20, auto_cycle: false, sky_id: 'default', sky_link: false, sky_map: {} };
  if (prev.rows.length && prev.rows[0].config_value) {
    try { cfg = Object.assign(cfg, JSON.parse(prev.rows[0].config_value)); } catch (e) { /* 保持默认 */ }
  }
  cfg.sky_id = norm.id;
  cfg.updated_at = new Date().toISOString();
  await query(
    `INSERT INTO game_config (config_key, config_value, updated_at) VALUES ('world_weather', $1, NOW())
     ON CONFLICT (config_key) DO UPDATE SET config_value = $1, updated_at = NOW()`,
    [JSON.stringify(cfg)]
  );
  try {
    const { broadcastToAll } = require('../websocket/wsServer');
    broadcastToAll({ type: 'WEATHER_CHANGE', payload: cfg });
  } catch (e) { /* 无 WS 连接属常态 */ }
  return { sky_id: norm.id };
}

// ==================== 地形（P2，配置切换）====================

/** 地形列表 */
async function terrainList() {
  const r = await query('SELECT id, name, note, is_builtin, is_active, width, depth, base_y FROM terrains ORDER BY id ASC');
  return r.rows;
}

/** 激活某地形（其余置非 active） */
async function terrainSetActive(args) {
  const a = args || {};
  const id = parseInt(a.id, 10);
  if (!Number.isInteger(id)) { const e = new Error('ARG_MISSING：id 必填（地形 id）'); e.code = 'ARG_MISSING'; throw e; }
  const chk = await query('SELECT id FROM terrains WHERE id = $1', [id]);
  if (!chk.rows.length) { const e = new Error('TERRAIN_NOT_FOUND：找不到该地形'); e.code = 'TERRAIN_NOT_FOUND'; throw e; }
  await query('UPDATE terrains SET is_active = (id = $1), updated_at = NOW()', [id]);
  require('../worldai/assembly/terrainGround').invalidate();
  return { id, active: true };
}

module.exports = { portalCreate, portalDelete, npcSpawn, npcDelete, skySet, normalizeSkyId, terrainList, terrainSetActive };

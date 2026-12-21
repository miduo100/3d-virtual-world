/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 */
/**
 * sceneStore.js — AI 作品接入：场景（scene_apps）存储层
 *
 * 「一套部署内可上传多个作品场景，同一时间只有一个首页运行项」：
 *   - 场景记录在 scene_apps（slug 唯一）
 *   - 当前首页运行项存 world_config 的 key='active_scene'：
 *       'genesis' = 原来的 3D 创世主世界（默认，什么都不配就是这个）
 *       其它值    = 某个 scene 的 slug（首页 / 打开该作品外壳页）
 */
const crypto = require('crypto');
const { query } = require('../database/db');

const ACTIVE_KEY = 'active_scene';
const DEFAULT_ACTIVE = 'genesis';
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,30}$/;
const RESERVED_SLUGS = new Set([
  'genesis', 'world', 'admin', 'api', 'play', 'scenes', 'sdk', 'js', 'css', 'assets',
  'index.html', 'admin.html', 'admin_login', 'login', 'favicon.ico',
]);
const AUTH_MODES = ['required', 'guestAllowed', 'none'];

let _activeCache = { value: DEFAULT_ACTIVE, at: 0 };
const ACTIVE_CACHE_TTL_MS = 3000;

function isValidSlug(slug) {
  return typeof slug === 'string' && SLUG_RE.test(slug) && !RESERVED_SLUGS.has(slug);
}

function genAppId() {
  return 'scn_' + crypto.randomBytes(4).toString('hex');
}

function rowToScene(row) {
  if (!row) return null;
  return {
    appId: row.app_id,
    slug: row.slug,
    name: row.name,
    authMode: row.auth_mode,
    enabled: row.enabled === true,
    entry: row.entry || 'index.html',
    meta: row.meta || {},
    manifest: row.manifest || null,
    health: row.health || null,
    status: row.status || 'draft',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function listScenes() {
  const r = await query('SELECT * FROM scene_apps ORDER BY created_at DESC');
  return r.rows.map(rowToScene);
}

async function getSceneBySlug(slug) {
  const r = await query('SELECT * FROM scene_apps WHERE slug = $1', [slug]);
  return rowToScene(r.rows[0]);
}

async function getSceneByAppId(appId) {
  const r = await query('SELECT * FROM scene_apps WHERE app_id = $1', [appId]);
  return rowToScene(r.rows[0]);
}

async function insertScene({ slug, name, authMode = 'guestAllowed', entry = 'index.html', meta = {}, manifest = null }) {
  const appId = genAppId();
  const r = await query(
    `INSERT INTO scene_apps (app_id, slug, name, auth_mode, entry, meta, manifest)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
    [appId, slug, name, authMode, entry, JSON.stringify(meta || {}), manifest ? JSON.stringify(manifest) : null]
  );
  return rowToScene(r.rows[0]);
}

async function updateScene(slug, patch = {}) {
  const sets = [];
  const vals = [];
  let i = 1;
  if (typeof patch.name === 'string' && patch.name.trim()) {
    sets.push(`name = $${i++}`); vals.push(patch.name.trim().slice(0, 100));
  }
  if (typeof patch.authMode === 'string' && AUTH_MODES.includes(patch.authMode)) {
    sets.push(`auth_mode = $${i++}`); vals.push(patch.authMode);
  }
  if (typeof patch.enabled === 'boolean') {
    sets.push(`enabled = $${i++}`); vals.push(patch.enabled);
  }
  if (typeof patch.entry === 'string' && patch.entry.trim()) {
    sets.push(`entry = $${i++}`); vals.push(patch.entry.trim());
  }
  if (patch.meta && typeof patch.meta === 'object') {
    sets.push(`meta = $${i++}`); vals.push(JSON.stringify(patch.meta));
  }
  if (patch.manifest !== undefined) {
    sets.push(`manifest = $${i++}`); vals.push(patch.manifest ? JSON.stringify(patch.manifest) : null);
  }
  if (typeof patch.status === 'string' && ['draft', 'published', 'offline'].includes(patch.status)) {
    sets.push(`status = $${i++}`); vals.push(patch.status);
  }
  if (!sets.length) return getSceneBySlug(slug);
  vals.push(slug);
  const r = await query(
    `UPDATE scene_apps SET ${sets.join(', ')}, updated_at = NOW() WHERE slug = $${i} RETURNING *`,
    vals
  );
  return rowToScene(r.rows[0]);
}

async function deleteScene(slug) {
  const r = await query('DELETE FROM scene_apps WHERE slug = $1 RETURNING app_id, slug', [slug]);
  if (!r.rows.length) return null;
  const appId = r.rows[0].app_id;
  try {
    await query('DELETE FROM scene_saves WHERE app_id = $1', [appId]);
    await query('DELETE FROM scene_scores WHERE app_id = $1', [appId]);
    await query('DELETE FROM scene_shared WHERE app_id = $1', [appId]);
  } catch (e) {
    console.warn('[sceneStore] 清理场景数据失败（不影响删除场景本身）:', e.message);
  }
  return r.rows[0];
}

// ==================== 首页运行项（active_scene） ====================

async function readActiveFromDb() {
  try {
    const r = await query('SELECT value FROM world_config WHERE key = $1', [ACTIVE_KEY]);
    const v = r.rows[0] && r.rows[0].value ? String(r.rows[0].value).trim() : '';
    return v || DEFAULT_ACTIVE;
  } catch (e) {
    return DEFAULT_ACTIVE;
  }
}

/** 当前首页运行项：'genesis' 或某个 scene slug（带 3 秒缓存） */
async function getActiveScene() {
  const now = Date.now();
  if (now - _activeCache.at < ACTIVE_CACHE_TTL_MS) return _activeCache.value;
  const value = await readActiveFromDb();
  _activeCache = { value, at: now };
  return value;
}

function invalidateActiveCache() {
  _activeCache = { value: DEFAULT_ACTIVE, at: 0 };
}

/**
 * 设置首页运行项。
 * @param {string} value 'genesis' 或已存在的 scene slug
 * @returns {Promise<{success:boolean, active?:string, error?:string}>}
 */
async function setActiveScene(value) {
  const v = String(value || '').trim();
  if (v !== 'genesis') {
    const scene = await getSceneBySlug(v);
    if (!scene) return { success: false, error: '场景不存在' };
    if (!scene.enabled) return { success: false, error: '场景已停用，不能设为首页' };
  }
  await query(
    `INSERT INTO world_config (key, value, created_at, updated_at)
     VALUES ($1, $2, NOW(), NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [ACTIVE_KEY, v]
  );
  _activeCache = { value: v, at: Date.now() };
  return { success: true, active: v };
}

module.exports = {
  ACTIVE_KEY,
  DEFAULT_ACTIVE,
  SLUG_RE,
  RESERVED_SLUGS,
  AUTH_MODES,
  isValidSlug,
  genAppId,
  listScenes,
  getSceneBySlug,
  getSceneByAppId,
  insertScene,
  updateScene,
  deleteScene,
  getActiveScene,
  setActiveScene,
  invalidateActiveCache,
};

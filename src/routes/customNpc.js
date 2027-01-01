/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 */
const express = require('express');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pool } = require('../database/db');
const { authenticateAdminToken } = require('../middleware/adminAuth');
const { authenticateToken } = require('../middleware/auth');
const { NpcError, migrateKeys } = require('../services/customNpcModel');
const { chat, parseForm, publicNpc, rateLimit, validatePublication } = require('../services/customNpcChat');
const { uploadImage, checkImageFile } = require('../services/customNpcImage');
const router = express.Router();

// 第一条请求等待幂等迁移，数据库暂时不可用时后续请求可重试。
let ready;
async function migrate() {
  const sql = await fs.readFile(path.join(__dirname, '../../database/migrations/add_custom_npc_studio.sql'), 'utf8');
  await pool.query(sql);
  await migrateKeys(pool);
}

function route(handler) {
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      if (!ready) ready = migrate().catch(error => { ready = undefined; throw error; });
      await ready;
      res.json(await handler(req, res));
    } catch (error) {
      if (error instanceof NpcError) return res.status(error.status).json({ error: error.message });
      // 上游模型请求、配置和数据库参数均有可能包含凭证，避免输出原异常。
      console.error('[customNpc] 操作失败', req.method, req.route.path, error.code || error.name);
      res.status(500).json({ error: 'NPC 服务暂时不可用，请稍后再试' });
    }
  };
}

// 写守卫已经验过相同身份时直接复用。GET 与关闭全局守卫的环境仍然单独鉴权。
const admin = (req, res, next) => req.adminUser?.id ? next() : authenticateAdminToken(req, res, next);
const player = (req, res, next) => req.userId ? next() : authenticateToken(req, res, next);
// 100 条双语问答加相似问法可能超过全局上限，只在鉴权后的完整表单请求放宽。
const parseNpcForm = express.json({ limit: '6mb' });
const sceneFields = `id, name, tag, avatar_emoji, position, position_set, auto_ground, shape_id, appearance_type, image_url,
  detect_range, approach_range, face_player, greeting, greet_trigger, farewell, click_action, voice_enabled, chat_mode, faq, translations`;
const adminFields = `${sceneFields}, description, world_name, is_active, status, ai_provider, ai_model, created_at, updated_at,
  COALESCE(ai_key, '') <> '' AS has_key`;
const detailFields = `${adminFields}, ai_endpoint, system_prompt, fallback_reply, shape_desc, roam`;
const active = "status = 'published' AND is_active = TRUE AND position_set = TRUE";

function idParam(value) {
  // 兼容旧 SERIAL 表和现在的 UUID 表，避免非法输入触发数据库类型错误。
  if (typeof value !== 'string' && typeof value !== 'number') throw new NpcError('无效的 NPC 编号');
  const id = String(value).toLowerCase();
  if (!/^(?:\d{1,10}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/.test(id)) throw new NpcError('无效的 NPC 编号');
  return id;
}

async function getNpc(id, privateConfig = false) {
  const columns = privateConfig ? detailFields + ', ai_key, xmin::text AS revision' : detailFields;
  const { rows } = await pool.query(`SELECT ${columns} FROM custom_npcs WHERE id::text = $1`, [idParam(id)]);
  if (!rows.length) throw new NpcError('NPC 不存在', 404);
  return rows[0];
}

function saved(result) {
  if (!result.rows.length) throw new NpcError('NPC 已被修改或删除，请刷新后重试', 409);
  return { success: true, id: result.rows[0].id };
}

// 仅序列化服务端 parseForm 明确构建的字段，不使用请求提供的任意列名。
function stored(npc) {
  return { ...npc, position: JSON.stringify(npc.position), faq: JSON.stringify(npc.faq), translations: JSON.stringify(npc.translations) };
}

router.get('/', admin, route(async () => {
  const result = await pool.query(`SELECT ${adminFields} FROM custom_npcs ORDER BY created_at DESC`);
  return result.rows.map(({ faq, ...row }) => ({ ...row, quick_questions: publicNpc({ ...row, faq }).quick_questions }));
}));

router.get('/active', route(async () => {
  const result = await pool.query(`SELECT ${sceneFields} FROM custom_npcs WHERE ${active} ORDER BY created_at DESC`);
  return result.rows.map(publicNpc);
}));

router.get('/:id', admin, route(async req => {
  const npc = await getNpc(req.params.id);
  const stats = await pool.query(
    'SELECT calls, failures, tokens, metered, last_failure, failed_at FROM custom_npc_usage WHERE npc_id = $1', [npc.id]
  );
  return { ...npc, usage: stats.rows[0] || null };
}));

function recordUsage(id, tokens, failure) {
  // 统计异步写入。玩家只收到回答或兜底文本。
  pool.query(
    `INSERT INTO custom_npc_usage AS u (npc_id, calls, failures, tokens, metered, last_failure, failed_at)
     VALUES ($1, 1, $2, $3, $4, $5, CASE WHEN $5::text IS NOT NULL THEN CURRENT_TIMESTAMP END)
     ON CONFLICT (npc_id) DO UPDATE SET
       calls = u.calls + 1, failures = u.failures + EXCLUDED.failures,
       tokens = u.tokens + EXCLUDED.tokens, metered = u.metered + EXCLUDED.metered,
       last_failure = COALESCE(EXCLUDED.last_failure, u.last_failure),
       failed_at = COALESCE(EXCLUDED.failed_at, u.failed_at)`,
    [id, failure ? 1 : 0, tokens ?? 0, tokens == null ? 0 : 1, failure]
  ).catch(error => {
    if (error.code !== '23503') console.warn('[customNpc] 用量统计写入失败', error.code);
  });
}

router.post('/image', admin, route(uploadImage));

router.post('/', admin, parseNpcForm, route(async req => {
  const values = { ...stored(parseForm(req.body)), created_by: req.adminUser.id };
  await checkImageFile(values);
  const columns = Object.keys(values);
  const params = columns.map((_, i) => '$' + (i + 1));
  return saved(await pool.query(
    `INSERT INTO custom_npcs (${columns.join(", ")}) VALUES (${params.join(", ")}) RETURNING id`,
    Object.values(values)
  ));
}));

router.put('/:id/transform', require('../middleware/auth').isAdmin, require('../services/actorTransform'), route(async req => {
  const {rowCount} = await pool.query(
    'UPDATE custom_npcs SET position=position || $1::jsonb, updated_at=CURRENT_TIMESTAMP WHERE id=$2',
    [JSON.stringify(req.actorPatch), req.params.id]);
  return {success: rowCount === 1, patch:req.actorPatch};
}));

router.put('/:id', admin, parseNpcForm, route(async req => {
  const previous = await getNpc(req.params.id, true);
  const values = stored(parseForm(req.body, previous));
  await checkImageFile(values);
  const updates = Object.keys(values).map((column, i) => column + ' = $' + (i + 3));
  return saved(await pool.query(
    `UPDATE custom_npcs SET ${updates.join(", ")}, updated_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND xmin::text = $2 RETURNING id`,
    [previous.id, previous.revision, ...Object.values(values)]
  ));
}));

router.post('/:id/status', admin, route(async req => {
  const status = req.body?.status;
  if (!['published', 'disabled'].includes(status)) throw new NpcError('请选择发布或停用');
  const npc = await getNpc(req.params.id, true);
  if (status === 'published') {
    validatePublication(npc);
    await checkImageFile({ ...npc, status });
  }
  return saved(await pool.query(
    `UPDATE custom_npcs SET status = $3, is_active = $4, updated_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND xmin::text = $2 RETURNING id`,
    [npc.id, npc.revision, status, status === 'published']
  ));
}));

router.delete('/:id', admin, route(async req => {
  const result = await pool.query('DELETE FROM custom_npcs WHERE id::text = $1 RETURNING id', [idParam(req.params.id)]);
  if (!result.rows.length) throw new NpcError('NPC 不存在', 404);
  return saved(result);
}));

async function preview(req, body) {
  const actor = 'preview:' + req.adminUser.id;
  rateLimit(actor, 50);
  const previous = body?.npc?.id ? await getNpc(body.npc.id, true) : undefined;
  const npc = parseForm(body?.npc, previous, true);
  return chat({ ...npc, id: previous?.id }, body, actor, true);
}
router.post('/preview', admin, parseNpcForm, route(req => preview(req, req.body)));

// 老后台的连接测试也走相同的端点校验、限流和脱敏，未通过时不透传上游内容。
router.post('/test-api', admin, route(async req => {
  const { endpoint, api_key, model, message } = req.body || {};
  const result = await preview(req, {
    npc: { ai_endpoint: endpoint, ai_key: api_key, ai_model: model },
    message, test_connection: true
  });
  return { success: true, ...result };
}));

router.post('/:id/chat', player, route(async req => {
  if (!req.userId) throw new NpcError('请先登录', 401);
  const actor = 'player:' + req.userId;
  rateLimit(actor, 24);
  const result = await pool.query(
    `SELECT id, name, updated_at, chat_mode, faq, translations, fallback_reply, ai_model, ai_endpoint, ai_key, system_prompt,
            position, detect_range, ARRAY(SELECT c.id::text FROM characters c WHERE c.user_id = $2) AS character_ids
       FROM custom_npcs WHERE id::text = $1 AND ${active} AND click_action IN ('chat', 'chat_pet')`,
    [idParam(req.params.id), req.userId]
  );
  if (!result.rows.length) throw new NpcError('该 NPC 暂时不能对话', 404);
  const npc = result.rows[0];
  const owned = new Set(npc.character_ids);
  const selected = req.body?.character_id;
  if (!owned.size || (selected != null && !owned.has(selected))) throw new NpcError('请使用当前账号的角色', 403);

  // 按角色取最新连接。只读服务器 WS 在线表，不采用请求体中的玩家坐标。
  const live = new Map();
  for (const entry of require('../websocket/wsServer').getPlayerPositions().values()) {
    if (!entry || entry.isGuest || !owned.has(entry.characterId)) continue;
    if (selected != null && entry.characterId !== selected) continue;
    const previous = live.get(entry.characterId);
    if (!previous || entry.lastUpdate >= previous.lastUpdate) live.set(entry.characterId, entry);
  }
  if (!live.size) throw new NpcError('角色尚未连接主世界，请稍后重试', 409);

  // NPC 可能自动贴地且向前迎接，按水平距离判断，预留 1.5 米。
  const target = npc.position;
  const nearby = [...live.values()].some(({ position }) =>
    [position?.x, position?.z, target?.x, target?.z, npc.detect_range].every(Number.isFinite) &&
    Math.hypot(position.x - target.x, position.z - target.z) <= npc.detect_range + 1.5
  );
  if (!nearby) throw new NpcError('离 NPC 太远，请靠近后再对话', 409);
  return chat(npc, req.body || {}, actor, false, recordUsage);
}));

module.exports = router;

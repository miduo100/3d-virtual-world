/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 */
/**
 * routes/scene.js — AI 作品接入：/api/scene/* 场景网关
 *
 * 契约见 docs/创世作品接入规范.md §3 / §4.2；实现约定：
 *   - 公开：GET /active、GET /public/:slug、POST /auth/login|register|guest|logout
 *   - 其余全部要场景令牌（Authorization: Bearer <sceneToken>），由 authenticateSceneToken 把关
 *   - appId 一律从场景令牌取（不接受客户端传），防越权读别的场景
 *   - 返回统一 { success, ... }；错误带 code（AUTH_REQUIRED / LIMIT / RATE_LIMITED / NOT_FOUND / UNSUPPORTED）
 */
const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const router = express.Router();

const { query, pool } = require('../database/db');
const { getFederationSystem } = require('./federation');
const { findOrCreateFederatedUser } = require('../services/federationUserProvisioner');
const sceneStore = require('../services/sceneStore');
const { issueSceneToken, authenticateSceneToken, isGuestId } = require('../middleware/sceneAuth');
const {
  loginRateLimiter, registerRateLimiter,
  onLoginSuccess, onLoginFailure, onRegisterSuccess,
} = require('../middleware/loginRateLimiter');

// ==================== 限制常量（改这里就够） ====================
const MAX_SAVE_BYTES = 256 * 1024;
const MAX_SAVE_SLOTS = 20;
const MAX_BOARD_META_BYTES = 1024;
const MAX_SHARED_KEY = 64;
const MAX_SHARED_VALUE_BYTES = 4 * 1024;
const MAX_SHARED_ITEMS = 200;

const SLOT_RE = /^[a-zA-Z0-9_-]{1,32}$/;
const BOARD_RE = /^[a-zA-Z0-9_-]{1,32}$/;
const SHARED_KEY_RE = /^[a-zA-Z0-9_:.-]{1,64}$/;
const PREFIX_RE = /^[a-zA-Z0-9_:.-]{0,32}$/;
const USERNAME_RE = /^[\w\u4e00-\u9fa5\-]{2,32}$/;
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

// ==================== 小工具 ====================

function fail(res, status, code, error) {
  return res.status(status).json({ success: false, code, error });
}

function asyncRoute(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch((e) => {
    console.error('[scene] 路由异常:', req.method, req.originalUrl, e && e.message);
    if (!res.headersSent) res.status(500).json({ success: false, code: 'ERROR', error: '服务器内部错误' });
  });
}

/** 内存滑动窗口限流（单实例够用） */
const _rateMap = new Map();
function hitRate(key, windowMs) {
  const now = Date.now();
  const last = _rateMap.get(key) || 0;
  if (now - last < windowMs) return false;
  _rateMap.set(key, now);
  if (_rateMap.size > 5000) {
    for (const [k, t] of _rateMap) if (now - t > 60 * 60 * 1000) _rateMap.delete(k);
  }
  return true;
}

function guestIdOf() {
  return 'guest_' + crypto.randomBytes(8).toString('hex');
}

function guestUser(guestId) {
  const suffix = String(guestId).slice(-4);
  return { id: guestId, username: `游客${suffix}`, nickname: `游客${suffix}`, role: 'guest', guest: true };
}

function publicScene(scene) {
  const meta = scene.meta || {};
  return { appId: scene.appId, slug: scene.slug, name: scene.name, authMode: scene.authMode, enabled: scene.enabled, manifest: scene.manifest || null, requiresWebgpu: meta.webgpu === 'hard' };
}

async function displayNameOf(sceneUser) {
  if (sceneUser.guest) return guestUser(sceneUser.id).username;
  try {
    const r = await query('SELECT username FROM users WHERE id = $1', [sceneUser.id]);
    return (r.rows[0] && r.rows[0].username) || '玩家';
  } catch (e) {
    return '玩家';
  }
}

// ==================== 公开端点 ====================

/** 当前首页运行项：'genesis' 或某个 scene slug */
router.get('/active', asyncRoute(async (req, res) => {
  let active = 'genesis';
  try { active = await sceneStore.getActiveScene(); } catch (e) { /* 默认 genesis */ }
  res.json({ success: true, active });
}));

/** 场景公开配置（外壳页未登录时用） */
router.get('/public/:slug', asyncRoute(async (req, res) => {
  const slug = String(req.params.slug || '');
  if (!sceneStore.SLUG_RE.test(slug)) return fail(res, 400, 'BAD_REQUEST', 'slug 非法');
  const scene = await sceneStore.getSceneBySlug(slug);
  if (!scene) return fail(res, 404, 'NOT_FOUND', '场景不存在');
  res.json({ success: true, scene: publicScene(scene) });
}));

/** 已上传且启用的作品列表（公开：主世界「传送门管理系统」/ 作品外壳传送面板用） */
router.get('/list', asyncRoute(async (req, res) => {
  const scenes = await sceneStore.listScenes();
  res.json({
    success: true,
    scenes: scenes.filter((s) => s.enabled).map((s) => ({ slug: s.slug, name: s.name, url: '/play/' + s.slug, kind: (s.meta && s.meta.kind) || 'game' })),
  });
}));

// ==================== 账号：登录 / 注册 / 游客 / 退出 ====================

router.post('/auth/login', loginRateLimiter('user'), asyncRoute(async (req, res) => {
  const clientIp = req.ip || req.connection?.remoteAddress || 'unknown';
  const { appId, username, password } = req.body || {};
  if (!appId || !username || !password) return fail(res, 400, 'BAD_REQUEST', '缺少参数');

  const scene = await sceneStore.getSceneByAppId(String(appId));
  if (!scene || !scene.enabled) return fail(res, 404, 'NOT_FOUND', '场景不存在或已停用');

  const r = await query('SELECT * FROM users WHERE username = $1', [username]);
  if (!r.rows.length) {
    await onLoginFailure(username, clientIp, 'user', 'username_not_found');
    return fail(res, 401, 'AUTH_REQUIRED', '用户名或密码错误');
  }
  const user = r.rows[0];
  const match = await bcrypt.compare(String(password), user.password_hash || '');
  if (!match) {
    await onLoginFailure(username, clientIp, 'user', 'wrong_password');
    return fail(res, 401, 'AUTH_REQUIRED', '用户名或密码错误');
  }
  await onLoginSuccess(username, clientIp, 'user');

  // 与 /api/auth/login 一致：没有角色就补建（含外观记录）
  let charResult = await query('SELECT id FROM characters WHERE user_id = $1 LIMIT 1', [user.id]);
  if (!charResult.rows.length) {
    const characterId = uuidv4();
    await query('INSERT INTO characters (id, user_id, name) VALUES ($1, $2, $3)', [characterId, user.id, user.username]);
    await query('INSERT INTO character_appearance (character_id) VALUES ($1)', [characterId]);
    charResult = { rows: [{ id: characterId }] };
  }

  const token = issueSceneToken({ userId: user.id, appId: scene.appId });
  res.json({
    success: true,
    token,
    user: { id: user.id, username: user.username, nickname: user.username, email: user.email || null, role: user.role || 'user', guest: false },
    characterId: charResult.rows[0].id,
  });
}));

router.post('/auth/register', registerRateLimiter(), asyncRoute(async (req, res) => {
  const clientIp = req.ip || req.connection?.remoteAddress || 'unknown';
  const { appId, username, email, password, securityQuestionId, securityAnswer } = req.body || {};

  if (!appId) return fail(res, 400, 'BAD_REQUEST', '缺少场景');
  const scene = await sceneStore.getSceneByAppId(String(appId));
  if (!scene || !scene.enabled) return fail(res, 404, 'NOT_FOUND', '场景不存在或已停用');

  if (!username || !email || !password) return fail(res, 400, 'BAD_REQUEST', '请填写用户名、邮箱和密码');
  if (!USERNAME_RE.test(String(username))) {
    return fail(res, 400, 'BAD_REQUEST', '用户名只能包含中文、字母、数字、下划线、连字符，长度 2-32');
  }
  if (!EMAIL_RE.test(String(email))) return fail(res, 400, 'BAD_REQUEST', '邮箱格式非法');
  if (String(password).length < 6) return fail(res, 400, 'BAD_REQUEST', '密码至少 6 位');
  if (!securityQuestionId || !securityAnswer) {
    return fail(res, 400, 'BAD_REQUEST', '请选择安全问题并填写答案');
  }

  const hashedPassword = await bcrypt.hash(String(password), 10);
  const hashedAnswer = await bcrypt.hash(String(securityAnswer), 10);
  const userId = uuidv4();
  const characterId = uuidv4();

  await query(
    'INSERT INTO users (id, username, email, password_hash, security_question_id, security_answer) VALUES ($1, $2, $3, $4, $5, $6)',
    [userId, username, email, hashedPassword, securityQuestionId, hashedAnswer]
  );
  await query('INSERT INTO characters (id, user_id, name) VALUES ($1, $2, $3)', [characterId, userId, `${username}`]);
  await query('INSERT INTO character_appearance (character_id) VALUES ($1)', [characterId]);
  await onRegisterSuccess(clientIp, email, username);

  const token = issueSceneToken({ userId, appId: scene.appId });
  const mainToken = jwt.sign({ userId, username }, process.env.JWT_SECRET, { expiresIn: '7d' });
  res.json({
    success: true,
    token,
    mainToken,
    user: { id: userId, username, nickname: username, email, role: 'user', guest: false },
    characterId,
  });
}));

router.post('/auth/guest', asyncRoute(async (req, res) => {
  const { appId, guestId } = req.body || {};
  if (!appId) return fail(res, 400, 'BAD_REQUEST', '缺少场景');
  const scene = await sceneStore.getSceneByAppId(String(appId));
  if (!scene || !scene.enabled) return fail(res, 404, 'NOT_FOUND', '场景不存在或已停用');
  if (scene.authMode === 'required') return fail(res, 403, 'AUTH_REQUIRED', '该作品需要登录后才能进入');

  const gid = isGuestId(guestId) ? guestId : guestIdOf();
  const token = issueSceneToken({ userId: gid, appId: scene.appId, guest: true });
  res.json({ success: true, token, user: guestUser(gid) });
}));

// 同源单点登录：主世界已登录（localStorage.token）→ 换一张本场景令牌（免重复登录）
router.post('/auth/exchange', asyncRoute(async (req, res) => {
  const { appId } = req.body || {};
  if (!appId) return fail(res, 400, 'BAD_REQUEST', '缺少场景');
  const scene = await sceneStore.getSceneByAppId(String(appId));
  if (!scene || !scene.enabled) return fail(res, 404, 'NOT_FOUND', '场景不存在或已停用');

  const authHeader = req.headers['authorization'] || '';
  const mainToken = authHeader.split(' ')[1];
  if (!mainToken) return fail(res, 401, 'AUTH_REQUIRED', '缺少登录令牌');
  let decoded;
  try { decoded = jwt.verify(mainToken, process.env.JWT_SECRET); } catch (e) { return fail(res, 401, 'AUTH_REQUIRED', '主世界登录已失效'); }
  if (!decoded || decoded.scope === 'scene' || !decoded.userId) return fail(res, 401, 'AUTH_REQUIRED', '无效的登录令牌');

  const ur = await query('SELECT id, username, email, role FROM users WHERE id = $1', [decoded.userId]);
  if (!ur.rows.length) return fail(res, 401, 'AUTH_REQUIRED', '用户不存在');
  const u = ur.rows[0];
  const token = issueSceneToken({ userId: u.id, appId: scene.appId });
  res.json({
    success: true,
    token,
    user: { id: u.id, username: u.username, nickname: u.username, email: u.email || null, role: u.role || 'user', guest: false },
  });
}));

router.post('/auth/logout', (req, res) => {
  // 场景令牌无状态：客户端丢弃即可
  res.json({ success: true });
});

// ---------------- 联邦到达（无需场景令牌，凭联邦令牌换本场景会话） ----------------

router.post('/teleport/receive', asyncRoute(async (req, res) => {
  const { teleportToken, appId } = req.body || {};
  if (!teleportToken) return fail(res, 400, 'BAD_REQUEST', '缺少传送令牌');
  if (!appId) return fail(res, 400, 'BAD_REQUEST', '缺少场景');
  const scene = await sceneStore.getSceneByAppId(String(appId));
  if (!scene || !scene.enabled) return fail(res, 404, 'NOT_FOUND', '场景不存在或已停用');

  const fed = getFederationSystem();
  if (!fed) return fail(res, 503, 'UNAVAILABLE', '联邦系统未初始化');
  const verify = await fed.verifyTeleportToken(teleportToken);
  if (!verify || !verify.success || !verify.user) {
    return fail(res, 401, 'AUTH_REQUIRED', '传送令牌无效或已过期：' + ((verify && verify.error) || '验证失败'));
  }
  const tu = verify.user;
  const ctx = verify.context || {};

  try {
    const provisioned = await findOrCreateFederatedUser({
      email: tu.email,
      username: tu.username,
      worldName: tu.fromWorld && tu.fromWorld.name,
      worldId: tu.fromWorld && tu.fromWorld.id,
    });
    const localUser = provisioned.user;

    let localCharacter = null;
    const charR = await query('SELECT * FROM characters WHERE user_id = $1 ORDER BY created_at ASC LIMIT 1', [localUser.id]);
    if (charR.rows.length) {
      localCharacter = charR.rows[0];
      const syncName = tu.characterName || localCharacter.name;
      const syncRealname = tu.realname != null ? tu.realname : localCharacter.realname;
      const syncBio = tu.bio != null ? tu.bio : localCharacter.bio;
      if (syncName !== localCharacter.name || syncRealname !== localCharacter.realname || syncBio !== localCharacter.bio) {
        const upd = await query(
          'UPDATE characters SET name = $1, realname = $2, bio = $3, updated_at = NOW() WHERE id = $4 RETURNING *',
          [syncName, syncRealname, syncBio, localCharacter.id]
        );
        if (upd.rows.length) localCharacter = upd.rows[0];
      }
    } else {
      const displayName = tu.characterName || tu.username;
      const newC = await query(
        `INSERT INTO characters (user_id, name, realname, bio, level, health, max_health, attack_power, defense, experience, position, respawn_point, created_at, updated_at)
         VALUES ($1, $2, $3, $4, 1, 100, 100, 10, 5, 0, $5, $5, NOW(), NOW()) RETURNING *`,
        [localUser.id, displayName, tu.realname || null, tu.bio || null, JSON.stringify({ x: 0, y: 0, z: 0 })]
      );
      localCharacter = newC.rows[0];
    }
    try {
      await query('INSERT INTO character_appearance (character_id) VALUES ($1) ON CONFLICT DO NOTHING', [localCharacter.id]);
    } catch (e) { /* 外观记录失败不影响到达 */ }

    const token = issueSceneToken({ userId: localUser.id, appId: scene.appId });
    res.json({
      success: true,
      token,
      characterId: localCharacter.id,
      user: {
        id: localUser.id,
        username: localUser.username,
        nickname: localUser.username,
        email: localUser.email || null,
        role: localUser.role || 'user',
        guest: false,
      },
      arrival: {
        fromWorld: {
          worldId: (tu.fromWorld && tu.fromWorld.id) || null,
          worldName: (tu.fromWorld && tu.fromWorld.name) || null,
          worldUrl: (tu.fromWorld && tu.fromWorld.url) || null,
        },
        position: ctx.position || null,
        data: ctx.customData || {},
      },
      characterConfig: ctx.characterConfig || null,
      inventoryInfo: ctx.inventoryInfo || null,
    });
  } catch (e) {
    console.error('[scene] teleport/receive 失败:', e && e.message);
    return fail(res, 500, 'ERROR', '接收传送失败：' + ((e && e.message) || '未知错误'));
  }
}));

// ==================== 以下全部要场景令牌 ====================
router.use(authenticateSceneToken);

/** 场景会话：用户 + 角色 + 场景信息 */
router.get('/session', asyncRoute(async (req, res) => {
  const scene = req.sceneApp;
  const su = req.sceneUser;
  let user;
  let character = null;

  if (su.guest) {
    user = guestUser(su.id);
  } else {
    const ur = await query('SELECT id, username, email, role FROM users WHERE id = $1', [su.id]);
    if (!ur.rows.length) return fail(res, 401, 'AUTH_REQUIRED', '用户不存在');
    const row = ur.rows[0];
    user = { id: row.id, username: row.username, nickname: row.username, email: row.email || null, role: row.role || 'user', guest: false };

    const cr = await query('SELECT * FROM characters WHERE user_id = $1 ORDER BY created_at ASC LIMIT 1', [su.id]);
    if (cr.rows.length) {
      const c = cr.rows[0];
      let appearance = null;
      try {
        const ar = await query('SELECT * FROM character_appearance WHERE character_id = $1 LIMIT 1', [c.id]);
        if (ar.rows[0]) {
          const a = Object.assign({}, ar.rows[0]);
          delete a.id; delete a.character_id; delete a.created_at; delete a.updated_at;
          appearance = a;
        }
      } catch (e) { /* 外观读取失败不影响会话 */ }
      character = {
        id: c.id,
        name: c.name || user.username,
        level: c.level || 1,
        experience: c.experience || 0,
        health: c.health ?? 100,
        maxHealth: c.max_health ?? 100,
        attackPower: c.attack_power ?? 10,
        defense: c.defense ?? 5,
        appearance,
        model: null, // 角色模型/模板引用：二期补（需要把 selectedTemplate 落库）
      };
    }
  }

  res.json({ success: true, scene: publicScene(scene), user, character, isGuest: !!su.guest });
}));

// ---------------- 背包（读本世界 user_id 的 player_inventory；游客为空） ----------------

router.get('/inventory', asyncRoute(async (req, res) => {
  if (req.sceneUser.guest) return res.json({ success: true, items: [] });
  const r = await query(
    `SELECT pi.id, pi.acquired_at, pi.is_used, pi.used_at,
            rc.reward_name, rc.reward_desc, rc.code, rc.platform_url, rc.expires_at
     FROM player_inventory pi
     JOIN reward_codes rc ON rc.id = pi.code_id
     WHERE pi.user_id = $1
     ORDER BY pi.acquired_at DESC
     LIMIT 200`,
    [req.sceneUser.id]
  );
  // 返回与主世界 GET /api/inventory/bag/:userId 完全同款的字段（reward_name/is_used/acquired_at/code/platform_url），
  // 外壳页直接复用主世界的背包 UI，零字段转换
  res.json({ success: true, items: r.rows });
}));

// ---------------- 场景奖励（作品申请 → 外壳页用户点「领取」→ 入背包） ----------------
// 契约：docs/创世作品接入规范.md「奖励」
//   作品（不可信）只能调 Genesis.reward.request(ruleKey)：服务端按后台规则建「待领取」(pending)，
//   不碰券、不写背包；用户在外壳页点一次「领取」后调 claim，才原子认领一张券写 player_inventory。

const RULE_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const CLAIM_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PENDING_PER_USER = 20;

function pubClaim(row, rule) {
  return {
    claimId: row.id,
    ruleKey: row.rule_key,
    title: (rule && rule.title) || row.rule_key,
    desc: (rule && rule.desc_text) || null,
    status: row.status,
    claimNo: row.claim_no,
    expiresAt: row.expires_at,
  };
}

/** 我的待领取奖励（外壳页进入 / 保存后调用；游客为空） */
router.get('/rewards/pending', asyncRoute(async (req, res) => {
  if (req.sceneUser.guest) return res.json({ success: true, items: [] });
  const appId = req.sceneApp.appId;
  const userId = req.sceneUser.id;
  await query(
    `UPDATE scene_reward_claims SET status='expired'
      WHERE app_id=$1 AND user_id=$2 AND status='pending' AND expires_at <= NOW()`,
    [appId, userId]
  );
  const r = await query(
    `SELECT c.*, r.title, r.desc_text
       FROM scene_reward_claims c
       JOIN scene_reward_rules r ON r.id = c.rule_id
      WHERE c.app_id=$1 AND c.user_id=$2 AND c.status='pending' AND c.expires_at > NOW()
      ORDER BY c.created_at ASC
      LIMIT $3`,
    [appId, userId, MAX_PENDING_PER_USER]
  );
  res.json({
    success: true,
    items: r.rows.map((row) => pubClaim(row, { title: row.title, desc_text: row.desc_text })),
  });
}));

/** 我已领过的 ruleKey 列表（作品启动时据此隐藏已领宝箱，避免刷新后再撞 ALREADY_CLAIMED；游客为空） */
router.get('/rewards/mine', asyncRoute(async (req, res) => {
  if (req.sceneUser.guest) return res.json({ success: true, ruleKeys: [] });
  const r = await query(
    `SELECT DISTINCT rule_key FROM scene_reward_claims
      WHERE app_id=$1 AND user_id=$2 AND status='claimed'`,
    [req.sceneApp.appId, req.sceneUser.id]
  );
  res.json({ success: true, ruleKeys: r.rows.map((x) => x.rule_key) });
}));

/** 作品内触发奖励：只建/复用 pending（幂等），不写背包 */
router.post('/rewards/request', asyncRoute(async (req, res) => {
  if (req.sceneUser.guest) return fail(res, 403, 'AUTH_REQUIRED', '游客不能领取奖励，请先登录');
  const ruleKey = String((req.body && req.body.ruleKey) || '').trim();
  if (!ruleKey || !RULE_KEY_RE.test(ruleKey)) {
    return fail(res, 400, 'BAD_REQUEST', 'ruleKey 非法（小写字母/数字/下划线/连字符，1-48 位）');
  }
  const appId = req.sceneApp.appId;
  const userId = req.sceneUser.id;
  if (!hitRate(`reward:req:${appId}:${userId}:${ruleKey}`, 500)) return fail(res, 429, 'RATE_LIMITED', '操作太频繁，请稍后再试');

  const ruleR = await query('SELECT * FROM scene_reward_rules WHERE app_id=$1 AND rule_key=$2 LIMIT 1', [appId, ruleKey]);
  const rule = ruleR.rows[0];
  if (!rule) return fail(res, 404, 'NOT_FOUND', '奖励规则不存在');
  if (!rule.enabled) return fail(res, 403, 'REWARD_DISABLED', '该奖励已停用');

  // 场景总上限：已入包数达到上限则不再受理新申请（pending 不占名额，真正并发拦截在 claim）
  if (rule.total_cap != null) {
    const capR = await query(
      `SELECT COUNT(*)::int AS c FROM scene_reward_claims WHERE rule_id=$1 AND status='claimed'`,
      [rule.id]
    );
    if (capR.rows[0].c >= rule.total_cap) {
      return fail(res, 409, 'CAP_REACHED', `本场景奖励已发完（上限 ${rule.total_cap} 份）`);
    }
  }

  // 过期 pending 先作废
  await query(
    `UPDATE scene_reward_claims SET status='expired'
      WHERE app_id=$1 AND user_id=$2 AND rule_key=$3 AND status='pending' AND expires_at <= NOW()`,
    [appId, userId, ruleKey]
  );

  // 已有未过期 pending → 幂等返回同一条
  const pendR = await query(
    `SELECT * FROM scene_reward_claims
      WHERE app_id=$1 AND user_id=$2 AND rule_key=$3 AND status='pending' AND expires_at > NOW()
      ORDER BY claim_no ASC LIMIT 1`,
    [appId, userId, ruleKey]
  );
  if (pendR.rows.length) {
    return res.json({ success: true, pending: true, deduped: true, ...pubClaim(pendR.rows[0], rule) });
  }

  // 已领次数达到上限 → 拒绝
  const usedR = await query(
    `SELECT COALESCE(MAX(claim_no), 0)::int AS used FROM scene_reward_claims
      WHERE app_id=$1 AND user_id=$2 AND rule_key=$3 AND status='claimed'`,
    [appId, userId, ruleKey]
  );
  const used = usedR.rows[0].used;
  if (used >= rule.max_claims) {
    return fail(res, 409, 'ALREADY_CLAIMED', `该奖励已领完（每人最多 ${rule.max_claims} 次）`);
  }

  const cntR = await query(
    `SELECT COUNT(*)::int AS c FROM scene_reward_claims
      WHERE app_id=$1 AND user_id=$2 AND status='pending' AND expires_at > NOW()`,
    [appId, userId]
  );
  if (cntR.rows[0].c >= MAX_PENDING_PER_USER) return fail(res, 409, 'LIMIT', '待领取奖励太多，请先领取');

  try {
    const ins = await query(
      `INSERT INTO scene_reward_claims (app_id, rule_id, rule_key, user_id, claim_no, expires_at)
       VALUES ($1,$2,$3,$4,$5, NOW() + make_interval(hours => $6))
       RETURNING *`,
      [appId, rule.id, ruleKey, userId, used + 1, Number(rule.ttl_hours) || 24]
    );
    res.json({ success: true, pending: true, deduped: false, ...pubClaim(ins.rows[0], rule) });
  } catch (e) {
    if (e && e.code === '23505') {
      const again = await query(
        `SELECT * FROM scene_reward_claims WHERE app_id=$1 AND user_id=$2 AND rule_key=$3 AND claim_no=$4`,
        [appId, userId, ruleKey, used + 1]
      );
      if (again.rows.length) return res.json({ success: true, pending: true, deduped: true, ...pubClaim(again.rows[0], rule) });
    }
    throw e;
  }
}));

/** 用户在外壳页点「领取」：事务内认领一张券写背包（幂等；池空不占码、pending 保留） */
router.post('/rewards/:claimId/claim', asyncRoute(async (req, res) => {
  if (req.sceneUser.guest) return fail(res, 403, 'AUTH_REQUIRED', '游客不能领取奖励，请先登录');
  const claimId = String(req.params.claimId || '');
  if (!CLAIM_ID_RE.test(claimId)) return fail(res, 400, 'BAD_REQUEST', 'claimId 非法');
  const appId = req.sceneApp.appId;
  const userId = req.sceneUser.id;
  if (!hitRate(`reward:claim:${userId}:${claimId}`, 400)) return fail(res, 429, 'RATE_LIMITED', '操作太频繁，请稍后再试');

  const rewardService = require('../worldai/gameplay/rewardService');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const cr = await client.query(
      'SELECT * FROM scene_reward_claims WHERE id=$1 AND app_id=$2 AND user_id=$3 FOR UPDATE',
      [claimId, appId, userId]
    );
    if (!cr.rows.length) { await client.query('ROLLBACK'); return fail(res, 404, 'NOT_FOUND', '待领取奖励不存在'); }
    const claim = cr.rows[0];

    if (claim.status === 'claimed') {
      // 幂等：已领过 → 返回已领取的券
      const itemR = await client.query(
        `SELECT rc.reward_name, rc.reward_desc, rc.code, rc.platform_url, pi.id AS pi_id
           FROM reward_codes rc
           LEFT JOIN player_inventory pi ON pi.code_id = rc.id AND pi.user_id = $1
          WHERE rc.id = $2`,
        [userId, claim.code_id]
      );
      await client.query('COMMIT');
      const it = itemR.rows[0] || {};
      return res.json({
        success: true, deduped: true, alreadyClaimed: true,
        item: { rewardName: it.reward_name || null, rewardDesc: it.reward_desc || null, code: it.code || null, platformUrl: it.platform_url || null },
        inventoryId: claim.inventory_id || it.pi_id || null,
      });
    }
    if (claim.status !== 'pending') { await client.query('ROLLBACK'); return fail(res, 410, 'CLAIM_EXPIRED', '待领取已失效，请重新触发'); }
    if (new Date(claim.expires_at).getTime() <= Date.now()) {
      await client.query(`UPDATE scene_reward_claims SET status='expired' WHERE id=$1`, [claim.id]);
      await client.query('COMMIT');
      return fail(res, 410, 'CLAIM_EXPIRED', '待领取已过期，请重新触发');
    }

    // 锁规则行，保证同一规则下「数已领份数 → 认领券码」原子，防并发超发
    const rr = await client.query('SELECT * FROM scene_reward_rules WHERE id=$1 FOR UPDATE', [claim.rule_id]);
    const rule = rr.rows[0];
    if (!rule || !rule.enabled) { await client.query('ROLLBACK'); return fail(res, 403, 'REWARD_DISABLED', '该奖励已停用'); }

    if (rule.total_cap != null) {
      const capR = await client.query(
        `SELECT COUNT(*)::int AS c FROM scene_reward_claims WHERE rule_id=$1 AND status='claimed'`,
        [rule.id]
      );
      if (capR.rows[0].c >= rule.total_cap) {
        await client.query('ROLLBACK');
        return fail(res, 409, 'CAP_REACHED', `本场景奖励已发完（上限 ${rule.total_cap} 份）`);
      }
    }

    const picked = await rewardService.claimCode({ poolId: rule.pool_id, forUserId: userId, writeInventory: true, client });
    if (!picked.ok) { await client.query('ROLLBACK'); return fail(res, 500, 'CLAIM_FAILED', picked.reason || '领取失败'); }
    if (!picked.code) {
      // 池空：不写 claim、不占码，pending 保留等补码
      await client.query('ROLLBACK');
      return fail(res, 409, 'POOL_EMPTY', '奖励已发完，请稍后再来领取');
    }

    await client.query(
      `UPDATE scene_reward_claims SET status='claimed', code_id=$1, inventory_id=$2, claimed_at=NOW() WHERE id=$3`,
      [picked.code.id, picked.inventoryId || null, claim.id]
    );
    await client.query('COMMIT');
    res.json({
      success: true, deduped: false,
      title: rule.title,
      item: {
        rewardName: picked.code.reward_name, rewardDesc: picked.code.reward_desc,
        code: picked.code.code, platformUrl: picked.code.platform_url,
      },
      inventoryId: picked.inventoryId || null,
    });
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch (e2) { /* 已回滚 */ }
    console.error('[scene] claim 失败:', e && e.message);
    return fail(res, 500, 'CLAIM_FAILED', '领取失败：' + ((e && e.message) || '未知错误'));
  } finally {
    client.release();
  }
}));

// ---------------- 个人资料（个人中心面板：角色模板 / 基本资料 / 账号信息） ----------------

router.get('/profile', asyncRoute(async (req, res) => {
  if (req.sceneUser.guest) return fail(res, 403, 'AUTH_REQUIRED', '游客没有个人资料，请先登录');
  const ur = await query('SELECT id, username, email, role, created_at FROM users WHERE id = $1', [req.sceneUser.id]);
  if (!ur.rows.length) return fail(res, 401, 'AUTH_REQUIRED', '用户不存在');
  const u = ur.rows[0];
  const cr = await query('SELECT * FROM characters WHERE user_id = $1 ORDER BY created_at ASC LIMIT 1', [req.sceneUser.id]);
  const c = cr.rows[0] || null;
  res.json({
    success: true,
    userId: u.id,
    user: { id: u.id, username: u.username, email: u.email || '', role: u.role || 'user', createdAt: u.created_at },
    character: c ? {
      id: c.id,
      name: c.name || u.username,
      realname: c.realname || '',
      bio: c.bio || '',
      level: c.level || 1,
      experience: c.experience || 0,
      createdAt: c.created_at,
    } : null,
  });
}));

router.put('/profile', asyncRoute(async (req, res) => {
  if (req.sceneUser.guest) return fail(res, 403, 'AUTH_REQUIRED', '游客不能修改个人资料，请先登录');
  const { name, realname, bio, email } = req.body || {};
  if (!name || String(name).trim() === '') return fail(res, 400, 'BAD_REQUEST', '昵称不能为空');
  const nm = String(name).trim().slice(0, 50);

  const cr = await query('SELECT id FROM characters WHERE user_id = $1 ORDER BY created_at ASC LIMIT 1', [req.sceneUser.id]);
  let character = null;
  if (cr.rows.length) {
    const upd = await query(
      'UPDATE characters SET name = $1, realname = $2, bio = $3, updated_at = NOW() WHERE id = $4 RETURNING *',
      [nm, realname ? String(realname).slice(0, 100) : null, bio ? String(bio).slice(0, 500) : null, cr.rows[0].id]
    );
    character = upd.rows[0];
  }
  if (email !== undefined && email !== null) {
    const em = String(email).trim();
    if (em && !EMAIL_RE.test(em)) return fail(res, 400, 'BAD_REQUEST', '邮箱格式非法');
    try {
      await query('UPDATE users SET email = $1, updated_at = NOW() WHERE id = $2', [em || null, req.sceneUser.id]);
    } catch (e) {
      if (e && e.code === '23505') return fail(res, 409, 'CONFLICT', '该邮箱已被其他账号使用');
      throw e;
    }
  }
  res.json({ success: true, character });
}));

// ---------------- 云存档 ----------------

router.get('/saves', asyncRoute(async (req, res) => {
  const r = await query(
    'SELECT slot, bytes, updated_at FROM scene_saves WHERE app_id = $1 AND user_id = $2 ORDER BY slot',
    [req.sceneApp.appId, req.sceneUser.id]
  );
  res.json({
    success: true,
    saves: r.rows.map((row) => ({ slot: row.slot, bytes: row.bytes, updatedAt: row.updated_at })),
  });
}));

router.get('/saves/:slot', asyncRoute(async (req, res) => {
  const slot = String(req.params.slot || '');
  if (!SLOT_RE.test(slot)) return fail(res, 400, 'BAD_REQUEST', 'slot 非法');
  const r = await query(
    'SELECT data, version, updated_at FROM scene_saves WHERE app_id = $1 AND user_id = $2 AND slot = $3',
    [req.sceneApp.appId, req.sceneUser.id, slot]
  );
  if (!r.rows.length) return res.json({ success: true, slot, data: null, updatedAt: null, version: 0 });
  res.json({ success: true, slot, data: r.rows[0].data, version: r.rows[0].version, updatedAt: r.rows[0].updated_at });
}));

router.put('/saves/:slot', asyncRoute(async (req, res) => {
  const slot = String(req.params.slot || '');
  if (!SLOT_RE.test(slot)) return fail(res, 400, 'BAD_REQUEST', 'slot 非法');
  const appId = req.sceneApp.appId;
  const userId = req.sceneUser.id;

  if (!hitRate(`save:${appId}:${userId}`, 1000)) return fail(res, 429, 'RATE_LIMITED', '存档太频繁，请稍后再试');

  const data = req.body;
  if (data === undefined || data === null || typeof data !== 'object') {
    return fail(res, 400, 'BAD_REQUEST', '存档数据必须是 JSON 对象或数组');
  }
  let bytes;
  try { bytes = Buffer.byteLength(JSON.stringify(data)); } catch (e) { return fail(res, 400, 'BAD_REQUEST', '存档数据无法序列化'); }
  if (bytes > MAX_SAVE_BYTES) return fail(res, 413, 'LIMIT', '存档超过上限（256KB）');

  const exists = await query(
    'SELECT 1 FROM scene_saves WHERE app_id = $1 AND user_id = $2 AND slot = $3',
    [appId, userId, slot]
  );
  if (!exists.rows.length) {
    const cnt = await query('SELECT COUNT(*)::int AS c FROM scene_saves WHERE app_id = $1 AND user_id = $2', [appId, userId]);
    if (cnt.rows[0].c >= MAX_SAVE_SLOTS) return fail(res, 409, 'LIMIT', `存档位已满（最多 ${MAX_SAVE_SLOTS} 个）`);
  }

  const r = await query(
    `INSERT INTO scene_saves (app_id, user_id, slot, data, bytes, version, updated_at)
     VALUES ($1, $2, $3, $4::jsonb, $5, 1, NOW())
     ON CONFLICT (app_id, user_id, slot)
     DO UPDATE SET data = EXCLUDED.data, bytes = EXCLUDED.bytes,
                   version = scene_saves.version + 1, updated_at = NOW()
     RETURNING slot, version, updated_at`,
    [appId, userId, slot, JSON.stringify(data), bytes]
  );
  res.json({ success: true, slot, version: r.rows[0].version, updatedAt: r.rows[0].updated_at });
}));

router.delete('/saves/:slot', asyncRoute(async (req, res) => {
  const slot = String(req.params.slot || '');
  if (!SLOT_RE.test(slot)) return fail(res, 400, 'BAD_REQUEST', 'slot 非法');
  const r = await query(
    'DELETE FROM scene_saves WHERE app_id = $1 AND user_id = $2 AND slot = $3 RETURNING slot',
    [req.sceneApp.appId, req.sceneUser.id, slot]
  );
  res.json({ success: true, deleted: r.rows.length > 0 });
}));

// ---------------- 排行榜 ----------------

async function leaderboardBestAndRank(appId, board, userId) {
  const bestR = await query(
    `SELECT MAX(score) AS best FROM scene_scores WHERE app_id = $1 AND board = $2 AND user_id = $3`,
    [appId, board, userId]
  );
  if (!bestR.rows.length || bestR.rows[0].best === null || bestR.rows[0].best === undefined) return null;
  const best = Number(bestR.rows[0].best);
  const rankR = await query(
    `SELECT COUNT(*)::int AS cnt FROM (
       SELECT user_id, MAX(score) AS m FROM scene_scores
       WHERE app_id = $1 AND board = $2 GROUP BY user_id
     ) t WHERE t.m > $3`,
    [appId, board, best]
  );
  return { best, rank: rankR.rows[0].cnt + 1 };
}

router.get('/leaderboard', asyncRoute(async (req, res) => {
  const board = String(req.query.board || 'default');
  if (!BOARD_RE.test(board)) return fail(res, 400, 'BAD_REQUEST', 'board 非法');
  const daily = String(req.query.period || 'all') === 'daily';
  let limit = parseInt(req.query.limit, 10);
  if (!Number.isFinite(limit)) limit = 10;
  limit = Math.max(1, Math.min(100, limit));

  const r = await query(
    `SELECT user_id, MAX(score) AS score,
            (array_agg(name ORDER BY created_at DESC))[1] AS name,
            (array_agg(meta ORDER BY created_at DESC))[1] AS meta,
            MAX(created_at) AS at
     FROM scene_scores
     WHERE app_id = $1 AND board = $2 AND ($3::boolean IS FALSE OR period_day = CURRENT_DATE)
     GROUP BY user_id
     ORDER BY score DESC
     LIMIT $4`,
    [req.sceneApp.appId, board, daily, limit]
  );
  res.json({
    success: true,
    board,
    period: daily ? 'daily' : 'all',
    entries: r.rows.map((row, i) => ({
      rank: i + 1,
      name: row.name || '玩家',
      score: Number(row.score),
      meta: row.meta || {},
      at: row.at,
    })),
  });
}));

router.get('/leaderboard/me', asyncRoute(async (req, res) => {
  const board = String(req.query.board || 'default');
  if (!BOARD_RE.test(board)) return fail(res, 400, 'BAD_REQUEST', 'board 非法');
  const me = await leaderboardBestAndRank(req.sceneApp.appId, board, req.sceneUser.id);
  res.json({ success: true, board, me });
}));

router.post('/leaderboard', asyncRoute(async (req, res) => {
  const { board = 'default', score, meta = {} } = req.body || {};
  const b = String(board);
  if (!BOARD_RE.test(b)) return fail(res, 400, 'BAD_REQUEST', 'board 非法');
  if (typeof score !== 'number' || !Number.isFinite(score) || Math.abs(score) > 1e12) {
    return fail(res, 400, 'BAD_REQUEST', 'score 必须是数字');
  }
  const metaStr = JSON.stringify(meta === undefined ? {} : meta);
  if (Buffer.byteLength(metaStr) > MAX_BOARD_META_BYTES) return fail(res, 413, 'LIMIT', 'meta 超过 1KB');

  const appId = req.sceneApp.appId;
  const userId = req.sceneUser.id;
  if (!hitRate(`score:${appId}:${userId}`, 5000)) return fail(res, 429, 'RATE_LIMITED', '提交太频繁，请 5 秒后再试');

  const name = await displayNameOf(req.sceneUser);
  await query(
    `INSERT INTO scene_scores (app_id, board, user_id, name, score, meta) VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [appId, b, userId, name, score, metaStr]
  );
  const stats = await leaderboardBestAndRank(appId, b, userId);
  res.json({ success: true, best: stats.best, rank: stats.rank });
}));

// ---------------- 同场 presence（P1.5，内存值，重启即失真） ----------------

router.get('/presence/:roomId', asyncRoute(async (req, res) => {
  const roomId = String(req.params.roomId || '');
  const sceneWs = require('../websocket/sceneWsServer');
  const hit = sceneWs.getRoomsBySlug(req.sceneApp.slug).filter((r) => r.roomId === roomId)[0] || null;
  res.json({
    success: true,
    roomId,
    count: hit ? hit.count : 0,
    members: hit ? hit.members : [],
  });
}));

// ---------------- 回流标记（P2.5 埋点：退出场景回主世界） ----------------
// 宿主壳在退出场景（回主世界）时调它，标记最近一次进门的 returned_to_world=true。
// 用独立 HTTP 通道而非靠 WS leave 消息：退出时 WS 可能先 close，靠消息时序会漏标。
router.post('/return', asyncRoute(async (req, res) => {
  await query(
    `UPDATE scene_arrivals SET returned_to_world = true
     WHERE id = (
       SELECT id FROM scene_arrivals
       WHERE slug = $1 AND user_id = $2
       ORDER BY entered_at DESC LIMIT 1
     )`,
    [req.sceneApp.slug, req.sceneUser.id]
  );
  res.json({ success: true });
}));

// ---------------- 世界级共享数据（异步互通） ----------------

router.get('/shared', asyncRoute(async (req, res) => {
  const prefix = String(req.query.prefix || '');
  if (!PREFIX_RE.test(prefix)) return fail(res, 400, 'BAD_REQUEST', 'prefix 非法');
  let limit = parseInt(req.query.limit, 10);
  if (!Number.isFinite(limit)) limit = 50;
  limit = Math.max(1, Math.min(MAX_SHARED_ITEMS, limit));

  const r = await query(
    `SELECT key, value, updated_at FROM scene_shared
     WHERE app_id = $1 AND ($2 = '' OR left(key, length($2)) = $2)
     ORDER BY updated_at DESC LIMIT $3`,
    [req.sceneApp.appId, prefix, limit]
  );
  res.json({
    success: true,
    items: r.rows.map((row) => ({ key: row.key, value: row.value, updatedAt: row.updated_at })),
  });
}));

router.get('/shared/:key', asyncRoute(async (req, res) => {
  const key = String(req.params.key || '');
  if (!SHARED_KEY_RE.test(key) || key.length > MAX_SHARED_KEY) return fail(res, 400, 'BAD_REQUEST', 'key 非法');
  const r = await query('SELECT value, updated_at FROM scene_shared WHERE app_id = $1 AND key = $2', [req.sceneApp.appId, key]);
  if (!r.rows.length) return res.json({ success: true, key, value: null, updatedAt: null });
  res.json({ success: true, key, value: r.rows[0].value, updatedAt: r.rows[0].updated_at });
}));

router.put('/shared/:key', asyncRoute(async (req, res) => {
  const key = String(req.params.key || '');
  if (!SHARED_KEY_RE.test(key) || key.length > MAX_SHARED_KEY) return fail(res, 400, 'BAD_REQUEST', 'key 非法');
  const body = req.body || {};
  if (!Object.prototype.hasOwnProperty.call(body, 'value')) return fail(res, 400, 'BAD_REQUEST', '缺少 value');
  const valueStr = JSON.stringify(body.value === undefined ? null : body.value);
  if (Buffer.byteLength(valueStr) > MAX_SHARED_VALUE_BYTES) return fail(res, 413, 'LIMIT', 'value 超过 4KB');

  const appId = req.sceneApp.appId;
  const userId = req.sceneUser.id;
  if (!hitRate(`shared:${appId}:${userId}`, 1000)) return fail(res, 429, 'RATE_LIMITED', '写入太频繁');

  const exists = await query('SELECT 1 FROM scene_shared WHERE app_id = $1 AND key = $2', [appId, key]);
  if (!exists.rows.length) {
    const cnt = await query('SELECT COUNT(*)::int AS c FROM scene_shared WHERE app_id = $1', [appId]);
    if (cnt.rows[0].c >= MAX_SHARED_ITEMS) return fail(res, 409, 'LIMIT', `共享数据已满（最多 ${MAX_SHARED_ITEMS} 条）`);
  }
  const r = await query(
    `INSERT INTO scene_shared (app_id, key, value, updated_by, updated_at)
     VALUES ($1, $2, $3::jsonb, $4, NOW())
     ON CONFLICT (app_id, key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()
     RETURNING updated_at`,
    [appId, key, valueStr, userId]
  );
  res.json({ success: true, key, updatedAt: r.rows[0].updated_at });
}));

// ---------------- 传送（站内；跨世界联邦二期接） ----------------

router.get('/teleport/options', asyncRoute(async (req, res) => {
  const scenes = await sceneStore.listScenes();
  const cur = req.sceneApp.slug;
  let worlds = [];
  try {
    const fed = getFederationSystem();
    if (fed && typeof fed.getConnectedWorlds === 'function') {
      worlds = fed.getConnectedWorlds().map((w) => ({ worldId: w.worldId, worldName: w.worldName, worldUrl: w.worldUrl }));
    }
  } catch (e) { /* 联邦未初始化：空列表 */ }
  res.json({
    success: true,
    genesis: { slug: 'genesis', name: '创世主世界', url: '/world' },
    scenes: scenes
      .filter((s) => s.enabled && s.slug !== cur)
      .map((s) => ({ slug: s.slug, name: s.name, url: `/play/${s.slug}` })),
    worlds,
  });
}));

router.post('/teleport/prepare', asyncRoute(async (req, res) => {
  const { scene, worldId, worldUrl } = req.body || {};
  if (scene === 'genesis') return res.json({ success: true, url: '/world' });
  if (typeof scene === 'string' && scene) {
    const target = await sceneStore.getSceneBySlug(scene);
    if (!target || !target.enabled) return fail(res, 404, 'NOT_FOUND', '目标场景不存在或已停用');
    return res.json({ success: true, url: `/play/${encodeURIComponent(target.slug)}` });
  }
  if (worldId || worldUrl) {
    if (req.sceneUser.guest) return fail(res, 403, 'AUTH_REQUIRED', '游客不能跨世界传送，请先登录');
    const fed = getFederationSystem();
    if (!fed) return fail(res, 503, 'UNAVAILABLE', '联邦系统未初始化');
    let target = null;
    if (worldId) target = fed.trustedWorlds.get(String(worldId));
    if (!target && worldUrl) {
      const want = String(worldUrl).replace(/\/+$/, '');
      for (const w of fed.trustedWorlds.values()) {
        if (String(w.worldUrl || '').replace(/\/+$/, '') === want) { target = w; break; }
      }
    }
    if (!target) return fail(res, 404, 'NOT_FOUND', '目标世界未信任：请先在创世后台「联邦与传送」与对方世界握手');

    const ur = await query('SELECT id, username, email, role FROM users WHERE id = $1', [req.sceneUser.id]);
    if (!ur.rows.length) return fail(res, 401, 'AUTH_REQUIRED', '用户不存在');
    const userRow = ur.rows[0];
    const cr = await query('SELECT name, realname, bio FROM characters WHERE user_id = $1 ORDER BY created_at ASC LIMIT 1', [req.sceneUser.id]);
    const cRow = cr.rows[0] || {};
    const origin = req.protocol + '://' + req.get('host');
    const userObj = {
      id: userRow.id,
      username: userRow.username,
      characterName: cRow.name || userRow.username,
      realname: cRow.realname || null,
      bio: cRow.bio || null,
      email: userRow.email,
      role: userRow.role || 'user',
      avatar: null,
    };
    const pos = (req.body && req.body.position && ['x', 'y', 'z'].every((k) => Number.isFinite(Number(req.body.position[k]))))
      ? { x: Number(req.body.position.x), y: Number(req.body.position.y), z: Number(req.body.position.z) }
      : null;
    const ctx = {
      position: pos,
      inventory: [],
      achievements: [],
      customData: (req.body && req.body.data) || {},
      characterConfig: null,
      inventoryInfo: {
        apiBaseUrl: origin,
        userId: userRow.id,
        homeWorldApiUrl: origin,
        homeWorldUserId: userRow.id,
        homeWorldToken: null,
      },
    };
    const token = await fed.generateTeleportToken(userObj, target.worldId, ctx);
    const base = String(target.worldUrl || '').replace(/\/+$/, '');
    return res.json({
      success: true,
      url: base + '/?teleport=true&token=' + encodeURIComponent(token),
      worldId: target.worldId,
      worldName: target.worldName,
    });
  }
  return fail(res, 400, 'BAD_REQUEST', '缺少传送目标');
}));

module.exports = router;

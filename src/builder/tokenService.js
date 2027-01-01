/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * tokenService.js — builder token（agt_）签发 / 校验 / 吊销（2026-12-16）
 *
 * 纯逻辑，不碰 req/res。只存 sha256 哈希 + 前缀，明文只在签发时回显一次。
 * scope 词表对齐规划第 8 节：observe/read/build/assets/view/rollback（预留 direct/play/stage）。
 */
'use strict';

const crypto = require('crypto');
const { query } = require('../database/db');
const { getWorldId } = require('../worldai/config');

const PREFIX = 'agt_';
const PREFIX_LEN = 16; // token_prefix 列长度口径，如 'agt_a1b2c3d4e5f6'

const VALID_SCOPES = [
  'world:observe', 'world:read', 'world:build', 'world:assets', 'world:view', 'world:rollback', 'world:publish',
  // 预留（P0 不启用）：world:direct / world:play / world:stage
];

const OWNER_SCOPES = [
  'world:observe', 'world:read', 'world:build', 'world:assets', 'world:view', 'world:rollback', 'world:publish',
];

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function generateToken() {
  const secret = crypto.randomBytes(24).toString('base64url');
  const token = PREFIX + secret;
  return { token, prefix: token.slice(0, PREFIX_LEN) };
}

/** 过滤 scope：未知/越界词一律剔除，去重 */
function effectiveScopes(row) {
  return row.role === 'owner' && OWNER_SCOPES.filter(s => s !== 'world:publish').every(s => row.scopes?.includes(s))
      ? OWNER_SCOPES.slice() : (row.scopes || []);
}

function filterScopes(scopes) {
  const arr = Array.isArray(scopes) ? scopes : [];
  const kept = [];
  const rejected = [];
  for (const s of arr) {
    if (typeof s !== 'string') continue;
    if (!VALID_SCOPES.includes(s)) rejected.push(s);
    else if (!kept.includes(s)) kept.push(s);
  }
  return { kept, rejected };
}

/**
 * 签发一把 builder token。明文只在返回值里出现一次。
 * @param {{name:string, role?:string, scopes?:string[], worldId?:string, createdBy?:string, expiresAt?:string}} opts
 */
async function issueToken(opts) {
  const o = opts || {};
  const worldId = o.worldId || await getWorldId();
  const name = String(o.name || '').trim();
  if (!name || name.length > 120) {
    const err = new Error('name 必填且 ≤120 字符');
    err.statusCode = 400;
    throw err;
  }
  let role = String(o.role || 'owner').slice(0, 30);
  const scopes = o.scopes === undefined ? OWNER_SCOPES : filterScopes(o.scopes).kept;
  if (!scopes.length || (o.scopes && filterScopes(o.scopes).rejected.length)) {
    throw Object.assign(new Error('请至少选择一项有效权限，不能包含未知权限'), { statusCode: 400 });
  }
  if (role === 'owner' && !scopes.includes('world:publish')) role = 'builder';
  const { token, prefix } = generateToken();
  const hash = hashToken(token);
  const r = await query(
    `INSERT INTO world_agent_tokens
       (world_id, name, role, scopes, token_hash, token_prefix, status, expires_at, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, 'active', $7, $8)
     RETURNING *`,
    [worldId, name, role, scopes, hash, prefix, o.expiresAt || null, o.createdBy || 'admin']
  );
  return { row: r.rows[0], token };
}

/**
 * 校验 Bearer token → { ok, worldId, tokenId, scopes, role, prefix, name }
 * 无效 token 统一抛 TOKEN_INVALID，不泄漏"这把 token 是否存在"。
 */
async function verifyToken(token) {
  if (!token || typeof token !== 'string' || !token.startsWith(PREFIX)) {
    const err = new Error('TOKEN_INVALID：令牌格式不对');
    err.code = 'TOKEN_INVALID';
    throw err;
  }
  const worldId = await getWorldId();
  const hash = hashToken(token);
  const r = await query(
    `SELECT id, world_id, name, role, scopes, status, token_prefix, expires_at, revoked_at
       FROM world_agent_tokens
      WHERE token_hash = $1
      LIMIT 1`,
    [hash]
  );
  if (!r.rows.length) {
    const err = new Error('TOKEN_INVALID：令牌无效');
    err.code = 'TOKEN_INVALID';
    throw err;
  }
  const row = r.rows[0];
  if (row.status !== 'active') {
    const err = new Error('TOKEN_INVALID：令牌已吊销');
    err.code = 'TOKEN_INVALID';
    throw err;
  }
  if (row.expires_at && new Date(row.expires_at).getTime() < Date.now()) {
    const err = new Error('TOKEN_INVALID：令牌已过期');
    err.code = 'TOKEN_INVALID';
    throw err;
  }
  if (row.world_id !== worldId) {
    const err = new Error('TOKEN_INVALID：令牌不属于这个世界');
    err.code = 'TOKEN_INVALID';
    throw err;
  }
  // 异步更新 last_used_at / usage_count（失败不影响主流程）
  query(
    'UPDATE world_agent_tokens SET last_used_at = now(), usage_count = usage_count + 1 WHERE id = $1',
    [row.id]
  ).catch(() => {});
  return {
    ok: true,
    worldId: row.world_id,
    tokenId: row.id,
    // 兼容升级前由后台签发的六项全权 owner；受限令牌不自动提权。
    scopes: effectiveScopes(row),
    role: row.role,
    prefix: row.token_prefix,
    name: row.name,
  };
}

/** 吊销：status='revoked' + revoked_at=now()。返回是否命中。 */
async function revokeToken(id, worldId) {
  const wid = worldId || await getWorldId();
  const r = await query(
    `UPDATE world_agent_tokens SET status = 'revoked', revoked_at = now()
      WHERE id = $1 AND world_id = $2 RETURNING id`,
    [id, wid]
  );
  return r.rows.length > 0;
}

/** 列表：按 created_at 倒序，摘要不返回 hash */
async function listTokens(worldId) {
  const wid = worldId || await getWorldId();
  const r = await query(
    `SELECT id, world_id, name, role, scopes, status, token_prefix, expires_at,
            last_used_at, usage_count, revoked_at, created_at, created_by
       FROM world_agent_tokens WHERE world_id = $1 ORDER BY created_at DESC`,
    [wid]
  );
  return r.rows.map(row => ({ ...row, scopes: effectiveScopes(row) }));
}

module.exports = {
  PREFIX,
  VALID_SCOPES,
  OWNER_SCOPES,
  issueToken,
  verifyToken,
  revokeToken,
  listTokens,
  filterScopes,
  hashToken,
};

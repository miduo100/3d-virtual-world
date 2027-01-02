'use strict';

// 旧版 B 的拾取只写 B。本模块在已核验的回程读取 B 原有物品，
// 只给家园本人保存来源明确的副本，绝不发放家园奖励、核销或修改 B。
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const axios = require('axios');
const { query } = require('../database/db');
const { selectEntry } = require('./worldEntry');
const { classifyUrlHost } = require('./worldReachabilityChecker');
const { departureOrigin } = require('./legacyInventoryView');
const { direct } = require('./homeProfile');

const uuid = s => typeof s === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(s);
const hash = parts => crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const unavailable = { status: 'unavailable' };

// 登记同一来源、世界和家园账号的短时往返。只存摘要，不向 B 分发写权限。
function binding(fed, req, userId, peer) {
  const origin = departureOrigin(fed, req.protocol);
  const site = selectEntry(fed, peer).targetUrl;
  if (!origin || origin !== req.get('origin') || !peer.publicKey || !uuid(userId) ||
      site !== new URL(site).origin || site === origin || peer.worldId === fed.worldId ||
      (classifyUrlHost(site).type !== 'public' && process.env.FEDERATION_ALLOW_PRIVATE !== '1')) return null;
  return {
    site,
    key: 'legacy-copy:' + hash([fed.worldId, userId, origin, peer.worldId]),
    proof: hash([peer.publicKey, site])
  };
}

async function allow(fed, req, userId, peer) {
  const actor = req.sceneUser || req.user;
  if (!direct(actor) || (actor.userId || actor.id) !== userId || req.body?.allowLegacyBagCopy !== true) return false;
  const link = binding(fed, req, userId, peer);
  if (!link) return false;
  await query("INSERT INTO federation_arrivals(code_hash,proof,expires_at) VALUES($1,$2,now()+interval '30 minutes') " +
    "ON CONFLICT (code_hash) DO UPDATE SET proof=EXCLUDED.proof,expires_at=EXCLUDED.expires_at", [link.key, link.proof]);
  return true;
}

function validTime(value) {
  return typeof value === 'string' && value.length < 50 && Number.isFinite(Date.parse(value));
}

function item(row) {
  if (!uuid(row?.id) || typeof row.code !== 'string' || !row.code.trim() || row.code.length > 500 ||
      typeof row.reward_name !== 'string' || !row.reward_name.trim() || row.reward_name.length > 200 ||
      typeof row.is_used !== 'boolean' || !validTime(row.acquired_at) ||
      (row.reward_name + row.code).includes('\0') || row.legacy_external ||
      (row.expires_at != null && !validTime(row.expires_at))) return null;
  return {
    id: row.id, name: row.reward_name, code: row.code, used: row.is_used,
    acquired_at: new Date(row.acquired_at).toISOString(),
    used_at: row.is_used && validTime(row.used_at) ? new Date(row.used_at).toISOString() : null,
    expires_at: row.expires_at ? new Date(row.expires_at).toISOString() : null
  };
}

// 物品 ID 与券码均按用户、来源单独去重。旧快照不能将已用券改回未用。
// 不复制旧站任意链接、富文本、用户信息或令牌。
async function save(userId, peer, rows) {
  if (!Array.isArray(rows) || rows.length > 1000) return unavailable;
  const items = rows.map(item).filter(Boolean);
  if (rows.length && !items.length) return unavailable;
  const r = await query(`
    WITH incoming AS (
      SELECT * FROM jsonb_to_recordset($4::jsonb) AS x(id uuid, name text, code text, used boolean,
        acquired_at timestamptz, used_at timestamptz, expires_at timestamptz)
    ), mark_used AS (
      UPDATE federation_legacy_bag_items i SET is_used=true,used_at=x.used_at
      FROM incoming x WHERE i.user_id=$1 AND i.source_world_id=$2 AND i.source_item_id=x.id
        AND i.code=x.code AND x.used AND NOT i.is_used
    ), added AS (
      INSERT INTO federation_legacy_bag_items
        (user_id,source_world_id,source_world_name,source_item_id,reward_name,code,acquired_at,expires_at,is_used,used_at)
      SELECT $1,$2,$3,x.id,x.name,x.code,x.acquired_at,x.expires_at,x.used,x.used_at FROM incoming x
      WHERE NOT EXISTS (SELECT 1 FROM player_inventory pi JOIN reward_codes rc ON rc.id=pi.code_id
                        WHERE pi.user_id=$1 AND rc.code=x.code)
      ON CONFLICT DO NOTHING RETURNING id
    ) SELECT count(*)::int AS added FROM added`,
    [userId, peer.worldId, String(peer.worldName || peer.worldId).slice(0, 150), JSON.stringify(items)]);
  return { status: 'ok', added: r.rows[0].added, total: items.length };
}

// 仅供刚验签且已消费 nonce 的旧站回程调用。inventoryInfo 由旧客户端组装，
// 里面的地址只用于比对，绝不作为请求地址，也不接受里面自报的清单。
async function collect(fed, req, userId, source, info) {
  try {
    const token = /^Bearer (\S+)$/.exec(req.get('authorization') || '')?.[1];
    if (!token) return unavailable;
    const owner = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
    if (!direct(owner) || owner.userId !== userId || !uuid(source.id) || info?.userId !== source.id) return unavailable;
    const peer = fed.trustedWorlds.get(source.fromWorld.id);
    if (!peer || fed.worldStatus.get(peer.worldId)?.identityChanged) return unavailable;
    const link = binding(fed, req, userId, peer);
    if (!link || info.apiBaseUrl !== link.site || typeof info.token !== 'string' ||
        info.token.length > 4096 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(info.token)) return unavailable;

    // 本站登录只能在本站使用。旧站登录的最终有效性由旧站自己的背包接口校验。
    const claims = jwt.decode(info.token);
    if (claims?.userId !== source.id || claims.scope || !(claims.exp > Date.now() / 1000)) return unavailable;
    try {
      jwt.verify(info.token, process.env.JWT_SECRET, { ignoreExpiration: true, ignoreNotBefore: true });
      return unavailable;
    } catch (error) {
      if (error.name !== 'JsonWebTokenError') return unavailable;
    }
    const consent = await query('DELETE FROM federation_arrivals WHERE code_hash=$1 AND proof=$2 AND expires_at>NOW() RETURNING 1',
      [link.key, link.proof]);
    if (!consent.rowCount) return unavailable;
    const response = await axios.get(link.site + '/api/inventory/bag/' + source.id, {
      timeout: 4000, signal: AbortSignal.timeout(4500), maxRedirects: 0, maxContentLength: 2 * 1024 * 1024,
      proxy: false, headers: { Authorization: 'Bearer ' + info.token, 'Cache-Control': 'no-store' }
    });
    if (fed.trustedWorlds.get(peer.worldId) !== peer || fed.worldStatus.get(peer.worldId)?.identityChanged ||
        selectEntry(fed, peer).targetUrl !== link.site) return unavailable;
    return await save(userId, peer, response.data?.items);
  } catch {
    // 网络错误对象可能包含认证头，不能写日志或转交客户端。导入失败不影响传送。
    return unavailable;
  }
}

async function withCopies(userId, items, includeCode = false) {
  const result = await query(`SELECT id,acquired_at,is_used,used_at,expires_at,reward_name,source_world_name,
    TRUE AS legacy_external, CASE WHEN $2 THEN code END AS code, NULL AS platform_url, NULL AS reward_desc
    FROM federation_legacy_bag_items WHERE user_id=$1 ORDER BY acquired_at DESC`, [userId, includeCode]);
  if (!result.rows.length) return items;
  return items.concat(result.rows).sort((a, b) => new Date(b.acquired_at) - new Date(a.acquired_at));
}

module.exports = { allow, collect, withCopies };

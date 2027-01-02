/**
 * 济宁米多信息科技有限公司 版权所有
 * 受信任世界存储层（唯一写入口）
 *
 * 背景：trusted_worlds 原本以 world_id 为主键、world_url 无唯一性约束，
 *       对方世界「重置身份」（重装 / 换库 / reset-identity）后，
 *       同一地址会再插一条新记录，旧记录永不消失 → 列表出现「同 URL 不同世界 ID」。
 *
 * 本模块把「端点」提升为唯一维度：
 *   endpoint_key = host[:port][/path]   （忽略 http/https 协议；80/443 视为默认端口）
 * 管理员明确重新绑定时允许原地换身份。回拨和中心注册不能覆盖已有协议选择或公钥。
 */

const { pool } = require('../database/db');

const DEFAULT_PORTS = new Set(['80', '443']);

/**
 * 计算端点键：忽略协议、忽略默认端口、去尾斜杠、主机小写
 * http://118.69.165.15:3002 与 https://118.69.165.15:3002/  → 118.69.165.15:3002
 */
function endpointKey(url) {
  if (!url) return null;
  let s = String(url).trim();
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;

  try {
    const u = new URL(s);
    const host = String(u.hostname || '').toLowerCase();
    if (!host) return null;
    let port = u.port;
    if (DEFAULT_PORTS.has(port)) port = '';
    let path = String(u.pathname || '').replace(/\/+$/, '');
    if (path === '/' || path === '') path = '';
    return `${host}${port ? ':' + port : ''}${path}`;
  } catch (e) {
    // URL 解析失败时退化为字符串级归一，避免因个别脏数据整批失败
    const fallback = s.replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase();
    return fallback || null;
  }
}

/**
 * 去掉 URL 末尾斜杠（与 federationSystem.establishTrust 的历史口径一致）
 */
function stripTrailingSlash(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

// 双入口以本地握手的选择为准。自动握手、旧记录和反向登记沿用本站保存的地址。
function entryProtocol(base, policy) {
  if (policy === 'http' || policy === 'https') return policy;
  return /^(https?):\/\//i.exec(String(base || '').trim())?.[1].toLowerCase() || 'auto';
}

// 入口由本地探测和管理策略决定，拒绝对方自报的额外域名、凭据或路径。
function normalizeEntrypoints(base, raw) {
  const policy = ['http', 'https'].includes(raw?.policy) ? raw.policy : 'auto';
  const result = { http: null, https: null, policy };
  const httpsOnly = entryProtocol(base, policy) === 'https';
  for (const scheme of ['http', 'https']) {
    if (!raw?.[scheme] || (scheme === 'http' && httpsOnly)) continue;
    try {
      const u = new URL(raw[scheme]);
      if (u.protocol === scheme + ':' && !u.username && !u.password && !u.search && !u.hash &&
          endpointKey(base) === endpointKey(u.href)) result[scheme] = stripTrailingSlash(u.href);
    } catch { /* 旧库脏数据等待心跳重新验证 */ }
  }
  return result;
}

function sameIdentity(a, b) {
  const key = s => String(s || '').trim().replace(/\r\n/g, '\n');
  return !!a?.worldId && a.worldId === b?.worldId && !!key(a.publicKey) && key(a.publicKey) === key(b.publicKey);
}

/**
 * 单一持久化入口。只有出站握手/重新绑定会传本地探测的 entrypoints。
 * 自动注册和被动握手只更新对端名称等公开信息，不能覆盖本机策略。
 */
async function upsertTrustedWorld(data, federationSystem) {
  const worldId = String(data?.worldId || '').trim();
  const worldName = String(data?.worldName || '').trim() || worldId;
  let worldUrl = stripTrailingSlash(data?.worldUrl);
  const publicKey = data?.publicKey;
  const key = endpointKey(worldUrl);
  if (!worldId || !worldUrl || !publicKey || !key) {
    return { success: false, error: '世界信息不完整（worldId / worldUrl / publicKey 必填）' };
  }
  try {
    const base = new URL(worldUrl);
    if (!/^https?:$/.test(base.protocol) || base.username || base.password || base.search || base.hash) throw new Error();
  } catch {
    return { success: false, error: '世界地址必须是有效的 HTTP 或 HTTPS 根地址' };
  }

  const client = await pool.connect();
  let reboundFrom = null;
  let entrypoints = data.entrypoints || null;
  try {
    await client.query('BEGIN');
    // 锁定端点与世界 ID，任何冲突均需重新检查身份，不能在并发插入失败后无条件覆盖。
    const { rows } = await client.query(
      `SELECT world_id, world_url, endpoint_key, public_key, is_central, entrypoints
         FROM trusted_worlds WHERE endpoint_key=$1 OR world_id=$2 FOR UPDATE`,
      [key, worldId]
    );
    if (rows.length > 1) throw new Error('目标端点存在重复信任记录，请先核对已有绑定');
    const existing = rows[0];
    if (existing) {
      const same = sameIdentity({ worldId, publicKey }, { worldId: existing.world_id, publicKey: existing.public_key });
      if (!same && (data.rebindFrom !== existing.world_id || existing.endpoint_key !== key)) {
        throw new Error('受信任世界身份或公钥已变化，请核实并在后台重新绑定');
      }
      if (endpointKey(existing.world_url) !== key && data.manual !== true) {
        throw new Error('受信任世界地址已变更，请管理员核实后用新地址重新握手');
      }
      if (existing.world_id !== worldId) reboundFrom = existing.world_id;
      if (same && !entrypoints && endpointKey(existing.world_url) === key) {
        worldUrl = existing.world_url;
        entrypoints = existing.entrypoints;
      }
    }
    if (entrypoints) entrypoints = normalizeEntrypoints(worldUrl, entrypoints);
    const params = [worldId, worldName, worldUrl, publicKey, key,
      data.isCentral === true || existing?.is_central === true, entrypoints];
    if (existing) {
      await client.query(
        `UPDATE trusted_worlds SET world_id=$1, world_name=$2, world_url=$3, public_key=$4,
             endpoint_key=$5, is_central=$6, entrypoints=$7, enabled=true, updated_at=NOW()
           WHERE world_id=$8`,
        [...params, existing.world_id]
      );
    } else {
      await client.query(
        `INSERT INTO trusted_worlds
           (world_id, world_name, world_url, public_key, endpoint_key, is_central, entrypoints, enabled)
         VALUES ($1,$2,$3,$4,$5,$6,$7,true)`,
        params
      );
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    return { success: false, error: error.message };
  } finally {
    client.release();
  }

  if (federationSystem?.trustedWorlds) {
    if (reboundFrom) {
      federationSystem.trustedWorlds.delete(reboundFrom);
      federationSystem.worldStatus?.delete(reboundFrom);
    }
    const current = federationSystem.trustedWorlds.get(worldId);
    if (!data.entrypoints && current?.worldUrl === worldUrl && sameIdentity(current, { worldId, publicKey })) {
      // 反向握手或中心重复注册只刷新名称，不能清空离线、身份冲突或正在核验的状态。
      current.worldName = worldName;
    } else {
      federationSystem.trustWorld(worldId, worldName, worldUrl, publicKey, entrypoints);
    }
  }
  return { success: true, worldId, endpointKey: key, reboundFrom };
}

/**
 * 把库里缺失 endpoint_key 的行补齐（启动时调用，幂等，失败不阻断）
 */
async function backfillEndpointKeys() {
  try {
    const { rows } = await pool.query(
      `SELECT world_id, world_url FROM trusted_worlds WHERE endpoint_key IS NULL`
    );
    let updated = 0;
    for (const row of rows) {
      const key = endpointKey(row.world_url);
      if (!key) continue;
      try {
        await pool.query(
          `UPDATE trusted_worlds SET endpoint_key = $1 WHERE world_id = $2`,
          [key, row.world_id]
        );
        updated += 1;
      } catch (e) {
        // 唯一索引已存在且撞车 → 说明该端点是重复记录，留待人工处理
        console.warn(`⚠️ [联邦] 端点键回填跳过 ${row.world_id}（${key}）: ${e.message}`);
      }
    }
    if (updated > 0) console.log(`✅ [联邦] 已回填 ${updated} 行 endpoint_key`);
    return { success: true, updated };
  } catch (error) {
    console.warn('⚠️ [联邦] endpoint_key 回填失败（不影响启动）:', error.message);
    return { success: false, error: error.message };
  }
}

module.exports = {
  endpointKey,
  entryProtocol,
  stripTrailingSlash,
  normalizeEntrypoints,
  sameIdentity,
  upsertTrustedWorld,
  backfillEndpointKeys
};

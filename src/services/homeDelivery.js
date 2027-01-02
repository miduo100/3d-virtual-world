'use strict';

// 联邦掉落：在拾取事务内登记，提交后才联网。跨站重放使用同一来源世界及掉落 ID。
const crypto = require('node:crypto');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { pool, query } = require('../database/db');

async function ensureSchema() {
  await query(await readFile(path.join(__dirname, '../../database/migrations/add_federation_delivery.sql'), 'utf8'));
}

function failure(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

// 只保存由家园签发的专用授权，禁止持久化玩家登录令牌。密钥轮换后可通过重访补发授权。
let key;
function boxKey() {
  const secret = process.env.CONFIG_ENCRYPTION_KEY || process.env.JWT_SECRET;
  if (!secret) throw failure(503, 'HOME_CONFIG', '缺少奖励回传加密配置');
  if (!key) key = crypto.scryptSync(secret, 'genesis/federation-delivery/v1', 32);
  return key;
}

function binding(home) {
  return Buffer.from(JSON.stringify([home.worldId, home.userId.toLowerCase()]));
}

function sealGrant(home) {
  if (!home.grant) throw failure(403, 'HOME_AUTH_REQUIRED', '请从家园重新传送');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', boxKey(), iv);
  cipher.setAAD(binding(home));
  const contents = Buffer.concat([cipher.update(JSON.stringify(home.grant)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), contents]);
}

function openGrant(home, box) {
  const decoder = crypto.createDecipheriv('aes-256-gcm', boxKey(), box.subarray(0, 12));
  decoder.setAAD(binding(home));
  decoder.setAuthTag(box.subarray(12, 28));
  return JSON.parse(Buffer.concat([decoder.update(box.subarray(28)), decoder.final()]).toString());
}

async function enqueue(client, drop, localUserId, home, reward) {
  // 家园验签入口限制为 64 KiB，预留 JWT 头、签名、授权和固定字段后再做 base64 编码。
  if (Buffer.byteLength(JSON.stringify([reward.code, reward.reward_name, reward.reward_desc, reward.platform_url])) > 40 * 1024) {
    throw failure(413, 'HOME_REWARD_SIZE', '奖励说明过长，无法回传');
  }
  await client.query(
    `INSERT INTO federation_reward_outbox
       (delivery_id, local_user_id, home_world_id, home_user_id, code_id, grant_box)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [drop.id, localUserId, home.worldId, home.userId, drop.code_id, sealGrant(home)]);
}

// 仅使用已经验证的家园身份。更新授权不改变目标用户，也不解除其他进程已取得的发送租约。
async function refreshGrant(home) {
  if (!home?.grant) return 0;
  const result = await query(
    `UPDATE federation_reward_outbox SET grant_box=$3,
       next_attempt_at=CASE WHEN last_error='AUTH' THEN now() ELSE next_attempt_at END
     WHERE home_world_id=$1 AND home_user_id=$2 AND delivered_at IS NULL`,
    [home.worldId, home.userId, sealGrant(home)]);
  return result.rowCount;
}

async function previousDelivery(dropId, localUserId, home) {
  const result = await query(
    `SELECT o.inventory_id,rc.reward_name FROM federation_reward_outbox o
     LEFT JOIN world_drops d ON d.id=o.delivery_id
     LEFT JOIN reward_codes rc ON rc.id=COALESCE(o.code_id,d.code_id)
     WHERE o.delivery_id=$1 AND o.local_user_id=$2 AND o.home_world_id=$3 AND o.home_user_id=$4`,
    [dropId, localUserId, home.worldId, home.userId]);
  return result.rows[0];
}

// 领取短租约后即释放数据库连接。即使进程在远端提交后退出，之后也会重试相同的投递号。
async function deliver(deliveryId) {
  const result = await query(
    `UPDATE federation_reward_outbox o
        SET attempts=attempts+1, next_attempt_at=now()+interval '90 seconds', last_error=NULL
       FROM reward_codes rc
      WHERE o.delivery_id=$1 AND o.delivered_at IS NULL AND o.next_attempt_at<=now()
        AND o.code_id=rc.id
      RETURNING o.delivery_id,o.attempts,o.home_world_id,o.home_user_id,o.grant_box,
                rc.code,rc.reward_name,rc.reward_desc,rc.platform_url,rc.expires_at`, [deliveryId]);
  const row = result.rows[0];
  if (!row) return null;
  const home = { worldId: row.home_world_id, userId: row.home_user_id };
  let errorType = 'AUTH';
  try {
    home.grant = openGrant(home, row.grant_box);
    errorType = 'DELIVERY';
    const ack = await require('./federatedHome').requestHome(home, 'deliver', {
      deliveryId: row.delivery_id, code: row.code, rewardName: row.reward_name,
      rewardDesc: row.reward_desc, platformUrl: row.platform_url, expiresAt: row.expires_at
    });
    if (ack?.ok !== true || ack.deliveryId !== row.delivery_id || !isUuid(ack.inventoryId)) {
      throw failure(502, 'HOME_RECEIPT', '家园入包回执无效');
    }
    await query(
      `UPDATE federation_reward_outbox SET delivered_at=now(), inventory_id=$2,
         grant_box=NULL, code_id=NULL, last_error=NULL
       WHERE delivery_id=$1 AND delivered_at IS NULL`, [deliveryId, ack.inventoryId]);
    return ack.inventoryId;
  } catch (err) {
    if (err.status === 401 || err.status === 403) errorType = 'AUTH';
    // 不记录远端错误正文和请求头。迟到的失败不能覆盖已确认的回执或更新一轮的任务。
    await query(
      `UPDATE federation_reward_outbox SET last_error=$3,
          next_attempt_at=now()+$4::integer*interval '1 second'
        WHERE delivery_id=$1 AND delivered_at IS NULL AND attempts=$2`,
      [deliveryId, row.attempts, errorType, Math.min(1800, 30 * 2 ** Math.min(row.attempts - 1, 6))]);
    return null;
  }
}

async function retryPending() {
  const result = await query(
    `SELECT delivery_id FROM federation_reward_outbox WHERE delivered_at IS NULL AND next_attempt_at<=now()
     ORDER BY next_attempt_at LIMIT 8`);
  await Promise.all(result.rows.map(row => deliver(row.delivery_id)));
}

function startRetryLoop() {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try { await retryPending(); }
    catch { console.warn('[Inventory] 待发奖励重试暂不可用'); }
    finally { running = false; }
  }, 30000);
  timer.unref();
  return timer;
}

function isUuid(value) {
  return typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
}

function safePlatformUrl(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return null;
  try {
    const parsed = new URL(value);
    if (parsed.username || parsed.password || parsed.href.length > 500) return null;
    return parsed.href;
  } catch { return null; }
}

// 家园侧只由通过联邦校验的服务器间请求调用，身份来自授权，与请求奖励正文分离。
async function handleHome(action, { userId, sourceWorldId, payload }) {
  if (!isUuid(userId) || !sourceWorldId) throw failure(403, 'HOME_AUTH_REQUIRED', '家园身份无效');
  const user = await query("SELECT id, 'federation_reward_receipts'::regclass FROM users WHERE id=$1", [userId]);
  if (!user.rows.length) throw failure(404, 'HOME_USER_MISSING', '家园用户不存在');
  if (action === 'preflight') return { ok: true };
  if (action === 'bag') {
    const result = await query(
      `SELECT pi.id,pi.acquired_at,pi.is_used,pi.used_at,rc.reward_name,rc.reward_desc,rc.code,rc.platform_url,rc.expires_at
         FROM player_inventory pi JOIN reward_codes rc ON rc.id=pi.code_id
        WHERE pi.user_id=$1 ORDER BY pi.acquired_at DESC`, [userId]);
    return { items: await require('./legacyBagCopies').withCopies(userId, result.rows) };
  }
  if (action !== 'deliver') throw failure(400, 'HOME_ACTION', '无效家园操作');
  return acceptDelivery(userId, sourceWorldId, payload || {});
}

async function acceptDelivery(userId, sourceWorldId, payload) {
  const { deliveryId, code, rewardName, rewardDesc, platformUrl, expiresAt } = payload;
  if (!isUuid(deliveryId) || typeof code !== 'string' || !code || [...code].length > 500 ||
      typeof rewardName !== 'string' || !rewardName || [...rewardName].length > 200 ||
      (rewardDesc != null && typeof rewardDesc !== 'string') ||
      (expiresAt != null && !Number.isFinite(Date.parse(expiresAt)))) {
    throw failure(400, 'HOME_REWARD_INVALID', '无效奖励数据');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // 冲突方会等待首次事务提交。收据、券和背包含在同一事务内，任一步失败均可重试。
    const reservation = await client.query(
      `INSERT INTO federation_reward_receipts (source_world_id,delivery_id,user_id,inventory_id)
       VALUES ($1,$2,$3,gen_random_uuid()) ON CONFLICT (source_world_id,delivery_id) DO NOTHING RETURNING inventory_id`,
      [sourceWorldId, deliveryId, userId]);
    let inventoryId = reservation.rows[0]?.inventory_id;
    if (inventoryId) {
      // 首次创建远端奖励池时串行化，避免并发创建重名池。
      await client.query("SELECT pg_advisory_xact_lock(hashtext('genesis.remote_rewards'))");
      let remote = await client.query("SELECT id FROM reward_pools WHERE pool_name='remote_rewards' LIMIT 1 FOR KEY SHARE");
      if (!remote.rows.length) {
        remote = await client.query(
          "INSERT INTO reward_pools(pool_name,description) VALUES('remote_rewards','跨世界回传奖励池') RETURNING id");
      }
      const reward = await client.query(
        `INSERT INTO reward_codes(pool_id,code,reward_name,reward_desc,platform_url,expires_at,is_claimed,claimed_by,claimed_at)
         VALUES ($1,$2,$3,$4,$5,$6,TRUE,$7,now()) RETURNING id`,
        [remote.rows[0].id, code, rewardName, rewardDesc, safePlatformUrl(platformUrl), expiresAt, userId]);
      await client.query('INSERT INTO player_inventory(id,user_id,code_id) VALUES ($1,$2,$3)',
        [inventoryId, userId, reward.rows[0].id]);
    } else {
      const existing = await client.query(
        `SELECT r.inventory_id FROM federation_reward_receipts r
           JOIN player_inventory pi ON pi.id=r.inventory_id AND pi.user_id=r.user_id
           JOIN reward_codes rc ON pi.code_id=rc.id
          WHERE r.source_world_id=$1 AND r.delivery_id=$2 AND r.user_id=$3 AND rc.code=$4`,
        [sourceWorldId, deliveryId, userId, code]);
      inventoryId = existing.rows[0]?.inventory_id;
      if (!inventoryId) throw failure(409, 'HOME_RECEIPT_CONFLICT', '投递记录与原奖励不一致');
    }
    await client.query('COMMIT');
    return { ok: true, deliveryId, inventoryId };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { sealGrant, openGrant, ensureSchema, startRetryLoop, retryPending, handleHome, enqueue, deliver, previousDelivery, refreshGrant };

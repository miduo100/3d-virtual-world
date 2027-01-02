'use strict';

// 旧版主世界认 homeWorld*，并逐站转交。只授权显示脱敏清单和往本人背包追加外站券。
// 旧客户端发来的内容没有发券服务器的签名，不能用于家园奖池、兑换、同步账号或登录。
const crypto = require('node:crypto');
const { query } = require('../database/db');
const { checkedUrl, problem, selectEntry } = require('./worldEntry');
const view = require('./legacyInventoryView');
const path = '/legacy-home';
const hash = s => crypto.createHash('sha256').update(s).digest('hex');
const ticketKey = token => 'legacy-home:' + hash(token);
const denied = () => problem('HOME_LINK_REQUIRED', '家园授权已失效，请从家园重新出发', 403);
const isTicket = value => typeof value === 'string' && /^fbl1_[A-Za-z0-9_-]{43}$/.test(value);

function address(fed) {
  const url = checkedUrl(fed?.worldUrl);
  if (!url?.startsWith('https://')) throw denied();
  return url + '/api/federation' + path;
}

function endpoint(fed, peer) {
  if (!peer?.publicKey || peer.worldId === fed.worldId || fed.worldStatus.get(peer.worldId)?.identityChanged) return;
  try {
    const site = selectEntry(fed, peer).targetUrl;
    if (site === new URL(site).origin) return site;
  } catch { /* 不授权无法确定身份和入口的站点 */ }
}

// 同一旅程内可跨多个已登记的世界，绑定出发时的公钥和入口，不按最后一跳更换家园。
async function issue(fed, userId, targetId, targetUrl, until) {
  const apiBaseUrl = address(fed);
  const peers = [];
  for (const peer of fed.trustedWorlds.values()) {
    const site = endpoint(fed, peer);
    if (site) peers.push({ id: peer.worldId, site, key: hash(peer.publicKey) });
  }
  if (!peers.some(p => p.id === targetId && p.site === targetUrl)) throw denied();
  const token = 'fbl1_' + crypto.randomBytes(32).toString('base64url');
  const expiry = Math.min(Math.floor(Date.now()/1000) + 1800, until || Infinity);
  if (expiry <= Date.now()/1000) throw denied();
  const bound = { userId, homeId: fed.worldId, peers, expiry };
  await query('INSERT INTO federation_arrivals(code_hash,proof,expires_at) VALUES ($1,$2,to_timestamp($3))',
    [ticketKey(token), JSON.stringify(bound), expiry]);
  return { apiBaseUrl, userId, token, homeWorldApiUrl: apiBaseUrl, homeWorldUserId: userId, homeWorldToken: token };
}

async function departure(fed, req, userId, world, targetUrl) {
  const actor = req.sceneUser || req.user;
  if (req.body?.allowLegacyDirect !== true || !actor || (actor.id || actor.userId) !== userId) return null;
  if (actor.fedHome?.grant) {
    return require('./federatedHome').requestHome(actor.fedHome, 'legacy-depart', {
      targetId: world.worldId, targetUrl
    }, fed);
  }
  const origin = view.departureOrigin(fed, req.protocol);
  if (!origin || req.get('origin') !== origin || !require('./homeProfile').direct(actor) ||
      req.body.allowLegacyInventoryView !== true) return null;
  return issue(fed, userId, world.worldId, targetUrl);
}

async function resolve(fed, token, origin, userId, senderId) {
  if (!isTicket(token) || !origin || !userId) throw denied();
  const result = await query('SELECT proof FROM federation_arrivals WHERE code_hash=$1 AND expires_at>NOW()', [ticketKey(token)]);
  if (!result.rowCount) throw denied();
  const ticket = JSON.parse(result.rows[0].proof);
  const targets = ticket.peers.filter(p => p.site === origin);
  if (targets.length !== 1 || ticket.homeId !== fed.worldId || ticket.userId !== userId) throw denied();
  const target = targets[0];
  const peer = fed.trustedWorlds.get(target.id);
  if ((senderId && senderId !== target.id) || !peer?.publicKey || hash(peer.publicKey) !== target.key ||
      endpoint(fed, peer) !== origin) throw denied();
  return { ticket, peer };
}

async function authorize(req, res, fed, userId) {
  res.set('Cache-Control', 'private, no-store');
  if (!fed || !req.secure) throw denied();
  const token = /^Bearer (\S+)$/.exec(req.get('authorization') || '')?.[1];
  const origin = req.get('origin');
  const match = await resolve(fed, token, origin, userId);
  res.set('Access-Control-Allow-Origin', origin);
  res.vary('Origin');
  return match;
}

function mount(router, getFed, securityCheck, safeError) {
  router.get(path + '/api/inventory/bag/:userId', securityCheck, async (req, res) => {
    try {
      const { ticket } = await authorize(req, res, getFed(), req.params.userId);
      await view.sendList(req, res, ticket.userId, true);
    } catch (e) { safeError(res, e); }
  });
  router.post(path + '/api/inventory/remote-add', securityCheck, async (req, res) => {
    try {
      const { homeUserId, sourceWorldUrl, rewardName, code } = req.body || {};
      const { peer, ticket } = await authorize(req, res, getFed(), homeUserId);
      if (sourceWorldUrl !== req.get('origin')) throw denied();
      if (typeof code !== 'string' || !code.trim() || code.length > 500 || typeof rewardName !== 'string' ||
          !rewardName.trim() || rewardName.length > 200 || (code + rewardName).includes('\0')) {
        throw problem('INVALID_VOUCHER', '外站券码或名称无效', 400);
      }
      // 不接受用户指定的库存 ID、核销状态、链接或说明。旧协议没有掉落号，按家园账号、来源和原码去重。
      const result = await query(
        'INSERT INTO federation_legacy_bag_items ' +
        '(user_id,source_world_id,source_world_name,source_item_id,reward_name,code,acquired_at,is_used) ' +
        'VALUES($1,$2,$3,gen_random_uuid(),$4,$5,NOW(),false) ON CONFLICT (user_id,source_world_id,code) ' +
        'DO NOTHING RETURNING id', [ticket.userId, peer.worldId, String(peer.worldName || peer.worldId).slice(0,150), rewardName, code]);
      const inserted = result.rowCount === 1;
      res.json({ success: true, inserted, message: inserted ? '外站券已存入家园' : '该外站券已存在' });
    } catch (e) { safeError(res, e); }
  });
}

// 新版世界接到旧版携带的短时家园凭据。只找本地已握手的 HTTPS 入口，不能按传入地址发请求。
async function reconnect(fed, verified, info) {
  const token = info?.homeWorldToken;
  if (!isTicket(token) || !info.homeWorldUserId || !verified.user?.email) return;
  const userId = info.homeWorldUserId;
  const from = verified.user.fromWorld.id;
  const matches = [fed, ...fed.trustedWorlds.values()].filter(peer => {
    try {
      const url = peer === fed ? address(fed) : require('./federationChannel').address(fed, peer) + '/api/federation' + path;
      return url.startsWith('https://') && url === info.homeWorldApiUrl;
    } catch { return false; }
  });
  if (matches.length !== 1) return;
  const original = matches[0];
  if (original === fed) {
    // 只是恢复原登录的提示。仍要按来访流程核对本地账号，浏览器另验原登录。
    await resolve(fed, token, endpoint(fed, fed.trustedWorlds.get(from)), userId, from);
    verified.resumeOwner = userId;
    return;
  }
  const home = require('./federatedHome');
  const result = await home.requestHome({ worldId: original.worldId, userId, grant: token },
    'legacy-join', { email: verified.user.email, from }, fed);
  if (result?.worldId !== original.worldId || result.userId !== userId) throw denied();
  const grant = home.checkGrant(fed, result, fed.worldId);
  if (grant.legacyBridge !== true || grant.profile || !Number.isSafeInteger(grant.readUntil)) throw denied();
  verified.travelUntil = Math.min(verified.travelUntil || Infinity, grant.readUntil);
  verified.context.inventoryInfo = result;
}

// 旧站的 bearer 不能直接兑换完整授权。必须另有新站签名、原家园登记和同一账号的资料。
async function join(fed, sender, home, payload) {
  const { ticket } = await resolve(fed, home.grant, endpoint(fed, sender), home.userId, sender.worldId);
  const previous = fed.trustedWorlds.get(payload?.from);
  if (!previous || typeof payload?.email !== 'string' || !payload.email.trim()) throw denied();
  await resolve(fed, home.grant, endpoint(fed, previous), home.userId, previous.worldId);
  const owner = await query('SELECT 1 FROM users WHERE id=$1 AND lower(email)=lower($2)', [ticket.userId, payload.email]);
  if (!owner.rowCount) throw denied();
  return { legacyBridge: true, readUntil: ticket.expiry, exp: ticket.expiry };
}

module.exports = { mount, issue, departure, resolve, isTicket, address, reconnect, join };

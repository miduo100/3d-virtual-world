// 家园签发限目标世界的背包授权。每次 RPC 另需受信世界签名，玩家 JWT 不跨站。
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const axios = require('axios');
const { query } = require('../database/db');
const { problem, securePage } = require('./worldEntry');
const channel = require('./federationChannel');

function currentWorld() {
  const fed = require('../routes/federation').getFederationSystem();
  if (!fed) throw problem('FEDERATION_UNAVAILABLE', '联邦服务正在初始化', 503);
  return fed;
}

function getHome(req) {
  const user = req.user || req.sceneUser;
  if (user?.fedSessionId && !user.fedHome) throw problem('SESSION_EXPIRED', '请从家园重新传送', 401);
  return user?.fedHome || null;
}

async function authorize(fed, userId, recipientId, until) {
  const now = Math.floor(Date.now() / 1000);
  const restricted = until?.legacyBridge === true;
  const profile = restricted ? undefined : await require('./homeProfile').publicProfile(userId);
  const grant = jwt.sign({
    profile, ...(restricted && { legacyBridge: true }),
    scope: 'inventory-delegation', userId, recipientId, readUntil: until?.readUntil ?? now + 7 * 86400,
    exp: until?.exp ?? now + 30 * 86400
  }, fed.privateKey, { algorithm: 'RS256', issuer: fed.worldId, audience: 'inventory:' + fed.worldId });
  return { worldId: fed.worldId, userId, grant };
}

function checkGrant(fed, home, recipientId, isDelivery = false) {
  const world = home.worldId === fed.worldId ? fed : fed.trustedWorlds.get(home.worldId);
  if (!world?.publicKey || fed.worldStatus.get(home.worldId)?.identityChanged || !home.grant) throw problem('HOME_UNAVAILABLE', '未建立安全的家园授权，请从家园重新传送', 403);
  let grant;
  try {
    grant = jwt.verify(home.grant, world.publicKey, {
      algorithms: ['RS256'], issuer: world.worldId, audience: 'inventory:' + world.worldId
    });
  } catch {
    throw problem('HOME_EXPIRED', '家园授权无效或已过期，请从家园重新传送', 403);
  }
  if (grant.scope !== 'inventory-delegation' || grant.recipientId !== recipientId ||
      grant.userId !== home.userId || (!isDelivery && !(grant.readUntil > Date.now() / 1000))) {
    throw problem('HOME_DENIED', '家园授权已失效，请重新传送', 403);
  }
  return grant;
}

async function requestHome(home, action, payload = {}, fed = currentWorld()) {
  if (action !== 'legacy-join') checkGrant(fed, home, fed.worldId, action === 'deliver');
  else if (!require('./legacyLiveBag').isTicket(home?.grant)) throw problem('HOME_DENIED', '无效家园凭证', 403);
  const peer = fed.trustedWorlds.get(home.worldId);
  const targetUrl = channel.address(fed, peer);
  const proof = jwt.sign({ scope: 'home-request', action, payload, home }, fed.privateKey, {
    algorithm: 'RS256', expiresIn: 60, audience: 'home:' + home.worldId, issuer: fed.worldId,
    jwtid: crypto.randomUUID()
  });
  try {
    const options = { timeout: 6000, maxRedirects: 0, maxContentLength: 6 * 1024 * 1024 };
    const data = targetUrl.startsWith('https:')
      ? (await axios.post(targetUrl + '/api/federation/home', { proof }, options)).data
      : await channel.send(peer, targetUrl, '/home', proof, options);
    if (data?.success && data.result) return data.result;
  } catch (error) {
    if (action === 'profile-propose' && error.response?.status === 409) {
      throw problem('PROFILE_CONFLICT', '家园资料已更新，请从家园重新传送', 409);
    }
    if ([401, 403].includes(error.response?.status)) throw problem('HOME_DENIED', '家园授权失败，请从家园重新传送', 403);
  }
  if (action === 'profile-propose') throw problem('HOME_UNAVAILABLE', '无法确认是否提交成功，请回家园检查个人资料', 503);
  throw problem('HOME_UNAVAILABLE', '暂时无法连接家园背包', 503);
}

async function handleRequest(fed, proof) {
  if (typeof proof !== 'string' || proof.length > 65536) throw problem('INVALID_REQUEST', '请求格式错误', 400);
  const sender = fed.trustedWorlds.get(jwt.decode(proof)?.iss);
  let data;
  try {
    data = jwt.verify(proof, sender?.publicKey, {
      algorithms: ['RS256'], issuer: sender?.worldId, audience: 'home:' + fed.worldId, maxAge: '60s'
    });
  } catch { throw problem('INVALID_PROOF', '世界请求验证失败', 403); }
  const { action, home, payload, scope } = data;
  if (!sender || scope !== 'home-request' || home?.worldId !== fed.worldId ||
      !['preflight', 'bag', 'deliver', 'delegate', 'legacy-depart', 'legacy-join', 'profile-propose'].includes(action) ||
      fed.worldStatus.get(sender.worldId)?.identityChanged) throw problem('INVALID_REQUEST', '家园请求无效', 403);
  if (action === 'legacy-join') {
    const limits = await require('./legacyLiveBag').join(fed, sender, home, payload);
    return authorize(fed, home.userId, sender.worldId, limits);
  }
  const grant = checkGrant(fed, home, sender.worldId, action === 'deliver');
  if (action === 'legacy-depart') {
    return require('./legacyLiveBag').issue(fed, grant.userId, payload.targetId, payload.targetUrl, grant.readUntil);
  }
  if (action === 'profile-propose') {
    return require('./homeProfile').propose(grant, sender, payload, data.jti);
  }
  if (action === 'delegate') {
    if (!fed.trustedWorlds.has(payload.targetId) || fed.worldStatus.get(payload.targetId)?.identityChanged) {
      throw problem('HOME_DENIED', '家园尚未信任下一个世界', 403);
    }
    return authorize(fed, grant.userId, payload.targetId, grant);
  }
  const result = await require('./homeDelivery').handleHome(action, {
    userId: grant.userId, sourceWorldId: sender.worldId, payload
  });
  if (action === 'bag' && grant.legacyBridge) {
    return { items: result.items.map(({ reward_name, acquired_at, is_used }) => ({ reward_name, acquired_at, is_used })) };
  }
  return result;
}

// 只接受已验证的本地登录会话，忽略浏览器传入的用户、地址和令牌。
async function forTravel(fed, req, userId, targetId) {
  const home = getHome(req);
  if (!home) return authorize(fed, userId, targetId);
  if (home.worldId === targetId) {
    checkGrant(fed, home, fed.worldId, true);
    return home;
  }
  return requestHome(home, 'delegate', { targetId }, fed);
}

async function attachSession(fed, verify, localUserId) {
  const info = verify.context.inventoryInfo;
  const from = verify.user.fromWorld.id;
  let home;
  if (info?.grant) {
    home = { worldId: info.worldId, userId: info.userId, grant: info.grant };
    const returning = home.worldId === fed.worldId;
    const grant = checkGrant(fed, home, returning ? from : fed.worldId, returning);
    if (grant.profile) home.profile = grant.profile;
    if (returning) {
      if (grant.legacyBridge) throw problem('HOME_DENIED', '请在家园核实原登录', 403);
      if (String(home.userId) !== String(localUserId)) throw problem('HOME_MISMATCH', '家园账号不匹配', 403);
      return {};
    }
  } else {
    // 老站点无法签发限权授权。保留外来身份，禁止把背包读写误投到当前世界。
    home = { worldId: from, userId: verify.user.id, grant: null };
  }
  const id = crypto.randomUUID();
  await query("INSERT INTO federation_home_sessions(id,user_id,home,expires_at) VALUES ($1,$2,$3,COALESCE(to_timestamp($4),NOW()+INTERVAL '7 days'))",
    [id, localUserId, home, verify.travelUntil || null]);
  if (home.grant) {
    // 历史待发记录可在下次查询背包时再更新，不能因其维护失败中断本次登录。
    await require('./homeDelivery').refreshGrant(home).catch(e => console.warn('[Federation] 待发授权更新失败', e.code));
  }
  return { fedSessionId: id, profile: home.profile, inventoryInfo: { managed: true, homeWorldId: home.worldId, homeWorldUserId: home.userId,
    travelUntil: verify.travelUntil, ...(!home.grant && { legacyAccount: true }) } };
}

async function loadSession(req, sessionId, userId, travelUntil) {
  if (!securePage(req) && !(Number.isSafeInteger(travelUntil) && travelUntil > Date.now() / 1000)) {
    throw problem('HTTPS_REQUIRED', '请使用新版传送入口或通过 HTTPS 访问家园背包', 403);
  }
  const result = await query('SELECT home FROM federation_home_sessions WHERE id=$1 AND user_id=$2 AND expires_at>NOW()',
    [sessionId, userId]);
  if (!result.rows[0]?.home) throw problem('SESSION_EXPIRED', '家园会话过期，请从家园重新传送', 401);
  return result.rows[0].home;
}

module.exports = { getHome, requestHome, handleRequest, forTravel, attachSession, loadSession, checkGrant };

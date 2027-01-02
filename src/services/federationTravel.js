// 新版之间使用一次性随机码。无版本号的旧站需要用户单独确认账号传送。
const crypto = require('crypto');
const axios = require('axios');
const jwt = require('jsonwebtoken');
const { query } = require('../database/db');
const home = require('./federatedHome');
const legacyView = require('./legacyInventoryView');
const liveBag = require('./legacyLiveBag');
const channel = require('./federationChannel');
const { sameIdentity } = require('./trustedWorldStore');
const { findWorld, selectEntry, playerEntry, problem, securePage } = require('./worldEntry');

const codeHash = code => crypto.createHash('sha256').update(code).digest('hex');
const isTicket = value => typeof value === 'string' && /^ft[12]_[A-Za-z0-9_-]{43}$/.test(value);
const invalid = () => problem('INVALID_TICKET', '传送凭证无效、已使用或已过期', 401);
const now = () => Math.floor(Date.now() / 1000);
const HTTP_SESSION_SECONDS = 30 * 60;

// 不能凭 404 猜测对端是旧版。只读取已经核验的入口，不接受重定向和浏览器指定的地址。
const peerChecks = new WeakMap();
async function peerCapabilities(fed, world, targetUrl, fresh = false) {
  const prior = peerChecks.get(world);
  if (!fresh && prior?.url === targetUrl && prior.until > Date.now()) return prior.result;
  const result = (async () => {
    let data;
    try {
      const response = await axios.get(targetUrl + '/api/federation/info', {
        timeout: 4000, maxRedirects: 0, maxContentLength: 65536, headers: { 'Cache-Control': 'no-cache' }
      });
      data = response.data;
    } catch {
      if (!fresh) return null; // 无法识别时仍可尝试新版，决不签发旧式凭证。
      throw problem('WORLD_UNAVAILABLE', '无法核实目标世界版本，请稍后重试', 503);
    }
    if (!data?.success || !sameIdentity(data.world, world) ||
        fed.trustedWorlds.get(world.worldId) !== world || selectEntry(fed, world).targetUrl !== targetUrl) {
      throw problem('IDENTITY_CHANGED', '目标世界身份或入口发生变化，请重新核实');
    }
    if (Object.hasOwn(data.world, 'travelVersion')) {
      // 早期 travelVersion 2 未声明回传能力。缺少标记不影响正常传送，也不能触发降级。
      const rewards = data.world.homeRewards;
      const supported = data.world.travelVersion === 2 && rewards?.version === 1 &&
        rewards.immediate === true && rewards.localCopy === true && rewards.retry === true;
      return { legacy: false, mode: supported ? 'server' : 'unknown' };
    }
    // 早期 mark-picked 会消耗掉落却不返回券码，不能只凭旧协议、页面版本或 HTTP 状态开启直发。
    // 已核验能回码但尚未声明能力的旧站可由站长逐个配置完整来源。
    const approved = (process.env.FEDERATION_LEGACY_REWARD_ORIGINS || '').split(',').map(x => x.trim());
    const direct = data.world.legacyRewardCode === true || approved.includes(targetUrl);
    return { legacy: true, direct, mode: direct ? 'legacy-monster' : 'legacy-local' };
  })();
  peerChecks.set(world, { url: targetUrl, until: Date.now() + 30000, result });
  return result;
}

async function ready(fed, world) {
  // 旧库首次启动时入口检查在后台进行，复用已有请求，不直接使用未验证的 URL。
  if (world?.entrypoints && !world.entrypoints.http && !world.entrypoints.https &&
      !fed.worldStatus.has(world.worldId) && fed.checkWorldStatus) {
    await fed.checkWorldStatus(world.worldId);
    if (fed.trustedWorlds.get(world.worldId) !== world) throw problem('WORLD_NOT_TRUSTED', '世界绑定已更新，请刷新列表');
  }
}

async function start(fed, req, user, world, context) {
  await ready(fed, world);
  const entry = playerEntry(req, fed, world);
  // 多跳访问沿用家园公开资料，不夹带中转世界同邮箱角色的昵称和简介。
  const profile = home.getHome(req)?.profile;
  if (profile) user = { ...user, characterName: profile.name, bio: profile.bio };
  if (req.body?.travelVersion === 2 && req.body.allowLegacyAccount === true) {
    const legacy = await peerCapabilities(fed, world, entry.targetUrl, true);
    if (!legacy?.legacy) {
      throw problem('PEER_CHANGED', '目标世界已更新，请重新传送');
    }
    // 清单服务异常不能阻断账号和模型传送。绝不转发浏览器提交的 inventoryInfo。
    const direct = legacy.direct ? await liveBag.departure(fed, req, user.id, world, entry.targetUrl).catch(() => null) : null;
    const view = direct || await legacyView.issue(fed, req, user.id, world, entry.targetUrl).catch(() => null);
    const teleportToken = await fed.generateTeleportToken(user, world.worldId, context,
      { legacyAccount: true, legacyView: view });
    const legacyBagCopy = !!view && await require('./legacyBagCopies').allow(fed, req, user.id, world).catch(() => false);
    return { ...entry, guestOnly: false, legacyAccount: true, inventorySync: false, legacyBagCopy, legacyDirect: !!direct,
      legacyInventoryView: !!view, legacyViewWorldId: view ? world.worldId : undefined, teleportToken };
  }
  const previous = (req.user || req.sceneUser)?.travelUntil;
  const limited = entry.guestOnly || Boolean(previous);
  if (limited && req.body?.travelVersion !== 2) return { ...entry, guestOnly: true };
  const inventoryInfo = await home.forTravel(fed, req, user.id, world.worldId);
  const travelUntil = limited ? Math.min(previous || Infinity, now() + HTTP_SESSION_SECONDS) : undefined;
  if (travelUntil <= now()) throw problem('SESSION_EXPIRED', '传送会话已过期，请重新登录', 401);
  const proof = await fed.generateTeleportToken(user, world.worldId, {
    ...context, inventoryInfo: { ...inventoryInfo, travelUntil }
  });
  let response;
  try {
    const opts = { timeout: 8000, maxRedirects: 0, maxContentLength: 8192 };
    if (limited) {
      response = await channel.send(world, channel.address(fed, world), '/teleport/stage', proof, opts);
    } else {
      response = (await axios.post(entry.targetUrl + '/api/federation/teleport/stage', { proof }, opts)).data;
    }
  } catch (e) {
    if (e.response?.status === 404) return { ...entry, guestOnly: true, reason: 'peer-update' };
    throw problem('STAGE_FAILED', '目标世界未确认传送，请检查双方信任关系与安全入口', 502);
  }
  if (!isTicket(response?.code) || response.code.startsWith('ft2_') !== limited) {
    throw problem('STAGE_FAILED', '目标世界未返回有效传送码', 502);
  }
  return { ...entry, guestOnly: false, teleportToken: response.code, travelUntil };
}

async function verifyProof(fed, proof) {
  if (typeof proof !== 'string' || proof.length > 99000) throw invalid();
  const verified = await fed.verifyTeleportToken(proof);
  if (!verified?.success || !verified.user?.id || !verified.context) throw invalid();
  const data = jwt.decode(proof);
  if (!data || data.scope || data.principalType || data.iss !== data.sourceWorldId ||
      data.targetWorldId !== fed.worldId || !Number.isFinite(data.exp) ||
      !/^[0-9a-f]{32,64}$/i.test(data.nonce) || fed.worldStatus.get(data.iss)?.identityChanged) throw invalid();
  return { verified, data };
}

async function consumeNonce(data) {
  const r = await query(
    "INSERT INTO token_usage(nonce,principal_type,subject_id,source_world_id,target_world_id) VALUES($1,'human',$2,$3,$4) ON CONFLICT DO NOTHING",
    [data.nonce, data.userId, data.iss, data.targetWorldId]);
  if (!r.rowCount) throw invalid();
}

async function stage(fed, proof, limited = false) {
  const { data } = await verifyProof(fed, proof);
  const info = data.context?.inventoryInfo;
  if (!info?.grant) throw invalid();
  if (limited ? !Number.isSafeInteger(info.travelUntil) || info.travelUntil <= now() : info.travelUntil != null) throw invalid();
  const returning = info.worldId === fed.worldId;
  home.checkGrant(fed, info, returning ? data.iss : fed.worldId, returning);
  await consumeNonce(data);
  const code = (limited ? 'ft2_' : 'ft1_') + crypto.randomBytes(32).toString('base64url');
  await query("INSERT INTO federation_arrivals(code_hash,proof,expires_at) VALUES ($1,$2,LEAST(to_timestamp($3),NOW()+INTERVAL '90 seconds'))",
    [codeHash(code), proof, data.exp]);
  return code;
}

async function receive(fed, req, value) {
  const staged = isTicket(value);
  const limited = staged && value.startsWith('ft2_');
  const plainPage = !securePage(req);
  if (staged && !limited && plainPage) throw problem('HTTPS_REQUIRED', '请使用新版一次性传送码', 403);
  let proof = value;
  if (staged) {
    const row = await query('DELETE FROM federation_arrivals WHERE code_hash=$1 AND expires_at>NOW() RETURNING proof', [codeHash(value)]);
    proof = row.rows[0]?.proof;
  }
  const { verified, data } = await verifyProof(fed, proof);
  if (limited) {
    const expiry = data.context.inventoryInfo?.travelUntil;
    if (!Number.isSafeInteger(expiry) || expiry <= now()) throw invalid();
    verified.travelUntil = Math.min(expiry, now() + HTTP_SESSION_SECONDS);
  }
  if (!staged) {
    // 兼容未升级的来源站，但新签发的证明不能绕过一次性兑换。
    if (verified.context.inventoryInfo?.grant) throw invalid();
    if (plainPage) {
      // 旧站按 HTTP 握手地址回程。仅接收该站原有的五分钟签名，签名校验后再核对来源版本。
      const source = fed.trustedWorlds.get(data.iss);
      if (!Number.isSafeInteger(data.iat) || data.iat > now() + 30 || data.exp - data.iat > 300 ||
          !(await peerCapabilities(fed, source, selectEntry(fed, source).targetUrl, true))?.legacy) throw invalid();
      verified.travelUntil = now() + HTTP_SESSION_SECONDS;
    }
    await consumeNonce(data);
    const sourceBag = verified.context.inventoryInfo;
    verified.context.inventoryInfo = null;
    // 无法恢复原家园时仍允许账号和模型传送，但没有授权便不能领到中转世界。
    if (liveBag.isTicket(sourceBag?.homeWorldToken)) {
      await liveBag.reconnect(fed, verified, sourceBag).catch(() => {});
    }
    // 回程先核实原家园账号。旧站访问凭据只活在当前请求，不能进入响应或传送历史。
    if (req.body?.collectLegacyItems === true) {
      verified.collectLegacyItems = userId => require('./legacyBagCopies').collect(fed, req, userId, verified.user, sourceBag);
    }
  }
  return verified;
}

function safeError(res, e) {
  const known = e.code && Number.isInteger(e.status) && e.status >= 400 && e.status < 600;
  return res.status(known ? e.status : 503).json({
    success: false, code: known ? e.code : 'FEDERATION_UNAVAILABLE',
    error: known ? e.message : '联邦服务暂不可用'
  });
}

function mount(router, getFed, securityCheck) {
  legacyView.mount(router, getFed, securityCheck, safeError);
  liveBag.mount(router, getFed, securityCheck, safeError);
  router.get('/entry', async (req, res) => {
    const fed = getFed();
    res.set('Cache-Control', 'no-store');
    if (!fed) return res.status(503).json({ success: false, error: '联邦系统未初始化' });
    try {
      const world = findWorld(fed, req.query.worldId, req.query.url);
      await ready(fed, world);
      const entry = req.query.secure === '1'
        ? selectEntry(fed, world, 'https', true)
        : playerEntry(req, fed, world);
      const capabilities = req.query.account === '1' && req.query.secure !== '1'
        ? await peerCapabilities(fed, world, entry.targetUrl) : null;
      const legacyAccount = capabilities?.legacy === true;
      res.json({ success: true, ...entry, travelVersion: 2, legacyAccount, guestOnly: entry.guestOnly && !legacyAccount,
        homeRewardMode: capabilities?.mode || 'unknown',
        legacyDirect: capabilities?.direct === true,
        legacyViewOrigin: legacyAccount ? legacyView.departureOrigin(fed, req.protocol) : null });
    } catch (e) { safeError(res, e); }
  });
  for (const path of ['/teleport/stage', '/home']) {
    router.post('/v2' + path, securityCheck, async (req, res) => {
      res.set('Cache-Control', 'no-store');
      try {
        const fed = getFed();
        const { proof, reply } = channel.receive(fed, path, req.body);
        const result = path === '/home'
          ? { success: true, result: await home.handleRequest(fed, proof) }
          : { success: true, code: await stage(fed, proof, true) };
        res.json(reply(result));
      } catch (e) { safeError(res, e); }
    });
    router.post(path, securityCheck, async (req, res) => {
      res.set('Cache-Control', 'no-store');
      if (!securePage(req)) return safeError(res, problem('HTTPS_REQUIRED', '需要安全入口', 403));
      try {
        const proof = req.body?.proof;
        if (path === '/home') return res.json({ success: true, result: await home.handleRequest(getFed(), proof) });
        res.json({ success: true, code: await stage(getFed(), proof) });
      } catch (e) { safeError(res, e); }
    });
  }
}

function startCleanup() {
  const cleanup = setInterval(async () => {
    try {
      await query('DELETE FROM federation_arrivals WHERE expires_at <= NOW()');
      await query('DELETE FROM federation_home_sessions WHERE expires_at <= NOW()');
    } catch (e) { console.warn('[Federation] 过期会话清理失败', e.code); }
  }, 60000);
  cleanup.unref();
  return cleanup;
}

module.exports = { start, receive, mount, startCleanup, safeError, stage };

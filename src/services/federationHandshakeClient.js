/**
 * 济宁米多信息科技有限公司 版权所有
 * 每个世界只保存一个握手地址。浏览器入口分别探测，状态检查不改握手地址。
 */
const axios = require('axios');
const https = require('https');
const { endpointKey, entryProtocol, stripTrailingSlash, sameIdentity, upsertTrustedWorld } = require('./trustedWorldStore');

const selfSignedAgent = process.env.FEDERATION_ALLOW_SELF_SIGNED === '1'
  ? new https.Agent({ rejectUnauthorized: false })
  : undefined;

function options(base, timeout = 5000) {
  return {
    timeout,
    // 手动判断升级。自动跟跳会把 HTTPS 的成功错记为 HTTP 的成功。
    maxRedirects: 0,
    maxContentLength: 1024 * 1024,
    httpsAgent: base.startsWith('https:') ? selfSignedAgent : undefined,
    validateStatus: status => status >= 200 && status < 400
  };
}

function candidateBases(input, policy = entryProtocol(input)) {
  const raw = stripTrailingSlash(input);
  if (!raw) return [];
  try {
    const u = new URL(/^https?:\/\//i.test(raw) ? raw : 'https://' + raw);
    if (u.username || u.password || u.search || u.hash || /[?#\\]/.test(raw) ||
        (/^[\w+.-]+:\/\//i.test(raw) && !/^https?:\/\//i.test(raw))) return [];
    // URL 会折叠原协议的默认端口，保留非默认端口、IPv6 方括号和部署路径。
    const bare = stripTrailingSlash(u.host + u.pathname);
    const preferred = entryProtocol(input, policy);
    const schemes = preferred === 'https' ? ['https'] : (preferred === 'http' ? ['http', 'https'] : ['https', 'http']);
    return schemes.map(scheme => scheme + '://' + bare);
  } catch {
    return [];
  }
}

// 仅跟随同源跳转（例如首页 302 /world）。HTTP → HTTPS 由另一条独立探测核实。
async function directRequest(base, path, method) {
  const origin = new URL(base);
  let url = base + path;
  for (let hop = 0; hop <= 3; hop++) {
    const response = await axios[method](url, options(base));
    if (response.status < 300) return { response };
    const location = response.headers?.location;
    if (!location) break;
    const next = new URL(location, url);
    if (next.username || next.password) break;
    if (next.origin === origin.origin) {
      url = next.href;
      continue;
    }
    if (origin.protocol === 'http:' && next.protocol === 'https:' && next.host === origin.host) {
      return { ok: false, base, status: 'redirect', error: '目标要求 HTTPS' };
    }
    break;
  }
  return { ok: false, base, status: 'redirect', unsafe: true, error: '入口发生跨站、降级或循环跳转' };
}

async function probeInfo(base) {
  let world;
  try {
    const info = await directRequest(base, '/api/federation/info', 'get');
    if (!info.response) return info;
    const r = info.response;
    world = r.data?.world;
    if (!r.data?.success || !world?.worldId || !world.publicKey) {
      return { ok: false, base, error: '对方未返回有效的世界身份和公钥' };
    }
    // 某些反代允许 HTTP API 直达，却在首页强制跳转到 HTTPS。
    let root;
    try {
      root = await directRequest(base, '/', 'head');
    } catch (e) {
      // 部分反向代理不支持 HEAD。只在明确拒绝此方法时，沿用同一套跳转检查核实 GET。
      if (![405, 501].includes(e.response?.status)) throw e;
      root = await directRequest(base, '/', 'get');
    }
    if (!root.response) return { ...root, world };
    return { ok: true, base, world };
  } catch (error) {
    const certificateError = /certificate|self.signed|cert_|UNABLE_TO_VERIFY|ERR_TLS/i.test(error.code + ' ' + error.message);
    return { ok: false, base, world, certificateError, error: certificateError ? 'HTTPS 证书校验失败' : error.message };
  }
}

async function probeFirstAvailable(input, policy = entryProtocol(input), expected) {
  const candidates = candidateBases(input, policy);
  const attempts = await Promise.all(candidates.map(probeInfo));
  const protocols = { http: { status: 'disabled' }, https: { status: 'disabled' } };
  const entrypoints = { http: null, https: null, policy };
  const first = attempts.find(a => a.ok);
  const identity = expected || first?.world;
  let conflict;
  for (const a of attempts) {
    const scheme = new URL(a.base).protocol.slice(0, -1);
    if (identity && a.world && !sameIdentity(a.world, identity)) {
      conflict = a.world;
      protocols[scheme] = { status: 'identity-changed', error: '世界身份或公钥不一致' };
    } else if (a.ok) {
      entrypoints[scheme] = a.base;
      protocols[scheme] = { status: 'online' };
    } else {
      protocols[scheme] = { status: a.status || 'offline', error: a.error };
    }
  }
  // 已指定 HTTPS 时根本不会探测明文端口；自动模式也不能因证书失败降级。
  let error;
  if (conflict) error = '入口世界身份或公钥不一致，请核实绑定';
  else if (attempts.some(a => a.unsafe)) error = '入口发生跨站、降级或循环跳转，请核实目标地址';
  else if (entryProtocol(input, policy) === 'auto' && attempts.some(a => a.certificateError)) error = 'HTTPS 证书校验失败，已阻止自动降级';
  else if (!first) error = attempts.map(a => a.base + ' → ' + a.error).join('；') || '无效的世界地址';

  if (error) {
    entrypoints.http = entrypoints.https = null;
    for (const state of Object.values(protocols)) {
      if (state.status === 'online') Object.assign(state, { status: 'disabled', error });
    }
    return { ok: false, error, candidates, attempts, protocols, entrypoints, conflict };
  }
  return { ok: true, chosen: first, candidates, attempts, protocols, entrypoints };
}

function pickWorldUrl(probedBase) {
  // 保留旧调用入口。对端自报 URL 只描述它自己的配置。
  return stripTrailingSlash(probedBase);
}

async function establishTrustByProbe(federationSystem, targetWorldUrl) {
  if (!federationSystem) return { success: false, error: '联邦系统未初始化' };
  const probed = await probeFirstAvailable(targetWorldUrl);
  if (!probed.ok) return { success: false, error: probed.error, protocols: probed.protocols };

  const { chosen: { base, world }, entrypoints, protocols } = probed;
  for (const trusted of federationSystem.trustedWorlds.values()) {
    if ((endpointKey(trusted.worldUrl) === endpointKey(base) || trusted.worldId === world.worldId) &&
        !sameIdentity(trusted, world)) {
      return { success: false, error: '受信任世界身份或公钥已变化，请核实并在后台重新绑定' };
    }
  }

  try {
    // 一次握手只提交一次。拒绝、超时或证书错误都不能悄悄换协议重放。
    const response = await axios.post(base + '/api/federation/handshake', {
      worldId: federationSystem.worldId,
      worldName: federationSystem.worldName,
      worldUrl: federationSystem.worldUrl,
      publicKey: federationSystem.publicKey
    }, { ...options(base, 10000), validateStatus: s => s >= 200 && s < 300 });
    const data = response.data || {};
    if (!data.success) return { success: false, error: data.error || '对方拒绝握手' };
    const peer = { worldId: data.worldId || world.worldId, publicKey: data.publicKey || world.publicKey };
    if (!sameIdentity(peer, world)) return { success: false, error: '握手响应与探测到的世界身份或公钥不符' };

    const worldName = data.worldName || world.worldName || peer.worldId;
    // 只有调用方将结果持久化成功，才由 upsertTrustedWorld 更新内存。
    const result = {
      success: true, ...peer, worldName, worldUrl: base, entrypoints, protocols,
      viaProtocol: new URL(base).protocol.slice(0, -1), probedUrl: base,
      message: '已与 ' + worldName + ' 建立信任关系'
    };
    if (data.requiresApproval) {
      result.requiresApproval = true;
      result.message = '信任请求已发送给 ' + worldName + '，等待对方管理员审批';
    }
    return result;
  } catch (error) {
    return { success: false, error: '握手失败：' + error.message };
  }
}

// 同一世界正在检查时共享结果。重绑/重新握手替换对象后，旧检查结果自动失效。
const inFlight = new WeakMap();
async function recheckWorldStatus(federationSystem, worldId) {
  const world = federationSystem.trustedWorlds.get(worldId);
  if (!world) return { success: false, error: '世界不存在' };
  if (!inFlight.has(world)) {
    inFlight.set(world, refresh(federationSystem, worldId, world).finally(() => inFlight.delete(world)));
  }
  return inFlight.get(world);
}

async function refresh(federationSystem, worldId, world) {
  const policy = world.entrypoints?.policy || 'auto';
  const probed = await probeFirstAvailable(world.worldUrl, policy, world);
  if (federationSystem.trustedWorlds.get(worldId) !== world) return { success: false, error: '世界绑定已更新' };
  const { entrypoints, protocols, conflict, chosen, error } = probed;
  const status = {
    status: probed.ok ? 'online' : 'offline', lastChecked: new Date(), error,
    url: chosen?.base, protocols, identityChanged: !!conflict,
    peerWorldId: conflict?.worldId || chosen?.world.worldId
  };
  federationSystem.worldStatus.set(worldId, status);

  // 短暂掉线保留上次已验证的入口，完整在线状态另见 protocols。
  // 若对端身份改变，撤销入口，直到管理员核对或恢复原身份。
  if ((probed.ok || conflict) && JSON.stringify(entrypoints) !== JSON.stringify(world.entrypoints)) {
    world.entrypoints = entrypoints;
    try {
      await require('../database/db').query(
        `UPDATE trusted_worlds SET entrypoints=$1, updated_at=NOW()
           WHERE world_id=$2 AND world_url=$3 AND public_key=$4
             AND COALESCE(entrypoints->>'policy', 'auto')=$5`,
        [entrypoints, worldId, world.worldUrl, world.publicKey, policy]
      );
    } catch (err) {
      console.warn('[联邦] 入口状态持久化失败:', err.message);
    }
  }
  return { success: probed.ok, status };
}

async function rebindTrustedWorld(federationSystem, worldId) {
  const world = federationSystem.trustedWorlds.get(worldId);
  if (!world) return { success: false, error: '世界不存在或未信任' };
  const probed = await probeFirstAvailable(world.worldUrl, world.entrypoints?.policy || 'auto');
  if (!probed.ok) return { success: false, error: probed.error };
  const { chosen, entrypoints } = probed;
  const peer = chosen.world;
  const worldName = peer.worldName || world.worldName;
  const saved = await upsertTrustedWorld({
    worldId: peer.worldId, worldName, worldUrl: chosen.base, publicKey: peer.publicKey,
    entrypoints, rebindFrom: worldId
  }, federationSystem);
  if (!saved.success) return saved;
  return {
    success: true, oldWorldId: worldId, newWorldId: peer.worldId,
    renamed: peer.worldId !== worldId, worldName, worldUrl: chosen.base,
    viaProtocol: new URL(chosen.base).protocol.slice(0, -1), entrypoints
  };
}

module.exports = {
  candidateBases, probeInfo, probeFirstAvailable, pickWorldUrl,
  establishTrustByProbe, recheckWorldStatus, rebindTrustedWorld
};

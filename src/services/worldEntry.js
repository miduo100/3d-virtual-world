// 一个已信任世界可开放两个入口。定位世界与本次访问协议分开处理。
const { endpointKey, entryProtocol, stripTrailingSlash } = require('./trustedWorldStore');

function problem(code, message, status = 409) {
  return Object.assign(new Error(message), { code, status });
}

function loopback(hostname) {
  return /^(localhost|127\.0\.0\.1|\[::1\]|::1)$/i.test(hostname);
}

function securePage(req) {
  return req.protocol === 'https' ||
    (loopback(req.hostname) && loopback((req.socket?.remoteAddress || '').replace(/^::ffff:/, '')));
}

function checkedUrl(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const url = new URL(raw);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
    return stripTrailingSlash(url.href);
  } catch { return null; }
}

function findWorld(fed, id, url) {
  if (id) return fed.trustedWorlds.get(String(id));
  const base = checkedUrl(url);
  if (!base) return null;
  const key = endpointKey(base);
  return [...fed.trustedWorlds.values()].find(w => endpointKey(w.worldUrl) === key);
}

// protocol 是服务端调用明确指定的协议（例如中心注册）。公开传送省略该参数。
function selectEntry(fed, world, protocol, secureOnly = false) {
  if (!world) throw problem('WORLD_NOT_TRUSTED', '目标世界未建立信任');
  const status = fed.worldStatus.get(world.worldId);
  if (status?.identityChanged) throw problem('IDENTITY_CHANGED', '目标世界身份发生变化，请管理员核实后重新绑定');
  if (status?.status === 'offline') throw problem('WORLD_UNAVAILABLE', '目标世界暂不可用', 503);
  const entries = world.entrypoints || {};
  function candidate(scheme) {
    const state = status?.protocols?.[scheme]?.status;
    if (state && state !== 'online') return null;
    const base = checkedUrl(entries[scheme] || (!world.entrypoints && world.worldUrl));
    if (!base || !base.startsWith(scheme + '://') || endpointKey(base) !== endpointKey(world.worldUrl)) return null;
    return base;
  }
  const https = candidate('https');
  const http = candidate('http');
  const preferred = entryProtocol(world.worldUrl, entries.policy);
  const reason = entries.policy === 'http' || entries.policy === 'https' ? 'handshake' : 'saved';
  const forceHttps = secureOnly || preferred === 'https' || protocol === 'https';
  if (!forceHttps && http) return { targetUrl: http, reason: reason + '-http' };
  if (https) {
    if (secureOnly || protocol === 'https') return { targetUrl: https, reason: 'https' };
    return { targetUrl: https, reason: preferred === 'https' ? reason + '-https' : 'https-only' };
  }
  // 本机双实例联调仅允许显式开启的环回站点。绝不把公网 HTTPS 静默降为 HTTP。
  if (http && secureOnly && preferred !== 'https' && process.env.FEDERATION_ALLOW_PRIVATE === '1' &&
      loopback(new URL(http).hostname)) return { targetUrl: http, reason: 'loopback' };
  if (http) throw problem('HTTPS_REQUIRED', '目标世界没有可用的 HTTPS 入口，无法安全传送');
  throw problem('WORLD_UNAVAILABLE', '目标世界入口暂不可用，请稍后再试', 503);
}

function playerEntry(req, fed, world) {
  // 当前页面协议决定旧版是否可带身份，不改变管理员登记的落地地址。
  const entry = selectEntry(fed, world);
  const dest = new URL(entry.targetUrl);
  const protectedDestination = dest.protocol === 'https:' ||
    (loopback(dest.hostname) && process.env.FEDERATION_ALLOW_PRIVATE === '1');
  return { ...entry, guestOnly: !securePage(req) || !protectedDestination };
}

module.exports = { problem, securePage, checkedUrl, findWorld, selectEntry, playerEntry, loopback };

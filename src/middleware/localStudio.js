'use strict';

const { isLocalMode } = require('../builder/envGuard');

const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);
function localStudio(req) {
  if (!isLocalMode() || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) return false;
  const h = req.headers;
  if (!h.host || h.forwarded || h['x-forwarded-for'] || h['x-real-ip'] || h['x-forwarded-host']) return false;
  if (h['sec-fetch-site'] && h['sec-fetch-site'] !== 'same-origin') return false;
  try {
    const server = new URL(process.env.WORLD_URL);
    const target = new URL(req.protocol + '://' + h.host);
    return loopback.has(server.hostname) && loopback.has(target.hostname)
      && target.host === h.host.toLowerCase()
      && (!h.origin || h.origin === target.origin)
      && (!h.referer || new URL(h.referer).origin === target.origin);
  } catch {
    return false;
  }
}

module.exports = { localStudio };

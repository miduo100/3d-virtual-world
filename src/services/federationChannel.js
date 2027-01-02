'use strict';

// 服务间优先用已验证的 HTTPS。仅有 HTTP 时，使用握手固定的对端公钥
// 封装每次请求的一次性密钥。内层仍由原有的签名、受众和授权检查决定权限。
const crypto = require('node:crypto');
const axios = require('axios');
const { selectEntry, problem } = require('./worldEntry');

function address(fed, peer) {
  try { return selectEntry(fed, peer, 'https', true).targetUrl; }
  catch (e) {
    if (e.code !== 'HTTPS_REQUIRED') throw e;
    return selectEntry(fed, peer).targetUrl;
  }
}

function rsa(key) {
  return { key, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' };
}

function seal(key, label, value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(label));
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64url');
}

function open(key, label, value) {
  const buf = Buffer.from(value, 'base64url');
  if (buf.length < 29) throw new Error('Invalid message');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12), { authTagLength: 16 });
  decipher.setAAD(Buffer.from(label));
  decipher.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8');
}

async function send(peer, base, path, proof, options) {
  const keys = crypto.randomBytes(64);
  const label = peer.worldId + ':' + path;
  const body = {
    key: crypto.publicEncrypt(rsa(peer.publicKey), keys).toString('base64url'),
    box: seal(keys.subarray(0, 32), label, proof)
  };
  const res = await axios.post(base + '/api/federation/v2' + path, body, {
    ...options, maxRedirects: 0
  });
  return JSON.parse(open(keys.subarray(32), label, res.data?.box));
}

function receive(fed, path, body) {
  try {
    if (typeof body?.key !== 'string' || typeof body.box !== 'string' ||
        body.key.length > 1400 || body.box.length > 140000) throw new Error();
    const keys = crypto.privateDecrypt(rsa(fed.privateKey), Buffer.from(body.key, 'base64url'));
    if (keys.length !== 64) throw new Error();
    const label = fed.worldId + ':' + path;
    return {
      proof: open(keys.subarray(0, 32), label, body.box),
      reply: data => ({ box: seal(keys.subarray(32), label, JSON.stringify(data)) })
    };
  } catch {
    throw problem('INVALID_MESSAGE', '世界请求验证失败', 403);
  }
}

module.exports = { address, send, receive };

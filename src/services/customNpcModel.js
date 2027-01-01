/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 */
// 只接受当前 NPC 的配置。禁止重定向、代理转发和自动切换到系统提供商。
const crypto = require('node:crypto');
const dns = require('node:dns');
const https = require('node:https');
const ipaddr = require('ipaddr.js');
const axios = require('axios');

class NpcError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function isPublicAddress(address) {
  if (!ipaddr.isValid(address)) return false;
  const ip = ipaddr.parse(address);
  return ip.range() === 'unicast' && (ip.kind() === 'ipv4' || ip.match(ipaddr.parse('2000::'), 3));
}

function endpointUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new NpcError('请填写有效的模型接口地址'); }
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      (ipaddr.isValid(host) ? !isPublicAddress(host) : !host.includes('.') || /\.(localhost|local|internal)$/.test(host))) {
    throw new NpcError('模型接口须为公网 HTTPS 地址，不能含账号、参数或片段');
  }
  url.pathname = url.pathname.replace(/\/+$/, '');
  if (!url.pathname.endsWith('/chat/completions')) {
    url.pathname = url.pathname.replace(/\/$/, '') + '/chat/completions';
  }
  return url.href;
}

// 在实际建立 TLS 连接的 lookup 阶段检查每个地址，避免预检与请求之间再次解析。
const agent = new https.Agent({
  lookup(hostname, options, done) {
    dns.lookup(hostname, { ...options, all: true }, (error, records) => {
      if (error) return done(error);
      if (!records.length || records.some(item => !isPublicAddress(item.address))) {
        return done(new NpcError('模型地址未解析到公网'));
      }
      if (options.all) return done(null, records);
      return done(null, records[0].address, records[0].family);
    });
  }
});

let derivedKey;
function encryptionKey() {
  const secret = process.env.NPC_ENCRYPTION_KEY || process.env.CONFIG_ENCRYPTION_KEY || process.env.ADMIN_JWT_SECRET;
  if (!secret) throw new NpcError('服务端缺少 NPC 凭证加密配置', 503);
  if (!derivedKey) derivedKey = crypto.scryptSync(secret, 'genesis/custom-npc/key/v1', 32);
  return derivedKey;
}

function sealKey(raw, endpoint) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  cipher.setAAD(Buffer.from(endpoint));
  const ciphertext = Buffer.concat([cipher.update(raw, 'utf8'), cipher.final()]);
  return 'npc1:' + [iv, cipher.getAuthTag(), ciphertext].map(b => b.toString('base64')).join(':');
}

function unsealKey(npc) {
  if (!npc.ai_key) throw new NpcError('请填写该 NPC 的 API Key');
  try {
    const [version, iv, tag, data] = npc.ai_key.split(':');
    if (version !== 'npc1') throw new Error();
    const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(iv, 'base64'));
    decipher.setAAD(Buffer.from(endpointUrl(npc.ai_endpoint)));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString();
  } catch {
    throw new NpcError('该 NPC 的凭证不可用，请重新填写 API Key');
  }
}

async function migrateKeys(db) {
  const result = await db.query("SELECT id, ai_key, ai_endpoint, xmin::text AS revision FROM custom_npcs WHERE COALESCE(ai_key, '') <> '' AND ai_key NOT LIKE 'npc1:%'");
  for (const row of result.rows) {
    let endpoint;
    try { endpoint = endpointUrl(row.ai_endpoint); } catch { endpoint = row.ai_endpoint || ''; }
    await db.query('UPDATE custom_npcs SET ai_key = $1 WHERE id = $2 AND xmin::text = $3',
      [sealKey(row.ai_key, endpoint), row.id, row.revision]);
  }
}

function keyForForm(form, endpoint, previous) {
  const raw = typeof form.ai_key === 'string' ? form.ai_key.trim() : '';
  if (form.clear_key === true) return '';
  if (raw && !/^[•*]+$/.test(raw)) {
    if (!endpoint) throw new NpcError('请先填写模型接口地址');
    if (raw.length > 4096 || !/^[\x21-\x7e]+$/.test(raw)) throw new NpcError('API Key 格式不正确');
    return sealKey(raw, endpointUrl(endpoint));
  }
  if (!previous?.ai_key) return '';
  if (!endpoint || endpointUrl(previous.ai_endpoint) !== endpointUrl(endpoint)) {
    throw new NpcError('更换模型地址后请重新填写或清除 API Key');
  }
  return previous.ai_key;
}

function validateModel(npc) {
  if (!npc.ai_model?.trim() || !npc.ai_endpoint?.trim()) throw new NpcError('请填写模型名称和接口地址');
  endpointUrl(npc.ai_endpoint);
  return unsealKey(npc);
}

async function requestModel(npc, messages, test) {
  const key = validateModel(npc);
  try {
    const response = await axios.post(endpointUrl(npc.ai_endpoint), {
      model: npc.ai_model,
      messages,
      max_tokens: test ? 64 : 500,
      stream: false
    }, {
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      httpsAgent: agent, proxy: false, maxRedirects: 0, maxContentLength: 256 * 1024,
      timeout: 15000, signal: AbortSignal.timeout(15000)
    });
    const answer = response.data?.choices?.[0]?.message?.content;
    if (typeof answer !== 'string' || !answer.trim() || answer.includes(key)) {
      throw new NpcError('模型未返回有效文本，请检查模型和接口格式', 502);
    }
    const used = response.data.usage?.total_tokens;
    const tokens = Number.isSafeInteger(used) && used >= 0 ? used : null;
    return { text: answer.trim().slice(0, 2000), tokens };
  } catch (error) {
    // 不把请求头、上游响应或底层异常传递给客户端与日志。
    if (error instanceof NpcError) throw error;
    const status = error.response?.status;
    if (status === 401 || status === 403) throw new NpcError('模型鉴权失败，请核对 API Key 和权限', 502);
    if (status === 429) throw new NpcError('模型调用受限，请检查额度或稍后重试', 503);
    if (['ECONNABORTED', 'ETIMEDOUT', 'ERR_CANCELED'].includes(error.code)) throw new NpcError('模型响应超时', 504);
    throw new NpcError('模型连接失败，请检查地址、模型名称和服务状态', 502);
  }
}

module.exports = { NpcError, endpointUrl, migrateKeys, keyForForm, validateModel, requestModel };

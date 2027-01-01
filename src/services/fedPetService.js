/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * fedPetService.js —— 宠物跨世界随行（引用式，照 federatedTemplateBundle 的思路）
 *
 * 宠物不随 token 携带本体（token 只放 petRefs 引用），资源一律回源拉：
 *   - fetchFollowBundle(fedSystem, sourceWorldUrl, petIds, req)：目标站回源拉 bundle，
 *     3s 超时 / 30min 缓存 / SSRF 信任表 / 自引用短路（多跳回程不建副本）。
 *   - upsertPetCopy(userId, petData)：落本地副本（origin_* 唯一索引幂等）。
 *
 * 依赖：federationSystem 实例由调用方（routes/federation.js）注入，避免循环依赖。
 */

const axios = require('axios');
const crypto = require('crypto');
const { query } = require('../database/db');
const { endpointKey } = require('./trustedWorldStore');
const petSound = require('./petSoundProfile');

const TIMEOUT_MS = 3000;
const TS_TOLERANCE = 60;
const CACHE_TTL_MS = 30 * 60 * 1000;
const CACHE_MAX = 500;

const _cache = new Map(); // `${endpointKey(base)}|${sortedPetIds}` -> { data, at }

/** 签名原文：`${petIds 排序逗号拼接}|${worldId}|${ts}`（两端逐字节一致） */
function petSignPayload(petIds, worldId, ts) {
  return `${petIds.slice().sort().join(',')}|${worldId}|${ts}`;
}

function signPetRequest(petIds, worldId, ts, privateKey) {
  return crypto.sign('sha256', Buffer.from(petSignPayload(petIds, worldId, ts), 'utf8'), privateKey).toString('base64url');
}

function verifyPetRequest(petIds, worldId, ts, sig, publicKey) {
  try {
    if (!publicKey) return false;
    const normalized = String(sig).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    return crypto.verify('sha256', Buffer.from(petSignPayload(petIds, worldId, ts), 'utf8'), publicKey, Buffer.from(normalized, 'base64url'));
  } catch (e) {
    return false;
  }
}

function findTrustedWorldByUrl(fedSystem, url) {
  const want = endpointKey(String(url || '').trim());
  if (!want) return null;
  for (const w of fedSystem.trustedWorlds.values()) {
    const k = endpointKey(w.worldUrl) || String(w.worldUrl || '');
    if (k === want) return w;
  }
  return null;
}

function isSelfEndpoint(fedSystem, url, req) {
  const want = endpointKey(String(url || '').trim());
  if (!want) return false;
  const selfKey = endpointKey(fedSystem.worldUrl);
  if (selfKey && want === selfKey) return true;
  const hostKey = req && req.get ? endpointKey(`http://${req.get('host') || ''}`) : null;
  return !!(hostKey && want === hostKey);
}

function absolutizeUrl(u, base) {
  if (typeof u !== 'string') return u;
  const s = u.trim();
  if (!s || s === 'null') return u;
  if (/^https?:\/\//i.test(s)) return s;
  const root = base.replace(/\/+$/, '');
  if (s.startsWith('//')) return root.replace(/^https?:/i, '') + s;
  if (s.startsWith('/')) return root + s;
  return root + '/' + s;
}

/** photos / model_url 绝对化（副本存绝对 URL） */
function absolutizePet(pet, base) {
  const p = Object.assign({}, pet);
  p.photos = Array.isArray(pet.photos)
    ? pet.photos.map(ph => ({ slot: ph.slot, full: absolutizeUrl(ph.full, base), thumb: absolutizeUrl(ph.thumb, base) }))
    : [];
  p.model_url = pet.model_url ? absolutizeUrl(pet.model_url, base) : null;
  return p;
}

/**
 * 目标站：回源拉宠物 bundle。
 * 返回 { ok, pets:[...绝对化], sourceWorldUrl } 或 { ok:false, code, error, status }。
 */
async function fetchFollowBundle(fedSystem, sourceWorldUrlRaw, petIds, req) {
  const startedAt = Date.now();
  const ids = (petIds || []).map(x => String(x).trim()).filter(Boolean);
  if (!sourceWorldUrlRaw || !ids.length) {
    return { ok: false, status: 400, code: 'FEDERATION_BAD_REQUEST', error: '缺少 sourceWorldUrl / petIds' };
  }

  const base = sourceWorldUrlRaw.replace(/\/+$/, '');

  // 自引用短路（回程：宠物本就归本世界所有，直接读本地库）
  if (isSelfEndpoint(fedSystem, sourceWorldUrlRaw, req)) {
    const localPets = await loadLocalBundle(ids);
    const abs = localPets.map(p => absolutizePet(p, base));
    console.log(`[FedPet] 自引用，本地命中 ${abs.length} 只宠物`);
    return { ok: true, pets: abs, sourceWorldUrl: base, sourceWorldName: fedSystem.worldName, local: true };
  }

  // SSRF 防护：只允许信任表端点
  const trusted = findTrustedWorldByUrl(fedSystem, sourceWorldUrlRaw);
  if (!trusted) {
    console.warn(`[FedPet] 拒绝回源(未信任端点): ${sourceWorldUrlRaw}`);
    return { ok: false, status: 403, code: 'FEDERATION_SOURCE_UNTRUSTED', error: '该世界不在本世界信任列表中，拒绝回源' };
  }

  // 缓存
  const cacheKey = `${endpointKey(base) || base}|${ids.slice().sort().join(',')}`;
  const cached = _cache.get(cacheKey);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    console.log(`[FedPet] 缓存命中: ${base} (${ids.length} 只)`);
    return { ok: true, ...cached.data, cached: true };
  }

  const worldId = fedSystem.worldId;
  const ts = Math.floor(Date.now() / 1000);
  const sig = signPetRequest(ids, worldId, ts, fedSystem.privateKey);
  const url = `${base}/api/federation/follow-bundle` +
    `?petIds=${encodeURIComponent(ids.join(','))}&worldId=${encodeURIComponent(worldId)}&ts=${ts}&sig=${encodeURIComponent(sig)}`;

  console.log(`[FedPet] 开始回源: ${base} (${ids.length} 只)`);
  let upstream;
  try {
    upstream = await axios.get(url, {
      timeout: TIMEOUT_MS,
      proxy: false,
      validateStatus: (s) => s < 500,
      maxRedirects: 2,
      headers: { 'User-Agent': `Genesis-Federation/${fedSystem.worldId}` }
    });
  } catch (e) {
    const isTimeout = e.code === 'ECONNABORTED' || e.code === 'ETIMEDOUT' || /timeout/i.test(String(e.message));
    console.warn(`[FedPet] 回源失败(${isTimeout ? '超时' : '不可达'}) ${base}: ${e.message}`);
    return { ok: false, status: isTimeout ? 504 : 502, code: isTimeout ? 'FEDERATION_SOURCE_TIMEOUT' : 'FEDERATION_SOURCE_UNREACHABLE', error: isTimeout ? '源世界响应超时' : '源世界不可达' };
  }

  const body = upstream.data || {};
  if (upstream.status !== 200 || !body.success || !Array.isArray(body.pets)) {
    const passThrough = [400, 403, 404, 410, 429].includes(upstream.status) ? upstream.status : 502;
    return { ok: false, status: passThrough, code: body.code || 'FEDERATION_SOURCE_ERROR', error: body.error || `源世界返回 ${upstream.status}` };
  }

  const pets = body.pets.map(p => absolutizePet(p, base));
  const payload = { pets, sourceWorldUrl: base, sourceWorldName: body.sourceWorldName || trusted.worldName || base };
  _cache.set(cacheKey, { data: payload, at: Date.now() });
  if (_cache.size > CACHE_MAX) _cache.delete(_cache.keys().next().value);

  console.log(`[FedPet] 成功: ${pets.length} 只, 耗时 ${Date.now() - startedAt}ms`);
  return { ok: true, ...payload };
}

/** 源站本地读 bundle（building/ready 且未 hidden） */
async function loadLocalBundle(petIds) {
  if (!petIds.length) return [];
  const r = await query(
    `SELECT id, name, message, photos, model_url, model_anims, sound_profile, like_count, pet_count, pos_x, pos_z
       FROM pet_profiles
      WHERE id = ANY($1) AND origin_pet_id IS NULL AND status IN ('building','ready') AND hidden = false`,
    [petIds]
  );
  return r.rows.map(p => ({
    petId: p.id,
    name: p.name,
    message: p.message,
    photos: Array.isArray(p.photos) ? p.photos : [],
    model_url: p.model_url || null,
    sound_profile: petSound.fromWorld(p.sound_profile),
    model_anims: (typeof p.model_anims === 'object' && p.model_anims) ? p.model_anims : null,
    like_count: p.like_count,
    pet_count: p.pet_count,
    pos_x: p.pos_x, pos_z: p.pos_z
  }));
}

/** 目标站落副本（幂等：唯一索引 uq_pets_origin） */
async function upsertPetCopy(userId, petData) {
  const { petId, name, message, photos, model_url, model_anims, originWorldUrl, originWorldName } = petData;
  if (!petId || !originWorldUrl) return { ok: false };
  // 与离场回收并发时也必须原子写入。冲突时保留原落点、收起状态与互动数。
  const proposedId = crypto.randomUUID();
  const pos = await allocWorldPos();
  const result = await query(
    `INSERT INTO pet_profiles (id, user_id, name, message, status, photos, model_url, model_anims,
       pos_x, pos_z, origin_world_url, origin_pet_id, origin_world_name, sound_profile)
     VALUES ($1,$2,$3,$4,'building',$5,$6,$7,$8,$9,$10,$11,$12,$13)
     ON CONFLICT (user_id, origin_world_url, origin_pet_id) WHERE origin_pet_id IS NOT NULL
     DO UPDATE SET name=EXCLUDED.name, message=EXCLUDED.message, photos=EXCLUDED.photos,
       model_url=EXCLUDED.model_url, model_anims=EXCLUDED.model_anims,
       sound_profile=EXCLUDED.sound_profile, updated_at=NOW()
     RETURNING id, updated_at::text AS revision`,
    [proposedId, userId, name, message || null, JSON.stringify(photos || []), model_url || null,
     model_anims ? JSON.stringify(model_anims) : null, pos.x, pos.z, originWorldUrl, petId, originWorldName || null,
     petSound.fromWorld(petData.sound_profile)]
  );
  const { id, revision } = result.rows[0];
  return { ok: true, created: id === proposedId, id, revision };
}

async function allocWorldPos() {
  let sp = { x: 0, z: 0 };
  try {
    const r = await query("SELECT config_value FROM system_config WHERE config_key = 'world_spawn_point' LIMIT 1");
    if (r.rows.length) {
      const v = typeof r.rows[0].config_value === 'string' ? JSON.parse(r.rows[0].config_value) : r.rows[0].config_value;
      if (v && Number.isFinite(Number(v.x))) sp = { x: Number(v.x), z: Number(v.z) };
    }
  } catch (_) {}
  const angle = Math.random() * Math.PI * 2;
  const radius = 4 + Math.random() * 18;
  return { x: Number((sp.x + Math.cos(angle) * radius).toFixed(2)), z: Number((sp.z + Math.sin(angle) * radius).toFixed(2)) };
}

module.exports = {
  fetchFollowBundle,
  upsertPetCopy,
  loadLocalBundle,
  signPetRequest,
  verifyPetRequest,
  findTrustedWorldByUrl,
  isSelfEndpoint,
  absolutizePet,
  absolutizeUrl
};

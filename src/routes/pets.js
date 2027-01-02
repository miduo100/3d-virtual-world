/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * 公共宠物空间 · 一期 玩家端接口 /api/pets
 *
 * 鉴权口径：
 *   - 挂载层 apiWriteGuard.forMount('/api/pets')（MOUNT_DEFAULT '/api/pets'='user'）：
 *     GET 公开放行、写操作走玩家 JWT（authenticateToken 设 req.userId）。
 *   - GET /mine 在路由内再次 authenticateToken（因为 GET 被守卫放行）。
 *   - 互动只计数（like_count / pet_count 各自独立），不存明细、不去重，
 *     仅 5 秒同用户同宠同类型内存节流。
 *   - 对外一律不回 user_id / email。
 */

const express = require('express');
const router = express.Router();
const path = require('path');
const crypto = require('crypto');
const fs = require('fs').promises;
const multer = require('multer');
const sharp = require('sharp');
const { query } = require('../database/db');
const { authenticateToken } = require('../middleware/auth');
const { resolveClientIp } = require('../middleware/clientIp');
const { getBehaviorState } = require('../services/petBehaviorCycleService');
const petVisits = require('../services/petVisitService');
const petSound = require('../services/petSoundProfile');
const { listPublicPets, normalizePhotos, photoUrl } = require('../services/publicPets');
const { canAutoDescribe, describeIfRequested } = require('../services/petAppearance');
const motion = require('../../public/js/petMotion');

// ── 常量 ──────────────────────────────────────────────
const SLOT_WHITELIST = ['front', 'left45', 'right45', 'left', 'right', 'back', 'top'];
const SLOT_FIELDS = SLOT_WHITELIST.map(s => ({ name: 'slot_' + s, maxCount: 1 }));
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;      // 单张 ≤8MB
const MAX_PER_USER = 5;                        // 每人 ≤5 只
const MAX_PENDING = 2;                         // 待审 ≤2
const MAX_PER_IP_DAY = 3;                      // 每 IP 每日 ≤3 新建
const MIN_PHOTOS = 2;                          // 最少 2 槽（正图 + 任意 1 张其它角度）
const INTERACT_THROTTLE_MS = 5000;             // 互动 5s 节流

const UPLOAD_ROOT = path.join(__dirname, '../../public/uploads/pets');

// ── multer：内存接住，sharp 处理后再落盘 ──────────────
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PHOTO_BYTES },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (/\.(jpg|jpeg|png|webp)$/.test(ext)) cb(null, true);
    else cb(new Error('只允许 JPG/PNG/WebP 图片'));
  }
});

// ── 限流：每 IP 每日新建数（内存，进程重启清零，符合一期口径）──────────
const ipDayCounter = new Map(); // ip -> { day, count }

function ipDailyAllow(ip) {
  const today = new Date().toISOString().slice(0, 10);
  const rec = ipDayCounter.get(ip);
  if (!rec || rec.day !== today) {
    ipDayCounter.set(ip, { day: today, count: 1 });
    if (ipDayCounter.size > 10000) ipDayCounter.clear();
    return true;
  }
  if (rec.count >= MAX_PER_IP_DAY) return false;
  rec.count++;
  return true;
}

// ── 互动节流：同用户同宠同类型 5s 内只计一次 ──────────
const interactThrottle = new Map(); // `${userId}|${petId}|${type}` -> ts
function interactThrottled(key) {
  const now = Date.now();
  const last = interactThrottle.get(key);
  if (last && now - last < INTERACT_THROTTLE_MS) return true;
  interactThrottle.set(key, now);
  if (interactThrottle.size > 50000) interactThrottle.clear();
  return false;
}

// ── P1 上传 sharp 并发闸：最多 SHARP_CONCURRENCY 张同时转码，防扎堆打爆 CPU ──
const SHARP_CONCURRENCY = 2;
let sharpActive = 0;
const sharpWaiters = [];
async function withSharpLimit(fn) {
  if (sharpActive >= SHARP_CONCURRENCY) {
    await new Promise(resolve => sharpWaiters.push(resolve));
  }
  sharpActive++;
  try { return await fn(); }
  finally {
    sharpActive--;
    if (sharpWaiters.length) sharpWaiters.shift()();
  }
}

// ── sharp：转 webp（长边 1024）+ 512 中档 + 256 缩略图，剥 EXIF ──────────
const PHOTO_VARIANTS = [
  { suffix: '', size: 1024, quality: 82 },   // full：后台大图 / 下载
  { suffix: '_mid', size: 512, quality: 80 }, // mid：高分屏 / 近距离立牌（P2 DPR 多档）
  { suffix: '_thumb', size: 256, quality: 80 } // thumb：主世界远处立牌
];
async function processPhoto(buf, outDir, slot, petId) {
  await fs.mkdir(outDir, { recursive: true });
  const base = path.join(outDir, slot);
  // rotate() 按 EXIF 方向转正；默认不写 EXIF → 等效剥除
  let aspect = 1;
  for (const v of PHOTO_VARIANTS) {
    await withSharpLimit(() =>
      sharp(buf).rotate().resize({ width: v.size, height: v.size, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: v.quality }).toFile(base + v.suffix + '.webp')
    );
  }
  // 从内存 buffer 读宽高并按 EXIF orientation 修正（不碰已落盘文件，避免 Windows 下 resubmit 覆写句柄冲突）
  try {
    const meta = await sharp(buf).metadata();
    if (meta.width > 0 && meta.height > 0) {
      const swap = meta.orientation >= 5 && meta.orientation <= 8;
      const w = swap ? meta.height : meta.width;
      const h = swap ? meta.width : meta.height;
      aspect = Number((w / h).toFixed(4));
    }
  } catch (_) {}
  return aspect;
}

function rel(petId, slot, suffix) {
  return `/uploads/pets/${petId}/${slot}${suffix || ''}.webp`;
}

// ── 从 req 里收槽位文件，返回 [{slot, buffer}] ──────────
function collectSlots(req) {
  const out = [];
  if (req.files && typeof req.files === 'object') {
    for (const slot of SLOT_WHITELIST) {
      const arr = req.files['slot_' + slot];
      if (arr && arr.length && arr[0] && arr[0].buffer) {
        out.push({ slot, buffer: arr[0].buffer });
      }
    }
  }
  return out;
}

// ── 校验：front 必填 + 最少 2 槽（槽名白名单已由字段名保证）──
function validateSlots(slots) {
  const hasFront = slots.some(s => s.slot === 'front');
  if (!hasFront) return { ok: false, error: '正图（front）必填', code: 400 };
  if (slots.length < MIN_PHOTOS) return { ok: false, error: `至少需要 ${MIN_PHOTOS} 张照片（正图 + 任意其它角度 1 张）`, code: 400 };
  return { ok: true };
}

// ── 落盘并产出 photos JSON ──────────────────────────────
async function writePhotos(petId, slots) {
  const outDir = path.join(UPLOAD_ROOT, petId);
  const photos = [];
  for (const s of slots) {
    const aspect = await processPhoto(s.buffer, outDir, s.slot, petId);
    photos.push({
      slot: s.slot,
      full: rel(petId, s.slot, ''),
      mid: rel(petId, s.slot, '_mid'),
      thumb: rel(petId, s.slot, '_thumb'),
      aspect: aspect
    });
  }
  return photos;
}

// ── 删除一只宠物的文件（照片 + GLB）────────────────────
async function removePetFiles(pet) {
  try {
    await fs.rm(path.join(UPLOAD_ROOT, pet.id), { recursive: true, force: true });
  } catch (_) {}
}

// ── 世界落点分配：出生点周边同心圆随机取点，尽量避开已有点 ──────────
async function allocWorldPos() {
  const sp = await (require('../services/petBehaviorCycleService').getSpawnPoint());
  const cx = sp.x, cz = sp.z;
  const taken = await query('SELECT pos_x, pos_z FROM pet_profiles WHERE pos_x IS NOT NULL AND pos_z IS NOT NULL AND (origin_pet_id IS NULL OR id = ANY($1::uuid[]))', [petVisits.activeIds()]);
  const pts = taken.rows.map(r => ({ x: r.pos_x, z: r.pos_z }));
  for (let i = 0; i < 30; i++) {
    const angle = Math.random() * Math.PI * 2;
    const radius = 4 + Math.random() * 18; // 出生点周边 4~22m
    const x = cx + Math.cos(angle) * radius;
    const z = cz + Math.sin(angle) * radius;
    const tooClose = pts.some(p => Math.hypot(p.x - x, p.z - z) < 1.5);
    if (!tooClose) return { x: Number(x.toFixed(2)), y: 0, z: Number(z.toFixed(2)) };
  }
  return { x: Number((cx + Math.random() * 4 - 2).toFixed(2)), y: 0, z: Number((cz + Math.random() * 4 - 2).toFixed(2)) };
}

// =====================================================================
// GET /world —— 公开：主世界渲染用（building/ready 且未隐藏）
// =====================================================================
// ── 公开：全局微信二维码（无需登录，供个人中心「想升级模型？加微信」弹层读取）──
router.get('/wechat-qr', async (req, res) => {
  try {
    const r = await query("SELECT config_value FROM game_config WHERE config_key = 'pet_wechat_qr'");
    if (!r.rows.length) return res.json({ success: true, url: null });
    const cfg = JSON.parse(r.rows[0].config_value);
    const url = cfg.url ? (photoUrl(cfg.url) + '?v=' + encodeURIComponent(String(cfg.updated_at || ''))) : null;
    res.json({ success: true, url });
  } catch (e) {
    res.json({ success: true, url: null });
  }
});

// 半径筛选要先用全体公开宠物计算队伍和目标，再按当前时间采样。
// 保留 pos_x/z 原锚点，客户端仍需要它们来计算运动。
function radiusOf(params) {
  const x = Number(params.x), z = Number(params.z), r = Number(params.r);
  return [x, z, r].every(Number.isFinite) && r > 0 ? { x, z, r } : null;
}

function petsInRange(pets, behavior, now, { x, z, r }) {
  const plan = motion.buildPlan(pets, behavior);
  return pets.filter(p => {
    const pos = motion.sample(plan, p.id, now);
    return pos && Math.hypot(pos.x - x, pos.z - z) <= r;
  });
}

router.get('/world', async (req, res) => {
  try {
    const [allPets, behavior] = await Promise.all([listPublicPets(), getBehaviorState()]);
    const now = Date.now();
    const range = radiusOf(req.query);
    const pets = range ? petsInRange(allPets, behavior, now, range) : allPets;
    res.set('X-Pet-Time', String(now));
    // P1-a 内容指纹 ETag：任一宠物元数据/点赞/行为变化 → ETag 变 → 全量返回；否则 304 零负载
    const payload = { success: true, pets, behavior };
    const body = JSON.stringify(payload);
    const etag = '"' + crypto.createHash('sha256').update(body).digest('hex').slice(0, 24) + '"';
    res.set('Cache-Control', 'no-cache'); // 协商缓存：每次校验 ETag，变了立刻生效
    res.set('ETag', etag);
    if (req.headers['if-none-match'] === etag) return res.status(304).end();
    res.json(payload);
  } catch (e) {
    console.error('[pets] /world 失败:', e);
    res.status(500).json({ success: false, error: '获取世界宠物失败' });
  }
});

// =====================================================================
// GET /mine —— 玩家 JWT：我的宠物列表
// =====================================================================
router.get('/mine', authenticateToken, async (req, res) => {
  try {
    const r = await query(
      `SELECT id, name, message, appearance, owner_alias, status, hidden, reject_reason, photos, like_count, pet_count,
              pos_x, pos_y, pos_z, origin_world_name, origin_pet_id IS NOT NULL AS visiting, sound_profile, created_at
         FROM pet_profiles
        WHERE user_id = $1 AND (origin_pet_id IS NULL OR id = ANY($2::uuid[]))
        ORDER BY created_at DESC`,
      [req.userId, petVisits.activeIds()]
    );
    let rows = r.rows;
    const range = radiusOf(req.query);
    if (range) {
      const [allPets, behavior] = await Promise.all([listPublicPets(), getBehaviorState()]);
      const nearby = petsInRange(allPets, behavior, Date.now(), range);
      const ids = new Set(nearby.map(p => p.id));
      rows = rows.filter(p => ids.has(p.id));
    }
    const pets = rows.map(p => ({
      id: p.id,
      name: p.name,
      message: p.message || null,
      appearance: p.appearance || null,
      owner_alias: p.owner_alias || null,
      status: p.status,
      hidden: p.hidden,
      reject_reason: p.reject_reason || null,
      sound_profile: p.sound_profile,
      visiting: p.visiting,
      photos: normalizePhotos(p.photos),
      like_count: p.like_count,
      pet_count: p.pet_count,
      pos_x: p.pos_x, pos_y: p.pos_y, pos_z: p.pos_z,
      origin_world_name: p.origin_world_name || null,
      created_at: p.created_at
    }));
    res.json({ success: true, pets, can_auto_describe: await canAutoDescribe() });
  } catch (e) {
    console.error('[pets] /mine 失败:', e);
    res.status(500).json({ success: false, error: '获取我的宠物失败' });
  }
});

// 新增、驳回重传和个人中心编辑共用校验。缺字段保留旧值，显式空串清空。
function readProfile(body = {}, creating = false) {
  const data = {};
  for (const [key, label, limit] of [
    ['name', '名字', 20], ['message', '寄语', 60],
    ['appearance', '外貌', 120], ['owner_alias', '主人称呼', 20]
  ]) {
    if (body[key] === undefined) continue;
    const value = body[key] ?? '';
    if (typeof value !== 'string') return { error: label + '应为文字' };
    const clean = value.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ').trim();
    if (Array.from(clean).length > limit) return { error: label + '最多 ' + limit + ' 字' };
    data[key] = clean;
  }
  if ((creating || data.name !== undefined) && !data.name) return { error: '宠物名字必填' };
  if (body.sound_profile !== undefined && !petSound.valid(body.sound_profile)) return { error: '无效的宠物声音' };
  data.sound = body.sound_profile;
  data.auto = [true, 'true', '1'].includes(body.auto_describe) && !data.appearance;
  return data;
}

// 分离照片和外貌版本。点赞或抚摸不影响识别，换图和人工改写会使先前的识别结果失效。
async function saveProfile(req, id, data, photos) {
  const { name, message, sound, owner_alias, appearance, auto } = data;
  const result = await query(
    `UPDATE pet_profiles SET name=COALESCE($1,name),
       message=CASE WHEN $2::text IS NULL THEN message ELSE NULLIF($2,'') END,
       sound_profile=COALESCE($3,sound_profile),
       owner_alias=CASE WHEN $4::text IS NULL THEN owner_alias ELSE NULLIF($4,'') END,
       appearance=CASE WHEN $5::text IS NULL THEN appearance ELSE NULLIF($5,'') END,
       appearance_revision=appearance_revision + CASE WHEN $6 THEN 1 ELSE 0 END,
       photos=COALESCE($7::jsonb,photos),
       status=CASE WHEN $7::jsonb IS NULL THEN status ELSE 'pending' END,
       reject_reason=CASE WHEN $7::jsonb IS NULL THEN reject_reason ELSE NULL END,
       updated_at=NOW()
     WHERE id=$8 AND user_id=$9 AND origin_pet_id IS NULL
     RETURNING id, status, appearance, appearance_revision`,
    [name, message, sound, owner_alias, photos ? (appearance || '') : (auto ? null : appearance),
     !!photos || auto || appearance !== undefined, photos ? JSON.stringify(photos) : null, id, req.userId]
  );
  const pet = result.rows[0];
  if (!pet) return null;
  const status = auto ? await describeIfRequested(req, pet, UPLOAD_ROOT) : (appearance ? 'manual' : 'skipped');
  return { success: true, pet: { id, status: pet.status }, auto_describe_status: status };
}

// =====================================================================
// POST / —— 玩家 JWT：上传（按槽位 multipart）
// =====================================================================
router.post('/', upload.fields(SLOT_FIELDS), async (req, res) => {
  try {
    const userId = req.userId;
    const data = readProfile(req.body, true);
    if (data.error) return res.status(400).json({ success: false, error: data.error });

    const slots = collectSlots(req);
    const v = validateSlots(slots);
    if (!v.ok) return res.status(v.code).json({ success: false, error: v.error });

    // 限流：每人 ≤5、待审 ≤2、IP 每日 ≤3
    const cnt = await query(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE status='pending')::int AS pending
         FROM pet_profiles WHERE user_id = $1 AND (origin_pet_id IS NULL OR id = ANY($2::uuid[]))`,
      [userId, petVisits.activeIds()]
    );
    if (cnt.rows[0].total >= MAX_PER_USER) {
      return res.status(429).json({ success: false, error: `最多只能上传 ${MAX_PER_USER} 只宠物` });
    }
    if (cnt.rows[0].pending >= MAX_PENDING) {
      return res.status(429).json({ success: false, error: `最多同时有 ${MAX_PENDING} 只待审宠物，请等审核后再传` });
    }
    const ip = resolveClientIp(req);
    if (!ipDailyAllow(ip)) {
      return res.status(429).json({ success: false, error: '今天上传次数已达上限，请明天再来' });
    }

    const inserted = await query(
      `INSERT INTO pet_profiles (user_id, name, message, status, sound_profile)
       VALUES ($1, $2, $3, 'pending', $4) RETURNING id`,
      [userId, data.name, data.message || null, data.sound || 'auto']
    );
    const petId = inserted.rows[0].id;
    const photos = await writePhotos(petId, slots);
    const result = await saveProfile(req, petId, data, photos);
    if (!result) return res.status(404).json({ success: false, error: '宠物不存在' });
    res.json(result);
  } catch (e) {
    if (e && e.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ success: false, error: '单张照片不能超过 8MB' });
    }
    if (e && /只允许/.test(e.message || '')) {
      return res.status(400).json({ success: false, error: e.message });
    }
    console.error('[pets] POST / 失败:', e);
    res.status(500).json({ success: false, error: '上传失败' });
  }
});

// =====================================================================
// PATCH /:id —— 玩家 JWT：改公开资料和声音（仅本人，副本 403）
// =====================================================================
router.patch('/:id', async (req, res) => {
  try {
    const userId = req.userId;
    const r = await query('SELECT * FROM pet_profiles WHERE id = $1', [req.params.id]);
    if (!r.rows.length) return res.status(404).json({ success: false, error: '宠物不存在' });
    const pet = r.rows[0];
    if (pet.user_id !== userId) return res.status(403).json({ success: false, error: '无权操作该宠物' });
    if (pet.origin_pet_id) return res.status(403).json({ success: false, error: '来自其它世界的宠物副本不能修改' });

    const data = readProfile(req.body);
    if (data.error) return res.status(400).json({ success: false, error: data.error });
    const result = await saveProfile(req, pet.id, data);
    if (!result) return res.status(404).json({ success: false, error: '宠物不存在' });
    res.json(result);
  } catch (e) {
    console.error('[pets] PATCH 失败:', e);
    res.status(500).json({ success: false, error: '修改失败' });
  }
});

// =====================================================================
// POST /:id/resubmit —— 玩家 JWT：驳回后重传照片
// =====================================================================
router.post('/:id/resubmit', upload.fields(SLOT_FIELDS), async (req, res) => {
  try {
    const userId = req.userId;
    const r = await query('SELECT * FROM pet_profiles WHERE id = $1', [req.params.id]);
    if (!r.rows.length) return res.status(404).json({ success: false, error: '宠物不存在' });
    const pet = r.rows[0];
    if (pet.user_id !== userId) return res.status(403).json({ success: false, error: '无权操作该宠物' });
    if (pet.origin_pet_id) return res.status(403).json({ success: false, error: '来自其它世界的宠物副本不能修改' });

    const slots = collectSlots(req);
    const v = validateSlots(slots);
    if (!v.ok) return res.status(v.code).json({ success: false, error: v.error });

    const data = readProfile(req.body);
    if (data.error) return res.status(400).json({ success: false, error: data.error });
    const photos = await writePhotos(pet.id, slots);
    const result = await saveProfile(req, pet.id, data, photos);
    if (!result) return res.status(404).json({ success: false, error: '宠物不存在' });
    notifyVisibility(pet, true);
    res.json(result);
  } catch (e) {
    if (e && e.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ success: false, error: '单张照片不能超过 8MB' });
    console.error('[pets] resubmit 失败:', e);
    res.status(500).json({ success: false, error: '重传失败' });
  }
});

// =====================================================================
// 只通知原先可见的宠物离场，不广播未审核条目的 ID。
function notifyVisibility(pet, hidden) {
  if (!['building', 'ready'].includes(pet.status) || !!pet.hidden === hidden) return;
  if (pet.origin_pet_id && !petVisits.isActive(pet.id)) return;
  try {
    require('../websocket/wsServer').broadcastToAll({
      type: 'PET_VISIT_CHANGE', payload: { removed: hidden ? [pet.id] : [], added: !hidden }
    });
  } catch (err) {
    console.warn('[Pets] 名单变化等待轮询同步:', err.message);
  }
}

// POST /:id/hide —— 玩家 JWT：收起外来副本（本地宠物 403）
// =====================================================================
router.post('/:id/hide', async (req, res) => {
  try {
    const userId = req.userId;
    const r = await query('SELECT * FROM pet_profiles WHERE id = $1', [req.params.id]);
    if (!r.rows.length) return res.status(404).json({ success: false, error: '宠物不存在' });
    const pet = r.rows[0];
    if (pet.user_id !== userId) return res.status(403).json({ success: false, error: '无权操作该宠物' });
    if (!pet.origin_pet_id) return res.status(403).json({ success: false, error: '本地宠物不能收起' });
    const hidden = req.body.hidden === true || req.body.hidden === 'true';
    await query('UPDATE pet_profiles SET hidden=$1, updated_at=NOW() WHERE id=$2', [hidden, pet.id]);
    notifyVisibility(pet, hidden);
    res.json({ success: true, hidden });
  } catch (e) {
    console.error('[pets] hide 失败:', e);
    res.status(500).json({ success: false, error: '收起失败' });
  }
});

// =====================================================================
// DELETE /:id —— 玩家 JWT：下架（副本只能收起，不能删）
// =====================================================================
router.delete('/:id', async (req, res) => {
  try {
    const userId = req.userId;
    const r = await query('SELECT * FROM pet_profiles WHERE id = $1', [req.params.id]);
    if (!r.rows.length) return res.status(404).json({ success: false, error: '宠物不存在' });
    const pet = r.rows[0];
    if (pet.user_id !== userId) return res.status(403).json({ success: false, error: '无权操作该宠物' });
    if (pet.origin_pet_id) return res.status(403).json({ success: false, error: '来自其它世界的宠物副本只能在个人中心「收起」' });

    await removePetFiles(pet);
    await query('DELETE FROM pet_profiles WHERE id = $1', [pet.id]);
    notifyVisibility(pet, true);
    res.json({ success: true });
  } catch (e) {
    console.error('[pets] DELETE 失败:', e);
    res.status(500).json({ success: false, error: '删除失败' });
  }
});

// =====================================================================
// POST /:id/interact —— 玩家 JWT：点赞/抚摸（各自独立计数，5s 节流）
// =====================================================================
router.post('/:id/interact', async (req, res) => {
  try {
    const userId = req.userId;
    const type = String(req.body.type || '');
    if (type !== 'like' && type !== 'pet') {
      return res.status(400).json({ success: false, error: 'type 只能是 like 或 pet' });
    }
    const r = await query(
      'SELECT id, like_count, pet_count FROM pet_profiles WHERE id = $1 AND (origin_pet_id IS NULL OR id = ANY($2::uuid[]))',
      [req.params.id, petVisits.activeIds()]
    );
    if (!r.rows.length) return res.status(404).json({ success: false, error: '宠物不存在' });
    const pet = r.rows[0];

    const key = `${userId}|${pet.id}|${type}`;
    const throttled = interactThrottled(key);
    let like = pet.like_count, petc = pet.pet_count;
    if (!throttled) {
      if (type === 'like') {
        like += 1;
        await query('UPDATE pet_profiles SET like_count = like_count + 1, updated_at = NOW() WHERE id = $1', [pet.id]);
      } else {
        petc += 1;
        await query('UPDATE pet_profiles SET pet_count = pet_count + 1, updated_at = NOW() WHERE id = $1', [pet.id]);
      }
    }
    res.json({ success: true, counted: !throttled, like_count: like, pet_count: petc });
  } catch (e) {
    console.error('[pets] interact 失败:', e);
    res.status(500).json({ success: false, error: '互动失败' });
  }
});

module.exports = router;

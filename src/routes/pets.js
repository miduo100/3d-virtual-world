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

// ── P2 可配置 CDN 前缀：数据库只存相对路径，输出层按 PET_CDN_BASE 拼接，
//    将来上 OSS/COS/CDN 只需加一行 .env，无需迁移数据库 ──
const PET_CDN_BASE = String(process.env.PET_CDN_BASE || '').replace(/\/+$/, '');
function photoUrl(relPath) {
  if (!relPath) return relPath;
  return PET_CDN_BASE ? (PET_CDN_BASE + relPath) : relPath;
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
      full: photoUrl(rel(petId, s.slot, '')),
      mid: photoUrl(rel(petId, s.slot, '_mid')),
      thumb: photoUrl(rel(petId, s.slot, '_thumb')),
      aspect: aspect
    });
  }
  return photos;
}

// 输出层：补齐 CDN 前缀 + mid + aspect（老数据回退，兼容）
function normalizePhotos(photos) {
  if (!Array.isArray(photos)) return [];
  return photos.map(ph => {
    const thumb = photoUrl(ph.thumb);
    return {
      slot: ph.slot,
      full: photoUrl(ph.full),
      mid: ph.mid ? photoUrl(ph.mid) : thumb, // 老照片无 mid → 回退 thumb
      thumb: thumb,
      aspect: Number.isFinite(Number(ph.aspect)) && Number(ph.aspect) > 0 ? Number(ph.aspect) : null // 老照片无 aspect → 前端按 1:1 兼容
    };
  });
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

router.get('/world', async (req, res) => {
  try {
    const r = await query(
      `SELECT id, name, message, photos, model_url, model_anims, sound_profile, pos_x, pos_z, pos_y,
              like_count, pet_count, origin_world_name, origin_pet_id IS NOT NULL AS visiting
         FROM pet_profiles
        WHERE status IN ('building','ready') AND hidden = false
          AND (origin_pet_id IS NULL OR id = ANY($1::uuid[]))
        ORDER BY created_at DESC`, [petVisits.activeIds()]
    );
    // P1-c 可选空间裁剪（客户端默认不传，保护行为轮播全量坐标；将来大规模可按视野启用）
    const cx = Number(req.query.x), cz = Number(req.query.z), cr = Number(req.query.r);
    const clip = Number.isFinite(cx) && Number.isFinite(cz) && Number.isFinite(cr) && cr > 0;
    const rows = clip
      ? r.rows.filter(p => p.pos_x != null && p.pos_z != null &&
          (p.pos_x - cx) * (p.pos_x - cx) + (p.pos_z - cz) * (p.pos_z - cz) <= cr * cr)
      : r.rows;
    const pets = rows.map(p => {
      const photos = normalizePhotos(p.photos);
      return {
        id: p.id,
        name: p.name,
        message: p.message || null,
        // 只下发 thumb + mid + aspect（原图宽高比，供立牌按原比例显示），不下发 full 保持轻量
        photos: photos.map(ph => ({ slot: ph.slot, thumb: ph.thumb, mid: ph.mid, aspect: ph.aspect })),
        model_url: photoUrl(p.model_url),
        sound_profile: p.sound_profile,
        model_anims: (typeof p.model_anims === 'object' && p.model_anims) ? p.model_anims : null,
        pos_x: p.pos_x, pos_z: p.pos_z, pos_y: p.pos_y,
        like_count: p.like_count, pet_count: p.pet_count,
        origin_world_name: p.origin_world_name || null,
        visiting: p.visiting || undefined
      };
    });
    const behavior = await getBehaviorState();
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
      `SELECT id, name, message, status, reject_reason, photos, like_count, pet_count,
              pos_x, pos_y, pos_z, origin_world_name, origin_pet_id IS NOT NULL AS visiting, sound_profile, created_at
         FROM pet_profiles
        WHERE user_id = $1 AND (origin_pet_id IS NULL OR id = ANY($2::uuid[]))
        ORDER BY created_at DESC`,
      [req.userId, petVisits.activeIds()]
    );
    const pets = r.rows.map(p => ({
      id: p.id,
      name: p.name,
      message: p.message || null,
      status: p.status,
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
    res.json({ success: true, pets });
  } catch (e) {
    console.error('[pets] /mine 失败:', e);
    res.status(500).json({ success: false, error: '获取我的宠物失败' });
  }
});

// =====================================================================
// POST / —— 玩家 JWT：上传（按槽位 multipart）
// =====================================================================
router.post('/', upload.fields(SLOT_FIELDS), async (req, res) => {
  try {
    const userId = req.userId;
    const name = String(req.body.name || '').trim();
    const message = String(req.body.message || '').trim();
    const agree = String(req.body.agree || '');
    const sound = req.body.sound_profile === undefined ? 'auto' : req.body.sound_profile;
    if (!petSound.valid(sound)) return res.status(400).json({ success: false, error: '无效的宠物声音' });

    if (!name) return res.status(400).json({ success: false, error: '宠物名字必填' });
    if (name.length > 20) return res.status(400).json({ success: false, error: '名字最多 20 字' });
    if (message.length > 60) return res.status(400).json({ success: false, error: '寄语最多 60 字' });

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
      [userId, name, message || null, sound]
    );
    const petId = inserted.rows[0].id;
    const photos = await writePhotos(petId, slots);
    await query('UPDATE pet_profiles SET photos = $1, updated_at = NOW() WHERE id = $2', [JSON.stringify(photos), petId]);

    res.json({ success: true, pet: { id: petId, status: 'pending' } });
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
// PATCH /:id —— 玩家 JWT：改名字/寄语/声音（仅本人，副本 403）
// =====================================================================
router.patch('/:id', async (req, res) => {
  try {
    const userId = req.userId;
    const r = await query('SELECT * FROM pet_profiles WHERE id = $1', [req.params.id]);
    if (!r.rows.length) return res.status(404).json({ success: false, error: '宠物不存在' });
    const pet = r.rows[0];
    if (pet.user_id !== userId) return res.status(403).json({ success: false, error: '无权操作该宠物' });
    if (pet.origin_pet_id) return res.status(403).json({ success: false, error: '来自其它世界的宠物副本不能修改' });

    const name = req.body.name !== undefined ? String(req.body.name).trim() : pet.name;
    const message = req.body.message !== undefined ? String(req.body.message).trim() : (pet.message || '');
    const sound = req.body.sound_profile;
    if (sound !== undefined && !petSound.valid(sound)) return res.status(400).json({ success: false, error: '无效的宠物声音' });
    if (!name || name.length > 20) return res.status(400).json({ success: false, error: '名字必填且最多 20 字' });
    if (message.length > 60) return res.status(400).json({ success: false, error: '寄语最多 60 字' });

    await query(`UPDATE pet_profiles SET name=COALESCE($1,name),
       message=CASE WHEN $2::text IS NULL THEN message ELSE NULLIF($2,'') END,
       sound_profile=COALESCE($3,sound_profile), updated_at=NOW() WHERE id=$4`,
      [req.body.name === undefined ? null : name, req.body.message === undefined ? null : message, sound ?? null, pet.id]);
    res.json({ success: true });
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

    const photos = await writePhotos(pet.id, slots);
    await query(
      `UPDATE pet_profiles SET photos=$1, status='pending', reject_reason=NULL, updated_at=NOW() WHERE id=$2`,
      [JSON.stringify(photos), pet.id]
    );
    res.json({ success: true, pet: { id: pet.id, status: 'pending' } });
  } catch (e) {
    if (e && e.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ success: false, error: '单张照片不能超过 8MB' });
    console.error('[pets] resubmit 失败:', e);
    res.status(500).json({ success: false, error: '重传失败' });
  }
});

// =====================================================================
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

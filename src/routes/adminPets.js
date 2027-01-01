/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * 公共宠物空间 · 一期 后台接口 /api/admin/pets（管理员 JWT，挂载层已认证）
 *
 * 审核（通过→building 照片态进世界）、驳回（必填原因）、GLB 建模（≤10MB + 检动画、
 * 无动画不许置 ready）、坐标、下线、隐藏外来副本、删除、行为轮播配置读写。
 */

const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs').promises;
const multer = require('multer');
const sharp = require('sharp');
const { query } = require('../database/db');
const petVisits = require('../services/petVisitService');
const petSound = require('../services/petSoundProfile');
const { getBehaviorState, ensureConfig, saveConfig, normalize } = require('../services/petBehaviorCycleService');

const UPLOAD_ROOT = path.join(__dirname, '../../public/uploads/pets');
const MAX_GLB_BYTES = 10 * 1024 * 1024; // GLB ≤10MB
// P2 可配置 CDN 前缀：与玩家端 pets.js 一致，数据库存相对路径，输出层拼接
const PET_CDN_BASE = String(process.env.PET_CDN_BASE || '').replace(/\/+$/, '');
function photoUrl(p) { return (p && PET_CDN_BASE) ? (PET_CDN_BASE + p) : p; }
function mapPhotos(photos) {
  return (Array.isArray(photos) ? photos : []).map(ph => ({
    slot: ph.slot,
    full: photoUrl(ph.full),
    mid: ph.mid ? photoUrl(ph.mid) : photoUrl(ph.thumb),
    thumb: photoUrl(ph.thumb),
    aspect: Number.isFinite(Number(ph.aspect)) && Number(ph.aspect) > 0 ? Number(ph.aspect) : null
  }));
}

const uploadGlb = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_GLB_BYTES },
  fileFilter: (req, file, cb) => {
    if (/\.(glb|gltf)$/i.test(path.extname(file.originalname || ''))) cb(null, true);
    else cb(new Error('只允许 GLB 文件'));
  }
});

// 微信二维码：全局一张，PNG/JPG/WEBP ≤2MB，覆盖 public/uploads/pets/wechat-qr.png
const MAX_QR_BYTES = 2 * 1024 * 1024;
const QR_FILE = path.join(UPLOAD_ROOT, 'wechat-qr.png');
const QR_URL = '/uploads/pets/wechat-qr.png';
const QR_CONFIG_KEY = 'pet_wechat_qr';
const uploadQr = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_QR_BYTES },
  fileFilter: (req, file, cb) => {
    if (/^image\/(png|jpeg|jpg|webp)$/i.test(file.mimetype || '') || /\.(png|jpe?g|webp)$/i.test(path.extname(file.originalname || ''))) cb(null, true);
    else cb(new Error('只允许 PNG/JPG/WEBP 图片'));
  }
});
async function getQrConfig() {
  try {
    const r = await query('SELECT config_value FROM game_config WHERE config_key = $1', [QR_CONFIG_KEY]);
    if (!r.rows.length) return { url: null, updated_at: null };
    const cfg = JSON.parse(r.rows[0].config_value);
    return { url: cfg.url || null, updated_at: cfg.updated_at || null };
  } catch (_) { return { url: null, updated_at: null }; }
}
function qrCacheUrl(base, updatedAt) {
  // 用 updated_at 做破缓存参数：换码后 URL 变化，未换则稳定可缓存
  return base ? (photoUrl(base) + '?v=' + encodeURIComponent(String(updatedAt || ''))) : null;
}

// ── GLB 动画检测：读二进制 JSON chunk 的 animations 数组 ──────────
function parseGlbAnimations(buf) {
  try {
    if (buf.length < 20) return { ok: false, anims: [], error: '文件过小' };
    if (buf[0] !== 0x67 || buf[1] !== 0x6c || buf[2] !== 0x54 || buf[3] !== 0x46) { // 'glTF'
      return { ok: false, anims: [], error: '不是有效的 GLB 文件' };
    }
    const jsonLen = buf.readUInt32LE(12);
    if (jsonLen < 8 || jsonLen > 64 * 1024 * 1024) return { ok: false, anims: [], error: 'JSON 块异常' };
    const jsonStr = buf.slice(20, 20 + jsonLen).toString('utf-8');
    const json = JSON.parse(jsonStr);
    const anims = Array.isArray(json.animations) ? json.animations : [];
    return { ok: true, anims: anims.map(a => ({ name: a.name || 'clip', duration: a.duration || 0 })) };
  } catch (e) {
    return { ok: false, anims: [], error: 'GLB 解析失败: ' + e.message };
  }
}

async function getPet(id) {
  const r = await query('SELECT * FROM pet_profiles WHERE id = $1', [id]);
  return r.rows[0] || null;
}

// ── 列表行 → 输出（不回 user_id/email）────────────────────
async function rowToJson(p) {
  const photos = Array.isArray(p.photos) ? p.photos : [];
  const modelAnims = (typeof p.model_anims === 'object' && p.model_anims) ? p.model_anims : null;
  let model_size = null;
  if (p.model_url && !p.origin_world_url) {
    try {
      const abs = path.join(__dirname, '../../public', String(p.model_url).replace(/^\/+/, ''));
      const st = await fs.stat(abs);
      model_size = st.size;
    } catch (_) {}
  }
  return {
    id: p.id,
    name: p.name,
    message: p.message || null,
    status: p.status,
    reject_reason: p.reject_reason || null,
    photos: mapPhotos(photos),
    photo_count: photos.length,
    model_url: photoUrl(p.model_url) || null,
    sound_profile: p.sound_profile,
    model_anims: modelAnims,
    model_anim_count: modelAnims ? Object.keys(modelAnims).length : 0,
    model_size,
    pos_x: p.pos_x, pos_z: p.pos_z, pos_y: p.pos_y,
    like_count: p.like_count, pet_count: p.pet_count,
    origin_world_url: p.origin_world_url || null,
    origin_pet_id: p.origin_pet_id || null,
    origin_world_name: p.origin_world_name || null,
    hidden: p.hidden,
    uploader_username: p.uploader_username || null,
    uploader_nickname: p.uploader_nickname || null,
    created_at: p.created_at,
    reviewed_by: p.reviewed_by, reviewed_at: p.reviewed_at
  };
}

// =====================================================================
// GET/POST/DELETE /wechat-qr —— 全局微信二维码（必须先于 /:id 注册）
// =====================================================================
router.get('/wechat-qr', async (req, res) => {
  try {
    const cfg = await getQrConfig();
    res.json({ success: true, url: qrCacheUrl(cfg.url, cfg.updated_at), updated_at: cfg.updated_at });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

router.post('/wechat-qr', uploadQr.single('qr'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ success: false, error: '请选择二维码图片' });
    // 用 sharp 验真并重编码为 PNG，剥掉 EXIF、防伪装文件
    const buf = await sharp(req.file.buffer).rotate().png().toBuffer();
    await fs.mkdir(UPLOAD_ROOT, { recursive: true });
    await fs.writeFile(QR_FILE, buf);
    const updatedAt = String(Date.now());
    await query(
      `INSERT INTO game_config (config_key, config_value, updated_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (config_key) DO UPDATE SET config_value = $2, updated_at = NOW()`,
      [QR_CONFIG_KEY, JSON.stringify({ url: QR_URL, updated_at: updatedAt })]
    );
    res.json({ success: true, url: qrCacheUrl(QR_URL, updatedAt), updated_at: updatedAt });
  } catch (e) {
    if (e && e.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ success: false, error: '二维码图片不能超过 2MB' });
    res.status(500).json({ success: false, error: e.message });
  }
});

router.delete('/wechat-qr', async (req, res) => {
  try {
    await fs.rm(QR_FILE, { force: true });
    await query('DELETE FROM game_config WHERE config_key = $1', [QR_CONFIG_KEY]);
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// =====================================================================
// GET/PUT /behavior —— 行为轮播配置（必须先于 /:id 注册）
// =====================================================================
router.get('/behavior', async (req, res) => {
  try {
    const st = await getBehaviorState();
    res.json({ success: true, behavior: st });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

router.put('/behavior', async (req, res) => {
  try {
    const body = req.body || {};
    const prev = await ensureConfig();
    const next = normalize({
      enabled: body.enabled !== undefined ? body.enabled : prev.enabled,
      randomOrder: body.randomOrder !== undefined ? body.randomOrder : prev.randomOrder,
      roamRadius: body.roamRadius !== undefined ? body.roamRadius : prev.roamRadius,
      gatherMax: body.gatherMax !== undefined ? body.gatherMax : prev.gatherMax,
      gatherRadius: body.gatherRadius !== undefined ? body.gatherRadius : prev.gatherRadius,
      phases: body.phases !== undefined ? body.phases : prev.phases,
      current_phase_key: prev.current_phase_key,
      last_switch_at: prev.last_switch_at
    });
    // 由关→开：重置计时锚点（同天气：不立刻切）
    if (prev.enabled !== true && next.enabled === true) {
      next.last_switch_at = new Date().toISOString();
    }
    await saveConfig(next);
    res.json({ success: true, behavior: await getBehaviorState() });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// =====================================================================
// GET / —— 列表（status 筛选）
// =====================================================================
router.get('/', async (req, res) => {
  try {
    const status = String(req.query.status || '').trim();
    const visible = 'WHERE (p.origin_pet_id IS NULL OR p.id = ANY($1::uuid[]))';
    const params = [petVisits.activeIds()];
    let where = visible;
    if (status && status !== 'all') {
      where += ' AND p.status = $2';
      params.push(status);
    }
    // P2-c 分页：仅当显式传 page 或 limit 时启用，否则全量返回（向后兼容）
    const hasPage = req.query.page !== undefined || req.query.limit !== undefined;
    const limit = Math.max(1, Math.min(200, parseInt(req.query.limit, 10) || 50));
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    let total = null;
    // 各状态全量计数（供后台 tabs 显示，不受分页影响）
    const cntAll = await query(
      `SELECT status, COUNT(*)::int AS c FROM pet_profiles p ${visible} GROUP BY status`, [params[0]]
    );
    const statusCounts = { pending: 0, building: 0, ready: 0, rejected: 0, all: 0 };
    cntAll.rows.forEach(x => { if (statusCounts[x.status] != null) statusCounts[x.status] = x.c; statusCounts.all += x.c; });
    let sql = `SELECT p.*, u.username AS uploader_username,
              (SELECT c.name FROM characters c WHERE c.user_id = p.user_id ORDER BY c.created_at ASC LIMIT 1) AS uploader_nickname
         FROM pet_profiles p
         LEFT JOIN users u ON u.id = p.user_id
         ${where}
         ORDER BY p.created_at DESC`;
    const qParams = params.slice();
    if (hasPage) {
      const cnt = await query(`SELECT COUNT(*)::int AS total FROM pet_profiles p ${where}`, params);
      total = cnt.rows[0].total;
      sql += ` LIMIT $${qParams.length + 1} OFFSET $${qParams.length + 2}`;
      qParams.push(limit, (page - 1) * limit);
    }
    const r = await query(sql, qParams);
    const rows = [];
    for (const p of r.rows) rows.push(await rowToJson(p));
    res.json({ success: true, pets: rows, total, statusCounts, page: hasPage ? page : undefined, limit: hasPage ? limit : undefined });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// =====================================================================
// GET /:id —— 详情
// =====================================================================
router.get('/:id', async (req, res) => {
  try {
    const r = await query(
      `SELECT p.*, u.username AS uploader_username,
              (SELECT c.name FROM characters c WHERE c.user_id = p.user_id ORDER BY c.created_at ASC LIMIT 1) AS uploader_nickname
         FROM pet_profiles p LEFT JOIN users u ON u.id = p.user_id WHERE p.id = $1
          AND (p.origin_pet_id IS NULL OR p.id = ANY($2::uuid[]))`,
      [req.params.id, petVisits.activeIds()]
    );
    if (!r.rows.length) return res.status(404).json({ success: false, error: '宠物不存在' });
    res.json({ success: true, pet: await rowToJson(r.rows[0]) });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// =====================================================================
// POST /:id/approve —— 通过 → building（分配坐标，立刻照片态进世界）
// =====================================================================
router.post('/:id/approve', async (req, res) => {
  try {
    const pet = await getPet(req.params.id);
    if (!pet) return res.status(404).json({ success: false, error: '宠物不存在' });
    let { pos_x, pos_y, pos_z } = pet;
    if (pos_x == null || pos_z == null) {
      const alloc = await allocPos();
      pos_x = alloc.x; pos_z = alloc.z; pos_y = alloc.y;
    }
    if (pos_y == null) pos_y = 0; // 坐标统一 XYZ；y=0 由客户端贴地逻辑覆盖
    await query(
      `UPDATE pet_profiles SET status='building', pos_x=$1, pos_z=$2, pos_y=$3, reject_reason=NULL,
              reviewed_by=$4, reviewed_at=NOW(), updated_at=NOW() WHERE id=$5`,
      [pos_x, pos_z, pos_y, req.adminUser ? req.adminUser.id : null, pet.id]
    );
    res.json({ success: true, pet: { id: pet.id, status: 'building', pos_x, pos_y, pos_z } });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// 落点分配（世界出生点周边）
async function allocPos() {
  const sp = await require('../services/petBehaviorCycleService').getSpawnPoint();
  const cx = sp.x, cz = sp.z;
  const taken = await query('SELECT pos_x, pos_z FROM pet_profiles WHERE pos_x IS NOT NULL AND pos_z IS NOT NULL AND (origin_pet_id IS NULL OR id = ANY($1::uuid[]))', [petVisits.activeIds()]);
  const pts = taken.rows.map(r => ({ x: r.pos_x, z: r.pos_z }));
  for (let i = 0; i < 30; i++) {
    const angle = Math.random() * Math.PI * 2;
    const radius = 4 + Math.random() * 18;
    const x = cx + Math.cos(angle) * radius;
    const z = cz + Math.sin(angle) * radius;
    if (!pts.some(p => Math.hypot(p.x - x, p.z - z) < 1.5)) {
      return { x: Number(x.toFixed(2)), y: 0, z: Number(z.toFixed(2)) };
    }
  }
  return { x: Number((cx + Math.random() * 4 - 2).toFixed(2)), y: 0, z: Number((cz + Math.random() * 4 - 2).toFixed(2)) };
}

// =====================================================================
// POST /:id/reject —— 驳回（原因必填）
// =====================================================================
router.post('/:id/reject', async (req, res) => {
  try {
    const pet = await getPet(req.params.id);
    if (!pet) return res.status(404).json({ success: false, error: '宠物不存在' });
    const reason = String(req.body.reason || '').trim();
    if (!reason) return res.status(400).json({ success: false, error: '驳回原因必填' });
    if (reason.length > 200) return res.status(400).json({ success: false, error: '驳回原因最多 200 字' });
    await query(
      `UPDATE pet_profiles SET status='rejected', reject_reason=$1, reviewed_by=$2, reviewed_at=NOW(), updated_at=NOW() WHERE id=$3`,
      [reason, req.adminUser ? req.adminUser.id : null, pet.id]
    );
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// =====================================================================
// POST /:id/model —— 上传/替换 GLB（检动画；无动画 400 不改状态）
// body: animMap JSON + ready=1（置 ready）
// =====================================================================
router.post('/:id/model', uploadGlb.single('model'), async (req, res) => {
  try {
    const pet = await getPet(req.params.id);
    if (!pet) return res.status(404).json({ success: false, error: '宠物不存在' });

    // ── 分支 1：无文件 → 只更新 animMap / 标记完成（复用已上传的 GLB）──
    if (!req.file || !req.file.buffer) {
      const markReady = String(req.body.ready) === '1' || String(req.body.ready) === 'true';
      if (markReady && !pet.model_url) {
        return res.status(400).json({ success: false, error: '尚未上传 GLB 模型，不能标记完成' });
      }
      let animMap = (pet.model_anims && typeof pet.model_anims === 'object') ? pet.model_anims : null;
      if (req.body.animMap) {
        try { const am = JSON.parse(req.body.animMap); if (am && typeof am === 'object') animMap = am; } catch (_) {}
      }
      const newStatus = markReady ? 'ready' : 'building';
      await query(
        `UPDATE pet_profiles SET model_anims=$1, status=$2, updated_at=NOW() WHERE id=$3`,
        [animMap ? JSON.stringify(animMap) : null, newStatus, pet.id]
      );
      return res.json({ success: true, status: newStatus, model_anims: animMap });
    }

    // ── 分支 2：有文件 → 上传 + 检测动画 ──
    const parsed = parseGlbAnimations(req.file.buffer);
    if (!parsed.ok) {
      return res.status(400).json({ success: false, error: parsed.error, anims: [] });
    }
    if (parsed.anims.length === 0) {
      return res.status(400).json({ success: false, error: '该 GLB 没有动画，不能用于建模（请上传带动画的模型）', anims: [] });
    }

    const outDir = path.join(UPLOAD_ROOT, pet.id);
    await fs.mkdir(outDir, { recursive: true });
    await fs.writeFile(path.join(outDir, 'model.glb'), req.file.buffer);

    let animMap = null;
    if (req.body.animMap) {
      try { animMap = JSON.parse(req.body.animMap); } catch (_) { animMap = null; }
    }
    // 未显式给映射时，自动猜：名含 idle → idle，名含 run/walk → run
    if (!animMap || typeof animMap !== 'object') {
      animMap = {};
      for (const a of parsed.anims) {
        const n = String(a.name || '').toLowerCase();
        if (!animMap.idle && /idle|stand|wait/.test(n)) animMap.idle = a.name;
        else if (!animMap.run && /run|walk|move/.test(n)) animMap.run = a.name;
      }
      if (!animMap.idle && parsed.anims.length) animMap.idle = parsed.anims[0].name;
    }

    const modelUrl = `/uploads/pets/${pet.id}/model.glb`;
    const markReady = String(req.body.ready) === '1' || String(req.body.ready) === 'true';
    const newStatus = markReady ? 'ready' : 'building';

    await query(
      `UPDATE pet_profiles SET model_url=$1, model_anims=$2, status=$3, updated_at=NOW() WHERE id=$4`,
      [modelUrl, JSON.stringify(animMap), newStatus, pet.id]
    );
    res.json({ success: true, anims: parsed.anims, model_url: modelUrl, status: newStatus, model_anims: animMap });
  } catch (e) {
    if (e && e.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ success: false, error: 'GLB 不能超过 10MB' });
    res.status(500).json({ success: false, error: e.message });
  }
});

// =====================================================================
// DELETE /:id/model —— 删除 GLB（回照片态 building）
// =====================================================================
router.delete('/:id/model', async (req, res) => {
  try {
    const pet = await getPet(req.params.id);
    if (!pet) return res.status(404).json({ success: false, error: '宠物不存在' });
    try { await fs.rm(path.join(UPLOAD_ROOT, pet.id, 'model.glb'), { force: true }); } catch (_) {}
    await query(`UPDATE pet_profiles SET model_url=NULL, model_anims=NULL, status='building', updated_at=NOW() WHERE id=$1`, [pet.id]);
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// =====================================================================
// PUT /:id/sound —— 本地宠物可选声音，外来副本随源世界
// =====================================================================
router.put('/:id/sound', async (req, res) => {
  try {
    const profile = req.body?.sound_profile;
    if (!petSound.valid(profile)) return res.status(400).json({ success: false, error: '无效的宠物声音' });
    const changed = await query(
      'UPDATE pet_profiles SET sound_profile=$1, updated_at=NOW() WHERE id=$2 AND origin_pet_id IS NULL RETURNING id',
      [profile, req.params.id]
    );
    if (!changed.rows.length) return res.status(404).json({ success: false, error: '未找到可修改的本地宠物' });
    res.json({ success: true, sound_profile: profile });
  } catch (e) {
    res.status(500).json({ success: false, error: '保存宠物声音失败' });
  }
});

// PUT /:id/pos —— 改坐标
router.put('/:id/pos', async (req, res) => {
  try {
    const pet = await getPet(req.params.id);
    if (!pet) return res.status(404).json({ success: false, error: '宠物不存在' });
    const x = Number(req.body.x), z = Number(req.body.z);
    const y = req.body.y !== undefined && req.body.y !== '' ? Number(req.body.y) : (pet.pos_y != null ? Number(pet.pos_y) : 0);
    if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(y)) return res.status(400).json({ success: false, error: '坐标 x/y/z 必填数字' });
    await query('UPDATE pet_profiles SET pos_x=$1, pos_y=$2, pos_z=$3, updated_at=NOW() WHERE id=$4', [x, y, z, pet.id]);
    res.json({ success: true, pos_x: x, pos_y: y, pos_z: z });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// =====================================================================
// POST /:id/offline —— 下线（ready→building，回照片态）
// =====================================================================
router.post('/:id/offline', async (req, res) => {
  try {
    const pet = await getPet(req.params.id);
    if (!pet) return res.status(404).json({ success: false, error: '宠物不存在' });
    await query(`UPDATE pet_profiles SET status='building', updated_at=NOW() WHERE id=$1`, [pet.id]);
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// =====================================================================
// POST /:id/hide —— 隐藏外来副本（本地宠物禁用）
// =====================================================================
router.post('/:id/hide', async (req, res) => {
  try {
    const pet = await getPet(req.params.id);
    if (!pet) return res.status(404).json({ success: false, error: '宠物不存在' });
    if (!pet.origin_pet_id) return res.status(403).json({ success: false, error: '本地宠物不能隐藏' });
    const hidden = req.body.hidden === true || req.body.hidden === 'true';
    await query('UPDATE pet_profiles SET hidden=$1, updated_at=NOW() WHERE id=$2', [hidden, pet.id]);
    res.json({ success: true, hidden });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// =====================================================================
// DELETE /:id —— 删除（照片 + GLB 一起清）
// =====================================================================
router.delete('/:id', async (req, res) => {
  try {
    const pet = await getPet(req.params.id);
    if (!pet) return res.status(404).json({ success: false, error: '宠物不存在' });
    try { await fs.rm(path.join(UPLOAD_ROOT, pet.id), { recursive: true, force: true }); } catch (_) {}
    await query('DELETE FROM pet_profiles WHERE id = $1', [pet.id]);
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

module.exports = router;

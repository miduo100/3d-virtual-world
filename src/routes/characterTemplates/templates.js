/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 */
/**
 * characterTemplates 角色模板 API 模块
 * 包含：角色模板 CRUD、技能管理、音频/动画配置等 API
 */

const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs').promises;
const { query } = require('../../database/db');
const { fileHash } = require('./utils');
const { upload, uploadSound, uploadSkillAnim } = require('./uploads');
const { compressCharGlb } = require('./charTextureCompress');
// ★ 音效落盘统一入口（上传压缩规则与 AI 入库、编辑器另存共用）
const soundStore = require('../soundStore');

// GET /api/character-templates  获取所有模板（公开接口）
router.get('/', async (req, res) => {
  try {
    const { access_level, character_role } = req.query;
    let sql = `
      SELECT ct.*, ct.created_by_name as creator_name,
             COUNT(ts.id) as skill_count
      FROM character_templates ct
      LEFT JOIN template_skills ts ON ct.id = ts.template_id
    `;
    const params = [];
    const conditions = [];
    if (access_level) { params.push(access_level); conditions.push(`ct.access_level = $${params.length}`); }
    if (character_role) { params.push(character_role); conditions.push(`ct.character_role = $${params.length}`); }
    if (conditions.length) sql += ' WHERE ' + conditions.join(' AND ');
    sql += ' GROUP BY ct.id ORDER BY ct.sort_order, ct.created_at DESC';

    const result = await query(sql, params);
    res.json({ templates: result.rows });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: '获取模板列表失败' });
  }
});

// GET /api/character-templates/:id  获取模板详情（含技能）
router.get('/:id', async (req, res, next) => {
  try {
    // 【修复路由冲突】排除子模块路径，让后续中间件处理
    // 这些路径由 weaponsRouter、extrasRouter 等专门处理
    const excludedPaths = ['weapons', 'world-rules', 'weather', 'anim-library'];
    if (excludedPaths.includes(req.params.id.toLowerCase())) {
      // 调用 next() 传递给下一个中间件，而不是返回 404
      return next('route');
    }

    // 检查ID格式是否为UUID
    const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (!idPattern.test(req.params.id)) {
      // 不是有效UUID，也传递给下一个中间件处理
      return next('route');
    }
    
    const tmpl = await query('SELECT * FROM character_templates WHERE id = $1', [req.params.id]);
    if (!tmpl.rows.length) return res.status(404).json({ error: '模板不存在' });

    // 老数据可能是字符串，新数据通常已由 pg 解析为对象。
    const template = { ...tmpl.rows[0] };
    for (const key of ['anim_sounds', 'weapon_sounds', 'weapon_config', 'calibration_config',
                       'weapon_socket_config', 'bone_mapping_config', 'fit_config']) {
      if (typeof template[key] === 'string') {
        try { template[key] = JSON.parse(template[key]); }
        catch { template[key] = null; }
      }
    }
    template.is_calibrated = Boolean(template.is_calibrated);
    template.calibration_version = template.calibration_version || 1;

    // 若模板绑定了 weapon_id，从 weapons 表读取武器完整配置，优先覆盖旧 weapon_config
    if (template.weapon_id) {
      try {
        const wRes = await query('SELECT id, name, weapon_type, glb_url, config FROM weapons WHERE id=$1 AND is_active=TRUE', [template.weapon_id]);
        if (wRes.rows.length) {
          const w = wRes.rows[0];
          const wConfig = w.config ? (typeof w.config === 'string' ? JSON.parse(w.config) : w.config) : {};
          // 将武器表的 config 合并进 weapon_config，武器表数据优先
          template.weapon_config = Object.assign({}, template.weapon_config || {}, wConfig, {
            weapon_id: w.id,
            weapon_name: w.name,
            weapon_type: w.weapon_type,
            glb_url: w.glb_url || null,
          });
          console.log(`[admin-templates] 模板 ${template.name} 武器配置已从武器库同步:`, template.weapon_config);
        }
      } catch (wErr) {
        console.error(`[admin-templates] 读取武器配置失败:`, wErr.message);
      }
    }

    const skills = await query(
      'SELECT * FROM template_skills WHERE template_id = $1 ORDER BY sort_order, created_at',
      [req.params.id]
    );
    res.json({ template, skills: skills.rows });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: '获取模板详情失败' });
  }
});

// POST /api/character-templates  创建模板（含 GLB 上传）
const animFields = ['anim_idle','anim_walk','anim_run','anim_jump','anim_attack1','anim_attack2','anim_attack3','anim_hit','anim_death',
  'anim_turn_left','anim_turn_right','anim_attack_stab','anim_attack_slash','anim_attack_swing','anim_attack_uppercut','anim_sheath','anim_draw_sword'];
const templateFiles = ['glb_file', 'thumbnail', ...animFields].map(name => ({ name, maxCount: 1 }));

router.post('/', upload.fields(templateFiles), async (req, res) => {
  try {
    const { name, description, access_level, character_role, is_default, sort_order,
            model_source_platform, auto_bone_map } = req.body;
    if (!name) return res.status(400).json({ error: '模板名称不能为空' });

    // ===== 处理平台信息和骨骼映射配置 =====
    let bone_mapping_config_value = '{}';
    if (model_source_platform && model_source_platform !== 'manual' && auto_bone_map) {
      try {
        const parsed = typeof auto_bone_map === 'string' ? JSON.parse(auto_bone_map) : auto_bone_map;
        // 优先使用前端传入的 auto_bone_map（包含完整映射）
        bone_mapping_config_value = JSON.stringify({
          platform: parsed.platform || model_source_platform,
          rightHand: parsed.rightHand || null,
          camera: parsed.camera || null,
          rootBone: parsed.rootBone || null,
          fullMap: parsed.fullMap || {},
          defaults: parsed.defaults || {},
        });
        console.log('[templates] 模板 ' + name + ' 来自平台: ' + model_source_platform);
      } catch (e) {
        console.warn('[templates] 解析auto_bone_map失败:', e.message);
      }
    } else if (req.body.bone_mapping_config) {
      // 回退：使用直接传入的 bone_mapping_config
      bone_mapping_config_value = typeof req.body.bone_mapping_config === 'string'
        ? req.body.bone_mapping_config
        : JSON.stringify(req.body.bone_mapping_config);
    }

    let glb_url = null, glb_hash = null, thumbnail_url = null;
    let anim_idle_url = null, anim_walk_url = null, anim_run_url = null;
    let anim_jump_url = null, anim_attack1_url = null, anim_attack2_url = null, anim_attack3_url = null;
    let anim_hit_url = null, anim_death_url = null;
    let anim_turn_left_url = null, anim_turn_right_url = null;
    let anim_attack_stab_url = null, anim_attack_slash_url = null;
    let anim_attack_swing_url = null, anim_attack_uppercut_url = null;
    let anim_sheath_url = null, anim_draw_sword_url = null;

    if (req.files?.glb_file?.[0]) {
      const f = req.files.glb_file[0];
      glb_url = `/uploads/character-templates/${f.filename}`;
      // 角色模板纹理压缩（4K→2K），失败自动跳过、不阻断上传
      await compressCharGlb(f.path, 'char-template-create');
      // 压缩后再算 hash，保证 glb_hash 与磁盘上的最终文件一致
      glb_hash = await fileHash(f.path);
    }
    if (req.files?.thumbnail?.[0]) {
      const t = req.files.thumbnail[0];
      thumbnail_url = `/uploads/character-templates/${t.filename}`;
    }
    const animUrls = {};
    for (const field of animFields) {
      if (req.files?.[field]?.[0]) {
        animUrls[field] = `/uploads/character-templates/${req.files[field][0].filename}`;
      } else {
        animUrls[field] = null;
      }
    }
    anim_idle_url    = animUrls.anim_idle;
    anim_walk_url    = animUrls.anim_walk;
    anim_run_url     = animUrls.anim_run;
    anim_jump_url    = animUrls.anim_jump;
    anim_attack1_url = animUrls.anim_attack1;
    anim_attack2_url = animUrls.anim_attack2;
    anim_attack3_url = animUrls.anim_attack3;
    anim_hit_url     = animUrls.anim_hit;
    anim_death_url   = animUrls.anim_death;
    anim_turn_left_url      = animUrls.anim_turn_left;
    anim_turn_right_url     = animUrls.anim_turn_right;
    anim_attack_stab_url    = animUrls.anim_attack_stab;
    anim_attack_slash_url   = animUrls.anim_attack_slash;
    anim_attack_swing_url   = animUrls.anim_attack_swing;
    anim_attack_uppercut_url= animUrls.anim_attack_uppercut;
    anim_sheath_url         = animUrls.anim_sheath;
    anim_draw_sword_url     = animUrls.anim_draw_sword;

    const result = await query(
      `INSERT INTO character_templates
        (name, description, glb_url, glb_hash, thumbnail_url,
         anim_idle_url,
         anim_walk_url, anim_run_url, anim_jump_url,
         anim_attack1_url, anim_attack2_url, anim_attack3_url,
         anim_hit_url, anim_death_url,
         anim_turn_left_url, anim_turn_right_url,
         anim_attack_stab_url, anim_attack_slash_url,
         anim_attack_swing_url, anim_attack_uppercut_url,
         anim_sheath_url, anim_draw_sword_url,
         access_level, character_role, is_default, sort_order, created_by_admin_id, created_by_name,
         fit_config, calibration_config, weapon_socket_config, bone_mapping_config, is_calibrated, calibrated_at, calibration_version,
         model_source_platform)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36)
       RETURNING *`,
      [
        name, description || null,
        glb_url, glb_hash, thumbnail_url,
        anim_idle_url,
        anim_walk_url, anim_run_url, anim_jump_url,
        anim_attack1_url, anim_attack2_url, anim_attack3_url,
        anim_hit_url, anim_death_url,
        anim_turn_left_url, anim_turn_right_url,
        anim_attack_stab_url, anim_attack_slash_url,
        anim_attack_swing_url, anim_attack_uppercut_url,
        anim_sheath_url, anim_draw_sword_url,
        access_level || 'public',
        character_role || 'player',
        is_default === 'true' || is_default === true,
        parseInt(sort_order) || 0,
        req.adminUser?.id || null,
        req.adminUser?.username || null,
        req.body.fit_config ? (typeof req.body.fit_config === 'string' ? req.body.fit_config : JSON.stringify(req.body.fit_config)) : '{}',
        req.body.calibration_config ? (typeof req.body.calibration_config === 'string' ? req.body.calibration_config : JSON.stringify(req.body.calibration_config)) : '{}',
        req.body.weapon_socket_config ? (typeof req.body.weapon_socket_config === 'string' ? req.body.weapon_socket_config : JSON.stringify(req.body.weapon_socket_config)) : '{}',
        bone_mapping_config_value,
        req.body.is_calibrated === 'true' || req.body.is_calibrated === true,
        req.body.calibrated_at ? new Date(req.body.calibrated_at) : null,
        parseInt(req.body.calibration_version) || 1,
        model_source_platform || null
      ]
    );

    if (result.rows[0].is_default) {
      await query('UPDATE character_templates SET is_default = FALSE WHERE id != $1', [result.rows[0].id]);
    }

    res.json({ success: true, template: result.rows[0] });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: '创建模板失败: ' + e.message });
  }
});

// 仅更新本次提交的列。changes 的键只能来自下方固定字段列表，不能直接传入 req.body。
// 不把查询得到的旧行写回，避免较慢的文件上传覆盖期间其他分区保存的内容。
async function updateTemplate(id, changes, returning = '*') {
  const columns = Object.keys(changes);
  const setters = columns.map((key, i) => `${key} = $${i + 1}`);
  setters.push('updated_at = CURRENT_TIMESTAMP');
  const result = await query(
    `UPDATE character_templates SET ${setters.join(', ')} WHERE id = $${columns.length + 1} RETURNING ${returning}`,
    [...Object.values(changes), id]
  );
  return result.rows[0];
}

function jsonField(value) {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

// PUT /api/character-templates/:id  资料、动作等分区独立更新，兼容原有整表提交。
router.put('/:id', upload.fields(templateFiles), async (req, res, next) => {
  try {
    if (['weapons', 'world-rules', 'weather', 'anim-library'].includes(req.params.id.toLowerCase())) {
      return next('route');
    }
    const { id } = req.params;
    const body = req.body || {};
    const changes = {};
    for (const field of ['name', 'access_level', 'character_role', 'anim_mode']) {
      if (body[field]) changes[field] = body[field];
    }
    if (body.description != null) changes.description = body.description;
    for (const field of ['model_source_platform', 'selected_anim_platform']) {
      if (body[field] !== undefined) changes[field] = body[field];
    }
    for (const field of ['is_default', 'is_active', 'is_calibrated']) {
      if (body[field] != null) changes[field] = body[field] === true || body[field] === 'true';
    }
    const order = Number.parseInt(body.sort_order, 10);
    if (Number.isInteger(order)) changes.sort_order = order;
    if (body.calibrated_at) changes.calibrated_at = new Date(body.calibrated_at);
    const version = Number.parseInt(body.calibration_version, 10);
    if (version > 0) changes.calibration_version = version;
    for (const field of ['weapon_config', 'bone_map', 'fit_config', 'calibration_config',
                         'weapon_socket_config', 'bone_mapping_config']) {
      if (body[field]) changes[field] = jsonField(body[field]);
    }

    // 清空仅解除本模板引用。动作库和其他模板可能仍引用同一文件，
    // 实际文件由维护工具 adminMaintenanceCharAssets 核对引用后清理。
    const clearSet = new Set(String(body.clear_fields || '').split(',').map(s => s.trim()));
    for (const { name } of templateFiles) {
      const file = req.files?.[name]?.[0];
      if (!file && !clearSet.has(name)) continue;
      const column = name === 'glb_file' ? 'glb_url' : name + '_url';
      changes[column] = file ? `/uploads/character-templates/${file.filename}` : null;
      if (name === 'glb_file') {
        if (file) await compressCharGlb(file.path, 'char-template-update');
        changes.glb_hash = file ? await fileHash(file.path) : null;
      }
    }

    const template = await updateTemplate(id, changes);
    if (!template) return res.status(404).json({ error: '模板不存在' });
    if (changes.is_default) {
      await query('UPDATE character_templates SET is_default = FALSE WHERE id != $1', [id]);
    }
    res.json({ success: true, template });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: '更新模板失败: ' + e.message });
  }
});

// PUT /api/character-templates/:id/bone-map  单独保存骨骼映射（骨骼绑定Tab专用）
router.put('/:id/bone-map', async (req, res) => {
  try {
    const { id } = req.params;
    const { bone_map } = req.body;
    if (!bone_map) return res.status(400).json({ error: '缺少 bone_map 参数' });
    const bm = typeof bone_map === 'string' ? JSON.parse(bone_map) : bone_map;
    const result = await query(
      'UPDATE character_templates SET bone_map=$1, updated_at=CURRENT_TIMESTAMP WHERE id=$2 RETURNING id,name,bone_map',
      [JSON.stringify(bm), id]
    );
    if (!result.rows.length) return res.status(404).json({ error: '模板不存在' });
    res.json({ success: true, bone_map: result.rows[0].bone_map });
  } catch (e) {
    res.status(500).json({ error: '保存骨骼映射失败: ' + e.message });
  }
});

// PUT /api/character-templates/:id/anim-sounds  保存动作音效配置
// Body: { anim_sounds: { walk: '/uploads/...mp3', run: '...', ... } }
router.put('/:id/anim-sounds', async (req, res) => {
  try {
    const { id } = req.params;
    const { anim_sounds } = req.body;
    if (!anim_sounds) return res.status(400).json({ error: '缺少 anim_sounds 参数' });
    const sounds = typeof anim_sounds === 'string' ? JSON.parse(anim_sounds) : anim_sounds;
    const result = await query(
      'UPDATE character_templates SET anim_sounds=$1, updated_at=CURRENT_TIMESTAMP WHERE id=$2 RETURNING id,name,anim_sounds',
      [JSON.stringify(sounds), id]
    );
    if (!result.rows.length) return res.status(404).json({ error: '模板不存在' });
    res.json({ success: true, anim_sounds: result.rows[0].anim_sounds });
  } catch (e) {
    res.status(500).json({ error: '保存动作音效失败: ' + e.message });
  }
});

// PUT /api/character-templates/:id/weapon-sounds  保存武器音效配置
// Body: { weapon_sounds: { equip_hum: '...', swing: '...', hit_impact: '...' } }
router.put('/:id/weapon-sounds', async (req, res) => {
  try {
    const { id } = req.params;
    const { weapon_sounds } = req.body;
    if (!weapon_sounds) return res.status(400).json({ error: '缺少 weapon_sounds 参数' });
    const sounds = typeof weapon_sounds === 'string' ? JSON.parse(weapon_sounds) : weapon_sounds;
    const result = await query(
      'UPDATE character_templates SET weapon_sounds=$1, updated_at=CURRENT_TIMESTAMP WHERE id=$2 RETURNING id,name,weapon_sounds',
      [JSON.stringify(sounds), id]
    );
    if (!result.rows.length) return res.status(404).json({ error: '模板不存在' });
    res.json({ success: true, weapon_sounds: result.rows[0].weapon_sounds });
  } catch (e) {
    res.status(500).json({ error: '保存武器音效失败: ' + e.message });
  }
});

// POST /api/character-templates/upload-sound  上传单个音频文件
// multipart: sound_file
// Returns: { url: '/uploads/character-templates/sounds/sound-xxx.mp3', compressed: true, ... }
// ★ 2026-11-03：上传后自动压缩（WAV → MP3 单声道 32kbps）。
//   压缩规则集中在 soundStore.js，与 AI 入库、编辑器另存共用一套判定。
//   压缩失败或无收益 → 保留原文件，不阻断上传。
router.post('/upload-sound', uploadSound.single('sound_file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: '请上传音频文件' });
    const stored = await soundStore.storeSound(req.file.path, {
      hint: req.file.originalname,
      keepOriginal: true,   // 原件挪到 .origin/ 子目录（不在资产清单扫描范围内）
    });
    if (!stored.ok) {
      // 存储层失败：退回「原样落盘」，至少让上传成功
      const relUrl = '/uploads/character-templates/sounds/' + req.file.filename;
      return res.json({
        success: true, url: relUrl, filename: req.file.filename, size: req.file.size,
        compressed: false, reason: stored.reason || '存储异常，已保留原文件',
      });
    }
    res.json({
      success: true,
      url: stored.url,
      filename: stored.filename,
      size: stored.size,
      compressed: stored.compressed,
      originalUrl: stored.originalUrl || null,
      originalSize: stored.originalSize || null,
      ratio: stored.ratio || null,
      sampleRate: stored.sampleRate || null,
      reason: stored.reason || null,
    });
  } catch (e) {
    res.status(500).json({ error: '音频上传失败: ' + e.message });
  }
});

// POST /api/character-templates/skills/:skillId/upload-sound  上传技能激发音效
router.post('/skills/:skillId/upload-sound', uploadSound.single('sound_file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: '请上传音频文件' });
    const { skillId } = req.params;
    const stored = await soundStore.storeSound(req.file.path, {
      hint: req.file.originalname,
      keepOriginal: true,
    });
    const relUrl = stored.ok ? stored.url : ('/uploads/character-templates/sounds/' + req.file.filename);
    const volume = parseFloat(req.body.volume) || 0.8;
    const result = await query(
      'UPDATE template_skills SET fx_sound_url=$1, fx_sound_volume=$2 WHERE id=$3 RETURNING id,skill_name,fx_sound_url,fx_sound_volume',
      [relUrl, volume, skillId]
    );
    if (!result.rows.length) return res.status(404).json({ error: '技能不存在' });
    res.json({
      success: true, skill: result.rows[0],
      compressed: stored.compressed, size: stored.size, ratio: stored.ratio || null,
    });
  } catch (e) {
    res.status(500).json({ error: '技能音效上传失败: ' + e.message });
  }
});

// DELETE /api/character-templates/:id  删除模板
router.delete('/:id', async (req, res, next) => {
  try {
    // 【修复路由冲突】排除子模块路径
    const excludedPaths = ['weapons', 'world-rules', 'weather', 'anim-library'];
    if (excludedPaths.includes(req.params.id.toLowerCase())) {
      return next('route');
    }

    const { id } = req.params;
    const existing = await query('SELECT * FROM character_templates WHERE id = $1', [id]);
    if (!existing.rows.length) return res.status(404).json({ error: '模板不存在' });

    const old = existing.rows[0];
    // 删除文件
    [old.glb_url, old.thumbnail_url,
     old.anim_idle_url, old.anim_walk_url, old.anim_run_url,
     old.anim_jump_url, old.anim_attack1_url, old.anim_attack2_url, old.anim_attack3_url,
     old.anim_hit_url, old.anim_death_url,
     old.anim_turn_left_url, old.anim_turn_right_url,
     old.anim_attack_stab_url, old.anim_attack_slash_url,
     old.anim_attack_swing_url, old.anim_attack_uppercut_url,
     old.anim_sheath_url, old.anim_draw_sword_url,
    ].forEach(u => {
      if (u) fs.unlink(path.join(__dirname, '../../public', u)).catch(() => {});
    });

    await query('DELETE FROM character_templates WHERE id = $1', [id]);
    res.json({ success: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: '删除模板失败' });
  }
});

// PUT /api/character-templates/:id/calibration  保存校准配置
router.put('/:id/calibration', async (req, res) => {
  try {
    const { id } = req.params;
    const { calibration_config, weapon_socket_config, bone_mapping_config, is_calibrated } = req.body;
    if (!calibration_config && !weapon_socket_config && !bone_mapping_config) {
      return res.status(400).json({ error: '缺少校准或挂点配置' });
    }

    const changes = {};
    if (calibration_config) {
      changes.calibration_config = jsonField(calibration_config);
      changes.calibrated_at = new Date();
      if (is_calibrated != null) changes.is_calibrated = is_calibrated === true || is_calibrated === 'true';
    }
    if (weapon_socket_config) changes.weapon_socket_config = jsonField(weapon_socket_config);
    if (bone_mapping_config) changes.bone_mapping_config = jsonField(bone_mapping_config);
    const calibration = await updateTemplate(id, changes,
      'id, name, calibration_config, weapon_socket_config, bone_mapping_config, is_calibrated, calibrated_at');
    if (!calibration) return res.status(404).json({ error: '模板不存在' });
    res.json({ success: true, calibration });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: '保存校准配置失败: ' + e.message });
  }
});

// GET /api/character-templates/:id/calibration  读取校准配置
router.get('/:id/calibration', async (req, res) => {
  try {
    const { id } = req.params;
    const result = await query(
      'SELECT calibration_config, weapon_socket_config, bone_mapping_config, is_calibrated, calibrated_at FROM character_templates WHERE id = $1',
      [id]
    );
    
    if (!result.rows.length) return res.status(404).json({ error: '模板不存在' });
    res.json({ success: true, calibration: result.rows[0] });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: '读取校准配置失败: ' + e.message });
  }
});

// PUT /api/character-templates/:id/bone-mapping  保存骨骼映射
router.put('/:id/bone-mapping', async (req, res) => {
  try {
    const { id } = req.params;
    const { bone_mapping } = req.body;
    
    if (!bone_mapping) return res.status(400).json({ error: '缺少 bone_mapping 参数' });
    
    const result = await query(
      `UPDATE character_templates SET 
        bone_mapping_config = $1, 
        updated_at = CURRENT_TIMESTAMP 
       WHERE id = $2 
       RETURNING id, name, bone_mapping_config`,
      [JSON.stringify(bone_mapping), id]
    );
    
    if (!result.rows.length) return res.status(404).json({ error: '模板不存在' });
    res.json({ success: true, bone_mapping: result.rows[0].bone_mapping_config });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: '保存骨骼映射失败: ' + e.message });
  }
});

// ============================================================
// 模板技能 API
// ============================================================

// GET /api/character-templates/:id/skills
router.get('/:id/skills', async (req, res) => {
  try {
    const result = await query(
      'SELECT * FROM template_skills WHERE template_id = $1 ORDER BY sort_order, created_at',
      [req.params.id]
    );
    res.json({ skills: result.rows });
  } catch (e) {
    res.status(500).json({ error: '获取技能失败' });
  }
});

// POST /api/character-templates/:id/skills  添加技能
router.post('/:id/skills', async (req, res) => {
  try {
    const { id: template_id } = req.params;
    const {
      skill_name, trigger_text, skill_type, skill_scope,
      animation_clip, anim_glb_url, effect_type, effect_power, range_distance,
      effect_duration, cooldown, particle_effect, icon_emoji, sort_order,
      fx_preset, fx_color, fx_glow, fx_particle, fx_duration,
    } = req.body;

    if (!skill_name) return res.status(400).json({ error: '技能名称不能为空' });

    const result = await query(
      `INSERT INTO template_skills
        (template_id, skill_name, trigger_text, skill_type, skill_scope, animation_clip, anim_glb_url,
         effect_type, effect_power, range_distance, effect_duration, cooldown, particle_effect, icon_emoji, sort_order,
         fx_preset, fx_color, fx_glow, fx_particle, fx_duration)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
       RETURNING *`,
      [
        template_id, skill_name, trigger_text || '',
        skill_type || 'attack', skill_scope || 'portable',
        animation_clip || '', anim_glb_url || null,
        effect_type || 'AOE_DAMAGE',
        parseInt(effect_power) || 0, parseInt(range_distance) || 5,
        parseInt(effect_duration) || 1000, parseInt(cooldown) || 3000,
        particle_effect || '', icon_emoji || '⚡',
        parseInt(sort_order) || 0,
        fx_preset || 'none',
        fx_color || null,
        fx_glow != null ? parseFloat(fx_glow) : null,
        fx_particle || null,
        parseInt(fx_duration) || 2000,
      ]
    );
    res.json({ success: true, skill: result.rows[0] });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: '添加技能失败: ' + e.message });
  }
});

// POST /api/character-templates/skills/:skillId/upload-anim  上传技能动画GLB
router.post('/skills/:skillId/upload-anim', uploadSkillAnim.single('anim_file'), async (req, res) => {
  try {
    const { skillId } = req.params;
    if (!req.file) return res.status(400).json({ error: '未收到文件' });
    const anim_glb_url = `/uploads/character-templates/skill-anims/${req.file.filename}`;
    
    // 查旧文件路径
    const old = await query('SELECT anim_glb_url FROM template_skills WHERE id = $1', [skillId]);
    if (!old.rows.length) {
      // 删除上传的文件
      fs.unlink(req.file.path).catch(() => {});
      return res.status(404).json({ error: '技能不存在' });
    }
    
    const oldAnimUrl = old.rows[0]?.anim_glb_url;
    
    // 先更新数据库
    const result = await query(
      'UPDATE template_skills SET anim_glb_url = $1 WHERE id = $2 RETURNING *',
      [anim_glb_url, skillId]
    );
    
    if (!result.rows.length) {
      // 删除上传的文件
      fs.unlink(req.file.path).catch(() => {});
      return res.status(404).json({ error: '技能不存在' });
    }
    
    // 更新成功后再删除旧文件
    if (oldAnimUrl) {
      fs.unlink(path.join(__dirname, '../../public', oldAnimUrl)).catch(() => {});
    }
    
    res.json({ success: true, skill: result.rows[0], anim_glb_url });
  } catch (e) {
    // 发生错误时删除上传的文件
    if (req.file) {
      fs.unlink(req.file.path).catch(() => {});
    }
    console.error(e);
    res.status(500).json({ error: '上传技能动画失败: ' + e.message });
  }
});

// DELETE /api/character-templates/skills/:skillId  删除技能
router.delete('/skills/:skillId', async (req, res) => {
  try {
    const result = await query(
      'DELETE FROM template_skills WHERE id = $1 RETURNING id',
      [req.params.skillId]
    );
    if (!result.rows.length) return res.status(404).json({ error: '技能不存在' });
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: '删除技能失败' });
  }
});

module.exports = router;

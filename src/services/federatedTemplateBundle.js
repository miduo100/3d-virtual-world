/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 */
/**
 * 联邦角色模板「引用式」打包服务（2026-11-30）
 *
 * 背景：联邦传送此前把角色完整配置（GLB + 17 段动画 + 骨骼映射 + 音效）塞进 JWT，
 * 而 JWT 走 URL 参数 → token 随骨骼数量线性膨胀（0 骨 6KB，67 骨 9.7KB，超 Nginx 8K 报 414）。
 * 改造后 token 只带 { sourceWorldUrl, templateId }，目标世界用这两个字段回源拉整行记录。
 *
 * 本模块的职责只有一个：**按模板 ID 一次性组装出跨世界可用的模板包**。
 *   - 模型 / 动画 / 骨骼映射 / 校准 / 武器 / 音效 全部来自同一条 character_templates 记录
 *     的同一次查询（"同源保证"，杜绝旧模型 + 新映射的错配）。
 *   - 返回的资源地址保持数据库原样（相对路径 `/uploads/...`）：
 *     绝对化由**调用方**（目标世界，手里握着实际拨通的 sourceWorldUrl）完成，
 *     这样源世界后台配错 worldUrl / 换过域名也不会返回死链。
 *   - 剔除 created_by_admin_id / access_level 等管理字段，不对外暴露。
 *
 * 口径对齐 `src/server.js:272 /api/public/character-templates`（含 anim_set → animation_library
 * 的动画补全、weapons.config 合并进 weapon_config）。刻意不抽公共函数改动 public 接口，
 * 避免为一个新接口去动一个线上正在跑的端点。
 */

const { query } = require('../database/db');
const { parseJsonValue } = require('../utils/jsonValue');

// 17 段基础动作。与 federationUI.js / main.js 的 MVP_ANIM_KEYS、server.js 的 ALL_ANIM_KEYS 一致。
const ALL_ANIM_KEYS = [
  'idle', 'walk', 'run', 'jump', 'attack1', 'attack2', 'attack3', 'hit', 'death',
  'turn_left', 'turn_right', 'attack_stab', 'attack_slash', 'attack_swing',
  'attack_uppercut', 'draw_sword', 'sheath'
];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 模板 ID 合法性（避免把非 uuid 直接丢给 pg 报 invalid input syntax） */
function isTemplateId(v) {
  return typeof v === 'string' && UUID_RE.test(v.trim());
}

/**
 * 组装模板包。
 *
 * @param {string} templateId character_templates.id（uuid）
 * @returns {Promise<{ok: true, template: object} | {ok: false, code: 'NOT_FOUND'|'INACTIVE'|'BAD_ID'}>}
 */
async function loadTemplateBundle(templateId) {
  if (!isTemplateId(templateId)) return { ok: false, code: 'BAD_ID' };

  const animCols = ALL_ANIM_KEYS.map(k => `ct.anim_${k}_url`).join(',\n             ');

  const result = await query(
    `SELECT ct.id, ct.name, ct.description, ct.glb_url, ct.glb_hash, ct.thumbnail_url,
            ct.is_active,
            ct.weapon_id, ct.weapon_config,
            ct.bone_mapping_config,
            ct.calibration_config, ct.weapon_socket_config, ct.fit_config,
            ct.anim_set, ct.anim_sounds, ct.weapon_sounds,
            ct.model_source_platform, ct.selected_anim_platform, ct.anim_mode,
            ct.updated_at,
            ${animCols},
            w.name       AS weapon_lib_name,
            w.weapon_type AS weapon_lib_type,
            w.glb_url    AS weapon_lib_glb_url,
            w.config     AS weapon_lib_config
       FROM character_templates ct
       LEFT JOIN weapons w ON ct.weapon_id = w.id AND w.is_active = TRUE
      WHERE ct.id = $1`,
    [templateId.trim()]
  );

  if (result.rows.length === 0) return { ok: false, code: 'NOT_FOUND' };

  const row = result.rows[0];
  if (row.is_active === false) return { ok: false, code: 'INACTIVE' };

  // ── 动画 URL：旧列优先，空则按 anim_set 去动画库取（与 public 接口同口径）──
  const animUrls = {};
  const animSet = parseJsonValue(row.anim_set, {});
  const animSetIds = ALL_ANIM_KEYS
    .map(k => animSet[k])
    .filter(v => typeof v === 'string' && v);
  let animLibMap = {};
  if (animSetIds.length > 0) {
    try {
      const lib = await query(
        'SELECT id, glb_url FROM animation_library WHERE id = ANY($1) AND is_active = TRUE',
        [animSetIds]
      );
      lib.rows.forEach(a => { animLibMap[a.id] = a.glb_url; });
    } catch (e) {
      // 动画库查询失败不阻断：老列有值照样能用，缺的动画由前端降级
      console.warn('[FedTemplate] 动画库查询失败:', e.message);
    }
  }
  ALL_ANIM_KEYS.forEach(k => {
    const direct = row[`anim_${k}_url`];
    let url = (direct && direct !== 'null') ? direct : null;
    if (!url && animSet[k] && animLibMap[animSet[k]]) url = animLibMap[animSet[k]];
    if (url) animUrls[k] = url;
  });

  // ── 武器：weapons.config 合并覆盖旧 weapon_config（与 public 接口同口径）──
  // weapon_id 是**源世界**武器库的 UUID，目标世界按 ID 查自己的库必然查不到，
  // 所以这里把武器定义（类型 / 模型 / 参数）整份带过去，不靠 ID 反查。
  const baseWeaponConfig = parseJsonValue(row.weapon_config, {});
  const libWeaponConfig = parseJsonValue(row.weapon_lib_config, {});
  const mergedWeaponConfig = Object.assign({}, baseWeaponConfig, libWeaponConfig);
  if (row.weapon_id) {
    mergedWeaponConfig.weapon_id = row.weapon_id;
    if (row.weapon_lib_name) mergedWeaponConfig.weapon_name = row.weapon_lib_name;
    if (row.weapon_lib_type) mergedWeaponConfig.weapon_type = row.weapon_lib_type;
    if (row.weapon_lib_glb_url) mergedWeaponConfig.glb_url = row.weapon_lib_glb_url;
  }

  const template = {
    id: row.id,
    name: row.name,
    description: row.description || null,
    glbUrl: row.glb_url || null,
    glbHash: row.glb_hash || null,
    thumbnailUrl: row.thumbnail_url || null,
    animUrls,
    // 骨骼映射：只认 bone_mapping_config。
    // ⚠️ 不要 fallback 到历史列 bone_map —— 源世界自己的前端（main.js:660 写
    //    selectedTemplateBoneMap）读的也是 bone_mapping_config，它为空时由
    //    bone-platforms-adapter 按平台自动推导。这里若擅自改读 bone_map，
    //    跨世界会用一套源世界本地都没在用的映射，直接违背"同源保证"。
    boneMapConfig: parseJsonValue(row.bone_mapping_config, {}),
    weaponSocketConfig: parseJsonValue(row.weapon_socket_config, {}),
    calibrationConfig: parseJsonValue(row.calibration_config, {}),
    fitConfig: parseJsonValue(row.fit_config, {}),
    weaponConfig: Object.keys(mergedWeaponConfig).length ? mergedWeaponConfig : null,
    // ⚠️ 音效字段名必须是下划线：SoundFederation.resolveForLoad 直接读 cfg.anim_sounds，
    //    写成驼峰会静默失效（不报错、就是没声音）。值形态可能是 URL 字符串，
    //    也可能是 { synth: {...} } 合成音描述，一律原样透传，不做任何加工。
    anim_sounds: parseJsonValue(row.anim_sounds, {}),
    weapon_sounds: parseJsonValue(row.weapon_sounds, {}),
    // character_templates 表**没有** height 列（main.js:688 读的是从未返回过的死字段），
    // 高度实际由客户端 localStorage 决定，所以这里只回 null，token 里的 modelHeight 继续用。
    modelHeight: null,
    sourceBonePlatform: row.model_source_platform || row.selected_anim_platform || null,
    animMode: row.anim_mode || null,
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null
  };

  return { ok: true, template };
}

module.exports = { loadTemplateBundle, ALL_ANIM_KEYS, isTemplateId };

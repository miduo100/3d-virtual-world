'use strict';

const { ALL_ANIM_KEYS, isTemplateId } = require('../../services/federatedTemplateBundle');
const { parseJsonValue } = require('../../utils/jsonValue');
const petVisits = require('../../services/petVisitService');
const { str, choice, uuid, paging, page, check, tool } = require('./libraryCore');

// 列白名单。即使是详情查询也不置入源码、文件地址、上传者、照片、提示词或完整配置。
const collections = {
  template: ['character_templates', 'name',
    'character_role, access_level, is_active, is_default, is_calibrated, weapon_id, model_source_platform, selected_anim_platform, anim_mode, ' +
    "COALESCE(glb_url,'') <> '' AS has_model, " +
    '(SELECT COUNT(*)::int FROM template_skills s WHERE s.template_id = b.id) AS skills'],
  animation: ['animation_library', 'name',
    "anim_key, platform, is_active, sort_order, COALESCE(sound_url,'') <> '' AS has_sound"],
  weapon: ['weapons', 'name',
    'weapon_type, default_effect, is_active, sort_order, ' +
    '(SELECT COUNT(*)::int FROM weapon_skills s WHERE s.weapon_id = b.id) AS skills, ' +
    '(SELECT COUNT(*)::int FROM character_templates t WHERE t.weapon_id = b.id) AS templates'],
  template_skill: ['template_skills', 'skill_name',
    'template_id, skill_type, skill_scope, effect_type, effect_power, range_distance, cooldown, effect_duration, ' +
    "COALESCE(anim_glb_url,'') <> '' AS has_animation, COALESCE(fx_sound_url,'') <> '' AS has_sound"],
  weapon_skill: ['weapon_skills', 'skill_name',
    "weapon_id, effect_type, trigger_type, duration, sort_order, is_confirmed, COALESCE(sound_url,'') <> '' AS has_sound"],
  pet: ['pet_profiles', 'name',
    "status, origin_pet_id IS NOT NULL AS visiting, hidden, sound_profile, COALESCE(model_url,'') <> '' AS has_model, like_count, pet_count"],
  uploaded: ['uploaded_models', 'display_name', 'file_type, file_size, category, tags[1:20] AS tags, pack_id'],
  geometry: ['geometry_buildings', 'name', 'category, tags[1:20] AS tags'],
  generated: ['generated_buildings', 'name', 'status, tags[1:20] AS tags'],
  tag: ['model_tags', 'name', 'category, parent_tag_id, usage_count'],
  parts: ['part_libraries', 'display_name', 'style_family, status, priority, ' +
    '(SELECT COUNT(*)::int FROM part_library_items p WHERE p.library_id = b.id) AS items'],
  part: ['part_library_items', 'part_key', 'library_id, part_role, part_subtype, grid_w, grid_h, grid_d, collidable, lod_policy'],
  gaussian: ['scene_3dgs', 'scene_name', 'scene_type, source_type, file_size, splat_count, lod_levels, is_public, view_count, tags[1:20] AS tags'],
  threejs: ['threejs_code_blocks', 'name', 'source_type, import_status, tags[1:20] AS tags'],
  sound_job: ['world_sfx_jobs', 'status', 'imported, duration_sec, actual_duration, format, attempts, latency_ms']
};

const summary = tool('admin_library_summary', '统计模型、零件、高斯、代码、角色模板、动作、武器、技能、宠物和 AI 音效任务。分析缺失绑定、校准及审核积压。', {}, [],
  async (_, ctx) => {
    const counts = await ctx.query(
      'SELECT (SELECT COUNT(*)::int FROM character_templates) AS templates, ' +
      '(SELECT COUNT(*)::int FROM template_skills) AS template_skills, ' +
      '(SELECT COUNT(*)::int FROM weapon_skills) AS weapon_skills, ' +
      '(SELECT COUNT(*)::int FROM weapons WHERE is_active) AS active_weapons, ' +
      '(SELECT COUNT(*)::int FROM geometry_buildings) AS geometry, ' +
      '(SELECT COUNT(*)::int FROM generated_buildings) AS generated, ' +
      '(SELECT COUNT(*)::int FROM part_library_items) AS parts, ' +
      '(SELECT COUNT(*)::int FROM scene_3dgs) AS gaussian, ' +
      '(SELECT COUNT(*)::int FROM threejs_code_blocks) AS threejs, ' +
      '(SELECT COUNT(*)::int FROM model_tags) AS tags');
    const uploaded = await ctx.query(
      'SELECT COUNT(*)::int AS models, COALESCE(SUM(file_size),0)::text AS bytes, ' +
      'COUNT(*) FILTER (WHERE pack_id IS NOT NULL)::int AS packaged, ' +
      'COUNT(*) FILTER (WHERE COALESCE(cardinality(tags),0) = 0)::int AS untagged FROM uploaded_models');
    const templates = await ctx.query(
      "SELECT COUNT(*) FILTER (WHERE COALESCE(t.glb_url,'') = '')::int AS no_model_reference, " +
      'COUNT(*) FILTER (WHERE t.is_calibrated IS NOT TRUE)::int AS not_marked_calibrated, ' +
      'COUNT(*) FILTER (WHERE t.weapon_id IS NOT NULL AND w.is_active IS NOT TRUE)::int AS invalid_weapon, ' +
      'COUNT(*) FILTER (WHERE t.weapon_id IS NULL)::int AS unequipped FROM character_templates t ' +
      'LEFT JOIN weapons w ON w.id=t.weapon_id WHERE t.is_active');
    const actions = await ctx.query(
      'SELECT platform, COUNT(*)::int AS total, COUNT(DISTINCT anim_key)::int AS distinct_keys, ' +
      "COUNT(*) FILTER (WHERE COALESCE(sound_url,'') <> '')::int AS with_sound FROM animation_library " +
      'WHERE is_active GROUP BY platform ORDER BY total DESC, platform LIMIT 30');
    const pets = await ctx.query(
      'SELECT status, COUNT(*)::int AS total, ' +
      "COUNT(*) FILTER (WHERE COALESCE(model_url,'')='')::int AS without_model, MIN(created_at) AS oldest " +
      'FROM pet_profiles WHERE origin_pet_id IS NULL OR id = ANY($1::uuid[]) GROUP BY status ORDER BY status',
      [petVisits.activeIds()]);
    const packs = await ctx.query('SELECT status, COUNT(*)::int AS total FROM part_libraries GROUP BY status ORDER BY status');
    const jobs = await ctx.query('SELECT status, COUNT(*)::int AS total, COUNT(*) FILTER (WHERE imported)::int AS imported ' +
      'FROM world_sfx_jobs GROUP BY status ORDER BY status');
    return { ...counts.rows[0], uploaded: uploaded.rows[0], activeTemplates: templates.rows[0], activeAnimationsByPlatform: actions.rows,
      pets: pets.rows, partLibraries: packs.rows, soundJobs: jobs.rows,
      notes: '上传模型含零件包。宠物含当前到访副本。模型、声音和校准按已登记字段统计，不验证文件内容。' };
  });

const search = tool('admin_library_search',
  '分页检索角色模板、动作、武器、两类技能、宠物、各类模型、标签、零件、3DGS、Three.js 及音效任务元数据。按最新创建排序。parentId 筛选技能或零件的上级。',
  { kind: choice(...Object.keys(collections)), q: str(80), id: str(64), parentId: str(64),
    platform: str(50), action: str(50), status: str(40), ...paging }, ['kind'],
  async (args, ctx) => {
    const { kind, limit = 15, offset = 0 } = args;
    check(Object.hasOwn(collections, kind), '未知的库');
    const [table, name, fields] = collections[kind];
    const params = [];
    const where = [];
    const arg = v => '$' + params.push(v);
    if (args.id) where.push('b.id::text = ' + arg(args.id));
    if (args.q) where.push('strpos(lower(b.' + name + '),lower(' + arg(args.q) + '))>0');
    if (kind === 'pet') where.push('(b.origin_pet_id IS NULL OR b.id = ANY(' + arg(petVisits.activeIds()) + '::uuid[]))');
    if (args.platform || args.action) {
      check(kind === 'animation', '平台和动作键筛选仅用于动作库');
      if (args.platform) where.push('b.platform = ' + arg(args.platform));
      if (args.action) where.push('b.anim_key = ' + arg(args.action));
    }
    if (args.parentId) {
      const key = { weapon_skill: 'weapon_id', template_skill: 'template_id', part: 'library_id' }[kind];
      check(key, '仅技能和零件支持上级 ID');
      where.push('b.' + key + '::text = ' + arg(args.parentId));
    }
    if (args.status) {
      check(['generated', 'parts', 'pet', 'sound_job'].includes(kind), '此库不支持状态筛选');
      where.push('b.status = ' + arg(args.status));
    }
    const from = ' FROM ' + table + ' b' + (where.length ? ' WHERE ' + where.join(' AND ') : '');
    const count = await ctx.query('SELECT COUNT(*)::int AS total' + from, params);
    const result = await ctx.query('SELECT b.id, b.' + name + ' AS name, b.created_at, ' + fields + from +
      ' ORDER BY b.created_at DESC, b.id DESC LIMIT $' + (params.length + 1) + ' OFFSET $' + (params.length + 2),
      [...params, limit, offset]);
    return { kind, ...page(args, result.rows, count.rows[0].total) };
  });

const links = tool('admin_library_links',
  '核对角色模板的 17 个动作槽、武器与技能。反查动作或武器涉及的模板，区分直接资源引用和旧动作集的后备引用。',
  { kind: choice('template', 'animation', 'weapon'), id: uuid, ...paging }, ['kind', 'id'],
  async ({ kind, id, offset = 0, limit = 15 }, ctx) => {
    check(isTemplateId(id), '无效的库 ID');
    const columns = ALL_ANIM_KEYS.map(k => 'anim_' + k + '_url');
    if (kind === 'template') {
      const { rows: [row] } = await ctx.query('SELECT t.id, t.name, t.anim_set, t.weapon_id, w.name AS weapon, w.is_active, ' +
        columns.join(', ') + ' FROM character_templates t LEFT JOIN weapons w ON w.id=t.weapon_id WHERE t.id=$1', [id]);
      check(row, '未找到角色模板');
      const set = parseJsonValue(row.anim_set);
      const refs = ALL_ANIM_KEYS.map(k => set[k]).filter(isTemplateId);
      const sources = columns.map(c => row[c]).filter(url => url && url !== 'null');
      const { rows } = await ctx.query('SELECT id, glb_url, is_active FROM animation_library ' +
        'WHERE id=ANY($1::uuid[]) OR glb_url=ANY($2::text[]) ORDER BY is_active DESC, id', [refs, sources]);
      const slots = ALL_ANIM_KEYS.map((key, i) => {
        const url = row[columns[i]];
        const direct = Boolean(url && url !== 'null');
        const backup = rows.find(a => a.id === set[key]);
        return { key, source: direct ? 'direct' : backup?.is_active ? 'library' : 'none',
          directMatches: direct ? rows.filter(a => a.glb_url === url).map(a => a.id).slice(0, 5) : [],
          fallbackId: isTemplateId(set[key]) ? set[key] : null, invalidFallback: !!set[key] && !backup?.is_active };
      });
      const skills = await ctx.query('SELECT id, skill_name, skill_type, cooldown FROM template_skills WHERE template_id=$1 ORDER BY sort_order,id LIMIT 30', [id]);
      return { id, name: row.name, weapon: row.weapon_id && { id: row.weapon_id, name: row.weapon, active: !!row.is_active },
        slots, missing: slots.filter(s => s.source === 'none').map(s => s.key), first30Skills: skills.rows };
    }
    const isWeapon = kind === 'weapon';
    const source = await ctx.query('SELECT id, name, is_active FROM ' + (isWeapon ? 'weapons' : 'animation_library') + ' WHERE id=$1', [id]);
    check(source.rows[0], '未找到动作或武器');
    const from = isWeapon ? ' FROM character_templates t WHERE t.weapon_id=$1' :
      ' FROM character_templates t JOIN animation_library a ON a.id=$1 WHERE ' +
      "(NULLIF(a.glb_url,'')=ANY(ARRAY[" + columns.map(c => 't.' + c).join(',') + ']) OR EXISTS (' +
      "SELECT 1 FROM jsonb_each_text(CASE WHEN jsonb_typeof(t.anim_set)='object' THEN t.anim_set ELSE '{}'::jsonb END) e WHERE e.value=a.id::text))";
    const count = await ctx.query('SELECT COUNT(*)::int AS total' + from, [id]);
    const rows = await ctx.query('SELECT t.id,t.name,t.is_active' + from + ' ORDER BY t.name,t.id LIMIT $2 OFFSET $3', [id, limit, offset]);
    return { target: source.rows[0], ...page({ limit, offset }, rows.rows, count.rows[0].total) };
  });

module.exports = [summary, search, links, ...require('./libraryEdit'), ...require('./libraryAudio')];

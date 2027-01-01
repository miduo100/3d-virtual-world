'use strict';

const { ALL_ANIM_KEYS, isTemplateId } = require('../../services/federatedTemplateBundle');
const petSound = require('../../services/petSoundProfile');
const { parseJsonValue } = require('../../utils/jsonValue');
const { str, choice, int, bool, uuid, check, label, edit, lock, save } = require('./libraryCore');

const LOCAL = 'is_federated IS NOT TRUE';
const assetId = int(1, 2147483647);
const definitions = {
  template: ['character_templates', 'name', LOCAL],
  animation: ['animation_library', 'name', 'is_active'],
  weapon: ['weapons', 'name', 'is_active'],
  weapon_skill: ['weapon_skills', 'skill_name', 'TRUE']
};
const metadata = edit('admin_library_edit', '修改单个角色模板、动作、武器或武器技能的名称。模板、武器和武器技能可调整排序，武器技能可调持续毫秒数。保留模型、音频和技能关联。',
  { kind: choice(...Object.keys(definitions)), id: uuid, name: str(100), sortOrder: int(0, 100000), durationMs: int(1, 60000) },
  ['kind', 'id'], async (args, ctx) => {
    const { kind, id } = args;
    check(Object.hasOwn(definitions, kind), '不支持此类型的修改');
    const [table, column, condition] = definitions[kind];
    const fields = column + ', sort_order' + (kind === 'weapon_skill' ? ', duration, weapon_id' : '');
    const row = await lock(ctx, table, id, fields, condition);
    const patch = {};
    if (args.name !== undefined) patch[column] = label(args.name);
    if (args.sortOrder !== undefined) {
      check(kind !== 'animation', '动作排序会影响平台绑定，此处仅允许修改名称');
      patch.sort_order = args.sortOrder;
    }
    if (args.durationMs !== undefined) {
      check(kind === 'weapon_skill' && args.durationMs > 0 && args.durationMs <= 60000, '仅武器技能可修改持续时间');
      patch.duration = args.durationMs;
    }
    const project = v => ({ name: v[column], sortOrder: v.sort_order,
      ...(kind === 'weapon_skill' ? { durationMs: v.duration, weaponId: v.weapon_id } : {}) });
    return { target: { kind, id }, version: row.version, before: project(row), after: project({ ...row, ...patch }),
      apply: save(ctx, table, row, patch, fields, project) };
  });

// 写单槽时，直接资源优先于后备 anim_set。保留其他槽、骨骼、挂点和文件本体。
const bind = edit('admin_template_bind', '给本地角色模板绑定或解绑武器、单个动作。slot 为 weapon 或动作键。绑定提供 libraryId，解绑提供 detach=true。动作解绑会同时解除该槽的直接引用及旧动作集引用。',
  { templateId: uuid, slot: choice('weapon', ...ALL_ANIM_KEYS), libraryId: uuid, detach: bool },
  ['templateId', 'slot'], async ({ templateId, slot, libraryId, detach = false }, ctx) => {
    check(detach ? libraryId === undefined : isTemplateId(libraryId), '绑定需提供库 ID，解绑时仅传 detach=true');
    check(slot === 'weapon' || ALL_ANIM_KEYS.includes(slot), '无效的动作槽');
    const weapon = slot === 'weapon';
    const column = weapon ? 'weapon_id' : 'anim_' + slot + '_url';
    const fields = 'name, ' + column + (weapon ? '' : ', anim_set, anim_mode, selected_anim_platform');
    const item = !detach && (weapon
      ? await lock(ctx, 'weapons', libraryId, 'name', 'is_active')
      : await lock(ctx, 'animation_library', libraryId, 'name, platform, anim_key, glb_url', 'is_active'));
    const row = await lock(ctx, 'character_templates', templateId, fields, LOCAL);
    const target = { templateId, name: row.name, slot, binding: item ? { id: item.id, name: item.name, version: item.version } : null };
    let patch, project;
    if (weapon) {
      patch = { weapon_id: item ? item.id : null };
      project = v => ({ weaponId: v.weapon_id });
    } else {
      if (item) {
        const normalized = item.anim_key === 'combo_2' ? 'attack2' : item.anim_key === 'combo_3' ? 'attack3' : item.anim_key;
        check(slot === normalized, '动作键与目标槽不匹配');
        check(row.anim_mode !== 'platform' || row.selected_anim_platform === item.platform, '请使用与当前动作平台一致的动作');
        check(/^\/uploads\/(?:anim-library|character-templates)\/[^/\\?#:]+\.gl(?:b|tf)$/i.test(item.glb_url), '该动作没有可用的本地 GLB 或 GLTF 引用');
      }
      const set = parseJsonValue(row.anim_set, null);
      check(set && !Array.isArray(set), '原动作集异常，需要先在后台核对');
      const next = { ...set };
      delete next[slot];
      if (slot === 'attack2') delete next.combo_2;
      if (slot === 'attack3') delete next.combo_3;
      patch = { [column]: item ? item.glb_url : null, anim_set: JSON.stringify(next) };
      project = v => {
        const source = v[column];
        const backup = parseJsonValue(v.anim_set);
        const id = backup[slot] || (slot === 'attack2' ? backup.combo_2 : slot === 'attack3' ? backup.combo_3 : null);
        return { direct: !!source && source !== 'null', matchesSelection: !!item && source === item.glb_url, fallbackId: isTemplateId(id) ? id : null };
      };
      target.platform = row.selected_anim_platform || null;
    }
    const updated = { ...row, ...patch };
    return { target, version: row.version, before: project(row), after: project(updated),
      apply: save(ctx, 'character_templates', row, patch, fields, project) };
  });

const pet = edit('admin_pet_sound', '切换本地宠物的声音方案。外来宠物由源世界管理。', {
  petId: uuid, profile: choice('auto', 'off', 'cat', 'dog')
}, ['petId', 'profile'], async ({ petId, profile }, ctx) => {
  check(petSound.valid(profile), '无效的宠物声音方案');
  const row = await lock(ctx, 'pet_profiles', petId, 'name, sound_profile', 'origin_pet_id IS NULL');
  return { target: { petId, name: row.name }, version: row.version, before: row.sound_profile, after: profile,
    apply: save(ctx, 'pet_profiles', row, { sound_profile: profile }, 'sound_profile', v => v.sound_profile) };
});

const models = { uploaded: 'uploaded_models', generated: 'generated_buildings', geometry: 'geometry_buildings' };
const tags = edit('admin_model_tags', '为单个上传、生成或程序化模型增减标签，保持已有的其他标签。零件包另行管理。',
  { kind: choice(...Object.keys(models)), id: assetId, operation: choice('add', 'remove'),
    tags: { type: 'array', minItems: 1, maxItems: 15, uniqueItems: true, items: str(40) } },
  ['kind', 'id', 'operation', 'tags'], async ({ kind, id, operation, tags }, ctx) => {
    check(Object.hasOwn(models, kind) && ['add', 'remove'].includes(operation), '无效的模型标签操作');
    tags.forEach(t => label(t, 40));
    const table = models[kind];
    const row = await lock(ctx, table, id, kind === 'uploaded' ? 'display_name AS name, tags' : 'name, tags',
      kind === 'uploaded' ? 'pack_id IS NULL' : 'TRUE');
    const before = row.tags || [];
    const after = operation === 'add' ? [...before, ...tags.filter(t => !before.includes(t))] : before.filter(t => !tags.includes(t));
    check(before.length <= 60 && after.length <= 60 && before.every(t => typeof t === 'string' && t.length <= 80), '标签数量或长度过大，请在后台单独处理');
    return { target: { kind, id, name: row.name }, version: row.version, before, after,
      apply: save(ctx, table, row, { tags: after }, 'tags', v => v.tags) };
  });

const visibility = edit('admin_gaussian_visibility', '设定单个高斯场景的公开状态，确认后将改变可见范围。',
  { id: assetId, isPublic: bool }, ['id', 'isPublic'], async ({ id, isPublic }, ctx) => {
    const row = await lock(ctx, 'scene_3dgs', id, 'scene_name, is_public');
    return { target: { id, name: row.scene_name }, version: row.version, before: row.is_public, after: isPublic,
      apply: save(ctx, 'scene_3dgs', row, { is_public: isPublic }, 'is_public', v => v.is_public) };
  });

const pack = edit('admin_parts_edit', '修改未删除零件库的显示名、风格或优先级，保留审核、归档和许可状态。',
  { id: assetId, name: str(120), style: str(60), priority: int(0, 32767) }, ['id'], async ({ id, name, style, priority }, ctx) => {
    const fields = 'display_name, style_family, priority';
    const row = await lock(ctx, 'part_libraries', id, fields, "status <> 'deleted'");
    const patch = {};
    if (name !== undefined) patch.display_name = label(name, 120);
    if (style !== undefined) patch.style_family = label(style, 60);
    if (priority !== undefined) patch.priority = priority;
    const project = v => ({ name: v.display_name, style: v.style_family, priority: v.priority });
    return { target: { id, name: row.display_name }, version: row.version, before: project(row), after: project({ ...row, ...patch }),
      apply: save(ctx, 'part_libraries', row, patch, fields, project) };
  });

module.exports = [metadata, bind, pet, tags, visibility, pack];

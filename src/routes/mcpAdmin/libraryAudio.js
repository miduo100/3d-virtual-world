'use strict';

const { parseJsonValue } = require('../../utils/jsonValue');
const { str, choice, num, bool, uuid, paging, page, tool, check, edit, lock, save } = require('./libraryCore');
const { asset, assetId, assets, selected, slotOptions, slotSummary, configs, types } = require('./librarySounds');

const keys = {
  anim: ['idle', 'walk', 'run', 'sprint_start', 'jump', 'land', 'land_heavy', 'attack_uppercut',
    'attack1', 'attack2', 'attack3', 'attack_slash', 'attack_stab', 'attack_swing', 'hit', 'death', 'draw_sword', 'sheath'],
  weapon: ['equip_hum', 'swing', 'hit_impact', 'draw', 'sheath']
};
const setting = { music: 'ambient_music', pad: 'ambient_pads', weather: 'audio_weather' };
const volume = num(0, 1);
const n = (v, fallback = null) => Number.isFinite(v) ? v : fallback;
const string = v => typeof v === 'string' ? v.slice(0, 80) : '';
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const musicDefaults = { enabled: false, url: '', mode: 'loop', volume: 0.5, fadeIn: 2 };

function summarize(kind, value, key) {
  const info = { enabled: value.enabled !== false && !!value.url, assetId: assetId(value.url) };
  if (kind === 'music') return { ...info, mode: value.mode === 'once' ? 'once' : 'loop',
    volume: n(value.volume, 0.5), fadeIn: n(value.fadeIn, 2) };
  if (kind === 'pad') return { ...info, id: string(value.id), name: string(value.name),
    x: n(value.x), y: n(value.y), z: n(value.z), radius: n(value.radius), volume: n(value.volume),
    loop: value.loop !== false, fadeIn: n(value.fadeIn) };
  const pool = Array.isArray(value.candidates) ? value.candidates : [];
  return { ...info, type: key, enabled: value.enabled === true, volume: n(key === 'thunder' ? value.volume : value.maxVolume),
    candidates: pool.length, first10Candidates: pool.slice(0, 10).map(assetId) };
}

const overview = tool('admin_audio_overview',
  '查看单条全局场景背景音乐、天气声音、环境声点位和物体声源统计。传 templateId 查看对应角色的动作与武器声音。音量范围 0 至 1。',
  { templateId: uuid, ...paging }, [], async (args, ctx) => {
    const { music, weather, pads } = await configs(ctx);
    const { offset = 0, limit = 15 } = args;
    const mapped = pads.slice(offset, offset + limit).filter(isObject).map(v => summarize('pad', v));
    const sources = await ctx.query("SELECT COUNT(*)::int AS total FROM world_objects WHERE COALESCE(custom_config->'audio'->>'url','') <> ''");
    const result = { music: summarize('music', music),
      weather: types.map(key => summarize('weather', weather[key] || {}, key)),
      pads: page(args, mapped, pads.length), objectsWithAudio: sources.rows[0].total };
    if (args.templateId) {
      const { rows: [row] } = await ctx.query('SELECT name, anim_sounds, weapon_sounds FROM character_templates WHERE id=$1', [args.templateId]);
      check(row, '未找到角色模板');
      result.template = { id: args.templateId, name: row.name };
      for (const [group, slots] of Object.entries(keys)) {
        const cfg = parseJsonValue(row[group + '_sounds']);
        result.template[group] = slots.map(key => slotSummary(group, key, cfg[key]));
      }
    }
    return result;
  });

function patchAudio(args, previous, audio) {
  const { kind, weatherType, padId, volume, enabled, mode, fadeIn, radius } = args;
  check((kind === 'pad') === (padId !== undefined) && (kind === 'weather') === (weatherType !== undefined),
    '环境声需指定 padId，天气声需指定 weatherType，背景音乐不需要这两个参数');
  check((radius === undefined || kind === 'pad') && (kind !== 'weather' || mode === undefined && fadeIn === undefined),
    '仅环境声支持半径，天气声不支持播放模式或淡入时间');
  let index;
  if (kind === 'pad') {
    check(Array.isArray(previous) && previous.length <= 300 && previous.filter(p => p?.id === padId).length === 1,
      '未找到唯一的环境声点位');
    index = previous.findIndex(p => p?.id === padId);
  }
  if (kind === 'weather') check(types.includes(weatherType), '无效的天气类型');
  const get = obj => kind === 'music' ? obj : obj[kind === 'pad' ? index : weatherType];
  const current = get(previous);
  check(isObject(current), '未配置该声音项，请先在后台设置');
  const next = { ...current };
  if (volume !== undefined) {
    check(Number.isFinite(volume) && volume >= 0 && volume <= 1, '音量需在 0 到 1 之间');
    next[kind === 'weather' && weatherType !== 'thunder' ? 'maxVolume' : 'volume'] = volume;
  }
  if (enabled !== undefined) next.enabled = enabled;
  if (mode !== undefined) {
    if (kind === 'pad') next.loop = mode === 'loop';
    else next.mode = mode;
  }
  if (fadeIn !== undefined) {
    check(fadeIn >= (kind === 'pad' ? 0.2 : 0) && fadeIn <= 10, '淡入时间须在 0 至 10 秒之间，环境声最短 0.2 秒');
    next.fadeIn = fadeIn;
  }
  if (radius !== undefined) next.radius = radius;
  if (audio) {
    next.url = audio.url;
    if (kind === 'weather') {
      check(next.candidates === undefined || Array.isArray(next.candidates), '天气声音候选配置异常');
      next.candidates = [...new Set([...(next.candidates || []), audio.url])];
    }
  }
  check(enabled !== true || !!next.url || weatherType === 'fog', '启用前请先选取素材');
  const updated = kind === 'pad' ? previous.map((v, i) => i === index ? next : v) :
    kind === 'weather' ? { ...previous, [weatherType]: next } : next;
  return { updated, before: summarize(kind, current, weatherType), after: summarize(kind, next, weatherType),
    project: row => summarize(kind, get(parseJsonValue(row.config_value)), weatherType) };
}

const adjust = edit('admin_audio_adjust',
  '调整全局背景音乐 music、环境声 pad 或天气声 weather。音量 0 至 1，淡入单位秒。可按 admin_audio_assets 返回的 assetId 换用仓库素材。设置供下次加载时读取。',
  { kind: choice(...Object.keys(setting)), padId: str(80), weatherType: choice(...types), assetId: asset,
    volume, enabled: bool, mode: choice('once', 'loop'), fadeIn: num(0, 10), radius: num(1, 2000) }, ['kind'],
  async (args, ctx) => {
    check(Object.hasOwn(setting, args.kind), '无效的声音类型');
    const key = setting[args.kind];
    const audio = await selected(args.assetId);
    const { rows: [row] } = await ctx.query('SELECT id, xmin::text AS version, config_value, is_sensitive FROM system_config ' +
      'WHERE config_key=$1' + (ctx.confirming ? ' FOR UPDATE' : ''), [key]);
    check(!row?.is_sensitive, '受限设置无法通过此入口修改');
    const previous = row ? parseJsonValue(row.config_value, null) : args.kind === 'music' ? musicDefaults : null;
    check(previous, '原声音设置缺失或异常，请在后台核对');
    const { updated, before, after, project } = patchAudio(args, previous, audio);
    const value = JSON.stringify(updated);
    const target = { kind: args.kind, ...(audio && { assetId: audio.id, bytes: audio.bytes, modified: audio.modified }) };
    const apply = row ? save(ctx, 'system_config', row, { config_value: value }, 'config_value', project) : async () => {
      const result = await ctx.query("INSERT INTO system_config(config_key,config_value,description,updated_at) VALUES " +
        "('ambient_music',$1,'场景背景音乐（进世界播放）',NOW()) ON CONFLICT(config_key) DO NOTHING " +
        'RETURNING xmin::text AS version, config_value', [value]);
      check(result.rows.length === 1, '背景音乐已发生变更，请重新预览');
      return { version: result.rows[0].version, value: project(result.rows[0]) };
    };
    return { target, version: row?.version || null, before, after, apply };
  });

const templateSound = edit('admin_template_sound', '按槽调整本地角色模板的动作或武器音量、静音状态。指定素材会替换第一项，保留其余变体。待机固定静音。',
  { templateId: uuid, group: choice('anim', 'weapon'), slot: choice(...new Set([...keys.anim, ...keys.weapon])),
    volume, muted: bool, assetId: asset }, ['templateId', 'group', 'slot'],
  async ({ templateId, group, slot, volume, muted, assetId: soundId }, ctx) => {
    check(Object.hasOwn(keys, group) && keys[group].includes(slot) && slot !== 'idle', '无效的声音槽位或该槽固定静音');
    const audio = await selected(soundId);
    const field = group + '_sounds';
    const row = await lock(ctx, 'character_templates', templateId, 'name, ' + field, 'is_federated IS NOT TRUE');
    const config = parseJsonValue(row[field], null);
    check(isObject(config), '原声音配置异常，请在后台核对');
    const before = slotSummary(group, slot, config[slot]);
    const option = slotOptions(config[slot]);
    delete option.url;
    if (volume !== undefined) option.volume = volume;
    if (muted !== undefined) option.muted = muted;
    if (audio) option.urls[0] = audio.url;
    if (!option.urls.length) delete option.urls;
    const after = slotSummary(group, slot, option);
    const patch = { [field]: JSON.stringify({ ...config, [slot]: option }) };
    const target = { templateId, name: row.name, group, slot, ...(audio && { assetId: audio.id, bytes: audio.bytes, modified: audio.modified }) };
    return { target, version: row.version, before, after,
      apply: save(ctx, 'character_templates', row, patch, field, r => slotSummary(group, slot, parseJsonValue(r[field])[slot])) };
  });

module.exports = [overview, assets, adjust, templateSound];

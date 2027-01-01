'use strict';

// 只索引声音仓库的公开媒体元数据。对外传递不含目录的资源 ID，不读取、返回或下载媒体内容。
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const catalog = require('../../../public/js/genesisSounds');
const { parseJsonValue } = require('../../utils/jsonValue');
const { choice, paging, page, tool, check } = require('./libraryCore');

const prefix = '/uploads/character-templates/sounds/';
const directory = path.resolve(__dirname, '../../../public');
const asset = { type: 'string', pattern: '^[a-f0-9]{24}$' };
const assetId = url => typeof url === 'string' && url ? createHash('sha256').update(url).digest('hex').slice(0, 24) : null;
const types = ['wind', 'rain', 'snow', 'fog', 'thunder'];

async function inventory() {
  const dir = path.join(directory, prefix);
  const files = await fs.readdir(dir, { withFileTypes: true }).catch(e => {
    if (e.code === 'ENOENT') return [];
    throw e;
  });
  const uploads = files.filter(f => f.isFile() && /^[\p{L}\p{N} _().+-]{1,210}\.(mp3|ogg|wav|m4a|aac)$/iu.test(f.name))
    .map(f => ({ url: prefix + f.name, source: 'upload' }));
  const builtins = catalog.assets.map(a => ({ url: a.url, source: 'builtin', category: a.type, slot: a.key }));
  const items = [];
  // 分批 stat，避免在素材较多时打开过多句柄。
  const all = [...uploads, ...builtins];
  for (let i = 0; i < all.length; i += 32) {
    const batch = await Promise.all(all.slice(i, i + 32).map(async item => {
      const stat = await fs.lstat(path.join(directory, item.url)).catch(e => {
        if (e.code === 'ENOENT') return null;
        throw e;
      });
      if (!stat?.isFile() || !stat.size) return null;
      return { ...item, id: assetId(item.url), bytes: stat.size, modified: stat.mtimeMs, format: path.extname(item.url).slice(1).toLowerCase() };
    }));
    items.push(...batch.filter(Boolean));
  }
  return items.sort((a, b) => b.modified - a.modified || a.id.localeCompare(b.id));
}

async function selected(id) {
  if (id === undefined) return null;
  const item = (await inventory()).find(i => i.id === id);
  check(item, '声音 ID 无效或素材已移除，请重新查询声音资产');
  return item;
}

function slotOptions(value) {
  const options = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const raw = typeof value === 'string' ? [value] : Array.isArray(value) ? value :
    Array.isArray(options.urls) ? options.urls : [options.url];
  return { ...options, urls: raw.filter(s => typeof s === 'string' && s) };
}

function slotSummary(group, key, value) {
  const opt = slotOptions(value);
  const files = catalog.defaults(group, key, opt);
  const used = files.length ? files : opt.urls;
  return { key, volume: Number.isFinite(opt.volume) ? opt.volume : 0.8, muted: key === 'idle' || opt.muted === true,
    synthetic: !!opt.synth, builtIn: !!files.length, variants: used.length, assetIds: used.slice(0, 8).map(assetId) };
}

async function configs(ctx) {
  const { rows } = await ctx.query("SELECT config_key, config_value FROM system_config WHERE config_key IN " +
    "('ambient_music','ambient_pads','audio_weather') AND is_sensitive IS NOT TRUE");
  const cfg = Object.fromEntries(rows.map(r => [r.config_key, parseJsonValue(r.config_value, null)]));
  return { music: cfg.ambient_music || {}, weather: cfg.audio_weather || {}, pads: Array.isArray(cfg.ambient_pads) ? cfg.ambient_pads : [] };
}

async function references(ctx) {
  const refs = new Map();
  function add(url, usage) {
    if (!url || typeof url !== 'string') return;
    const counts = refs.get(url) || {};
    counts[usage] = (counts[usage] || 0) + 1;
    refs.set(url, counts);
  }
  const { music, weather, pads } = await configs(ctx);
  add(music.url, 'music');
  for (const entry of pads) add(entry?.url, 'pad');
  for (const key of types) {
    const w = weather[key];
    if (!w) continue;
    add(w.url, 'weather');
    if (Array.isArray(w.candidates)) for (const url of new Set(w.candidates)) add(url, 'candidate');
  }
  const templates = await ctx.query('SELECT anim_sounds, weapon_sounds FROM character_templates');
  for (const t of templates.rows) {
    for (const group of ['anim', 'weapon']) {
      for (const value of Object.values(parseJsonValue(t[group + '_sounds']))) {
        for (const url of new Set(slotOptions(value).urls)) add(url, group);
      }
    }
  }
  const elsewhere = await ctx.query(
    "SELECT 'object' AS usage, custom_config->'audio'->>'url' AS url FROM world_objects WHERE custom_config->'audio'->>'url' IS NOT NULL " +
    "UNION ALL SELECT 'region', gameplay->'audio'->>'url' FROM world_regions WHERE gameplay->'audio'->>'url' IS NOT NULL " +
    "UNION ALL SELECT 'animation', sound_url FROM animation_library WHERE sound_url IS NOT NULL " +
    "UNION ALL SELECT 'template_skill', fx_sound_url FROM template_skills WHERE fx_sound_url IS NOT NULL " +
    "UNION ALL SELECT 'weapon_skill', sound_url FROM weapon_skills WHERE sound_url IS NOT NULL");
  for (const { url, usage } of elsewhere.rows) add(url, usage);
  return refs;
}

const assets = tool('admin_audio_assets',
  '列出可选本地音乐和音效素材 ID、格式、体积和配置引用统计。可筛选已作背景音、天气音、环境声或角色音效的素材。无已知引用不代表可以删除。',
  { source: choice('upload', 'builtin'), id: asset, usage: choice('music', 'pad', 'weather', 'candidate', 'anim', 'weapon',
    'object', 'region', 'animation', 'template_skill', 'weapon_skill', 'unreferenced'), ...paging }, [],
  async (args, ctx) => {
    const list = await inventory();
    const refs = await references(ctx);
    const rows = [];
    for (const { url, ...item } of list) {
      if (args.id && args.id !== item.id || args.source && args.source !== item.source) continue;
      const counts = refs.get(url) || {};
      if (args.usage === 'unreferenced' ? item.source !== 'upload' || refs.has(url) : args.usage && !counts[args.usage]) continue;
      rows.push({ ...item, references: counts });
    }
    const { offset = 0, limit = 15 } = args;
    return { ...page(args, rows.slice(offset, offset + limit), rows.length), bytes: rows.reduce((n, i) => n + i.bytes, 0),
      note: '引用按配置项统计，含已禁用项、天气候选及停用动作。内置默认音效不计入显式引用。' };
  });

module.exports = { asset, assetId, assets, selected, slotOptions, slotSummary, configs, types };

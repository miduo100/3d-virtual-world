'use strict';

const { int, num, bool, uuid, choice, tool, edit, check, save, page, paging } = require('./libraryCore');
const { parseJsonValue } = require('../../utils/jsonValue');
const { ALL_ANIM_KEYS } = require('../../services/federatedTemplateBundle');
const { ranges } = require('../../../public/js/motionStudio/engine');
const world = definition => ({ ...definition, scope: 'world' });
const forUpdate = ctx => ctx.confirming ? ' FOR UPDATE' : '';

// 工作室按需建表。纯查询不触发建表、任务已读标记、模型或骨骼文件加载。
const tasks = tool('admin_motion_tasks', '查看本世界 AI 动作工厂的当前任务、采纳情况和版本数量。指定 taskId 可查看该任务的参数版本。不会标记为已读。',
  { templateId: uuid, taskId: uuid, key: choice(...ALL_ANIM_KEYS), status: choice('pending', 'ready', 'adopted'), ...paging },
  [], async ({ templateId, taskId, key, status, limit = 15, offset = 0 }, ctx) => {
    check(ctx.worldId && ctx.worldId !== 'default', '本世界尚未初始化');
    const { rows: [state] } = await ctx.query("SELECT to_regclass('motion_studio_slots') IS NOT NULL AND to_regclass('motion_studio_versions') IS NOT NULL AS ready");
    if (!state.ready) return { initialized: false, tasks: [] };
    const from = " FROM motion_studio_slots s JOIN character_templates t ON t.id=s.template_id WHERE s.world_id=$1 AND s.task_id IS NOT NULL " +
      "AND ($2::uuid IS NULL OR s.template_id=$2) AND ($3::uuid IS NULL OR s.task_id=$3) " +
      "AND ($4::text IS NULL OR s.motion_key=$4) AND ($5::text IS NULL OR s.task->>'status'=$5)";
    const values = [ctx.worldId, templateId || null, taskId || null, key || null, status || null];
    const { rows: [count] } = await ctx.query('SELECT COUNT(*)::int AS total' + from, values);
    const { rows } = await ctx.query(
      "SELECT s.template_id,t.name,s.task_id,s.motion_key,s.revision,s.adopted_version_id,s.task->>'status' AS status, " +
      "s.task->>'updatedAt' AS updated_at, s.task->>'reviewedAt' IS NOT NULL AS reviewed, " +
      '(SELECT COUNT(*)::int FROM motion_studio_versions v WHERE v.world_id=s.world_id AND v.task_id=s.task_id) AS versions' +
      from + " ORDER BY s.task->>'updatedAt' DESC,s.task_id LIMIT $6 OFFSET $7", [...values, taskId ? 1 : limit, taskId ? 0 : offset]);
    if (!taskId) return { initialized: true, ...page({ limit, offset }, rows, count.total) };
    check(rows[0], '未找到本世界的当前动作任务');
    const versions = await ctx.query(
      "SELECT revision, version->>'id' AS id, left(version->>'name',80) AS name, version->'params' AS params, " +
      "version->>'createdAt' AS created_at FROM motion_studio_versions WHERE world_id=$1 AND task_id=$2 " +
      'ORDER BY revision DESC LIMIT $3 OFFSET $4', [ctx.worldId, taskId, limit, offset]);
    const items = versions.rows.map(r => ({ ...r, params: Object.fromEntries(Object.keys(ranges)
      .filter(k => Number.isFinite(r.params?.[k])).map(k => [k, r.params[k]])) }));
    return { initialized: true, task: rows[0], versions: page({ limit, offset }, items, rows[0].versions) };
  });

const skillTypes = ['perform', 'build', 'attack', 'heal'];
const ruleFields = {
  world_type: choice('normal', 'peaceful', 'creative', 'pvp'),
  pvp_enabled: bool, pve_enabled: bool, respawn_enabled: bool, friendly_fire: bool,
  allow_foreign_attack: bool, damage_multiplier: num(0.1, 10), max_foreign_level: int(1, 2147483647),
  allow_skill_types: { type: 'array', items: choice(...skillTypes), maxItems: 4, uniqueItems: true }
};
const allowedVoice = [2, 3, 5, 7, 8, 10];
const rulesColumns = Object.keys(ruleFields).join(', ');
const project = row => Object.fromEntries(Object.keys(ruleFields).map(k => [k, row[k]]));
async function readRules(ctx) {
  const { rows: [row] } = await ctx.query('SELECT id,xmin::text AS version,' + rulesColumns +
    ' FROM world_rules ORDER BY created_at,id LIMIT 1' + forUpdate(ctx));
  check(row, '世界规则尚未初始化');
  return row;
}
async function readVoice(ctx) {
  const { rows: [row] } = await ctx.query("SELECT id,xmin::text AS version,config_value,is_sensitive FROM system_config WHERE config_key='voice_max_receivers'" + forUpdate(ctx));
  check(!row?.is_sensitive, '语音配置受限');
  const value = Number.parseInt(row?.config_value, 10);
  return { row, max: allowedVoice.includes(value) ? value : 3 };
}
const rules = world(edit('admin_set_world_rules',
  '局部调整本世界战斗、复活、外来技能和等级规则。切换 PvP、和平或创意模式会按后台联动更新攻击权限与技能类型，请核对预览。',
  ruleFields, [], async (args, ctx) => {
    const row = await readRules(ctx);
    const before = project(row);
    const after = { ...before };
    const mode = args.world_type || before.world_type;
    if (args.world_type && mode !== before.world_type && mode !== 'normal') {
      after.allow_foreign_attack = after.pvp_enabled = mode === 'pvp';
    }
    for (const key of Object.keys(ruleFields)) if (Object.hasOwn(args, key)) after[key] = args[key];
    if (mode !== 'normal') {
      const preset = mode === 'pvp' ? skillTypes : ['perform', 'build'];
      if (args.allow_skill_types) check(args.allow_skill_types.length === preset.length && preset.every(s => args.allow_skill_types.includes(s)),
        '此模式使用固定技能类型，仅普通世界允许自定义');
      if (args.world_type || args.allow_skill_types) after.allow_skill_types = preset;
      if (['peaceful', 'creative'].includes(mode)) check(!after.pvp_enabled && !after.allow_foreign_attack, '和平或创意模式不能开启互相攻击或外来攻击');
    }
    return { target: { id: row.id, world: ctx.worldId }, version: row.version, before, after,
      apply: save(ctx, 'world_rules', row, after, rulesColumns, project) };
  }));

const voice = world(edit('admin_set_voice_limit', '调整附近语音人数上限，语音服务最多缓存 60 秒。',
  { max: { type: 'integer', enum: allowedVoice } }, ['max'], async ({ max }, ctx) => {
    check(allowedVoice.includes(max), '无效的附近语音人数上限');
    const { row, max: before } = await readVoice(ctx);
    check(row, '语音配置尚未初始化，请先启用语音服务');
    return { target: 'voice_max_receivers', version: row.version, before, after: max,
      apply: save(ctx, 'system_config', row, { config_value: String(max) }, 'config_value', r => Number(r.config_value)) };
  }));

const weatherFields = { type: choice('clear', 'rain', 'snow', 'fog', 'storm'), intensity: int(0, 100), wind: int(0, 100),
  auto_cycle: bool, cycle_interval: int(5, 120) };
const defaults = { type: 'clear', intensity: 50, wind: 20, auto_cycle: false, cycle_interval: 30 };
function weatherOptions(raw) {
  const o = Object.fromEntries(Object.keys(weatherFields).map(k => [k, raw[k] ?? defaults[k]]));
  check(weatherFields.type.enum.includes(o.type) && typeof o.auto_cycle === 'boolean', '天气配置异常，请先在后台修正');
  for (const key of ['intensity', 'wind', 'cycle_interval']) {
    const rule = weatherFields[key];
    check(Number.isInteger(o[key]) && o[key] >= rule.minimum && o[key] <= rule.maximum, '天气参数超出范围');
  }
  return o;
}
async function readWeather(ctx) {
  const { rows: [row] } = await ctx.query("SELECT id, config_value, xmin::text AS version FROM game_config WHERE config_key='world_weather'" + forUpdate(ctx));
  const config = row ? parseJsonValue(row.config_value, null) : {};
  check(config && !Array.isArray(config), '无法读取天气配置');
  return { row, config, options: weatherOptions(config) };
}

// 复用后台内置天空解析。自定义天空通过本次事务读取，避免嵌套借用连接。
async function sky(ctx, config) {
  const slot = config.sky_link === true ? config.sky_map?.[config.type] : { id: config.sky_id };
  const id = slot?.id;
  if (!id || id === 'default') return null;
  let result;
  if (typeof id === 'string' && id.startsWith('proc:')) {
    const api = require.cache[require.resolve('../sky')]?.exports;
    check(api?.isProceduralId(id), '内置天空预设不可用');
    result = await api.resolveSkyId(id);
  } else {
    check(Number.isSafeInteger(Number(id)) && Number(id) > 0, '无效的天空配置');
    const { rows: [row] } = await ctx.query('SELECT id, name, kind, url, width, height, use_env FROM world_sky_presets WHERE id=$1' +
      (ctx.confirming ? ' FOR SHARE' : ''), [id]);
    check(row, '天空预设已移除，请先重新选择');
    result = { ...row, builtin: false };
  }
  if (typeof slot.env === 'boolean') result.use_env = slot.env;
  return result;
}
const weather = world(edit('admin_set_weather',
  '设置当前天气、强度、风力和自动循环间隔（分钟）。保留天空联动和未修改项。提交成功后尝试向在线玩家广播。',
  weatherFields, [], async (args, ctx) => {
    const { row, config, options: before } = await readWeather(ctx);
    const after = weatherOptions({ ...before, ...args });
    const resolved = await sky(ctx, { ...config, ...after });
    const target = { world: ctx.worldId, sky: resolved?.id || 'default', useEnv: !!resolved?.use_env };
    return { target, version: row?.version || null, before, after, apply: async () => {
      check(typeof ctx.afterCommit === 'function', '当前事务无法安排广播');
      const now = new Date().toISOString();
      const anchor = before.auto_cycle && config.last_switch_at || now;
      const next = { ...after, updated_at: now, last_switch_at: after.auto_cycle ? anchor : null,
        sky_id: config.sky_id ?? 'default', sky_link: config.sky_link === true, sky_map: config.sky_map || {}, sky: resolved };
      const value = JSON.stringify(next);
      const result = row ? await ctx.query("UPDATE game_config SET config_value=$1, updated_at=now() WHERE config_key='world_weather' " +
        'AND xmin::text=$2 RETURNING xmin::text AS version,config_value', [value, row.version]) :
        await ctx.query("INSERT INTO game_config(config_key,config_value,updated_at) VALUES('world_weather',$1,now()) " +
          'ON CONFLICT(config_key) DO NOTHING RETURNING xmin::text AS version,config_value', [value]);
      check(result.rows.length === 1, '天气已变化，请重新预览');
      const saved = parseJsonValue(result.rows[0].config_value, null);
      check(saved, '未能读回天气参数');
      ctx.afterCommit(() => {
        try { require('../../websocket/wsServer').broadcastToAll({ type: 'WEATHER_CHANGE', payload: saved }); }
        catch { console.warn('[MCP admin] 天气已保存，本次广播未完成'); }
      });
      return { value: weatherOptions(saved), version: result.rows[0].version };
    } };
  }));

const overview = world(tool('admin_world_settings', '读取当前世界规则、来访者技能权限、附近语音人数上限及实时天气配置。', {}, [],
  async (_, ctx) => {
    const rules = await readRules(ctx);
    const voice = await readVoice(ctx);
    const { config, options } = await readWeather(ctx);
    return { world: ctx.worldId, rules: project(rules), voiceMax: voice.max,
      weather: { ...options, skyLink: config.sky_link === true, lastSwitch: config.last_switch_at || null } };
  }));

module.exports = [tasks, overview, rules, voice, weather];

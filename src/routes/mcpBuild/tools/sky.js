/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * tools/sky.js — sky_set（P1 末，全局配置切换，直接生效）（2026-12-16）
 */
'use strict';

const ww = require('../../../builder/writeWorld');
const audit = require('../../../builder/auditService');
const F = require('../format');

const DEFS = [
  {
    name: 'sky_set',
    description: '切换世界天空。sky_id 取值：\'default\'（默认纯色）/ \'proc:clear|rain|snow|fog|storm\'（内置程序化预设）/ 数字 id（world_sky_presets 里的天空）。'
      + '切换后在线玩家即时生效（广播 WEATHER_CHANGE）。先 sky_list 看有哪些可选。',
    inputSchema: {
      type: 'object',
      properties: {
        sky_id: { type: 'string', description: 'default / proc:clear 等 / 数字 id' },
      },
      required: ['sky_id'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'sky_list',
    description: '列出可选天空：内置程序化预设（proc:*，零字节）+ world_sky_presets 里的用户天空。',
    inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
];

async function sky_set(args, ctx) {
  if (args.sky_id === undefined || args.sky_id === null || args.sky_id === '') {
    return F.err('ARG_MISSING', 'sky_id 必填（default / proc:xxx / 数字 id，用 sky_list 查看可选值）');
  }
  try {
    const r = await ww.skySet({ sky_id: args.sky_id });
    await audit.record({ worldId: ctx.worldId, tokenId: ctx.tokenId, tokenPrefix: ctx.prefix, tool: 'sky_set', action: 'sky_set', requestId: null, summary: { sky_id: r.sky_id } });
    return F.ok([
      `已切换天空为 ${r.sky_id}（在线玩家即时生效）。`,
      '',
      '下一步：想看有哪些天空可选，调 sky_list。',
    ].join('\n'));
  } catch (e) {
    return F.err(e.code || 'SKY_SET_FAILED', e.message);
  }
}

async function sky_list(args, ctx) {
  const { query } = require('../../../database/db');
  const { PROCEDURAL_PRESETS } = require('../../sky');
  const lines = ['可选天空：', '【内置程序化预设（零字节，随天气变色）】'];
  for (const p of PROCEDURAL_PRESETS) lines.push(`- proc:${p.key}（${p.name || p.key}）`);
  const r = await query('SELECT id, name, kind, width, height FROM world_sky_presets ORDER BY id ASC');
  lines.push('');
  lines.push(`【用户天空库】${r.rows.length} 个：`);
  if (!r.rows.length) lines.push('- （空，可后台「天气控制→天空」上传）');
  for (const s of r.rows) lines.push(`- [${s.id}] ${s.name || '(无名)'}（${s.kind || '?'}）`);
  lines.push('');
  lines.push('下一步：sky_set { sky_id } 切换。');
  return F.ok(lines.join('\n'));
}

module.exports = { DEFS, handlers: { sky_set, sky_list } };

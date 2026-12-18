/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * tools/terrain.js — terrain_list / terrain_set_active（P2，配置切换）（2026-12-16）
 */
'use strict';

const ww = require('../../../builder/writeWorld');
const audit = require('../../../builder/auditService');
const F = require('../format');

const DEFS = [
  {
    name: 'terrain_list',
    description: '列出世界地形（地块）：id/名字/是否内置/是否启用/宽深/基准高度。',
    inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'terrain_set_active',
    description: '激活某地形（其余自动停用）。切换后需客户端重载地形（广播 WORLD_OBJECTS_CHANGED）。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'number', description: '地形 id（terrain_list 里的）' } },
      required: ['id'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
];

async function terrain_list(args, ctx) {
  const rows = await ww.terrainList();
  const lines = [`共 ${rows.length} 个地形：`];
  if (!rows.length) lines.push('- （无地形，默认平地）');
  for (const t of rows) {
    lines.push(`- [${t.id}] ${t.name}${t.is_builtin ? '（内置）' : ''}${t.is_active ? ' ★当前启用' : ''}｜宽深 ${t.width || '?'}×${t.depth || '?'}｜基准高 ${t.base_y || 0}`);
  }
  lines.push('');
  lines.push('下一步：terrain_set_active { id } 切换。');
  return F.ok(lines.join('\n'));
}

async function terrain_set_active(args, ctx) {
  try {
    const r = await ww.terrainSetActive({ id: args.id });
    await audit.record({ worldId: ctx.worldId, tokenId: ctx.tokenId, tokenPrefix: ctx.prefix, tool: 'terrain_set_active', action: 'terrain_set_active', summary: { id: r.id } });
    const { worldObjectsChanged } = require('../../../builder/realtimeBroadcast');
    await worldObjectsChanged({ action: 'terrain_set_active', ids: [], worldId: ctx.worldId, tokenPrefix: ctx.prefix });
    return F.ok([
      `已激活地形 ${r.id}（其余已停用），已广播 WORLD_OBJECTS_CHANGED。`,
      '',
      '下一步：客户端会重拉地形；不生效就刷新页面。',
    ].join('\n'));
  } catch (e) {
    return F.err(e.code || 'TERRAIN_FAILED', e.message);
  }
}

module.exports = { DEFS, handlers: { terrain_list, terrain_set_active } };

/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * tools/portal.js — portal_create（P2，走 draft）（2026-12-16）
 */
'use strict';

const draft = require('../../../builder/draftService');
const F = require('../format');

const DEFS = [
  {
    name: 'portal_create',
    description: '创建一个单向传送门（本地/跨世界）。source 位置必填（门所在处）；target 可给坐标或目标世界 URL（不传则落到目标世界出生点）。'
      + '先进草稿，draft_publish 生效，draft_rollback 可撤。',
    inputSchema: {
      type: 'object',
      properties: {
        draftId: { type: 'string', description: '草稿 id' },
        name: { type: 'string', description: '门名字' },
        description: { type: 'string', description: '描述' },
        source_locale: { type: 'string', enum: ['zh-CN', 'en-US'], description: '原文语言，不传时按内容推断' },
        translated_name: { type: 'string', maxLength: 200, description: '另一种语言的门名（可选）' },
        translated_description: { type: 'string', maxLength: 10000, description: '另一种语言的描述（可选）' },
        x: { type: 'number', description: '门 X 坐标' },
        y: { type: 'number', description: '门 Y（默认 0）' },
        z: { type: 'number', description: '门 Z 坐标' },
        target_x: { type: 'number', description: '目标 X（可选）' },
        target_y: { type: 'number', description: '目标 Y（可选）' },
        target_z: { type: 'number', description: '目标 Z（可选）' },
        target_world_url: { type: 'string', description: '目标世界 URL（可选，跨世界）' },
        target_world_name: { type: 'string', description: '目标世界名（可选）' },
        cooldown_seconds: { type: 'number', description: '冷却秒数' },
        requestId: { type: 'string', description: '幂等键（必填）' },
      },
      required: ['draftId', 'name', 'x', 'z', 'requestId'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
];

async function portal_create(args, ctx) {
  if (!args.name || !String(args.name).trim()) return F.err('ARG_MISSING', 'name 必填');
  if (args.x == null || args.z == null) return F.err('ARG_MISSING', 'x/z 必填（门所在坐标）');
  const r = await draft.appendOp(
    { draftId: args.draftId, worldId: ctx.worldId, tool: 'portal_create', requestId: args.requestId, args },
    ctx
  );
  const lines = r.duplicate
    ? [`（幂等命中）该 requestId 已存在于草稿 #${r.op.seq}，未重复添加。`]
    : [`已加入草稿（第 ${r.op.seq} 步）：创建单向传送门「${args.name}」@(${args.x}, ${args.z})。`];
  lines.push(`- 当前草稿共 ${r.draft.op_count || 0} 步操作`);
  lines.push('');
  lines.push('下一步：draft_publish 生效；draft_rollback 撤回。');
  return F.ok(lines.join('\n'));
}

module.exports = { DEFS, handlers: { portal_create } };

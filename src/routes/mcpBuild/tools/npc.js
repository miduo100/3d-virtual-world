/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * tools/npc.js — npc_spawn（P2，走 draft）（2026-12-16）
 */
'use strict';

const draft = require('../../../builder/draftService');
const F = require('../format');

const DEFS = [
  {
    name: 'npc_spawn',
    description: '在指定位置生成一个 NPC（可对话的 AI 角色）。model_url 可复用 asset_search 找到的模型；不传则用默认 emoji 形象。'
      + '先进草稿，draft_publish 生效，draft_rollback 可撤。',
    inputSchema: {
      type: 'object',
      properties: {
        draftId: { type: 'string', description: '草稿 id' },
        name: { type: 'string', description: 'NPC 名字' },
        description: { type: 'string', description: '一句话介绍（≤500 字）' },
        x: { type: 'number', description: 'X 坐标' },
        y: { type: 'number', description: 'Y（默认 0）' },
        z: { type: 'number', description: 'Z 坐标' },
        model_url: { type: 'string', description: '模型路径（可选，asset_search 的 model_path）' },
        avatar_emoji: { type: 'string', description: '头像 emoji（默认 🧑）' },
        rotation_y: { type: 'number', description: '朝向（度）' },
        system_prompt: { type: 'string', description: '角色设定（≤2000 字，可选）' },
        ai_provider: { type: 'string', description: 'AI 供应商（默认 qwen）' },
        requestId: { type: 'string', description: '幂等键（必填）' },
      },
      required: ['draftId', 'name', 'x', 'z', 'requestId'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
];

async function npc_spawn(args, ctx) {
  if (!args.name || !String(args.name).trim()) return F.err('ARG_MISSING', 'name 必填');
  if (args.x == null || args.z == null) return F.err('ARG_MISSING', 'x/z 必填（NPC 位置）');
  const r = await draft.appendOp(
    { draftId: args.draftId, worldId: ctx.worldId, tool: 'npc_spawn', requestId: args.requestId, args },
    ctx
  );
  const lines = r.duplicate
    ? [`（幂等命中）该 requestId 已存在于草稿 #${r.op.seq}，未重复添加。`]
    : [`已加入草稿（第 ${r.op.seq} 步）：生成 NPC「${args.name}」@(${args.x}, ${args.z})。`];
  lines.push(`- 当前草稿共 ${r.draft.op_count || 0} 步操作`);
  lines.push('');
  lines.push('下一步：draft_publish 生效；draft_rollback 撤回。');
  return F.ok(lines.join('\n'));
}

module.exports = { DEFS, handlers: { npc_spawn } };

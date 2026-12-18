/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * tools/describe.js — model_describe / describe_missing（2026-12-16）
 */
'use strict';

const wl = require('../../../builder/writeLayer');
const draft = require('../../../builder/draftService');
const F = require('../format');

const DEFS = [
  {
    name: 'model_describe',
    description: '写模型级描述（uploaded_models.description）。这是「这类模型是什么」的语义描述，'
      + '对同模型的所有实例生效。先进草稿，draft_publish 后生效。',
    inputSchema: {
      type: 'object',
      properties: {
        draftId: { type: 'string', description: '草稿 id' },
        modelId: { type: 'string', description: '模型 id（asset_search 返回的 id）' },
        description: { type: 'string', description: '描述文字（≤2000 字）' },
        requestId: { type: 'string', description: '幂等键（必填）' },
      },
      required: ['draftId', 'modelId', 'requestId'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'describe_missing',
    description: '扫描缺描述的对象与模型（当前仅 3.4% 对象 / 8% 模型有描述），返回缺描述清单，'
      + '供你批量补写（对象用 object_describe，模型用 model_describe）。',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'number', minimum: 1, maximum: 100, description: '各返回条数，默认 20' } },
      required: [], additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
];

async function model_describe(args, ctx) {
  if (args.modelId == null) return F.err('ARG_MISSING', 'modelId 必填');
  const r = await draft.appendOp(
    { draftId: args.draftId, worldId: ctx.worldId, tool: 'model_describe', requestId: args.requestId, args },
    ctx
  );
  const lines = r.duplicate
    ? [`（幂等命中）该 requestId 已存在于草稿 #${r.op.seq}，未重复添加。`]
    : [`已加入草稿（第 ${r.op.seq} 步）：给模型 ${args.modelId} 写描述。`];
  lines.push(`- 当前草稿共 ${r.draft.op_count || 0} 步操作`);
  lines.push('');
  lines.push('下一步：draft_publish 生效。');
  return F.ok(lines.join('\n'));
}

async function describe_missing(args, ctx) {
  const r = await wl.describeMissing({ limit: args.limit });
  const lines = [
    '缺描述清单（按 id 升序）：',
    `【对象】${r.objects_missing.length} 条缺描述：`,
  ];
  if (!r.objects_missing.length) lines.push('- （无）');
  for (const o of r.objects_missing) lines.push(`- [${o.id}] ${o.name || '(无名)'}（${o.type}）→ object_describe`);
  lines.push('');
  lines.push(`【模型】${r.models_missing.length} 条缺描述：`);
  if (!r.models_missing.length) lines.push('- （无）');
  for (const m of r.models_missing) lines.push(`- [${m.id}] ${m.name || '(无名)'} → model_describe`);
  lines.push('');
  lines.push('下一步：挑几个补描述（object_describe / model_describe，都需先 draft_begin）。');
  return F.ok(lines.join('\n'));
}

module.exports = { DEFS, handlers: { model_describe, describe_missing } };

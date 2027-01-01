/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * tools/draft.js — draft_begin / draft_status / draft_publish / draft_rollback（2026-12-16）
 */
'use strict';

const draft = require('../../../builder/draftService');
const F = require('../format');

const DEFS = [
  {
    name: 'draft_begin',
    description: '开始一个暂存草稿：后续 object_place/object_describe/object_delete 都只进草稿，'
      + 'draft_publish 才原子生效。草稿 30 分钟未发布自动作废。',
    inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'draft_status',
    description: '回读某个草稿当前改了哪些操作（清单 + 序号 + 状态）。发布/回滚前先看一眼。',
    inputSchema: {
      type: 'object',
      properties: { draftId: { type: 'string', description: '草稿 id' } },
      required: ['draftId'], additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'draft_publish',
    description: '原子发布草稿：按序号依次执行所有操作并生效，然后广播 WORLD_OBJECTS_CHANGED（真人端 1~2s 内看到）。'
      + '单草稿最多 200 步。发布后不可再追加。',
    inputSchema: {
      type: 'object',
      properties: { draftId: { type: 'string', description: '草稿 id' } },
      required: ['draftId'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'draft_rollback',
    description: '整体撤回草稿：已发布则按操作记录反向恢复；未发布则直接作废。回滚后同样广播 WORLD_OBJECTS_CHANGED。',
    inputSchema: {
      type: 'object',
      properties: { draftId: { type: 'string', description: '草稿 id' } },
      required: ['draftId'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'draft_preview',
    description: '发布前预览：不执行、不落库，逐条算出草稿里每个操作的 before → after 计划 diff + 护栏预检（边界/出生点/重叠），'
      + '并给汇总（新建 N / 改 M / 删 K）。发布前先看一遍，避免盲改。',
    inputSchema: {
      type: 'object',
      properties: { draftId: { type: 'string', description: '草稿 id' } },
      required: ['draftId'], additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
];

async function draft_begin(args, ctx) {
  const d = await draft.begin({ worldId: ctx.worldId, tokenId: ctx.tokenId });
  const lines = [
    `已开草稿 draftId=${d.id}（30 分钟有效，${new Date(d.expires_at).toISOString()} 到期）`,
    '',
    '接下来：object_place / object_describe / object_delete 都带这个 draftId；',
    '最后 draft_publish 一次性生效，或 draft_rollback 全部撤回。',
  ];
  return F.ok(lines.join('\n'), { draftId:d.id, expiresAt:d.expires_at });
}

async function draft_status(args, ctx) {
  const { draft: d, ops } = await draft.readOps(args.draftId, ctx.worldId);
  const statusName = { open: '进行中', published: '已发布', rolledback: '已回滚', expired: '已过期' }[d.status] || d.status;
  const lines = [
    `草稿 ${d.id}（状态：${statusName}，${ops.length} 步操作，${d.expires_at ? new Date(d.expires_at).toISOString() : ''} 到期）`,
  ];
  if (!ops.length) lines.push('- （空草稿，还没有任何操作）');
  for (const op of ops) {
    const a = op.args || {};
    let brief = '';
    if (op.tool === 'object_place') brief = `放 ${a.model_path} @(${a.x}, ${a.z})${a.relativeTo ? ' 相对 ' + a.relativeTo : ''}`;
    else if (op.tool === 'object_describe') brief = `给 ${a.objectId} 写描述`;
    else if (op.tool === 'object_delete') brief = `删 ${a.objectId}`;
    else brief = op.tool;
    lines.push(`- #${op.seq} ${brief}`);
  }
  lines.push('');
  lines.push('下一步：draft_publish 生效 / draft_rollback 撤回 / 继续追加操作。');
  return F.ok(lines.join('\n'), { draftId:d.id,status:d.status,steps:ops.map(o=>({seq:o.seq,tool:o.tool,ids:o.undo?.ids||[o.undo?.id].filter(Boolean),groupId:o.undo?.groupId})) });
}

async function draft_publish(args, ctx) {
  const r = await draft.publish({ draftId: args.draftId, worldId: ctx.worldId, tokenId: ctx.tokenId, tokenPrefix: ctx.prefix });
  const lines = [
    `已发布：${r.published} 步操作全部生效。`,
    `- 受影响对象：${(r.ids || []).length} 个（${r.ids.join(', ') || '无'}）`,
    r.warning || `- 已广播 WORLD_OBJECTS_CHANGED（rev=${r.rev}）。`,
    '',
    '下一步：object_list 确认结果；想撤回用 draft_rollback。',
  ];
  return F.ok(lines.join('\n'), r);
}

async function draft_rollback(args, ctx) {
  const r = await draft.rollback({ draftId: args.draftId, worldId: ctx.worldId, tokenId: ctx.tokenId, tokenPrefix: ctx.prefix });
  const lines = [
    `已回滚：${r.undone} 步操作已反向恢复。`,
    r.warning || `- 已广播 WORLD_OBJECTS_CHANGED（rev=${r.rev}）。`,
    '',
    '下一步：object_list 确认已恢复。',
  ];
  return F.ok(lines.join('\n'), r);
}

async function draft_preview(args, ctx) {
  try {
    const d = await draft.getActiveDraft(args.draftId, ctx.worldId);
    const { rows, summary } = d.status === 'open'
      ? await draft.previewOps(args.draftId, ctx.worldId)
      : await require('../../../builder/draftScene').describe(args.draftId, ctx.worldId);
    const statusName = { open: '进行中', published: '已发布', rolledback: '已回滚', expired: '已过期' }[d.status] || d.status;
    const lines = [
      `草稿 ${d.id}（状态：${statusName}，${rows.length} 步操作）预览：`,
    ];
    if (!rows.length) lines.push('- （空草稿，无操作可预览）');
    for (const r of rows) {
      lines.push(`#${r.seq} ${r.tool}`);
      lines.push(`  before: ${r.before}`);
      lines.push(`  after : ${r.after}`);
      for (const w of (r.warnings || [])) lines.push(`  ⚠️ ${w}`);
    }
    lines.push('');
    lines.push(`汇总：新建 ${summary.create} / 改 ${summary.modify} / 删 ${summary.del}`);
    lines.push('');
    lines.push('下一步：确认无误后 draft_publish；有问题继续 draft_rollback 或补操作。');
    return F.ok(lines.join('\n'), {draftId:d.id, status:d.status, summary, rows:rows.map(({seq,tool,kind,before,after,warnings,point})=>({seq,tool,kind,before,after,warnings,point}))});
  } catch (e) {
    return F.err(e.code || 'PREVIEW_FAILED', e.message);
  }
}

module.exports = { DEFS, handlers: { draft_begin, draft_status, draft_publish, draft_rollback, draft_preview } };

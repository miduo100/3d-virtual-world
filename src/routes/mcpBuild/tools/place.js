/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * tools/place.js — 写工具：object_place / object_describe / object_delete（2026-12-16）
 *
 * 全部「先进 draft」，不直接落库；真正生效在 draft_publish。
 */
'use strict';

const wl = require('../../../builder/writeLayer');
const draft = require('../../../builder/draftService');
const F = require('../format');

const DEFS = [
  {
    name: 'object_place',
    description: '在草稿里摆放一个已有模型（uploaded_model）。默认贴地（snap=ground，y 由服务端算）；'
      + '支持相对摆放（relativeTo + relation: center/front/back/left/right + distance，默认按半径和算）。'
      + '必须带 requestId（幂等）；落点受世界边界（±1000m）与出生点保护（5m）约束。'
      + '先进草稿，draft_publish 后才真正出现。',
    inputSchema: {
      type: 'object',
      properties: {
        draftId: { type: 'string', description: '草稿 id（先 draft_begin）' },
        model_path: { type: 'string', description: '模型路径（asset_search 返回的 model_path）' },
        x: { type: 'number', description: 'X 坐标（米）' },
        z: { type: 'number', description: 'Z 坐标（米）' },
        y: { type: 'number', description: 'Y 坐标（米，默认贴地可省略）' },
        snap: { type: 'string', description: 'ground（贴地，默认）或 none' },
        relativeTo: { type: 'string', description: '相对某对象 id 摆放' },
        relation: { type: 'string', description: 'center/front/back/left/right' },
        distance: { type: 'number', description: '相对距离（米，默认半径和）' },
        name: { type: 'string', description: '对象名（可选）' },
        groupName: { type: 'string', maxLength: 80, description: '同一草稿中同名新物件共用新编组' },
        rotation_y: { type: 'number', description: '绕 Y 轴旋转（度）' },
        scale_x: { type: 'number', description: '缩放 X' },
        scale_y: { type: 'number', description: '缩放 Y' },
        scale_z: { type: 'number', description: '缩放 Z' },
        has_collision: { type: 'boolean', description: '是否碰撞（默认关）' },
        description: { type: 'string', description: '实例级描述（≤500 字）' },
        requestId: { type: 'string', description: '幂等键（必填，同 key 重复调用返回首次结果）' },
      },
      required: ['draftId', 'model_path', 'requestId'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'object_describe',
    description: '写某个对象的实例级 AI 描述（≤500 字，访客 observe 时 30m 内可见）。先进草稿，draft_publish 后生效。',
    inputSchema: {
      type: 'object',
      properties: {
        draftId: { type: 'string', description: '草稿 id' },
        objectId: { type: 'string', description: '对象 id' },
        description: { type: 'string', description: '描述文字（≤500 字）' },
        requestId: { type: 'string', description: '幂等键（必填）' },
      },
      required: ['draftId', 'objectId', 'requestId'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'object_delete',
    description: '删除一个对象（必须走草稿，draft_publish 后真正删除；draft_rollback 可恢复）。',
    inputSchema: {
      type: 'object',
      properties: {
        draftId: { type: 'string', description: '草稿 id' },
        objectId: { type: 'string', description: '对象 id' },
        requestId: { type: 'string', description: '幂等键（必填）' },
      },
      required: ['draftId', 'objectId', 'requestId'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
];

async function object_place(args, ctx) {
  if (!args.model_path || !String(args.model_path).trim()) {
    return F.err('ARG_MISSING', 'model_path 必填（先用 asset_search 找一个资产）');
  }
  if (!args.relativeTo && (args.x == null || args.z == null)) {
    return F.err('ARG_MISSING', '需要 x/z 坐标，或 relativeTo 相对摆放');
  }
  // 落点合法性预检（越界/出生点保护）在追加草稿前就拒绝，AI 立即知道，不必等 publish。
  // 相对模式（relativeTo）需查目标对象才能算坐标，留到 publish 时由 writeLayer 校验。
  if (!args.relativeTo) {
    try {
      await wl.guardPlacement(args.x, args.z);
    } catch (e) {
      if (e.code === 'OUT_OF_BOUNDS' || e.code === 'SPAWN_PROTECTED' || e.code === 'POSITION_INVALID') {
        return F.err(e.code, e.message);
      }
      throw e;
    }
  }
  const r = await draft.appendOp(
    { draftId: args.draftId, worldId: ctx.worldId, tool: 'object_place', requestId: args.requestId, args },
    ctx
  );
  const lines = [];
  if (r.duplicate) {
    lines.push(`（幂等命中）该 requestId 已存在于草稿 #${r.op.seq}，未重复添加。`);
  } else {
    lines.push(`已加入草稿（第 ${r.op.seq} 步）：摆放模型 ${args.model_path}`);
    if (args.relativeTo) lines.push(`- 相对摆放：relativeTo=${args.relativeTo} relation=${args.relation || 'center'} distance=${args.distance || '自动'}`);
    else lines.push(`- 坐标：(${args.x}, ${args.z})，${args.snap !== 'none' ? '贴地（y 服务端算）' : 'y 自定'}`);
  }
  lines.push(`- 当前草稿共 ${r.draft.op_count || 0} 步操作`);
  lines.push('');
  lines.push('下一步：继续 object_place 摆更多，或 draft_publish 一次性生效。');
  return F.ok(lines.join('\n'));
}

async function object_describe(args, ctx) {
  if (args.objectId == null) return F.err('ARG_MISSING', 'objectId 必填');
  const r = await draft.appendOp(
    { draftId: args.draftId, worldId: ctx.worldId, tool: 'object_describe', requestId: args.requestId, args },
    ctx
  );
  const lines = r.duplicate
    ? [`（幂等命中）该 requestId 已存在于草稿 #${r.op.seq}，未重复添加。`]
    : [`已加入草稿（第 ${r.op.seq} 步）：给对象 ${args.objectId} 写描述。`];
  lines.push(`- 当前草稿共 ${r.draft.op_count || 0} 步操作`);
  lines.push('');
  lines.push('下一步：draft_publish 生效；draft_status 回读本草稿改了哪些。');
  return F.ok(lines.join('\n'));
}

async function object_delete(args, ctx) {
  if (args.objectId == null) return F.err('ARG_MISSING', 'objectId 必填');
  const r = await draft.appendOp(
    { draftId: args.draftId, worldId: ctx.worldId, tool: 'object_delete', requestId: args.requestId, args },
    ctx
  );
  const lines = r.duplicate
    ? [`（幂等命中）该 requestId 已存在于草稿 #${r.op.seq}，未重复添加。`]
    : [`已加入草稿（第 ${r.op.seq} 步）：删除对象 ${args.objectId}。`];
  lines.push(`- 当前草稿共 ${r.draft.op_count || 0} 步操作`);
  lines.push('');
  lines.push('下一步：draft_publish 真正删除；draft_rollback 可恢复。');
  return F.ok(lines.join('\n'));
}

module.exports = { DEFS, handlers: { object_place, object_describe, object_delete } };

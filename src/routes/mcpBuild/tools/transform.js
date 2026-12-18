/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * tools/transform.js — 写工具：object_move / object_rotate / object_scale / object_update（P1）（2026-12-16）
 * 全部「先进 draft」，draft_publish 生效；draft_rollback 按快照恢复。
 */
'use strict';

const draft = require('../../../builder/draftService');
const F = require('../format');

const DEFS = [
  {
    name: 'object_move',
    description: '移动对象位置（先进草稿）。可绝对（x/z，可 snap=ground 贴地），或相对某对象（relativeTo + relation + distance）。必须带 requestId。',
    inputSchema: {
      type: 'object',
      properties: {
        draftId: { type: 'string', description: '草稿 id' },
        objectId: { type: 'string', description: '对象 id' },
        x: { type: 'number', description: '目标 X' },
        y: { type: 'number', description: '目标 Y（可选）' },
        z: { type: 'number', description: '目标 Z' },
        snap: { type: 'string', description: 'ground 贴地 / none' },
        relativeTo: { type: 'string', description: '相对某对象 id' },
        relation: { type: 'string', description: 'center/front/back/left/right' },
        distance: { type: 'number', description: '相对距离（米）' },
        requestId: { type: 'string', description: '幂等键（必填）' },
      },
      required: ['draftId', 'objectId', 'requestId'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'object_rotate',
    description: '旋转对象（绕 Y 轴，度，先进草稿）。必须带 requestId。',
    inputSchema: {
      type: 'object',
      properties: {
        draftId: { type: 'string', description: '草稿 id' },
        objectId: { type: 'string', description: '对象 id' },
        rotation_y: { type: 'number', description: '绕 Y 轴旋转角度（度）' },
        requestId: { type: 'string', description: '幂等键（必填）' },
      },
      required: ['draftId', 'objectId', 'rotation_y', 'requestId'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'object_scale',
    description: '缩放对象（先进草稿）。可 uniform 等比，或分别 scale_x/y/z。必须带 requestId。',
    inputSchema: {
      type: 'object',
      properties: {
        draftId: { type: 'string', description: '草稿 id' },
        objectId: { type: 'string', description: '对象 id' },
        uniform: { type: 'number', description: '等比缩放（如 1.2 放大 20%）' },
        scale_x: { type: 'number', description: 'X 缩放' },
        scale_y: { type: 'number', description: 'Y 缩放' },
        scale_z: { type: 'number', description: 'Z 缩放' },
        requestId: { type: 'string', description: '幂等键（必填）' },
      },
      required: ['draftId', 'objectId', 'requestId'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'object_update',
    description: '更新对象开关属性（先进草稿）：has_collision（碰撞）/ visible（可见）/ cast_shadow / receive_shadow / is_locked。只改显式传入的。必须带 requestId。',
    inputSchema: {
      type: 'object',
      properties: {
        draftId: { type: 'string', description: '草稿 id' },
        objectId: { type: 'string', description: '对象 id' },
        has_collision: { type: 'boolean', description: '碰撞' },
        visible: { type: 'boolean', description: '可见' },
        cast_shadow: { type: 'boolean', description: '投影' },
        receive_shadow: { type: 'boolean', description: '接收阴影' },
        is_locked: { type: 'boolean', description: '锁定' },
        requestId: { type: 'string', description: '幂等键（必填）' },
      },
      required: ['draftId', 'objectId', 'requestId'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
];

function makeHandler(tool, label, reqFields) {
  return async function (args, ctx) {
    for (const f of reqFields) {
      if (args[f] == null) return F.err('ARG_MISSING', `${f} 必填`);
    }
    const r = await draft.appendOp(
      { draftId: args.draftId, worldId: ctx.worldId, tool, requestId: args.requestId, args },
      ctx
    );
    const lines = r.duplicate
      ? [`（幂等命中）该 requestId 已存在于草稿 #${r.op.seq}，未重复添加。`]
      : [`已加入草稿（第 ${r.op.seq} 步）：${label} ${args.objectId}。`];
    lines.push(`- 当前草稿共 ${r.draft.op_count || 0} 步操作`);
    lines.push('');
    lines.push('下一步：draft_publish 生效；draft_rollback 撤回。');
    return F.ok(lines.join('\n'));
  };
}

module.exports = {
  DEFS,
  handlers: {
    object_move: makeHandler('object_move', '移动对象', ['objectId']),
    object_rotate: makeHandler('object_rotate', '旋转对象', ['objectId', 'rotation_y']),
    object_scale: makeHandler('object_scale', '缩放对象', ['objectId']),
    object_update: makeHandler('object_update', '更新对象属性', ['objectId']),
  },
};

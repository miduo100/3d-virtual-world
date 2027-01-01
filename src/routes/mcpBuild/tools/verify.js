/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * tools/verify.js — world_verify（P4 发布后自检）（2026-12-16）
 * 纯服务端几何检查（贴地/边界/重叠/视野），不渲染。回答"对象 X 对不对 / 在不在视野里"。
 */
'use strict';

const verify = require('../../../builder/verifyService');
const F = require('../format');

const DEFS = [
  {
    name: 'world_verify',
    description: '发布后自检：对某个对象（objectId）或某坐标（x,z）做纯几何检查——贴地 / 边界 / 重叠 / 视野（是否在相机前）。'
      + 'camera 不传则回退管理员最近视角信标（view_context），都没有则跳过视野检查并如实说明。',
    inputSchema: {
      type: 'object',
      properties: {
        objectId: { type: 'number', description: '对象 id（与 x/z 二选一）' },
        x: { type: 'number', description: '坐标 X（与 objectId 二选一）' },
        z: { type: 'number', description: '坐标 Z' },
        radius: { type: 'number', exclusiveMinimum: 0, description: '搜索附近对象的半径（米，默认 30）' },
        objectRadius: { type: 'number', exclusiveMinimum: 0, description: '坐标模式下拟放物体的水平包围半径（米，默认 1），用于估算重叠' },
        camera: { type: 'object', description: '{x,y,z,yaw,pitch,fov}（可选）' },
      },
      required: [], additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
];

function _render(title, r) {
  const lines = [];
  if (title) lines.push(title);
  for (const c of r.checks) {
    const mark = c.level === 'ok' ? '✅' : c.level === 'warn' ? '⚠️' : c.level === 'err' ? '❌' : '⏭';
    lines.push(`${mark} ${c.label}`);
  }
  lines.push('');
  lines.push(`总评：${r.verdict}`);
  return lines.join('\n');
}

async function world_verify(args, ctx) {
  try {
    if (args.objectId != null) {
      const r = await verify.checkObject(args.objectId, args.camera);
      const lines = [`对象 [${r.object.id}] ${r.object.name || '(无名)'}（${r.object.type}）@(${r.object.position.x}, ${r.object.position.y}, ${r.object.position.z}）：`];
      lines.push(_render('', r));
      lines.push('');
      lines.push('下一步：贴地异常用 object_move(snap:ground) 修；重叠用 object_move 挪开；视野外可切视角或用 view_context 看。');
      return F.ok(lines.join('\n'),r);
    }
    if (args.x != null && args.z != null) {
      const r = await verify.checkArea(Number(args.x), Number(args.z), args.radius, args.camera, args.objectRadius);
      const lines = [`坐标 (${args.x}, ${args.z}) 自检：`];
      lines.push(_render('', r));
      return F.ok(lines.join('\n'),r);
    }
    return F.err('ARG_MISSING', 'objectId 或 (x,z) 二选一必填');
  } catch (e) {
    return F.err(e.code || 'VERIFY_FAILED', e.message);
  }
}

module.exports = { DEFS, handlers: { world_verify } };

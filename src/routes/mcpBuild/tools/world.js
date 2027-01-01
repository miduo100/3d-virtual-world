/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * tools/world.js — 读工具：world_info / object_list / object_get（2026-12-16）
 */
'use strict';

const wl = require('../../../builder/writeLayer');
const F = require('../format');

/** 工具 JSON Schema 定义（供 tools/list） */
const DEFS = [
  {
    name: 'world_info',
    description: '读取世界概况：世界名/ID、边界（±1000m）、当前在线人数、启用的资产源（local/polyfork）。搭建前先调这个了解环境。',
    inputSchema: {
      type: 'object', properties: {}, required: [], additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'object_list',
    description: '列出世界对象（精简清单 + 分页）。可按类型/区域过滤，或按坐标半径筛选。每页最多 100 条，不返回 threejs_code 等大字段。',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', minimum: 1, maximum: 100, description: '每页条数，默认 20' },
        offset: { type: 'number', minimum: 0, description: '偏移量，默认 0' },
        type: { type: 'string', description: '对象类型过滤，如 uploaded_model' },
        region: { type: 'string', description: '区域过滤（region_id）' },
        x: { type: 'number', description: '圆心 X（配合 z/radius）' },
        z: { type: 'number', description: '圆心 Z（配合 x/radius）' },
        radius: { type: 'number', description: '半径（米），配合 x/z' },
      },
      required: [], additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'object_get',
    description: '读单个对象的完整信息（含描述、包围半径、归属、碰撞开关）。用于定位 id、了解某个对象是什么。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '对象 id（字符串）' },
      },
      required: ['id'], additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
];

async function world_info(args, ctx) {
  const info = await wl.worldInfo();
  const lines = [
    `世界「${info.name}」（worldId=${info.worldId}）`,
    `- 边界：x/z ∈ [${info.bounds.xMin}, ${info.bounds.xMax}]（米）`,
    `- 在线：${info.online.total} 人（登录 ${info.online.user} / 游客 ${info.online.guest}）`,
    `- 启用的资产源：${info.asset_sources.filter((s) => s.enabled).map((s) => s.id).join(', ') || '无'}`,
    '',
    '可使用的搭建流程：',
    '  - object_list / object_get —— 看清现在有什么',
    '  - asset_search —— 从本地资产库找模型',
    '  - draft_begin → compose_place → draft_preview / draft_scene → draft_publish —— 预览后再发布',
    '  - model_describe / describe_missing —— 给模型补描述',
  ];
  lines.push('');
  lines.push('下一步：先用 object_list 看现有对象，或用 asset_search 找要放的模型。');
  return F.ok(lines.join('\n'), { ...info, port: Number(process.env.PORT) });
}

async function object_list(args, ctx) {
  const opts = {
    limit: args.limit, offset: args.offset, type: args.type, region: args.region,
    x: args.x, z: args.z, radius: args.radius,
  };
  const r = await wl.listObjects(opts);
  const lines = [`共 ${r.total} 个对象（第 ${r.offset + 1} ~ ${Math.min(r.offset + r.limit, r.total)} 条）：`];
  if (!r.objects.length) lines.push('- （无对象，可先用 asset_search 找模型再 object_place）');
  const nextOffset = r.offset + r.objects.length < r.total ? r.offset + r.objects.length : null;
  lines.push('完整清单见 structuredContent.objects，旋转为度。' + (nextOffset == null ? '已到末页' : '下一页 offset=' + nextOffset));
  for (const o of r.objects) {
    const desc = o.has_desc ? '｜有描述' : '｜无描述';
    lines.push(`- [${o.id}] ${o.name || '(无名)'}（${o.type}）@(${o.position.x.toFixed(1)}, ${o.position.z.toFixed(1)})${desc}`);
  }
  lines.push('');
  lines.push(`下一步：object_get { id } 看某个对象的详情；或用 x/z/radius 过滤附近对象。`);
  return F.ok(lines.join('\n'), { ...r, nextOffset });
}

async function object_get(args, ctx) {
  const o = await wl.getObject(args.id);
  const lines = [
    `对象 [${o.id}] ${o.name || '(无名)'}`,
    `- 类型：${o.type}｜模型：${o.model_path || '无'}`,
    `- 位置：(${o.position.x.toFixed(2)}, ${o.position.y.toFixed(2)}, ${o.position.z.toFixed(2)})`,
    `- 旋转（度）：(${o.rotation.x}, ${o.rotation.y}, ${o.rotation.z})｜缩放：(${o.scale.x}, ${o.scale.y}, ${o.scale.z})`,
    `- 包围半径：${o.unit_radius != null ? o.unit_radius.toFixed(2) + 'm' : '未知'}`,
    `- 碰撞：${o.has_collision ? '开' : '关'}｜锁定：${o.is_locked ? '是' : '否'}｜可见：${o.visible ? '是' : '否'}`,
    `- 描述：${o.description || '（无 AI 描述）'}`,
  ];
  lines.push('');
  lines.push('下一步：object_describe 写描述、object_place(relativeTo=此 id) 在旁边摆东西、object_delete 删除（都需先 draft_begin）。');
  return F.ok(lines.join('\n'), { object: o });
}

module.exports = { DEFS, handlers: { world_info, object_list, object_get } };

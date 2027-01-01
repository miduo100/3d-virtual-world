/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * tools/bundle.js — bundle_list / bundle_place / compose_place（P2.5 组合套装引擎）（2026-12-16）
 * handler 薄封装，重活在 src/builder/bundleService.js。
 */
'use strict';

const bundleService = require('../../../builder/bundleService');
const F = require('../format');

const coord = { type: 'number' };
const scale = { type: 'number', exclusiveMinimum: 0 };
const shared = {
  groupName: { type: 'string', minLength: 1, maxLength: 80, description: '同批对象使用的编辑器编组名称' },
  autoImport: { type: 'boolean', default: false, description: '显式允许联网导入缺件，导入的资产不随场景草稿回滚' },
  draftId: { type: 'string', description: '可追加到已有草稿；同草稿重复 requestId 不重复添加' },
  publish: { type: 'boolean', default: false, description: '仅显式 true 发布整个草稿，含之前所有操作。默认只加入草稿' },
  dryRun: { type: 'boolean', default: false, description: 'true 优先，只返回完整计划，不导入、不追加、不发布' },
  requestId: { type: 'string', minLength: 1, maxLength: 96, description: '每批的唯一请求键，同草稿重试沿用' },
};
const anchor = {
  x: coord, z: coord,
  rotation: { type: 'number', default: 0, description: '朝向角度，0 朝 +Z，90 朝 +X' },
};
const item = {
  type: 'object', additionalProperties: false,
  properties: {
    model_path: { type: 'string', description: '本地 asset_search 返回的 GLB 路径' },
    assetId: { type: 'string', description: '本地模型数字 ID 或 Polyfork 资产 ID' },
    x: coord, z: coord, u: { type: 'number', description: '相对锚点向右米数' }, v: { type: 'number', description: '向前米数' },
    y: { type: 'number', description: '绝对世界高度，自动 snap=none' },
    snap: { type: 'string', enum: ['ground', 'none'], description: '未指定高度则贴地；none 需配 y' },
    groundOffset: { type: 'number', description: '相对地面高度（米），预演或入稿时取样。与 y 互斥' },
    rotation: { type: 'number', description: '相对锚点旋转角（度），省略继承锚点朝向' },
    rotation_y: { type: 'number', description: '绝对 Y 轴旋转角（度），与 rotation 互斥' },
    scale, scale_x: scale, scale_y: scale, scale_z: scale,
    has_collision: { type: 'boolean', default: false },
    name: { type: 'string', maxLength: 255 }, description: { type: 'string', maxLength: 500 },
  },
  allOf: [
    { oneOf: [{ required: ['model_path'] }, { required: ['assetId'] }] },
    { oneOf: [{ required: ['x', 'z'] }, { required: ['u', 'v'] }] },
    { not: { required: ['y', 'groundOffset'] } }, { not: { required: ['rotation', 'rotation_y'] } },
  ],
};
const DEFS = [
  {
    name: 'bundle_list', description: '列出内置套件、各变体实际件数和可指定的 parts 槽位。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'bundle_place',
    description: '按套件摆放整套或指定槽位。默认只用本地模型，先 dryRun:true 检查，再入草稿。仅 publish:true 才发布。',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['bundleId', 'x', 'z', 'requestId'],
      properties: {
        bundleId: { type: 'string', description: '由 bundle_list 查询' }, ...anchor,
        variant: { type: 'string', default: 'full', enum: ['full', 'half', 'minimal'] },
        parts: { type: 'array', items: { type: 'string' }, minItems: 1, uniqueItems: true, description: '显式槽位 key 列表，优先于 variant' },
        ...shared,
      },
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'compose_place',
    description: '组合 1 至 50 件模型。每件指定 x/z 或锚点局部 u/v，支持贴地、悬空、分轴缩放及编组。dryRun:true 返回完整 structuredContent.items。默认入草稿。',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['items', 'requestId'],
      properties: {
        anchor: { type: 'object', properties: anchor, required: ['x', 'z'], additionalProperties: false },
        items: { type: 'array', minItems: 1, maxItems: 50, items: item }, ...shared,
      },
    },
    annotations: { readOnlyHint: false },
  },
];

function handler(run) {
  return async (args, ctx) => {
    try {
      const { text, data } = await run(args, ctx);
      return F.ok(text, data);
    } catch (e) {
      return F.err(e.code || 'BUNDLE_FAILED', e.message);
    }
  };
}
module.exports = { DEFS, handlers: {
  bundle_list: handler(bundleService.bundleList),
  bundle_place: handler(bundleService.bundlePlace),
  compose_place: handler(bundleService.composePlace),
} };

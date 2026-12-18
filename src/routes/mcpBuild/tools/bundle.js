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

const DEFS = [
  {
    name: 'bundle_list',
    description: '列出内置组合套件（bundle 模板）：id / 标题 / 槽位数 / 变体（full/half/minimal 各多少件）。',
    inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'bundle_place',
    description: '按套件模板一次性摆一套（可整套/半套/子集），同一 draft 原子发布，可回滚。'
      + '资产解析：preferId 本地命中 → 本地搜索 → 在线搜索并自动导入。'
      + 'dryRun=true 只返回计划不落地。',
    inputSchema: {
      type: 'object',
      properties: {
        bundleId: { type: 'string', description: 'bundle_list 返回的 id（如 temple_basic）' },
        x: { type: 'number', description: '锚点 X（主建筑中心）' },
        z: { type: 'number', description: '锚点 Z' },
        rotation: { type: 'number', description: '锚点朝向（度，默认 0）' },
        variant: { type: 'string', description: 'full（默认）/ half / minimal' },
        parts: { type: 'array', items: { type: 'string' }, description: '显式槽位 key 列表（优先于 variant）' },
        autoImport: { type: 'boolean', description: '缺件时允许在线导入（默认 true）' },
        draftId: { type: 'string', description: '追加到已有草稿（可选）' },
        publish: { type: 'boolean', description: '是否直接发布（默认 true）' },
        dryRun: { type: 'boolean', description: '只返回计划不落地（默认 false）' },
        requestId: { type: 'string', description: '幂等键（必填）' },
      },
      required: ['bundleId', 'x', 'z', 'requestId'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'compose_place',
    description: '自由组合：一次提交多件摆放（相对锚点 u/v 或绝对 x/z），同一 draft 原子发布。',
    inputSchema: {
      type: 'object',
      properties: {
        anchor: { type: 'object', description: '{x, z, rotation}，有 anchor 时 item 可用 u/v 局部坐标' },
        items: { type: 'array', maxItems: 50, description: '1~50 项；每项 assetId 或 model_path 二选一；u/v 或 x/z 二选一' },
        autoImport: { type: 'boolean', description: '默认 true' },
        draftId: { type: 'string', description: '追加到已有草稿' },
        publish: { type: 'boolean', description: '默认 true' },
        dryRun: { type: 'boolean', description: '默认 false' },
        requestId: { type: 'string', description: '幂等键（必填）' },
      },
      required: ['items', 'requestId'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
];

async function bundle_list(args, ctx) {
  return F.ok(bundleService.bundleList());
}

async function bundle_place(args, ctx) {
  try {
    return F.ok(await bundleService.bundlePlace(args, ctx));
  } catch (e) {
    return F.err(e.code || 'BUNDLE_PLACE_FAILED', e.message);
  }
}

async function compose_place(args, ctx) {
  try {
    return F.ok(await bundleService.composePlace(args, ctx));
  } catch (e) {
    return F.err(e.code || 'COMPOSE_PLACE_FAILED', e.message);
  }
}

module.exports = { DEFS, handlers: { bundle_list, bundle_place, compose_place } };

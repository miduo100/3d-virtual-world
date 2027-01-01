/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * bundleService.js — 组合/套装引擎（P2.5）（2026-12-16）
 * bundleList() / bundlePlace(args, ctx) / composePlace(args, ctx)。
 * 默认仅用本地资产，整批以事务追加草稿；联网导入及发布需各自显式开启。
 */
'use strict';

const { isDeepStrictEqual } = require('node:util');
const draft = require('./draftService');
const { transaction } = require('./draftDb');
const wl = require('./writeLayer');
const registry = require('./bundleRegistry');
const layout = require('./bundleLayout');
const resolver = require('./assetResolver');
const local = require('./localAssetSearch');
const terrain = require('../worldai/assembly/terrainGround');

function fail(code, message) { throw Object.assign(new Error(message), { code }); }
function checkOptions(args) {
  if (typeof args.requestId !== 'string' || !args.requestId.trim() || args.requestId.length > 96) {
    fail('ARG_MISSING', 'requestId 必须为 1 至 96 字符的字符串');
  }
  for (const k of ['publish', 'dryRun', 'autoImport']) {
    if (args[k] !== undefined && typeof args[k] !== 'boolean') fail('ARG_INVALID', k + ' 必须是布尔值');
  }
  if (args.groupName !== undefined && (typeof args.groupName !== 'string' || !args.groupName.trim() || args.groupName.length > 80)) {
    fail('ARG_INVALID', 'groupName 必须是 1 至 80 字符的编组名称');
  }
}

function bundleList() {
  const bundles = registry.list().map(b => ({
    ...b, description: b.description.replace(/（共\s*\d+\s*件）/, '（共 ' + b.partCounts.full + ' 件）'),
    slots: registry.get(b.id).slots.map(s => ({ key: s.key, label: s.label, count: s.layout.length })),
  }));
  const lines = [`内置套件 ${bundles.length} 个：`];
  for (const b of bundles) {
    const variants = b.variants.map(v => `${v}(${b.partCounts[v]}件)`).join(' / ');
    lines.push(`- ${b.id}｜${b.title}｜${b.slotCount} 槽位｜变体 ${variants}`, b.description,
      '  parts: ' + b.slots.map(s => s.key).join(', '));
  }
  lines.push('用 bundle_place 或 compose_place，先传 dryRun:true 预演。默认只进草稿。');
  return { text: lines.join('\n'), data: { bundles } };
}

function anchorOf(a) {
  if (!Number.isFinite(a.x) || !Number.isFinite(a.z)) fail('ARG_MISSING', '锚点需要数值 x、z');
  if (a.rotation !== undefined && !Number.isFinite(a.rotation)) fail('ARG_INVALID', 'rotation 必须为度数');
  return { x: a.x, z: a.z, rotation: a.rotation ?? 0 };
}

// 地形偏移在计划阶段取样后冻结为绝对高度。普通贴地保持发布时按服务端地形计算。
async function height(it, world) {
  if (it.y !== undefined && (it.groundOffset !== undefined || it.snap === 'ground')) {
    fail('ARG_INVALID', '绝对 y 与 groundOffset 或 snap=ground 互斥');
  }
  if (it.snap === 'none' && it.y === undefined) fail('ARG_MISSING', 'snap=none 需要 y');
  if (it.snap !== undefined && !['ground', 'none'].includes(it.snap)) fail('ARG_INVALID', 'snap 必须为 ground 或 none');
  if (it.y !== undefined) return { y: it.y, snap: 'none' };
  const ground = await terrain.groundAt(world.x, world.z);
  if (ground != null && !Number.isFinite(ground)) fail('GROUND_UNKNOWN', '无法计算该处地面高度，请明确指定 y');
  if (it.groundOffset !== undefined) return { y: (ground ?? 0) + it.groundOffset, snap: 'none', groundOffset: it.groundOffset };
  return { y: ground ?? 0, snap: 'ground' };
}

function validateItem(it, index) {
  if (!it || typeof it !== 'object' || Array.isArray(it)) fail('ARG_INVALID', `items[${index}] 必须为对象`);
  if (!!it.model_path === !!it.assetId) fail('ARG_MISSING', `items[${index}] 必须且只能指定 model_path 或 assetId`);
  for (const k of ['u','v','x','y','z','rotation','rotation_y','groundOffset','scale','scale_x','scale_y','scale_z']) {
    if (it[k] !== undefined && (!Number.isFinite(it[k]) || (k.startsWith('scale') && it[k] <= 0))) {
      fail('ARG_INVALID', `items[${index}].${k} 应为有限数值，缩放必须大于零`);
    }
  }
  if (it.has_collision !== undefined && typeof it.has_collision !== 'boolean') fail('ARG_INVALID', 'has_collision 应为布尔值');
  if (it.rotation !== undefined && it.rotation_y !== undefined) fail('ARG_INVALID', 'rotation 与 rotation_y 互斥');
  for (const [k, max] of [['name', 255], ['description', 500]]) {
    if (it[k] !== undefined && (typeof it[k] !== 'string' || it[k].length > max)) fail('ARG_INVALID', k + ' 需为字符串且不超过 ' + max + ' 字');
  }
}

async function resolveItem(it, args, ctx) {
  if (it.model_path) {
    if (!await local.available(it.model_path)) fail('MODEL_NOT_FOUND', '找不到可用的本地 GLB：' + it.model_path);
    return { model_path: it.model_path, source: 'model_path' };
  }
  const id = String(it.assetId);
  const numeric = /^\d+$/.test(id);
  if (numeric && Number(id) > 2147483647) fail('BAD_ASSET_ID', '本地资产 id 超出范围');
  if (!numeric && !require('../services/freeAssetProviders').getProvider('polyfork').idRe.test(id)) {
    fail('BAD_ASSET_ID', 'Polyfork 资产 ID 格式不正确');
  }
  const hit = numeric ? await local.findById(id) : await resolver._findImportedById(id);
  if (hit) return { model_path: hit.path, source: 'local-imported', modelId: hit.id };
  if (numeric) fail('MODEL_NOT_FOUND', '本地模型不存在或文件不可用：' + id);
  if (!(await wl.isSourceEnabled('polyfork'))) fail('ASSET_SOURCE_DISABLED', '未启用 polyfork，无法导入 ' + id);
  if (!args.autoImport) fail('IMPORT_REQUIRED', '请先通过 asset_import 导入 ' + id + '，或显式启用 autoImport');
  if (!ctx.scopes?.includes('world:assets')) fail('SCOPE_DENIED', '导入需要 world:assets');
  if (args.dryRun) return { source: 'need_import', onlineId: id };
  const imp = await resolver.importOnlineAsset('polyfork', id, it.name);
  return { model_path: imp.model_path, source: 'imported', modelId: imp.modelId };
}

async function composePlace(args, ctx) {
  checkOptions(args);
  if (!Array.isArray(args.items) || !args.items.length || args.items.length > 50) fail('ARG_MISSING', 'items 必填，最多 50 项');
  const anchor = args.anchor ? anchorOf(args.anchor) : null;
  const items = [];
  for (const [index, it] of args.items.entries()) {
    validateItem(it, index);
    let world;
    if (it.u !== undefined || it.v !== undefined) {
      if (!anchor || it.u == null || it.v == null || it.x != null || it.z != null) fail('ARG_MISSING', '局部坐标需 anchor 和 u/v，不可同时传 x/z');
      world = layout.localToWorld(anchor, it.u, it.v);
    } else if (it.x != null && it.z != null) world = { x: it.x, z: it.z };
    else fail('ARG_MISSING', `items[${index}] 需要 u/v 或 x/z`);
    await wl.guardPlacement(world.x, world.z);
    items.push({
      index, name: it.name || `item${index + 1}`, ...world, ...await height(it, world),
      rotation_y: it.rotation_y ?? ((anchor?.rotation ?? 0) + (it.rotation ?? 0)),
      scale_x: it.scale_x ?? it.scale ?? 1, scale_y: it.scale_y ?? it.scale ?? 1, scale_z: it.scale_z ?? it.scale ?? 1,
      description: it.description || '', has_collision: it.has_collision ?? false,
    });
  }
  const cache = new Map();
  for (const item of items) {
    const input = args.items[item.index];
    const key = input.model_path ? 'path:' + input.model_path : 'id:' + input.assetId;
    if (!cache.has(key)) cache.set(key, await resolveItem(input, args, ctx));
    Object.assign(item, cache.get(key));
  }
  return submit('compose_place', items, args, ctx);
}

async function bundlePlace(args, ctx) {
  checkOptions(args);
  if (!args.bundleId) fail('ARG_MISSING', 'bundleId 必填');
  const bundle = registry.get(args.bundleId);
  if (!bundle) fail('BUNDLE_NOT_FOUND', '套件不存在，可用：' + registry.list().map(b => b.id).join(', '));
  const anchor = anchorOf(args);
  const keys = layout.resolveSlotKeys(bundle, args.parts, args.variant);
  const { plans } = layout.expandBundle(bundle, anchor, keys);
  const cache = new Map();
  const items = [];
  for (const { world } of plans) await wl.guardPlacement(world.x, world.z);
  for (const p of plans) {
    if (!cache.has(p.slotKey)) cache.set(p.slotKey, await resolver.resolveSlot(p.slot, {
      autoImport: args.autoImport === true, dryRun: args.dryRun, hasAssetsScope: ctx.scopes?.includes('world:assets') === true,
    }));
    const hit = cache.get(p.slotKey);
    if (!hit.ok) fail(hit.code || 'SLOT_MISSING', hit.message + '。请选其他变体或用 parts 明确要摆的槽位。');
    const { ok, ...asset } = hit;
    items.push({
      index: p.index, slotKey: p.slotKey, name: p.label, ...p.world, ...await height({}, p.world), ...asset,
      rotation_y: p.rotation_y, scale_x: 1, scale_y: 1, scale_z: 1, description: p.slot.description || '', has_collision: false,
    });
  }
  return submit(bundle.title, items, args, ctx);
}

async function submit(title, items, args, ctx) {
  if (!items.length) fail('ARG_MISSING', '没有可提交的项目');
  const data = { dryRun: !!args.dryRun, published: false, count: items.length, items };
  if (args.groupName) data.groupName = args.groupName.trim();
  if (!args.dryRun) {
    // 导入和发布各自有独立副作用。仅将开草稿和整批追加纳入同一事务。
    const draftId = await transaction(async () => {
      const id = args.draftId || (await draft.begin({ worldId: ctx.worldId, tokenId: ctx.tokenId })).id;
      const active = await draft.getActiveDraft(id, ctx.worldId, true);
      if (active.status !== 'open') fail('DRAFT_CLOSED', '草稿不是打开状态');
      for (const item of items) {
        const { index, slotKey, source, modelId, imported, groundOffset, ...fields } = item;
        const requestId = `${args.requestId}:${slotKey || 'item'}:${index}`;
        const opArgs = { ...fields, draftId: id, requestId };
        if (data.groupName) opArgs.groupName = data.groupName;
        if (fields.snap === 'ground') delete opArgs.y;
        const r = await draft.appendOp({ draftId: id, worldId: ctx.worldId, tool: 'object_place', requestId, args: opArgs }, ctx);
        if (r.duplicate && (r.op.tool !== 'object_place' || !isDeepStrictEqual(r.op.args, JSON.parse(JSON.stringify(opArgs))))) {
          fail('REQUEST_ID_CONFLICT', '该 requestId 已关联不同摆放参数，请换新键');
        }
        item.seq = r.op.seq;
        item.duplicate = r.duplicate;
      }
      data.opCount = (await draft.readOps(id, ctx.worldId)).ops.length;
      return id;
    });
    data.draftId = draftId;
    if (args.publish === true) {
      let result;
      try {
        result = await draft.publish({ draftId, worldId: ctx.worldId, tokenId: ctx.tokenId,
          tokenPrefix: ctx.prefix, expectedCount: data.opCount });
      } catch (err) {
        throw Object.assign(new Error(`draft ${draftId}：${err.message}`), { code: err.code || 'PUBLISH_FAILED' });
      }
      data.published = true;
      data.rev = result.rev;
      if (result.warning) data.warning = result.warning;
      for (const item of items) item.id = result.opIds?.[item.seq]?.[0] ?? null;
    }
  }
  const state = data.dryRun ? '计划（dryRun，未落地）' : data.published ? '已发布' : '已加入草稿，未发布';
  const lines = [`${title} ${state}，共 ${items.length} 件${data.draftId ? '（draft ' + data.draftId + '）' : ''}${data.published ? ' rev=' + data.rev : ''}`];
  for (const it of items.slice(0, 11)) {
    lines.push(`- [${it.id ?? it.seq ?? '?'}] ${it.name} @(${it.x}, ${it.y}, ${it.z}) ← ${it.source}`);
  }
  if (items.length > 11) lines.push('完整清单见 structuredContent.items');
  if (data.warning) lines.push('注意：' + data.warning);
  if (!data.dryRun) lines.push(data.published ? 'draft_rollback 可整体撤回。' : '请用 draft_preview 检查后再 draft_publish。');
  return { text: lines.join('\n'), data };
}

module.exports = { bundleList, bundlePlace, composePlace };

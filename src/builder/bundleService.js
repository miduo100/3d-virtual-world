/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * bundleService.js — 组合/套装引擎（P2.5）（2026-12-16）
 * bundleList() / bundlePlace(args, ctx) / composePlace(args, ctx)。
 * 流程：解析槽位 → 逐件解析资产（preferId→本地→在线导入）→ 算世界坐标 → guard → 同一 draft 批量 object_place → publish。
 */
'use strict';

const draft = require('./draftService');
const wl = require('./writeLayer');
const registry = require('./bundleRegistry');
const layout = require('./bundleLayout');
const resolver = require('./assetResolver');

function _err(code, msg) { const e = new Error(msg); e.code = code; return e; }
function _hasAssets(ctx) { return (ctx && ctx.scopes || []).includes('world:assets'); }

/** 渲染摆放结果文本（≤1.5KB；每件 1 行，超 11 行折叠） */
function _renderResult(title, items, draftId, pub, conflicts) {
  const lines = [title];
  const shown = items.slice(0, 11);
  for (const it of shown) {
    if (it.skipped) { lines.push(`- ⏭ 跳过：${it.label}（${it.skipReason}）`); continue; }
    const src = { 'local-imported': '本地', local: '本地', imported: '新导入', need_import: '待导入' }[it.source] || it.source;
    lines.push(`- [${it.id || '?'}] ${it.label} @(${it.world.x.toFixed(1)}, ${it.world.z.toFixed(1)}) ← ${src}`);
  }
  if (items.length > 11) lines.push(`  …等 ${items.length} 件`);
  if (conflicts && conflicts.length) lines.push(`⚠️ 冲突提示：${conflicts.slice(0, 3).join('；')}`);
  lines.push(`下一步：${draftId ? `draft_rollback 可整体撤回（draft ${draftId}…${pub ? '，已发布 rev=' + pub.rev : ''}）` : '（dryRun 未落地）'}`);
  return lines.join('\n');
}

/** 只读：列出内置套件 */
function bundleList() {
  const list = registry.list();
  const lines = [`内置套件 ${list.length} 个：`];
  if (!list.length) lines.push('- （无）');
  for (const b of list) {
    const variants = b.variants.map((v) => `${v}(${b.partCounts[v] || 0}件)`).join(' / ');
    lines.push(`- ${b.id}｜${b.title}｜${b.slotCount} 槽位｜变体 ${variants || '—'}`);
    lines.push(`  ${b.description}`);
  }
  lines.push('');
  lines.push('下一步：bundle_place { bundleId, x, z } 一键摆一套；compose_place 自由组合。');
  return lines.join('\n');
}

/** 一键摆一套（§3.2） */
async function bundlePlace(args, ctx) {
  const bundleId = String(args.bundleId || '');
  if (!bundleId) throw _err('ARG_MISSING', 'bundleId 必填');
  const bundle = registry.get(bundleId);
  if (!bundle) throw _err('BUNDLE_NOT_FOUND', `套件不存在：${bundleId}。可用：${registry.list().map((b) => b.id).join(', ')}`);
  if (args.x == null || args.z == null) throw _err('ARG_MISSING', 'x/z 必填（锚点坐标）');
  const anchor = { x: Number(args.x), z: Number(args.z), rotation: Number(args.rotation) || 0 };
  const dryRun = args.dryRun === true;
  const publish = args.publish !== false;
  const hasAssetsScope = _hasAssets(ctx);

  const slotKeys = layout.resolveSlotKeys(bundle, args.parts, args.variant);
  const { plans } = layout.expandBundle(bundle, anchor, slotKeys);

  const resolved = [];
  const missing = [];
  for (const plan of plans) {
    try { await wl.guardPlacement(plan.world.x, plan.world.z); } catch (e) { throw _err(e.code, e.message); }
    const r = await resolver.resolveSlot(plan.slot, { autoImport: args.autoImport !== false, hasAssetsScope, dryRun });
    if (!r.ok) {
      if (plan.slot.required) missing.push(r.message);
      else resolved.push({ ...plan, skipped: true, skipReason: r.message });
      continue;
    }
    resolved.push({ ...plan, ...r });
  }
  if (missing.length) throw _err('SLOT_MISSING', missing.join('；'));

  if (dryRun) {
    return _renderResult(`套件「${bundle.title}」· ${args.variant || 'full'} 计划（dryRun，未落地）共 ${resolved.length} 件：`, resolved, null, null, null);
  }

  let draftId = args.draftId || null;
  if (!draftId) draftId = (await draft.begin({ worldId: ctx.worldId, tokenId: ctx.tokenId })).id;

  const placedIds = [];
  for (const item of resolved) {
    if (item.skipped) continue;
    const opArgs = {
      draftId, model_path: item.model_path, x: item.world.x, z: item.world.z, snap: 'ground',
      name: item.label, rotation_y: item.rotation_y, description: item.slot.description,
      requestId: `${args.requestId}:${item.slotKey}:${item.index}`,
    };
    await draft.appendOp({ draftId, worldId: ctx.worldId, tool: 'object_place', requestId: opArgs.requestId, args: opArgs }, ctx);
    placedIds.push(opArgs.requestId);
  }

  if (!publish) {
    return `已加入草稿 ${draftId}（共 ${resolved.filter((r) => !r.skipped).length} 件），未发布。下一步 draft_publish。`;
  }
  const pub = await draft.publish({ draftId, worldId: ctx.worldId, tokenId: ctx.tokenId, tokenPrefix: ctx.prefix });
  // 把对象 id 按顺序填到非 skipped 的 item（返回文本含 [id]）
  let idIdx = 0;
  for (const it of resolved) {
    if (it.skipped) continue;
    it.id = pub.ids[idIdx] != null ? String(pub.ids[idIdx]) : '?';
    idIdx++;
  }
  return _renderResult(`已按套件「${bundle.title}」摆放 ${resolved.filter((r) => !r.skipped).length} 件（draft ${draftId}… → published，rev=${pub.rev}）：`, resolved, draftId, pub, null);
}

/** 自由组合（§3.3） */
async function composePlace(args, ctx) {
  const items = args.items;
  if (!Array.isArray(items) || !items.length) throw _err('ARG_MISSING', 'items 必填（1~50 项）');
  if (items.length > 50) throw _err('ARG_MISSING', 'items 最多 50 项（当前 ' + items.length + '）');
  const anchor = args.anchor ? { x: Number(args.anchor.x), z: Number(args.anchor.z), rotation: Number(args.anchor.rotation) || 0 } : null;
  const dryRun = args.dryRun === true;
  const publish = args.publish !== false;
  const hasAssetsScope = _hasAssets(ctx);

  const resolved = [];
  const missing = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i] || {};
    let world;
    if (it.u != null && it.v != null) {
      if (!anchor) { missing.push(`item[${i}] 用了 u/v 但没给 anchor`); continue; }
      world = layout.localToWorld(anchor, it.u, it.v);
    } else if (it.x != null && it.z != null) {
      world = { x: Number(it.x), z: Number(it.z) };
    } else { missing.push(`item[${i}] 位置缺失（要 u/v 或 x/z）`); continue; }
    try { await wl.guardPlacement(world.x, world.z); } catch (e) { throw _err(e.code, e.message); }

    let model_path = null, source = 'model_path';
    if (it.model_path) {
      model_path = String(it.model_path);
    } else if (it.assetId) {
      const hit = await resolver._findImportedById(String(it.assetId));
      if (hit) { model_path = hit.path; source = 'local-imported'; }
      else if (args.autoImport !== false) {
        if (!hasAssetsScope) throw _err('SCOPE_DENIED', `item[${i}] 需在线导入，但缺 world:assets`);
        if (!(await wl.isSourceEnabled('polyfork'))) throw _err('ASSET_SOURCE_DISABLED', `item[${i}] 需在线导入，但资产源 polyfork 未启用`);
        if (dryRun) { source = 'need_import'; }
        else { const imp = await resolver.importOnlineAsset('polyfork', String(it.assetId), String(it.name || '')); model_path = imp.model_path; source = 'imported'; }
      } else { missing.push(`item[${i}] assetId 未导入且 autoImport=false`); continue; }
    } else { missing.push(`item[${i}] 缺 assetId 或 model_path`); continue; }

    const baseRot = anchor ? (Number(anchor.rotation) || 0) : 0;
    const rot = it.rotation_y != null ? Number(it.rotation_y)
      : (it.rotation != null ? baseRot + Number(it.rotation) : baseRot);
    resolved.push({
      index: i, label: String(it.name || `item${i + 1}`), world, model_path, source,
      rotation_y: rot, scale_x: it.scale_x, scale_y: it.scale_y, scale_z: it.scale_z,
      description: it.description, has_collision: it.has_collision,
    });
  }
  if (missing.length) throw _err('ARG_MISSING', missing.join('；'));

  if (dryRun) {
    return _renderResult(`compose_place 计划（dryRun，未落地）共 ${resolved.length} 项：`, resolved, null, null, null);
  }

  let draftId = args.draftId || null;
  if (!draftId) draftId = (await draft.begin({ worldId: ctx.worldId, tokenId: ctx.tokenId })).id;

  for (const item of resolved) {
    const opArgs = {
      draftId, model_path: item.model_path, x: item.world.x, z: item.world.z, snap: 'ground',
      name: item.label, rotation_y: item.rotation_y, requestId: `${args.requestId}:item:${item.index}`,
    };
    if (item.scale_x != null) opArgs.scale_x = item.scale_x;
    if (item.scale_y != null) opArgs.scale_y = item.scale_y;
    if (item.scale_z != null) opArgs.scale_z = item.scale_z;
    if (item.description != null) opArgs.description = item.description;
    if (item.has_collision != null) opArgs.has_collision = item.has_collision;
    await draft.appendOp({ draftId, worldId: ctx.worldId, tool: 'object_place', requestId: opArgs.requestId, args: opArgs }, ctx);
  }

  if (!publish) {
    return `已加入草稿 ${draftId}（共 ${resolved.length} 项），未发布。下一步 draft_publish。`;
  }
  const pub = await draft.publish({ draftId, worldId: ctx.worldId, tokenId: ctx.tokenId, tokenPrefix: ctx.prefix });
  let idIdx2 = 0;
  for (const it of resolved) { it.id = pub.ids[idIdx2] != null ? String(pub.ids[idIdx2]) : '?'; idIdx2++; }
  return _renderResult(`compose_place 已摆放 ${resolved.length} 项（draft ${draftId}… → published，rev=${pub.rev}）：`, resolved, draftId, pub, null);
}

module.exports = { bundleList, bundlePlace, composePlace };

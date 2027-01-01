/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * assetResolver.js — 组合套件资产解析 + 在线导入（P2.5）（2026-12-16）
 * resolveSlot：preferId 本地命中 → 本地搜索 → 在线搜索+导入（第一个成功即用）。
 * importOnlineAsset：从 tools/assets.js 抽出的共享导入（assets.js 调用它，避免两份逻辑各自演化）。
 */
'use strict';

const { query } = require('../database/db');
const wl = require('./writeLayer');
const local = require('./localAssetSearch');

/** 查 preferId 是否已导入本地：uploaded_models 里 path 含 /free/polyfork/<id>.glb 或 file_name=polyfork-<id>.glb */
async function _findImportedById(polyforkId) {
  const r = await query(
    `SELECT id, path FROM uploaded_models
      WHERE file_name = $1 OR path = $2
      ORDER BY id DESC LIMIT 1`,
    [`polyfork-${polyforkId}.glb`, `/models/uploaded/free/polyfork/${polyforkId}.glb`]
  );
  const hit = r.rows[0];
  return hit && await local.available(hit.path) ? hit : null;
}

/** 共享导入：provider + id → ensureLocalGlb（幂等）。返回 { model_path, modelId, size, reused }。
 *  不查 isSourceEnabled（由调用方各自查，保持各自错误文案）。 */
async function importOnlineAsset(providerId, id, title) {
  const freeAssets = require('../routes/freeAssets');
  const providers = require('../services/freeAssetProviders');
  const p = providers.getProvider(providerId);
  if (!p || !p.idRe) { const e = new Error('UNKNOWN_PROVIDER：未知资产源 ' + providerId); e.code = 'UNKNOWN_PROVIDER'; throw e; }
  if (!p.idRe.test(id)) throw Object.assign(new Error('资产 id 格式错误'), { code: 'BAD_ASSET_ID' });
  const r = await freeAssets.ensureLocalGlb(p, String(id), String(title || ''));
  return { model_path: r.webPath, modelId: r.modelId, size: r.size, reused: r.reused };
}

/** 在线搜索（直接 fetch 上游 Polyfork，不走自己服务器）。返回结果数组（含 id/title/cls/tris/size）。 */
async function _searchOnline(q, limit = 5) {
  const providers = require('../services/freeAssetProviders');
  const p = providers.getProvider('polyfork');
  const u = new URL(p.searchApi);
  u.searchParams.set('free', '1');
  u.searchParams.set('per_page', String(limit));
  if (q) u.searchParams.set('q', String(q).slice(0, 80));
  const resp = await fetch(u.toString(), { headers: { 'User-Agent': 'virtual-world/1.0' }, signal: AbortSignal.timeout(8000) });
  if (!resp.ok) throw new Error('HTTP ' + resp.status);
  const j = await resp.json();
  return (j && (j.results || j.assets || j.items)) || [];
}

/**
 * 解析一个槽位的资产。按 preferId → 本地搜索 → 在线搜索+导入 顺序，第一个成功即用。
 * @returns {{ok:true, model_path, source, modelId?, imported?}} 或 {ok:false, code, message}
 */
async function resolveSlot(slot, opts) {
  const o = opts || {};
  const autoImport = o.autoImport === true;
  const hasAssetsScope = o.hasAssetsScope !== false;

  // ① preferId 本地命中（不管 online 开没开都能用）
  const localOn = await wl.isSourceEnabled('local');
  if (localOn && slot.preferId) {
    const hit = await _findImportedById(slot.preferId);
    if (hit) return { ok: true, model_path: hit.path, source: 'local-imported' };
  }

  // ② 本地搜索
  if (localOn && Array.isArray(slot.searchLocal) && slot.searchLocal.length) {
    const found = await local.search({ q: slot.searchLocal.join(' '), limit: 5 });
    if (found.length) {
      let pick = null;
      if (slot.matchLocalRe) {
        try {
          const re = new RegExp(slot.matchLocalRe, 'i');
          pick = found.find((m) => (m.name || '').match(re));
        } catch (e) { /* 正则非法就忽略 */ }
      }
      if (!pick) pick = found[0];
      if (pick) return { ok: true, model_path: pick.model_path, source: 'local', modelId: pick.id };
    }
  }

  // ③ 在线搜索 + 导入（需 autoImport + polyfork 启用 + world:assets scope）
  if (autoImport && Array.isArray(slot.searchOnline) && slot.searchOnline.length) {
    if (!(await wl.isSourceEnabled('polyfork'))) {
      return { ok: false, code: 'ASSET_SOURCE_DISABLED', message: `槽位「${slot.label}」本地无资产，且在线源 polyfork 未启用` };
    }
    if (!hasAssetsScope) {
      return { ok: false, code: 'SCOPE_DENIED', message: `槽位「${slot.label}」需要在线导入，但本令牌缺 world:assets 权限` };
    }
    try {
      const items = await _searchOnline(slot.searchOnline[0], 5);
      if (items.length) {
        let pick = null;
        if (slot.matchTitleRe) {
          try {
            const re = new RegExp(slot.matchTitleRe, 'i');
            pick = items.find((it) => (it.title || '').match(re));
          } catch (e) { /* 忽略 */ }
        }
        if (!pick) pick = items[0];
        // dryRun 只标 need_import，不真下载（由 bundleService 在非 dryRun 时统一 import）
        if (o.dryRun) {
          return { ok: true, source: 'need_import', onlineId: pick.id, onlineTitle: pick.title };
        }
        const imp = await importOnlineAsset('polyfork', pick.id, pick.title);
        return { ok: true, model_path: imp.model_path, source: 'imported', modelId: imp.modelId, imported: !imp.reused };
      }
    } catch (e) {
      return { ok: false, code: 'IMPORT_FAILED', message: `槽位「${slot.label}」在线导入失败：${e && e.message}` };
    }
  }

  return { ok: false, code: 'SLOT_MISSING', message: `槽位「${slot.label}」找不到可用模型（${autoImport ? '本地及在线均未命中' : '仅查本地库，未开启自动导入'}）` };
}

module.exports = { resolveSlot, importOnlineAsset, _findImportedById };

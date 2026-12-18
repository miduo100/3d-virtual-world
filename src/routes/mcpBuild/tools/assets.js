/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * tools/assets.js — asset_search（local；online 分支 P1）（2026-12-16）
 */
'use strict';

const wl = require('../../../builder/writeLayer');
const F = require('../format');

const DEFS = [
  {
    name: 'asset_search',
    description: '搜索可用模型资产。source=local 查本地 uploaded_models（name/描述/分类）；'
      + 'source=online 查 Polyfork（需资产源 polyfork 启用）；source=both 合并。'
      + '无描述的资产会如实标注「无描述」。',
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string', description: '搜索关键词' },
        source: { type: 'string', description: 'local（默认）/ online / both' },
        cls: { type: 'string', description: '分类过滤（local 用 category；online 用 class）' },
        limit: { type: 'number', minimum: 1, maximum: 50, description: '条数，默认 20' },
      },
      required: [], additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'asset_import',
    description: '从在线资产源（Polyfork）下载单个 GLB 并入库（幂等，已导入则秒回）。'
      + '需资产源 polyfork 启用（默认关，后台勾开并确认许可）。返回 model_path 供 object_place 使用。'
      + '遵守许可：免费商用免署名，禁止再分发文件本体。',
    inputSchema: {
      type: 'object',
      properties: {
        provider: { type: 'string', description: '资产源，默认 polyfork' },
        id: { type: 'string', description: '资产 id（asset_search online 返回的 id）' },
        title: { type: 'string', description: '资产标题（可选，用于命名）' },
      },
      required: ['id'], additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
];

async function asset_search(args, ctx) {
  const source = String(args.source || 'local');
  const limit = F.page(args.limit);
  const localOn = await wl.isSourceEnabled('local');
  const polyforkOn = await wl.isSourceEnabled('polyfork');
  const lines = [];

  const wantLocal = source === 'local' || source === 'both';
  const wantOnline = source === 'online' || source === 'both';

  if (wantLocal && !localOn) {
    lines.push('⚠️ 本地资产源（local）当前未启用。');
  } else if (wantLocal) {
    const r = await wl.searchLocalAssets({ q: args.q, cls: args.cls, limit });
    lines.push(`【本地库】${r.length} 条${args.q ? `（匹配「${args.q}」）` : ''}：`);
    if (!r.length) lines.push('- 没有匹配的本地模型（可换关键词，或等 polyfork 启用后搜在线资产）');
    for (const m of r) {
      lines.push(`- [${m.id}] ${m.name || '(无名)'}｜${m.category}｜${m.description || '（无描述）'}`);
      lines.push(`    model_path: ${m.model_path}`);
    }
  }

  if (wantOnline) {
    if (!polyforkOn) {
      lines.push('⚠️ 在线资产源（polyfork）默认关闭：需管理员在后台勾选启用并确认许可，之后才能联网搜索 Polyfork。');
    } else {
      try {
        const providers = require('../../../services/freeAssetProviders');
        const p = providers.getProvider('polyfork');
        const u = new URL(p.searchApi);
        u.searchParams.set('free', '1');
        u.searchParams.set('per_page', String(Math.min(24, limit)));
        if (args.q) u.searchParams.set('q', String(args.q).slice(0, 80));
        if (args.cls) u.searchParams.set('class', String(args.cls).slice(0, 30));
        const resp = await fetch(u.toString(), { headers: { 'User-Agent': 'virtual-world/1.0' }, signal: AbortSignal.timeout(8000) });
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        const j = await resp.json();
        const items = (j && (j.results || j.assets || j.items)) || [];
        lines.push(`【Polyfork 在线】${items.length} 条${args.q ? `（匹配「${args.q}」）` : ''}：`);
        if (!items.length) lines.push('- 没有匹配结果');
        for (const it of items.slice(0, limit)) {
          lines.push(`- [${it.id}] ${it.title || '(无名)'}｜${it.cls || '?'}｜${it.tris ? it.tris + ' 面' : ''}｜${it.size ? '尺寸 ' + JSON.stringify(it.size) : ''}`);
        }
      } catch (e) {
        lines.push('⚠️ 在线搜索失败：' + String(e && e.message) + '（可能是网络/源不可达，稍后再试）');
      }
    }
  }

  lines.push('');
  lines.push('下一步：把选中的 model_path 交给 object_place（记得先 draft_begin）；在线资产先 asset_import 导入。');
  return F.ok(lines.join('\n'));
}

async function asset_import(args, ctx) {
  const providerId = String(args.provider || 'polyfork');
  if (!(await wl.isSourceEnabled(providerId))) {
    return F.err('ASSET_SOURCE_DISABLED', `资产源 ${providerId} 未启用（默认关，需管理员在后台勾开并确认许可）`);
  }
  try {
    const assetResolver = require('../../../builder/assetResolver');
    const r = await assetResolver.importOnlineAsset(providerId, String(args.id), String(args.title || ''));
    const lines = [
      `已导入资产：${args.id}${r.reused ? '（本地已存在，复用）' : ''}`,
      `- model_path: ${r.model_path}`,
      `- modelId: ${r.modelId}｜大小 ${Math.round((r.size || 0) / 1024)} KB`,
      '',
      '下一步：用 model_path 调 object_place 摆进世界（先 draft_begin）。',
    ];
    return F.ok(lines.join('\n'));
  } catch (e) {
    return F.err(e.code || 'IMPORT_FAILED', e.message);
  }
}

module.exports = { DEFS, handlers: { asset_search, asset_import } };

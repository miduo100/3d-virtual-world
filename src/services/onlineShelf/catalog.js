'use strict';

const providers = require('../freeAssetProviders');

// The browser displays this URL as an image. The server never fetches a URL
// from kit metadata. Upstream JSON requests use the provider whitelist only.
function imageUrl(value, provider) {
  if (typeof value !== 'string' || !value.trim()) return '';
  try {
    const url = new URL(value, provider.homepage);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
  } catch { /* Older kits may have no artwork. */ }
  return '';
}

// On these kits the default WebP is a close-up (e.g. a New York diner).
// The alternate cover shows the full set from further away.
const preferOverview = new Set([
  'medieval-village-kit-ca0b43', 'nyc-city-kit-fbca88', 'pirate-cove-2ebea4',
  'nature-forest-kit-f29d6a', 'japanese-suburban-city-street-baa482', 'cozy-farm-cc979f',
  'coral-reef-a7128a', 'office-794453', 'neighborhood-pathways-kit-a992cf',
  'clockwork-hand-adornments-kit-3aeccc'
]);

// Polyfork's kit images live outside its asset thumbnail API. Never use
// a part thumbnail here, even if the kit has no composition yet.
function kitArt(kit, provider) {
  if (provider.id !== 'polyfork' || typeof kit.id !== 'string' || !provider.kitIdRe.test(kit.id)) return { thumb: '' };
  const id = encodeURIComponent(kit.id);
  const url = path => new URL(path, provider.homepage).href;
  const thumb = url('/img/t/320/kit/' + id + '.webp');
  const poster = url('/img/t/1200/kit/' + id + '.webp');
  const approved = url('/kits/' + id + '/approved.png');
  const cover = url('/kits/' + id + '/cover.png');
  if (kit.status === 'filling-up' || preferOverview.has(kit.id)) {
    return { thumb: cover, poster: cover, coverFallbacks: [thumb, approved] };
  }
  return { thumb, poster, coverFallbacks: [cover, approved] };
}

function detail(data, provider, hasKey) {
  const parts = (data.parts || []).map(a => ({
    id: a.id,
    key: a.key || a.id,
    title: a.title || a.id,
    cls: a.class || '',
    tris: a.triangles || 0,
    size: a.size_m || null,
    thumb: imageUrl(a.thumbnail, provider)
  }));
  const layout = hasKey && Array.isArray(data.layout) ? data.layout : null;
  return {
    id: data.id,
    title: data.title || data.id,
    status: data.status || '',
    page: data.page || '',
    partsPublished: data.parts_published || parts.length,
    composition: data.composition || null,
    usage: data.usage || null,
    parts, layout, hasKey,
    ...kitArt(data, provider),
    needsKey: !layout && !!data.composition?.placements
  };
}

function createCatalog({ cacheGet, cacheSet, fetchJson, sources = providers }) {
  const pending = new Map();
  const idOf = (provider, kitId, keyed) => 'kit:' + provider + ':' + kitId + (keyed ? ':k' : ':n');

  async function list(req, res) {
    try {
      const built = sources.buildKitsListUrl(req.query.provider);
      if (!built.ok) return res.status(400).json({ success: false, code: built.code, error: built.message });
      const p = built.provider;
      const key = 'kits:' + p.id;
      let data = cacheGet(key);
      if (!data) {
        const upstream = await fetchJson(built.url);
        data = (upstream.kits || []).map(k => ({
          id: k.id,
          title: k.title || k.id,
          status: k.status || '',
          partsPublished: k.parts_published || 0,
          partsPlanned: k.parts_planned || 0,
          placements: k.composition?.placements || 0,
          distinctParts: k.composition?.distinct_parts || 0,
          page: k.page || '',
          ...kitArt(k, p)
        }));
        cacheSet(key, data);
      }
      res.json({ success: true, provider: p.id, total: data.length, kits: data });
    } catch (e) {
      res.status(502).json({ success: false, error: '拉取套件列表失败：' + e.message });
    }
  }

  async function get(req, res) {
    try {
      const built = sources.buildKitUrl(req.query.provider || 'polyfork', req.params.id);
      if (!built.ok) return res.status(400).json({ success: false, code: built.code, error: built.message });
      const p = built.provider;
      const coverOnly = req.query.cover === '1';
      // Older editors still ask for one cover at a time.
      if (coverOnly) {
        const cached = cacheGet('kits:' + p.id)?.find(k => k.id === built.kitId);
        if (cached) return res.json({ success: true, thumb: cached.thumb });
      }
      const apiKey = coverOnly ? '' : await sources.resolveApiKey(p.id);
      const key = idOf(p.id, built.kitId, !!apiKey);
      let data = cacheGet(key);
      if (!data) {
        if (!pending.has(key)) {
          const job = fetchJson(built.url, apiKey).then(upstream => {
            const item = detail(upstream, p, !!apiKey);
            cacheSet(key, item);
            return item;
          }).finally(() => pending.delete(key));
          pending.set(key, job);
        }
        data = await pending.get(key);
      }
      if (coverOnly) return res.json({ success: true, thumb: data.thumb });
      res.json({ success: true, kit: data });
    } catch (e) {
      res.status(e.status === 404 ? 404 : 502).json({ success: false, error: '拉取套件详情失败：' + e.message });
    }
  }

  return { list, get };
}

module.exports = { createCatalog };

'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const providers = require('../freeAssetProviders');

// One search page, with room for providers that return up to 48 items.
const MAX_IDS = 48;
const GLB_MAGIC = 0x46546c67;

// Never open a caller-specified path. Only check canonical filenames obtained
// from the provider's ID format. A truncated/stale copy must not count as local.
async function glbSize(file) {
  let fd;
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size < 20) return 0;
    fd = await fs.open(file, 'r');
    const bytes = Buffer.alloc(20);
    if ((await fd.read(bytes, 0, 20, 0)).bytesRead !== 20 ||
        bytes.readUInt32LE(0) !== GLB_MAGIC || bytes.readUInt32LE(4) !== 2 ||
        bytes.readUInt32LE(8) !== stat.size || bytes.readUInt32LE(16) !== 0x4e4f534a ||
        bytes.readUInt32LE(12) + 20 > stat.size) return 0;
    return stat.size;
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return 0;
    throw e;
  } finally {
    if (fd) await fd.close();
  }
}

function assetPath(provider, assetId, simplified = false) {
  return '/' + provider.saveDir.replaceAll('\\', '/') + '/' + assetId + (simplified ? '_dec.glb' : '.glb');
}

// After restoration the old _dec file can still exist. Only an active database
// row counts. If an old re-import created both rows, prefer the simplified copy.
async function findLocal(pool, publicDir, provider, ids) {
  const candidates = ids.map(assetId => ({
    assetId,
    paths: [assetPath(provider, assetId, true), assetPath(provider, assetId)]
  }));
  const { rows } = await pool.query(
    "SELECT DISTINCT ON (path) id, path, display_name FROM uploaded_models " +
    "WHERE part_category = 'model' AND file_type = 'glb' AND path = ANY($1::varchar[]) " +
    "ORDER BY path, id DESC", [candidates.flatMap(c => c.paths)]);
  const byPath = new Map(rows.map(row => [row.path, row]));
  const result = await Promise.all(candidates.map(async ({ assetId, paths }) => {
    for (const webPath of paths) {
      const record = byPath.get(webPath);
      if (!record) continue;
      const size = await glbSize(path.join(publicDir, webPath));
      if (size) return {
        assetId, id: record.id, display_name: record.display_name, path: webPath,
        file_size: size, is_decimated: webPath === paths[0]
      };
    }
  }));
  return result.filter(Boolean);
}

function localHandler(pool, publicDir) {
  return async (req, res) => {
    const { provider = 'polyfork', ids } = req.query;
    if (typeof provider !== 'string' || !Object.hasOwn(providers.PROVIDERS, provider)) {
      return res.status(400).json({ success: false, code: 'UNKNOWN_PROVIDER', error: '未知资产源' });
    }
    const source = providers.getProvider(provider);
    const list = typeof ids === 'string' ? ids.split(',').map(id => id.trim()) : [];
    if (!list.length || list.length > MAX_IDS || !list.every(id => source.idRe.test(id))) {
      return res.status(400).json({ success: false, code: 'BAD_ASSET_IDS', error: '资产列表无效或超过数量限制' });
    }
    try {
      const models = await findLocal(pool, publicDir, source, [...new Set(list)]);
      res.set('Cache-Control', 'no-store').json({ success: true, models });
    } catch (e) {
      console.error('[free-assets] local status:', e.message);
      res.status(500).json({ success: false, code: 'LOCAL_STATUS_FAILED', error: '无法读取本地入库状态' });
    }
  };
}

module.exports = { localHandler, findLocal, glbSize, assetPath };

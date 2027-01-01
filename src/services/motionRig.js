'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const publicRoot = path.resolve(__dirname, '../../public');
const platforms = new Set(['mixamo', 'vroid', 'makehuman', 'rpm', 'hunyuan3d', 'tripo', 'blender']);
const maxJsonBytes = 1024 * 1024;

function describeRig(gltf, declared) {
  const names = new Set();
  let truncated = false, chars = 0;
  if (Array.isArray(gltf?.nodes) && Array.isArray(gltf.skins)) {
    // 同一角色可能有多个蒙皮，取所有蒙皮实际引用的节点并去重，排除道具和场景节点。
    for (const skin of gltf.skins) {
      if (!Array.isArray(skin?.joints)) continue;
      for (const index of skin.joints) {
        if (!Number.isInteger(index)) continue;
        const name = gltf.nodes[index]?.name;
        if (typeof name !== 'string' || !name.trim() || names.has(name)) continue;
        if (names.size >= 256 || name.length > 128 || chars + name.length > 12000 || /[\x00-\x1f]/.test(name)) {
          truncated = true;
          continue;
        }
        names.add(name);
        chars += name.length;
      }
    }
  }
  const boneNames = [...names];
  let platform = platforms.has(declared) ? declared : 'unknown';
  if (platform === 'unknown') {
    if (boneNames.some(n => /^mixamorig/i.test(n))) platform = 'mixamo';
    else if (boneNames.some(n => n.startsWith('J_Bip_'))) platform = 'vroid';
    else if (boneNames.some(n => n.startsWith('mh_'))) platform = 'makehuman';
  }
  return { platform, boneNames, truncated };
}

// 只接受模板库与内置角色目录中的本地文件，绝不按 URL 发起请求或读取整个模型。
async function readRig(modelUrl, declared) {
  const fallback = describeRig(null, declared);
  if (typeof modelUrl !== 'string' || !/^\/(?:uploads\/character-templates|models(?:\/builtin)?)\/[a-zA-Z0-9_.-]{1,200}\.glb$/i.test(modelUrl)) {
    return fallback;
  }
  let file;
  try {
    const local = path.resolve(publicRoot, '.' + modelUrl);
    if (path.relative(publicRoot, await fs.realpath(local)) !== path.relative(publicRoot, local)) return fallback;
    file = await fs.open(local, 'r');
    const stat = await file.stat();
    if (!stat.isFile() || stat.size < 20) return fallback;
    const head = Buffer.alloc(20);
    if ((await file.read(head, 0, 20, 0)).bytesRead !== 20 ||
        head.readUInt32LE(0) !== 0x46546c67 || head.readUInt32LE(4) !== 2 ||
        head.readUInt32LE(8) !== stat.size || head.readUInt32LE(16) !== 0x4e4f534a) return fallback;
    const size = head.readUInt32LE(12);
    if (!size || size % 4 || size > maxJsonBytes || size + 20 > stat.size) return fallback;
    const bytes = Buffer.alloc(size);
    if ((await file.read(bytes, 0, size, 20)).bytesRead !== size) return fallback;
    return describeRig(JSON.parse(bytes.toString('utf8')), declared);
  } catch {
    return fallback;
  } finally {
    if (file) await file.close().catch(() => {});
  }
}

module.exports = { readRig };

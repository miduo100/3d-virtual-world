// 仅生成调度需要的静态大小索引，不读取数据库，不改模型。
// 在新上传外链 glTF 或补生成 LOD 后运行 node scripts/build_world_load_cost.js。
// 使用 --check 验证清单是否与磁盘同步，不写入。
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../public/models/uploaded');
const OUTPUT = path.resolve(__dirname, '../public/models/world-load-cost.json');
const PREFIX = '/models/uploaded/';

function build(root = ROOT) {
  root = fs.realpathSync(root);
  const assets = new Map(), stat = new Map();
  function local(name) {
    if (stat.has(name)) return stat.get(name);
    let file = null;
    try {
      const abs = path.resolve(root, name);
      // 只记录上传目录内的普通文件。忽略 URL、越界引用和符号链接。
      if (path.relative(root, abs).split(path.sep).join('/') === name &&
          !name.startsWith('../') && !path.isAbsolute(name) && fs.realpathSync(abs) === abs) {
        const info = fs.statSync(abs);
        if (info.isFile()) file = { abs, bytes: info.size };
      }
    } catch { /* 不存在的引用不添加到清单 */ }
    stat.set(name, file);
    return file;
  }

  const index = local('lod-heavy.json');
  if (index) {
    const { models } = JSON.parse(fs.readFileSync(index.abs, 'utf8'));
    for (const [url, meta] of Object.entries(models || {})) {
      if (!meta.heavy || !url.startsWith(PREFIX) || !/\.glb$/i.test(url)) continue;
      const stem = url.slice(PREFIX.length).replace(/(?:_dec)?\.glb$/i, '');
      for (const [level, suffix] of [['high', '_high'], ['mid', '_mid'], ['low', '_lod']]) {
        if (!meta[level] || (meta.textureCount > 0 && !meta[level + 'Textured'])) continue;
        const name = stem + suffix + '.glb';
        if (local(name)) assets.set(name, []);
      }
    }
  }

  function addGltf(name) {
    const file = local(name);
    if (!file) return;
    let data;
    try { data = JSON.parse(fs.readFileSync(file.abs, 'utf8').replace(/^\uFEFF/, '')); }
    catch { return; }
    const refs = new Set();
    const base = new URL(PREFIX + name.split('/').map(encodeURIComponent).join('/'), 'https://local.invalid');
    for (const item of [data.buffers, data.images]) {
      if (!Array.isArray(item)) continue;
      for (const entry of item) {
        const uri = entry?.uri;
        if (typeof uri !== 'string' || !uri || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(uri)) continue;
        let ref;
        try {
          const url = new URL(uri, base);
          if (url.origin !== base.origin || !url.pathname.startsWith(PREFIX)) continue;
          ref = decodeURIComponent(url.pathname.slice(PREFIX.length));
        } catch { continue; }
        if (ref !== name && local(ref)) refs.add(ref);
      }
    }
    if (!refs.size) return; // 自包含文件以服务端 file_size 为准
    assets.set(name, [...refs].sort());
    for (const ref of refs) if (!assets.has(ref)) assets.set(ref, []);
  }

  function scan(dir) {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const name = dir + entry.name;
      if (entry.isDirectory() && !/^(_?backup|[.])/i.test(entry.name)) scan(name + '/');
      else if (entry.isFile() && /\.gltf$/i.test(name)) addGltf(name);
    }
  }
  scan('');
  // 每条资源只记录一次。files = [目录号, 文件名, 字节数, 可选依赖下标数组]。
  const names = [...assets.keys()].sort();
  const ids = new Map(names.map((name, i) => [name, i]));
  const dirs = [], dirIds = new Map();
  const files = names.map(name => {
    const dir = name.slice(0, name.lastIndexOf('/') + 1);
    if (!dirIds.has(dir)) dirIds.set(dir, dirs.push(dir) - 1);
    const row = [dirIds.get(dir), name.slice(dir.length), local(name).bytes];
    if (assets.get(name).length) row.push(assets.get(name).map(ref => ids.get(ref)));
    return row;
  });
  return { v: 1, dirs, files };
}

if (require.main === module) {
  const manifest = build();
  const body = JSON.stringify(manifest) + '\n';
  const current = fs.existsSync(OUTPUT) ? fs.readFileSync(OUTPUT, 'utf8') : null;
  if (current !== body) {
    if (process.argv.includes('--check')) {
      console.error('资源清单已过期，请运行 node scripts/build_world_load_cost.js');
      process.exitCode = 1;
    } else {
      const tmp = OUTPUT + '.' + process.pid + '.tmp';
      try {
        fs.writeFileSync(tmp, body, { flag: 'wx' });
        fs.renameSync(tmp, OUTPUT);
      } finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
    }
  }
  console.log('world-load-cost.json', manifest.files.length, 'files,', Buffer.byteLength(body), 'bytes');
}
module.exports = { build };

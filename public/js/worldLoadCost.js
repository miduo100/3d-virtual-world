// 场景下载体积估算。只读取一次静态索引，队列比较和批次统计均同步、无额外网络请求。
(function (win) {
  'use strict';
  if (win.WorldLoadCost) return;

  const files = new Map();
  const aliases = new Map();

  function install(data) {
    if (data?.v !== 1 || !Array.isArray(data.dirs) || !Array.isArray(data.files)) return false;
    const records = data.files.map(([dir, file, bytes]) => {
      if (typeof data.dirs[dir] !== 'string' || typeof file !== 'string' ||
          !Number.isSafeInteger(bytes) || bytes < 0) throw new Error('bad asset');
      return { path: '/models/uploaded/' + data.dirs[dir] + file, bytes, refs: [], owners: [] };
    });
    for (let i = 0; i < records.length; i++) {
      const model = records[i];
      for (const id of new Set(data.files[i][3])) {
        const ref = records[id];
        if (!ref || ref === model) throw new Error('bad dependency');
        model.refs.push(ref);
        ref.owners.push(model.path);
      }
    }
    for (const record of records) files.set(record.path, record);
    return true;
  }

  // 部署过渡期、清单失效或尚未就绪时保留原来的 file_size 估算。
  const ready = (async () => {
    try {
      const res = await win.fetch('/models/world-load-cost.json', { cache: 'no-cache' });
      return res.ok && install(await res.json());
    } catch { return false; }
  })();

  function key(url) {
    if (url.startsWith('/models/') && !/[%?#]/.test(url)) return url;
    if (aliases.has(url)) return aliases.get(url);
    let path = url;
    try {
      const local = new URL(url, win.location.origin);
      if (local.origin === win.location.origin) path = decodeURIComponent(local.pathname);
    } catch { /* 不是标准 URL 时仍可按原字符串去重 */ }
    if (aliases.size >= 1024) aliases.clear();
    aliases.set(url, path);
    return path;
  }

  function cost(obj, world, counted) {
    const size = Number(obj?.fileSize || obj?.file_size || 0);
    const fallback = Number.isFinite(size) && size > 0 ? size : 0;
    if (!obj?.model_path || (obj.type && obj.type !== 'uploaded_model')) return fallback;

    let url = obj.model_path;
    // 与 addUploadedModel 共用选档规则，含编辑模式、切换滞回和故障回退。
    try { url = win.WorldLodAssets?.initialPath?.(obj, world) || url; }
    catch { /* 世界尚未初始化，按原件估算 */ }
    if (typeof url !== 'string') return fallback;
    const path = key(url);
    const cache = world?.modelCache;
    if (counted?.has(path) || cache?.has?.(url) || (url !== path && cache?.has?.(path))) return 0;
    counted?.add(path);
    const asset = files.get(path);
    if (!asset) return fallback;

    let bytes = asset.bytes;
    for (const ref of asset.refs) {
      if (counted?.has(ref.path)) continue;
      counted?.add(ref.path);
      // 另一个已缓存模型用到了同一张贴图或同一份 bin，预计浏览器可复用。
      let reused = false;
      if (cache?.size && ref.owners.length > 1) {
        for (const owner of ref.owners) {
          if (cache.has(owner)) { reused = true; break; }
        }
      }
      if (!reused) bytes += ref.bytes;
    }
    return bytes;
  }

  win.WorldLoadCost = {
    ready,
    estimate(obj, world) { return cost(obj, world); },
    total(objects, world) {
      const counted = new Set();
      let bytes = 0;
      for (const obj of objects) bytes += cost(obj, world, counted);
      return bytes;
    }
  };
})(window);

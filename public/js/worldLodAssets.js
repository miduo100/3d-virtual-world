/**
 * worldLodAssets.js — 模型 LOD 三版方案的「资源侧」助手（模型 LOD 三版方案 · 阶段 4）
 *
 * 职责（只管"资源从哪来"，不参与渲染决策）：
 *   1. 启动时读取开关：GET /api/config/lod-enabled → window.__LOD_ENABLED（失败默认 true）
 *   2. URL 推导：/models/uploaded/x_dec.glb → x_mid.glb / x_lod.glb（与服务端规则完全一致）
 *   3. HEAD 探测变体是否存在（不存在直接返回 null，不发起下载）
 *   4. 用 world.gltfLoader 异步加载变体场景，带进行中/已完成缓存（同 URL 只下不重复）
 *
 * 渲染侧（三带矩阵写入 / count / 远距方块阈值）由 worldInstanceMerger_v2.js 负责。
 *
 * 约束：任何失败都静默回退（返回 null），绝不抛异常影响世界加载。
 */
(function () {
  'use strict';

  const MID_SUFFIX = '_mid.glb';
  const LOW_SUFFIX = '_lod.glb';
  const HIGH_SUFFIX = '_high.glb';

  // 变体"确认缺失/失败"的冷却期（三期会话3机动，2026-09-13）：
  // 此前 state='none' 永久生效——服务器重启窗口/网络抖动中的一次失败会让该模型
  // 永久回退高模直到刷新页面（用户实测"这部分学生的模型没有中低"的根因之一）。
  const NONE_TTL_MISSING = 10 * 60 * 1000; // HEAD 404 确认不存在：10 分钟后再探测（防刷 HEAD）
  const NONE_TTL_ERROR = 60 * 1000;        // 网络失败/非 404 错误：60s 后重试（瞬时故障自愈）

  const cache = new Map();   // url → { mid: {state,scene}, low: {state,scene} }
  const inflight = new Map(); // 'url|level' → Promise<scene|null>

  let _enabled = true;
  let initialFetch, ready = false, startupExpired = false;
  // 未设置时的分带距离，管理员设置优先。
  let _near = 30;
  let _mid = 80;
  let _far = 200;
  let heavyModels = Object.create(null);
  const measured = new WeakMap();
  const stableBoxes = new WeakMap();
  const brokenPreviews = new Map();

  // 一次加载整份索引，避免为每个普通模型额外探测 JSON。老世界没有索引时按实际几何判断。
  async function fetchHeavyModels() {
    try {
      const r = await fetch('/models/uploaded/lod-heavy.json', { cache: 'no-cache' });
      if (!r.ok) return;
      const data = await r.json();
      if (data.version === 1 && data.models && typeof data.models === 'object') {
        heavyModels = data.models;
      }
    } catch (_) { /* 保留上一份可用索引 */ }
  }

  function isHeavy(url, root) {
    if (heavyModels[url]?.heavy) return true;
    if (!root?.traverse) return false;
    if (measured.has(root)) return measured.get(root);
    let tris = 0;
    root.traverse((node) => {
      if (!node.isMesh || tris >= 500000) return;
      const g = node.geometry;
      const count = g?.index?.count || g?.attributes?.position?.count || 0;
      tris += count * (node.isInstancedMesh ? node.count : 1) / 3;
    });
    measured.set(root, tris >= 500000);
    return tris >= 500000;
  }

  function canUseVariants(config) {
    if (!config) return true;
    let cfg = config;
    if (typeof cfg === 'string') {
      try { cfg = JSON.parse(cfg); } catch (_) { return false; }
    }
    // 仅整体发光强度和模型灯光不依赖预处理前的几何/节点索引。
    return cfg != null && typeof cfg === 'object' && !Array.isArray(cfg) &&
      Object.keys(cfg).every(k => k === 'emissiveIntensity' ||
        (k === 'lighting' && window.ModelLighting?.canInstance?.(cfg)));
  }

  function canPreview(obj, world) {
    const bm = world?.buildingManager;
    if (!_enabled || window.WorldLodStandalone?.isEnabled?.() === false ||
        bm?.isAdminMode || bm?.adminMode || obj?.type !== 'uploaded_model') return false;
    if (!heavyModels[obj.model_path]?.heavy) return false;
    // 保留依赖原始节点的用户定制材质、交互和动画。
    if (!canUseVariants(obj.custom_config)) return false;
    return !!lodUrl(obj.model_path, 'low');
  }

  function deferHeavy(obj, distSq, world) {
    if (distSq <= _near * _near || !canPreview(obj, world)) return false;
    const meta = heavyModels[obj.model_path];
    return !meta.mid && !meta.low;
  }

  // 三档模型的包围盒可能差几十米。使用源模型的局部包围盒计算统一表面距离，
  // 旧索引缺 bounds 时锁定第一次预览的世界包围盒，避免换档本身改变距离。
  function surfaceDistSq(obj, x, z, model) {
    const meta = heavyModels[obj?.model_path];
    if (!meta?.heavy || !window.THREE) return undefined;
    const b = meta.bounds;
    const key = [obj.model_path, obj.position_x, obj.position_y, obj.position_z,
      obj.rotation_x, obj.rotation_y, obj.rotation_z, obj.scale_x, obj.scale_y, obj.scale_z,
      b?.min, b?.max].join('|');
    let saved = stableBoxes.get(obj);
    if (!saved || saved.key !== key) {
      let box;
      if (Array.isArray(b?.min) && Array.isArray(b?.max) && b.min.length === 3 && b.max.length === 3 &&
          b.min.every(Number.isFinite) && b.max.every(Number.isFinite)) {
        box = new THREE.Box3(new THREE.Vector3().fromArray(b.min), new THREE.Vector3().fromArray(b.max));
        const transform = new THREE.Matrix4().compose(
          new THREE.Vector3(obj.position_x || 0, obj.position_y || 0, obj.position_z || 0),
          new THREE.Quaternion().setFromEuler(new THREE.Euler(obj.rotation_x || 0, obj.rotation_y || 0, obj.rotation_z || 0)),
          new THREE.Vector3(obj.scale_x || 1, obj.scale_y || 1, obj.scale_z || 1));
        box.applyMatrix4(transform);
      } else if (model) {
        box = window.WorldObjectBounds?.ensure(obj.id, model, obj)?.clone();
      }
      if (!box || box.isEmpty()) return undefined;
      // 与 WorldObjectBounds 保持相同的 300 米外扩上限，防止离群坐标影响整张地图。
      const cx = obj.position_x || 0, cz = obj.position_z || 0;
      box.min.x = Math.max(cx - 300, box.min.x); box.max.x = Math.min(cx + 300, box.max.x);
      box.min.z = Math.max(cz - 300, box.min.z); box.max.z = Math.min(cz + 300, box.max.z);
      if (box.isEmpty()) return undefined;
      saved = { key, box };
      stableBoxes.set(obj, saved);
    }
    const box = saved.box;
    const dx = Math.max(0, box.min.x - x, x - box.max.x);
    const dz = Math.max(0, box.min.z - z, z - box.max.z);
    return dx * dx + dz * dz;
  }

  // 角色已经处于碰撞范围时推迟代理交换，避免重建 BVH 期间整个包围盒突然变成障碍。
  function holdSwap(entry, world) {
    if (!entry.data.has_collision || world.buildingManager?.isAdminMode || world.buildingManager?.adminMode) return false;
    const p = window.player?.position;
    if (!p) return false;
    const d2 = surfaceDistSq(entry.data, p.x, p.z, entry.model);
    return Number.isFinite(d2) && d2 <= 4;
  }

  function initialPath(obj, world) {
    const url = obj.model_path;
    const p = window.player?.position;
    if (!p || !canPreview(obj, world)) return url;
    const model = world.generatedBuildings.get(obj.id)?.model;
    const current = model?.userData?.__lodPreview;
    const d2 = surfaceDistSq(obj, p.x, p.z, model) ?? world._surfaceDistSq(obj, p.x, p.z);
    // 升档按后台阈值，退档多走约 4 米才触发；防止边界附近重复换模和重建碰撞。
    const slack = Math.min(4, (_mid - _near) / 3);
    const near = _near + (current === lodUrl(url, 'high') ? slack : 0);
    const mid = _mid + (current === lodUrl(url, 'mid') || current === lodUrl(url, 'high') ? slack : 0);
    const meta = heavyModels[url];
    const nearView = d2 <= near * near;
    if (nearView && !meta.high) return url;
    const levels = nearView ? ['high', 'mid', 'low'] : d2 <= mid * mid ? ['mid', 'low'] : ['low', 'mid'];
    for (const level of levels) {
      if (!meta[level]) continue;
      // 历史变体可能已剥贴图，需要先加载原件，才能借用源材质。
      if (meta.textureCount > 0 && !meta[level + 'Textured']) continue;
      const path = lodUrl(url, level);
      if (brokenPreviews.has(path)) {
        if (Date.now() < brokenPreviews.get(path)) continue;
        brokenPreviews.delete(path);
      }
      return path;
    }
    return current || url;
  }

  // 变体下载可并发，接入场景前的克隆/实例构造按帧排队，避免多个大文件同帧完成。
  const jobs = [];
  let pumpScheduled = false;
  function pumpBuilds() {
    const start = performance.now();
    let count = 0;
    while (jobs.length && count < 2 && performance.now() - start < 2) {
      const job = jobs[0];
      const budget = window.WorldFrameBudget;
      if (budget?.take && !budget.take('lod', 0.7) && (count || start - job.at < 600)) break;
      jobs.shift();
      try { job.resolve(job.fn()); } catch (e) { job.reject(e); }
      count++;
    }
    pumpScheduled = jobs.length > 0;
    if (pumpScheduled) requestAnimationFrame(pumpBuilds);
  }
  function scheduleBuild(fn) {
    if (typeof requestAnimationFrame !== 'function') return Promise.resolve().then(fn);
    return new Promise((resolve, reject) => {
      jobs.push({ fn, resolve, reject, at: performance.now() });
      if (pumpScheduled) return;
      pumpScheduled = true;
      requestAnimationFrame(pumpBuilds);
    });
  }

  function slot(url, level) {
    if (!cache.has(url)) cache.set(url, { mid: { state: 'idle', scene: null }, low: { state: 'idle', scene: null } });
    return cache.get(url)[level];
  }

  /** 变体 URL 推导（与服务端 modelLod.lodPaths 同一规则） */
  function lodUrl(url, level) {
    if (!url || typeof url !== 'string') return null;
    // 🌐 第三方在线资产（互联网免费模型库，如 polyfork.dev）：其 CDN 上没有 _mid/_lod 变体，
    // 且单件仅 800~4000 面、单材质，不需要 LOD。这里直接返回 null → 不再对它发
    // 必然 404 的 HEAD 探测（否则每件进世界都白烧一次请求并进入"缺失"冷却）。
    if (/^https?:\/\/([a-z0-9-]+\.)*polyfork\.dev\//i.test(url)) return null;
    const m = /^(.*?)(?:_dec)?\.glb$/i.exec(url);
    if (!m) return null;
    return m[1] + (level === 'low' ? LOW_SUFFIX : level === 'high' ? HIGH_SUFFIX : MID_SUFFIX);
  }

  /** 读取开关（只取一次；失败默认开启 —— 后端不可用不应导致世界没有 LOD） */
  function applyRemote(j) {
    const prev = `${_enabled}|${_near}|${_mid}|${_far}`;
    _enabled = !(j && j.enabled === false);
    if (j && [j.near, j.mid, j.far].every(Number.isFinite) &&
        j.near > 0 && j.near < j.mid && j.mid < j.far) {
      _near = j.near; _mid = j.mid; _far = j.far;
    }
    window.__LOD_ENABLED = _enabled;
    window.__LOD_BANDS = { near: _near, mid: _mid, far: _far };
    const cur = `${_enabled}|${_near}|${_mid}|${_far}`;
    if (cur !== prev) {
      console.log('[LOD] 配置已更新（后台修改自动跟进）:', _enabled ? '开启' : '关闭',
        `| 分带: 高≤${_near}m / 中≤${_mid}m / 低≤${_far}m`);
    }
  }

  // 启动脚本和模型队列共享同一次请求。请求已发出时，索引可能仍未到达。
  function fetchEnabled() {
    if (!initialFetch) initialFetch = initialize();
    return initialFetch;
  }

  // 限制整次启动的等待时间，断网时不能让每一个模型都再等一次。
  function whenReady(timeoutMs = 600) {
    if (ready || startupExpired) return Promise.resolve(ready);
    const pending = fetchEnabled();
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        startupExpired = true;
        resolve(false);
      }, Math.max(0, timeoutMs));
      pending.then(() => { clearTimeout(timer); resolve(true); });
    });
  }

  async function initialize() {
    const manifest = fetchHeavyModels();
    try {
      const r = await fetch('/api/config/lod-enabled', { cache: 'no-store' });
      applyRemote(await r.json());
    } catch (e) {
      _enabled = true;
    }
    // 二期 C 补丁（2026-09-12）：后台改分带距离后，已打开的玩家端 60s 内自动跟进，
    // 无需刷新页面（此前只在页面加载时读一次，已打开的客户端会一直用旧值）
    setInterval(() => {
      fetchHeavyModels();
      fetch('/api/config/lod-enabled', { cache: 'no-store' })
        .then((r) => r.json())
        .then(applyRemote)
        .catch(() => { /* 静默：下次轮询再试 */ });
    }, 60000);
    await manifest;
    ready = true;
    console.log('[LOD] 分级渲染开关:', _enabled ? '开启' : '关闭（全部按高模渲染）',
      `| 分带: 高≤${_near}m / 中≤${_mid}m / 低≤${_far}m`);
    return _enabled;
  }

  async function probeStatus(url) {
    try {
      const r = await fetch(url, { method: 'HEAD', cache: 'no-store' });
      if (r.ok) return 'ok';
      return r.status === 404 ? 'missing' : 'error';
    } catch (e) {
      return 'error'; // 网络失败（服务器重启/断网等瞬时故障）
    }
  }

  async function probe(url) {
    return (await probeStatus(url)) === 'ok';
  }

  /**
   * 加载变体场景（同 URL 同 level 并发去重）
   * @returns {Promise<THREE.Object3D|null>} 变体场景根节点，不存在/失败返回 null
   */
  async function loadVariant(loader, url, level, owner) {
    const vUrl = lodUrl(url, level);
    // ★ 先建槽（2026-10-11）：旧代码把 slot() 放在下面的异步 IIFE 里，于是
    //   "推导不出变体 URL / loader 未就绪"这条提前 return 的分支**一个槽都没建**，
    //   stateOf() 于是永远读到 'idle'，渲染侧又用 `!== 'none'` 把 'idle' 当成"加载中"
    //   → 该模型只要离玩家超过 near 距离就整片画方块，且永不恢复。
    const s = slot(url, level);
    if (owner) (s.owners || (s.owners = new Set())).add(owner);
    // ★ 分两种情况（2026-10-12 修正）：只有「推导不出变体 URL」才是永久终态；
    //   「loader 未就绪」必须可重试 —— requestLodVariants 里
    //   `if (!world.gltfLoader) return;` 会在合批时（模型加载早期）直接提前返回，
    //   此刻 loader 往往还没就绪。若把这种情形也钉成永久 'none'，
    //   该模型就永远拿不到 LOD 变体（比原先"短暂显示方块"更糟：永久无降级 → 常驻高模开销）。
    if (!vUrl) {
      if (s.state !== 'ready') { s.state = 'none'; s.noneAt = Date.now(); s.noneReason = 'unsupported'; }
      return null;
    }
    if (!loader || typeof loader.load !== 'function') {
      if (s.state !== 'ready') { s.state = 'none'; s.noneAt = Date.now(); s.noneReason = 'error'; }
      return null;                                    // error 类 TTL 60s，会自动重试
    }
    const key = url + '|' + level;
    if (inflight.has(key)) return inflight.get(key);

    const p = (async () => {
      if (s.state === 'ready') return s.scene;
      if (s.state === 'none') {
        // 'unsupported' 是终态（无变体 URL / loader 未就绪），不重试，避免每 60s 空转一轮
        if (s.noneReason === 'unsupported') return null;
        // 冷却期内的"确认缺失/失败"直接返回 null；冷却已过则重新探测（自愈）
        const ttl = (s.noneReason === 'missing') ? NONE_TTL_MISSING : NONE_TTL_ERROR;
        if (Date.now() - (s.noneAt || 0) < ttl) return null;
        s.state = 'idle';
      }
      s.state = 'loading';
      const st = await probeStatus(vUrl);
      if (st !== 'ok') {
        s.state = 'none';
        s.noneAt = Date.now();
        s.noneReason = st;
        if (st === 'error') console.warn('[LOD] 变体探测失败（60s后自动重试）:', vUrl);
        return null;
      }
      const scene = await new Promise((resolve) => {
        try {
          loader.load(vUrl, (gltf) => resolve(gltf && gltf.scene ? gltf.scene : null), undefined, (err) => {
            console.warn('[LOD] 变体加载失败（回退高模）:', vUrl, err && err.message ? err.message : '');
            resolve(null);
          });
        } catch (e) {
          resolve(null);
        }
      });
      if (!scene) {
        s.state = 'none';
        s.noneAt = Date.now();
        s.noneReason = 'error'; // 下载/解析失败属瞬时类，60s 后重试
        return null;
      }
      if (cache.get(url)?.[level] !== s) { disposeScene(scene); return null; }
      s.state = 'ready';
      s.scene = scene;
      console.log('[LOD] 变体已加载:', vUrl);
      return scene;
    })();

    inflight.set(key, p);
    p.finally(() => { if (inflight.get(key) === p) inflight.delete(key); }).catch(() => {});
    return p;
  }

  /** 变体是否已就绪。 */
  function isReady(url, level) {
    const s = cache.get(url);
    return !!(s && s[level] && s[level].state === 'ready');
  }

  /**
   * 变体当前状态：'idle' | 'loading' | 'ready' | 'none'（未探测过返回 'idle'）。
   * 渲染侧严格分带（2026-09-14）用它区分「加载中」与「确认缺失」：
   *   加载中 → 该带暂不渲染（占位方块顶替，严禁高模顶替）；
   *   确认缺失（'none'）→ 维持既有失败回退（高模兜底）。
   */
  function stateOf(url, level) {
    const s = cache.get(url);
    return (s && s[level]) ? s[level].state : 'idle';
  }

  /**
   * 距离 → 模型精度层级【唯一权威规则】（2026-09-14 收敛：合批/散装共用）。
   * 距离值来自后台「本世界模型设置」（system_config.lod_near_dist / lod_mid_far_dist /
   * lod_far_dist，合法范围 5~150 / 10~300 / 50~2000，须递增），经 GET /api/config/lod-enabled
   * 下发、60s 轮询自动跟进，改配置免刷新生效。
   *
   *   d ≤ near        → 'high'（高模）
   *   near < d ≤ mid  → 'mid' （中模）
   *   mid < d ≤ far   → 'low' （低模）
   *   d > far         → 'none'（只显示占位方块）
   *
   * 返回的是「配置上的目标层级」。调用方还需各自处理：
   *   · 变体未就绪：加载中 → 占位方块顶替；确认缺失 → 既有回退链（低缺→中、中缺→高）；
   *   · 超大模型中低模均不可用时，远处显示占位，不回退为原件。
   */
  function resolveBand(d) {
    if (typeof d !== 'number' || !isFinite(d)) return 'none';
    if (d <= _near) return 'high';
    if (d <= _mid) return 'mid';
    if (d <= _far) return 'low';
    return 'none';
  }

  /** 当前生效的分带距离（调试/诊断用） */
  function getBands() {
    return { near: _near, mid: _mid, far: _far };
  }

  // clone(true) 与原件共享几何和贴图，最后一个使用方退出后统一释放。
  function disposeScene(scene) {
    const resources = new Set();
    scene?.traverse?.(child => {
      if (!child.isMesh) return;
      if (child.isInstancedMesh) resources.add(child);
      if (child.geometry) resources.add(child.geometry);
      for (const mat of [].concat(child.material || [])) {
        if (!mat || resources.has(mat)) continue;
        resources.add(mat);
        for (const value of Object.values(mat)) if (value?.isTexture) resources.add(value);
      }
    });
    resources.forEach(resource => resource.dispose?.());
  }

  function forget(url, owner, onlyLevel, keep) {
    const entry = cache.get(url);
    if (!entry) return;
    for (const level of onlyLevel ? [onlyLevel] : ['mid', 'low']) {
      const s = entry[level];
      s.owners?.delete(owner);
      if (keep || s.owners?.size) continue;
      disposeScene(s.scene);
      inflight.delete(url + '|' + level);
      entry[level] = { state: 'idle', scene: null };
    }
    if (!keep && !entry.mid.owners?.size && !entry.low.owners?.size &&
        entry.mid.state === 'idle' && entry.low.state === 'idle') cache.delete(url);
  }

  window.WorldLodAssets = {
    /** 分带距离（getter：随后台配置动态变化，worldInstanceMerger_v2 每帧读取） */
    get NEAR_DIST() { return _near; },   // ≤near 高模
    get MID_FAR_DIST() { return _mid; }, // near~mid 中模
    get FAR_DIST() { return _far; },     // mid~far 低模（低模缺失时按 MID_FAR_DIST 处理；>far 蓝方块）
    fetchEnabled,
    whenReady,
    isEnabled: () => _enabled,
    /** 运行时开关（测试/调试用；返回旧值） */
    setEnabled: function (v) {
      const old = _enabled;
      _enabled = !!v;
      window.__LOD_ENABLED = _enabled;
      console.log('[LOD] 开关切换:', old, '→', _enabled);
      return old;
    },
    lodUrl,
    probe,
    loadVariant,
    isReady,
    isHeavy,
    hasHigh: (url) => !!heavyModels[url]?.high,
    holdSwap,
    canUseVariants,
    initialPath,
    surfaceDistSq,
    deferHeavy,
    markBrokenPreview: (path) => brokenPreviews.set(path, Date.now() + NONE_TTL_ERROR),
    useOwnMaterial: (url, level) => !!heavyModels[url]?.[level + 'Textured'],
    scheduleBuild,
    stateOf,
    resolveBand,
    getBands,
    forget,
    /** 调试：查看某 URL 的变体状态 */
    debugState: function (url) {
      const s = cache.get(url);
      return s ? { mid: s.mid.state, low: s.low.state } : null;
    },
  };
})();

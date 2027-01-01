/**
 * worldInstanceMerger.js
 * 同源副本 InstancedMesh 合批渲染模块（独立旁路模块，不修改 world.js）
 *
 * 问题背景：
 *   26 个红军模型 × 30 副本 = 780 个独立场景对象，每帧约 7800 次 draw call，
 *   CPU 提交渲染命令成为瓶颈，页面卡死。worldTextureOptimizer 只解决了
 *   "下载/解析去重 + geometry/纹理共享"，渲染时每个 mesh 仍是独立 draw call。
 *
 * 本方案：
 *   按 __texOptSource（模型 URL）分组，同组实例数 ≥ MERGE_THRESHOLD 时，
 *   为采样模型的每个 mesh 生成一个 InstancedMesh，把组内全部实例的世界矩阵
 *   写入 instanceMatrix，然后从场景摘除源克隆体（generatedBuildings 记录保留）。
 *   draw call 从 (实例数 × mesh数) 降为 (组数 × mesh数)，约 -96%。
 *
 * 协同约束（均已核查 world.js 现有逻辑）：
 *   1. 源克隆体物理摘除（parent=null）后：
 *      - updateFrustumCulling 对其设置 visible 无害（不在场景图中不参与渲染）
 *      - unloadObject 的 scene.remove 无害，材质 dispose 无害（InstancedMesh
 *        用独立克隆材质），releaseInstance 引用计数正常，generatedBuildings.delete
 *        会被本模块快照 diff 感知 → 自动重建/解散该组
 *   2. geometry 引用源实例的共享 geometry，绝不 dispose（由 texOpt 缓存
 *      引用计数管理生命周期；组内存活实例保证 refCount>0 不会被释放）
 *   3. SkinnedMesh 用其 geometry 直接渲染 = bind pose，与静止副本当前显示一致
 *   4. r128 InstancedMesh 自身包围球不含实例变换 → frustumCulled=false 防误剔除
 *   5. 阴影全局已禁用，InstancedMesh 的 castShadow/receiveShadow 置 false，
 *      避免未来开启阴影时整组误投影
 * 6. 视距裁剪：每帧按玩家距离更新可见实例数，远距离实例不渲染（顶点+片元双省）
 * 7. LOD 三带：同组内按玩家到模型表面的距离写 count。
 *    缺省 30 / 80 / 200 米，优先读取管理员配置。
 *    · 变体由 worldLodAssets.js 异步探测+加载（HEAD 命中才下载），接入同组追加 count=0 的
 *      InstancedMesh，绝不阻塞合批；组解散/重建时丢弃并释放
 *    · 普通资产缺变体沿用原件，超大模型缺变体不在远处显示原件。
 *    · 变体几何归 WorldLodAssets 管理，高模几何归 texOpt 管理。
 *
 * 依赖：THREE r128、window.gameWorld（main.js 创建 World 实例后生效）、window.WorldLodAssets（可选）
 */
(function () {
  'use strict';

  // ===== 配置 =====
  const MERGE_THRESHOLD = 6;    // 同 URL 实例数达到该值才合批
  const SCAN_INTERVAL = 2000;   // 快照 diff 轮询间隔(ms)
  const BOOT_RETRY = 500;       // 等待 gameWorld 实例的重试间隔(ms)
  const MAX_RENDER_DIST = 200;  // 视距裁剪半径（米），仅渲染该距离内的实例
  const CULL_MARK = '__culledByDist'; // 未合批对象被视距裁剪摘除场景的标记

  // ===== LOD 三带（后台可调，默认 30/80/200）=====
  //   ≤near 高模 | near~mid 中模（缺变体回退高模）| mid~far 低模（缺变体回退蓝方块）| >far 蓝方块
  //   开关关闭时保留原有 200 米视距。
  //   距离口径与既有裁剪一致：玩家到【模型表面】的距离（锚点距离 − 同源外接半径）
  //   分带值由 worldLodAssets.fetchEnabled() 从 /api/config/lod-enabled 下发（后台「本世界模型设置」），
  //   每帧动态读取 → 后台改距离并保存后玩家端即时生效，无需刷新
  const LOD_DEFAULT_BANDS = { near: 30, mid: 80, far: 200 };
  function bandNear() {
    const v = window.WorldLodAssets && window.WorldLodAssets.NEAR_DIST;
    return (Number.isFinite(v) && v > 0) ? v : LOD_DEFAULT_BANDS.near;
  }
  function bandMid() {
    const v = window.WorldLodAssets && window.WorldLodAssets.MID_FAR_DIST;
    return (Number.isFinite(v) && v > 0) ? v : LOD_DEFAULT_BANDS.mid;
  }
  function bandFar() {
    const v = window.WorldLodAssets && window.WorldLodAssets.FAR_DIST;
    return (Number.isFinite(v) && v > 0) ? v : LOD_DEFAULT_BANDS.far;
  }

  // ===== 状态 =====
  const mergedGroups = new Map(); // url → 已上屏的批次。按 id 和实例身份核对，防止同 id 卸载重载。
  const preparing = new Map();    // url → 尚未接管任何源对象的批次
  let scanTimer = null;
  let cullRaf = null;
  let enabled = true;
  const skinnedNotified = new Set(); // 已提示过含蒙皮网格的 url（日志去重）
  const instancedNotified = new Set(); // 已提示过含实例化网格的 url（日志去重）

  const stats = {
    groups: 0,          // 当前合批组数
    instances: 0,       // 当前合批实例总数
    drawCallsSaved: 0,  // 相对独立渲染节省的 draw call（估算）
    rebuilds: 0,         // 重建次数
    culledInstances: 0  // 当前被视距裁剪隐藏的实例数
  };

  const tmp = new THREE.Matrix4();
  const tmp2 = new THREE.Matrix4();
  const playerPos = new THREE.Vector3();
  const _dist = new THREE.Vector3(); // 复用距离计算
  const _quat = new THREE.Quaternion();   // 单位四元数（占位方块不做旋转）
  const _posV = new THREE.Vector3();      // compose 用：位置
  const _scaleV = new THREE.Vector3(1, 1, 1); // compose 用：缩放

  function findWorld() {
    return (typeof window !== 'undefined' && window.gameWorld) || null;
  }

  // ===== 工具 =====
  function cloneMaterial(mat) {
    if (Array.isArray(mat)) return mat.map((m) => (m ? m.clone() : null));
    return mat ? mat.clone() : null;
  }

  function disposeMaterial(mat) {
    if (Array.isArray(mat)) {
      mat.forEach((m) => { if (m && m.dispose) m.dispose(); });
    } else if (mat && mat.dispose) {
      mat.dispose();
    }
  }

  function sourceUrl(world, entry) {
    const m = entry?.model, ud = m?.userData;
    if (!ud?.__texOptSource || entry.isPlaceholder || ud.__pendingReveal ||
        ud.__lodPreview || ud.__excludeFromMerge || (m.parent && m.parent !== world.scene)) return;
    const bm = world.buildingManager;
    if (bm?.selectedObject === m || bm?.transformControls?.object === m) return;
    const data = entry.data;
    if (data?.model_path && data.model_path !== ud.__texOptSource) return;
    if (data?.custom_config && !window.ModelLighting?.canInstance?.(data.custom_config)) return;
    return ud.__texOptSource;
  }

  // ===== 分组收集 =====
  function collectGroups(world) {
    const groups = new Map();
    world.generatedBuildings.forEach((entry, id) => {
      const url = sourceUrl(world, entry);
      if (!url) return;
      if (!groups.has(url)) groups.set(url, []);
      groups.get(url).push({ id, model: entry.model });
    });
    return groups;
  }

  // ===== mesh 模板提取 =====
  function buildMeshTemplates(sample, url) {
    sample.updateMatrixWorld(true);
    const rootInverse = new THREE.Matrix4().copy(sample.matrixWorld).invert();
    const templates = [];
    let aborted = false;

    sample.traverse((child) => {
      if (aborted || !child.isMesh || !child.geometry) return;
      /* 【2026-11-19】模型自带 EXT_mesh_gpu_instancing 时不能参与合批：
         合批只取 geometry 再按"每个世界副本一个实例"重写矩阵，会把模型内部的
         实例矩阵整组丢掉（719 实例退化成 1 个），等于二次变形。
         返回空模板 → 保留原有散装渲染路径。 */
      if (child.isInstancedMesh) {
        aborted = true;
        if (!instancedNotified.has(url)) {
          instancedNotified.add(url);
          console.log('[合批] 跳过含实例化网格的模型（保持自带实例渲染）:', url);
        }
        return;
      }
      const mat = child.material;
      if (Array.isArray(mat) && (!child.geometry.groups || !child.geometry.groups.length)) {
        aborted = true;
        return;
      }
      if (child.isSkinnedMesh && !skinnedNotified.has(url)) {
        skinnedNotified.add(url);
        console.log('[合批] 检测到蒙皮网格（bind pose 渲染）:', url);
      }
      templates.push({
        geometry: child.geometry,
        material: cloneMaterial(mat),
        relativeMatrix: new THREE.Matrix4().multiplyMatrices(rootInverse, child.matrixWorld),
        // 二期「变体复用高模贴图」：变体网格按节点名借用高模材质（名称规则与 gltfpack -kn 一致）
        name: child.name || (child.parent && child.parent.name) || ''
      });
    });
    if (!aborted) return templates;
    templates.forEach(t => disposeMaterial(t.material));
    return [];
  }

  // Mesh 和 InstancedMesh 使用不同的着色器。一次只占用一个脱离场景的
  // 预热任务，给玩家身边的模型揭示和换档留出队列空间。
  const warmQueue = new Set();
  let warming = null;

  function pumpWarm() {
    if (warming || !warmQueue.size) return;
    const task = warming = warmQueue.values().next().value;
    warmQueue.delete(task);
    const start = () => { if (!task.cancelled) return task.begin(); };
    const A = window.WorldLodAssets;
    (A?.scheduleBuild ? A.scheduleBuild(start) : Promise.resolve().then(start))
      .catch(task.fail).finally(() => { warming = null; pumpWarm(); });
  }

  function prepare(world, task, setup, commit, abort) {
    task.fail = e => {
      if (!task.cancelled) {
        abort();
        console.warn('[合批] 预热失败，保留原模型', e?.message);
      }
    };
    const pf = window.PlaceholderField;
    const canWarm = pf?.prepareSwap && world.renderer?.compile;
    task.begin = () => {
      if (!setup()) return abort();
      if (!canWarm) return commit();
      return Promise.resolve(pf.prepareSwap(task.group, world.renderer, world.camera, world.scene))
        .then(ok => {
          if (task.cancelled) return;
          if (ok === false) abort();
          else commit();
        });
    };
    if (!canWarm) {
      try { task.begin(); } catch (e) { task.fail(e); }
      return;
    }
    warmQueue.add(task);
    pumpWarm();
  }

  function cancelPreparation(task) {
    task.cancelled = true;
    warmQueue.delete(task);
    if (task.group) window.PlaceholderField?.cancelReveal?.(task.group);
  }

  // 仅释放批次专属材质和实例矩阵。源几何、纹理由加载器按引用持有。
  function disposeBatch(group) {
    if (!group) return;
    group.removeFromParent();
    for (const im of group.children) {
      im.dispose?.();
      disposeMaterial(im.material);
    }
    window.WorldTextureOptimizer?.releaseInstance?.(group);
  }

  function makeMeshes(group, templates, level, capacity) {
    return templates.map(t => {
      const im = new THREE.InstancedMesh(t.geometry, t.material, capacity);
      im.frustumCulled = false;
      im.count = 0;
      im.userData.__lodLevel = level;
      if (t.shared) im.userData.__sharedMat = true;
      group.add(im);
      return im;
    });
  }

  // 扩容时复用已预热的同一份几何与材质，避免每次增加一个副本就重建全部 LOD。
  function ensureCapacity(rec, count) {
    if (count <= rec.capacity) return;
    rec.capacity = Math.max(count, rec.capacity * 2);
    const grow = (templates, ims, level) => {
      const result = makeMeshes(rec.group, templates, level, rec.capacity);
      for (const im of ims) { rec.group.remove(im); im.dispose?.(); }
      return result;
    };
    rec.highIms = grow(rec.templates, rec.highIms, 'high');
    for (const level of ['mid', 'low']) {
      const band = rec.lod[level];
      if (band) band.ims = grow(band.templates, band.ims, level);
    }
  }

  function updateMembers(world, rec, instances) {
    const next = new Map(), matrices = [], positions = [];
    for (const { id, model } of instances) {
      next.set(id, model);
      model.updateMatrixWorld(true);
      if (rec.sources.get(id) !== model) {
        window.WorldObjectBounds?.ensure(id, model, world.generatedBuildings.get(id)?.data);
      }
      matrices.push(model.matrixWorld.clone());
      positions.push(new THREE.Vector3().setFromMatrixPosition(model.matrixWorld));
    }
    ensureCapacity(rec, instances.length);
    rec.instanceCount = instances.length;
    rec.instanceWorlds = matrices;
    rec.instancePositions = positions;
    rec.bandCache = {};
    const p = window.player?.position;
    // 先写好本次实际可见档位，再替换源对象，防止首帧画出整组高模。
    if (p) updateBands(world, rec, p);
    for (const [id, old] of rec.sources) {
      if (!next.has(id) && world.generatedBuildings.get(id)?.model === old && !old.parent) world.scene.add(old);
    }
    for (const [id, model] of next) {
      if (rec.sources.get(id) !== model) window.WorldLodStandalone?.release?.(id);
      if (model.parent === world.scene) world.scene.remove(model);
      delete model.userData[CULL_MARK];
      delete model.userData.__lodPending;
      delete model.userData.__lodCandidatePending;
    }
    rec.sources = next;
    _lastCullPos = null;
  }

  function validSources(task) {
    const { world, url, instances } = task;
    return enabled && world === findWorld() && world.scene === task.scene &&
      instances.every(({ id, model }) => {
        const entry = world.generatedBuildings.get(id);
        return entry?.model === model && sourceUrl(world, entry) === url;
      });
  }

  function cancelGroup(task) {
    if (preparing.get(task.url) !== task) return;
    preparing.delete(task.url);
    cancelPreparation(task);
    disposeBatch(task.group);
  }

  function prepareGroup(world, url, instances) {
    const task = { url, world, scene: world.scene, instances };
    preparing.set(url, task);
    prepare(world, task, () => {
      if (!validSources(task)) return false;
      const sample = instances[0].model;
      const templates = buildMeshTemplates(sample, url);
      if (!templates.length) return false;
      const group = task.group = new THREE.Group();
      group.name = 'InstancedMerged:' + url;
      window.WorldTextureOptimizer?.retainInstance?.(sample, group);
      task.rec = {
        group, url, templates, meshCount: templates.length, sources: new Map(),
        capacity: instances.length, highIms: makeMeshes(group, templates, 'high', instances.length),
        heavy: !!window.WorldLodAssets?.isHeavy(url, sample),
        singleGeometry: !window.WorldLodAssets?.lodUrl?.(url, 'low'),
        lod: {}, pendingBands: {}, pendingIdx: [], farLimit: MAX_RENDER_DIST,
        lodRequested: false, retryAt: 0
      };
      return true;
    }, () => {
      if (!validSources(task)) return cancelGroup(task);
      const rec = task.rec;
      updateMembers(world, rec, instances);
      world.scene.add(rec.group);
      preparing.delete(url);
      mergedGroups.set(url, rec);
      requestLodVariants(world, rec);
      refreshStats();
    }, () => cancelGroup(task));
  }

  // ===== LOD 变体异步接入（阶段 4）=====

  /** 异步探测并加载该组的中/低模（失败静默回退高模） */
  function requestLodVariants(world, rec) {
    const A = window.WorldLodAssets;
    if (rec.singleGeometry || !A || !A.isEnabled() || !world.gltfLoader) return;
    if (rec.lodRequested || Date.now() < rec.retryAt) return;
    rec.lodRequested = true;
    Promise.allSettled(['mid', 'low'].map(async (level) => {
      if (rec.lod[level] || rec.pendingBands[level]) return;
      const scene = await A.loadVariant(world.gltfLoader, rec.url, level, rec);
      if (scene && mergedGroups.get(rec.url) === rec) attachLodBand(world, rec, level, scene);
    })).then(() => {
      rec.retryAt = Date.now() + 60000;
      rec.lodRequested = false;
    });
  }

  /** 把变体模板接入同组（追加初值 count=0 的 InstancedMesh） */
  function attachLodBand(world, rec, level, scene) {
    const task = rec.pendingBands[level] = {};
    const valid = () => enabled && findWorld() === world && rec.group.parent === world.scene &&
      mergedGroups.get(rec.url) === rec && rec.pendingBands[level] === task;
    const abort = () => {
      delete rec.pendingBands[level];
      cancelPreparation(task);
      disposeBatch(task.group);
      window.WorldLodAssets?.forget(rec.url, rec, level);
    };
    prepare(world, task, () => {
      if (!valid()) return false;
      const templates = task.templates = buildMeshTemplates(scene, rec.url);
      if (!templates.length) return false;
      // 二期「变体复用高模贴图」（2026-09-12 实测：变体各自内嵌整套贴图 → 每模型 3 份显存）：
      // 变体网格按节点名借用高模材质（Material.clone 共享 Texture 对象 → 零额外显存），
      // 变体自带贴图由资源缓存统一管理。对不上名的网格回退用自带材质。
      const highByName = new Map();
      rec.templates.forEach((t) => { if (t.name && !highByName.has(t.name)) highByName.set(t.name, t); });
      const sameCount = rec.templates.length === templates.length;
      const ownMaterial = window.WorldLodAssets?.useOwnMaterial(rec.url, level);
      templates.forEach((tpl, i) => {
        if (ownMaterial) return;
        const high = highByName.get(tpl.name) || (sameCount ? rec.templates[i] : null);
        if (!high || !high.material) return;
        const own = tpl.material;
        tpl.material = cloneMaterial(high.material);
        disposeMaterial(own);
        tpl.shared = true;
      });

      task.group = new THREE.Group();
      task.capacity = rec.capacity;
      task.ims = makeMeshes(task.group, templates, level, task.capacity);
      return true;
    }, () => {
      if (!valid()) return abort();
      const templates = task.templates;
      let ims = task.ims;
      if (task.capacity < rec.capacity) {
        for (const im of ims) im.dispose?.();
        ims = makeMeshes(rec.group, templates, level, rec.capacity);
      } else {
        for (const im of ims) rec.group.add(im);
      }
      delete rec.pendingBands[level];
      rec.lod[level] = { templates, ims };
      rec.bandCache = {};
      _lastCullPos = null;
    }, abort);
  }

  function listEquals(a, b) {
    if (a === b) return true;
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) { if (a[i] !== b[i]) return false; }
    return true;
  }

  /** 写入某一带的实例矩阵与 count（编号列表未变化则跳过，避免每帧重写） */
  function writeBand(rec, level, indices, templates, ims) {
    if (listEquals(rec.bandCache[level], indices)) return false;
    const worlds = rec.instanceWorlds;
    for (let t = 0; t < ims.length; t++) {
      const im = ims[t];
      const tpl = templates[t];
      for (let k = 0; k < indices.length; k++) {
        tmp.multiplyMatrices(worlds[indices[k]], tpl.relativeMatrix);
        im.setMatrixAt(k, tmp);
      }
      im.count = indices.length;
      im.instanceMatrix.needsUpdate = true;
    }
    rec.bandCache[level] = indices;
    return true;
  }

  function unmergeGroup(world, url, restoreSources, keepLodAssets) {
    const rec = mergedGroups.get(url);
    if (!rec) return;
    mergedGroups.delete(url);
    for (const task of Object.values(rec.pendingBands)) {
      cancelPreparation(task);
      disposeBatch(task.group);
    }
    disposeBatch(rec.group);
    window.WorldLodAssets?.forget(url, rec, null, keepLodAssets);
    if (restoreSources) {
      for (const [id, model] of rec.sources) {
        if (world.generatedBuildings.get(id)?.model === model && !model.parent) world.scene.add(model);
      }
    }
    refreshStats();
  }

  // 首次合批保留散装显示直到预热完成。成员变化只重写矩阵，同 id 重新
  // 加载时按对象身份替换；样本整组失效时不复用旧缓存和材质。
  function scanAndMerge() {
    const world = findWorld();
    if (!enabled || !world?.generatedBuildings || !world.scene) return;
    const groups = collectGroups(world);
    for (const task of preparing.values()) if (!validSources(task)) cancelGroup(task);
    for (const [url, rec] of mergedGroups) {
      const instances = groups.get(url);
      if (!instances || instances.length < MERGE_THRESHOLD ||
          !instances.some(i => rec.sources.get(i.id) === i.model)) {
        unmergeGroup(world, url, true, false);
      } else if (rec.instanceCount !== instances.length ||
          instances.some(i => rec.sources.get(i.id) !== i.model)) {
        updateMembers(world, rec, instances);
        stats.rebuilds++;
        refreshStats();
      }
    }
    for (const [url, instances] of groups) {
      if (instances.length >= MERGE_THRESHOLD && !mergedGroups.has(url) && !preparing.has(url)) {
        prepareGroup(world, url, instances);
      }
    }
  }

  // ===== 未合批对象视距裁剪（加载期占位符 + 尚未合批的独立模型）=====
  // 红军模型加载完成前占位符全量显示、加载完成后合批前独立全量渲染，是
  // 加载期卡顿的根源。此函数把视距裁剪提前到整个加载周期：
  //   距离 ≤ MAX_RENDER_DIST → 保持在场景（可见）
  //   距离 >  MAX_RENDER_DIST → 从场景摘除（不渲染），玩家走近自动加回
  // 用"摘除/加回"而非 visible，避免 world.js updateFrustumCulling 每 4 帧
  // 覆盖 model.visible 造成的竞争。
  // ===== 远距占位 box（真模型被视距裁剪摘除时，用轻量方块标识"这里有东西"）=====
  // 共享几何体/材质（全部实例复用，无额外显存），保证"不渲染的位置也有内容感"
  /**
   * 【2026-11-18 性能优化】远距/待载代理方块
   * ------------------------------------------------------------
   * 原配置：5×6×5 基准 + `transparent:true, opacity:0.7` + 鲜蓝 0x0066ff
   *        + 单边可放大 20 倍（s 上限 20）→ 最大 100×120×100 米
   * 半透明大盒子拿不到早期深度剔除，几百个叠在视野里 = 几十倍 overdraw，
   * 是这次 GPU 吃满的另一个主要来源。
   * 改法：不透明（恢复深度剔除）+ 颜色与加载占位块统一为冷灰蓝 + 放大幅度上限 20→4
   *（4 倍即 20×24×20 米，仍能表达"这里有一大块东西"，但不会糊满屏幕）。
   */
  let _farBoxGeo = null, _farBoxMat = null;
  function sharedFarBoxGeo() {
    if (!_farBoxGeo) _farBoxGeo = new THREE.BoxGeometry(5, 6, 5);
    return _farBoxGeo;
  }
  function sharedFarBoxMat() {
    if (!_farBoxMat) _farBoxMat = new THREE.MeshBasicMaterial({ color: 0x7f8c9e });
    return _farBoxMat;
  }

  /** 表面距离平方统一口径（候选预接管与通用裁剪共用；无 WorldObjectBounds 时退回锚点距离） */
  function surfaceDistSqOf(world, id, model, entry, playerPos) {
    if (model.userData?.__lodPreview) {
      const d = window.WorldLodAssets?.surfaceDistSq?.(entry.data, playerPos.x, playerPos.z, model);
      if (Number.isFinite(d)) return d;
    }
    const B = window.WorldObjectBounds;
    if (!B) {
      const p = model.position;
      if (!p) return Infinity;
      const dx = p.x - playerPos.x, dy = p.y - playerPos.y, dz = p.z - playerPos.z;
      return dx * dx + dy * dy + dz * dz;
    }
    let obj = entry.data;
    if (!obj) {
      // data 缺失（增量/WebSocket 直入队的对象）时挂一个一次性 stub，避免每帧新建
      obj = entry.__boundsStub || (entry.__boundsStub = { id: id, position_x: 0, position_z: 0 });
    } else if (obj.id === undefined) obj.id = id;
    B.ensure(id, model, obj);
    return B.surfaceDistSq(obj, playerPos.x, playerPos.z);
  }

  function cullUnmerged(world, playerPos, maxDistSq) {
    if (!world || !world.generatedBuildings || !world.scene) return 0;
    const B = window.WorldObjectBounds;
    let hidden = 0;
    world.generatedBuildings.forEach((entry, id) => {
      if (!entry || !entry.model) return;
      const model = entry.model;
      // 占位符不参与视距裁剪：只要有模型的位置就保持显示，维持空间内容感
      // （兼容历史上被摘除过、已带 CULL_MARK 的占位符：加回场景）
      if (entry.isPlaceholder) {
        if (!model.parent) world.scene.add(model);
        return;
      }
      const ud = model.userData || {};

      if (ud.__pendingReveal) return;

      // 已合批源模型已从场景摘除且不带裁剪标记 → 由合批组 im.count 控制，跳过。
      // 散装LOD 的 __lodPending / 候选的 __lodCandidatePending 两类"隐藏等变体"模型
      // 同样在此跳过——绝不能被通用裁剪加回场景，否则"高模顶替"闪现回归。
      if (!model.parent && !ud[CULL_MARK]) return;

      let dSq = surfaceDistSqOf(world, id, model, entry, playerPos);
      // 刚加载完成的模型给一段宽限：占位符不受裁剪，真模型一替换上来就被裁，
      // 观感是"下载完反而消失"，这里让它至少显示 GRACE_MS。
      // （候选预接管的"消失"由占位方块衔接，不适用宽限——否则高模闪现回归）
      if (B && dSq > maxDistSq && B.isInGrace(entry, model)) dSq = 0;

      if (dSq <= maxDistSq) {
        // 玩家靠近：加回场景并清除标记
        if (!model.parent) {
          world.scene.add(model);
          delete ud[CULL_MARK];
        }
      } else if (model.parent) {      // 过远：从场景摘除，省渲染开销
        world.scene.remove(model);
        ud[CULL_MARK] = true;
        hidden++;
      }
    });
    return hidden;
  }

  // ===== 统一远距占位方块（任何"当前无真实渲染"的位置都显示）=====
  // 增量 entry.farBox 覆盖不到合批组被裁剪实例（红军 416 在 1140 米全被裁），
  // 也无法覆盖以后新增的任何模型。改为每帧全量重建：
  //   把【被裁剪真模型 + 合批组被裁剪实例】的位置写入共享 InstancedMesh，
  //   全量重建自动自愈（unmerge/卸载后残留自动消失），416 实例仅 1 个 draw call。
  let _farBoxIm = null;
  function ensureFarBoxIm() {
    if (!_farBoxIm) {
      _farBoxIm = new THREE.InstancedMesh(sharedFarBoxGeo(), sharedFarBoxMat(), 2000);
      _farBoxIm.frustumCulled = false;
      _farBoxIm.castShadow = false;
      _farBoxIm.receiveShadow = false;
      _farBoxIm.count = 0;
    }
    return _farBoxIm;
  }

  // 收集所有"当前无真实渲染"的位置并写入共享占位方块，返回方块实例数
  function syncFarBoxes(world, playerPos, maxDistSq) {
    const farBox = ensureFarBoxIm();
    const B = window.WorldObjectBounds;
    let farCount = 0;
    // 1) 未合批真模型：被视距裁剪摘除的（不在场景且带 CULL_MARK），
    //    以及"隐藏等变体"的模型（散装 __lodPending / 候选预接管 __lodCandidatePending）
    if (world && world.generatedBuildings) {
      world.generatedBuildings.forEach((entry, id) => {
        if (!entry || !entry.model || entry.isPlaceholder) return; // 占位符自身显示
        const model = entry.model;
        const ud = model.userData || {};
        if (!model.parent && !ud[CULL_MARK] && !ud.__lodPending && !ud.__lodCandidatePending) return;
        if (model.parent) return;                                  // 正在渲染，跳过
        if (farCount < 2000) {
          // 占位方块按模型半径缩放，大模型在远处也保留体积感（上限 20 倍）
          const s = B ? Math.min(Math.max(B.radiusOf(id) / 10, 1), 20) : 1;
          _posV.set(model.position.x, model.position.y, model.position.z);
          _scaleV.set(s, s, s);
          tmp2.compose(_posV, _quat, _scaleV);
          farBox.setMatrixAt(farCount++, tmp2);
        }
      });
    }
    // 2) 合批组被裁剪实例（红军等）：到模型表面距离 > 该组远界 的实例
    //    远界 = 开启时后台设置的 far，关闭时 200 米。
    mergedGroups.forEach((rec) => {
      const positions = rec.instancePositions;
      const r = B ? B.radiusByUrl(rec.url) : 0;
      const s = Math.min(Math.max(r / 10, 1), 4);
      const farLimit = rec.farLimit || MAX_RENDER_DIST;
      for (let i = 0; i < positions.length; i++) {
        const dx = positions[i].x - playerPos.x;
        const dy = positions[i].y - playerPos.y;
        const dz = positions[i].z - playerPos.z;
        const surface = Math.sqrt(dx * dx + dy * dy + dz * dz) - r;
        if (surface > farLimit && farCount < 2000) {
          _posV.set(positions[i].x, positions[i].y, positions[i].z);
          _scaleV.set(s, s, s);
          tmp2.compose(_posV, _quat, _scaleV);
          farBox.setMatrixAt(farCount++, tmp2);
        }
      }
    });
    // 2b) 合批组「变体加载中」实例（严格分带，2026-09-14）：目标带变体未就绪
    //     暂不渲染 → 占位方块顶替（取代原先"以高模顶替"的过渡渲染）
    mergedGroups.forEach((rec) => {
      const pend = rec.pendingIdx;
      if (!pend || !pend.length) return;
      const r = B ? B.radiusByUrl(rec.url) : 0;
      const s = Math.min(Math.max(r / 10, 1), 4);
      for (let k = 0; k < pend.length && farCount < 2000; k++) {
        const pos = rec.instancePositions[pend[k]];
        if (!pos) continue;
        _posV.set(pos.x, pos.y, pos.z);
        _scaleV.set(s, s, s);
        tmp2.compose(_posV, _quat, _scaleV);
        farBox.setMatrixAt(farCount++, tmp2);
      }
    });
    farBox.count = farCount;
    farBox.instanceMatrix.needsUpdate = true;
    if (farCount > 0) {
      if (world && world.scene && !farBox.parent) world.scene.add(farBox);
    } else if (farBox.parent) {
      world.scene.remove(farBox);
    }
    return farCount;
  }

  // ===== 视距裁剪 =====
  // 【性能节流】玩家未明显移动时降频：rAF 循环保留（60Hz 计数），但全量重算
  // 只在「移动 >0.5m」或「每 10 帧周期刷新」时执行（周期刷新兜底处理
  // 实例增删/重建等无位移变化，10 帧 ≈ 167ms，远低于视觉感知阈值）
  let _cullRafCount = 0;
  let _lastCullPos = null; // {x,y,z} 上次实际执行重算时的玩家位置
  const CULL_REFRESH_EVERY = 10;   // 无位移时的周期重算间隔（帧）
  const CULL_MOVE_DIST_SQ = 0.25;  // 位移门控阈值（0.5m 的平方）

  function updateBands(world, rec, playerPos) {
    const B = window.WorldObjectBounds, A = window.WorldLodAssets;
    const lodOn = !!A?.isEnabled();
    const farLimitAll = lodOn ? bandFar() : MAX_RENDER_DIST;
    const positions = rec.instancePositions;
    // 同源实例尺寸一致，用该模型的外接半径把判定从"锚点"改为"模型表面"
    const r = B ? B.radiusByUrl(rec.url) : 0;
    const midReady = !!(rec.lod.mid && rec.lod.mid.ims && rec.lod.mid.ims.length);
    const lowReady = !!(rec.lod.low && rec.lod.low.ims && rec.lod.low.ims.length);
    if (lodOn && (!midReady || !lowReady)) requestLodVariants(world, rec);
    // 远界（2026-10-11 统一）：一律用低模带距离 lod_far_dist。
    //   低模就绪 → 本来就该按低模带可见；
    //   低模缺失（本组只有一档几何）→ 按"只有一档 = 低模档"处理，同样到 lod_far_dist，
    //   不再封顶 200m（否则 Kenney 等无变体素材比有变体素材看得更近，语义自相矛盾）。
    rec.farLimit = farLimitAll;
    const farLimit = rec.farLimit;

    // 严格分带（2026-09-14，2026-10-11 修正）：
    //   只有**真正在下载**（state='loading'）才画占位方块；
    //   'idle'（尚未探测完成，如 loadVariant 因缺 loader 提前返回、gltfLoader 未就绪）
    //     必须走高模兜底 —— 旧判据用 `!== 'none'` 把 idle 也算成"加载中"，
    //     导致这类模型**距离一超过 near(10m) 就整片变方块**，且永不恢复。
    const midLoading = lodOn && !midReady && A.stateOf(rec.url, 'mid') === 'loading';
    const lowLoading = lodOn && !lowReady && A.stateOf(rec.url, 'low') === 'loading';

    const highIdx = [];
    const midIdx = [];
    const lowIdx = [];
    const pendingIdx = [];
    for (let i = 0; i < positions.length; i++) {
      const dx = positions[i].x - playerPos.x;
      const dy = positions[i].y - playerPos.y;
      const dz = positions[i].z - playerPos.z;
      const surface = Math.sqrt(dx * dx + dy * dy + dz * dz) - r;
      // 距离→层级规则（后台 lod_near/mid/far_dist 可配置）唯一权威：WorldLodAssets.resolveBand
      const band = lodOn ? A.resolveBand(surface)
                         : (surface <= MAX_RENDER_DIST ? 'high' : 'none');
      if (band === 'none') continue;                          // 远界外：不渲染（蓝方块表示"这里有东西"）
      if (band === 'low' && surface > farLimit) continue;     // 低模缺失组远界封顶 min(far,200)（二期 D）
      if (band === 'high') { highIdx.push(i); continue; }     // ≤near（或未启用 LOD 时的 ≤200m）
      if (band === 'mid') {
        if (midReady) { midIdx.push(i); continue; }
        if (lowReady) { lowIdx.push(i); continue; }           // 中模缺失 → 低模兜底（既有行为）
        if (midLoading || rec.heavy) { pendingIdx.push(i); continue; }
        highIdx.push(i); continue;                            // 中模确认缺失 → 高模回退（既有）
      }
      // band === 'low'
      if (lowReady) { lowIdx.push(i); continue; }
      if (midReady) { midIdx.push(i); continue; }
      if (lowLoading || rec.heavy) { pendingIdx.push(i); continue; }
      highIdx.push(i);                                        // 低模确认缺失 → 高模兜底（既有）
    }
    rec.pendingIdx = pendingIdx;

    writeBand(rec, 'high', highIdx, rec.templates, rec.highIms);
    if (midReady) writeBand(rec, 'mid', midIdx, rec.lod.mid.templates, rec.lod.mid.ims);
    if (lowReady) writeBand(rec, 'low', lowIdx, rec.lod.low.templates, rec.lod.low.ims);

    const visible = highIdx.length + (midReady ? midIdx.length : 0) + (lowReady ? lowIdx.length : 0);
    rec.lastVisibleCount = visible;
  }

  function runCull() {
    if (!enabled) {
      cullRaf = requestAnimationFrame(runCull);
      return;
    }
    const player = (typeof window !== 'undefined' && window.player) || null;
    if (!player || !player.position) {
      cullRaf = requestAnimationFrame(runCull);
      return;
    }
    _cullRafCount++;
    const __k0 = performance.now();   // 【2026-11-18 剖析】合批剔除耗时起点
    if (_lastCullPos) {
      const dx = player.position.x - _lastCullPos.x;
      const dy = player.position.y - _lastCullPos.y;
      const dz = player.position.z - _lastCullPos.z;
      const moved = (dx * dx + dy * dy + dz * dz) > CULL_MOVE_DIST_SQ;
      if (!moved && (_cullRafCount % CULL_REFRESH_EVERY) !== 0) {
        cullRaf = requestAnimationFrame(runCull);
        return;
      }
    }
    _lastCullPos = { x: player.position.x, y: player.position.y, z: player.position.z };
    playerPos.copy(player.position);

    const B = window.WorldObjectBounds;
    const A = window.WorldLodAssets;
    const lodOn = !!(A && A.isEnabled());

    // ★ 统一远界口径（2026-10-11）：**模型只有一档几何时（无 _mid/_lod 变体，含 geometry:*
    //   程序化模型与 Kenney 建筑套件等官方素材），就按「低模」那一档对待**——可见到后台配置的
    //   lod_far_dist，超出该距离才画方块。
    //   旧口径是「无变体组封顶 min(lod_far_dist, 200m)」，与后台"低模带 400m"的语义直接冲突：
    //   Kenney 墙/窗/角柱/屋顶（79 个 GLB，_mid/_lod 各 0 个）在 200m 外就变蓝方块，
    //   而同库用户上传模型（_mid/_lod 齐全）能显示到 400m —— 同一世界两套可见距离。
    //   注：这是刻意的性能取舍反转。无变体组渲染的就是它唯一的几何，"降级"无处可降，
    //   按低模带可见才符合"只有一档 = 那一档"的直觉。
    const farLimitAll = lodOn ? bandFar() : MAX_RENDER_DIST;
    const maxDistSq = farLimitAll * farLimitAll;
    let totalCulled = 0;

    const world = findWorld();

    // 未合批对象（加载期占位符/独立模型/geometry:* 程序化模型）视距裁剪
    totalCulled += cullUnmerged(world, playerPos, maxDistSq);

    mergedGroups.forEach(rec => {
      updateBands(world, rec, playerPos);
      totalCulled += rec.instanceCount - rec.lastVisibleCount;
    });

    // 统一远距占位方块：任何"当前无真实渲染"的位置都显示，含合批组被裁剪实例
    // 与「变体加载中」暂不渲染的实例（须在分带计算之后，pendingIdx 才是最新值）
    syncFarBoxes(world, playerPos, maxDistSq);

    stats.culledInstances = totalCulled;
    // 【2026-11-18 剖析】累计合批剔除耗时（每帧一次的独立 rAF 循环）
    {
      const __k1 = performance.now();
      if (!window.__fnStats) window.__fnStats = { load: 0, loadN: 0, loadMax: 0, cul: 0, culN: 0, culMax: 0 };
      const F = window.__fnStats;
      F.cull = (F.cull || 0) + (__k1 - __k0);
      F.cullN = (F.cullN || 0) + 1;
      if (__k1 - __k0 > (F.cullMax || 0)) F.cullMax = __k1 - __k0;
    }
    cullRaf = requestAnimationFrame(runCull);
  }

  function startCull() {
    if (cullRaf) cancelAnimationFrame(cullRaf);
    cullRaf = requestAnimationFrame(runCull);
  }

  function stopCull() {
    if (cullRaf) { cancelAnimationFrame(cullRaf); cullRaf = null; }
  }

  function refreshStats() {
    stats.groups = mergedGroups.size;
    let instances = 0;
    let saved = 0;
    mergedGroups.forEach((rec) => {
      instances += rec.instanceCount;
      saved += rec.instanceCount * rec.meshCount - rec.meshCount;
    });
    stats.instances = instances;
    stats.drawCallsSaved = saved;
  }

  // ===== 生命周期 =====
  function startTimer() {
    if (scanTimer) clearInterval(scanTimer);
    scanTimer = setInterval(scanAndMerge, SCAN_INTERVAL);
  }

  function stopTimer() {
    if (scanTimer) { clearInterval(scanTimer); scanTimer = null; }
  }

  function boot() {
    if (findWorld()) {
      startTimer();
      startCull();
      console.log(`[合批] 实例合批模块已启动：阈值 ${MERGE_THRESHOLD}，扫描间隔 ${SCAN_INTERVAL}ms，`
      + `视距 ${bandFar()}m（LOD 开启时=低模带距离；无高中低变体的模型按此档可见）`);
    } else {
      setTimeout(boot, BOOT_RETRY);
    }
  }

  // ===== 对外接口 =====
  window.WorldInstanceMerger = {
    disable: function () {
      enabled = false;
      for (const task of preparing.values()) cancelGroup(task);
      stopTimer();
      stopCull();
      const world = findWorld();
      if (world) {
        // 保留 LOD 资源：编辑模式往返（unbatch/rebatch）频繁，释放会导致反复重新下载
        Array.from(mergedGroups.keys()).forEach((url) => unmergeGroup(world, url, true, true));
        // 恢复所有被视距裁剪摘除的未合批对象
        world.generatedBuildings.forEach((entry) => {
          if (entry && entry.model && !entry.model.parent) {
            const ud = entry.model.userData || {};
            // 含"隐藏等变体/等合批"标记的模型（__lodPending / __lodCandidatePending）：
            // 禁用合批后无人再接管它们，必须一并还原，否则永久消失只剩方块
            if (ud[CULL_MARK] || ud.__lodCandidatePending || ud.__lodPending) {
              delete ud[CULL_MARK];
              delete ud.__lodCandidatePending;
              delete ud.__lodPending;
              world.scene.add(entry.model);
            }
          }
        });
      }
      console.log('[合批] 已禁用，恢复独立渲染');
    },
    enable: function () {
      enabled = true;
      startTimer();
      startCull();
      const world = findWorld();
      if (world) mergedGroups.forEach((rec) => requestLodVariants(world, rec)); // 重新启用时补齐变体
      console.log('[合批] 已启用');
    },
    /** LOD 三带开关（透传 WorldLodAssets；测试/调试用，正式开关在管理后台） */
    setLodEnabled: function (v) {
      const A = window.WorldLodAssets;
      if (!A) return null;
      const old = A.setEnabled(v);
      const world = findWorld();
      if (v && world) mergedGroups.forEach((rec) => requestLodVariants(world, rec));
      return old;
    },
    /** 调试：查看各组三带状态 */
    debugLod: function () {
      const out = [];
      mergedGroups.forEach((rec, url) => {
        const counts = {};
        rec.group.children.forEach((im) => {
          const lv = (im.userData && im.userData.__lodLevel) || 'unknown';
          counts[lv] = (counts[lv] || 0) + (im.count || 0);
        });
        out.push({
          url: url.slice(-40),
          instances: rec.instanceCount,
          farLimit: rec.farLimit,
          counts,
          pending: rec.pendingIdx ? rec.pendingIdx.length : 0,
          midTemplates: rec.lod.mid ? rec.lod.mid.ims.length : 0,
          lowTemplates: rec.lod.low ? rec.lod.low.ims.length : 0,
        });
      });
      return { lodEnabled: !!(window.WorldLodAssets && window.WorldLodAssets.isEnabled()), groups: out };
    },
    rescan: scanAndMerge,
    /** 三期（散装 LOD）：某 URL 是否已被合批接管（散装模块据此跳过，避免双渲染竞争） */
    isMergedUrl: function (url) { return mergedGroups.has(url); },
    isMergedInstance(url, id) {
      const model = mergedGroups.get(url)?.sources.get(id);
      return !!model && findWorld()?.generatedBuildings.get(id)?.model === model;
    },
    isCandidateUrl: url => preparing.has(url),
    cancelPending(model) {
      const task = preparing.get(model?.userData?.__texOptSource);
      if (task?.instances.some(i => i.model === model)) cancelGroup(task);
    },
    /** 把指定模型从合批组排除并恢复独立渲染（供编辑模式选中被合批对象时调用） */
    excludeModel: function (model) {
      const world = findWorld();
      if (!world || !world.generatedBuildings) return { ok: false, reason: 'no world' };
      let targetId = null;
      world.generatedBuildings.forEach((entry, id) => { if (entry.model === model) targetId = id; });
      if (targetId === null) return { ok: false, reason: 'id not found' };
      let targetUrl = null;
      mergedGroups.forEach((rec, url) => { if (rec.sources.get(targetId) === model) targetUrl = url; });
      const task = preparing.get(model.userData?.__texOptSource);
      if (task?.instances.some(i => i.model === model)) {
        model.userData.__excludeFromMerge = true;
        cancelGroup(task);
        return { ok: true, id: targetId };
      }
      if (!targetUrl) return { ok: false, reason: 'not in merged group' };
      model.userData.__excludeFromMerge = true;  // 防 2 秒后扫描重新合批
      unmergeGroup(world, targetUrl, true, true); // 解散该组（随后立即重建，保留 LOD 资源），源模型全部加回场景
      scanAndMerge();                             // 立即重建（被排除的模型不再参与）
      console.log(`[合批] 排除模型 id=${targetId}，组 ${targetUrl.slice(-40)} 已重建为独立渲染`);
      return { ok: true, id: targetId };
    },
    getStats: function () {
      let midGroups = 0;
      let lowGroups = 0;
      mergedGroups.forEach((rec) => {
        if (rec.lod.mid) midGroups++;
        if (rec.lod.low) lowGroups++;
      });
      return Object.assign({}, stats, {
        enabled: enabled,
        preparing: preparing.size,
        warmQueue: warmQueue.size + (warming ? 1 : 0),
        threshold: MERGE_THRESHOLD,
        maxDist: (window.WorldLodAssets && window.WorldLodAssets.isEnabled()) ? bandFar() : MAX_RENDER_DIST,
        lodEnabled: !!(window.WorldLodAssets && window.WorldLodAssets.isEnabled()),
        lodNearDist: bandNear(),
        lodFarDist: bandFar(),
        groupsWithMid: midGroups,
        groupsWithLow: lowGroups
      });
    },
    /** 调试：手动触发一次裁剪并返回结果 */
    debugCull: function () {
      const player = (typeof window !== 'undefined' && window.player) || null;
      if (!player || !player.position) return { error: 'no player' };
      playerPos.copy(player.position);
      const maxDistSq = (((window.WorldLodAssets && window.WorldLodAssets.isEnabled()) ? bandFar() : MAX_RENDER_DIST)) ** 2;
      const results = [];
      mergedGroups.forEach((rec, url) => {
        const positions = rec.instancePositions;
        const visibleIndices = [];
        for (let i = 0; i < positions.length; i++) {
          const dx = positions[i].x - playerPos.x;
          const dy = positions[i].y - playerPos.y;
          const dz = positions[i].z - playerPos.z;
          if (dx * dx + dy * dy + dz * dz <= maxDistSq) visibleIndices.push(i);
        }
        results.push({ url: url.slice(-40), total: positions.length, visible: visibleIndices.length, firstPos: positions[0] ? [Math.round(positions[0].x), Math.round(positions[0].y), Math.round(positions[0].z)] : null });
      });
      let unmergedTotal = 0, unmergedHidden = 0;
      const world = findWorld();
      if (world && world.generatedBuildings) {
        world.generatedBuildings.forEach((entry) => {
          if (!entry || !entry.model) return;
          unmergedTotal++;
          if (entry.model.userData[CULL_MARK]) unmergedHidden++;
        });
      }
      return {
        playerPos: [Math.round(playerPos.x), Math.round(playerPos.y), Math.round(playerPos.z)],
        results,
        unmerged: { total: unmergedTotal, hidden: unmergedHidden }
      };
    }
  };

  boot();
})();

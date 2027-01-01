/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * capsuleCollision.js — 模型表面碰撞（胶囊体 + three-mesh-bvh）
 *
 * 职责：
 *  1. 注册表：收集 has_collision=true 且已加载的模型（自愈扫描 generatedBuildings）；
 *  2. 不同实例共用局部 BVH，大网格由 Worker 建树，异常时按三角面分段降级；
 *     非等比缩放只变换窄相位候选三角形，不复制整份世界空间顶点。
 *  3. 查询：
 *     - getGroundHeight(x,y,z)：向下射线取模型真实表面高度（可站上顶面/斜坡/平台）；
 *     - checkCapsule(x,feetY,z)：胶囊体与模型表面是否相交（侧向阻挡）；
 *  4. 排除项：占位符、SkinnedMesh、超大模型（>80万面）。
 *
 * 依赖加载顺序：three.min.js (r185 UMD) → three-mesh-bvh.min.js → 本文件。
 * world.js getGroundHeight / player.js checkSideCollision 是消费方，本模块不反向依赖它们。
 */
(function () {
  'use strict';

  // ---- 环境守卫 ----
  if (typeof THREE === 'undefined') {
    console.warn('[CapsuleCollision] THREE 未就绪，模块禁用');
    window.CapsuleCollision = { isEnabled: function () { return false; } };
    return;
  }
  var LIB = window.__MESH_BVH_LIB__;
  if (!LIB || !LIB.MeshBVH) {
    console.warn('[CapsuleCollision] three-mesh-bvh bundle 未加载，模块禁用');
    window.CapsuleCollision = { isEnabled: function () { return false; } };
    return;
  }

  // 挂 BVH 原型扩展（three-mesh-bvh 标准用法）
  THREE.BufferGeometry.prototype.computeBoundsTree = LIB.computeBoundsTree;
  THREE.BufferGeometry.prototype.disposeBoundsTree = LIB.disposeBoundsTree;
  THREE.Mesh.prototype.raycast = LIB.acceleratedRaycast;

  // ---- 常量 ----
  var SWEEP_INTERVAL_MS = 2000;      // 自愈扫描周期
  var RAY_UP = 1.2;                  // 射线起点高于脚底的偏移
  var RAY_LOOKAHEAD = 4;             // 脚底向下的探测距离（覆盖帧内下落位移）
  var STEP_UP = 1.0;                 // 登步容差（与旧 AABB 逻辑一致）
  // 【2026-10-29 可跨越矮障碍 step-over】矮于"脚底 + 该值"的侧向面不阻挡。
  // 为什么需要：胶囊半径 0.3，角色会在离台阶踢面 0.3m 处就被判侧碰，水平移动被
  // 整体回滚 → 贴地逻辑（getGroundHeight 支持 ≤1m 登步）永远轮不到执行，表现为
  // "上不去台阶、又没有小跳"。豁免后角色能贴到台阶边，靠贴地吸附自动登高。
  // 判据用"整个三角面最高点"，不能用接触点（垂直墙面与胶囊线段平行，接触点 y
  // 恒在脚底+半径附近，用它判会随机放行穿墙 —— 历史踩坑）。
  // 可用 window.__STEP_UP_MAX 覆盖（测试/调参），设 0 关闭豁免。
  function resolveStepOver() {
    var v = (typeof window !== 'undefined') ? window.__STEP_UP_MAX : undefined;
    // 默认 1.0（用户 2026-10-29 定：高台阶也要能直接走上去）；上限受贴地吸附能力约束，
    // getGroundHeight 只接受"脚底 + STEP_UP"以内的面，设更大既不会登更高，
    // 反而会放行更高的墙面（可穿墙）→ 钳住。
    if (typeof v !== 'number' || !isFinite(v) || v < 0) v = 1.0;
    if (v > STEP_UP) v = STEP_UP;
    return v;
  }
  // 单模型三角面数上限：超限则跳过 BVH（走 AABB 大方盒兜底，代价＝整栋楼变成一个实心方块，走不进去）
  // 【2026-10-23】60万 → 80万：实测全库"开碰撞的上传模型"只有 1 个超 60 万
  //   （id=30021「医疗」629,233 面 / 176 mesh），它当年被这道闸门判成大方盒，
  //   表现为"门口进不去"。全库次高只有 50 万，因此提高上限只影响这一个模型。
  var MAX_TRIS_PER_MODEL = 800000;   // 超大模型跳过 BVH（走 AABB 兜底）；BVH 空闲分帧构建
  var GRID_CELL = 16;                // 模型级空间索引格子边长（米）
  var GRID_MAX_CELLS_PER_MESH = 256; // 单 mesh 覆盖格子数超此值 → 进 bigList（每次查询必测）

  // 注册表：id -> ModelRec
  var REG = new Map();
  // 以实际几何对象为键，防止同 uuid 的重载副本复用失效树。
  var BVH_REFS = new Map();
  // 面数超限的模型 id（本会话内不再重试，防日志刷屏）
  var TRI_LIMIT_FAILED = new Set();
  var _lastCheck = null; // 最近一次 checkCapsule 的内部追踪（诊断用）

  // ---- 复用临时对象（查询热路径零分配目标）----
  var _v1 = new THREE.Vector3();
  var _v2 = new THREE.Vector3();
  var _v3 = new THREE.Vector3();
  var _v4 = new THREE.Vector3();
  var _n1 = new THREE.Vector3();
  var _triPoint = new THREE.Vector3();
  var _capPoint = new THREE.Vector3();
  var _worldTri = new LIB.ExtendedTriangle();
  var _localPad = new THREE.Vector3();
  var _ray = new THREE.Ray();
  var _seg = new THREE.Line3();
  var _segLocal = new THREE.Line3();
  var _box = new THREE.Box3();
  // 射线查询专用临时对象（不复用上面的 _v1/_v2/_v3：_collectNear 内部也会动它们）
  var _rv1 = new THREE.Vector3();
  var _rv2 = new THREE.Vector3();
  var _rv3 = new THREE.Vector3();
  var _rvRay = new THREE.Ray();

  // ==================== BVH 构建（每个几何体仅一份） ====================

  var MAIN_TRIS = 1024;
  var COPY_BATCH = 4096;
  var SLICE_MS = 1.25;
  var localQueue = new Set();
  var workerQueue = new Set();
  var worker = null, workerJob = null, workerTimer = null, nextId = 0;
  var workerDisabled = typeof Worker !== 'function';
  var scheduled = null, skippedFrames = 0;
  var stats = { workerBuilt: 0, localBuilt: 0, slicedBuilt: 0, reused: 0,
    cancelled: 0, failed: 0, slices: 0, maxSliceMs: 0 };

  function _stopWorker() {
    clearTimeout(workerTimer);
    workerTimer = null;
    if (worker) {
      worker.onerror = worker.onmessage = worker.onmessageerror = null;
      worker.terminate();
      worker = null;
    }
    workerJob = null;
  }

  function _fallback(ref) {
    // Worker 构造、脚本加载、传输、反序列化失败都走分段路径，禁止同步重建整棵大树。
    ref.copy = ref.data = null;
    workerQueue.delete(ref);
    localQueue.add(ref);
  }

  function _workerFailed() {
    var ref = workerJob;
    _stopWorker();
    workerDisabled = true;
    if (ref) _fallback(ref);
    workerQueue.forEach(_fallback);
    _scheduleBuild();
  }

  function _dispatch(ref) {
    try {
      clearTimeout(workerTimer);
      if (!worker) {
        var w = new Worker('/js/workers/collisionBVH.js?v=1');
        worker = w;
        w.onerror = w.onmessageerror = function () {
          if (worker === w) _workerFailed();
        };
        w.onmessage = function (ev) {
          var job = workerJob;
          if (worker !== w || !job || ev.data.id !== job.id) return;
          clearTimeout(workerTimer);
          workerJob = null;
          job.data = ev.data.data;
          localQueue.add(job);
          // 复用一条线程，长时间空闲时连同库及其内部缓存一起释放。
          workerTimer = setTimeout(_stopWorker, 15000);
          _scheduleBuild();
        };
      }
      var copy = ref.copy;
      workerQueue.delete(ref);
      workerJob = ref;
      ref.copy = null;
      var transfer = [copy.positions.buffer];
      if (copy.index) transfer.push(copy.index.buffer);
      worker.postMessage({ id: ref.id, positions: copy.positions, index: copy.index,
        groups: ref.geometry.groups, drawRange: ref.geometry.drawRange }, transfer);
      workerTimer = setTimeout(_workerFailed, 20000);
    } catch (err) {
      _workerFailed();
    }
  }

  function _copyStep(ref) {
    var geometry = ref.geometry;
    var pos = geometry.attributes.position, idx = geometry.index;
    var copy = ref.copy;
    if (!copy) {
      var PosArray = pos.array instanceof Float32Array ? Float32Array : Float64Array;
      copy = ref.copy = { positions: new PosArray(3 * pos.count), p: 0,
        index: idx && new idx.array.constructor(idx.count), i: 0 };
    }
    if (copy.p < pos.count) {
      var end = Math.min(pos.count, copy.p + COPY_BATCH);
      if (!pos.isInterleavedBufferAttribute && !pos.normalized && pos.itemSize === 3 &&
          pos.array instanceof Float32Array) {
        copy.positions.set(pos.array.subarray(copy.p * 3, end * 3), copy.p * 3);
      } else {
        for (var i = copy.p; i < end; i++) {
          copy.positions[i * 3] = pos.getX(i);
          copy.positions[i * 3 + 1] = pos.getY(i);
          copy.positions[i * 3 + 2] = pos.getZ(i);
        }
      }
      copy.p = end;
      return;
    }
    if (idx && copy.i < idx.count) {
      var limit = Math.min(idx.count, copy.i + 3 * COPY_BATCH);
      copy.index.set(idx.array.subarray(copy.i, limit), copy.i);
      copy.i = limit;
      return;
    }
    _dispatch(ref);
  }

  // 没有 Worker 时将有效 drawRange 拆为独立的 BVH 根节点。每次最多建 MAIN_TRIS
  // 个三角面，只在私有索引里重排，position 仍复用原数组。所有段合并后才对查询公开。
  function _sliceStep(ref) {
    var src = ref.geometry, pos = src.attributes.position, index = src.index;
    var part = ref.part;
    if (!part) {
      var g = new THREE.BufferGeometry();
      g.setAttribute('position', pos);
      var count = index ? index.count : pos.count;
      var Index = index ? index.array.constructor : (count > 65535 ? Uint32Array : Uint16Array);
      g.setIndex(new THREE.BufferAttribute(new Index(count), 1));
      var start = Math.max(0, src.drawRange.start);
      part = ref.part = { geom: g, roots: [], start: start,
        end: Math.min(count, start + src.drawRange.count) };
    }
    var from = part.start, to = Math.min(part.end, from + 3 * MAIN_TRIS);
    var arr = part.geom.index.array;
    if (index) arr.set(index.array.subarray(from, to), from);
    else for (var i = from; i < to; i++) arr[i] = i;
    part.start = to;
    var groups = src.groups;
    if (groups.length) {
      part.geom.groups = groups.filter(function (group) {
        return group.start < to && group.start + group.count > from;
      });
    }
    if (to - from >= 3 && (!groups.length || part.geom.groups.length)) {
      var tree = new LIB.MeshBVH(part.geom, {
        range: { start: from, count: to - from }, setBoundingBox: false
      });
      var data = LIB.MeshBVH.serialize(tree, { cloneBuffers: false });
      for (var j = 0; j < data.roots.length; j++) part.roots.push(data.roots[j]);
    }
    if (to < part.end) return;
    if (!part.roots.length) throw new Error('无有效碰撞面');
    part.geom.groups = groups;
    ref.tree = LIB.MeshBVH.deserialize({ version: 1, roots: part.roots, index: arr },
      part.geom, { setIndex: false });
    ref.part = null;
    stats.slicedBuilt++;
  }

  function _localStep(ref) {
    if (!ref.tree) {
      if (ref.data) {
        try {
          ref.tree = LIB.MeshBVH.deserialize(ref.data, ref.geometry, { setIndex: false });
          stats.workerBuilt++;
        } catch (e) {
          _fallback(ref);
          return;
        }
        ref.data = null;
      } else if (ref.large) {
        _sliceStep(ref);
        if (!ref.tree) return;
      } else {
        ref.tree = new LIB.MeshBVH(ref.geometry, { indirect: true, setBoundingBox: false });
        stats.localBuilt++;
      }
      // 分段降级版使用私有索引，不可挂到渲染几何体上。
      if (ref.tree.geometry === ref.geometry && !ref.geometry.boundsTree) {
        ref.geometry.boundsTree = ref.tree;
        ref.owned = true;
      }
    }
    if (!ref.box) ref.box = ref.tree.getBoundingBox(new THREE.Box3());
    // 大量实例共享同一份几何时，登记到各自的空间格也要分帧。
    var mr = ref.waiting.values().next().value;
    if (mr) {
      ref.waiting.delete(mr);
      _meshReady(mr);
    }
    if (!ref.waiting.size) localQueue.delete(ref);
  }

  function _processBuildQueue() {
    scheduled = null;
    var budget = window.WorldFrameBudget;
    var start = performance.now();
    var limit = budget && budget.turning && budget.turning() ? 0.25 : SLICE_MS;
    var granted = !budget || budget.take('collision', limit);
    // 持续低帧时推进短切片，避免长时间卡在方盒碰撞。常规近身查询不受预算影响。
    if (!granted && ++skippedFrames < 8) return _scheduleBuild();
    if (!granted) limit = 0.25;
    skippedFrames = 0;
    do {
      var copy = !workerJob && workerQueue.size > 0;
      var ref = (copy ? workerQueue : localQueue).values().next().value;
      if (!ref) break;
      try {
        if (copy) _copyStep(ref);
        else _localStep(ref);
      } catch (err) {
        if (copy) _fallback(ref);
        else {
          // 保持 pending，避免只完成部分 mesh 就移除整个模型的兜底盒。
          localQueue.delete(ref);
          ref.part = ref.data = null;
          ref.failed = true;
          stats.failed++;
          console.warn('[CapsuleCollision] 保留兜底碰撞:', err && err.message);
        }
      }
    } while (performance.now() - start < limit);
    var elapsed = performance.now() - start;
    if (budget && budget.spent) budget.spent(elapsed, granted ? limit : 0);
    stats.slices++;
    stats.maxSliceMs = Math.max(stats.maxSliceMs, elapsed);
    _scheduleBuild();
  }

  function _scheduleBuild() {
    if (scheduled !== null || (!localQueue.size && (workerJob || !workerQueue.size))) return;
    scheduled = typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame(_processBuildQueue) : setTimeout(_processBuildQueue, 16);
  }

  function _acquireBVH(mr, deferGrid) {
    var geometry = mr.geometry;
    var ref = BVH_REFS.get(geometry);
    if (!ref) {
      var count = geometry.index ? geometry.index.count : geometry.attributes.position.count;
      ref = { id: ++nextId, geometry: geometry, tree: geometry.boundsTree || null,
        large: count > 3 * MAIN_TRIS, count: 0, waiting: new Set() };
      BVH_REFS.set(geometry, ref);
      if (!ref.tree) {
        if (ref.large && !workerDisabled) workerQueue.add(ref);
        else localQueue.add(ref);
      }
    } else stats.reused++;
    mr.ref = ref;
    ref.count++;
    if (ref.tree && !deferGrid) {
      if (!ref.box) ref.box = ref.tree.getBoundingBox(new THREE.Box3());
      _meshReady(mr);
    } else {
      ref.waiting.add(mr);
      if (ref.tree) localQueue.add(ref);
      _scheduleBuild();
    }
  }

  function _releaseBVH(mr) {
    var ref = mr.ref;
    ref.waiting.delete(mr);
    if (--ref.count > 0) return;
    BVH_REFS.delete(ref.geometry);
    localQueue.delete(ref);
    workerQueue.delete(ref);
    if (!ref.tree) stats.cancelled++;
    if (workerJob === ref) _stopWorker();
    if (ref.owned && ref.geometry.boundsTree === ref.tree) ref.geometry.disposeBoundsTree();
    ref.part = ref.copy = ref.data = ref.tree = null;
  }

  function _releaseModel(rec) {
    rec.meshes.forEach(_releaseBVH);
    if (!BVH_REFS.size) {
      if (scheduled !== null) {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(scheduled);
        else clearTimeout(scheduled);
        scheduled = null;
      }
      _stopWorker();
    } else _scheduleBuild();
  }

  // ==================== 注册 ====================

  function _meshReady(mr) {
    var rec = mr.owner;
    mr.aabb = new THREE.Box3();
    mr.invMatrix = new THREE.Matrix4();
    _indexMesh(rec, mr);
    mr.hasBVH = true;
    rec.ready++;
    rec.pending--;
  }

  function registerModel(id, model, refresh) {
    if (!id || !model) return false;
    var existing = REG.get(id);
    if (existing && existing.model === model && !refresh) return true;
    var meshes = [], totalTris = 0;
    model.updateWorldMatrix(true, true);
    model.traverse(function (child) {
      if (!child.isMesh || child.isSkinnedMesh) return;
      var geom = child.geometry;
      if (!geom || !geom.attributes || !geom.attributes.position) return;
      var tris = (geom.index ? geom.index.count : geom.attributes.position.count) / 3;
      if (tris < 1) return;
      totalTris += tris;
      meshes.push({ mesh: child, geometry: geom });
    });
    if (!meshes.length || totalTris > MAX_TRIS_PER_MODEL) {
      unregisterModel(id);
      if (totalTris > MAX_TRIS_PER_MODEL) {
        TRI_LIMIT_FAILED.add(id);
        console.warn('[CapsuleCollision] 超过面数上限，保留方盒: id=' + id);
      }
      return false;
    }

    var rec = { id: id, model: model, meshes: meshes, ready: 0, pending: meshes.length,
      staticSnapshot: !!model.userData.__geometryBatched,
      grid: new Map(), gridBig: [], _mwEls: model.matrixWorld.elements.slice() };
    // 新加载的碎片模型即使所有树都已命中缓存，也把批量建格留给调度器。
    // 原地编辑刷新仍同步接管已就绪的网格，避免角色脚下突然失去支撑。
    var deferGrid = !existing && meshes.length > 128;
    meshes.forEach(function (mr) {
      mr.owner = rec;
      mr.hasBVH = false;
      mr.worldMatrix = mr.mesh.matrixWorld;
      _acquireBVH(mr, deferGrid);
    });
    // 编辑、换实例时先获取新引用，再释放旧记录。开门或整体移动不再重建相同几何。
    REG.set(id, rec);
    if (existing) _releaseModel(existing);
    return true;
  }

  function unregisterModel(id) {
    var rec = REG.get(id);
    if (!rec) return false;
    REG.delete(id);
    _releaseModel(rec);
    return true;
  }

  function clear() {
    Array.from(REG.keys()).forEach(unregisterModel);
    TRI_LIMIT_FAILED.clear();
  }

  // ==================== 变换缓存与粗筛 ====================

  // 局部 BVH 在任意拉伸下均可共享。用逆矩阵的行长求世界球在局部三轴上的
  // 精确包围半径。拉伸、错切时仅把窄相位命中的三角形变回世界坐标测真实距离。
  function _validateTransformForce(mr) {
    var mw = mr.worldMatrix;
    mr.aabbMatrix = mw.elements.slice();
    mr.invMatrix.copy(mw).invert();
    mr.aabb.copy(mr.ref.box).applyMatrix4(mw);
    var e = mr.invMatrix.elements;
    var rx = Math.hypot(e[0], e[4], e[8]);
    var ry = Math.hypot(e[1], e[5], e[9]);
    var rz = Math.hypot(e[2], e[6], e[10]);
    mr.radiusScale = (mr.radiusScale || new THREE.Vector3()).set(rx, ry, rz);
    var tol = 1e-6 * rx * rx;
    var uniform = rx > 0 && Math.abs(rx - ry) < 1e-6 * rx && Math.abs(rx - rz) < 1e-6 * rx &&
      Math.abs(e[0]*e[1] + e[4]*e[5] + e[8]*e[9]) < tol &&
      Math.abs(e[1]*e[2] + e[5]*e[6] + e[9]*e[10]) < tol &&
      Math.abs(e[2]*e[0] + e[6]*e[4] + e[10]*e[8]) < tol;
    mr.worldTest = !uniform;
    mr.uniformScale = uniform ? 1 / rx : 1;
  }

  var _stamp = 0; // 查询级去重标记（一个 mesh 的 AABB 可能跨多个格子）

  function _gridKey(ix, iz) {
    return (ix + 65536) * 131072 + (iz + 65536);
  }

  // 每构建好一个 mesh 增量登记，避免某一帧首个查询承担整栋数千 mesh 的建格。
  function _indexMesh(rec, mr) {
    _validateTransformForce(mr);
    var b = mr.aabb;
    if (b.isEmpty() || !Number.isFinite(b.min.x + b.max.x + b.min.z + b.max.z)) return;
    var x0 = Math.floor(b.min.x / GRID_CELL), x1 = Math.floor(b.max.x / GRID_CELL);
    var z0 = Math.floor(b.min.z / GRID_CELL), z1 = Math.floor(b.max.z / GRID_CELL);
    if ((x1 - x0 + 1) * (z1 - z0 + 1) > GRID_MAX_CELLS_PER_MESH) {
      rec.gridBig.push(mr);
      return;
    }
    for (var ix = x0; ix <= x1; ix++) {
      for (var iz = z0; iz <= z1; iz++) {
        var key = _gridKey(ix, iz);
        var arr = rec.grid.get(key);
        if (!arr) { arr = []; rec.grid.set(key, arr); }
        arr.push(mr);
      }
    }
  }

  function _sameMatrix(a, b) {
    for (var i = 0; i < 16; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  function _ensureModelSpatial(rec) {
    var el = rec.model.matrixWorld.elements;
    if (!rec._gridDirty && _sameMatrix(rec._mwEls, el)) return;
    rec.grid.clear();
    rec.gridBig.length = 0;
    for (var k = 0; k < rec.meshes.length; k++) {
      if (rec.meshes[k].hasBVH) _indexMesh(rec, rec.meshes[k]);
    }
    rec._gridDirty = false;
    rec._mwEls = el.slice();
  }

  // 收集点/线段附近的候选 mesh（网格索引 + AABB 精筛）
  function _collectNear(px, py, pz, pad) {
    var out = [];
    var st = ++_stamp;
    REG.forEach(function (modelRec) {
      var model = modelRec.model;
      // 不在场景中的模型：合批静态快照仍参与碰撞；其余（视距摘除等）跳过。
      // 【2026-11-06 修复"退出编辑模式后能穿墙"】必须实时读 __geometryBatched：
      // 进/出编辑模式会 unbatchAll/rebatchAll，模型在场景内外来回切换，
      // 而 modelRec.staticSnapshot 是注册那一刻的快照，会过期——
      // 典型时序：编辑模式里开碰撞（模型在场景→快照 false）→ 退出编辑模式
      // （模型被合批移出场景）→ 守卫把它整条跳过，碰撞静默消失。
      if (!model.parent && !model.userData.__geometryBatched && !modelRec.staticSnapshot) return;
      _ensureModelSpatial(modelRec);
      if (!modelRec.grid) return;
      var cs = GRID_CELL;
      var x0 = Math.floor((px - pad) / cs), x1 = Math.floor((px + pad) / cs);
      var z0 = Math.floor((pz - pad) / cs), z1 = Math.floor((pz + pad) / cs);
      for (var ix = x0; ix <= x1; ix++) {
        for (var iz = z0; iz <= z1; iz++) {
          var arr = modelRec.grid.get(_gridKey(ix, iz));
          if (!arr) continue;
          for (var k = 0; k < arr.length; k++) {
            var mr = arr[k];
            if (mr._stamp === st) continue;
            mr._stamp = st;
            var b = mr.aabb;
            if (px >= b.min.x - pad && px <= b.max.x + pad &&
                py >= b.min.y - pad && py <= b.max.y + pad &&
                pz >= b.min.z - pad && pz <= b.max.z + pad) {
              out.push(mr);
            }
          }
        }
      }
      var big = modelRec.gridBig;
      for (var bi = 0; bi < big.length; bi++) {
        var m2 = big[bi];
        if (m2._stamp === st) continue;
        m2._stamp = st;
        var b2 = m2.aabb;
        if (px >= b2.min.x - pad && px <= b2.max.x + pad &&
            py >= b2.min.y - pad && py <= b2.max.y + pad &&
            pz >= b2.min.z - pad && pz <= b2.max.z + pad) {
          out.push(m2);
        }
      }
    });
    return out;
  }

  // ==================== 查询 API ====================

  /**
   * 向下射线取模型真实表面高度。
   * @returns {number|null} 表面 y 值；无命中/无注册模型返回 null
   */
  function getGroundHeight(x, y, z) {
    if (REG.size === 0) return null;
    var originY = y + RAY_UP;
    var bottomY = y - RAY_LOOKAHEAD; // 只探测脚底下方有限距离（帧内下落距离有限）
    // 粗筛以射线段中点为圆心（起点高于模型时按起点选会漏）
    var midY = (originY + bottomY) / 2;
    var pad = (originY - bottomY) / 2 + 0.5;
    var candidates = _collectNear(x, midY, z, pad);
    if (candidates.length === 0) return null;

    var best = null;

    for (var i = 0; i < candidates.length; i++) {
      var mr = candidates[i];
      var bt = mr.ref.tree;
      if (!bt) continue;

      // 世界 → 本地（等比缩放，方向变换后归一即可）
      _v1.set(x, originY, z).applyMatrix4(mr.invMatrix);
      _v2.set(0, -1, 0).transformDirection(mr.invMatrix);
      _ray.origin.copy(_v1);
      _ray.direction.copy(_v2);

      // FrontSide：只命中"从上方可见"的外表面。
      // DoubleSide 会让盒内部底面也被命中，玩家站在盒旁（水平脚印内、垂直在盒外）时被抬升。
      var hits = bt.raycast(_ray, THREE.FrontSide);
      for (var h = 0; h < hits.length; h++) {
        // 本地点 → 世界点
        _v3.copy(hits[h].point).applyMatrix4(mr.worldMatrix);
        var surfY = _v3.y;
        // 只接受 [脚底-探测距离, 脚底+登步容差] 区间的表面（排除头顶天花板）
        if (surfY <= y + STEP_UP && surfY >= bottomY && (best === null || surfY > best)) {
          best = surfY;
        }
      }
    }
    return best;
  }

  /**
   * 胶囊体 vs 模型表面相交测试（侧向阻挡）。
   * @param {number} x,z 水平位置；feetY 脚底高度
   * @param {number} height 胶囊总高（默认 1.8）；radius 胶囊半径（默认 0.3）
   * @returns {boolean} 是否相交
   */
  function checkCapsule(x, feetY, z, height, radius) {
    if (REG.size === 0) return false;
    height = height || 1.8;
    radius = radius || 0.3;

    // 胶囊线段（世界）：脚底 + 半径 → 顶 - 半径
    _seg.start.set(x, feetY + radius, z);
    _seg.end.set(x, feetY + height - radius, z);

    var midY = feetY + height / 2;
    var candidates = _collectNear(x, midY, z, height);
    var stepOver = resolveStepOver();
    var stepOverY = feetY + stepOver;
    _lastCheck = { x: x, feetY: feetY, z: z, candidates: candidates.length, tris: 0, filtered: 0, steppedOver: 0, stepOver: stepOver, minDist: 99 };
    if (candidates.length === 0) return false;

    for (var i = 0; i < candidates.length; i++) {
      var mr = candidates[i];
      var bt = mr.ref.tree;
      if (!bt) continue;

      // 世界 → 本地，拉伸后的胶囊只取保守包围盒作粗筛。
      _v1.copy(_seg.start).applyMatrix4(mr.invMatrix);
      _v2.copy(_seg.end).applyMatrix4(mr.invMatrix);
      _segLocal.start.copy(_v1);
      _segLocal.end.copy(_v2);
      var localRadius = radius / Math.abs(mr.uniformScale || 1);

      _box.makeEmpty();
      _box.expandByPoint(_segLocal.start);
      _box.expandByPoint(_segLocal.end);
      _box.expandByVector(_localPad.copy(mr.radiusScale).multiplyScalar(radius));

      var hit = false;
      bt.shapecast({
        intersectsBounds: function (b) { return b.intersectsBox(_box); },
        intersectsTriangle: function (tri) {
          if (mr.worldTest) {
            _worldTri.a.copy(tri.a).applyMatrix4(mr.worldMatrix);
            _worldTri.b.copy(tri.b).applyMatrix4(mr.worldMatrix);
            _worldTri.c.copy(tri.c).applyMatrix4(mr.worldMatrix);
            _worldTri.needsUpdate = true;
            tri = _worldTri;
          }
          var dist = tri.closestPointToSegment(mr.worldTest ? _seg : _segLocal, _triPoint, _capPoint);
          if (_lastCheck) {
            _lastCheck.tris++;
            if (dist < _lastCheck.minDist) _lastCheck.minDist = +dist.toFixed(4);
          }
          if (dist >= localRadius) return false;
          // 用三角面朝向判定可踏性：朝上的面（含 ≤60° 斜坡）可踏，不侧向阻挡；
          // 垂直墙面/悬崖（法线近水平）与倒挂面（法线朝下）一律阻挡。
          // 不能用接触点高度过滤——垂直墙面与胶囊线段平行，接触点 y 恰在
          // feetY+0.3 边界上，浮点误差会随机放行穿墙（已踩坑）。
          tri.getNormal(_n1);
          if (!mr.worldTest) _n1.transformDirection(mr.worldMatrix);
          if (_n1.y > 0.5) {
            if (_lastCheck) _lastCheck.filtered++;
            return false;
          }
          // 可跨越矮障碍（台阶踢面/矮台沿）：整片三角面都低于"脚底+stepOver"时不阻挡，
          // 角色因此能贴到台阶边，再由贴地吸附（getGroundHeight）自动登高。
          // 高墙/高台沿的三角面会一直延伸到 feetY+stepOver 以上，不满足此条件 → 照旧挡。
          if (stepOver > 0) {
            var maxY = -Infinity;
            for (var k = 0; k < 3; k++) {
              _v4.copy(k === 0 ? tri.a : (k === 1 ? tri.b : tri.c));
              if (!mr.worldTest) _v4.applyMatrix4(mr.worldMatrix);
              if (_v4.y > maxY) maxY = _v4.y;
            }
            if (maxY <= stepOverY) {
              if (_lastCheck) _lastCheck.steppedOver++;
              return false;
            }
          }
          hit = true;
          return true; // 命中即短路
        }
      });
      if (hit) return true;
    }
    return false;
  }

  function isEnabled() {
    return REG.size > 0;
  }

  /**
   * 相机遮挡用：从世界点 origin 沿方向 dir 求最近的模型真实表面距离。
   *
   * 【为什么必须走 BVH 而不是 AABB】玩家站在建筑/房间**内部**时，AABB 只能给出
   * 「盒外表面」的出射距离——实测一个 26.5×9.3×23.7 的盒，玩家在中心附近出射约 10m，
   * 远超相机臂长 4.5m，被判成「无遮挡」，于是相机直接穿墙；而真实内墙可能只有 1~2m。
   * AABB 天然区分不了「盒里面有什么」，BVH 打的是真实三角面，内部同样精确。
   *
   * 必须 DoubleSide：从模型内部往外打，命中的是背面，FrontSide 会全部漏掉。
   *
   * @param {number} ox,oy,oz 射线起点（世界坐标）
   * @param {number} dx,dy,dz 方向（单位向量，世界坐标）
   * @param {number} maxDist 最大探测距离
   * @returns {number|null} 最近命中距离（世界单位）；无命中返回 null
   */
  function raycastDistance(ox, oy, oz, dx, dy, dz, maxDist) {
    if (REG.size === 0 || !(maxDist > 0)) return null;
    // 粗筛：以射线段中点为球心取候选（起点在模型内部时按起点选会漏）
    var mx = ox + dx * maxDist * 0.5;
    var my = oy + dy * maxDist * 0.5;
    var mz = oz + dz * maxDist * 0.5;
    var candidates = _collectNear(mx, my, mz, maxDist * 0.5 + 1);
    if (candidates.length === 0) return null;

    var best = Infinity;
    for (var i = 0; i < candidates.length; i++) {
      var mr = candidates[i];
      var bt = mr.ref.tree;
      if (!bt) continue;

      // 世界 → 本地
      _rv1.set(ox, oy, oz).applyMatrix4(mr.invMatrix);
      _rv2.set(dx, dy, dz).transformDirection(mr.invMatrix);
      if (_rv2.lengthSq() < 1e-12) continue;
      _rv2.normalize();
      _rvRay.origin.copy(_rv1);
      _rvRay.direction.copy(_rv2);

      var hits;
      if (typeof bt.raycastFirst === 'function') {
        var first = bt.raycastFirst(_rvRay, THREE.DoubleSide);
        hits = first ? [first] : null;
      } else {
        hits = bt.raycast(_rvRay, THREE.DoubleSide);
      }
      if (!hits || hits.length === 0) continue;

      for (var h = 0; h < hits.length; h++) {
        var pt = hits[h] && hits[h].point;
        if (!pt) continue;
        // 本地点 → 世界点，按世界距离比较（等比缩放 ≠ 1 时本地距离不可直接用）
        _rv3.copy(pt).applyMatrix4(mr.worldMatrix);
        var ddx = _rv3.x - ox, ddy = _rv3.y - oy, ddz = _rv3.z - oz;
        var d = Math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz);
        if (d < best) best = d;
      }
    }
    return isFinite(best) ? best : null;
  }

  // ==================== 自愈扫描（对账 generatedBuildings） ====================

  // 模型已被胶囊表面碰撞接管后，移除其整盒 AABB：
  // 否则镂空结构（城堡庭院/拱门）上空会出现"隐形盖板"，也无法从拱门下穿过
  function _removeAabbFor(world, id, entry) {
    if (!world.collisionObjects) return;
    var d = entry.data || {};
    var px = d.position_x, pz = d.position_z;
    world.collisionObjects = world.collisionObjects.filter(function (c) {
      if (c.id != null) return c.id !== id; // 几何建筑碰撞盒带 id
      if (c.anchor && typeof px === 'number' &&
          Math.abs(c.anchor.x - px) < 0.1 && Math.abs(c.anchor.z - pz) < 0.1) {
        return false; // uploaded_model 碰撞盒按锚点匹配
      }
      return true;
    });
  }

  /**
   * 胶囊是否已经"能挡住人"：至少一个 mesh 的 BVH 就绪，且没有还在排队的。
   * 【即时生效 2026-11-06】兜底 AABB 盒只在这之后才允许回收——BVH 是空闲分帧建的
   * （实测 34 mesh 的楼要约 5s），提前收盒会开出一段"开关开了反而能穿"的空窗。
   */
  function _recReady(rec) {
    return !!rec && rec.ready > 0 && (rec.pending || 0) === 0;
  }

  // ---- AABB 兜底盒对账（周期幂等清理） ----

  function _makeFallbackBox(id, entry, live) {
    var center = live.getCenter(new THREE.Vector3());
    var size = live.getSize(new THREE.Vector3());
    return {
      type: entry.isGeometry ? 'geometry_building' : 'box',
      id: id,
      anchor: entry.model.position.clone(),
      position: center,
      size: { width: size.x, height: size.y, depth: size.z },
      boundingBox: live.clone()
    };
  }

  /**
   * 对账 world.collisionObjects：
   *  1) 胶囊已接管的模型：其 AABB 盒（按 id/锚点）一律删除（幂等，防重载竞态残留）；
   *  2) 同 id 重复盒去重；
   *  3) 盒对应条目已卸载/是占位符 → 删（陈旧盒）；
   *  4) 兜底盒与模型实时包围盒偏差 >1m（模型被编辑过）→ 重建；
   *  5) 无 id 无锚点的孤儿盒（旧版 portal/ad_slot 残留）按 位置+尺寸 去重（防传送累加）。
   */
  function _reconcileAabbs(world) {
    if (!world.collisionObjects) return;
    // 有 id 的盒只需下面这一趟查表，不为每个已注册模型过滤整份碰撞列表。
    var list = world.collisionObjects;
    var readyAnchors = null;
    var seenId = new Set();
    var seenOrphan = new Set();
    var remove = new Set();
    var toAdd = [];
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if (!c || c._isSpawnCollider) continue;
      if (c.id !== undefined && c.id !== null) {
        var key = 'id' + c.id;
        if (seenId.has(key)) { remove.add(i); continue; } // 2) 同 id 重复
        seenId.add(key);
        var entry = world.generatedBuildings.get(c.id);
        if (!entry || entry.isPlaceholder || !entry.model) { remove.add(i); continue; } // 3) 已卸载
        // 【即时生效】胶囊接管但 BVH 未就绪 → 兜底盒先留着挡人
        if (REG.has(c.id) && _recReady(REG.get(c.id))) { remove.add(i); continue; } // 1) 胶囊已接管
        if (entry.data && entry.data.has_collision === true) {
          // 4) 兜底盒 vs 实时包围盒
          try {
            entry.model.updateWorldMatrix(true, true);
            var live = new THREE.Box3().setFromObject(entry.model);
            var s = c.boundingBox;
            if (!s ||
                Math.abs(s.max.y - live.max.y) > 1 || Math.abs(s.min.y - live.min.y) > 1 ||
                Math.abs(s.max.x - live.max.x) > 1 || Math.abs(s.min.x - live.min.x) > 1 ||
                Math.abs(s.max.z - live.max.z) > 1 || Math.abs(s.min.z - live.min.z) > 1) {
              remove.add(i);
              toAdd.push(_makeFallbackBox(c.id, entry, live));
            }
          } catch (e) { /* 单条异常不阻断对账 */ }
        }
      } else if (c.anchor) {
        // 兼容早期没有 id 的 uploaded_model 盒，仅在实际遇到时收集锚点。
        if (!readyAnchors) {
          readyAnchors = [];
          REG.forEach(function (rec, id) {
            if (!_recReady(rec)) return;
            var item = world.generatedBuildings.get(id);
            if (item && item.data) readyAnchors.push(item.data);
          });
        }
        for (var a = 0; a < readyAnchors.length; a++) {
          var d = readyAnchors[a];
          if (Math.abs(c.anchor.x - d.position_x) < 0.1 && Math.abs(c.anchor.z - d.position_z) < 0.1) {
            remove.add(i);
            break;
          }
        }
      } else {
        // 5) 无 id 无锚点孤儿盒：按 位置+尺寸 去重
        var okey = [c.position && c.position.x, c.position && c.position.y, c.position && c.position.z,
                    c.size && c.size.width, c.size && c.size.height, c.size && c.size.depth].join('|');
        if (seenOrphan.has(okey)) { remove.add(i); continue; }
        seenOrphan.add(okey);
      }
    }
    if (remove.size || toAdd.length) {
      world.collisionObjects = list.filter(function (c, idx) { return !remove.has(idx); }).concat(toAdd);
    }
  }

  function _protectPending(world, id, entry) {
    if (!world.collisionObjects || _recReady(REG.get(id))) return;
    var data = entry.data;
    var found = world.collisionObjects.some(function (c) {
      if (c.id != null) return c.id === id;
      return c.anchor && Math.abs(c.anchor.x - data.position_x) < 0.1 &&
        Math.abs(c.anchor.z - data.position_z) < 0.1;
    });
    if (!found) rebuildAabb(world, id);
  }

  function sweep() {
    var world = window.gameWorld;
    if (!world || !world.generatedBuildings) return;
    world.generatedBuildings.forEach(function (entry, id) {
      if (!entry || entry.isPlaceholder || !entry.model || !entry.data ||
          entry.data.has_collision !== true || TRI_LIMIT_FAILED.has(id)) return;
      var rec = REG.get(id);
      if (!rec || rec.model !== entry.model) {
        registerModel(id, entry.model);
        _protectPending(world, id, entry);
      } else {
        // 子节点独立编辑（如门），只需刷新空间格和矩阵，无须重建树。
        for (var k = 0; k < rec.meshes.length; k++) {
          var mr = rec.meshes[k];
          if (mr.hasBVH && !_sameMatrix(mr.aabbMatrix, mr.worldMatrix.elements)) {
            rec._gridDirty = true;
            break;
          }
        }
      }
    });
    REG.forEach(function (rec, id) {
      var entry = world.generatedBuildings.get(id);
      if (!entry || entry.isPlaceholder || !entry.model || !entry.data || entry.data.has_collision !== true) {
        unregisterModel(id);
      }
    });
    TRI_LIMIT_FAILED.forEach(function (id) {
      if (!world.generatedBuildings.has(id)) TRI_LIMIT_FAILED.delete(id);
    });
    _reconcileAabbs(world);
  }

  // ==================== 诊断 ====================

  function diag() {
    var meshes = 0, bvhReady = 0, worldTests = 0, gridCells = 0;
    REG.forEach(function (rec) {
      meshes += rec.meshes.length;
      bvhReady += rec.ready;
      if (rec.grid) gridCells += rec.grid.size;
      rec.meshes.forEach(function (mr) { if (mr.worldTest) worldTests++; });
    });
    return {
      models: REG.size,
      meshes: meshes,
      bvhReady: bvhReady,
      baked: 0,
      worldTests: worldTests,
      gridCells: gridCells,
      buildQueue: localQueue.size + workerQueue.size + (workerJob ? 1 : 0),
      workerBusy: !!workerJob,
      build: Object.assign({}, stats),
      bvhRefs: BVH_REFS.size,
      stepUp: STEP_UP,
      stepOver: resolveStepOver(),
      rayUp: RAY_UP,
      lastCheck: _lastCheck
    };
  }

  // 逐 mesh 诊断（排查碰撞错位用）
  function dump(id) {
    var rec = REG.get(id);
    if (!rec) return null;
    return rec.meshes.map(function (mr) {
      return {
        baked: false,
        worldTest: !!mr.worldTest,
        differs: !!mr.hasBVH && !_sameMatrix(mr.aabbMatrix, mr.worldMatrix.elements),
        disabled: !!mr.ref.failed,
        hasBVH: mr.hasBVH,
        uniformScale: +((mr.uniformScale || 1).toFixed(3)),
        aabb: mr.aabb && {
          x: [+mr.aabb.min.x.toFixed(2), +mr.aabb.max.x.toFixed(2)],
          y: [+mr.aabb.min.y.toFixed(2), +mr.aabb.max.y.toFixed(2)],
          z: [+mr.aabb.min.z.toFixed(2), +mr.aabb.max.z.toFixed(2)]
        }
      };
    });
  }

  // ==================== 编辑同步 API ====================

  // 注册变更后的网格，继续复用未变的共享树。在所有网格接管前保留方盒。
  function refresh(id) {
    var world = window.gameWorld;
    if (!world || !id) return false;
    var entry = world.generatedBuildings.get(id);
    if (!entry || entry.isPlaceholder || !entry.model || !entry.data || entry.data.has_collision !== true) {
      unregisterModel(id);
      return false;
    }
    TRI_LIMIT_FAILED.delete(id);
    var registered = registerModel(id, entry.model, true);
    if (_recReady(REG.get(id))) _removeAabbFor(world, id, entry);
    else _protectPending(world, id, entry);
    return registered;
  }

  /**
   * 【碰撞同步】重建某对象的 AABB 兜底盒（模型变换变化后调用）。
   * 已被胶囊接管的模型只清理旧盒、不建新盒（兜底盒此时无意义）。
   * @returns {boolean} 是否有变更
   */
  function rebuildAabb(world, id) {
    if (!world || !id || !world.collisionObjects) return false;
    var entry = world.generatedBuildings.get(id);
    if (!entry || entry.isPlaceholder || !entry.model) return false;
    var d = entry.data || {};
    var before = world.collisionObjects.length;
    world.collisionObjects = world.collisionObjects.filter(function (c) {
      if (c.id != null) return c.id !== id;
      if (c.anchor && typeof d.position_x === 'number' &&
          Math.abs(c.anchor.x - d.position_x) < 0.1 && Math.abs(c.anchor.z - d.position_z) < 0.1) {
        return false;
      }
      return true;
    });
    if (!entry.data || entry.data.has_collision !== true) return before !== world.collisionObjects.length;
    // 【即时生效 2026-11-06】只有"胶囊已真正能挡人"才不需要方盒：
    //  - BVH 还在排队（REG 有但未 ready）→ 必须建，否则这段窗口内可穿；
    //  - 面数超限（TRI_LIMIT_FAILED）→ 胶囊永久不可用，方盒就是唯一碰撞（设计本意）。
    if (!TRI_LIMIT_FAILED.has(id) && REG.has(id) && _recReady(REG.get(id))) {
      return before !== world.collisionObjects.length;
    }
    try {
      entry.model.updateWorldMatrix(true, true);
      var live = new THREE.Box3().setFromObject(entry.model);
      world.collisionObjects.push(_makeFallbackBox(id, entry, live));
      return true;
    } catch (e) { return false; }
  }

  // ---- 导出 ----
  window.CapsuleCollision = {
    registerModel: registerModel,
    unregisterModel: unregisterModel,
    clear: clear,
    getGroundHeight: getGroundHeight,
    checkCapsule: checkCapsule,
    raycastDistance: raycastDistance,
    isEnabled: isEnabled,
    sweep: sweep,
    refresh: refresh,
    rebuildAabb: rebuildAabb,
    _diag: diag,
    _dump: dump,
    _recs: function (id) { var r = REG.get(id); return r ? r.meshes : null; }
  };

  console.log('[CapsuleCollision] v7 共享几何与分帧碰撞已加载');
  setInterval(sweep, SWEEP_INTERVAL_MS);
})();

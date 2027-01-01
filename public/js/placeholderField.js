/**
 * placeholderField.js — 全图占位方块场（InstancedMesh 版）
 * ------------------------------------------------------------------
 * 背景（2026-09-05 卡顿治理）：
 *   旧占位符每个对象独立 new BoxGeometry + MeshStandardMaterial + 名字标签
 *   Sprite + 进度 Sprite，全图 400+ 个占位符 = 1200+ draw call / 800+ 张
 *   CanvasTexture，占位符自身成为卡顿源。
 *
 * 本模块提供：
 *   1. show(id, x, y, z)   —— 全部占位方块共用 1 个 InstancedMesh（1 draw call），
 *                             共享几何体与材质，实例矩阵按需开关（scale=0 隐藏）
 *   2. fadeOutAndHide(id)  —— 渐缩消失（250ms），替代"删盒子/上模型"的硬切换
 *   3. reveal(obj)         —— 真模型进场景后先隐藏 → renderer.compile 预热着色器
 *                             → 下一帧再显示，消除"模型先白闪一下再正常"的观感
 *   4. hideAfterRevealOrTimeout —— 模型确认可见后再渐缩占位方块，超时自动收起
 *
 * 【2026-09-20 长帧治理】compileAsync 只"链接"程序、不读 uniform，而 ANGLE/D3D11 下
 * 真正昂贵的是程序**首次真实绘制**时的同步 uniform 反射（three.js WebGLUniforms 构造，
 * 单个复杂程序 160~340ms 且不可中断）。原实现编译完立即上屏，十几个材质同帧结算 =
 * 单帧冻结 2~5 秒（实测 13 个程序 2588ms、15 个 5170ms）。现在编译完成后先按帧预算
 * 逐个强制 getUniforms() 把反射成本摊掉，再让模型可见 —— 观感从"画面死住"变为
 * "模型稍晚出现"（占位方块仍在，用户知道还在加载）。
 *
 * 依赖：window.THREE（在 three.min.js 之后加载）
 * 挂载：window.PlaceholderField
 */
(function (global) {
  'use strict';

  var THREE = global.THREE;

  // ===== 可调参数 =====
  /**
   * 【2026-11-18 性能优化】占位方块从 5×6×5 缩到 1.5×1.5×1.5。
   * 原因：办公室那一块同时有 1030 个对象未加载，就是 1030 个 5 米大的盒子同时亮着，
   * 单块屏幕覆盖约 7.5 万像素 → 7700 万像素次写入，相当于把 1080p 屏幕涂 37 遍。
   * 缩到 1.5 米后单块像素覆盖降约 40 倍。
   */
  var BOX_W = 1.5, BOX_H = 1.5, BOX_D = 1.5;
  var BOX_Y_OFFSET = 0.75;                   // 盒子中心相对对象锚点抬高（=高度一半）
  // 占位实例容量。12000 是上一版为"不出现空洞"开的，过大；2000 已够用
  //（scale=0 的隐藏实例几乎不耗 GPU，但没必要留那么多余量）。
  var MAX_INSTANCES = 2000;
  var FADE_MS = 250;                         // 渐缩时长
  var REVEAL_TIMEOUT_MS = 5000;              // "模型可见后再藏盒子"的兜底超时
                                             // （2026-09-09 从 600ms 提高：超多 mesh 模型预热可能达数秒，
                                             //   盒子提前收掉会留下一片空白，反而更像"模型没加载"）

  // —— 预热批编译参数（2026-09-09）——
  // 旧实现"每帧只编译 1 个 mesh"对多 mesh 模型是灾难：world_objects id=8392
  //（model-1788498327710-939035107_dec.glb）2784 mesh / 仅 100 材质，逐 mesh 分帧
  // = 2784 帧 ≈ 40~50 秒才显现。故改为：批编译 + 批大小自适应 + 单模型总时长上限。
  var MIN_CHUNK = 8, MAX_CHUNK = 96, REVEAL_MAX_MS = 5000;
  var adaptiveChunk = MIN_CHUNK;

  // ===== 状态 =====
  var mesh = null;                 // InstancedMesh
  var idToIndex = new Map();       // worldObjectId -> instance index
  var freeIndices = [];            // 可复用的实例槽位
  var nextIndex = 0;
  var fadeAnims = new Map();       // index -> { start, onDone }
  var rafRunning = false;
  var pendingReveal = [];          // 等待预热显示的模型
  var revealScheduled = false;
  var reveals = new WeakMap();
  var preparedSwaps = new WeakSet();
  const pendingSwaps = new Set();
  var hideTimers = new Map();
  function cancelHide(id) {
    if (hideTimers.has(id)) {
      clearTimeout(hideTimers.get(id));
      hideTimers.delete(id);
    }
  }

  // ===== 内部：实例矩阵工具 =====
  var _m = null, _q = null, _v = null, _s = null, _zero = null;

  function ensureMath() {
    if (!_m) {
      _m = new THREE.Matrix4();
      _q = new THREE.Quaternion();
      _v = new THREE.Vector3();
      _s = new THREE.Vector3();
      _zero = new THREE.Vector3(0, 0, 0);
    }
  }

  function setInstanceMatrix(index, x, y, z, scale) {
    ensureMath();
    _v.set(x, y + BOX_Y_OFFSET, z);
    _s.set(scale, scale, scale);
    _m.compose(_v, _q.identity(), _s);
    mesh.setMatrixAt(index, _m);
    mesh.instanceMatrix.needsUpdate = true;
  }

  // ===== 内部：渐缩动画循环（只在有动画时跑） =====
  function tickFades() {
    if (fadeAnims.size === 0) { rafRunning = false; return; }
    var now = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    var done = [];
    fadeAnims.forEach(function (anim, index) {
      var t = Math.min((now - anim.start) / FADE_MS, 1);
      var scale = (1 - t) * 1.0; // 1 → 0
      // 保持该实例位置：从记录的锚点重设矩阵
      setInstanceMatrix(index, anim.x, anim.y, anim.z, scale);
      if (t >= 1) done.push(index);
    });
    for (var i = 0; i < done.length; i++) {
      var idx = done[i];
      var anim = fadeAnims.get(idx);
      fadeAnims.delete(idx);
      releaseIndex(idx);
      if (anim.onDone) { try { anim.onDone(); } catch (e) {} }
    }
    if (fadeAnims.size > 0) requestAnimationFrame(tickFades);
    else rafRunning = false;
  }

  function startFadeLoop() {
    if (!rafRunning) { rafRunning = true; requestAnimationFrame(tickFades); }
  }

  function allocIndex() {
    if (freeIndices.length > 0) return freeIndices.pop();
    if (nextIndex < MAX_INSTANCES) return nextIndex++;
    return -1; // 容量耗尽：静默降级（不摆新盒子，不影响加载）
  }

  function releaseIndex(index) {
    // 位置归零缩放已由调用方设置；归还槽位
    if (index >= 0 && index < MAX_INSTANCES) freeIndices.push(index);
  }

  // ===== 对外 API =====

  /**
   * 初始化（首次调用时自动完成，也可显式调用）
   * @param {THREE.Scene} scene
   */
  function init(scene) {
    if (mesh || !scene || !THREE) return;
    var geometry = new THREE.BoxGeometry(BOX_W, BOX_H, BOX_D);
    /**
     * 【2026-11-18 性能优化】材质从不透明化：
     * 原配置 `transparent:true, opacity:0.5` 是 GPU 的大坑 —— 半透明物体
     * 拿不到早期深度剔除，重叠部分每个像素都要着色再混合，几百个盒子叠一起
     * 就是几十倍 overdraw。改成不透明后，被挡住的部分直接被硬件跳过。
     * 同时把 MeshStandardMaterial 换成 MeshLambertMaterial：占位块不需要 PBR，
     * Lambert 的片元着色便宜得多。颜色取中性冷灰蓝，表示"未上色的临时占位"。
     */
    var material = new THREE.MeshLambertMaterial({
      color: 0x7f8c9e,
      transparent: false,
      opacity: 1
    });
    mesh = new THREE.InstancedMesh(geometry, material, MAX_INSTANCES);
    mesh.frustumCulled = false;      // 实例遍布全图，按整体包围球剔除会整场消失
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.count = MAX_INSTANCES;      // 固定 count，用 scale=0 隐藏未用实例
    // 全部实例初始化为 scale=0（不可见）
    ensureMath();
    _s.set(0, 0, 0);
    _v.set(0, 0, 0);
    _m.compose(_v, _q.identity(), _s);
    for (var i = 0; i < MAX_INSTANCES; i++) mesh.setMatrixAt(i, _m);
    mesh.instanceMatrix.needsUpdate = true;
    mesh.userData.isPlaceholderField = true;
    scene.add(mesh);
  }

  /**
   * 摆出（或刷新）一个占位方块
   * @param {number|string} id worldObjectId
   * @param {number} x/y/z 对象锚点（y 通常为 0，盒子中心自动 +3）
   */
  function show(id, x, y, z) {
    if (id === undefined || id === null) return false;
    if (!mesh) return false;
    cancelHide(id);
    var index = idToIndex.get(id);
    if (index === undefined) {
      index = allocIndex();
      if (index < 0) return false;
      idToIndex.set(id, index);
    }
    // 若该实例正在渐缩，取消动画（原地恢复）
    fadeAnims.delete(index);
    setInstanceMatrix(index, x || 0, y || 0, z || 0, 1);
    return true;
  }

  /** 立即隐藏（无动画） */
  function hide(id) {
    cancelHide(id);
    var index = idToIndex.get(id);
    if (index === undefined) return false;
    fadeAnims.delete(index);
    setInstanceMatrix(index, 0, 0, 0, 0);
    idToIndex.delete(id);
    releaseIndex(index);
    return true;
  }

  /** 渐缩隐藏（250ms），结束后释放槽位；onDone 可选 */
  function fadeOutAndHide(id, onDone) {
    cancelHide(id);
    var index = idToIndex.get(id);
    if (index === undefined) { if (onDone) onDone(); return false; }
    if (!mesh) return false;
    // 从当前实例矩阵读回锚点
    ensureMath();
    mesh.getMatrixAt(index, _m);
    _m.decompose(_v, _q, _s);
    fadeAnims.set(index, { start: (typeof performance !== 'undefined' ? performance.now() : Date.now()), x: _v.x, y: _v.y - BOX_Y_OFFSET, z: _v.z, onDone: onDone });
    idToIndex.delete(id);
    startFadeLoop();
    return true;
  }

  /** 是否正摆着 */
  function has(id) {
    return idToIndex.has(id);
  }

  function shownCount() {
    return idToIndex.size;
  }

  // ===== 真模型"预热后显示"（防首帧白闪） =====

  /**
   * 模型先隐藏 → 着色器编译预热（同帧多个模型合并一次 compile）→
   * 下一帧统一显示。编译期间 updateFrustumCulling 依据
   * userData.__pendingReveal 跳过可见性覆盖。
   * @param {THREE.Object3D} obj 刚加入场景的真模型
   * @param {THREE.WebGLRenderer} renderer
   * @param {THREE.Camera} camera
   * @param {THREE.Scene} scene
   * @param {Function} onShown 模型确认可见后的回调（用于渐缩占位方块）
   */
  function reveal(obj, renderer, camera, scene, onShown) {
    if (!obj) { if (onShown) onShown(obj); return; }
    if (!THREE || !renderer || !renderer.compile) {
      if (onShown) onShown(obj);
      return;
    }
    cancelReveal(obj);
    obj.visible = false;
    if (!obj.userData) obj.userData = {};
    obj.userData.__pendingReveal = true;
    const item = { at: performance.now(), obj, onShown, renderer, camera, scene };
    reveals.set(obj, item);
    if (preparedSwaps.delete(obj)) {
      // Install the already prepared replacement without another hidden frame.
      // Defer its notification until the world has registered the new model.
      obj.visible = true;
      requestAnimationFrame(() => {
        if (reveals.get(obj) !== item) return;
        reveals.delete(obj);
        obj.userData.__pendingReveal = false;
        const id = obj.userData.worldObjectId;
        if (id != null && global.gameWorld?.generatedBuildings?.get(id)?.model !== obj) return;
        if (onShown) { try { onShown(obj); } catch (_) { uploads.errors++; } }
      });
      return;
    }
    pendingReveal.push(item);

    // 【2026-09-09】批编译 + 批大小自适应（见 MIN_CHUNK 处注释）
    if (!revealScheduled) {
      revealScheduled = true;
      scheduleReveal();
    }
  }

  // Warm the detached replacement while the current LOD still draws and
  // owns collision. World validates the owner again after this promise.
  function prepareSwap(obj, renderer, camera, scene) {
    if (!obj || !renderer?.compile || !THREE) return Promise.resolve(false);
    cancelReveal(obj);
    return new Promise(resolve => {
      const item = { at: performance.now(), obj, renderer, camera, scene, resolve };
      reveals.set(obj, item);
      // Only a few LOD replacements may be in flight. Prioritise them over
      // distant clones while keeping FIFO order between replacements.
      pendingReveal.splice(pendingSwaps.size, 0, item);
      pendingSwaps.add(item);
      if (!revealScheduled) { revealScheduled = true; scheduleReveal(); }
    });
  }

  function scheduleReveal() {
    const epoch = generation;
    requestAnimationFrame(() => { if (epoch === generation) revealTick(); });
  }

  // Unloading and LOD detachment are distinct: only an explicit unload
  // invalidates callbacks. A detached original may still own merged instances.
  function cancelReveal(obj) {
    const item = reveals.get(obj);
    if (!item) return;
    reveals.delete(obj);
    obj.userData.__pendingReveal = false;
    const idx = pendingReveal.indexOf(item);
    if (idx !== -1) pendingReveal.splice(idx, 1);
    if (item.resolve) {
      pendingSwaps.delete(item);
      item.resolve(false);
      return;
    }
    const id = obj.userData.worldObjectId;
    if (id != null) cancelHide(id);
  }

  // Texture versions and buffer identities are shared by model clones. Weak
  // keys leave ownership and disposal with the model cache.
  const textureVersion = new WeakMap();
  const primedGeometry = new WeakSet();
  const slots = ['map', 'normalMap', 'metalnessMap', 'roughnessMap', 'emissiveMap',
    'aoMap', 'alphaMap', 'lightMap', 'bumpMap', 'displacementMap'];
  const uploads = { textures: 0, geometries: 0, skipped: 0, maxMs: 0, errors: 0 };
  const budget = global.WorldFrameBudget;
  let generation = 0;
  function nowMs() { return performance.now(); }

  function collectUploads(item, mesh, mapsOnly) {
    const g = mesh.geometry;
    if (!mapsOnly && g && !primedGeometry.has(g) && (g.index?.count || g.attributes?.position?.count || 0) > 45000) {
      item.buffers.add(g);
    }
    for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      if (!m) continue;
      for (const key of slots) {
        const tex = m[key];
        if (!tex?.isTexture || tex.isVideoTexture || tex.isRenderTargetTexture || !tex.image ||
            !tex.version || textureVersion.get(tex) === tex.version) continue;
        if (mapsOnly && (tex.image.width > 1024 || tex.image.height > 1024 ||
            (tex.source && item.renderer.properties.get(tex.source).__version === tex.source.version))) continue;
        item.textures.add(tex);
      }
    }
  }

  // In r185 projectObject prepares vertex buffers before checking material.visible.
  // The private scene contains no lights or visible materials. No render target
  // switches, clearing, programme compilation or dummy draw calls are needed.
  function primeGeometry(renderer, camera, geometry) {
    if (renderer.xr?.isPresenting || renderer.getRenderTarget()) return;
    const group = new THREE.Scene();
    const mat = new THREE.MeshBasicMaterial({ visible: false });
    const proxy = new THREE.Mesh(geometry, mat);
    proxy.frustumCulled = false;
    group.add(proxy);
    const clear = renderer.autoClear, reset = renderer.info.autoReset;
    try {
      renderer.autoClear = false;
      renderer.info.autoReset = false;
      renderer.render(group, camera);
      primedGeometry.add(geometry);
      uploads.geometries++;
    } finally {
      renderer.info.autoReset = reset;
      renderer.autoClear = clear;
      group.remove(proxy);
      mat.dispose();
    }
  }

  // One queue owner at a time. Prefer nearby and forward objects within a
  // bounded window; the oldest job always wins once it has waited one second.
  function takeNext() {
    const p = global.player?.position;
    let best = 0, score = Infinity;
    if (p && pendingReveal.length > 1 && !pendingReveal[0].resolve && nowMs() - pendingReveal[0].at < 1000) {
      const yaw = global.MOUSE?.rotationY || 0;
      const sx = Math.sin(yaw), sz = Math.cos(yaw);
      for (let i = 0; i < Math.min(24, pendingReveal.length); i++) {
        const pos = pendingReveal[i].obj.position;
        const x = pos.x - p.x, z = pos.z - p.z;
        const d = (x*x + z*z) * (x*sx + z*sz < 0 ? 2 : 1);
        if (d < score) { score = d; best = i; }
      }
    }
    return pendingReveal.splice(best, 1)[0];
  }

  function revealTick(start = nowMs(), left = 8) {
    if (!pendingReveal.length) { revealScheduled = false; return; }
    const item = takeNext();
    const obj = item.obj, r = item.renderer, epoch = generation;
    const targets = [];
    const programs = new Set();
    let idx = 0, finished = false, denied = 0;
    item.textures = new Set(); item.buffers = new Set();
    // 模型、换模与实例合批共用这次遍历，首次编译前挂接，不在切换天气时重编译。
    const surfaces = !obj.userData?.__npcAnim && global.WeatherSurfaces?.forScene(item.scene);
    obj.traverse(o => {
      if (!o.isMesh) return;
      if (surfaces) surfaces.bindMesh(o);
      targets.push(o);
    });
    function finish(success = true) {
      if (finished || epoch !== generation) return;
      finished = true;
      if (reveals.get(obj) === item) {
        reveals.delete(obj);
        if (item.resolve) {
          pendingSwaps.delete(item);
          if (success) preparedSwaps.add(obj);
          item.resolve(success);
          return;
        }
        obj.userData.__pendingReveal = false;
        obj.visible = true;
        const id = obj.userData.worldObjectId;
        const current = id != null && global.gameWorld?.generatedBuildings?.get(id);
        if (item.onShown && (!current || current.model === obj)) {
          try { item.onShown(obj); } catch (_) { uploads.errors++; }
        }
      }
    }
    function step() {
      advance();
      // Account for the completed job before admitting another. One clone
      // per RAF leaves hundreds of already-warm objects hidden for seconds.
      if (!finished || epoch !== generation) return;
      if (!pendingReveal.length) { revealScheduled = false; return; }
      if (left > 1 && nowMs() - start < 1.5) revealTick(start, left - 1);
      else scheduleReveal();
    }
    function advance() {
      if (epoch !== generation) return;
      if (reveals.get(obj) !== item || (!obj.parent && !item.resolve) || !targets.length) return finish();
      const age = nowMs() - item.at;
      if (age >= REVEAL_MAX_MS) { uploads.skipped++; return finish(false); }
      if (document.hidden || global.gameWorld?._paused) { requestAnimationFrame(step); return; }
      const player = global.player?.position;
      const near = item.resolve || !player || Math.hypot(obj.position.x-player.x, obj.position.z-player.z) < 40;
      const estimate = idx < targets.length ? (targets.length <= 4 ? .3 : .65) : 1;
      if (budget && !budget.take('upload', estimate) && ++denied < (near ? 3 : 8)) {
        requestAnimationFrame(step); return;
      }
      denied = 0;
      const t = nowMs();
      try {
        if (idx < targets.length) {
          const group = new THREE.Group();
          // compile() traverses the subtree. Only compile each selected mesh,
          // even when other meshes are parented to it.
          group.children = targets.slice(idx, idx + adaptiveChunk).map(o =>
            o.children.length ? Object.assign(Object.create(o), { children: [] }) : o);
          idx += group.children.length;
          // Skip disconnected previews before their upload, retaining the
          // onShown callback which attaches the correct LOD/instance.
          for (const mesh of group.children) {
            if (near || obj.userData.__lodPreview) collectUploads(item, mesh);
            else if (/\.gltf(?:$|\?)/i.test(obj.userData.__texOptSource || '')) collectUploads(item, mesh, true);
          }
          const mats = r.compile(group, item.camera, item.scene);
          for (const mat of mats) {
            if (global.PreloadSweeper?.collectMaterial) {
              global.PreloadSweeper.collectMaterial(r, mat, programs);
            } else {
              const pr = r.properties.get(mat).currentProgram;
              if (pr?.getUniforms) programs.add(pr);
            }
          }
          adaptiveChunk = nowMs() - t > 2 ? Math.max(MIN_CHUNK, adaptiveChunk >> 1)
            : Math.min(MAX_CHUNK, adaptiveChunk * 2);
        }
        if (idx >= targets.length) {
          // A single driver reflection cannot be preempted. Do not issue
          // another expensive call after it, even on a high-refresh screen.
          for (const pr of programs) {
            if (!r.info.programs.includes(pr)) { programs.delete(pr); continue; }
            if (pr.isReady && !pr.isReady()) break;
            if (budget?.turning() && !budget.loading() && age < (near ? 160 : 400)) break;
            if (global.PreloadSweeper) global.PreloadSweeper.warmOne(pr);
            else pr.getUniforms();
            programs.delete(pr);
            if (nowMs() - t > 1.5) break;
          }
          if (!programs.size && nowMs() - t < 2) {
            const buffer = item.buffers.values().next().value;
            if (buffer) {
              item.buffers.delete(buffer);
              primeGeometry(r, item.camera, buffer);
            } else {
              for (const tex of item.textures) {
                if (textureVersion.get(tex) !== tex.version && budget?.admitTexture && !budget.admitTexture(tex)) break;
                item.textures.delete(tex);
                if (textureVersion.get(tex) !== tex.version) {
                  r.initTexture(tex);
                  textureVersion.set(tex, tex.version);
                  uploads.textures++;
                  // WebGL queues the transfer. JS time alone understates GPU work.
                  if (tex.image.width * tex.image.height >= 512*512) break;
                }
                if (nowMs() - t > 1.5) break;
              }
            }
          }
          if (!programs.size && !item.buffers.size && !item.textures.size) return finish();
        }
      } catch (_) { uploads.errors++; return finish(false); }
      finally {
        const ms = nowMs() - t;
        uploads.maxMs = Math.max(uploads.maxMs, ms);
        budget?.spent(ms, estimate);
      }
      requestAnimationFrame(step);
    }
    step();
  }

  /**
   * 占位方块"等模型可见后再渐缩"：
   * removePlaceholder 调用时真模型往往尚未进场景（entry 仍是占位条目），
   * 因此只挂 REVEAL_TIMEOUT_MS 兜底定时器；真模型进场景后由
   * _addModelToScene 的 reveal 回调调 fadeOutAndHide(id) 提前触发。
   * 两个路径谁先到谁生效（fadeOutAndHide 对已移除 id 安全 no-op）。
   * @param {number|string} id
   * @param {THREE.Object3D} model 可选：真模型（当前实现未用，保留签名）
   */
  function hideAfterRevealOrTimeout(id, model) {
    if (!has(id)) return;
    cancelHide(id);
    const timer = setTimeout(function () {
      if (hideTimers.get(id) !== timer) return;
      hideTimers.delete(id);
      const entry = global.gameWorld?.generatedBuildings?.get(id);
      if (entry?.model?.userData?.__pendingReveal || global.GeometryBatcher?.isCulled?.(id)) return;
      fadeOutAndHide(id);
    }, REVEAL_TIMEOUT_MS);
    hideTimers.set(id, timer);
  }

  /** dispose（页面卸载用） */
  function dispose() {
    if (mesh && mesh.parent) mesh.parent.remove(mesh);
    if (mesh) {
      mesh.geometry.dispose();
      mesh.material.dispose();
      mesh.dispose();
    }
    mesh = null;
    idToIndex.clear();
    freeIndices.length = 0;
    nextIndex = 0;
    fadeAnims.clear();
    pendingReveal.length = 0;
    for (const item of pendingSwaps) item.resolve(false);
    pendingSwaps.clear();
    preparedSwaps = new WeakSet();
    reveals = new WeakMap();
    hideTimers.forEach(timer => clearTimeout(timer));
    hideTimers.clear();
    generation++;
    revealScheduled = false;
  }

  global.PlaceholderField = {
    init: init,
    show: show,
    hide: hide,
    fadeOutAndHide: fadeOutAndHide,
    has: has,
    shownCount: shownCount,
    pendingCount: function () { return pendingReveal.length + (revealScheduled ? 1 : 0); },
    _debug: function () { return { adaptiveChunk, pending: pendingReveal.length, timers: hideTimers.size, ...uploads }; },
    cancelReveal, prepareSwap,
    reveal: reveal,
    hideAfterRevealOrTimeout: hideAfterRevealOrTimeout,
    dispose: dispose
  };
})(typeof window !== 'undefined' ? window : this);

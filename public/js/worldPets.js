/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * worldPets.js —— 主世界里的宠物（照片立牌 / 3D 模型）+ 行为阶段轮播
 *
 * 完全旁路接管（不改 world.js 一个字符）：
 *   - 等 window.gameWorld 就绪 → 把自己的 THREE.Group 挂进 gameWorld.scene
 *   - 自建 requestAnimationFrame 循环（不依赖 world.js 的 animate）
 *   - 按距离加载：<60m 唤醒渲染、>80m 休眠释放（只保留逻辑坐标，参考 entitySleepManager）
 *   - 贴地：gameWorld.getGroundHeight()；照片态 billboard 轮换；模型态 GLTFLoader + AnimationMixer
 *   - 行为阶段：服务端 /api/pets/world 下发 behavior，广播 PET_BEHAVIOR_CHANGE 即时切换；
 *     按服务器时钟采样 petMotion.js 的共享轨迹，重新进入或远处休眠不影响位置
 *   - 点击：canvas capture 阶段 Raycaster（先于 world.js 的 bubble 监听）→ 弹面板（名字+寄语+点赞+抚摸）
 */
(function () {
  'use strict';
  const PlayerText = window.PlayerText || {
    t: key => key, contentHtml: (_, value) => esc(value)
  };
  var LOG = '[WorldPets]';

  var MAX_RENDER = 60;            // 同屏渲染上限
  var WAKE_DIST = 60, SLEEP_DIST = 80; // 滞回
  var CLICK_DIST = 10;            // 点击互动距离：玩家离宠物 >10m 不许点开抚摸/点赞
  var REFRESH_MS = 20000;         // 定期重拉宠物/行为（服务端 60s tick，广播即时切换，轮询兜底）
  var MODEL_RETRY_MS = 60000;     // GLB 加载失败冷却：同一地址 60s 内不重试（防坏模型每帧/每轮询重建立牌）

  // P0 性能参数：先轻后重 + 数量多也稳
  var PHOTO_ROTATE_MS = 3000;     // 照片轮换周期
  var TEX_CACHE_MAX = 180;        // 缩略图 LRU 上限（60 同屏 × 最多 3 张，有界控显存）
  var TEX_CONCURRENCY = 6;        // 纹理下载并发闸，避免与世界本体抢首屏带宽
  var GROUND_REFRESH_MS = 400;    // 贴地重算最小间隔
  var GROUND_MOVE_EPS2 = 0.25;    // 位移 > 0.5m 强制重算贴地（0.5²）

  var world = null;
  var rootGroup = null;
  var pets = [];                  // 逻辑宠物数组（含 rt 运行时）
  var behavior = null;            // { phaseKey, phaseType, gather:{x,z}, roamRadius, roamCenter, gatherMax, gatherRadius, ... }
  var motionPlan = null;
  var motionKey = null;
  var behaviorRevision = 0;       // 广播先于在途 HTTP 响应抵达时，保留广播中的新阶段
  var serverOffset = null;        // 服务器 Unix 毫秒 - 本机单调时钟毫秒
  var clock = null;
  var raycaster = null;
  var canvas = null;
  var panel = null;
  var started = false;
  var texCache = {};              // url -> { tex, at }（LRU，纹理打 __petsShared 标记）
  var texOrder = [];              // LRU 顺序，末尾最新
  var texQueue = [];              // 纹理下载队列，同 URL 按宠物 ID 合并订阅
  var texLoading = 0;             // 当前并发下载数
  var texSeq = 0;                 // LRU 访问序号
  var sharedEmojiTex = null;      // 共享 🐾 占位纹理（零网络，dispose 跳过）
  var groundQueryCount = 0;       // 诊断：贴地查询累计次数
  var lastRefresh = 0;
  // 编译后的真实蒙皮材质留在原 GLB，挂载时直接复用。只在宠物循环内推进，离场即可取消。
  var warmJobs = new Set();
  var warmStats = { compiled: 0, reflected: 0, timedOut: 0, cancelled: 0, errors: 0, maxMs: 0 };

  function log() { var a = Array.prototype.slice.call(arguments); a.unshift(LOG); if (window.__worldPetsDebug) console.log.apply(console, a); }

  function isLoggedIn() { try { return !!localStorage.getItem('token'); } catch (_) { return false; } }

  function serverNow() {
    return serverOffset == null ? Date.now() : performance.now() + serverOffset;
  }

  function syncTime(res, sent) {
    var stamp = Number(res.headers.get('X-Pet-Time'));
    if (!Number.isFinite(stamp) || stamp <= 0) return;
    var received = performance.now();
    // 以往返中点估计时差。后台挂起或异常慢的请求不覆盖已有校时。
    if (serverOffset != null && received - sent > 2000) return;
    serverOffset = stamp - (sent + received) / 2;
  }

  // ==================== 数据拉取 ====================
  var lastEtag = '';
  var refreshId = 0;
  var pendingRemovals = null;
  var visitRefresh = null;
  async function fetchPets() {
    if (visitRefresh !== null) { clearTimeout(visitRefresh); visitRefresh = null; }
    var request = ++refreshId;
    var removed = pendingRemovals = new Set();
    try {
      var headers = lastEtag ? { 'If-None-Match': lastEtag } : {};
      var revision = behaviorRevision;
      var sent = performance.now();
      var res = await fetch('/api/pets/world', { cache: lastEtag ? 'no-cache' : 'no-store', headers: headers });
      if (request !== refreshId) return;
      if (res.status === 304 || res.status === 200) syncTime(res, sent);
      if (res.status === 304) return;
      var data = await res.json();
      // 手动刷新和定期轮询可重叠。旧列表不得把已移除的宠物重新排入下载和预热。
      if (request === refreshId && data && data.success) {
        // 拉取期间收到的离场只过滤本次响应，不丢掉同时到达的其他宠物。
        var list = data.pets || [];
        var visible = removed.size ? list.filter(function (p) { return !removed.has(p.id); }) : list;
        applyServer(visible, revision === behaviorRevision ? data.behavior : null);
        lastEtag = visible.length === list.length && revision === behaviorRevision ? res.headers.get('ETag') || '' : '';
      }
    } catch (e) { /* 世界尚未就绪时静默 */ }
    finally { if (request === refreshId) pendingRemovals = null; }
  }

  function removePets(matches) {
    var before = pets.length;
    for (var i = pets.length - 1; i >= 0; i--) {
      var p = pets[i];
      if (!matches(p)) continue;
      if (panelPet === p) hidePanel();
      releaseMesh(p);
      pets.splice(i, 1);
    }
    return pets.length !== before;
  }

  // 重连期间可能漏过离场和切阶段广播。即便未变化，304 响应头也能重新校时。
  function onWorldState() {
    if (!started || visitRefresh !== null) return;
    fetchPets();
  }

  function onVisitChange(payload) {
    if (!payload) return;
    if (Array.isArray(payload.removed) && payload.removed.length) {
      var ids = new Set(payload.removed);
      if (pendingRemovals) ids.forEach(function (id) { pendingRemovals.add(id); });
      // 本地删过的列表不再对应旧 ETag，重连后即使名单恢复原样也要能重新加载。
      if (removePets(function (p) { return ids.has(p.id); })) {
        lastEtag = '';
        rebuildPlan();
      }
    }
    // 合并短时间内的新增通知、重复登记和即将触发的轮询。
    if (payload.added && started && visitRefresh === null) visitRefresh = setTimeout(fetchPets, 120);
  }

  function applyServer(serverPets, serverBehavior) {
    if (serverBehavior) setBehavior(serverBehavior);
    // 同步元数据和出生锚点；保留已建好的模型、照片和在途资源。
    var known = new Set();
    var current = new Map(pets.map(function (p) { return [p.id, p]; }));
    serverPets.forEach(function (p) {
      known.add(p.id);
      var existing = current.get(p.id);
      if (!existing) {
        p.rt = newRuntime(p);
        pets.push(p);
      } else {
        existing.pos_x = p.pos_x;
        existing.pos_y = p.pos_y;
        existing.pos_z = p.pos_z;
        existing.owner_alias = p.owner_alias;
        existing.appearance = p.appearance;
        existing.name = p.name;
        existing.message = p.message;
        if (panelPet === existing) {
          panel.querySelector('[data-profile]').innerHTML = profileHtml(existing);
          positionPanel();
        }
        existing.sound_profile = p.sound_profile;
        // 照片列表变化 → 重置轮换索引，让下一帧重新取新图
        if (JSON.stringify(existing.photos) !== JSON.stringify(p.photos)) existing.rt.photoIdx = -1;
        existing.photos = p.photos;
        // model_url 变了（后台重传/清空）→ 清失败冷却，允许重新尝试
        if (existing.model_url !== p.model_url) {
          releaseMesh(existing);
          existing.rt.mode = p.model_url ? 'model' : 'photo';
          existing.rt.modelFailedUrl = null;
          existing.rt.modelFailedAt = 0;
        }
        existing.model_url = p.model_url;
        existing.model_anims = p.model_anims;
        existing.like_count = p.like_count;
        existing.pet_count = p.pet_count;
        existing.origin_world_name = p.origin_world_name;
        // 模型从照片态升级 → 换模型态（同地址失败冷却期内不重试，避免每轮询拆了又建）
        if (p.model_url && existing.rt.mode !== 'model' &&
            !(existing.rt.modelFailedUrl === p.model_url && Date.now() - existing.rt.modelFailedAt < MODEL_RETRY_MS)) {
          existing.rt.mode = 'model';
          releaseMesh(existing);
        }
      }
    });
    removePets(function (p) { return !known.has(p.id); });
    rebuildPlan();
  }

  function newRuntime(p) {
    var x = Number(p.pos_x) || 0, z = Number(p.pos_z) || 0;
    return {
      x: x, z: z,
      y: Number(p.pos_y) || 0,
      mode: p.model_url ? 'model' : 'photo',
      speed: 0,
      heading: 0,
      variant: null,
      loading: false,       // 模型加载在途（防每帧重入 buildModel 叠出孤儿立牌）
      warmJob: null,
      loadToken: 0,         // 加载代际：release/重载后过期回调作废
      modelFailedUrl: null, // 加载失败的 model_url
      modelFailedAt: 0,     // 最近一次失败时间（冷却用）
      group: null,      // THREE.Group（渲染对象）
      mesh: null,
      mixer: null,
      clips: null,
      curClip: null,
      idleClip: null, walkClip: null, runClip: null, // 待机 / 慢走(Walk) / 奔跑(Run)
      extraClips: [],           // 待机随机变体池（Lounge / Lie down / Arch 等未被占用的动作）
      actions: null,            // clip -> AnimationAction 缓存（Map，懒建）
      curAction: null,
      holdPose: false,          // 当前是否「播一次定格」型姿势（Lie down 等）
      animState: 'idle',  // 当前播放态：idle | variant | walk | run
      photoIdx: -1,     // 当前贴的照片索引，-1=尚未决定（避免每帧重复 load）
      photoAt: 0,
      groundAt: 0,      // 上次贴地重算时间戳
      groundX: null, groundZ: null // 上次贴地时的坐标，用于判断是否移动够远
    };
  }

  // ==================== 行为阶段 ====================
  function setBehavior(payload) {
    // 新版服务端每次发完整阶段。旧服若无时钟字段，沿用本次进入该阶段的时间。
    var old = behavior;
    behavior = Object.assign({}, payload);
    if (!('since' in payload) && !payload.motionVersion) {
      behavior.since = old && old.phaseKey === payload.phaseKey && old.phaseType === payload.phaseType
        ? old.since : serverNow();
    }
  }

  function onBehaviorChange(payload) {
    if (!payload) return;
    behaviorRevision++;
    // 广播改变了本地快照。即使重连前服务器又切回旧阶段，也不能沿用旧 ETag。
    lastEtag = '';
    setBehavior(payload);
    rebuildPlan();
  }

  function rebuildPlan() {
    var motion = window.PetMotion;
    if (motion && behavior && (!behavior.motionVersion || behavior.motionVersion === 1)) {
      var key = motion.planKey?.(pets, behavior);
      if (motionPlan && key != null && key === motionKey) return;
      motionPlan = motion.buildPlan(pets, behavior);
      motionKey = key;
    } else {
      motionPlan = null;
      motionKey = null;
    }
    var now = serverNow();
    pets.forEach(function (p) { samplePosition(p, now); });
  }

  function samplePosition(p, now) {
    var rt = p.rt;
    var pose = motionPlan && window.PetMotion.sample(motionPlan, p.id, now);
    // 旧页面缺少共享脚本或阶段数据时，仍在原落点展示并允许互动。
    rt.x = pose ? pose.x : Number(p.pos_x) || 0;
    rt.z = pose ? pose.z : Number(p.pos_z) || 0;
    rt.speed = pose ? pose.speed : 0;
    rt.heading = pose ? pose.heading : 0;
    rt.variant = pose ? pose.variant : null;
  }

  function positionOf(id) {
    var p = pets.find(function (item) { return item.id === id; });
    if (!p) return null;
    var rt = p.rt;
    var pose = motionPlan && window.PetMotion.sample(motionPlan, id, serverNow());
    var y = rt.group && rt.groundX != null ? rt.y : Number(p.pos_y) || 0;
    return { x: pose ? pose.x : rt.x, y: y, z: pose ? pose.z : rt.z };
  }

  function phaseType() { return (behavior && behavior.phaseType) || 'free'; }

  function roamRadius() {
    var r = Number(behavior && behavior.roamRadius);
    return Number.isFinite(r) && r > 0 ? Math.min(1000, Math.max(20, r)) : 400;
  }
  function roamCenter() {
    var c = behavior && behavior.roamCenter;
    return (c && Number.isFinite(Number(c.x)) && Number.isFinite(Number(c.z))) ? { x: Number(c.x), z: Number(c.z) } : { x: 0, z: 0 };
  }
  function gatherPoint() {
    if (behavior && behavior.gather && Number.isFinite(Number(behavior.gather.x))) return behavior.gather;
    return { x: 0, z: 0 };
  }

  function gatherMax() {
    var n = Number(behavior && behavior.gatherMax);
    return Number.isFinite(n) && n > 0 ? Math.min(60, Math.max(1, Math.round(n))) : 60;
  }
  function gatherRadius() {
    var r = Number(behavior && behavior.gatherRadius);
    return Number.isFinite(r) && r > 0 ? Math.min(60, Math.max(10, r)) : 60;
  }

  // ==================== 渲染生命周期 ====================
  function ensureMesh(p) {
    var rt = p.rt;
    if (rt.group || rt.loading) return; // 已有渲染对象 / 模型加载在途（异步期间别重复建）
    if (rt.mode === 'photo') buildPhoto(p);
    else buildModel(p);
  }

  var PHOTO_MAX = 0.9; // 立牌最长边（保持原图宽高比，不强行正方形）
  // 按原始宽高比重建平面几何，并让底边贴地；老数据无 aspect → 回退 1:1
  function applyPhotoAspect(rt, aspect) {
    if (!rt.mesh) return;
    var a = Number(aspect);
    if (!Number.isFinite(a) || a <= 0) a = 1;
    var w, h;
    if (a >= 1) { w = PHOTO_MAX; h = PHOTO_MAX / a; } // 横图：宽 0.9，高按比
    else { h = PHOTO_MAX; w = PHOTO_MAX * a; }         // 竖图：高 0.9，宽按比
    var geo = rt.mesh.geometry, p = geo && geo.parameters;
    if (!p || Math.abs(p.width - w) > 0.001 || Math.abs(p.height - h) > 0.001) {
      if (geo) geo.dispose();
      rt.mesh.geometry = new THREE.PlaneGeometry(w, h);
    }
    // 中心抬升半个高度（+2cm），让底边贴地而非埋进地面
    rt.mesh.position.y = h * 0.5 + 0.02;
  }

  function buildPhoto(p) {
    var rt = p.rt;
    var first = (p.photos || [])[0];
    var a = first && first.aspect > 0 ? first.aspect : 1;
    var w = a >= 1 ? PHOTO_MAX : PHOTO_MAX * a;
    var h = a >= 1 ? PHOTO_MAX / a : PHOTO_MAX;
    var geo = new THREE.PlaneGeometry(w, h);
    var mat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, transparent: true });
    var mesh = new THREE.Mesh(geo, mat);
    mesh.position.y = h * 0.5 + 0.02;
    mesh.name = 'pet-photo';
    var g = new THREE.Group();
    g.add(mesh);
    g.position.set(rt.x, rt.y, rt.z);
    g.userData.petId = p.id;
    g.userData._isPet = true;
    rootGroup.add(g);
    rt.group = g;
    rt.mesh = mesh;
    rt.photoIdx = -1;
    rt.photoAt = 0;
    // 本地 🐾 占位先行，零网络立刻可见；真实图由同帧 update 带真实距离走并发队列加载
    paintEmoji(mesh);
  }

  function applyPhotoTexture(p, dist) {
    var rt = p.rt;
    if (!rt.mesh || rt.mode !== 'photo') return;
    var photos = p.photos || [];
    if (!photos.length) { if (rt.photoIdx !== -2) { rt.photoIdx = -2; paintEmoji(rt.mesh); } return; }
    // 前 3 张轮换，每 PHOTO_ROTATE_MS 一张（按时间戳，无需每只计时器）
    var n = Math.min(3, photos.length);
    var idx = Math.floor(serverNow() / PHOTO_ROTATE_MS) % n;
    // P2 DPR 多档 + 远处降级：近处(≤20m)高分屏用 512 mid，其余用 256 thumb
    var ph = photos[idx];
    var dpr = window.devicePixelRatio || 1;
    var tier = ((dist || 0) <= 20 && dpr >= 1.5 && ph.mid) ? 'mid' : 'thumb';
    var asp = Number(ph.aspect) > 0 ? Number(ph.aspect) : 1;
    var key = idx + '|' + tier;
    if (key === rt.photoIdx) return; // 槽位/档位都没变：不查缓存、不设 needsUpdate
    rt.photoIdx = key;
    applyPhotoAspect(rt, asp); // 先用数据库比例占位（老数据无 aspect → 1:1 临时）
    var url = tier === 'mid' ? ph.mid : ph.thumb;
    var owner = rt.mesh;
    loadTexture(url, function (tex) {
      if (rt.mesh !== owner || rt.mode !== 'photo' || rt.photoIdx !== key) return;
      // 以真实加载到的图片宽高为准（老数据没 aspect 也能按原比例显示，不再强行正方形）
      var img = tex.image;
      if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
        applyPhotoAspect(rt, img.naturalWidth / img.naturalHeight);
      }
      var mat = rt.mesh.material;
      if (mat.map === tex) return; // 已是这张，避免重复 needsUpdate
      mat.map = tex;
      mat.color.set(0xffffff);
      mat.needsUpdate = true;
    }, function () {
      if (rt.mesh !== owner || rt.mode !== 'photo' || rt.photoIdx !== key) return;
      paintEmoji(rt.mesh);
    }, dist || 0, p.id);
  }

  function paintEmoji(mesh) {
    if (!mesh) return;
    if (!sharedEmojiTex) {
      var c = document.createElement('canvas');
      c.width = c.height = 128;
      var ctx = c.getContext('2d');
      ctx.fillStyle = '#3b2f1e'; ctx.fillRect(0, 0, 128, 128);
      ctx.fillStyle = '#ffffff'; ctx.font = '64px serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('🐾', 64, 70);
      sharedEmojiTex = new THREE.CanvasTexture(c);
      sharedEmojiTex.colorSpace = THREE.SRGBColorSpace;
      sharedEmojiTex.__petsShared = true; // 共享占位纹理，dispose 时跳过
    }
    if (mesh.material.map === sharedEmojiTex) return;
    mesh.material.map = sharedEmojiTex;
    mesh.material.color.set(0xffffff);
    mesh.material.needsUpdate = true;
  }

  // 纹理并发队列：命中 LRU 直接回调；否则入队按距离优先下载，最多 TEX_CONCURRENCY 并发
  function loadTexture(url, ok, fail, prio, petId) {
    if (!url) { fail && fail(); return; }
    var hit = texCache[url];
    if (hit) {
      hit.at = ++texSeq;
      var oi = texOrder.indexOf(url);
      if (oi >= 0) { texOrder.splice(oi, 1); texOrder.push(url); }
      ok(hit.tex);
      return;
    }
    var task = texQueue.find(function (t) { return t.url === url; });
    if (!task) {
      task = { url: url, subscribers: new Map(), prio: prio || 0 };
      texQueue.push(task);
    }
    task.subscribers.set(petId, { ok: ok, fail: fail });
    pumpTexQueue();
  }

  function pumpTexQueue() {
    while (texLoading < TEX_CONCURRENCY && texQueue.length) {
      // 距离近的优先（prio 最小）
      var bi = 0;
      for (var i = 1; i < texQueue.length; i++) if (texQueue[i].prio < texQueue[bi].prio) bi = i;
      var task = texQueue.splice(bi, 1)[0];
      texLoading++;
      (function (t) {
        try {
          new THREE.TextureLoader().load(t.url, function (tex) {
            texLoading--;
            // 照片按 sRGB 编码，按线性数据采样会使中间色调发白。
            tex.colorSpace = THREE.SRGBColorSpace;
            tex.__petsShared = true; // 受 LRU 托管，disposeObject 不重复释放
            texCache[t.url] = { tex: tex, at: ++texSeq };
            texOrder.push(t.url);
            evictTex();
            t.subscribers.forEach(function (s) { try { s.ok(tex); } catch (_) {} });
            pumpTexQueue();
          }, undefined, function () {
            texLoading--;
            t.subscribers.forEach(function (s) { try { s.fail(); } catch (_) {} });
            pumpTexQueue();
          });
        } catch (e) {
          texLoading--;
          t.subscribers.forEach(function (s) { try { s.fail(); } catch (_) {} });
          pumpTexQueue();
        }
      })(task);
    }
  }

  function evictTex() {
    while (texOrder.length > TEX_CACHE_MAX) {
      var url = texOrder.shift();
      var entry = texCache[url];
      if (!entry) continue;
      // 仅当没有在用的 mesh 引用它时才立即释放；否则交回 mesh 释放（清标记），防止隐藏泄漏
      if (isTexInUse(entry.tex)) { delete entry.tex.__petsShared; }
      else { try { entry.tex.dispose(); } catch (_) {} }
      delete texCache[url];
    }
  }

  function isTexInUse(tex) {
    for (var i = 0; i < pets.length; i++) {
      var m = pets[i].rt.mesh;
      if (m && m.material && m.material.map === tex) return true;
    }
    return false;
  }

  function finishWarm(job, cancelled) {
    if (!warmJobs.delete(job)) return;
    var rt = job.pet.rt;
    if (rt.warmJob === job) {
      rt.warmJob = null;
      rt.loading = false;
    }
    if (cancelled || job.token !== rt.loadToken || rt.mode !== 'model' || world !== window.gameWorld) {
      warmStats.cancelled++;
      disposeObject(job.group);
      return;
    }
    mountModel(job.pet, job.group, job.gltf);
  }

  // compileAsync 内部会一直轮询已删除材质。这里自己保留待查程序，按帧检查完成
  // 状态；不支持 KHR_parallel_shader_compile 时 isReady 会立即返回 true，留出驱动编译时间。
  function advanceWarm() {
    if (!warmJobs.size || document.hidden || world._paused) return;
    var r = world.renderer, budget = window.WorldFrameBudget;
    var now = performance.now();
    for (var job of warmJobs) {
      if (job.token !== job.pet.rt.loadToken || world !== window.gameWorld) {
        finishWarm(job, true);
        continue;
      }
      if (now - job.started >= 2200) {
        warmStats.timedOut++;
        finishWarm(job, false);
        return;
      }
      if (job.programs && now < job.pollAfter) continue;
      if (budget && !budget.loading() && budget.turning() && now - job.started < 600) return;
      var granted = !budget || budget.take('pets', 0.65);
      if (!granted && now - job.started < 700) return;
      var start = performance.now();
      var ready = false;
      try {
        if (!job.programs) {
          job.programs = new Set();
          var materials = r.compile(job.group, world.camera, world.scene);
          for (var mat of materials) {
            if (window.PreloadSweeper?.collectMaterial) {
              window.PreloadSweeper.collectMaterial(r, mat, job.programs);
            } else {
              var pr = r.properties.get(mat).currentProgram;
              if (pr?.getUniforms) job.programs.add(pr);
            }
          }
          warmStats.compiled++;
          job.pollAfter = performance.now() + (r.extensions?.has?.('KHR_parallel_shader_compile') ? 0 : 350);
        } else {
          // 每帧至多反射一个程序，超时或上下文异常时仍能回到原有正常绘制路径。
          for (var program of job.programs) {
            if (!r.info.programs.includes(program)) { job.programs.delete(program); continue; }
            if (program.isReady && !program.isReady()) break;
            if (window.PreloadSweeper?.warmOne) window.PreloadSweeper.warmOne(program);
            else program.getUniforms();
            job.programs.delete(program);
            warmStats.reflected++;
            break;
          }
        }
        ready = !job.programs.size;
      } catch (_) {
        warmStats.errors++;
        ready = true;
      } finally {
        var elapsed = performance.now() - start;
        warmStats.maxMs = Math.max(warmStats.maxMs, elapsed);
        budget?.spent?.(elapsed, granted ? 0.65 : 0);
      }
      if (ready) finishWarm(job, false);
      return;
    }
  }

  function mountModel(p, group, gltf) {
    var rt = p.rt;
    // 等待着色器期间逻辑坐标仍会移动。
    rt.group = group;
    rt.mesh = gltf.scene;
    rt.soundSpecies = window.PetAudio?.modelSpecies(gltf.scene);
    positionMesh(p, performance.now());
    rootGroup.add(group);
    rt.clips = gltf.animations || [];
    if (rt.clips.length) {
      rt.mixer = new THREE.AnimationMixer(rt.mesh);
      detectClips(rt, p.model_anims || {});
      rt.actions = new Map();
      rt.holdPose = false;
      rt.curClip = rt.idleClip;
      rt.curAction = ensureAct(rt, rt.idleClip);
      try { rt.curAction.play(); } catch (_) {}
      rt.animState = 'idle';
    }
  }

  function buildModel(p) {
    var rt = p.rt;
    if (!p.model_url) { rt.mode = 'photo'; buildPhoto(p); return; }
    // 同一地址刚失败过（如损坏的 GLB）：冷却期内直接走照片态，别每帧/每轮询反复重试
    if (rt.modelFailedUrl === p.model_url && Date.now() - rt.modelFailedAt < MODEL_RETRY_MS) {
      rt.mode = 'photo';
      if (!rt.group) buildPhoto(p);
      return;
    }
    rt.loading = true;
    var token = (rt.loadToken = (rt.loadToken || 0) + 1);
    var loader = new THREE.GLTFLoader();
    if (world && world.dracoLoader) { try { loader.setDRACOLoader(world.dracoLoader); } catch (_) {} }
    loader.load(p.model_url, function (gltf) {
      if (token !== rt.loadToken) { disposeObject(gltf.scene); return; }
      rt.loading = false;
      if (rt.mode !== 'model') { disposeObject(gltf.scene); return; }
      var model = gltf.scene;
      // 包围盒归一化到最长边 ≈0.9m，min.y 贴地
      var box = new THREE.Box3().setFromObject(model);
      var size = box.getSize(new THREE.Vector3());
      var maxDim = Math.max(size.x, size.y, size.z) || 1;
      var s = 0.9 / maxDim;
      model.scale.setScalar(s);
      box.setFromObject(model);
      model.position.y += -box.min.y;
      var g = new THREE.Group();
      g.add(model);
      g.position.set(rt.x, rt.y, rt.z);
      g.userData.petId = p.id;
      g.userData._isPet = true;
      if (rt.group || world !== window.gameWorld) { disposeObject(g); return; }
      if (!world.renderer?.compile || !world.camera || !model.getObjectByProperty('isSkinnedMesh', true)) {
        mountModel(p, g, gltf);
        return;
      }
      rt.loading = true;
      rt.warmJob = { pet: p, group: g, gltf: gltf, token: token, started: performance.now() };
      warmJobs.add(rt.warmJob);
    }, undefined, function () {
      if (token !== rt.loadToken) return;
      rt.loading = false;
      // 记住失败地址，冷却期内不再重试（后台重传新 GLB 后冷却到期会自动恢复）
      rt.modelFailedUrl = p.model_url;
      rt.modelFailedAt = Date.now();
      if (rt.mode !== 'model') return;
      // GLB 加载/解析失败 → 降级照片态；已有立牌就不再重复建（防孤儿 group 叠在原地）
      rt.mode = 'photo';
      if (!rt.group) buildPhoto(p);
    });
  }

  function pickClip(clips, name) {
    if (!name) return clips[0];
    for (var i = 0; i < clips.length; i++) if (clips[i].name === name) return clips[i];
    return clips[0];
  }

  function findClipExact(clips, name) {
    if (!name) return null;
    for (var i = 0; i < clips.length; i++) if (clips[i].name === name) return clips[i];
    return null;
  }

  function findClipByRe(clips, re) {
    for (var i = 0; i < clips.length; i++) if (re.test(String(clips[i].name || ''))) return clips[i];
    return null;
  }

  // 给模型的动作分类：
  //   idleClip   → 待机（model_anims.idle 或第一支）
  //   walkClip   → 名字含 Walk（或兜底 move）；没有就 null
  //   runClip    → 名字含 Run（或 model_anims.run 指向的非 walk 动作）；没有就 null
  //   extraClips → 剩下没被占用的一律进「待机随机变体池」（Lounge / Lie down / Arch…，
  //                排除攻击/受击/死亡类）
  function detectClips(rt, am) {
    var clips = rt.clips;
    rt.idleClip = pickClip(clips, am.idle) || clips[0];
    var amRun = findClipExact(clips, am.run);
    var walk = findClipByRe(clips, /walk/i);
    var run = findClipByRe(clips, /run/i);
    if (!walk && amRun && amRun !== rt.idleClip && !/run/i.test(String(amRun.name || ''))) walk = amRun;
    if (!run && amRun && amRun !== rt.idleClip && amRun !== walk) run = amRun;
    if (!walk) walk = findClipByRe(clips, /move/i);
    rt.walkClip = (walk && walk !== rt.idleClip) ? walk : null;
    rt.runClip = (run && run !== rt.idleClip && run !== rt.walkClip) ? run : null;
    rt.extraClips = clips.filter(function (c) {
      return c !== rt.idleClip && c !== rt.walkClip && c !== rt.runClip &&
        !/attack|bite|hit|hurt|damage|die|death|jump|scratch/i.test(String(c.name || ''));
    });
  }

  function ensureAct(rt, clip) {
    var a = rt.actions.get(clip);
    if (!a) { a = rt.mixer.clipAction(clip); rt.actions.set(clip, a); }
    return a;
  }

  var POSE_ONCE_RE = /lie|lay|down|sleep|rest|sit/i; // 「躺/趴/睡」类：播一次定格到最后一帧
  var RUN_SPEED_MIN = 0.75;   // ≥ 这个速度用 Run，否则用 Walk

  // 切换当前动作：默认 0.15s 淡入淡出；从定格姿势起身慢一点（0.45s）不突兀
  function switchModelClip(rt, clip, fade) {
    if (!clip || clip === rt.curClip) { if (clip) rt.curClip = clip; return; }
    fade = fade || 0.15;
    if (rt.holdPose) fade = Math.max(fade, 0.45);
    var to = ensureAct(rt, clip);
    var from = rt.curAction;
    try {
      to.reset();
      if (POSE_ONCE_RE.test(String(clip.name || ''))) {
        to.setLoop(THREE.LoopOnce, 1);
        to.clampWhenFinished = true;
        rt.holdPose = true;
      } else {
        to.setLoop(THREE.LoopRepeat, Infinity);
        to.clampWhenFinished = false;
        rt.holdPose = false;
      }
      to.timeScale = 1;
      to.fadeIn(fade).play();
      if (from && from !== to) from.fadeOut(fade);
    } catch (_) {}
    rt.curClip = clip;
    rt.curAction = to;
  }

  // 模型态多段动画：
  //   移动：速度 ≥ RUN_SPEED_MIN 播 Run（快走/跑起来），否则 Walk；步频随速度微调（0.6~1.5 倍）
  //   停下：本次停顿抽中变体就播变体（Lounge / Lie down / Arch…），否则播 Idle
  function updateModelAnim(p) {
    var rt = p.rt;
    if (!rt.mixer || !rt.idleClip) return;
    var moving = rt.speed > 0.05;
    var clip = rt.idleClip, state = 'idle';
    if (moving) {
      if (rt.runClip && rt.speed >= RUN_SPEED_MIN) { clip = rt.runClip; state = 'run'; }
      else if (rt.walkClip) { clip = rt.walkClip; state = 'walk'; }
      else if (rt.runClip) { clip = rt.runClip; state = 'run'; }
    } else if (rt.variant != null && rt.extraClips.length) {
      clip = rt.extraClips[Math.floor(rt.variant * rt.extraClips.length)];
      state = 'variant';
    }
    if (clip !== rt.curClip) switchModelClip(rt, clip, state === 'variant' ? 0.3 : 0.15);
    rt.animState = state;
    if (moving && rt.curAction) {
      try { rt.curAction.timeScale = Math.max(0.6, Math.min(1.5, rt.speed / 0.9)); } catch (_) {}
    }
  }

  function releaseMesh(p) {
    var rt = p.rt;
    if (!rt.loading && !rt.group && !rt.warmJob) return;
    window.PetAudio?.release(p);
    // 只撤掉这只宠物尚未开始的图片请求，共用同一张图的其他宠物照常加载。
    if (rt.mesh) {
      for (var i = texQueue.length - 1; i >= 0; i--) {
        var subs = texQueue[i].subscribers;
        if (subs.delete(p.id) && !subs.size) texQueue.splice(i, 1);
      }
    }
    rt.loading = false;
    rt.loadToken = (rt.loadToken || 0) + 1; // 在途模型加载作废，防止释放后旧回调又把 group 挂回来
    if (rt.warmJob) finishWarm(rt.warmJob, true);
    if (rt.group) {
      if (rt.mixer) {
        rt.mixer.stopAllAction();
        rt.mixer.uncacheRoot(rt.mixer.getRoot());
      }
      rootGroup.remove(rt.group);
      disposeObject(rt.group);
      rt.group = null;
      rt.mesh = null;
      rt.mixer = null;
      rt.clips = null;
      rt.curClip = null;
      rt.idleClip = null; rt.walkClip = null; rt.runClip = null;
      rt.extraClips = [];
      rt.actions = null; rt.curAction = null;
      rt.holdPose = false;
      rt.animState = 'idle';
    }
  }

  function disposeObject(o) {
    const resources = new Set();
    o.traverse(function (n) {
      if (n.geometry && !n.isSprite) resources.add(n.geometry);
      if (n.skeleton) resources.add(n.skeleton);
      var mats = n.material ? (Array.isArray(n.material) ? n.material : [n.material]) : [];
      mats.forEach(function (m) {
        // 受 LRU 托管 / 共享占位的纹理不随 mesh 释放，避免缓存里留下已销毁的 Texture
        for (const value of Object.values(m)) {
          if (value?.isTexture && !value.__petsShared) resources.add(value);
        }
        resources.add(m);
      });
    });
    resources.forEach(resource => resource.dispose());
  }

  // ==================== 每帧更新 ====================
  function update(dt) {
    if (!world || !window.player || !window.player.position) return;
    var px = window.player.position.x, pz = window.player.position.z;
    var now = performance.now();

    // 先按同一时刻定位所有宠物，再决定唤醒。远处不建模、不贴地，也不参加近邻推挤。
    var time = serverNow();
    var near = [];
    pets.forEach(function (p) {
      var rt = p.rt;
      samplePosition(p, time);
      var dx = rt.x - px, dz = rt.z - pz;
      var d2 = dx * dx + dz * dz;
      var limit = rt.group || rt.loading ? SLEEP_DIST : WAKE_DIST;
      if (d2 < limit * limit) near.push(p);
      else releaseMesh(p);
    });
    near.sort(function (a, b) {
      var da = (a.rt.x - px) * (a.rt.x - px) + (a.rt.z - pz) * (a.rt.z - pz);
      var db = (b.rt.x - px) * (b.rt.x - px) + (b.rt.z - pz) * (b.rt.z - pz);
      return da - db;
    });

    near.forEach(function (p, i) {
      if (i >= MAX_RENDER) { releaseMesh(p); return; }
      var rt = p.rt;
      var dx = rt.x - px, dz = rt.z - pz;
      ensureMesh(p);
      positionMesh(p, now);
      if (rt.mode === 'photo') applyPhotoTexture(p, Math.sqrt(dx * dx + dz * dz));
    });
    window.PetAudio?.update(near, now, petDistance);

    // 模型态动画更新：走动播 Walk/Run、停下播 Idle 或随机变体（0.15s 淡入淡出）
    pets.forEach(function (p) {
      var rt = p.rt;
      if (rt.group && rt.mixer && rt.clips) {
        updateModelAnim(p);
        rt.mixer.update(dt);
      }
    });

    // 面板打开后玩家走远超过点击距离 → 自动收起
    if (panelPet && panel && panel.style.display === 'block' && petDistance(panelPet) > CLICK_DIST) hidePanel();
  }

  function positionMesh(p, now) {
    var rt = p.rt;
    if (!rt.group) return;
    // 贴地降频：每 GROUND_REFRESH_MS 或位移 > 0.5m 才重算 getGroundHeight（其内部含地形+碰撞体 BVH）
    var moved2 = (rt.groundX == null) ? 1e9
      : (rt.x - rt.groundX) * (rt.x - rt.groundX) + (rt.z - rt.groundZ) * (rt.z - rt.groundZ);
    if (!rt.groundAt || (now - rt.groundAt > GROUND_REFRESH_MS) || moved2 > GROUND_MOVE_EPS2) {
      var gy = world.getGroundHeight ? world.getGroundHeight({ x: rt.x, y: rt.y + 2, z: rt.z }) : null;
      if (gy == null) gy = (p.pos_y != null && Number.isFinite(Number(p.pos_y))) ? Number(p.pos_y) : 0;
      rt.y = gy;
      rt.groundAt = now;
      rt.groundX = rt.x;
      rt.groundZ = rt.z;
      groundQueryCount++;
    }
    rt.group.position.set(rt.x, rt.y, rt.z);
    // 平面正面为 +Z，从宠物指向相机，避免从背面看到镜像。
    if (rt.mode === 'photo' && world.camera) {
      rt.group.rotation.y = Math.atan2(world.camera.position.x - rt.x, world.camera.position.z - rt.z);
    }
    // 休息时沿用走来时的朝向，新进入的玩家也能看到相同方向。
    if (rt.mode === 'model') rt.group.rotation.y = rt.heading;
  }

  // ==================== 点击交互 ====================
  function initClick() {
    canvas = world.renderer.domElement;
    canvas.addEventListener('pointerdown', onPointerDown, true); // capture：先于 world.js 的 bubble 监听
  }

  function collectHitTargets() {
    var targets = [];
    pets.forEach(function (p) {
      if (p.rt.group && p.rt.mesh) targets.push(p.rt.mesh);
    });
    return targets;
  }

  function onPointerDown(e) {
    if (!world || !world.camera) return;
    var mouse = new THREE.Vector2();
    mouse.x = (e.clientX / canvas.clientWidth) * 2 - 1;
    mouse.y = -(e.clientY / canvas.clientHeight) * 2 + 1;
    raycaster.setFromCamera(mouse, world.camera);
    var targets = collectHitTargets();
    if (!targets.length) return;
    var hits = raycaster.intersectObjects(targets, true);
    if (hits.length > 0) {
      var obj = hits[0].object;
      var g = findPetGroup(obj);
      if (g && g.userData._isPet) {
        var pet = pets.find(function (p) { return p.id === g.userData.petId; });
        if (pet) {
          var d = petDistance(pet);
          if (d <= CLICK_DIST) { showPanel(pet, e.clientX, e.clientY); e.stopPropagation(); return; }
          // 太远：不弹面板，给轻提示（避免远处误点/刷互动）
          hintTooFar();
          e.stopPropagation();
          return;
        }
      }
    }
    hidePanel();
  }

  function findPetGroup(obj) {
    for (var i = 0; i < 8 && obj; i++) {
      if (obj.userData && obj.userData._isPet) return obj;
      obj = obj.parent;
    }
    return null;
  }

  // ==================== 点击面板 ====================
  function ensurePanel() {
    if (panel) return panel;
    panel = document.createElement('div');
    panel.id = 'pet-panel';
    panel.style.cssText = 'position:fixed;z-index:99990;min-width:220px;max-width:min(280px,calc(100vw - 58px));max-height:calc(100vh - 58px);overflow:auto;overflow-wrap:anywhere;background:#0f1814;border:1px solid rgba(61,220,151,.35);border-radius:14px;padding:14px 16px;color:#eaf7f0;box-shadow:0 16px 50px rgba(0,0,0,.6);display:none;font-family:inherit';
    document.body.appendChild(panel);
    window.addEventListener?.('genesis:locale', positionPanel);
    return panel;
  }

  var panelPet = null; // 当前面板绑定的宠物，用于走远自动收起
  var panelX, panelY;
  // 切换语言后仍锚定原点击位置，保留按钮、计数与正在进行的互动。
  function positionPanel() {
    if (!panelPet) return;
    var w = panel.offsetWidth || 240, h = panel.offsetHeight || 130;
    var x = Math.min(panelX + 12, window.innerWidth - w - 12);
    var y = Math.min(panelY - h - 12, window.innerHeight - h - 12);
    panel.style.left = Math.max(12, x) + 'px';
    panel.style.top = Math.max(12, y) + 'px';
  }

  function profileHtml(p) {
    var alias = String(p.owner_alias || '').trim();
    var appearance = String(p.appearance || '').trim();
    var msg = p.message ? PlayerText.contentHtml('pet', p.message) : '<span style="color:#5f776c" data-pt="（未写寄语）">' + PlayerText.t("（未写寄语）") + '</span>';
    return '<div style="font-size:15px;font-weight:700;margin-bottom:6px">' + PlayerText.contentHtml('pet', p.name) + '</div>' +
      (alias ? '<div style="margin-bottom:4px"><span data-pt="主人">' + esc(PlayerText.t('主人')) + '</span> · ' + esc(alias) + '</div>' : '') +
      (appearance ? '<div style="margin-bottom:6px;color:#b8cfc4"><span data-pt="外貌">' + esc(PlayerText.t('外貌')) + '</span> · ' + PlayerText.contentHtml('pet', appearance) + '</div>' : '') +
      '<div style="color:#8aa79a">' + msg + '</div>';
  }

  function showPanel(p, cx, cy) {
    panelPet = p;
    var el = ensurePanel();
    el.innerHTML =
      '<div data-profile style="font-size:12px;margin-bottom:12px;line-height:1.5;max-height:45vh;overflow:auto">' + profileHtml(p) + '</div>' +
      '<div style="display:flex;gap:8px">' +
      '<button data-act="like" style="flex:1;height:32px;border-radius:8px;border:1px solid rgba(61,220,151,.4);background:rgba(61,220,151,.08);color:#7cf5c4;font-size:12px;cursor:pointer">❤ <span data-pt="点赞">' + PlayerText.t("点赞") + '</span> <span data-cnt="like">' + (p.like_count || 0) + '</span></button>' +
      '<button data-act="pet" style="flex:1;height:32px;border-radius:8px;border:1px solid rgba(255,209,102,.4);background:rgba(255,209,102,.08);color:#ffd166;font-size:12px;cursor:pointer">✋ <span data-pt="抚摸">' + PlayerText.t("抚摸") + '</span> <span data-cnt="pet">' + (p.pet_count || 0) + '</span></button>' +
      '</div>';
    el.style.display = 'block';
    panelX = cx;
    panelY = cy;
    positionPanel();

    el.querySelector('[data-act="like"]').onclick = function () { interact(p, 'like', el); };
    el.querySelector('[data-act="pet"]').onclick = function () { interact(p, 'pet', el); };
  }

  // 玩家到宠物的水平距离（XZ 平面，与贴地/楼层无关）
  function petDistance(p) {
    if (!window.player || !window.player.position) return Infinity;
    var dx = p.rt.x - window.player.position.x, dz = p.rt.z - window.player.position.z;
    return Math.hypot(dx, dz);
  }

  var _tooFarAt = 0;
  function hintTooFar() {
    var now = performance.now();
    if (now - _tooFarAt < 1500) return; // 轻提示节流，别连点刷屏
    _tooFarAt = now;
    if (window.UI && window.UI.showNotification) window.UI.showNotification('🐾 ' + PlayerText.t("走近一点"), PlayerText.t("离得太远啦，靠近些再摸摸它"), 2000);
  }

  function hidePanel() { if (panel) panel.style.display = 'none'; panelPet = null; }

  async function interact(p, type, el) {
    if (!isLoggedIn()) {
      if (window.UI && window.UI.showNotification) window.UI.showNotification('🔒 ' + PlayerText.t("需要登录"), PlayerText.t("登录后才能点赞/抚摸宠物"), 3000);
      else alert(PlayerText.t("登录后才能点赞/抚摸宠物"));
      return;
    }
    const target = el.querySelector('[data-act="pet"]');
    try {
      var res = await fetch('/api/pets/' + p.id + '/interact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + localStorage.getItem('token') },
        body: JSON.stringify({ type: type })
      });
      var d = await res.json();
      if (d && d.success) {
        p.like_count = d.like_count;
        p.pet_count = d.pet_count;
        if (panelPet !== p) return;
        if (type === 'pet' && d.counted === true && target === el.querySelector('[data-act="pet"]')) {
          window.PetAudio?.respond(p, petDistance(p), CLICK_DIST);
        }
        var le = el.querySelector('[data-cnt="like"]'); if (le) le.textContent = p.like_count;
        var pe = el.querySelector('[data-cnt="pet"]'); if (pe) pe.textContent = p.pet_count;
        return;
      }
      if (panelPet !== p) return;
      if (res.status === 401 || res.status === 403) {
        window.UI?.showNotification?.('🔒 ' + PlayerText.t('需要登录'), PlayerText.t('登录后才能点赞/抚摸宠物'), 3000);
        return;
      }
    } catch (e) {}
    if (panelPet === p) {
      window.UI?.showNotification?.('🐾 ' + PlayerText.t(type === 'like' ? '点赞' : '抚摸'), PlayerText.t('互动失败'), 2500);
    }
  }

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  // ==================== 主循环 ====================
  function loop() {
    requestAnimationFrame(loop);
    if (!started || !world) return;
    var dt = Math.min(clock.getDelta(), 0.1);
    update(dt);
    advanceWarm();
    // 定期重拉
    if (performance.now() - lastRefresh > REFRESH_MS) {
      lastRefresh = performance.now();
      fetchPets();
    }
  }

  // ==================== 启动 ====================
  function tryStart() {
    if (started) return;
    if (!window.gameWorld || !window.gameWorld.scene) return;
    world = window.gameWorld;
    rootGroup = new THREE.Group();
    rootGroup.name = 'world-pets';
    world.scene.add(rootGroup);
    clock = new THREE.Clock();
    raycaster = new THREE.Raycaster();
    started = true;
    initClick();
    fetchPets();
    lastRefresh = performance.now();
    log('已接管主世界宠物渲染');
    loop();
  }

  window.WorldPets = {
    positionOf: positionOf,
    onBehaviorChange: onBehaviorChange,
    onVisitChange: onVisitChange,
    onWorldState: onWorldState,
    refresh: fetchPets,
    // 只读诊断：P0 性能与规模化指标
    // 只读诊断：查看 roam 阶段半径/中心与各宠物实际坐标分布
    _diagRoam: function () {
      var c = roamCenter(), R = roamRadius();
      return {
        phaseType: phaseType(),
        phaseKey: (behavior && behavior.phaseKey) || null,
        roamRadius: R,
        roamCenter: c,
        pets: pets.map(function (p) {
          var dx = p.rt.x - c.x, dz = p.rt.z - c.z;
          return { name: p.name, x: Number(p.rt.x.toFixed(2)), z: Number(p.rt.z.toFixed(2)), dist: Number(Math.hypot(dx, dz).toFixed(2)) };
        })
      };
    },
    // 只读诊断：点击距离门槛与当前玩家到各宠物距离
    _diagClick: function () {
      return {
        clickDist: CLICK_DIST,
        petDistances: pets.map(function (p) { return { name: p.name, dist: Number(petDistance(p).toFixed(2)) }; })
      };
    },
    // 只读诊断：查看聚集阶段核心圈/外围数量与分布
    _diagGather: function () {
      var g = gatherPoint(), R = gatherRadius(), maxN = gatherMax();
      var core = 0, outer = 0;
      var list = pets.map(function (p) {
        var track = motionPlan && motionPlan.tracks.get(p.id);
        var spot = track ? track.home : p.rt;
        var d = Math.hypot(spot.x - g.x, spot.z - g.z);
        var isCore = !!track && track.core === true;
        if (isCore) core++; else outer++;
        return { name: p.name, core: isCore, dist: Number(d.toFixed(2)) };
      });
      return { phaseType: phaseType(), gatherCenter: g, gatherRadius: R, gatherMax: maxN, core: core, outer: outer, pets: list };
    },
    // 只读诊断：模型态宠物的动画态与当前 clip（idle/variant/walk/run）
    _diagAnim: function () {
      return pets.filter(function (p) { return p.rt.mode === 'model'; }).map(function (p) {
        var rt = p.rt;
        return {
          name: p.name,
          speed: Number((rt.speed || 0).toFixed(2)),
          animState: rt.animState || null,
          curClip: rt.curClip ? rt.curClip.name : null,
          idleClip: rt.idleClip ? rt.idleClip.name : null,
          walkClip: rt.walkClip ? rt.walkClip.name : null,
          runClip: rt.runClip ? rt.runClip.name : null,
          extras: (rt.extraClips || []).map(function (c) { return c.name; }),
          timeScale: rt.curAction ? Number(rt.curAction.timeScale.toFixed(2)) : null
        };
      });
    },
    _diagPerf: function () {
      var rendered = 0, photo = 0, model = 0;
      pets.forEach(function (p) {
        if (p.rt.group) { rendered++; if (p.rt.mode === 'photo') photo++; else model++; }
      });
      return {
        pets: pets.length,
        rendered: rendered,
        photo: photo,
        model: model,
        warm: { pending: warmJobs.size, ...warmStats },
        maxRender: MAX_RENDER,
        texCache: texOrder.length,
        texCacheMax: TEX_CACHE_MAX,
        texQueue: texQueue.length,
        texLoading: texLoading,
        texConcurrency: TEX_CONCURRENCY,
        groundQueries: groundQueryCount
      };
    },
    // 只读诊断：查看各宠物立牌的原始宽高比与实际平面宽高（验证不再强行正方形）
    _diagAspects: function () {
      return pets.map(function (p) {
        var rt = p.rt, params = (rt.mesh && rt.mesh.geometry && rt.mesh.geometry.parameters) || {};
        return {
          name: p.name, mode: rt.mode,
          aspect: (p.photos || [])[0] ? ((p.photos || [])[0].aspect || null) : null,
          w: params.width || null, h: params.height || null,
          meshOffsetY: rt.mesh ? rt.mesh.position.y : null
        };
      });
    },
    // 只读诊断：查看照片态底边相对地面高度（应 >= 0，即不被地面覆盖）
    _diagPhoto: function () {
      return pets.map(function (p) {
        var rt = p.rt;
        var gy = (world && world.getGroundHeight) ? world.getGroundHeight({ x: rt.x, y: rt.y + 2, z: rt.z }) : null;
        if (gy == null) gy = (p.pos_y != null && Number.isFinite(Number(p.pos_y))) ? Number(p.pos_y) : 0;
        var meshY = rt.mesh ? rt.mesh.position.y : 0;
        var halfH = (rt.mode === 'photo' && rt.mesh && rt.mesh.geometry && rt.mesh.geometry.parameters) ? (rt.mesh.geometry.parameters.height / 2) : 0;
        return {
          name: p.name, mode: rt.mode, groundY: gy, groupY: rt.group ? rt.group.position.y : null,
          meshOffsetY: meshY, bottomAboveGround: rt.mode === 'photo' ? (meshY - halfH) : null
        };
      });
    }
  };

  var waitTimer = setInterval(function () {
    tryStart();
    if (started) clearInterval(waitTimer);
  }, 1000);
})();

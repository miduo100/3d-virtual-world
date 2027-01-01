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
 *     一只宠物从头到尾同一个实体，位置连续累积，切阶段只重算目标、绝不 setPosition
 *   - 点击：canvas capture 阶段 Raycaster（先于 world.js 的 bubble 监听）→ 弹面板（名字+寄语+点赞+抚摸）
 */
(function () {
  'use strict';
  const PlayerText = window.PlayerText || {
    t: key => key, bind: (el, key) => { el.textContent = key; }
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
  var lastRoamKey = null;         // 记录上次已撒开的 roam 阶段 key，避免每 20s 轮询重复重铺
  var lastGatherKey = null;       // 记录上次已分配的 gather 容量 key，避免每 20s 轮询重排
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

  function hashStr(s) {
    var h = 0;
    for (var i = 0; i < s.length; i++) { h = (h * 31 + s.charCodeAt(i)) | 0; }
    return Math.abs(h);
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
      var res = await fetch('/api/pets/world', { cache: lastEtag ? 'no-cache' : 'no-store', headers: headers });
      if (request !== refreshId || res.status === 304) return;
      var data = await res.json();
      // 手动刷新和定期轮询可重叠。旧列表不得把已移除的宠物重新排入下载和预热。
      if (request === refreshId && data && data.success) {
        // 拉取期间收到的离场只过滤本次响应，不丢掉同时到达的其他宠物。
        var list = data.pets || [];
        var visible = removed.size ? list.filter(function (p) { return !removed.has(p.id); }) : list;
        lastEtag = visible.length === list.length ? res.headers.get('ETag') || '' : '';
        applyServer(visible, data.behavior || null);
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

  // 首次连上或重连时可能漏过离场广播。只校准包含外来宠物或尚未返回的快照。
  function onWorldState() {
    if (!started || visitRefresh !== null) return;
    if (pendingRemovals || pets.some(function (p) { return p.visiting; })) fetchPets();
  }

  function onVisitChange(payload) {
    if (!payload) return;
    if (Array.isArray(payload.removed) && payload.removed.length) {
      var ids = new Set(payload.removed);
      if (pendingRemovals) ids.forEach(function (id) { pendingRemovals.add(id); });
      // 本地删过的列表不再对应旧 ETag，重连后即使名单恢复原样也要能重新加载。
      if (removePets(function (p) { return ids.has(p.id); })) lastEtag = '';
    }
    // 只有主人收到新增通知；合并重连、重复登记和即将触发的轮询。
    if (payload.added && started && visitRefresh === null) visitRefresh = setTimeout(fetchPets, 120);
  }

  function applyServer(serverPets, serverBehavior) {
    if (serverBehavior) setBehavior(serverBehavior);
    // 同步宠物：新来的建档，已存在保留连续坐标（不 reset），消失的移除
    var known = {};
    serverPets.forEach(function (p) {
      known[p.id] = p;
      var existing = pets.find(function (x) { return x.id === p.id; });
      if (!existing) {
        p.rt = newRuntime(p);
        pets.push(p);
      } else {
        // 更新展示字段（名字/寄语/照片/模型/计数可能变），保留连续坐标
        existing.name = p.name;
        existing.message = p.message;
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
          ensureMesh(existing);
        }
      }
    });
    removePets(function (p) { return !known[p.id]; });
    // 轮询路径：若已进入 roam 阶段（含半径/中心改动），在宠物列表同步后撒开并重算目标
    if (behavior && behavior.phaseType === 'roam') spreadRoam();
    recomputeAllTargets();
  }

  function newRuntime(p) {
    var x = Number(p.pos_x) || 0, z = Number(p.pos_z) || 0;
    return {
      x: x, z: z,
      y: 0,
      homeX: x, homeZ: z,
      mode: p.model_url ? 'model' : 'photo',
      target: null,
      speed: 0.5,
      idleUntil: 0,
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
      stopVariant: null,        // 本次停顿抽中的变体 clip（walk() 到点时决定，起身清空）
      lastVariant: null,        // 上次抽过的变体（避免连续重复同一支）
      holdPose: false,          // 当前是否「播一次定格」型姿势（Lie down 等）
      animState: 'idle',  // 当前播放态：idle | variant | walk | run
      photoIdx: -1,     // 当前贴的照片索引，-1=尚未决定（避免每帧重复 load）
      photoAt: 0,
      groundAt: 0,      // 上次贴地重算时间戳
      groundX: null, groundZ: null, // 上次贴地时的坐标，用于判断是否移动够远
      groupKey: null,   // groups 阶段的队 key
      teamCenter: null
    };
  }

  // ==================== 行为阶段 ====================
  function setBehavior(payload) {
    var prev = behavior || {};
    behavior = {
      phaseKey: payload.phaseKey,
      phaseType: payload.phaseType,
      name: payload.name,
      gather: payload.gather || null,
      roamRadius: payload.roamRadius !== undefined ? payload.roamRadius : prev.roamRadius,
      roamCenter: payload.roamCenter || prev.roamCenter || null,
      gatherMax: payload.gatherMax !== undefined ? payload.gatherMax : prev.gatherMax,
      gatherRadius: payload.gatherRadius !== undefined ? payload.gatherRadius : prev.gatherRadius
    };
  }

  function onBehaviorChange(payload) {
    if (!payload) return;
    setBehavior(payload);
    if (behavior.phaseType === 'roam') spreadRoam();
    recomputeAllTargets();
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
  // 进入 roam 阶段：把每只宠物坐标一次性均匀撒到圆内（面积均匀 sqrt(r)），
  // 只改逻辑坐标 + 释放旧 mesh（远处本就不渲染，玩家几乎无瞬移感），home 也跟着挪过去
  function spreadRoam() {
    var center = roamCenter(), R = roamRadius();
    // key 含 radius/center：后台改半径或中心时也能立即重新铺开
    var key = [((behavior && behavior.phaseKey) || 'roam'), R, center.x, center.z].join('|');
    if (lastRoamKey === key) return;
    lastRoamKey = key;
    pets.forEach(function (p) {
      var a = Math.random() * Math.PI * 2;
      var r = Math.sqrt(Math.random()) * R; // 面积均匀，避免全挤圆心
      var x = center.x + Math.cos(a) * r;
      var z = center.z + Math.sin(a) * r;
      var rt = p.rt;
      rt.x = x; rt.z = z;
      rt.homeX = x; rt.homeZ = z;
      rt.target = null;
      rt.groundX = null; rt.groundZ = null;
      releaseMesh(p); // 坐标瞬移，旧 mesh 位置作废，下一帧按新距离重新唤醒
    });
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

  // 聚集容量分配：以聚集点为圆心、gatherRadius 内最多 gatherMax 只（核心圈，面积均匀撒开），
  // 超出的标记 gatherCore=false，目标放到聚集点之外的外围带，避免 60m 可见范围内堆成一坨
  function assignGather() {
    var g = gatherPoint(), R = gatherRadius(), maxN = gatherMax();
    var key = [((behavior && behavior.phaseKey) || 'gather'), g.x, g.z, R, maxN, pets.length].join('|');
    if (lastGatherKey === key) return;
    lastGatherKey = key;
    // 稳定排序：按 petId，保证每次进聚集是同一批宠物进核心圈，不抖动
    var sorted = pets.slice().sort(function (a, b) { return String(a.id) < String(b.id) ? -1 : (String(a.id) > String(b.id) ? 1 : 0); });
    sorted.forEach(function (p, idx) {
      var rt = p.rt;
      if (idx < maxN) {
        var a = Math.random() * Math.PI * 2;
        var r = Math.sqrt(Math.random()) * R; // 面积均匀，避免全挤圆心
        rt.gatherSpot = { x: g.x + Math.cos(a) * r, z: g.z + Math.sin(a) * r };
        rt.gatherCore = true;
      } else {
        // 外围带：聚集点外 R+10 ~ R+70 之间，仍在 roamRadius 内
        var ao = Math.random() * Math.PI * 2;
        var ro = (R + 10) + Math.random() * 60;
        rt.gatherSpot = { x: g.x + Math.cos(ao) * ro, z: g.z + Math.sin(ao) * ro };
        rt.gatherCore = false;
      }
      rt.target = null;
    });
  }

  function recomputeAllTargets() {
    var t = phaseType();
    if (t === 'groups') computeGroups();
    if (t === 'gather') assignGather();
    pets.forEach(function (p) {
      p.rt.target = computeTarget(p, t);
    });
  }

  // groups 阶段：按 petId 哈希分队（每阶段 seed 用当前阶段 key，成员会变）
  function computeGroups() {
    var seed = (behavior && behavior.phaseKey) || 'groups';
    var byTeam = {};
    pets.forEach(function (p) {
      var k = 't' + (hashStr(p.id + '|' + seed) % Math.max(1, Math.ceil(pets.length / 3)));
      if (!byTeam[k]) byTeam[k] = [];
      byTeam[k].push(p);
      p.rt.groupKey = k;
    });
    for (var k in byTeam) {
      var members = byTeam[k];
      var cx = 0, cz = 0;
      members.forEach(function (m) { cx += m.rt.x; cz += m.rt.z; });
      cx /= members.length; cz /= members.length;
      members.forEach(function (m) {
        // 队目标 = 队员当前位置附近点（所以是"走到一起"，不是一起瞬移）
        m.rt.teamCenter = { x: cx + (Math.random() - 0.5) * 8, z: cz + (Math.random() - 0.5) * 8 };
      });
    }
  }

  function computeTarget(p, t) {
    if (t === 'free') {
      var a = Math.random() * Math.PI * 2, r = 10 + Math.random() * 10;
      return { x: p.rt.homeX + Math.cos(a) * r, z: p.rt.homeZ + Math.sin(a) * r };
    }
    if (t === 'groups') {
      var tc = p.rt.teamCenter || { x: p.rt.x, z: p.rt.z };
      var off = 0.6 + Math.random() * 1.4;
      var b = Math.random() * Math.PI * 2;
      return { x: tc.x + Math.cos(b) * off, z: tc.z + Math.sin(b) * off };
    }
    if (t === 'gather') {
      // 已由 assignGather 按容量分层分配固定落点，之后围绕该落点小范围慢逛
      var spot = p.rt.gatherSpot || gatherPoint();
      var ga = Math.random() * Math.PI * 2, gr = 1 + Math.random() * 2;
      return { x: spot.x + Math.cos(ga) * gr, z: spot.z + Math.sin(ga) * gr };
    }
    if (t === 'roam') {
      // 已由 spreadRoam 撒到圆内，之后围绕新落点小范围慢逛
      var ra = Math.random() * Math.PI * 2, rr = 8 + Math.random() * 12;
      return { x: p.rt.homeX + Math.cos(ra) * rr, z: p.rt.homeZ + Math.sin(ra) * rr };
    }
    return { x: p.rt.x, z: p.rt.z };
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
    var idx = Math.floor((Date.now() / PHOTO_ROTATE_MS)) % n;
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
      rt.stopVariant = null; rt.lastVariant = null; rt.holdPose = false;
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
  var VARIANT_CHANCE = 0.6;   // 每次停下抽随机变体的概率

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
      rt.stopVariant = null;
      if (rt.runClip && rt.speed >= RUN_SPEED_MIN) { clip = rt.runClip; state = 'run'; }
      else if (rt.walkClip) { clip = rt.walkClip; state = 'walk'; }
      else if (rt.runClip) { clip = rt.runClip; state = 'run'; }
    } else if (rt.stopVariant) {
      clip = rt.stopVariant; state = 'variant';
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
      rt.stopVariant = null; rt.lastVariant = null; rt.holdPose = false;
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

    // 阶段切换（每 500ms 检查一次，走几步就换目标，连续不瞬移）
    if (behavior && Date.now() - (behavior._checkedAt || 0) > 500) {
      behavior._checkedAt = Date.now();
    }

    // 距离排序：近的优先渲染（同屏 ≤60）
    var near = [], far = [];
    pets.forEach(function (p) {
      var rt = p.rt;
      var dx = rt.x - px, dz = rt.z - pz;
      var d2 = dx * dx + dz * dz;
      if (d2 < WAKE_DIST * WAKE_DIST) near.push(p);
      else far.push(p);
    });
    near.sort(function (a, b) {
      var da = (a.rt.x - px) * (a.rt.x - px) + (a.rt.z - pz) * (a.rt.z - pz);
      var db = (b.rt.x - px) * (b.rt.x - px) + (b.rt.z - pz) * (b.rt.z - pz);
      return da - db;
    });

    var renderCount = 0;
    near.forEach(function (p) {
      var rt = p.rt;
      var dx = rt.x - px, dz = rt.z - pz;
      var d = Math.sqrt(dx * dx + dz * dz);
      if (d > SLEEP_DIST) { releaseMesh(p); return; }
      if (renderCount < MAX_RENDER) {
        renderCount++;
        ensureMesh(p);
        walk(p, dt);
        positionMesh(p, now);
        if (rt.mode === 'photo') applyPhotoTexture(p, d);
      } else {
        releaseMesh(p);
      }
    });
    far.forEach(function (p) { releaseMesh(p); });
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

  function walk(p, dt) {
    var rt = p.rt;
    var now = performance.now();
    if (!rt.target) rt.target = computeTarget(p, phaseType());
    var moving = true;
    var dx = rt.target.x - rt.x, dz = rt.target.z - rt.z;
    var dist = Math.sqrt(dx * dx + dz * dz);
    if (dist < 0.3) {
      // 到达 → 先停 2-5s（idle），停完再换新目标。
      // 旧写法到达当帧就直接换目标，idleUntil 到那会儿早已过期 → 停 2-5s 从没生效过（一直滑步）。
      if (!rt.idleUntil) {
        var stopMs = 2000 + Math.random() * 3000; // 普通停 2~5s
        rt.stopVariant = null;
        // 模型宠有额外动作（Lounge / Lie down / Arch…）：每次停下约 60% 概率抽一支来播，抽中就多歇一会儿
        if (rt.mode === 'model' && rt.extraClips && rt.extraClips.length && Math.random() < VARIANT_CHANCE) {
          var pool = rt.extraClips;
          var vi = Math.floor(Math.random() * pool.length);
          if (pool.length > 1 && pool[vi] === rt.lastVariant) vi = (vi + 1) % pool.length;
          rt.stopVariant = pool[vi];
          rt.lastVariant = pool[vi];
          var dur = Number(rt.stopVariant.duration) || 3;
          stopMs = Math.max(5000, Math.min(12000, dur * 1000 + 1500 + Math.random() * 2500));
        }
        rt.idleUntil = now + stopMs;
      }
      if (now < rt.idleUntil) moving = false;
      else { rt.target = computeTarget(p, phaseType()); rt.idleUntil = 0; rt.stopVariant = null; moving = true; }
    }
    if (moving && dist > 0.001) {
      var pt = phaseType();
      var speed = (pt === 'free' || pt === 'roam') ? (0.4 + Math.random() * 0.2) : (0.8 + Math.random() * 0.4);
      rt.speed = speed;
      var step = Math.min(speed * dt, dist);
      rt.x += dx / dist * step;
      rt.z += dz / dist * step;
    } else if (!moving) {
      rt.speed = 0;
    }
    // 邻居 <0.6m 微推防重叠
    pushApart(p, dt);
  }

  function pushApart(p, dt) {
    var rt = p.rt;
    for (var i = 0; i < pets.length; i++) {
      var q = pets[i];
      if (q === p) continue;
      var qrt = q.rt;
      var dx = rt.x - qrt.x, dz = rt.z - qrt.z;
      var d2 = dx * dx + dz * dz;
      if (d2 > 0.000001 && d2 < 0.36) { // 0.6²，先平方剪枝避免绝大多数 sqrt
        var d = Math.sqrt(d2);
        var push = (0.6 - d) * 0.5 * dt;
        rt.x += dx / d * push;
        rt.z += dz / d * push;
      }
    }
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
    // 模型态：面朝移动方向（简化，仅水平）
    if (rt.mode === 'model' && rt.target && rt.speed > 0.01) {
      var ang = Math.atan2(rt.target.x - rt.x, rt.target.z - rt.z);
      rt.group.rotation.y = ang;
    }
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
    panel.style.cssText = 'position:fixed;z-index:99990;min-width:220px;max-width:260px;background:#0f1814;border:1px solid rgba(61,220,151,.35);border-radius:14px;padding:14px 16px;color:#eaf7f0;box-shadow:0 16px 50px rgba(0,0,0,.6);display:none;font-family:inherit';
    document.body.appendChild(panel);
    return panel;
  }

  var panelPet = null; // 当前面板绑定的宠物，用于走远自动收起
  function showPanel(p, cx, cy) {
    panelPet = p;
    var el = ensurePanel();
    var msg = p.message ? esc(p.message) : '<span style="color:#5f776c" data-pt="（未写寄语）">' + PlayerText.t("（未写寄语）") + '</span>';
    el.innerHTML =
      '<div style="font-size:15px;font-weight:700;margin-bottom:6px">' + esc(p.name) + '</div>' +
      '<div style="font-size:12px;color:#8aa79a;margin-bottom:12px;line-height:1.5">' + msg + '</div>' +
      '<div style="display:flex;gap:8px">' +
      '<button data-act="like" style="flex:1;height:32px;border-radius:8px;border:1px solid rgba(61,220,151,.4);background:rgba(61,220,151,.08);color:#7cf5c4;font-size:12px;cursor:pointer">❤ <span data-pt="点赞">' + PlayerText.t("点赞") + '</span> <span data-cnt="like">' + (p.like_count || 0) + '</span></button>' +
      '<button data-act="pet" style="flex:1;height:32px;border-radius:8px;border:1px solid rgba(255,209,102,.4);background:rgba(255,209,102,.08);color:#ffd166;font-size:12px;cursor:pointer">✋ <span data-pt="抚摸">' + PlayerText.t("抚摸") + '</span> <span data-cnt="pet">' + (p.pet_count || 0) + '</span></button>' +
      '</div>';
    el.style.display = 'block';
    // 定位（跟随点击，限制在视口内）
    var w = el.offsetWidth || 240, h = el.offsetHeight || 130;
    var x = Math.min(cx + 12, window.innerWidth - w - 12);
    var y = Math.min(cy - h - 12, window.innerHeight - h - 12);
    el.style.left = Math.max(12, x) + 'px';
    el.style.top = Math.max(12, y) + 'px';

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
      }
    } catch (e) {}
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
    if (Date.now() - lastRefresh > REFRESH_MS) {
      lastRefresh = Date.now();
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
    lastRefresh = Date.now();
    log('已接管主世界宠物渲染');
    loop();
  }

  window.WorldPets = {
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
        var rt = p.rt;
        var spot = rt.gatherSpot || { x: rt.x, z: rt.z };
        var d = Math.hypot(spot.x - g.x, spot.z - g.z);
        var isCore = rt.gatherCore === true;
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

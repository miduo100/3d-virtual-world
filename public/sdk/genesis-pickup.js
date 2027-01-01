/**
 * genesis-pickup.js — 地面奖励点通用组件（作品侧可选引入，v1.0 · 2026-12-23）
 *
 * 契约：docs/创世作品接入规范.md §3.9
 * 依赖：先引入 /sdk/genesis-sdk.js（window.Genesis 可用）；本脚本零后端改动、不碰奖池/券码。
 *
 * 用法（作品初始化、拿到 THREE / scene / camera / 玩家位置后调一次）：
 *   <script src="/sdk/genesis-sdk.js"></script>
 *   <script src="/sdk/genesis-pickup.js"></script>
 *   ...
 *   GenesisPickup.start({
 *     THREE: THREE,                       // 作品自己的 three 命名空间
 *     scene: scene,                       // THREE.Scene
 *     getPlayerPos: () => camera.position,// 第一人称=相机坐标，第三人称=角色坐标
 *     points: {                           // 位置由管理员指定，坐标由作品自查源码确定
 *       'tree-gift': { x: 10, y: 0, z: -5, radius: 2.5, title: '大树下的礼物' }
 *     }
 *   });
 *
 * 负责：发光宝箱标记 + 走近提示 + 点击/按 E 两段式领取（申请 → 确认入包）+ 已领隐藏 + 游客提示。
 * 两段式：第一次按 E/点「领取」向平台申请（外壳弹待领取条），第二次按 E/点「领取」确认入包；
 *         手机端同样点两次，或直接点外壳顶部「领取」按钮。无鼠标 / PointerLock 也能全程键盘完成。
 */
(function (global) {
  'use strict';

  // The trusted shell provides only the locale. Existing point titles remain valid.
  function label(zh, en) {
    return global.Genesis?.context?.locale === 'en-US' ? en : zh;
  }
  function rewardTitle(point) {
    return label(point.titleZh, point.titleEn) || point.title || label('奖励', 'Reward');
  }

  var active = null;

  function stop() {
    if (!active) return;
    try {
      cancelAnimationFrame(active.raf);
      document.removeEventListener('keydown', active.onKey);
      if (active.hintEl && active.hintEl.parentNode) active.hintEl.parentNode.removeChild(active.hintEl);
      Object.keys(active.markers).forEach(function (k) {
        try { active.scene.remove(active.markers[k].group); } catch (e) {}
      });
    } catch (e) {}
    active = null;
  }

  function makeMarker(THREE, pt, opts) {
    // 作品未暴露标准 THREE 命名空间时，可自定义 marker 工厂（返回 { group, gem?, ring? }）
    if (opts && typeof opts.makeMarker === 'function') {
      var custom = opts.makeMarker(THREE, pt);
      if (custom && custom.group) return custom;
    }
    var group = new THREE.Group();
    group.position.set(pt.x, pt.y, pt.z);

    // 悬浮发光八面体（宝箱感，MeshBasicMaterial 不受光照影响，昼夜可见）
    var gem = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.45, 0),
      new THREE.MeshBasicMaterial({ color: 0xffd166, transparent: true, opacity: 0.95 })
    );
    gem.position.y = 1.1;
    group.add(gem);

    // 地面光圈
    var ring = new THREE.Mesh(
      new THREE.RingGeometry(0.55, 0.85, 32),
      new THREE.MeshBasicMaterial({ color: 0xffb703, side: THREE.DoubleSide, transparent: true, opacity: 0.7 })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.05;
    group.add(ring);

    return { group: group, gem: gem, ring: ring };
  }

  function start(opts) {
    stop();
    opts = opts || {};
    var THREE = opts.THREE;
    var scene = opts.scene;
    var getPlayerPos = opts.getPlayerPos;
    var points = opts.points || {};
    var keys = Object.keys(points);

    if (!THREE || !scene || typeof getPlayerPos !== 'function' || !keys.length) {
      console.warn('[GenesisPickup] start 需要 THREE / scene / getPlayerPos / points');
      return null;
    }
    // 作品单独打开（无平台外壳）时不启动，避免报错
    if (global.Genesis && global.Genesis.standalone === true) return null;

    var markers = {};
    keys.forEach(function (ruleKey) {
      var pt = points[ruleKey];
      if (!pt || !Number.isFinite(Number(pt.x)) || !Number.isFinite(Number(pt.z))) return;
      var cfg = {
        x: Number(pt.x), y: Number(pt.y) || 0, z: Number(pt.z),
        radius: Number(pt.radius) > 0 ? Number(pt.radius) : 2.5,
        title: pt.title, titleZh: pt.titleZh, titleEn: pt.titleEn
      };
      var m = makeMarker(THREE, cfg, opts);
      scene.add(m.group);
      markers[ruleKey] = { cfg: cfg, group: m.group, gem: m.gem, ring: m.ring, hidden: false, busyUntil: 0, pending: false, requesting: false };
    });

    // 底部提示条（纯 textContent，防 XSS）
    var hintEl = document.createElement('div');
    hintEl.style.cssText = 'position:fixed;left:50%;bottom:26px;transform:translateX(-50%);z-index:9999;' +
      'display:none;align-items:center;gap:10px;padding:8px 14px;border-radius:8px;' +
      'background:rgba(20,24,34,.92);border:1px solid rgba(255,209,102,.65);color:#ffe6a3;' +
      'font:14px/1.5 system-ui,sans-serif;white-space:nowrap';
    var hintText = document.createElement('span');
    var claimBtn = document.createElement('button');
    claimBtn.type = 'button';
    claimBtn.textContent = label('领取', 'Claim');
    claimBtn.style.cssText = 'padding:4px 12px;border:0;border-radius:6px;background:#ffb703;color:#1a1a1a;font:600 13px system-ui;cursor:pointer';
    hintEl.appendChild(hintText);
    hintEl.appendChild(claimBtn);
    (document.body || document.documentElement).appendChild(hintEl);

    var state = {
      THREE: THREE, scene: scene, getPlayerPos: getPlayerPos,
      markers: markers, hintEl: hintEl, hintText: hintText,
      nearKey: null, raf: 0, onKey: null
    };
    active = state;

    // 启动时读 init 回包带下的已领 ruleKey，直接隐藏对应宝箱（刷新后不再重复显示、不再撞 409）
    var claimed = (global.Genesis && global.Genesis.context && global.Genesis.context.claimedRewardKeys) || [];
    claimed.forEach(function (k) { if (markers[k]) hideMarkerNow(k); });

    function hideMarkerNow(ruleKey) {
      var m = markers[ruleKey];
      if (!m) return;
      m.hidden = true;
      m.group.visible = false;
      if (state.nearKey === ruleKey) { state.nearKey = null; hintEl.style.display = 'none'; }
    }

    // 两段式交互：第一次申请（建 pending），第二次确认入包（认领券写背包）
    async function interact(ruleKey) {
      var m = markers[ruleKey];
      if (!m || m.hidden) return;
      var now = Date.now();
      if (now < m.busyUntil) return;
      if (!global.Genesis || !global.Genesis.reward) return;
      if (m.requesting) return; // 申请进行中，忽略重复按键
      var first = !m.pending;
      m.busyUntil = now + 600;  // 冷却：防连发；600ms 后允许第二次按键确认入包
      try {
        if (first) {
          // 第一段：向平台申请，外壳页弹「🎁 待领取 [领取]」
          m.requesting = true;
          var r = await global.Genesis.reward.request(ruleKey);
          m.requesting = false;
          if (r && r.code === 'ALREADY_CLAIMED') {
            hideMarkerNow(ruleKey);
            hintText.textContent = label('已领取过', 'Already claimed');
            setTimeout(function () { if (state.nearKey === null) hintEl.style.display = 'none'; }, 1500);
          } else {
            m.pending = true;   // 申请确认成功才置位，避免 request 未返回时提前走 claim
            hintText.textContent = '🎁 ' + rewardTitle(m.cfg) + label(' · 再按 E / 点「领取」入包', ' · Press E again or tap Confirm');
          }
        } else {
          // 第二段：确认入包（等价点击外壳页的「领取」按钮，无鼠标 / PointerLock 也能完成）
          if (!global.Genesis.reward.claim) {
            hintText.textContent = label('请点页面顶部的「领取」', 'Tap Claim at the top of the page.');
            return;
          }
          await global.Genesis.reward.claim(ruleKey);
          hideMarkerNow(ruleKey);       // 已入包 → 对该玩家隐藏，别人仍可见
          hintText.textContent = label('🎉 已领取，放入背包', '🎉 Added to your inventory');
          setTimeout(function () { if (state.nearKey === null) hintEl.style.display = 'none'; }, 1800);
        }
      } catch (e) {
        m.requesting = false;
        var code = e && e.code;
        if (code === 'ALREADY_CLAIMED') hideMarkerNow(ruleKey);
        else if (code === 'AUTH_REQUIRED') {
          hintText.textContent = label('请登录后领取', 'Sign in to claim.');
          setTimeout(function () { if (state.nearKey === null) hintEl.style.display = 'none'; }, 2500);
        } else if (code === 'NO_PENDING') {
          // 待领取已过期或被「稍后」：回到未申请态，允许重新申请
          m.pending = false;
          hintText.textContent = label('请点页面顶部的「领取」', 'Tap Claim at the top of the page.');
        }
        // 其余错误（停用/池空/限流等）静默吞掉，不阻断作品流程
      }
    }

    claimBtn.addEventListener('click', function () { if (state.nearKey) interact(state.nearKey); });
    state.onKey = function (ev) {
      if (ev.repeat) return;
      if ((ev.key === 'e' || ev.key === 'E' || ev.key === 'f' || ev.key === 'F') && state.nearKey) {
        interact(state.nearKey);
      }
    };
    document.addEventListener('keydown', state.onKey);

    function tick(t) {
      if (active !== state) return;
      var p = getPlayerPos();
      var near = null, nearDist = Infinity;
      keys.forEach(function (ruleKey) {
        var m = markers[ruleKey];
        if (!m || m.hidden) return;
        // 浮动 + 旋转动画
        m.gem.rotation.y = t * 0.0012;
        m.gem.position.y = 1.1 + Math.sin(t * 0.003) * 0.14;
        if (!p) return;
        // 水平距离（地面某点，避免地形高度差导致踩不中）
        var d = Math.hypot((p.x != null ? p.x : 0) - m.cfg.x, (p.z != null ? p.z : 0) - m.cfg.z);
        if (d <= m.cfg.radius && d < nearDist) { near = ruleKey; nearDist = d; }
      });
      state.nearKey = near;
      if (near) {
        hintText.textContent = markers[near].pending
          ? '🎁 ' + rewardTitle(markers[near].cfg) + label(' · 再按 E / 点「领取」入包', ' · Press E again or tap Confirm')
          : '🎁 ' + rewardTitle(markers[near].cfg) + label(' · 按 E / 点「领取」', ' · Press E or tap Claim');
        claimBtn.textContent = markers[near].pending ? label('领取入包', 'Confirm') : label('领取', 'Claim');
        hintEl.style.display = 'flex';
      } else {
        hintEl.style.display = 'none';
      }
      state.raf = requestAnimationFrame(tick);
    }
    state.raf = requestAnimationFrame(tick);

    return {
      stop: stop,
      hide: hideMarkerNow,
      interact: interact,
      points: points
    };
  }

  // 作品侧便捷入口：等外壳鉴权就绪后再启动，兼容 standalone（内部自动跳过）
  function waitAndStart(opts) {
    try {
      if (!global.Genesis || !global.Genesis.ready) return;
      global.Genesis.ready.then(function () { start(opts); }).catch(function () {});
    } catch (e) { console.warn('[pickup]', e); }
  }

  global.GenesisPickup = { start: start, stop: stop, waitAndStart: waitAndStart };
})(typeof window !== 'undefined' ? window : globalThis);

/**
 * 济宁米多信息科技有限公司 版权所有 · 888@miduo100.com / 15660440944
 *
 * worldPickups.js — 主世界定时发放拾取物（2026-12-23）
 * ------------------------------------------------------------------
 * 与 world.js / worldInteractions.js 解耦的旁路模块：
 *   1) 每 4 秒拉 GET /api/world-pickups，按 id 增量渲染发光拾取物（光柱 + 旋转晶体 + 地面光环 + 名称标签）
 *   2) 玩家走近 2.5m 自动触发 POST /api/world-pickups/:id/pick（带玩家 JWT，服务端校验距离/限领/库存）
 *   3) 成功 → 提示「获得奖励」+ 刷新已打开的背包；失败按错误码处理（410 移除、409/503 本次不再重试）
 * 游客：能看见拾取物，靠近提示登录。
 * 诊断：window.WorldPickups._diag()
 */
(function () {
  'use strict';
  const PlayerText = window.PlayerText || {
    t: key => key, content: (_, text) => text, message: value => value
  };
  if (window.WorldPickups) return;

  const POLL_MS = 4000;
  const PICK_RADIUS = 2.5;     // 客户端触发半径（服务端容差 4.5m）
  const RETRY_MS = 3000;       // 网络失败后的重试间隔
  const BLOCK_MS = 60000;      // 达上限/池空后同一拾取物的静默时长

  const state = {
    started: false,
    pickups: new Map(),        // id -> { data, group, core, ring, beam, label, phase, labelText }
    blocked: new Map(),        // id -> until timestamp
    busy: false,
    lastPollAt: 0,
    pollTimer: null,
    rafOn: false,
    guestHinted: new Set(),
    lastErr: null,
    pickedCount: 0,
  };

  function token() { try { return localStorage.getItem('token') || ''; } catch (e) { return ''; } }

  function toast(title, msg, ms) {
    try {
      if (window.UI && typeof window.UI.showNotification === 'function') {
        window.UI.showNotification(title, msg, ms || 4200);
        return;
      }
    } catch (e) { /* 忽略 */ }
    let el = document.getElementById('wp-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'wp-toast';
      el.style.cssText = 'position:fixed;left:50%;top:14%;transform:translateX(-50%);z-index:889;'
        + 'background:rgba(20,40,30,.95);color:#d8ffe8;padding:10px 16px;border-radius:10px;'
        + 'border:1px solid rgba(120,255,180,.4);display:none;max-width:70vw;font-size:13px;';
      document.body.appendChild(el);
    }
    el.innerHTML = '<b>' + escapeHtml(title) + '</b> ' + escapeHtml(msg);
    el.style.display = 'block';
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.style.display = 'none'; }, ms || 4200);
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  /** 地面高度：优先用游戏世界的地形/模型贴地查询，失败退回 0 */
  function groundY(x, z) {
    try {
      const gw = window.gameWorld;
      if (gw && typeof gw.getGroundHeight === 'function') {
        const py = window.player && window.player.position ? window.player.position.y : 10;
        const gy = gw.getGroundHeight({ x, y: py + 2, z });
        if (typeof gy === 'number' && isFinite(gy)) return gy;
      }
    } catch (e) { /* 忽略 */ }
    return 0;
  }

  function makeLabelSprite(text) {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 512; canvas.height = 128;
      const ctx = canvas.getContext('2d');
      const label = String(PlayerText.content('reward', text) || PlayerText.t('奖励')).slice(0, 80);
      ctx.font = 'bold 44px "Microsoft YaHei", sans-serif';
      const tw = Math.min(470, ctx.measureText(label).width + 64);
      const x0 = (512 - tw) / 2;
      ctx.fillStyle = 'rgba(12,20,32,0.72)';
      roundRect(ctx, x0, 26, tw, 76, 20);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,217,127,0.85)';
      ctx.lineWidth = 3;
      roundRect(ctx, x0, 26, tw, 76, 20);
      ctx.stroke();
      ctx.fillStyle = '#ffe9a8';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, 256, 66, 430);
      const tex = new THREE.CanvasTexture(canvas);
      tex.minFilter = THREE.LinearFilter;
      const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false });
      const sp = new THREE.Sprite(mat);
      sp.scale.set(2.3, 0.58, 1);
      sp.position.y = 2.75;
      return sp;
    } catch (e) { return null; }
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function buildMesh(p) {
    const gw = window.gameWorld;
    if (!gw || !gw.scene || typeof THREE === 'undefined') return null;
    const x = Number(p.position && p.position.x) || 0;
    const z = Number(p.position && p.position.z) || 0;
    const rawY = p.position ? p.position.y : null;
    const hasFixedY = rawY !== null && rawY !== undefined && rawY !== '' && Number.isFinite(Number(rawY));
    const y = hasFixedY ? Number(rawY) : groundY(x, z);

    const group = new THREE.Group();
    group.position.set(x, y, z);

    const beamMat = new THREE.MeshBasicMaterial({
      color: 0xffd97f, transparent: true, opacity: 0.28, side: THREE.DoubleSide, depthWrite: false,
    });
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.34, 3.2, 10, 1, true), beamMat);
    beam.position.y = 1.6;
    group.add(beam);

    const coreMat = new THREE.MeshBasicMaterial({ color: 0xffe9a8 });
    const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.34, 0), coreMat);
    core.position.y = 1.0;
    group.add(core);

    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xffd97f, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false,
    });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.72, 0.92, 28), ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.06;
    group.add(ring);

    const label = makeLabelSprite(p.rewardName);
    if (label) group.add(label);

    gw.scene.add(group);
    return { group, core, ring, beam, label, labelText: p.rewardName || '' };
  }

  function disposeMesh(entry) {
    try {
      const gw = window.gameWorld;
      if (gw && gw.scene && entry.group) gw.scene.remove(entry.group);
      entry.group.traverse((o) => {
        if (o.geometry && typeof o.geometry.dispose === 'function') o.geometry.dispose();
        if (o.material) {
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          mats.forEach(m => {
            if (m.map && typeof m.map.dispose === 'function') m.map.dispose();
            if (typeof m.dispose === 'function') m.dispose();
          });
        }
      });
    } catch (e) { /* 忽略 */ }
  }

  function syncPickups(list) {
    const seen = new Set();
    (list || []).forEach((p) => {
      if (!p || !p.id) return;
      seen.add(p.id);
      const cur = state.pickups.get(p.id);
      if (cur) {
        cur.data = p;
        if ((p.rewardName || '') !== cur.labelText && cur.label) {
          // 名称变化（池切了/换码）→ 重建标签
          cur.group.remove(cur.label);
          cur.label.material.map && cur.label.material.map.dispose && cur.label.material.map.dispose();
          cur.label.material.dispose && cur.label.material.dispose();
          cur.labelText = p.rewardName || '';
          cur.label = makeLabelSprite(cur.labelText);
          if (cur.label) cur.group.add(cur.label);
        }
        return;
      }
      const built = buildMesh(p);
      if (!built) return;
      state.pickups.set(p.id, Object.assign({ data: p, phase: Math.random() * Math.PI * 2 }, built));
    });
    // 移除已不在列表中的
    Array.from(state.pickups.keys()).forEach((id) => {
      if (!seen.has(id)) {
        disposeMesh(state.pickups.get(id));
        state.pickups.delete(id);
      }
    });
    // 清理过期 block 记录
    const now = Date.now();
    Array.from(state.blocked.keys()).forEach((id) => { if (state.blocked.get(id) <= now) state.blocked.delete(id); });
  }

  async function poll() {
    try {
      const r = await fetch('/api/world-pickups', { headers: { 'Accept': 'application/json' } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const data = await r.json();
      syncPickups(data.pickups || []);
      state.lastPollAt = Date.now();
      state.lastErr = null;
    } catch (e) {
      state.lastErr = e && e.message;
    } finally {
      state.pollTimer = setTimeout(poll, POLL_MS);
    }
  }

  function removePickup(id) {
    const cur = state.pickups.get(id);
    if (cur) {
      disposeMesh(cur);
      state.pickups.delete(id);
    }
  }

  async function doPick(entry) {
    if (state.busy) return;
    const p = (entry && entry.data) ? entry.data : entry;
    if (!p || !p.id) return;
    const id = p.id;
    const t = token();
    if (!t) {
      if (!state.guestHinted.has(id)) {
        state.guestHinted.add(id);
        toast('🔒 ' + PlayerText.t("提示"), PlayerText.t("登录后可以拾取奖励"), 3200);
      }
      return;
    }
    state.busy = true;
    const pos = window.player && window.player.position
      ? { x: window.player.position.x, y: window.player.position.y, z: window.player.position.z }
      : null;
    try {
      const r = await fetch('/api/world-pickups/' + encodeURIComponent(id) + '/pick', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + t },
        body: JSON.stringify(pos || {}),
      });
      let j = {};
      try { j = await r.json(); } catch (e) { /* 空 body */ }
      if (r.ok) {
        const item = j.item || {};
        removePickup(id);
        state.pickedCount += 1;
        const nm = PlayerText.content('reward', item.rewardName || p.rewardName) || PlayerText.t('奖励');
        const en = PlayerText.locale() === 'en-US';
        const status = j.pending ? (en ? 'Saved here. Delivery to your home inventory is pending.' : '已存当地，等待同步到家园。')
          : j.sentHome ? (en ? 'Saved at home and in this world.' : '已存入家园和当地背包。')
          : PlayerText.t("已加入背包") + (item.code ? '（' + item.code + '）' : '');
        toast('🎁 ' + PlayerText.t("获得奖励"), nm + ' ' + status, 5200);
        try {
          const inv = document.getElementById('inventory-page');
          if (inv && inv.style.display !== 'none' && typeof window.loadInventoryData === 'function') window.loadInventoryData();
        } catch (e) { /* 忽略 */ }
      } else if (r.status === 404 || r.status === 410) {
        removePickup(id);
        if (r.status === 410) toast('⏱ ' + PlayerText.t("提示"), PlayerText.message(j.error, j.code) || PlayerText.t("已被其他玩家拾取"), 3000);
      } else if (r.status === 409 || r.status === 503) {
        state.blocked.set(id, Date.now() + BLOCK_MS);
        toast('ℹ️ ' + PlayerText.t("提示"), PlayerText.message(j.error, j.code) || PlayerText.t("暂时无法领取"), 3600);
      } else {
        state.blocked.set(id, Date.now() + RETRY_MS);
        if (r.status === 401) toast('🔒 ' + PlayerText.t("提示"), PlayerText.t("登录状态失效，请重新登录"), 3200);
      }
    } catch (e) {
      state.blocked.set(id, Date.now() + RETRY_MS);
    } finally {
      state.busy = false;
    }
  }

  function checkNear() {
    if (state.busy || !state.pickups.size) return;
    const pl = window.player;
    if (!pl || !pl.position) return;
    const now = Date.now();
    let best = null, bestD = Infinity;
    state.pickups.forEach((entry, id) => {
      const until = state.blocked.get(id);
      if (until && until > now) return;
      const pos = entry.data.position || {};
      const px = Number(pos.x) || 0, pz = Number(pos.z) || 0;
      const pyRaw = (pos.y === null || pos.y === undefined || pos.y === '') ? null : Number(pos.y);
      let d;
      if (pyRaw !== null && Number.isFinite(pyRaw)) {
        // 指定了高度的点（高处平台/屋顶）：按 3D 距离，避免正下方误触发
        const py = Number(pl.position.y);
        d = Math.hypot(pl.position.x - px, (Number.isFinite(py) ? py : pyRaw) - pyRaw, pl.position.z - pz);
      } else {
        d = Math.hypot(pl.position.x - px, pl.position.z - pz);
      }
      if (d <= PICK_RADIUS && d < bestD) { best = entry; bestD = d; }
    });
    if (best) doPick(best);
  }

  function ensureRaf() {
    if (state.rafOn) return;
    state.rafOn = true;
    requestAnimationFrame(function loop() {
      if (!state.rafOn) return;
      const t = performance.now() / 1000;
      state.pickups.forEach((entry) => {
        try {
          if (entry.core) {
            entry.core.rotation.y = t * 1.6 + entry.phase;
            entry.core.position.y = 1.0 + Math.sin(t * 2 + entry.phase) * 0.12;
          }
          if (entry.ring) entry.ring.rotation.z = t * 0.6 + entry.phase;
          if (entry.beam) entry.beam.material.opacity = 0.22 + 0.1 * (0.5 + 0.5 * Math.sin(t * 2.2 + entry.phase));
        } catch (e) { /* 忽略 */ }
      });
      checkNear();
      requestAnimationFrame(loop);
    });
  }

  function start() {
    if (state.started) return;
    state.started = true;
    ensureRaf();
    poll();
  }

  // Refresh label textures without spawning items or changing claim state.
  window.addEventListener('genesis:locale', () => {
    for (const entry of state.pickups.values()) {
      const label = makeLabelSprite(entry.data.rewardName);
      if (!label) continue;
      if (entry.label) {
        entry.group.remove(entry.label);
        entry.label.material.map?.dispose();
        entry.label.material.dispose();
      }
      entry.label = label;
      entry.group.add(label);
    }
  });

  window.WorldPickups = {
    _diag: () => ({
      started: state.started,
      active: state.pickups.size,
      blocked: state.blocked.size,
      lastPollAt: state.lastPollAt,
      lastErr: state.lastErr,
      pickedCount: state.pickedCount,
      busy: state.busy,
    }),
    refresh: () => { if (!state.pollTimer) poll(); },
  };

  // 等 gameWorld 就绪后再启动轮询（渲染需要 THREE + scene）
  (function boot() {
    let tries = 0;
    const t = setTimeout(function wait() {
      tries += 1;
      if (window.gameWorld && window.gameWorld.scene && typeof THREE !== 'undefined') {
        start();
      } else if (tries < 120) {
        setTimeout(wait, 500);
      }
    }, 500);
  })();
})();

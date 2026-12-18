/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * editorTakePoint.js — 管理/编辑态「取点」小工具（2026-12-16）
 * 点地面 → 复制世界坐标 (x, z) 到剪贴板，供 MCP 搭建（object_place）使用。
 * 射线打 y=0 平面（y 交给服务端 groundAt 贴地，AI 不给 y）。旁路注入，不改 world.js。
 * 依赖：window.gameWorld.camera、THREE（缺失时安静退出）。
 * 诊断：window.editorTakePoint._diag()
 */
(function () {
  'use strict';
  if (window.editorTakePoint) return;

  let active = false;
  let btnEl = null;
  let tipEl = null;
  let _attempts = 0;

  /** 管理员判断：后台 token 存在，或世界页登录用户 role==='admin'（buildingManager.isAdmin） */
  function isAdmin() {
    try { if (localStorage.getItem('adminToken')) return true; } catch (e) {}
    const bm = window.gameWorld && window.gameWorld.buildingManager;
    return !!(bm && bm.isAdmin === true);
  }

  function ensure() {
    if (btnEl) return true;
    if (!window.gameWorld || !window.gameWorld.camera || typeof THREE === 'undefined') return false;
    btnEl = document.createElement('button');
    btnEl.textContent = '🎯 取点';
    btnEl.style.cssText = 'position:fixed;right:18px;bottom:120px;z-index:9996;background:#1f6feb;color:#fff;'
      + 'border:0;border-radius:8px;padding:8px 14px;cursor:pointer;font-size:13px';
    document.body.appendChild(btnEl);
    tipEl = document.createElement('div');
    tipEl.style.cssText = 'position:fixed;right:18px;bottom:168px;z-index:9996;background:rgba(0,0,0,0.85);color:#fff;'
      + 'padding:8px 12px;border-radius:6px;font-size:13px;display:none;font-family:monospace';
    document.body.appendChild(tipEl);
    return true;
  }

  function pick(clientX, clientY) {
    const world = window.gameWorld;
    const camera = world.camera;
    const canvas = world.renderer ? world.renderer.domElement : document.getElementById('canvas');
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, camera);
    // 打 y=0 水平面：ray.origin + t*ray.direction 满足 y=0 → t = -origin.y/dir.y
    const dir = raycaster.ray.direction, org = raycaster.ray.origin;
    if (Math.abs(dir.y) < 1e-6) return null;
    const t = -org.y / dir.y;
    if (t < 0) return null;
    const p = org.clone().add(dir.clone().multiplyScalar(t));
    return { x: p.x, z: p.z };
  }

  function onClick(e) {
    if (!active) return;
    const p = pick(e.clientX, e.clientY);
    if (!p) return;
    const x = p.x.toFixed(2), z = p.z.toFixed(2);
    const text = `${x} ${z}`;
    if (tipEl) {
      tipEl.textContent = `取点 (x=${x}, z=${z}) 已复制`;
      tipEl.style.display = 'block';
      setTimeout(() => { if (tipEl) tipEl.style.display = 'none'; }, 3000);
    }
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
      } else fallbackCopy(text);
    } catch (e) { fallbackCopy(text); }
  }

  function fallbackCopy(text) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      document.execCommand('copy'); document.body.removeChild(ta);
    } catch (e) { /* 复制失败仅提示 */ }
  }

  function toggle() {
    active = !active;
    if (btnEl) {
      btnEl.textContent = active ? '🎯 取点中…（再点关闭）' : '🎯 取点';
      btnEl.style.background = active ? '#d29922' : '#1f6feb';
    }
  }

  function init() {
    // 只给管理员用：非管理员（游客/普通玩家）不注入按钮
    if (!isAdmin()) {
      // buildingManager.isAdmin 是异步确定的（/api/auth/me），轮询等待，上限 15 次（约 30s）
      if (_attempts++ < 15) setTimeout(init, 2000);
      return;
    }
    if (!ensure()) {
      setTimeout(init, 2000);
      return;
    }
    btnEl.addEventListener('click', toggle);
    document.addEventListener('click', onClick, true);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  window.editorTakePoint = {
    _diag: () => ({ installed: true, active, ready: !!btnEl, isAdmin: isAdmin() }),
  };
})();

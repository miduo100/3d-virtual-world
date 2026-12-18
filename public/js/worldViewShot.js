/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * worldViewShot.js — 📸 截图上报（P1）（2026-12-16）
 * 管理员点 📸 → render 一帧 → canvas.toDataURL JPEG(0.7) → POST /api/admin/view-screenshot。
 * 节流 ≥1s；只留服务端最近 1 张；旁路注入，不改 world.js。
 * 依赖：window.gameWorld.renderer/scene/camera（缺失静默退出）。
 * 诊断：window.worldViewShot._diag()
 */
(function () {
  'use strict';
  if (window.worldViewShot) return;

  let btnEl = null;
  let lastShotAt = 0;
  let _attempts = 0;

  /** 管理员判断：后台 token 存在，或世界页登录用户 role==='admin'（buildingManager.isAdmin） */
  function isAdmin() {
    try { if (localStorage.getItem('adminToken')) return true; } catch (e) {}
    const bm = window.gameWorld && window.gameWorld.buildingManager;
    return !!(bm && bm.isAdmin === true);
  }
  /** 上报用的世界页用户 token（世界页管理员凭它过 authenticateToken + isAdmin） */
  function userToken() { try { return localStorage.getItem('token') || ''; } catch (e) { return ''; } }

  function ensure() {
    if (btnEl) return true;
    if (!window.gameWorld || !window.gameWorld.renderer || !window.gameWorld.camera || !window.gameWorld.scene) return false;
    btnEl = document.createElement('button');
    btnEl.textContent = '📸';
    btnEl.style.cssText = 'position:fixed;right:18px;bottom:172px;z-index:9996;background:#8250df;color:#fff;'
      + 'border:0;border-radius:8px;padding:8px 12px;cursor:pointer;font-size:13px';
    btnEl.addEventListener('click', shoot);
    document.body.appendChild(btnEl);
    return true;
  }

  async function shoot() {
    const now = Date.now();
    if (now - lastShotAt < 1000) return; // 节流 ≥1s（只管家点）
    await _doCapture(null);
  }

  /** 真正渲染一帧并上报。requestId 为 null = 手动 📸；非 null = Agent 主动取证（跳过手动节流）。 */
  async function _doCapture(requestId) {
    if (!isAdmin()) return;
    const token = userToken();
    if (!token) return;
    const world = window.gameWorld;
    try {
      // preserveDrawingBuffer:false → 必须先 render 一帧，否则 toDataURL 黑图
      world.renderer.render(world.scene, world.camera);
      const data = world.renderer.domElement.toDataURL('image/jpeg', 0.7);
      const base64 = data.split(',')[1];
      lastShotAt = Date.now();
      if (btnEl) { btnEl.textContent = '📸 ✓'; setTimeout(() => { if (btnEl) btnEl.textContent = '📸'; }, 1200); }
      const body = { data: base64, mimeType: 'image/jpeg' };
      if (requestId) body.requestId = requestId;
      await fetch('/api/admin/view-context/screenshot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify(body),
      });
    } catch (e) {
      console.warn('[view-shot] 截图上报失败:', e && e.message);
    }
  }

  /** 监听 WS 上的 BUILDER_CAPTURE_REQUEST，自动截一帧回传（旁路包装，不改 websocket.js）。 */
  function installCaptureListener() {
    if (!window.WSClient || typeof window.WSClient.handleMessage !== 'function') return;
    const orig = window.WSClient.handleMessage;
    if (orig.__wrappedCapture) return;
    window.WSClient.handleMessage = function (data) {
      if (data && data.type === 'BUILDER_CAPTURE_REQUEST' && data.requestId) {
        if (isAdmin()) _doCapture(String(data.requestId));
        return; // 该消息不转发给原 handleMessage
      }
      return orig.apply(this, arguments);
    };
    window.WSClient.handleMessage.__wrappedCapture = true;
  }

  function init() {
    if (!isAdmin()) {
      if (_attempts++ < 15) setTimeout(init, 2000);
      return;
    }
    if (!ensure()) { setTimeout(init, 2000); return; }
    installCaptureListener();
    setTimeout(installCaptureListener, 3000); // 兜底：WS handleMessage 晚加载时再试一次
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  window.worldViewShot = {
    _diag: () => ({ installed: true, ready: !!btnEl, lastShotAt, isAdmin: isAdmin(), captureListener: !!(window.WSClient && window.WSClient.handleMessage && window.WSClient.handleMessage.__wrappedCapture) }),
  };
})();

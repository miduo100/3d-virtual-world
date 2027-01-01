/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * worldViewShot.js — 📸 截图上报（P1）（2026-12-16）
 * 管理员点 📸 → render 一帧 → canvas.toDataURL JPEG(0.7) → POST /api/admin/view-context/screenshot。
 * 节流 ≥1s；只留服务端最近 1 张；旁路注入，不改 world.js。
 * 依赖：window.gameWorld.renderer/scene/camera（缺失静默退出）。
 * 诊断：window.worldViewShot._diag()
 */
(function () {
  'use strict';
  if (window.worldViewShot) return;

  let btnEl = null;
  let lastShotAt = 0;
  let captureListener = null;
  let resetTimer;

  function adminToken() {
    return window.gameWorld?.buildingManager?.getAdminToken();
  }

  function sync() {
    if (!adminToken()) {
      clearTimeout(resetTimer);
      btnEl?.removeEventListener('click', shoot);
      btnEl?.remove();
      btnEl = null;
      lastShotAt = 0;
      // 其他模块也可能包装 handleMessage，不覆盖后来安装的监听。
      if (captureListener && window.WSClient?.handleMessage === captureListener) {
        window.WSClient.handleMessage = captureListener.original;
        captureListener = null;
      }
      return;
    }
    if (btnEl || !window.gameWorld.renderer || !window.gameWorld.camera || !window.gameWorld.scene) return;
    btnEl = document.createElement('button');
    btnEl.textContent = '📸';
    btnEl.style.cssText = 'position:fixed;right:18px;bottom:172px;z-index:9996;background:#8250df;color:#fff;'
      + 'border:0;border-radius:8px;padding:8px 12px;cursor:pointer;font-size:13px';
    btnEl.addEventListener('click', shoot);
    document.body.appendChild(btnEl);
    installCaptureListener();
  }

  async function shoot() {
    const now = Date.now();
    if (now - lastShotAt < 1000) return; // 节流 ≥1s（只管家点）
    await _doCapture(null);
  }

  // 高清画布可达 4K。仅缩小超出全局 JSON 请求限制的截图，不改变屏幕和相机。
  function captureJpeg(source) {
    const limit = 96 * 1024; // base64 字符，给 100 KiB 的 JSON 请求留出余量
    let data = source.toDataURL('image/jpeg', 0.7).split(',')[1];
    if (!data) throw new Error('画布不可用');
    if (data.length <= limit) return data;
    const copy = document.createElement('canvas');
    let scale = 1;
    while (data.length > limit) {
      scale *= 0.9 * Math.sqrt(limit / data.length);
      copy.width = Math.max(1, Math.floor(source.width * scale));
      copy.height = Math.max(1, Math.floor(source.height * scale));
      copy.getContext('2d').drawImage(source, 0, 0, copy.width, copy.height);
      data = copy.toDataURL('image/jpeg', 0.7).split(',')[1];
    }
    return data;
  }

  /** 真正渲染一帧并上报。requestId 为 null = 手动 📸；非 null = Agent 主动取证（跳过手动节流）。 */
  async function _doCapture(requestId) {
    const token = adminToken();
    if (!token || !btnEl) return;
    const world = window.gameWorld;
    try {
      // preserveDrawingBuffer:false → 必须先 render 一帧，否则 toDataURL 黑图
      world.renderer.render(world.scene, world.camera);
      const base64 = captureJpeg(world.renderer.domElement);
      lastShotAt = Date.now();
      const body = { data: base64, mimeType: 'image/jpeg' };
      if (requestId) body.requestId = requestId;
      const response = await fetch('/api/admin/view-context/screenshot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify(body),
      });
      if (response.status === 401 || response.status === 403) {
        world.buildingManager.revokeAdminPermission(token);
        return;
      }
      if (!response.ok) throw new Error('HTTP ' + response.status);
      if (btnEl && token === adminToken()) {
        btnEl.textContent = '📸 ✓';
        clearTimeout(resetTimer);
        resetTimer = setTimeout(() => { if (btnEl) btnEl.textContent = '📸'; }, 1200);
      }
    } catch (e) {
      console.warn('[view-shot] 截图上报失败:', e && e.message);
    }
  }

  /** 监听 WS 上的 BUILDER_CAPTURE_REQUEST，自动截一帧回传（旁路包装，不改 websocket.js）。 */
  function installCaptureListener() {
    if (captureListener || typeof window.WSClient?.handleMessage !== 'function') return;
    const orig = window.WSClient.handleMessage;
    captureListener = function (data) {
      if (data && data.type === 'BUILDER_CAPTURE_REQUEST' && data.requestId) {
        _doCapture(String(data.requestId));
        return; // 该消息不转发给原 handleMessage
      }
      return orig.apply(this, arguments);
    };
    captureListener.original = orig;
    window.WSClient.handleMessage = captureListener;
  }

  window.addEventListener('genesis:world-admin', sync);
  sync();

  window.worldViewShot = {
    _diag: () => ({ installed: true, ready: !!btnEl, lastShotAt, isAdmin: !!adminToken(), captureListener: !!(btnEl && captureListener) }),
  };
})();

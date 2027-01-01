/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * worldViewBeacon.js — 视角信标上报（P0.5）（2026-12-16）
 * 管理员在世界页/编辑页时，每 1.5s 上报相机位姿 + 选中对象 id 到 /api/admin/view-context。
 * 当前世界页管理员通过校验才启动；后台切走停发；上一条未返回时不重复发送。
 * 旁路读取 window.gameWorld.camera / buildingManager.selectedObject，不改 world.js。
 * 诊断：window.worldViewBeacon._diag()
 */
(function () {
  'use strict';
  if (window.worldViewBeacon) return;

  const INTERVAL_MS = 1500;
  let timer = null;
  let inFlight = false;
  let lastSent = 0;

  function adminToken() {
    return window.gameWorld?.buildingManager?.getAdminToken();
  }

  function collect() {
    const world = window.gameWorld;
    if (!world || !world.camera) return null;
    const cam = world.camera;
    const selectedId = (world.buildingManager && world.buildingManager.selectedObject
      && world.buildingManager.selectedObject.userData)
      ? world.buildingManager.selectedObject.userData.worldObjectId || null
      : null;
    // 2026-12-16 修：相机 quaternion 用 YXZ 设的，直接读 cam.rotation.x/y（XYZ 分解）会得到 ±180 的错值
    // → 改为从 getWorldDirection 取前向：yaw 0°=+Z、90°=+X，前向=(sin yaw·cos pitch, sin pitch, cos yaw·cos pitch)，pitch 负=俯视
    let yaw = 0, pitch = 0;
    try {
      if (window.THREE && typeof cam.getWorldDirection === 'function') {
        const d = cam.getWorldDirection(new window.THREE.Vector3());
        yaw = Math.atan2(d.x, d.z) * 180 / Math.PI;
        pitch = Math.asin(Math.max(-1, Math.min(1, d.y))) * 180 / Math.PI;
      } else {
        yaw = cam.rotation.y * 180 / Math.PI - 180; // 回退：rotY = h + π
      }
    } catch (e) { /* 取不到就用 0 */ }
    return {
      view: {
        x: cam.position.x, y: cam.position.y, z: cam.position.z,
        yaw, pitch,
        fov: cam.fov || 0,
        page: 'world',
        cameraMode: (window.GAME_STATE && window.GAME_STATE.cameraMode) || '',
      },
      selectedId: selectedId ? String(selectedId) : null,
    };
  }

  async function tick() {
    if (inFlight) return; // 上一条没回，下一条不发（防堆积）
    if (document.hidden) return;
    const token = adminToken();
    if (!token) {
      stop();
      // 同页更新凭据不会触发 storage（例如传送时续期）。
      const manager = window.gameWorld?.buildingManager;
      if (manager?.isAdmin) manager.checkAdminPermission();
      return;
    }
    const payload = collect();
    if (!payload) return;
    inFlight = true;
    try {
      const response = await fetch('/api/admin/view-context', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify(payload),
      });
      if (response.status === 401 || response.status === 403) {
        window.gameWorld.buildingManager.revokeAdminPermission(token);
      } else if (response.ok) lastSent = Date.now();
    } catch (e) {
      /* 失败静默（仅诊断记一次） */
    } finally {
      inFlight = false;
    }
  }

  function start() {
    if (timer || document.hidden || !adminToken()) return;
    timer = setInterval(tick, INTERVAL_MS);
  }
  function stop() {
    if (timer) { clearInterval(timer); timer = null; }
  }

  function sync() {
    if (document.hidden || !adminToken()) stop();
    else start();
  }

  window.addEventListener('genesis:world-admin', sync);
  document.addEventListener('visibilitychange', sync);
  sync();

  window.worldViewBeacon = {
    start, stop,
    _diag: () => ({ installed: true, running: !!timer, lastSent, isAdmin: !!adminToken(), hidden: document.hidden }),
  };
})();

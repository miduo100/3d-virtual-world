/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * worldRealtimeObjects.js — 监听 WS「WORLD_OBJECTS_CHANGED」→ 防抖重拉附近对象（2026-12-16）
 *
 * 旁路包装（不改 world.js / websocket.js）：
 *   publish → 防抖 300ms → _spatialMgr._fetchAroundAll + _merge（新增对象 1~2s 上屏，_merge 实测有效）；
 *   rollback → _merge 对「移除已加载对象」不可靠 → 兜底显示「世界已更新，点击刷新」浮条。
 * 依赖缺失时安静退出（不抛 pageerror）。
 * 诊断：window.worldRealtimeObjects._diag()
 */
(function () {
  'use strict';
  if (window.worldRealtimeObjects) return;

  const DEBOUNCE_MS = 300;
  let lastRev = 0;
  let timer = null;
  let toastEl = null;

  function playerPos() {
    const p = window.player;
    if (p && p.position && typeof p.position.x === 'number') return { x: p.position.x, z: p.position.z };
    return null;
  }

  function showToast(text) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.style.cssText = 'position:fixed;top:70px;left:50%;transform:translateX(-50%);'
        + 'z-index:10000;background:rgba(31,111,235,0.95);color:#fff;padding:10px 18px;'
        + 'border-radius:8px;font-size:14px;cursor:pointer;display:none;box-shadow:0 4px 16px rgba(0,0,0,0.2)';
      toastEl.addEventListener('click', () => { location.reload(); });
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = text;
    toastEl.style.display = 'block';
    setTimeout(() => { if (toastEl) toastEl.style.display = 'none'; }, 4000);
  }

  /** 防抖重拉：合并新增对象 */
  function scheduleReload() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(async () => {
      timer = null;
      const w = window.gameWorld;
      const mgr = w && w._spatialMgr;
      const pos = playerPos();
      if (!mgr || !pos || typeof mgr._fetchAroundAll !== 'function' || typeof mgr._merge !== 'function') {
        showToast('世界已更新，点击刷新查看');
        return;
      }
      try {
        const objs = await mgr._fetchAroundAll(pos.x, pos.z, 800);
        const added = mgr._merge(objs);
        console.log('[实时上屏] WORLD_OBJECTS_CHANGED 重拉完成，新增合并 ' + added + ' 个');
      } catch (e) {
        console.warn('[实时上屏] 重拉失败，兜底提示刷新:', e && e.message);
        showToast('世界已更新，点击刷新查看');
      }
    }, DEBOUNCE_MS);
  }

  function install() {
    if (!window.WSClient || typeof window.WSClient.handleMessage !== 'function') return;
    const orig = window.WSClient.handleMessage;
    if (orig.__wrappedWorldObjects) return; // 幂等
    window.WSClient.handleMessage = function (data) {
      if (data && data.type === 'WORLD_OBJECTS_CHANGED') {
        const rev = Number(data.rev) || 0;
        if (rev > lastRev) {
          lastRev = rev;
          if (data.action === 'rollback') {
            // 回滚会「移除/恢复」已渲染对象，_merge 语义下不可靠 → 兜底提示刷新
            showToast('世界已回滚，点击刷新查看');
          } else {
            scheduleReload();
          }
        }
        return; // 原 handleMessage 不认这个 type，无需再转发
      }
      return orig.apply(this, arguments);
    };
    window.WSClient.handleMessage.__wrappedWorldObjects = true;
  }

  function init() {
    install();
    // 兜底：WS 已连接后若 handleMessage 晚于本模块加载，重新尝试包装一次
    setTimeout(install, 3000);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  window.worldRealtimeObjects = {
    _diag: () => ({ installed: true, lastRev, wrapped: !!(window.WSClient && window.WSClient.handleMessage && window.WSClient.handleMessage.__wrappedWorldObjects) }),
  };
})();

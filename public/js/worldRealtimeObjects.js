/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * 接收 MCP 发布、回滚通知并按对象 id 取最新数据。复用世界的卸载、占位与距离调度。
 */
(function () {
  'use strict';
  if (window.worldRealtimeObjects) return;

  const pending = new Set();
  const revisions = new Set();
  const BATCH_SIZE = 200;
  let lastRev = 0;
  let timer = null;
  let running = false;
  let toastEl = null;
  let toastTimer;
  let listener;

  function showToast(text) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.style.cssText = 'position:fixed;top:70px;left:50%;transform:translateX(-50%);'
        + 'z-index:10000;background:rgba(31,111,235,0.95);color:#fff;padding:10px 18px;'
        + 'border-radius:8px;font-size:14px;cursor:pointer;display:none;box-shadow:0 4px 16px rgba(0,0,0,0.2)';
      toastEl.addEventListener('click', () => { location.reload(); });
      document.body.appendChild(toastEl);
    }
    if (window.PlayerText) window.PlayerText.bind(toastEl, text);
    else toastEl.textContent = text;
    toastEl.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.style.display = 'none'; }, 5000);
  }

  async function fetchChanged(ids) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch('/api/world/spatial/by-ids?ids=' + ids.join(','), {
        cache: 'no-store', signal: controller.signal,
      });
      if (!response.ok) throw new Error('增量请求失败 ' + response.status);
      const data = await response.json();
      if (!data.success || !Array.isArray(data.objects) || !Array.isArray(data.missing)) throw new Error('增量数据格式异常');
      const expected = new Set(ids);
      for (const id of [...data.objects.map(o => o.id), ...data.missing]) {
        if (!expected.delete(id)) throw new Error('返回了重复或未请求的对象');
      }
      if (expected.size) throw new Error('增量数据不完整');
      return data.objects;
    } finally {
      clearTimeout(timeout);
    }
  }

  // GLB 与媒体仍在加载时先等待，避免旧异步回调完成后再把模型放回去。
  async function waitForIdle(ids) {
    const start = Date.now();
    for (;;) {
      const w = window.gameWorld;
      const mgr = w?._spatialMgr;
      if (mgr?.loadedIds && mgr._merge && w.unloadObject && !mgr.pending && !w.isLoadingBuildings &&
          !w.loadingBatch.some(o => ids.has(o.id)) && ![...ids].some(id => w._mediaLoadingSet?.has(id))) return w;
      if (Date.now() - start >= 8000) throw new Error('相关对象仍在加载');
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }

  function applyChanges(w, ids, fresh) {
    const mgr = w._spatialMgr;
    const previous = w.allWorldObjects.filter(o => ids.has(o.id));
    const hasSound = o => !!o.custom_config?.audio;
    const reloadSound = previous.some(hasSound) || fresh.some(hasSound);
    if (previous.some(o => o.type === 'gaussian_splat')) throw new Error('该场景类型需要刷新');
    for (const old of previous) w.unloadObject(old);
    // unloadObject 会为走远的物件重建占位，增量删除或移位时要同时清理。
    for (const id of ids) {
      mgr.loadedIds.delete(id);
      w.loadedObjects.delete(id);
      w.loadRetryCount?.delete(id);
      w._loadedAt?.delete(id);
      w.generatedBuildings?.delete(id);
      window.PlaceholderField?.hide(id);
      window.CapsuleCollision?.unregisterModel(id);
      window.LoadingProgress?.fail?.(id);
    }
    w.loadingQueue = w.loadingQueue.filter(o => !ids.has(o.id));
    if (w.collisionObjects) w.collisionObjects = w.collisionObjects.filter(o => !ids.has(o.id));
    w.allWorldObjects = w.allWorldObjects.filter(o => !ids.has(o.id));
    for (const o of fresh) if (o.visible === false) mgr.loadedIds.add(o.id);
    const visible = fresh.filter(o => o.visible !== false);
    mgr._merge(visible);
    // 保持常规加载半径、帧预算和重模型限制。即使队列未空也让附近的新模型参与排序。
    const pos = window.player?.position;
    if (pos && window.WorldLoadScheduler?.admit && w._surfaceDistSq) {
      const candidates = [];
      for (const obj of visible) {
        if (obj.type === 'media_image' || obj.type === 'media_video') continue;
        const d = w._surfaceDistSq(obj, pos.x, pos.z);
        if (d < w.loadDistance ** 2 && !window.WorldLodAssets?.deferHeavy?.(obj, d, w)) candidates.push({ obj, d });
      }
      window.WorldLoadScheduler.admit(w, candidates.sort((a, b) => a.d - b.d));
    }
    w._lastEnqueueScanAt = 0;
    w.updateObjectLoading?.();
    return reloadSound;
  }

  async function flush() {
    timer = null;
    if (running) return;
    running = true;
    let reloadSound = false;
    try {
      while (pending.size) {
        const batch = [...pending].slice(0, BATCH_SIZE);
        for (const id of batch) pending.delete(id);
        try {
          const rows = await fetchChanged(batch);
          const ids = new Set(batch);
          const w = await waitForIdle(ids);
          if (applyChanges(w, ids, rows)) reloadSound = true;
        } catch (e) {
          console.warn('[实时上屏] 增量同步失败', e.message);
          showToast('世界已更新，点击刷新查看');
        }
      }
    } finally {
      running = false;
    }
    if (reloadSound && window.SoundRuntime?.reload) {
      try { await window.SoundRuntime.reload(); } catch (e) { showToast('声音已更新，点击刷新查看'); }
    }
  }

  function changed(data) {
    const rev = Number(data.rev);
    if (rev > 0) {
      // 事务提交与推送顺序可能不同。去重相同 rev，同时保留乱序到达的其他 id。
      if (revisions.has(rev)) return;
      revisions.add(rev);
      if (revisions.size > 128) revisions.delete(revisions.values().next().value);
      lastRev = Math.max(lastRev, rev);
    }
    const ids = data.objectIds ?? data.ids;
    if (data.action === 'terrain_set_active' || data.tools?.some(t => t === 'portal_create' || t === 'npc_spawn')) {
      showToast('世界设置或角色已更新，点击刷新查看');
    }
    if (!Array.isArray(ids)) { showToast('世界已更新，点击刷新查看'); return; }
    for (const raw of ids) {
      const id = Number(raw);
      if (Number.isInteger(id) && id > 0 && id <= 2147483647) pending.add(id);
    }
    if (pending.size && !running && !timer) timer = setTimeout(flush, 200);
  }

  function install() {
    const ws = window.WSClient;
    if (!ws || typeof ws.handleMessage !== 'function' || listener) return;
    const orig = ws.handleMessage;
    listener = ws.handleMessage = function (data) {
      if (data?.type === 'WORLD_OBJECTS_CHANGED') return changed(data);
      return orig.apply(this, arguments);
    };
    listener.__wrappedWorldObjects = true;
  }

  function init() {
    install();
    // 兜底：WS 已连接后若 handleMessage 晚于本模块加载，重新尝试包装一次
    setTimeout(install, 3000);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  window.worldRealtimeObjects = {
    _diag: () => ({ installed: true, lastRev, wrapped: !!listener, running, pending: pending.size }),
  };
})();

// 动态半径、入队和在途调度。只在当前候选集中按实际选档计量。
(function (win) {
  'use strict';
  const MiB = 1024 * 1024;
  const costs = new WeakMap();
  const states = new WeakMap();
  function state(w) {
    let s = states.get(w);
    if (!s) {
      s = { growAt: 0, nextFrame: 0, waitingSince: null, lastRank: -Infinity };
      states.set(w, s);
    }
    return s;
  }

  // 高帧稳定 2 秒再扩圈，给上一圈的上屏队列留出时间。低帧档仍由原阈值决定。
  function radius(w, target, fps) {
    const s = state(w), now = performance.now(), base = w.baseLoadDistance;
    const b = win.WorldFrameBudget;
    if (target <= base) {
      s.growAt = 0;
      if (target === base && fps >= w.fpsThresholds.high - 3 && w.loadDistance > base) return w.loadDistance;
      return target;
    }
    const current = Math.max(w.loadDistance, base);
    if (w.isLoadingBuildings || !w.allWorldObjects.length || w.loadingQueue.length > 12 ||
        win.PlaceholderField?.pendingCount?.() > 8 || b?.loading() || b?.turning() || document.hidden) {
      s.growAt = 0;
      return current;
    }
    if (!s.growAt) s.growAt = now + 2000;
    if (now < s.growAt) return current;
    s.growAt = now + 1000;
    return Math.min(target, current + 5);
  }

  // 输入按表面距离排列。内圈不吃外圈名额，快速转头时外圈减量。
  function admit(w, candidates) {
    const baseSq = w.baseLoadDistance ** 2;
    let outer = win.WorldFrameBudget?.turning() ? 8 : 48;
    for (const entry of candidates) {
      if (w.loadingQueue.length >= w.maxLoadingQueueSize) break;
      if (entry.d >= baseSq && outer-- <= 0) break;
      w.loadingQueue.push(entry.obj);
    }
    state(w).lastRank = -Infinity;
  }

  function size(o, w) {
    if (o.loadMethod === 'addGeometryBuilding') return 0;
    return win.WorldLoadCost?.estimate(o, w) ?? (Number(o.fileSize || o.file_size) || 0);
  }

  function rank(w, queue, s, now) {
    const p = win.player?.position;
    if (now - s.lastRank < 250 && queue.length <= s.count &&
        (!p || (p.x - s.x) ** 2 + (p.z - s.z) ** 2 < 16) && costs.has(queue[0])) return;
    s.lastRank = now;
    s.x = p?.x; s.z = p?.z; s.count = queue.length;
    for (const o of queue) {
      const d2 = p ? w._surfaceDistSq(o, p.x, p.z) : Infinity;
      const local = o.loadMethod === 'addGeometryBuilding' || o.type?.startsWith('geometry_');
      const bytes = local ? 0 : size(o, w);
      const near = d2 <= 30 ** 2;
      const level = local ? 0 : near && (o.has_collision || bytes > w.LARGE_MODEL_THRESHOLD) ? 1 :
        bytes < 5 * MiB ? 2 : bytes <= w.LARGE_MODEL_THRESHOLD ? 3 : 4;
      const facing = p && win.LoadFacing ? win.LoadFacing.sector(o, p) : 0;
      costs.set(o, { level, bytes, d2, facing, near, local });
    }
    queue.sort((a, b) => {
      const x = costs.get(a), y = costs.get(b);
      return x.level - y.level || y.facing - x.facing || x.d2 - y.d2 || x.bytes - y.bytes;
    });
  }

  function retryNextFrame(w, s) {
    if (s.nextFrame) return;
    s.nextFrame = requestAnimationFrame(() => {
      s.nextFrame = 0;
      if (w.loadingQueue.length && !w.isLoadingBuildings) w.processLoadingQueue(performance.now());
    });
  }

  function allow(w, s, info, now) {
    const budget = win.WorldFrameBudget;
    if (!budget || budget.loading()) return true;
    if (document.hidden || w._paused) return false;
    // 大量解码在短时间内完成时，先消化待上屏对象。持续低帧也能向前推进。
    const near = info.near || info.local;
    const estimate = info.local ? .15 : info.bytes < 5 * MiB ? .45 : 1;
    const waiting = now - (s.waitingSince ?? now);
    const crowded = !near && win.PlaceholderField?.pendingCount?.() >= 12;
    if (waiting < (near ? 65 : 180) && (crowded || !budget.take('modelStart', estimate))) {
      s.waitingSince ??= now;
      retryNextFrame(w, s);
      return false;
    }
    s.waitingSince = null;
    return true;
  }

  // 每次完成只启动一个任务。大件等待带宽时，继续取具备并发余量的小件。
  function next(w, queue) {
    const now = performance.now(), s = state(w);
    rank(w, queue, s, now);
    let active = 0;
    for (const o of w.loadingBatch) active += costs.get(o)?.bytes ?? size(o, w);
    const large = w.LARGE_MODEL_THRESHOLD;
    let waitingForPlayer = false;
    for (let i = 0; i < queue.length; i++) {
      const obj = queue[i], info = costs.get(obj);
      if (!info) { s.lastRank = -Infinity; retryNextFrame(w, s); return; }
      const n = info.bytes;
      if (n > large && (waitingForPlayer || win.PlayerModelScheduler?.deferLarge?.())) {
        waitingForPlayer = true;
        continue;
      }
      const slots = info.local ? 8 : obj.loadMethod === 'loadMediaObject' ? 4 :
        n < 5 * MiB && active < 5 * MiB ? 2 : 1;
      if (w.loadingBatch.length >= slots) continue;
      if (!allow(w, s, info, now)) return;
      queue.splice(i, 1);
      return obj;
    }
  }

  async function placeholders(w, list) {
    if (!win.PlaceholderField) return;
    const limit = list.length;
    let i = 0;
    while (i < limit && w.allWorldObjects === list) {
      const start = performance.now();
      const maxMs = win.WorldFrameBudget?.loading() ? 5 : 1.5;
      do {
        const obj = list[i++];
        if (obj) w.addPlaceholderBuilding(obj.id, obj, 'loading');
      } while (i < limit && (i % 64 || performance.now() - start < maxMs));
      if (i < limit) await new Promise(resolve => requestAnimationFrame(resolve));
    }
  }
  win.WorldLoadScheduler = { radius, admit, next, placeholders };
})(window);

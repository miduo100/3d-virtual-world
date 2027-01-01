/**
 * Shared main-thread budget for world streaming. The render loop and nearby
 * collision checks never wait for a permit. take() is for deferrable work.
 */
(function (win) {
  'use strict';
  if (win.WorldFrameBudget) return;
  const now = () => performance.now();
  const held = new Set();
  let lastInput = now(), lastTurn = -Infinity, lastMove = -Infinity;
  let x, z, yaw, pitch, prev = 0, frame = 0, remaining = 0, avg = 16.7;
  let loading = false, stopped = false, slowUntil = 0;
  let fastUntil = null, touched = false, uploadBytes = 0, turnReserve = 0;
  let stalls = 0, freezes = 0, maxGap = 0;
  const recent = [];
  const permits = Object.create(null), deferred = Object.create(null);
  function activity() { touched = true; lastInput = now(); }
  function turn() { activity(); lastTurn = lastInput; }
  function down(e) { held.add(e.code || e.key); activity(); }
  function up(e) { held.delete(e.code || e.key); activity(); }
  function clear() { held.clear(); prev = 0; activity(); }
  function pointer(e) { if (e.buttons || e.pointerType === 'touch' || document.pointerLockElement) turn(); }
  const listeners = { keydown: down, keyup: up, pointerdown: activity, pointerup: activity,
    wheel: turn, pointermove: pointer, touchmove: turn, blur: clear, focus: clear };
  for (const k in listeners) win.addEventListener(k, listeners[k], { passive: true, capture: true });
  document.addEventListener('visibilitychange', clear);
  function fastWarm() {
    return !touched && now() < fastUntil && !document.hidden &&
      now() - Math.max(lastMove, lastTurn) > 220;
  }
  // 保留最近的前台长帧，秒级停顿单独计数，不把切回标签页算进去。
  function noteGap(dt, a) {
    if (dt < 100 || document.hidden || win.gameWorld?._paused) return;
    const w = win.gameWorld;
    stalls++;
    if (dt >= 1000) freezes++;
    maxGap = Math.max(maxGap, Math.round(dt));
    if (recent.length >= 16) recent.shift();
    recent.push({ at: Math.round(a), ms: Math.round(dt), loading, radius: w?.loadDistance,
      queued: w?.loadingQueue?.length, active: w?.loadingBatch?.length,
      reveal: win.PlaceholderField?.pendingCount?.(), uploadBytes });
    if (!loading) slowUntil = Math.max(slowUntil, a + 120);
  }
  function begin(t) {
    if (stopped) return;
    frame = requestAnimationFrame(begin);
    const dt = prev ? t - prev : 16.7;
    prev = t;
    if (dt > 0 && dt < 1000) avg = avg * .90 + Math.min(dt, 90) * .10;
    const p = win.player?.position, m = win.MOUSE;
    const a = now();
    noteGap(dt, a);
    uploadBytes = 0;
    if (fastUntil === null && win.gameWorld?.renderer) {
      fastUntil = win.LoadingMask?.isFastEntry?.() ? a + 2500 : 0;
    }
    if (p) {
      if (x !== undefined && (Math.abs(x - p.x) + Math.abs(z - p.z)) > .001) lastMove = a;
      x = p.x; z = p.z;
    }
    if (m) {
      if (yaw !== undefined && (Math.abs(yaw - m.rotationY) + Math.abs(pitch - m.rotationX)) > .0005) lastTurn = a;
      yaw = m.rotationY; pitch = m.rotationX;
    }
    loading = !!win.LoadingMask?.isVisible?.();
    remaining = loading ? 8 : a < slowUntil || avg > 1000/45 ? 0 :
      a - lastTurn < 180 ? .35 : a - lastMove < 220 ? 1.6 : idle() ? 4 : 2.5;
    // 稳定转向时，队列和模型上屏可共用与行走相同的上限 1.6ms。
    // 其余后台任务仍只有 0.35ms，遇到长帧或预算超支立即让路。
    turnReserve = !loading && remaining > 0 && a - lastTurn < 180 && dt < 20 &&
      avg < 18.5 && win.gameWorld?.loadingQueue?.length ? 1.25 : 0;
  }
  function idle() {
    return !document.hidden && !held.size && !win.MOUSE?.isDragging &&
      now() - Math.max(lastMove, lastTurn, lastInput) >= 3000;
  }
  function take(kind, cost = 1) {
    const charge = Number.isFinite(cost) ? Math.max(.05, cost) : 1;
    const reserve = kind === 'upload' || kind === 'modelStart' ? turnReserve : 0;
    if (stopped || document.hidden || remaining + reserve < charge) {
      deferred[kind] = (deferred[kind] || 0) + 1;
      return false;
    }
    const extra = Math.min(charge, reserve);
    turnReserve -= extra;
    remaining -= charge - extra;
    permits[kind] = (permits[kind] || 0) + 1;
    return true;
  }
  function spent(cost, estimate) {
    remaining = Math.max(0, remaining - Math.max(0, cost - estimate));
    if (cost > estimate) turnReserve = 0;
    if (cost > 12 && !loading) slowUntil = now() + Math.min(1000, cost * 4);
  }
  // 纹理上传在 GPU 异步执行，JS 用时看不到这部分压力。可见世界每帧容许
  // 首张任意大小的贴图，其余小图共享 1 MiB，避免两条预热线一起交大图。
  function admitTexture(tex) {
    const image = tex?.image;
    const bytes = (image?.width || 1) * (image?.height || 1) * 4;
    if (!loading && uploadBytes && uploadBytes + bytes > 1024 * 1024) return false;
    uploadBytes += bytes;
    return true;
  }
  function dispose() {
    stopped = true;
    cancelAnimationFrame(frame);
    for (const k in listeners) win.removeEventListener(k, listeners[k], true);
    document.removeEventListener('visibilitychange', clear);
    held.clear();
  }
  win.WorldFrameBudget = { take, spent, idle, fastWarm, admitTexture, loading: () => loading, turning: () => now() - lastTurn < 220,
    dispose, stats: () => ({ fps: Math.round(1000 / avg), idle: idle(), loading, remaining,
      fastWarm: fastWarm(), stalls, freezes, maxGap, recent: recent.slice(),
      permits: { ...permits }, deferred: { ...deferred } }) };
  frame = requestAnimationFrame(begin);
})(window);

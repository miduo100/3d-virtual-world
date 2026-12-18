/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * viewContextStore.js — 视角信标内存缓冲（2026-12-16）
 *
 * 按 adminUserId 存最近一条信标（相机位姿 + selectedId），TTL 10s；只留最新一条，不落盘。
 */
'use strict';

const TTL_MS = 10 * 1000;
const store = new Map(); // adminUserId -> { view, selectedId, at }

// ---- 截图（P1，独立于信标）----
const SHOT_TTL_MS = 60 * 1000;
let lastShot = null; // { adminUserId, data(base64), mimeType, at }

/** 写入/更新某管理员的信标 */
function put(adminUserId, payload) {
  const rec = {
    adminUserId,
    view: payload.view || null,
    selectedId: payload.selectedId || null,
    at: Date.now(),
  };
  store.set(String(adminUserId), rec);
  return rec;
}

/** 取某管理员最新信标；超过 TTL 返回 null */
function get(adminUserId) {
  const rec = store.get(String(adminUserId));
  if (!rec) return null;
  if (Date.now() - rec.at > TTL_MS) {
    store.delete(String(adminUserId));
    return null;
  }
  return rec;
}

/** 取「最近一条」信标（不指定 admin 时用；世界级视角 = 最新上报者） */
function latest() {
  let best = null;
  for (const rec of store.values()) {
    if (Date.now() - rec.at > TTL_MS) { store.delete(String(rec.adminUserId)); continue; }
    if (!best || rec.at > best.at) best = rec;
  }
  return best;
}

/** 清理过期（惰性；供定期调用） */
function sweep() {
  const now = Date.now();
  for (const [k, rec] of store) if (now - rec.at > TTL_MS) store.delete(k);
  if (lastShot && now - lastShot.at > SHOT_TTL_MS) lastShot = null;
}

/** 存最近一张截图（只留最近 1 张，覆盖旧图） */
function putShot(adminUserId, data, mimeType) {
  lastShot = { adminUserId, data, mimeType: mimeType || 'image/jpeg', at: Date.now() };
  return lastShot;
}

/** 取最近一张截图；超 TTL 返回 null */
function getShot() {
  if (!lastShot) return null;
  if (Date.now() - lastShot.at > SHOT_TTL_MS) { lastShot = null; return null; }
  return lastShot;
}

// ---- capture（P4，Agent 主动取证）----
const CAPTURE_TTL_MS = 10 * 1000;        // 请求/结果槽 TTL
const CAPTURE_MIN_INTERVAL_MS = 3 * 1000; // 节流：两次 capture 至少隔 3s
let pendingCapture = null; // { id, at }
let captureResult = null;  // { id, data, mimeType, at }
let lastCaptureAt = 0;

/** 建立截图请求槽（单槽）。已有未过期请求或 3s 内连发 → 抛 CAPTURE_BUSY。 */
function createCaptureRequest() {
  const now = Date.now();
  if (pendingCapture && now - pendingCapture.at < CAPTURE_TTL_MS) {
    const err = new Error('CAPTURE_BUSY：已有截图请求进行中，请稍后再试');
    err.code = 'CAPTURE_BUSY';
    throw err;
  }
  if (now - lastCaptureAt < CAPTURE_MIN_INTERVAL_MS) {
    const wait = Math.ceil((CAPTURE_MIN_INTERVAL_MS - (now - lastCaptureAt)) / 1000);
    const err = new Error(`CAPTURE_BUSY：截图请求过于频繁，请 ${wait} 秒后再试`);
    err.code = 'CAPTURE_BUSY';
    throw err;
  }
  const id = 'cap_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  pendingCapture = { id, at: now };
  captureResult = null;
  lastCaptureAt = now;
  return id;
}

/** 解析截图请求：写入结果槽，清 pending。 */
function resolveCapture(id, data, mimeType) {
  captureResult = { id, data, mimeType: mimeType || 'image/jpeg', at: Date.now() };
  pendingCapture = null;
  return captureResult;
}

/** 取截图结果（按 requestId 匹配，TTL 内有效）。 */
function getCaptureResult(id) {
  if (captureResult && captureResult.id === id && Date.now() - captureResult.at < CAPTURE_TTL_MS) {
    return captureResult;
  }
  return null;
}

module.exports = {
  TTL_MS, SHOT_TTL_MS, CAPTURE_TTL_MS, CAPTURE_MIN_INTERVAL_MS,
  put, get, latest, sweep, putShot, getShot,
  createCaptureRequest, resolveCapture, getCaptureResult,
  _store: store,
};

/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * realtimeBroadcast.js — 发布/回滚后广播 WORLD_OBJECTS_CHANGED（带单调 rev）（2026-12-16）
 *
 * rev 来源：world_events 表（唯一事件流）的 seq（nextval 单调递增）。
 * 只写事件 + 广播；客户端侧旁路监听做防抖重拉。
 */
'use strict';

const { query } = require('../database/db');

/**
 * 广播「世界对象已变更」。先写 world_events 拿 rev，再 broadcastToAll。
 * @param {{action, ids?, worldId?, tokenPrefix?}} o
 * @returns {Promise<number>} rev
 */
async function worldObjectsChanged(o) {
  const action = o.action || 'publish';
  // 写事件拿单调 rev（seq 由序列保证）
  const r = await query(
    `INSERT INTO world_events (world_id, type, actor_type, actor_id, payload)
     VALUES ($1, 'world_objects_changed', 'builder', $2, $3) RETURNING seq`,
    [o.worldId || 'default', o.tokenPrefix || null,
      JSON.stringify({ action, ids: o.ids || [] })]
  );
  const rev = Number(r.rows[0].seq);
  // 广播给所有已连接客户端（旁路，不改 wsServer 内部）
  try {
    const ws = require('../websocket/wsServer');
    if (typeof ws.broadcastToAll === 'function') {
      ws.broadcastToAll({ type: 'WORLD_OBJECTS_CHANGED', rev, action, ids: o.ids || [], objectIds: o.objectIds, tools: o.tools });
    }
  } catch (e) {
    console.warn('[builder.broadcast] 广播失败（无 WS 连接属常态）:', e && e.message);
  }
  return rev;
}

/** 广播「请求截图」给所有已连接客户端（P4 view_capture）。管理员浏览器 worldViewShot.js 收到后自动截一帧回传。 */
async function captureRequested(requestId) {
  try {
    const ws = require('../websocket/wsServer');
    if (typeof ws.broadcastToAll === 'function') {
      ws.broadcastToAll({ type: 'BUILDER_CAPTURE_REQUEST', requestId });
      return true;
    }
  } catch (e) {
    console.warn('[builder.capture] 广播失败（无 WS 连接属常态）:', e && e.message);
  }
  return false;
}

module.exports = { worldObjectsChanged, captureRequested };

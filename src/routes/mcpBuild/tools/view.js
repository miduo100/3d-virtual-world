/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * tools/view.js — view_context（读最近视角信标，P0.5）（2026-12-16）
 *
 * 读"管理员当前在看什么"（≤10s 新鲜）：相机位姿 + selectedId + 附近对象清单。
 * 信标缺失/过期如实说明，AI 应要求用户重新看/给坐标，不瞎猜。
 */
'use strict';

const store = require('../../../builder/viewContextStore');
const wl = require('../../../builder/writeLayer');
const F = require('../format');

const DEFS = [
  {
    name: 'view_context',
    description: '读取管理员/创建者最近的视角信标（≤10s 新鲜）：相机位置/朝向/FOV、当前选中对象 id、附近对象清单。'
      + '这是"AI 的眼睛通道"：用户在世界里看着目标说"改面前这个"时，用它定位。'
      + '信标缺失或过期会如实说明，此时应请用户重新看向目标或直接给坐标，不要瞎猜。',
    inputSchema: {
      type: 'object',
      properties: { radius: { type: 'number', minimum: 1, maximum: 200, description: '附近对象半径（米，默认 30）' } },
      required: [], additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'view_screenshot',
    description: '读取管理员最近按 📸 截的一张 3D 画面（≤60s 新鲜），以图片形式返回，让 AI"看见"当前画面。'
      + '没有截图时会如实说明，此时请让用户在世界页点 📸 按钮再试。',
    inputSchema: {
      type: 'object', properties: {}, required: [], additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'view_capture',
    description: 'Agent 主动取证截图：发请求 → 通知管理员浏览器自动截一帧回传 → 拿到画面（同步等待 ≤8s）。'
      + '需管理员浏览器已打开世界页（前台、isAdmin 才响应）；无人响应会超时并如实说明。',
    inputSchema: {
      type: 'object', properties: {}, required: [], additionalProperties: false,
    },
    annotations: { readOnlyHint: false },
  },
];

async function view_context(args, ctx) {
  const radius = Math.min(Math.max(Number(args.radius) || 30, 1), 200);
  const rec = store.latest();
  if (!rec || !rec.view) {
    return F.ok([
      '❌ 没有可用的视角信标。',
      '原因可能是：①管理员还没在浏览器世界页/编辑页开启信标上报；②最近一次上报已超过 10 秒。',
      '建议：让用户回到世界页面（保持前台），或直接告诉你目标坐标 (x, z) 或对象 id。',
    ].join('\n'));
  }
  const v = rec.view;
  const lines = [
    `视角信标（${new Date(rec.at).toLocaleTimeString('zh-CN', { hour12: false })}，≤10s 新鲜）：`,
    `- 相机位置：(${v.x.toFixed(1)}, ${v.y.toFixed(1)}, ${v.z.toFixed(1)})`,
    `- 朝向：yaw=${v.yaw.toFixed(1)}°（0°=+Z方向、90°=+X方向，前向=(sin yaw, cos yaw)） pitch=${v.pitch.toFixed(1)}°（负=俯视） fov=${v.fov}°`,
    `- 页面：${v.page}｜相机模式：${v.cameraMode || '—'}`,
    `- 当前选中：${rec.selectedId ? '对象 ' + rec.selectedId : '（未选中任何对象）'}`,
  ];
  // 附近对象清单（给 AI 定位"面前有什么"）
  let nearby = [];
  try { nearby = await wl.nearbyOf(v.x, v.z, radius); } catch (e) { /* 查不到就省略 */ }
  if (nearby.length) {
    lines.push('');
    lines.push(`【附近 ${radius}m 内对象】${nearby.length} 个：`);
    for (const o of nearby.slice(0, 15)) {
      const desc = o.description ? `：${o.description}` : '';
      lines.push(`- [${o.id}] ${o.name || '(无名)'}（${o.type}）距 ${o.distance}m${desc}`);
    }
  }
  lines.push('');
  lines.push('下一步：用 selectedId 或附近对象 id 定位，再 object_place(relativeTo=...) / object_describe 等操作（先 draft_begin）。');
  return F.ok(lines.join('\n'));
}

async function view_screenshot(args, ctx) {
  const shot = store.getShot();
  if (!shot || !shot.data) {
    return F.ok('❌ 没有可用的截图。请让用户在世界页点 📸 按钮截一张（≤60 秒内），再调本工具。');
  }
  // MCP image 内容块：让 AI 直接"看见"画面
  return {
    content: [{
      type: 'image',
      data: shot.data,
      mimeType: shot.mimeType || 'image/jpeg',
    }, {
      type: 'text',
      text: `截图时间 ${new Date(shot.at).toLocaleTimeString('zh-CN', { hour12: false })}（≤60s 新鲜）。`,
    }],
  };
}

async function view_capture(args, ctx) {
  let requestId;
  try {
    requestId = store.createCaptureRequest();
  } catch (e) {
    return F.err(e.code || 'CAPTURE_FAILED', e.message);
  }
  try {
    const broadcast = require('../../../builder/realtimeBroadcast');
    await broadcast.captureRequested(requestId);
    // 250ms 轮询结果槽，8s 超时
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const r = store.getCaptureResult(requestId);
      if (r && r.data) {
        return {
          content: [{
            type: 'image',
            data: r.data,
            mimeType: r.mimeType || 'image/jpeg',
          }, {
            type: 'text',
            text: `AI 主动取证截图（${new Date(r.at).toLocaleTimeString('zh-CN', { hour12: false })}）。`,
          }],
        };
      }
      await new Promise((res) => setTimeout(res, 250));
    }
    return F.ok('❌ 截图超时（8s）：没有管理员浏览器响应。请确认世界页已打开、是管理员登录且处于前台，再重试。');
  } catch (e) {
    return F.err(e.code || 'CAPTURE_FAILED', e.message);
  }
}

module.exports = { DEFS, handlers: { view_context, view_screenshot, view_capture } };

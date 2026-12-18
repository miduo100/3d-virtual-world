/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * viewContext.js — 客户端视角信标上报端点（2026-12-16）
 *
 * POST /api/admin/view-context：世界页管理员（玩家 JWT + role==='admin'，即 authenticateToken + isAdmin）；
 * 入参大小上限；只写内存（viewContextStore），不落盘。独立小端点，不塞进现有 WS POSITION_UPDATE。
 */
'use strict';

const express = require('express');
const router = express.Router();
const { authenticateToken, isAdmin } = require('../../middleware/auth');
const store = require('../../builder/viewContextStore');

// 信标 body 大小上限（防滥用；纯 JSON，截图走 P1 独立端点）
router.use(express.json({ limit: '64kb' }));

router.post('/', authenticateToken, isAdmin, (req, res) => {
  const adminUserId = req.userId || (req.user && req.user.userId);
  if (!adminUserId) return res.status(400).json({ ok: false, error: '缺少管理员身份' });
  const view = req.body && req.body.view ? req.body.view : null;
  const selectedId = (req.body && req.body.selectedId) || null;
  // 只收合法字段，防止塞入任意结构
  const clean = {
    view: view ? {
      x: Number(view.x) || 0,
      y: Number(view.y) || 0,
      z: Number(view.z) || 0,
      yaw: Number(view.yaw) || 0,
      pitch: Number(view.pitch) || 0,
      fov: Number(view.fov) || 0,
      page: String(view.page || 'world').slice(0, 20),
      cameraMode: String(view.cameraMode || '').slice(0, 20),
    } : null,
    selectedId: selectedId ? String(selectedId).slice(0, 64) : null,
  };
  store.put(adminUserId, clean);
  res.json({ ok: true, at: new Date().toISOString() });
});

/** POST /api/admin/view-screenshot —— 📸 截图上报（base64 JPEG ≤1.5MB，只留最近 1 张，TTL 60s；可带 requestId 供 view_capture 解析） */
router.post('/screenshot', authenticateToken, isAdmin, express.json({ limit: '2mb' }), (req, res) => {
  const adminUserId = req.userId || (req.user && req.user.userId);
  if (!adminUserId) return res.status(400).json({ ok: false, error: '缺少管理员身份' });
  const data = req.body && req.body.data;
  const mimeType = (req.body && req.body.mimeType) || 'image/jpeg';
  const requestId = (req.body && req.body.requestId) || null;
  if (!data || typeof data !== 'string' || data.length > 2000000) {
    return res.status(400).json({ ok: false, error: '截图数据缺失或超限（≤2MB base64）' });
  }
  if (!mimeType.startsWith('image/')) {
    return res.status(400).json({ ok: false, error: 'mimeType 必须是 image/*' });
  }
  store.putShot(adminUserId, data, mimeType);
  if (requestId) store.resolveCapture(String(requestId), data, mimeType);
  res.json({ ok: true, at: new Date().toISOString() });
});

module.exports = router;

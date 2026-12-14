/**
 * World Feed 路由（2026-12-14）
 *   GET /api/world/feed?sinceChat=&sinceEvent=&limit=
 *   GET /api/world/feed/summary
 *
 * 只读、无鉴权（真人和 AI 都要看，挂载在 /api/world 且**不经过 worldWriteGuard**）。
 * 限流按 IP 每分钟 120 次：面板 15s 轮询 = 4 次/分钟，正常用户碰不到上限；
 * 设这一层只是防止有人拿它当免费轮询接口刷库。
 */

'use strict';

const express = require('express');
const router = express.Router();

const feedService = require('../worldfeed/worldFeedService');

// ==================== 简易 IP 限流 ====================

const WINDOW_MS = 60 * 1000;
const MAX_PER_WINDOW = 120;
const hits = new Map();      // ip -> [ts]

function rateLimit(req, res, next) {
  const ip = (req.headers['x-real-ip'] || req.ip || 'unknown');
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((ts) => now - ts < WINDOW_MS);
  if (list.length >= MAX_PER_WINDOW) {
    res.set('Retry-After', '60');
    return res.status(429).json({ success: false, error: '请求过于频繁，请稍后再试', code: 'FEED_RATE_LIMITED' });
  }
  list.push(now);
  hits.set(ip, list);
  next();
}

// 每分钟清一次空桶（不 unref 会拖住进程退出，这里显式 unref）
setInterval(() => {
  const now = Date.now();
  for (const [ip, list] of hits.entries()) {
    const alive = list.filter((ts) => now - ts < WINDOW_MS);
    if (alive.length) hits.set(ip, alive); else hits.delete(ip);
  }
}, WINDOW_MS).unref();

// ==================== GET /feed ====================

router.get('/feed', rateLimit, async (req, res) => {
  try {
    const result = await feedService.getFeed({
      sinceChat: req.query.sinceChat,
      sinceEvent: req.query.sinceEvent,
      limit: req.query.limit
    });
    res.set('Cache-Control', 'no-store');
    res.json({ success: true, ...result });
  } catch (error) {
    console.error('[WorldFeed] /feed 失败:', error.message);
    res.status(500).json({ success: false, error: '世界动态读取失败', code: 'FEED_FAILED' });
  }
});

// ==================== GET /feed/summary ====================

router.get('/feed/summary', rateLimit, async (req, res) => {
  try {
    const summary = await feedService.getSummary();
    res.set('Cache-Control', 'no-store');
    res.json({ success: true, ...summary });
  } catch (error) {
    console.error('[WorldFeed] /feed/summary 失败:', error.message);
    res.status(500).json({ success: false, error: '世界概况读取失败', code: 'SUMMARY_FAILED' });
  }
});

module.exports = router;

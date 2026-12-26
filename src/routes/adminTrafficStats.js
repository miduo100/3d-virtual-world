/**
 * 管理后台「数据统计」只读聚合接口（隔离式，不影响现有功能）
 *
 * 语义（用户拍板）：
 *   - GET  /api/admin/traffic-insights  → 只读 logs/.insights-cache.json，零计算、零实时查询
 *   - POST /api/admin/traffic-insights  → 跑一次聚合，写独立缓存文件，返回新快照
 *
 * 只读：access-*.log + 只读 SQL；不写 users/orders/任何业务表。
 * 缓存写 logger.LOG_DIR 下独立文件，不进数据库。
 */
const express = require('express');
const fs = require('fs');
const path = require('path');
const logger = require('../services/logger');
const { query } = require('../database/db');

const router = express.Router();

const LOG_DIR = logger.LOG_DIR;
const CACHE_FILE = path.join(LOG_DIR, '.insights-cache.json');
const OVERRIDES_FILE = path.join(LOG_DIR, '.insights-overrides.json');
const THROTTLE_MS = 60 * 1000; // 1 分钟节流

let lastRunAt = 0;

// ── 真人判定口径（按 3002 access 日志真实结构：ts/kind/method/path/status/ms/ip）──

// 世界内交互接口（命中即视为"真进了世界"）
const INTERACTION_PREFIXES = [
  '/api/gameplay',            // server.js:293
  '/api/world-pickups',       // :231
  '/api/world/spatial/around',// :235
  '/api/world/ground-config', // :242
  '/api/geometry-building',   // :264
  '/api/terrain/world'        // :278
];

// 发现端点：只抓这些的多为爬虫/AI 抓取
const DISCOVERY_PATHS = new Set([
  '/', '/robots.txt', '/llms.txt', '/sitemap.xml', '/favicon.ico'
]);
function isDiscoveryPath(p) {
  return DISCOVERY_PATHS.has(p) || p.startsWith('/.well-known/');
}

// 云厂商 / 海外 VPS 段（线上标定，用前几段数字前缀匹配）
const CLOUD_PREFIXES = [
  '35.', '34.', '136.124.', '104.28.', '51.159.', '185.', '95.217.'
];

// 常驻客户端（线上标定的 6 个；可在 overrides 里增减）
const DEFAULT_RESIDENT_IPS = [
  '183.6.45.239', '183.6.117.73', '183.6.45.227',
  '120.196.77.198', '112.94.171.7', '183.6.45.214'
];

function ipPrefix(ip, segs = 3) {
  const parts = String(ip || '').split('.');
  return parts.length >= 4 ? parts.slice(0, segs).join('.') : String(ip || '');
}

function isCloudIp(ip) {
  return CLOUD_PREFIXES.some(pre => String(ip || '').startsWith(pre));
}

/** 一天内请求量是否"整齐且高"（常驻客户端特征：整千附近、日均 2 万+） */
function looksLikeResidentVolume(dayCounts) {
  const vals = Object.values(dayCounts).filter(v => v >= 15000);
  if (vals.length < 2) return false;
  // 多天请求量都接近整千（容差 200）视为机器整齐轮询
  const tidy = vals.filter(v => Math.abs(v - Math.round(v / 1000) * 1000) <= 200);
  return tidy.length / vals.length >= 0.6;
}

// ── 读访问日志 ──

function listAccessFiles(rangeDays) {
  let entries;
  try { entries = fs.readdirSync(LOG_DIR); } catch (e) { return []; }
  // 北京时间今天
  const nowBj = new Date(Date.now() + 8 * 3600 * 1000);
  const todayStr = nowBj.toISOString().slice(0, 10);
  const startMs = nowBj.getTime() - (rangeDays - 1) * 86400000;
  const out = [];
  for (const name of entries) {
    const m = /^access-(\d{4}-\d{2}-\d{2})\.log$/.exec(name);
    if (!m) continue;
    const dayMs = new Date(m[1] + 'T00:00:00Z').getTime();
    if (dayMs < startMs || m[1] > todayStr) continue;
    out.push({ name, day: m[1], file: path.join(LOG_DIR, name) });
  }
  return out.sort((a, b) => a.day.localeCompare(b.day));
}

/** 解析选中的 access 日志，返回逐 IP 聚合 */
function parseAccessLogs(files) {
  const ipMap = new Map();
  // 每个 ip: { req, interaction, discovery, days:Set, dayCounts:{}, first, last }
  const get = (ip) => {
    let o = ipMap.get(ip);
    if (!o) {
      o = { req: 0, interaction: 0, discovery: 0, days: new Set(), dayCounts: {}, first: null, last: null };
      ipMap.set(ip, o);
    }
    return o;
  };

  for (const f of files) {
    let text;
    try { text = fs.readFileSync(f.file, 'utf8'); } catch (e) { continue; }
    for (const line of text.split('\n')) {
      if (!line || line[0] !== '{') continue;
      let row;
      try { row = JSON.parse(line); } catch (e) { continue; }
      const ip = row.ip;
      if (!ip || ip === 'unknown') continue;
      const p = row.path || '';
      const o = get(ip);
      o.req++;
      o.days.add(f.day);
      o.dayCounts[f.day] = (o.dayCounts[f.day] || 0) + 1;
      if (row.ts) {
        if (!o.first || row.ts < o.first) o.first = row.ts;
        if (!o.last || row.ts > o.last) o.last = row.ts;
      }
      if (isDiscoveryPath(p)) o.discovery++;
      if (INTERACTION_PREFIXES.some(pre => p === pre || p.startsWith(pre + '/'))) o.interaction++;
    }
  }
  return ipMap;
}

/** 读管理员登录 IP（自己人）+ 手动校正表 */
function loadSelfAndOverrides() {
  const adminIps = new Set();
  const adminPrefixes = new Set();
  const overrides = { self: [], resident: [], crawler: [], human: [] };
  try {
    // 从 access 日志抓 admin 登录来源 IP（不查业务表，符合只读日志）
    const files = listAccessFiles(7);
    for (const f of files) {
      const text = fs.readFileSync(f.file, 'utf8');
      for (const line of text.split('\n')) {
        if (line.indexOf('/api/admin-auth/login') === -1) continue;
        try {
          const row = JSON.parse(line);
          if (row.ip && row.ip !== 'unknown') {
            adminIps.add(row.ip);
            adminPrefixes.add(ipPrefix(row.ip, 3));
          }
        } catch (e) { /* ignore */ }
      }
    }
  } catch (e) { /* ignore */ }
  try {
    if (fs.existsSync(OVERRIDES_FILE)) {
      const obj = JSON.parse(fs.readFileSync(OVERRIDES_FILE, 'utf8'));
      for (const k of Object.keys(overrides)) {
        if (Array.isArray(obj[k])) overrides[k] = obj[k];
      }
    }
  } catch (e) { /* ignore */ }
  return { adminIps, adminPrefixes, overrides };
}

/** 按优先级分类：自己人 → 常驻 → 爬虫/AI → 真人 */
function classify(ipMap, selfInfo) {
  const { adminIps, adminPrefixes, overrides } = selfInfo;
  const manual = {
    self: new Set(overrides.self),
    resident: new Set(overrides.resident || DEFAULT_RESIDENT_IPS),
    crawler: new Set(overrides.crawler),
    human: new Set(overrides.human)
  };

  const categories = { human: [], resident: [], crawler: [], self: [] };
  const ipRows = [];

  for (const [ip, o] of ipMap.entries()) {
    let cat;
    if (manual.self.has(ip) || adminIps.has(ip) || adminPrefixes.has(ipPrefix(ip, 3))) {
      cat = 'self';
    } else if (manual.resident.has(ip) || looksLikeResidentVolume(o.dayCounts)) {
      cat = 'resident';
    } else if (manual.crawler.has(ip) || isCloudIp(ip) || (o.discovery > 0 && o.interaction === 0)) {
      cat = 'crawler';
    } else if (manual.human.has(ip) || o.interaction > 0) {
      cat = 'human';
    } else {
      // 命中过交互接口之外、且非云段/非发现端点：归入爬虫/AI（保守，宁可少算真人）
      cat = 'crawler';
    }
    categories[cat].push(ip);
    ipRows.push({
      ip,
      category: cat,
      req: o.req,
      interaction: o.interaction,
      days: o.days.size,
      first: o.first,
      last: o.last
    });
  }

  // IP 明细：请求数降序 Top 50
  const topIps = ipRows.sort((a, b) => b.req - a.req).slice(0, 50);
  return {
    // 四拨独立 IP 数
    composition: {
      human: categories.human.length,
      resident: categories.resident.length,
      crawler: categories.crawler.length,
      self: categories.self.length
    },
    humanIps: categories.human,
    topIps
  };
}

// ── 只读 SQL 聚合 ──

async function queryWorldStats() {
  const stats = {
    users: (await query('SELECT COUNT(*) as count FROM users')).rows[0],
    characters: (await query('SELECT COUNT(*) as count FROM characters')).rows[0],
    buildings: (await query('SELECT COUNT(*) as count FROM generated_buildings WHERE status = $1', ['completed'])).rows[0],
    portals: (await query('SELECT COUNT(*) as count FROM portals')).rows[0],
    remoteWorlds: (await query(`
      SELECT COUNT(DISTINCT target_world_url) as count
      FROM portals WHERE portal_type = 'remote' AND target_world_url IS NOT NULL
    `)).rows[0],
    totalTeleports: (await query('SELECT COUNT(*) as count FROM portal_logs')).rows[0],
    todayTeleports: (await query(`SELECT COUNT(*) as count FROM portal_logs WHERE DATE(used_at) = CURRENT_DATE`)).rows[0]
  };
  let online = { total: 0, guest: 0, user: 0 };
  try {
    const wsServer = require('../websocket/wsServer');
    if (typeof wsServer.getOnlineStats === 'function') online = wsServer.getOnlineStats();
  } catch (e) { /* WS 未初始化 */ }

  let visitor = { today: { sessions: 0, uv: 0, guest_uv: 0, user_uv: 0 }, avg: { guest: {}, user: {} }, windowDays: 7 };
  try {
    const visitorStats = require('../services/visitorStats');
    const vs = await visitorStats.getStats(7);
    visitor = { today: vs.today, avg: vs.avg, windowDays: vs.windowDays };
  } catch (e) { /* 访客统计不可用 */ }

  return { stats, online, visitor };
}

async function queryLoginAnomalies(rangeDays) {
  const r = await query(
    `SELECT
       COUNT(*)::int AS fail_count,
       COUNT(DISTINCT username)::int AS distinct_accounts,
       COUNT(DISTINCT ip_address)::int AS distinct_ips
     FROM login_attempts
     WHERE reason = 'username_not_found'
       AND created_at >= NOW() - make_interval(days => $1::int)`,
    [rangeDays]
  );
  const accounts = await query(
    `SELECT username, COUNT(*)::int AS cnt
     FROM login_attempts
     WHERE reason = 'username_not_found'
       AND created_at >= NOW() - make_interval(days => $1::int)
     GROUP BY username ORDER BY cnt DESC LIMIT 20`,
    [rangeDays]
  );
  const ips = await query(
    `SELECT ip_address, COUNT(*)::int AS cnt
     FROM login_attempts
     WHERE reason = 'username_not_found'
       AND ip_address IS NOT NULL
       AND created_at >= NOW() - make_interval(days => $1::int)
     GROUP BY ip_address HAVING COUNT(*) > 1 ORDER BY cnt DESC LIMIT 20`,
    [rangeDays]
  );
  return {
    failCount: r.rows[0].fail_count,
    distinctAccounts: r.rows[0].distinct_accounts,
    distinctIps: r.rows[0].distinct_ips,
    topAccounts: accounts.rows.map(x => ({ username: x.username, count: x.cnt })),
    repeatedIps: ips.rows.map(x => ({ ip: x.ip_address, count: x.cnt }))
  };
}

async function queryFunnel(rangeDays, humanIps) {
  const [reg, login, orders] = await Promise.all([
    query(`SELECT COUNT(*)::int AS cnt FROM users WHERE created_at >= NOW() - make_interval(days => $1::int)`, [rangeDays]),
    query(`SELECT COUNT(*)::int AS cnt FROM login_attempts WHERE success = true AND target_type = 'user' AND created_at >= NOW() - make_interval(days => $1::int)`, [rangeDays]),
    query(`SELECT COUNT(*)::int AS cnt FROM orders WHERE created_at >= NOW() - make_interval(days => $1::int)`, [rangeDays])
  ]);
  return {
    humanVisitors: humanIps.length, // 真人访客（独立 IP，来自日志分类）
    registrations: reg.rows[0].cnt,
    successfulLogins: login.rows[0].cnt,
    orders: orders.rows[0].cnt
  };
}

/** 按天趋势：真人 IP 与机器 IP 两条曲线 */
function dailyTrend(files, selfInfo) {
  const daySet = new Map(); // day -> { human:Set, machine:Set }
  const { adminIps, adminPrefixes, overrides } = selfInfo;
  const resident = new Set(overrides.resident || DEFAULT_RESIDENT_IPS);
  const crawlerManual = new Set(overrides.crawler);

  for (const f of files) {
    let text;
    try { text = fs.readFileSync(f.file, 'utf8'); } catch (e) { continue; }
    const bucket = { human: new Set(), machine: new Set() };
    for (const line of text.split('\n')) {
      if (!line || line[0] !== '{') continue;
      let row; try { row = JSON.parse(line); } catch (e) { continue; }
      const ip = row.ip, p = row.path || '';
      if (!ip || ip === 'unknown') continue;
      const isSelf = adminIps.has(ip) || adminPrefixes.has(ipPrefix(ip, 3)) || (overrides.self || []).includes(ip);
      if (isSelf) continue;
      const isMachine = resident.has(ip) || crawlerManual.has(ip) || isCloudIp(ip)
        || (isDiscoveryPath(p) && !INTERACTION_PREFIXES.some(pre => p.startsWith(pre)));
      (isMachine ? bucket.machine : bucket.human).add(ip);
    }
    daySet.set(f.day, { human: bucket.human.size, machine: bucket.machine.size });
  }
  return Array.from(daySet.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([day, v]) => ({ day, human: v.human, machine: v.machine }));
}

// ── 聚合入口 ──

async function buildSnapshot(rangeDays) {
  const files = listAccessFiles(rangeDays);
  const selfInfo = loadSelfAndOverrides();
  const ipMap = parseAccessLogs(files);
  const cls = classify(ipMap, selfInfo);
  const [world, anomalies, funnel] = await Promise.all([
    queryWorldStats(),
    queryLoginAnomalies(rangeDays),
    queryFunnel(rangeDays, cls.humanIps)
  ]);
  return {
    generatedAt: new Date().toISOString(),
    rangeDays,
    logDaysCovered: files.length,
    retentionDays: logger.RETENTION_DAYS.access,
    worldStats: {
      users: world.stats.users.count,
      characters: world.stats.characters.count,
      buildings: world.stats.buildings.count,
      portals: world.stats.portals.count,
      remoteWorlds: world.stats.remoteWorlds.count,
      totalTeleports: world.stats.totalTeleports.count,
      todayTeleports: world.stats.todayTeleports.count,
      online: world.online,
      todayVisitors: world.visitor.today,
      avgStay: world.visitor.avg
    },
    composition: cls.composition,
    anomalies,
    funnel,
    topIps: cls.topIps,
    dailyTrend: dailyTrend(files, selfInfo)
  };
}

function readCache() {
  try {
    if (!fs.existsSync(CACHE_FILE)) return null;
    return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
  } catch (e) { return null; }
}

function writeCache(data) {
  const tmp = CACHE_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, CACHE_FILE);
}

// ── 路由（鉴权由 server.js 挂载时提供）──

// GET：只读缓存，零计算、零实时查询
router.get('/', (req, res) => {
  const cache = readCache();
  if (!cache) return res.json({ empty: true });
  res.json({ empty: false, ...cache });
});

// POST：跑一次完整聚合并写缓存；1 分钟节流；失败保留上次有效缓存
router.post('/', async (req, res) => {
  const now = Date.now();
  const allowed = [1, 7, 30];
  const rangeDays = allowed.includes(Number(req.body && req.body.rangeDays))
    ? Number(req.body.rangeDays) : 7;

  if (now - lastRunAt < THROTTLE_MS) {
    const cache = readCache();
    return res.json({ throttled: true, empty: !cache, ...(cache || {}) });
  }

  try {
    const snapshot = await buildSnapshot(rangeDays);
    writeCache(snapshot);
    lastRunAt = Date.now();
    res.json({ empty: false, throttled: false, ...snapshot });
  } catch (e) {
    console.error('[adminTrafficStats] 聚合失败:', e);
    const cache = readCache();
    res.status(500).json({
      error: '统计聚合失败，已保留上次结果: ' + e.message,
      empty: !cache,
      ...(cache || {})
    });
  }
});

module.exports = router;

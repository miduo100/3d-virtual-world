/**
 * 管理后台「数据统计」只读聚合接口（隔离式，不影响现有功能）
 *
 * 语义（用户拍板）：
 *   - GET  /api/admin/traffic-insights  → 只读缓存概览（/details 按同一快照筛选、分页）
 *   - POST /api/admin/traffic-insights  → 跑一次聚合，写独立缓存文件，返回新快照
 *
 * 只读：access-*.log + 只读 SQL；不写 users/orders/任何业务表。
 * 缓存写 logger.LOG_DIR 下独立文件，不进数据库。
 */
const express = require('express');
const fs = require('fs');
const readline = require('readline');
const path = require('path');
const logger = require('../services/logger');
const { query } = require('../database/db');
const { paging } = require('../utils/adminPagination');

const router = express.Router();

const LOG_DIR = logger.LOG_DIR;
const CACHE_FILE = path.join(LOG_DIR, '.insights-cache.json');
const OVERRIDES_FILE = path.join(LOG_DIR, '.insights-overrides.json');
const THROTTLE_MS = 60 * 1000; // 1 分钟节流

let lastRunAt = 0;
let refreshing = false;
const BJ_MS = 8 * 3600000;
const DAY_MS = 86400000;
const dayInBeijing = ms => new Date(ms + BJ_MS).toISOString().slice(0, 10);

// 所有分区使用同一截止时间。日期边界显式带上 +08，数据库按存储列的时区处理。
function periodFor(rangeDays, now) {
  const startDate = dayInBeijing(now - (rangeDays - 1) * DAY_MS);
  const endDate = dayInBeijing(now);
  const generatedAt = new Date(now).toISOString();
  return {
    rangeDays, startDate, endDate, generatedAt,
    bounds: [startDate + 'T00:00:00+08:00', generatedAt],
    today: [endDate + 'T00:00:00+08:00', generatedAt]
  };
}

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

// logger 以服务器本地日期轮转，统计以每条日志的时间戳按北京时间归日。
// 多取相邻文件，兼容非东八区服务器；内部 IP 仍用近 7 天的管理员登录判断。
async function parseAccessLogs(period) {
  const ipMap = new Map();
  const covered = new Set();
  const adminIps = new Set();
  const adminPrefixes = new Set();
  const overrides = { self: [], resident: DEFAULT_RESIDENT_IPS, crawler: [], human: [] };
  try {
    const obj = JSON.parse(await fs.promises.readFile(OVERRIDES_FILE, 'utf8'));
    for (const k of Object.keys(overrides)) {
      if (Array.isArray(obj[k])) overrides[k] = obj[k];
    }
  } catch (e) { /* 可选手工校正 */ }
  const cutoff = Date.parse(period.generatedAt);
  const adminStart = dayInBeijing(cutoff - 6 * DAY_MS);
  const first = dayInBeijing(cutoff - Math.max(7, period.rangeDays) * DAY_MS);
  const last = dayInBeijing(cutoff + DAY_MS);
  for (const name of await fs.promises.readdir(LOG_DIR)) {
    const m = /^access-(\d{4}-\d{2}-\d{2})\.log$/.exec(name);
    if (!m || m[1] < first || m[1] > last) continue;
    const stream = fs.createReadStream(path.join(LOG_DIR, name), { encoding: 'utf8' });
    const lines = readline.createInterface({ input: stream, crlfDelay: Infinity });
    for await (const line of lines) {
      if (line[0] !== '{') continue;
      let row;
      try { row = JSON.parse(line); } catch (e) { continue; }
      const ms = Date.parse(row.ts);
      if (ms > cutoff) continue;
      const day = Number.isFinite(ms) ? dayInBeijing(ms) : m[1];
      if (day > period.endDate) continue;
      if (day >= period.startDate) covered.add(day);
      const ip = row.ip;
      if (typeof ip !== 'string' || !ip || ip === 'unknown') continue;
      const p = typeof row.path === 'string' ? row.path : '';
      if (day >= adminStart && p === '/api/admin-auth/login') {
        adminIps.add(ip);
        adminPrefixes.add(ipPrefix(ip));
      }
      if (day < period.startDate) continue;
      let o = ipMap.get(ip);
      if (!o) {
        o = { req: 0, interaction: 0, discovery: 0, dayCounts: {}, first: null, last: null };
        ipMap.set(ip, o);
      }
      o.req++;
      o.dayCounts[day] = (o.dayCounts[day] || 0) + 1;
      if (Number.isFinite(ms)) {
        if (o.first === null || ms < o.first) o.first = ms;
        if (o.last === null || ms > o.last) o.last = ms;
      }
      if (isDiscoveryPath(p)) o.discovery++;
      if (INTERACTION_PREFIXES.some(pre => p === pre || p.startsWith(pre + '/'))) o.interaction++;
    }
  }
  return { ipMap, adminIps, adminPrefixes, overrides, logDays: Array.from(covered).sort() };
}

/** 按优先级分类：自己人 → 常驻 → 爬虫/AI → 真人 */
function classify({ ipMap, adminIps, adminPrefixes, overrides, logDays }) {
  const days = new Map(logDays.map(day => [day, { day, human: 0, machine: 0 }]));
  const manual = {
    self: new Set(overrides.self),
    resident: new Set(overrides.resident || DEFAULT_RESIDENT_IPS),
    crawler: new Set(overrides.crawler),
    human: new Set(overrides.human)
  };

  const composition = { human: 0, resident: 0, crawler: 0, self: 0 };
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
    composition[cat]++;
    const seen = Object.keys(o.dayCounts);
    // 日趋势与概览共用分类，每个 IP 每天最多落入一组，排除内部 IP。
    if (cat !== 'self') {
      for (const day of seen) days.get(day)[cat === 'human' ? 'human' : 'machine']++;
    }
    ipRows.push({
      ip, category: cat, req: o.req, interaction: o.interaction, days: seen.length,
      first: o.first == null ? null : new Date(o.first).toISOString(),
      last: o.last == null ? null : new Date(o.last).toISOString()
    });
  }
  ipRows.sort((a, b) => b.req - a.req || a.ip.localeCompare(b.ip));
  return { composition, ipRows, dailyTrend: Array.from(days.values()), logDays };
}

// ── 只读 SQL 聚合 ──

async function queryWorldStats(period) {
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
    todayTeleports: (await query(
      'SELECT COUNT(*) as count FROM portal_logs WHERE used_at BETWEEN $1::timestamptz AND $2::timestamptz',
      period.today
    )).rows[0]
  };
  let online = null; // 未初始化时不能把未知人数显示为 0。
  try {
    const wsServer = require('../websocket/wsServer');
    if (typeof wsServer.getOnlineStats === 'function') online = wsServer.getOnlineStats();
  } catch (e) { /* WS 未初始化 */ }

  // 不调用 visitorStats.getStats：该方法会回写超时会话，并使用滚动天数。
  const todayVisitors = (await query(
    `SELECT COUNT(*)::int AS sessions, COUNT(DISTINCT session_key)::int AS uv,
       (COUNT(DISTINCT session_key) FILTER (WHERE visitor_type = 'guest'))::int AS guest_uv,
       (COUNT(DISTINCT session_key) FILTER (WHERE visitor_type = 'user'))::int AS user_uv
     FROM visitor_sessions WHERE entered_at BETWEEN $1::timestamptz AND $2::timestamptz`,
    period.today
  )).rows[0];
  const avg = await query(
    `SELECT visitor_type, COUNT(*)::int AS closed,
       ROUND(AVG(duration_sec))::int AS avg_sec,
       ROUND(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY duration_sec))::int AS median_sec
     FROM visitor_sessions
     WHERE entered_at BETWEEN $1::timestamptz AND $2::timestamptz
       AND left_at <= $2::timestamptz AND duration_sec >= 10
     GROUP BY visitor_type`,
    period.bounds
  );
  const avgStay = { guest: {}, user: {} };
  for (const row of avg.rows) {
    avgStay[row.visitor_type] = { avgSec: row.avg_sec, medianSec: row.median_sec, closed: row.closed };
  }
  return {
    ...Object.fromEntries(Object.entries(stats).map(([k, v]) => [k, v.count])),
    online, todayVisitors, avgStay
  };
}

const IN_PERIOD = 'created_at BETWEEN $1::timestamptz AND $2::timestamptz';

async function queryLoginAnomalies(bounds) {
  // 一次读取两个维度，各自的完整排行只保存在受保护的服务器快照中。
  const { rows } = await query(
    `SELECT username, ip_address, COUNT(*)::int AS cnt
     FROM login_attempts WHERE reason = 'username_not_found' AND ${IN_PERIOD}
     GROUP BY GROUPING SETS ((username), (ip_address))
     ORDER BY cnt DESC, username, ip_address`, bounds);
  const accounts = [], repeatedIps = [];
  let failCount = 0, distinctIps = 0;
  for (const row of rows) {
    if (row.username != null) {
      failCount += row.cnt;
      accounts.push({ username: row.username, count: row.cnt });
    } else if (row.ip_address != null) {
      distinctIps++;
      if (row.cnt > 1) repeatedIps.push({ ip: row.ip_address, count: row.cnt });
    }
  }
  return {
    accounts, repeatedIps,
    summary: {
      failCount, distinctAccounts: accounts.length, distinctIps,
      topAccounts: accounts.slice(0, 20), repeatedIps: repeatedIps.slice(0, 20)
    }
  };
}

async function queryBusiness(bounds, humanVisitors) {
  const [reg, login, orders] = await Promise.all([
    query(`SELECT COUNT(*)::int AS cnt FROM users WHERE ${IN_PERIOD}`, bounds),
    query(`SELECT COUNT(*)::int AS cnt FROM login_attempts WHERE success = true AND target_type = 'user' AND ${IN_PERIOD}`, bounds),
    query(`SELECT COUNT(*)::int AS cnt FROM orders WHERE ${IN_PERIOD}`, bounds)
  ]);
  return {
    humanVisitors, registrations: reg.rows[0].cnt,
    successfulLogins: login.rows[0].cnt, orders: orders.rows[0].cnt
  };
}

async function buildSnapshot(rangeDays, now) {
  const period = periodFor(rangeDays, now);
  const { ipRows, composition, dailyTrend, logDays } = classify(await parseAccessLogs(period));
  const [worldStats, failures, funnel] = await Promise.all([
    queryWorldStats(period), queryLoginAnomalies(period.bounds),
    queryBusiness(period.bounds, composition.human)
  ]);
  return {
    generatedAt: period.generatedAt, rangeDays, startDate: period.startDate, endDate: period.endDate,
    logDays, logDaysCovered: logDays.length, retentionDays: logger.RETENTION_DAYS.access,
    worldStats, composition, anomalies: failures.summary, funnel, dailyTrend,
    topIps: ipRows.slice(0, 50),
    details: { ips: ipRows, accounts: failures.accounts, repeatedIps: failures.repeatedIps }
  };
}

// 整份快照原子替换，概览与明细不会跨批次。翻页时避免反复解析大文件。
let cached;
async function readCache() {
  try {
    const stat = await fs.promises.stat(CACHE_FILE);
    const key = [stat.ino, stat.mtimeMs, stat.size].join(':');
    if (cached?.key === key) return cached.data;
    const data = JSON.parse(await fs.promises.readFile(CACHE_FILE, 'utf8'));
    cached = { key, data };
    return data;
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

async function writeCache(data) {
  const tmp = CACHE_FILE + '.tmp';
  await fs.promises.writeFile(tmp, JSON.stringify(data), { encoding: 'utf8', mode: 0o600 });
  await fs.promises.rename(tmp, CACHE_FILE);
  cached = null;
}

function overview(data) {
  if (!data) return { empty: true };
  const { details, ...summary } = data;
  return { ...summary, empty: false, detailsAvailable: !!details };
}

// 鉴权由 server.js 在 /api/admin/traffic-insights 统一提供，所有接口禁止共享缓存。
router.use((req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});

router.get('/', async (req, res) => {
  try {
    res.json(overview(await readCache()));
  } catch (e) {
    res.status(500).json({ error: 'CACHE_READ_FAILED' });
  }
});

router.get('/details', async (req, res) => {
  const { kind, generatedAt, category = '' } = req.query;
  if (!['ips', 'accounts', 'repeatedIps'].includes(kind) ||
      !['', 'human', 'resident', 'crawler', 'self'].includes(category)) {
    return res.status(400).json({ error: 'INVALID_FILTER' });
  }
  try {
    const data = await readCache();
    if (!data || data.generatedAt !== generatedAt) {
      return res.status(409).json({ error: 'SNAPSHOT_CHANGED' });
    }
    // 旧版快照未保存全量明细，只能查询已有排行，不能将它当成全部结果。
    const legacy = { ips: data.topIps, accounts: data.anomalies?.topAccounts, repeatedIps: data.anomalies?.repeatedIps };
    const all = data.details?.[kind] || legacy[kind] || [];
    const term = String(req.query.search || '').trim().toLowerCase().slice(0, 100);
    const filtered = !term && !category ? all : all.filter(row =>
      (!category || row.category === category) &&
      (!term || String(row.ip || row.username || '').toLowerCase().includes(term))
    );
    const { page: requested, pageSize } = paging(req.query);
    const total = filtered.length;
    const page = Math.min(requested, Math.ceil(total / pageSize) || 1);
    const offset = (page - 1) * pageSize;
    res.json({
      generatedAt, page, pageSize, total, partial: !data.details,
      rows: filtered.slice(offset, offset + pageSize)
    });
  } catch (e) {
    res.status(500).json({ error: 'CACHE_READ_FAILED' });
  }
});

router.post('/', async (req, res) => {
  const now = Date.now();
  const requested = Number(req.body?.rangeDays);
  const rangeDays = [1, 7, 30].includes(requested) ? requested : 7;
  if (refreshing || now - lastRunAt < THROTTLE_MS) {
    return res.status(429).json({ error: 'REFRESH_THROTTLED' });
  }
  refreshing = true;
  try {
    const snapshot = await buildSnapshot(rangeDays, now);
    await writeCache(snapshot);
    lastRunAt = Date.now();
    res.json(overview(snapshot));
  } catch (e) {
    console.error('[adminTrafficStats] 聚合失败:', e);
    res.status(500).json({ error: 'SNAPSHOT_FAILED' });
  } finally {
    refreshing = false;
  }
});

module.exports = router;

// 管理 MCP 与后台共用日志分类口径。只缓存聚合数字，不返回原始 IP、不改后台快照。
const trafficByRange = new Map();
let readingTraffic;
module.exports.readTraffic = async function readTraffic(days) {
  if (![1, 7, 30].includes(days)) throw new RangeError('INVALID_RANGE');
  const now = Date.now();
  const latestTraffic = trafficByRange.get(days);
  if (latestTraffic && now - Date.parse(latestTraffic.generatedAt) < THROTTLE_MS
      && latestTraffic.endDate === dayInBeijing(now)) return latestTraffic;
  if (readingTraffic) {
    if (readingTraffic.days === days) return readingTraffic.promise;
    throw Object.assign(new Error('REFRESH_THROTTLED'), { code: 'REFRESH_THROTTLED' });
  }
  const period = periodFor(days, now);
  const promise = parseAccessLogs(period).then(raw => {
    const { composition, dailyTrend, logDays, ipRows } = classify(raw);
    const summary = {
      generatedAt: period.generatedAt, rangeDays: days, startDate: period.startDate, endDate: period.endDate,
      retentionDays: logger.RETENTION_DAYS.access, logDaysCovered: logDays.length, logDays,
      requestsWithIp: ipRows.reduce((sum, row) => sum + row.req, 0),
      composition, dailyTrend
    };
    trafficByRange.set(days, summary);
    return summary;
  });
  readingTraffic = { days, promise };
  try { return await promise; } finally { readingTraffic = null; }
};

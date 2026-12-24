/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 */
/**
 * routes/sceneAdmin.js — 后台「AI 作品接入」管理接口（挂在 /api/admin/scenes）
 *
 * 全部要管理员令牌（authenticateAdminToken）。
 *   GET    /                 场景列表（含存档/榜单/共享条数）+ 当前首页运行项
 *   POST   /                 上传作品 zip（multipart: file + slug + name + authMode + kind [+ overwrite=1]）
 *                            解压到 public/scenes/<slug>/，自动找入口 index.html、自动插 SDK 一行
 *   PUT    /active           设置首页运行项 { scene: 'genesis' | <slug> }
 *   PUT    /:slug            改名 / 改 authMode / 启停
 *   DELETE /:slug            删除场景（连带清云端数据与文件目录）
 *
 * 安全（照抄 modelBundleUpload.js 的 Zip Slip 防护思路）：
 *   - 路径必须相对、不含 ..、不带盘符；解压前先把所有条目校验一遍，任一非法就整包拒绝
 *   - 禁止可执行/服务端脚本扩展名；限制文件数、单文件大小、总解压体积
 */
const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const crypto = require('crypto');
const multer = require('multer');
const AdmZip = require('adm-zip');

const { query } = require('../database/db');
const { authenticateAdminToken } = require('../middleware/adminAuth');
const sceneStore = require('../services/sceneStore');
const sceneWs = require('../websocket/sceneWsServer');   // P2.5：运行时在场人数（内存值）
const { spawn } = require('child_process');              // P2.5：无头体检子进程

const PUBLIC_DIR = path.join(__dirname, '..', '..', 'public');
const SCENES_DIR = path.join(PUBLIC_DIR, 'scenes');
const TMP_UPLOAD_DIR = path.join(__dirname, '..', '..', 'uploads', '_tmp_scene_zip');
const TMP_EXTRACT_DIR = path.join(__dirname, '..', '..', 'uploads', '_tmp_scene_extract');

const MAX_ZIP_BYTES = 200 * 1024 * 1024;      // 上传 zip 上限 200MB（与生产 Nginx client_max_body_size 200m 对齐；旧值 300MB 会在生产 413）
const MAX_TOTAL_UNZIPPED = 500 * 1024 * 1024; // 解压后总大小上限 500MB
const MAX_ENTRY_BYTES = 200 * 1024 * 1024;    // 单文件上限 200MB
const MAX_FILES = 5000;

const BLOCKED_EXT = new Set([
  '.php', '.phtml', '.php3', '.php4', '.php5', '.phar', '.jsp', '.jspx', '.asp', '.aspx',
  '.cgi', '.pl', '.py', '.rb', '.sh', '.bash', '.bat', '.cmd', '.ps1', '.vbs',
  '.exe', '.msi', '.dll', '.so', '.jar', '.com', '.scr', '.node',
]);
const BLOCKED_NAMES = new Set(['.htaccess', '.user.ini', 'web.config', '.env']);

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      fsp.mkdir(TMP_UPLOAD_DIR, { recursive: true }).then(() => cb(null, TMP_UPLOAD_DIR)).catch(cb);
    },
    filename: (req, file, cb) => {
      cb(null, `scene-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.zip`);
    },
  }),
  limits: { fileSize: MAX_ZIP_BYTES, files: 1 },
});

router.use(authenticateAdminToken);

// ==================== 工具 ====================

async function existsFile(p) {
  try { const st = await fsp.stat(p); return st.isFile(); } catch (e) { return false; }
}

async function dirStats(dir) {
  let files = 0;
  let bytes = 0;
  async function walk(d) {
    const items = await fsp.readdir(d, { withFileTypes: true });
    for (const it of items) {
      const p = path.join(d, it.name);
      if (it.isDirectory()) await walk(p);
      else if (it.isFile()) { files++; try { bytes += (await fsp.stat(p)).size; } catch (e) { /* ignore */ } }
    }
  }
  await walk(dir);
  return { files, bytes };
}

/** 在解压目录里找入口 index.html 所在目录（兼容 zip 多套一层文件夹） */
async function findEntryRoot(dir) {
  if (await existsFile(path.join(dir, 'index.html'))) return { root: dir };

  let topDirs = [];
  try {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    topDirs = entries.filter((e) => e.isDirectory()).map((e) => e.name);
  } catch (e) { /* ignore */ }

  const candidates = [];
  for (const d of topDirs) {
    if (await existsFile(path.join(dir, d, 'index.html'))) candidates.push(path.join(dir, d));
  }
  if (candidates.length === 1) return { root: candidates[0] };
  if (candidates.length > 1) return { error: '压缩包里找到多个 index.html 入口，无法确定要哪个作品；请只打包一个作品（把它的 index.html 放在 zip 根目录或第一层文件夹）' };

  // 再往下一层找（如 a/b/index.html）
  const deep = [];
  for (const d of topDirs) {
    let subs = [];
    try { subs = await fsp.readdir(path.join(dir, d), { withFileTypes: true }); } catch (e) { /* ignore */ }
    for (const s of subs) {
      if (!s.isDirectory()) continue;
      const p = path.join(dir, d, s.name);
      if (await existsFile(path.join(p, 'index.html'))) deep.push(p);
    }
  }
  if (deep.length === 1) return { root: deep[0] };
  if (deep.length > 1) return { error: '压缩包里找到多个 index.html 入口，无法确定要哪个作品；请把作品的 index.html 放到 zip 根目录' };
  return { error: '压缩包里没有找到入口 index.html。请确认：① 传的是构建好的静态成品（不是源码包）；② index.html 在压缩包根目录或第一层文件夹里' };
}

/** 在 index.html 里插入 SDK 引用（已存在则不动）；插在 <head> 之后，保证早于作品脚本执行 */
async function injectSdkTag(indexHtmlPath) {
  let html = await fsp.readFile(indexHtmlPath, 'utf8');
  if (/genesis-sdk\.js/i.test(html)) return false;
  const tag = '<script src="/sdk/genesis-sdk.js"></script>';
  const headMatch = html.match(/<head[^>]*>/i);
  if (headMatch) {
    const at = headMatch.index + headMatch[0].length;
    html = html.slice(0, at) + '\n  ' + tag + html.slice(at);
  } else {
    const scriptMatch = html.match(/<script[^>]*>/i);
    if (scriptMatch) html = html.slice(0, scriptMatch.index) + tag + '\n' + html.slice(scriptMatch.index);
    else html = tag + '\n' + html;
  }
  await fsp.writeFile(indexHtmlPath, html, 'utf8');
  return true;
}

function safeRelPath(entryName) {
  const raw = String(entryName || '').replace(/\\/g, '/');
  if (!raw || raw.startsWith('/') || /^[a-zA-Z]:/.test(raw)) return null;
  const segs = [];
  for (const seg of raw.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') return null;
    segs.push(seg);
  }
  if (!segs.length) return null;
  return segs.join('/');
}

/** 疑似“源码入口”启发式（只用于给管理员提醒，不拦上传）：引用了外部模块/importmap 或裸模块名 */
function sourceEntryHints(html) {
  const hints = [];
  try {
    if (/from\s+['"]three['"]/.test(html) || /from\s+['"]three\//.test(html)) hints.push('引用了未打包的 three 模块');
    // module 脚本 src：Vite 构建产物是 `<script type="module" crossorigin src="./assets/xxx.js">`，
    // 带 crossorigin 属性；不带 crossorigin 的 module src 才是「源码入口」（如 vite dev 的 /src/main.js）。
    const moduleSrc = html.match(/<script[^>]+type=["']module["'][^>]+src=["']([^"']+)["']/i);
    if (moduleSrc && !/crossorigin/i.test(moduleSrc[0])) hints.push('入口用 <script type="module" src> 引外部模块（未打包）');
    if (/type=["']importmap["']/i.test(html)) hints.push('使用 importmap');
  } catch (e) { /* ignore */ }
  return hints;
}

/** 检测作品对 WebGPU 的依赖级别（只用于提醒，不拦上传）：
 *  'hard' = 显式调用 WebGPU.isAvailable 且禁止 WebGL 回退（旧浏览器打不开）
 *  'soft' = 用了 WebGPURenderer 但无显式拦截（可能自动回退 WebGL2）
 *  null   = 与 WebGPU 无关 */
function detectWebgpuRequirement(html) {
  const s = String(html || '');
  if (!/WebGPURenderer|three\/webgpu|navigator\.gpu|WebGPU\.isAvailable/.test(s)) return null;
  return (/WebGPU\.isAvailable|WebGPU\.getErrorMessage|No WebGPU support/i.test(s)) ? 'hard' : 'soft';
}

// 扫描作品源码是否调用 Genesis.reward.request（支持 SDK 直接调用或解构别名）
// 只扫文本类源码文件，跳过二进制/资源/大文件，避免读爆内存；找不到返回 false
const REWARD_SOURCE_EXT = new Set(['.html', '.htm', '.js', '.mjs', '.cjs', '.ts', '.jsx', '.tsx', '.json', '.txt']);
const REWARD_CALL_RE = /reward\s*\.\s*request\s*\(|GenesisPickup|genesis-pickup/i;
const RULE_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
// 从源码里提取实际调用的 ruleKey：reward.request('key') 与 points/REWARD_POINTS 对象里的键
const RULE_KEY_CALL_RE = /\.reward\s*\.\s*request\s*\(\s*['"]([a-z0-9][a-z0-9_-]{0,47})['"]/g;
const RULE_KEY_OBJ_RE = /(?:points|REWARD_POINTS)\s*:\s*\{([\s\S]{0,6000}?)\}/g;
const RULE_KEY_PROP_RE = /['"]([a-z0-9][a-z0-9_-]{0,47})['"]\s*:\s*\{[^}]*\b(?:x|radius)\b/g;

async function extractRuleKeys(dir) {
  const found = new Set();
  const MAX_SCAN = 400;
  const MAX_FILE_BYTES = 12 * 1024 * 1024;
  let scanned = 0;
  async function walk(d) {
    let entries;
    try { entries = await fsp.readdir(d, { withFileTypes: true }); } catch (e) { return; }
    for (const ent of entries) {
      if (scanned >= MAX_SCAN) return;
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === 'node_modules' || ent.name === '.git') continue;
        await walk(full);
      } else if (ent.isFile()) {
        const ext = path.extname(ent.name).toLowerCase();
        if (!REWARD_SOURCE_EXT.has(ext)) continue;
        try {
          const st = await fsp.stat(full);
          if (st.size > MAX_FILE_BYTES) continue;
          const txt = await fsp.readFile(full, 'utf8');
          scanned++;
          let m;
          RULE_KEY_CALL_RE.lastIndex = 0;
          while ((m = RULE_KEY_CALL_RE.exec(txt))) if (RULE_KEY_RE.test(m[1])) found.add(m[1]);
          RULE_KEY_OBJ_RE.lastIndex = 0;
          while ((m = RULE_KEY_OBJ_RE.exec(txt))) {
            const block = m[1];
            let p;
            RULE_KEY_PROP_RE.lastIndex = 0;
            while ((p = RULE_KEY_PROP_RE.exec(block))) if (RULE_KEY_RE.test(p[1])) found.add(p[1]);
          }
        } catch (e) { /* 单文件读失败跳过 */ }
      }
    }
  }
  await walk(dir);
  return [...found];
}

async function dirHasRewardRequest(dir) {
  const MAX_SCAN = 400;           // 最多扫 400 个源码文件
  const MAX_FILE_BYTES = 12 * 1024 * 1024; // 单文件超 12MB 跳过（多为内联资源）
  let scanned = 0;
  async function walk(d) {
    let entries;
    try { entries = await fsp.readdir(d, { withFileTypes: true }); } catch (e) { return false; }
    for (const ent of entries) {
      if (scanned >= MAX_SCAN) return false;
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === 'node_modules' || ent.name === '.git') continue;
        if (await walk(full)) return true;
      } else if (ent.isFile()) {
        const ext = path.extname(ent.name).toLowerCase();
        if (!REWARD_SOURCE_EXT.has(ext)) continue;
        try {
          const st = await fsp.stat(full);
          if (st.size > MAX_FILE_BYTES) continue;
          const txt = await fsp.readFile(full, 'utf8');
          scanned++;
          if (REWARD_CALL_RE.test(txt)) return true;
        } catch (e) { /* 单文件读失败跳过 */ }
      }
    }
    return false;
  }
  return walk(dir);
}

function isSkippable(rel) {
  const segs = rel.split('/');
  if (segs.some((s) => s === '__MACOSX')) return true;
  const base = segs[segs.length - 1];
  return base === '.DS_Store' || base === 'Thumbs.db';
}

// ==================== 列表 ====================

router.get('/', async (req, res) => {
  try {
    const r = await query(`
      SELECT s.*,
        (SELECT COUNT(*)::int FROM scene_saves  v WHERE v.app_id = s.app_id) AS saves_count,
        (SELECT COUNT(*)::int FROM scene_scores v WHERE v.app_id = s.app_id) AS scores_count,
        (SELECT COUNT(*)::int FROM scene_shared v WHERE v.app_id = s.app_id) AS shared_count,
        (SELECT COUNT(*)::int FROM scene_reward_rules rr WHERE rr.app_id = s.app_id) AS rewards_count
      FROM scene_apps s
      ORDER BY s.created_at DESC
    `);
    const active = await sceneStore.getActiveScene();

    // 绑门数：一次性聚合（portal_type='scene' → target_scene_slug）
    const boundR = await query(
      `SELECT target_scene_slug, COUNT(*)::int AS n FROM portals WHERE portal_type = 'scene' GROUP BY target_scene_slug`
    );
    const boundMap = {};
    for (const b of boundR.rows) boundMap[b.target_scene_slug] = b.n;

    // 在线人数：场景房间 WS 内存值（重启即失真，UI 标注「实时」）
    const onlineMap = {};
    try {
      for (const s of r.rows) {
        const rooms = sceneWs.getRoomsBySlug(s.slug);
        onlineMap[s.slug] = rooms.reduce((acc, rm) => acc + rm.count, 0);
      }
    } catch (e) { /* sceneWs 未初始化：全 0 */ }

    res.json({
      success: true,
      active,
      scenes: r.rows.map((row) => ({
        appId: row.app_id,
        slug: row.slug,
        name: row.name,
        authMode: row.auth_mode,
        enabled: row.enabled === true,
        entry: row.entry,
        kind: (row.meta && row.meta.kind) || 'game',
        meta: row.meta || {},
        manifest: row.manifest || null,
        health: row.health || null,
        status: row.status || 'draft',
        savesCount: row.saves_count,
        scoresCount: row.scores_count,
        sharedCount: row.shared_count,
        rewardsCount: row.rewards_count,
        boundPortals: boundMap[row.slug] || 0,
        onlinePlayers: onlineMap[row.slug] || 0,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        url: `/play/${row.slug}`,
      })),
    });
  } catch (e) {
    console.error('[sceneAdmin] 列表失败:', e.message);
    res.status(500).json({ success: false, error: '读取场景列表失败' });
  }
});

// ==================== 运行时 / 流水 / 指标（P2.5，必须定义在 GET /:slug 之前） ====================

/** 实时在场人数 + 房间列表（内存值，重启即失真） */
router.get('/runtime', async (req, res) => {
  try {
    const scenes = await sceneStore.listScenes();
    const rooms = [];
    for (const s of scenes) rooms.push(...sceneWs.getRoomsBySlug(s.slug));
    res.json({ success: true, rooms });
  } catch (e) {
    console.error('[sceneAdmin] runtime 失败:', e.message);
    res.status(500).json({ success: false, error: '读取运行时失败' });
  }
});

/** 进出流水（最近 N 条） */
router.get('/arrivals', async (req, res) => {
  try {
    let limit = parseInt(req.query.limit, 10);
    if (!Number.isFinite(limit)) limit = 50;
    limit = Math.max(1, Math.min(200, limit));
    const r = await query(
      'SELECT * FROM scene_arrivals ORDER BY entered_at DESC LIMIT $1',
      [limit]
    );
    res.json({ success: true, arrivals: r.rows });
  } catch (e) {
    console.error('[sceneAdmin] arrivals 失败:', e.message);
    res.status(500).json({ success: false, error: '读取流水失败' });
  }
});

/** 指标趋势（从 scene_arrivals 实时聚合，按 slug+day） */
router.get('/metrics', async (req, res) => {
  try {
    let days = parseInt(req.query.days, 10);
    if (!Number.isFinite(days)) days = 14;
    days = Math.max(1, Math.min(90, days));
    const r = await query(
      `SELECT slug, to_char((entered_at AT TIME ZONE 'Asia/Shanghai')::date, 'YYYY-MM-DD') AS day,
              COUNT(*)::int AS entries,
              COUNT(DISTINCT user_id)::int AS unique_users,
              COUNT(*) FILTER (WHERE peak_players >= 2)::int AS multiplayer_sessions,
              COUNT(*) FILTER (WHERE returned_to_world)::int AS returns
       FROM scene_arrivals
       WHERE entered_at >= NOW() - ($1::int * INTERVAL '1 day')
       GROUP BY slug, day
       ORDER BY day DESC, entries DESC`,
      [days]
    );
    res.json({ success: true, metrics: r.rows });
  } catch (e) {
    console.error('[sceneAdmin] metrics 失败:', e.message);
    res.status(500).json({ success: false, error: '读取指标失败' });
  }
});

/** 场景详情：manifest 全字段 + 文件清单 + 体检历史 + 绑的门 */
router.get('/:slug', async (req, res) => {
  try {
    const slug = String(req.params.slug || '');
    const scene = await sceneStore.getSceneBySlug(slug);
    if (!scene) return res.status(404).json({ success: false, error: '场景不存在' });

    // 文件清单
    let files = [];
    const dir = path.join(SCENES_DIR, slug);
    if (fs.existsSync(dir)) {
      const stats = await dirStats(dir);
      files = await listFiles(dir, '');
    }

    // 体检历史
    const healthR = await query(
      'SELECT * FROM scene_health_reports WHERE slug = $1 ORDER BY created_at DESC LIMIT 10',
      [slug]
    );

    // 绑的门
    const portalR = await query(
      `SELECT id, name, source_position, is_active FROM portals WHERE portal_type = 'scene' AND target_scene_slug = $1 ORDER BY created_at DESC`,
      [slug]
    );

    res.json({
      success: true,
      scene,
      files,
      health: healthR.rows,
      portals: portalR.rows,
    });
  } catch (e) {
    console.error('[sceneAdmin] 详情失败:', e.message);
    res.status(500).json({ success: false, error: '读取场景详情失败' });
  }
});

/** 跑一次体检（无头浏览器，异步落表） */
router.post('/:slug/health', async (req, res) => {
  const slug = String(req.params.slug || '');
  const scene = await sceneStore.getSceneBySlug(slug);
  if (!scene) return res.status(404).json({ success: false, error: '场景不存在' });

  res.json({ success: true, running: true, message: '体检已启动，稍后刷新查看结果' });

  runHealthCheck(slug).then((report) => {
    const manifest = scene.manifest || null;
    return query(
      'INSERT INTO scene_health_reports (slug, hard_pass, checks, metrics) VALUES ($1, $2, $3, $4)',
      [slug, report.hardPass, JSON.stringify(report.checks || []), JSON.stringify(report.metrics || {})]
    ).then(() => query(
      'UPDATE scene_apps SET health = $1, updated_at = NOW() WHERE slug = $2',
      [JSON.stringify({ hardPass: report.hardPass, at: new Date(), checks: report.checks, metrics: report.metrics }), slug]
    ));
  }).catch((e) => {
    console.error('[sceneAdmin] 体检失败:', slug, e.message);
  });
});

/**
 * 无头体检：spawn tools/scene_health_check.js，返回 { hardPass, checks, metrics }。
 * 脚本依赖 playwright（项目 node_modules 已有）；缺浏览器/脚本时硬过=false、带可读说明。
 */
function runHealthCheck(slug) {
  return new Promise((resolve) => {
    const script = path.join(__dirname, '..', '..', 'tools', 'scene_health_check.js');
    if (!fs.existsSync(script)) {
      resolve({ hardPass: false, checks: [{ name: 'headless', pass: false, detail: '体检脚本缺失（tools/scene_health_check.js）' }], metrics: {} });
      return;
    }
    let out = '';
    let err = '';
    let child;
    try {
      child = spawn(process.execPath, [script, slug], { cwd: path.join(__dirname, '..', '..') });
    } catch (e) {
      resolve({ hardPass: false, checks: [{ name: 'headless', pass: false, detail: '无法启动体检：' + e.message }], metrics: {} });
      return;
    }
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch (e) {}
      resolve({ hardPass: false, checks: [{ name: 'headless', pass: false, detail: '体检超时（60s）' }], metrics: {} });
    }, 60000);
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { err += d.toString(); });
    child.on('close', (code) => {
      clearTimeout(timer);
      try {
        const parsed = JSON.parse(out.trim());
        resolve({ hardPass: !!parsed.hardPass, checks: parsed.checks || [], metrics: parsed.metrics || {} });
      } catch (e) {
        resolve({ hardPass: false, checks: [{ name: 'headless', pass: false, detail: '体检输出无法解析（exit ' + code + '）：' + (err || out).slice(0, 200) }], metrics: {} });
      }
    });
  });
}

/** 递归列文件（相对路径，限制数量防爆） */
async function listFiles(dir, prefix) {
  const out = [];
  const items = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const it of items) {
    const rel = prefix ? prefix + '/' + it.name : it.name;
    const full = path.join(dir, it.name);
    if (it.isDirectory()) {
      const sub = await listFiles(full, rel);
      out.push(...sub);
    } else {
      let size = 0;
      try { size = (await fsp.stat(full)).size; } catch (e) { /* ignore */ }
      out.push({ name: rel, bytes: size });
    }
    if (out.length > 3000) break;
  }
  return out;
}

// ==================== 上传作品 zip ====================

router.post('/', (req, res, next) => {
  upload.single('file')(req, res, (err) => {
    if (err) {
      const msg = err.code === 'LIMIT_FILE_SIZE' ? `压缩包超过上限（${Math.round(MAX_ZIP_BYTES / 1024 / 1024)}MB）` : ('上传失败：' + err.message);
      return res.status(400).json({ success: false, error: msg });
    }
    next();
  });
}, async (req, res) => {
  const tmpZip = req.file && req.file.path;
  let extractDir = null;
  let targetDir = null;
  let createdTarget = false;
  try {
    if (!req.file) return res.status(400).json({ success: false, error: '请选择要上传的 zip 压缩包' });

    const slug = String((req.body && req.body.slug) || '').trim().toLowerCase();
    const name = String((req.body && req.body.name) || '').trim().slice(0, 100) || slug;
    const authMode = ['required', 'guestAllowed', 'none'].includes(req.body && req.body.authMode) ? req.body.authMode : 'guestAllowed';
    // kind：'game' = 整站首页替换项；'scene' = 挂在创世门上的场景（包根需带 genesis.scene.json）
    const kind = (req.body && req.body.kind) === 'scene' ? 'scene' : 'game';
    const overwrite = String((req.body && req.body.overwrite) || '') === '1';
    const origName = String((req.file && req.file.originalname) || '').toLowerCase();

    if (!origName.endsWith('.zip')) return res.status(400).json({ success: false, error: '只支持 .zip 压缩包' });
    if (!slug || !sceneStore.isValidSlug(slug)) {
      return res.status(400).json({ success: false, error: 'slug 只能用小写字母、数字、连字符，1-31 位，且不能是保留字（genesis/world/play 等）' });
    }

    const existing = await sceneStore.getSceneBySlug(slug);
    if (existing && !overwrite) {
      return res.status(409).json({ success: false, error: `场景「${slug}」已存在；如需覆盖请勾选覆盖上传` });
    }

    // 1) 打开 zip 并先整包校验（一条非法 → 整包拒绝）
    let zip;
    try { zip = new AdmZip(tmpZip); } catch (e) {
      return res.status(400).json({ success: false, error: '压缩包无法读取（不是有效的 zip 或已损坏）' });
    }
    const entries = zip.getEntries();
    const files = [];
    let totalBytes = 0;
    for (const entry of entries) {
      const rawName = entry.entryName;
      if (entry.isDirectory || /\/$/.test(rawName)) continue;
      const rel = safeRelPath(rawName);
      if (!rel) return res.status(400).json({ success: false, error: `压缩包内含非法路径: ${rawName}` });
      if (isSkippable(rel)) continue;
      const base = rel.split('/').pop();
      const ext = path.extname(base).toLowerCase();
      if (BLOCKED_EXT.has(ext) || BLOCKED_NAMES.has(base.toLowerCase())) {
        return res.status(400).json({ success: false, error: `压缩包内含不允许的文件类型: ${rel}` });
      }
      const size = Number(entry.header && entry.header.size) || 0;
      if (size > MAX_ENTRY_BYTES) return res.status(400).json({ success: false, error: `单文件超过上限（${Math.round(MAX_ENTRY_BYTES / 1024 / 1024)}MB）: ${rel}` });
      totalBytes += size;
      if (files.length >= MAX_FILES) return res.status(400).json({ success: false, error: `文件数量超过上限（${MAX_FILES}）` });
      if (totalBytes > MAX_TOTAL_UNZIPPED) return res.status(400).json({ success: false, error: `解压后总大小超过上限（${Math.round(MAX_TOTAL_UNZIPPED / 1024 / 1024)}MB）` });
      files.push({ rel, entry });
    }
    if (!files.length) return res.status(400).json({ success: false, error: '压缩包是空的' });

    // 2) 解压到临时目录
    extractDir = path.join(TMP_EXTRACT_DIR, `ex-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`);
    await fsp.mkdir(extractDir, { recursive: true });
    const prefix = extractDir + path.sep;
    for (const { rel, entry } of files) {
      const dest = path.resolve(extractDir, rel);
      if (!dest.startsWith(prefix)) {
        return res.status(400).json({ success: false, error: `压缩包内含非法路径: ${rel}` });
      }
      await fsp.mkdir(path.dirname(dest), { recursive: true });
      await fsp.writeFile(dest, entry.getData());
    }

    // 3) 找入口
    const found = await findEntryRoot(extractDir);
    if (found.error) return res.status(400).json({ success: false, error: found.error });

    // 3.5) L0 manifest：genesis.scene.json（存在则解析入库；非合法 JSON 直接拒收）
    let manifest = null;
    const manifestPath = path.join(found.root, 'genesis.scene.json');
    if (await existsFile(manifestPath)) {
      try {
        const parsed = JSON.parse(await fsp.readFile(manifestPath, 'utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return res.status(400).json({ success: false, error: 'genesis.scene.json 必须是一个 JSON 对象' });
        }
        manifest = parsed;
      } catch (e) {
        return res.status(400).json({ success: false, error: 'genesis.scene.json 不是合法 JSON：' + (e.message || '解析失败') });
      }
    }

    // 4) 搬到 public/scenes/<slug>/
    targetDir = path.join(SCENES_DIR, slug);
    await fsp.mkdir(SCENES_DIR, { recursive: true });
    if (fs.existsSync(targetDir)) {
      if (!overwrite) return res.status(409).json({ success: false, error: `目标目录已存在: public/scenes/${slug}` });
      await fsp.rm(targetDir, { recursive: true, force: true });
    }
    await fsp.cp(found.root, targetDir, { recursive: true });
    createdTarget = true;

    // 5) 自动插 SDK（没插过才插）
    const indexHtmlPath = path.join(targetDir, 'index.html');
    const injected = await injectSdkTag(indexHtmlPath);
    const stats = await dirStats(targetDir);

    // 疑似源码包/源码入口 → 不拦，但明确提醒管理员（避免“传上来白屏以为程序坏了”）
    const warnings = [];
    let webgpuReq = null;
    try {
      const htmlForCheck = await fsp.readFile(indexHtmlPath, 'utf8');
      const hints = sourceEntryHints(htmlForCheck);
      if (hints.length) warnings.push('这个 index.html 看起来是源码入口（' + hints.join('、') + '），大概率打不开；请上传 npm run build 之后的 dist 成品');
      if (fs.existsSync(path.join(targetDir, 'package.json'))) warnings.push('压缩包里带 package.json，像是源码包；如果打开白屏，请改成构建后的 dist 目录再上传');
      const absRefs = htmlForCheck.match(/(?:src|href)=["']\/(?!\/|sdk\/genesis-sdk\.js)[^"']+["']/g);
      if (absRefs && absRefs.length) warnings.push('页面里有以 / 开头的绝对路径资源（如 ' + absRefs[0].slice(0, 80) + '），挂到 /scenes/<slug>/ 下可能 404；建议改成相对路径再上传');
      webgpuReq = detectWebgpuRequirement(htmlForCheck);
      if (webgpuReq === 'hard') warnings.push('这个作品强制要求 WebGPU（源码显式检测且未做 WebGL 回退）：只有最新版 Chrome / Edge（113+）桌面版能打开，手机、Safari 及旧浏览器会显示「不支持 WebGPU」；若希望更多玩家能玩，请提供 WebGL 版本或去掉显式检测让其回退');
      else if (webgpuReq === 'soft') warnings.push('这个作品使用了 WebGPU 渲染器：建议用最新版 Chrome / Edge 桌面版打开；若作者未做 WebGL 回退，其他浏览器可能打不开');
    } catch (e) { /* 提醒失败不影响上传 */ }

    // 6) 登记（已存在则更新 meta/name/authMode，视作覆盖上传）
    // 提取作品源码里实际调用的 ruleKey，供后台建规则时下拉直接选（不用手填对名字）
    let detectedRuleKeys = [];
    try { detectedRuleKeys = await extractRuleKeys(targetDir); } catch (e) { /* 提取失败不影响上传 */ }
    const meta = { files: stats.files, bytes: stats.bytes, sdkInjected: injected, kind: kind, webgpu: webgpuReq, ruleKeys: detectedRuleKeys };
    let scene;
    if (existing) {
      await query(
        'UPDATE scene_apps SET name = $1, auth_mode = $2, entry = $3, meta = $4, manifest = $5, updated_at = NOW() WHERE slug = $6',
        [name, authMode, 'index.html', JSON.stringify(meta), manifest ? JSON.stringify(manifest) : null, slug]
      );
      scene = await sceneStore.getSceneBySlug(slug);
    } else {
      scene = await sceneStore.insertScene({
        slug, name, authMode, entry: 'index.html', meta: meta, manifest: manifest,
      });
    }

    // 奖励接入兜底提醒：配了启用中的奖励规则，但作品源码里没找到 Genesis.reward.request
    // → 玩家点不到奖励，提醒管理员把「复制给 AI 的提示词」发 AI 补上后重传（不拦上传）
    try {
      const rulesR = await query(
        'SELECT COUNT(*)::int AS n FROM scene_reward_rules WHERE app_id = $1 AND enabled = TRUE',
        [scene.appId]
      );
      const ruleCount = rulesR.rows[0] && rulesR.rows[0].n;
      if (ruleCount > 0) {
        const hasRewardCall = await dirHasRewardRequest(targetDir);
        if (!hasRewardCall) {
          warnings.push('已为这个作品配置了 ' + ruleCount + ' 条奖励规则，但作品源码里没找到 Genesis.reward.request 调用，玩家无法领取奖励；请到该作品的「🎁 奖励」点「📋 复制给 AI 的提示词」发给 AI 补上地面奖励点，再重新上传');
        }
      }
    } catch (e) { /* 提醒失败不影响上传 */ }

    res.json({ success: true, scene, sdkInjected: injected, files: stats.files, bytes: stats.bytes, manifest: manifest || null, warnings });
  } catch (e) {
    console.error('[sceneAdmin] 上传处理失败:', e && e.stack || e);
    if (createdTarget && targetDir) {
      try { await fsp.rm(targetDir, { recursive: true, force: true }); } catch (e2) { /* ignore */ }
    }
    res.status(500).json({ success: false, error: '上传处理失败: ' + (e.message || '未知错误') });
  } finally {
    if (tmpZip) { try { await fsp.unlink(tmpZip); } catch (e) { /* ignore */ } }
    if (extractDir) { try { await fsp.rm(extractDir, { recursive: true, force: true }); } catch (e) { /* ignore */ } }
  }
});

// ==================== 场景奖励规则（作品内券类奖励 · 外壳页点领取才入包） ====================
// ruleKey → 奖池 / 每人次数 / 待领取有效期；作品只能传 ruleKey，发什么由这里决定。

function mapRule(row) {
  return {
    id: row.id,
    ruleKey: row.rule_key,
    title: row.title,
    desc: row.desc_text || '',
    poolId: row.pool_id,
    poolName: row.pool_name || '',
    maxClaims: row.max_claims,
    totalCap: row.total_cap == null ? null : Number(row.total_cap),
    ttlHours: row.ttl_hours,
    enabled: row.enabled === true,
    availableCodes: row.available_codes == null ? null : Number(row.available_codes),
    claimedCount: row.claimed_count == null ? null : Number(row.claimed_count),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function parseRuleBody(body, { partial = false } = {}) {
  const b = body || {};
  const out = {};
  if (!partial || b.ruleKey !== undefined) {
    const rk = String(b.ruleKey || '').trim().toLowerCase();
    if (!RULE_KEY_RE.test(rk)) return { error: 'ruleKey 只能用小写字母、数字、下划线、连字符，1-48 位' };
    out.ruleKey = rk;
  }
  if (!partial || b.title !== undefined) {
    const t = String(b.title || '').trim().slice(0, 100);
    if (!t) return { error: '奖励名称不能为空' };
    out.title = t;
  }
  if (b.desc !== undefined) out.descText = String(b.desc || '').trim().slice(0, 500) || null;
  if (!partial || b.poolId !== undefined) {
    const pid = String(b.poolId || '').trim();
    if (!pid) return { error: '请选择奖池' };
    out.poolId = pid;
  }
  if (!partial || b.maxClaims !== undefined) {
    const n = Number(b.maxClaims);
    if (!Number.isInteger(n) || n < 1 || n > 100) return { error: '每人次数必须是 1-100 的整数' };
    out.maxClaims = n;
  }
  if (b.totalCap !== undefined) {
    // 0 / 空 / null = 不限；正整数 = 该规则全场景最多发放份数
    const raw = String(b.totalCap === null || b.totalCap === undefined ? '' : b.totalCap).trim();
    if (raw === '' || raw === '0') out.totalCap = null;
    else {
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1 || n > 1000000) return { error: '场景总上限必须是不超过 1000000 的正整数，或留空/0 表示不限' };
      out.totalCap = n;
    }
  }
  if (!partial || b.ttlHours !== undefined) {
    const n = Number(b.ttlHours);
    if (!Number.isInteger(n) || n < 1 || n > 8760) return { error: '待领取有效期必须是 1-8760 小时' };
    out.ttlHours = n;
  }
  if (b.enabled !== undefined) out.enabled = b.enabled === true || b.enabled === 'true' || b.enabled === 1;
  return { patch: out };
}

// 某场景的奖励规则 + 可选奖池列表（后台规则面板用）
router.get('/:slug/rewards', async (req, res) => {
  try {
    const scene = await sceneStore.getSceneBySlug(String(req.params.slug || ''));
    if (!scene) return res.status(404).json({ success: false, error: '场景不存在' });
    const rulesR = await query(
      `SELECT r.*, rp.pool_name,
              (SELECT COUNT(*)::int FROM reward_codes rc
                WHERE rc.pool_id = r.pool_id AND rc.is_claimed = FALSE
                  AND (rc.expires_at IS NULL OR rc.expires_at > NOW())) AS available_codes,
              (SELECT COUNT(*)::int FROM scene_reward_claims c
                WHERE c.rule_id = r.id AND c.status = 'claimed') AS claimed_count
         FROM scene_reward_rules r
         JOIN reward_pools rp ON rp.id = r.pool_id
        WHERE r.app_id = $1
        ORDER BY r.created_at ASC`,
      [scene.appId]
    );
    const poolsR = await query(
      `SELECT rp.id, rp.pool_name,
              (SELECT COUNT(*)::int FROM reward_codes rc WHERE rc.pool_id = rp.id) AS total_codes,
              (SELECT COUNT(*)::int FROM reward_codes rc
                WHERE rc.pool_id = rp.id AND rc.is_claimed = FALSE
                  AND (rc.expires_at IS NULL OR rc.expires_at > NOW())) AS available_codes
         FROM reward_pools rp
        ORDER BY rp.created_at DESC
        LIMIT 200`
    );
    // 作品源码里检测到的 ruleKey（新上传存 meta，旧作品实时扫一次），供后台下拉选
    let detectedRuleKeys = Array.isArray(scene.meta && scene.meta.ruleKeys) ? scene.meta.ruleKeys : null;
    if (!detectedRuleKeys) {
      try { detectedRuleKeys = await extractRuleKeys(path.join(SCENES_DIR, scene.slug)); }
      catch (e) { detectedRuleKeys = []; }
    }
    res.json({
      success: true,
      scene: { slug: scene.slug, name: scene.name, appId: scene.appId },
      detectedRuleKeys: detectedRuleKeys,
      rules: rulesR.rows.map(mapRule),
      pools: poolsR.rows.map((p) => ({
        id: p.id, poolName: p.pool_name, totalCodes: p.total_codes, availableCodes: p.available_codes,
      })),
    });
  } catch (e) {
    console.error('[sceneAdmin] 读取奖励规则失败:', e.message);
    res.status(500).json({ success: false, error: '读取奖励规则失败' });
  }
});

// 新建奖励规则
router.post('/:slug/rewards', async (req, res) => {
  try {
    const scene = await sceneStore.getSceneBySlug(String(req.params.slug || ''));
    if (!scene) return res.status(404).json({ success: false, error: '场景不存在' });
    const parsed = parseRuleBody(req.body);
    if (parsed.error) return res.status(400).json({ success: false, error: parsed.error });
    const p = parsed.patch;
    const pool = await query('SELECT id FROM reward_pools WHERE id=$1', [p.poolId]);
    if (!pool.rows.length) return res.status(400).json({ success: false, error: '奖池不存在' });

    const dup = await query('SELECT 1 FROM scene_reward_rules WHERE app_id=$1 AND rule_key=$2', [scene.appId, p.ruleKey]);
    if (dup.rows.length) return res.status(409).json({ success: false, error: '该场景下 ruleKey 已存在：' + p.ruleKey });

    const r = await query(
      `INSERT INTO scene_reward_rules (app_id, rule_key, title, desc_text, pool_id, max_claims, total_cap, ttl_hours, enabled)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [scene.appId, p.ruleKey, p.title, p.descText || null, p.poolId, p.maxClaims, p.totalCap === undefined ? null : p.totalCap, p.ttlHours, p.enabled !== false]
    );
    const pr = await query('SELECT pool_name FROM reward_pools WHERE id=$1', [p.poolId]);
    const row = Object.assign({}, r.rows[0], { pool_name: pr.rows[0] && pr.rows[0].pool_name });
    res.json({ success: true, rule: mapRule(row) });
  } catch (e) {
    console.error('[sceneAdmin] 新建奖励规则失败:', e.message);
    res.status(500).json({ success: false, error: '新建奖励规则失败' });
  }
});

// 修改奖励规则（ruleKey 不可改；要换就删了重建）
router.put('/:slug/rewards/:ruleKey', async (req, res) => {
  try {
    const scene = await sceneStore.getSceneBySlug(String(req.params.slug || ''));
    if (!scene) return res.status(404).json({ success: false, error: '场景不存在' });
    const ruleKey = String(req.params.ruleKey || '');
    const cur = await query('SELECT * FROM scene_reward_rules WHERE app_id=$1 AND rule_key=$2', [scene.appId, ruleKey]);
    if (!cur.rows.length) return res.status(404).json({ success: false, error: '规则不存在' });
    const parsed = parseRuleBody(req.body, { partial: true });
    if (parsed.error) return res.status(400).json({ success: false, error: parsed.error });
    const p = parsed.patch;
    if (p.poolId) {
      const pool = await query('SELECT id FROM reward_pools WHERE id=$1', [p.poolId]);
      if (!pool.rows.length) return res.status(400).json({ success: false, error: '奖池不存在' });
    }

    const sets = [];
    const vals = [];
    let i = 1;
    const add = (col, v) => { sets.push(`${col} = $${i++}`); vals.push(v); };
    if (p.title !== undefined) add('title', p.title);
    if (p.descText !== undefined) add('desc_text', p.descText);
    if (p.poolId !== undefined) add('pool_id', p.poolId);
    if (p.maxClaims !== undefined) add('max_claims', p.maxClaims);
    if (p.totalCap !== undefined) add('total_cap', p.totalCap);
    if (p.ttlHours !== undefined) add('ttl_hours', p.ttlHours);
    if (p.enabled !== undefined) add('enabled', p.enabled);
    if (!sets.length) return res.status(400).json({ success: false, error: '没有要修改的字段' });
    vals.push(scene.appId, ruleKey);
    const r = await query(
      `UPDATE scene_reward_rules SET ${sets.join(', ')}, updated_at = NOW()
        WHERE app_id = $${i++} AND rule_key = $${i} RETURNING *`,
      vals
    );
    const pr = await query('SELECT pool_name FROM reward_pools WHERE id=$1', [r.rows[0].pool_id]);
    const row = Object.assign({}, r.rows[0], { pool_name: pr.rows[0] && pr.rows[0].pool_name });
    res.json({ success: true, rule: mapRule(row) });
  } catch (e) {
    console.error('[sceneAdmin] 修改奖励规则失败:', e.message);
    res.status(500).json({ success: false, error: '修改奖励规则失败' });
  }
});

// 删除奖励规则（连带删除其待领取/领取记录；已发进背包的券不受影响）
router.delete('/:slug/rewards/:ruleKey', async (req, res) => {
  try {
    const scene = await sceneStore.getSceneBySlug(String(req.params.slug || ''));
    if (!scene) return res.status(404).json({ success: false, error: '场景不存在' });
    const r = await query(
      'DELETE FROM scene_reward_rules WHERE app_id=$1 AND rule_key=$2 RETURNING rule_key',
      [scene.appId, String(req.params.ruleKey || '')]
    );
    if (!r.rows.length) return res.status(404).json({ success: false, error: '规则不存在' });
    res.json({ success: true, deleted: r.rows[0].rule_key });
  } catch (e) {
    console.error('[sceneAdmin] 删除奖励规则失败:', e.message);
    res.status(500).json({ success: false, error: '删除奖励规则失败' });
  }
});

// ==================== 切换首页运行项 ====================

router.put('/active', async (req, res) => {
  try {
    const value = req.body && req.body.scene;
    if (value === undefined || value === null) return res.status(400).json({ success: false, error: '缺少 scene' });
    const result = await sceneStore.setActiveScene(String(value));
    if (!result.success) return res.status(400).json({ success: false, error: result.error || '设置失败' });
    res.json({ success: true, active: result.active });
  } catch (e) {
    console.error('[sceneAdmin] 设置首页失败:', e.message);
    res.status(500).json({ success: false, error: '设置首页失败' });
  }
});

// ==================== 改名 / 改 authMode / 启停 ====================

router.put('/:slug', async (req, res) => {
  try {
    const slug = String(req.params.slug || '');
    const scene = await sceneStore.getSceneBySlug(slug);
    if (!scene) return res.status(404).json({ success: false, error: '场景不存在' });
    const patch = {};
    if (typeof req.body.name === 'string' && req.body.name.trim()) patch.name = req.body.name;
    if (typeof req.body.authMode === 'string') {
      if (!sceneStore.AUTH_MODES.includes(req.body.authMode)) return res.status(400).json({ success: false, error: 'authMode 非法' });
      patch.authMode = req.body.authMode;
    }
    if (typeof req.body.enabled === 'boolean') patch.enabled = req.body.enabled;
    if (typeof req.body.status === 'string' && ['draft', 'published', 'offline'].includes(req.body.status)) patch.status = req.body.status;
    const updated = await sceneStore.updateScene(slug, patch);

    // 停用的是当前首页 → 自动切回创世，避免首页打开一个已停用的场景
    if (patch.enabled === false) {
      const active = await sceneStore.getActiveScene();
      if (active === slug) await sceneStore.setActiveScene('genesis');
    }
    res.json({ success: true, scene: updated });
  } catch (e) {
    console.error('[sceneAdmin] 更新场景失败:', e.message);
    res.status(500).json({ success: false, error: '更新失败' });
  }
});

// ==================== 删除 ====================

router.delete('/:slug', async (req, res) => {
  try {
    const slug = String(req.params.slug || '');
    const scene = await sceneStore.getSceneBySlug(slug);
    if (!scene) return res.status(404).json({ success: false, error: '场景不存在' });

    const active = await sceneStore.getActiveScene();
    if (active === slug) await sceneStore.setActiveScene('genesis');
    await sceneStore.deleteScene(slug);

    const dir = path.join(SCENES_DIR, slug);
    try { await fsp.rm(dir, { recursive: true, force: true }); } catch (e) { console.warn('[sceneAdmin] 删除目录失败:', e.message); }

    res.json({ success: true, deleted: slug });
  } catch (e) {
    console.error('[sceneAdmin] 删除场景失败:', e.message);
    res.status(500).json({ success: false, error: '删除失败' });
  }
});

module.exports = router;

/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 */
/**
 * routes/sceneAdmin.js — 后台「AI 游戏接入」管理接口（挂在 /api/admin/scenes）
 *
 * 全部要管理员令牌（authenticateAdminToken）。
 *   GET    /                 场景列表（含存档/榜单/共享条数）+ 当前首页运行项
 *   POST   /                 上传游戏 zip（multipart: file + slug + name + authMode [+ overwrite=1]）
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

const PUBLIC_DIR = path.join(__dirname, '..', '..', 'public');
const SCENES_DIR = path.join(PUBLIC_DIR, 'scenes');
const TMP_UPLOAD_DIR = path.join(__dirname, '..', '..', 'uploads', '_tmp_scene_zip');
const TMP_EXTRACT_DIR = path.join(__dirname, '..', '..', 'uploads', '_tmp_scene_extract');

const MAX_ZIP_BYTES = 300 * 1024 * 1024;      // 上传 zip 上限 300MB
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
  if (candidates.length > 1) return { error: '压缩包里找到多个 index.html 入口，无法确定哪个是游戏；请只打包一个游戏（把它的 index.html 放在 zip 根目录或第一层文件夹）' };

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
  if (deep.length > 1) return { error: '压缩包里找到多个 index.html 入口，无法确定哪个是游戏；请把游戏的 index.html 放到 zip 根目录' };
  return { error: '压缩包里没有找到入口 index.html。请确认：① 传的是构建好的静态成品（不是源码包）；② index.html 在压缩包根目录或第一层文件夹里' };
}

/** 在 index.html 里插入 SDK 引用（已存在则不动）；插在 <head> 之后，保证早于游戏脚本执行 */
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
    if (/<script[^>]+type=["']module["'][^>]+src=/i.test(html)) hints.push('入口用 <script type="module" src> 引外部模块');
    if (/type=["']importmap["']/i.test(html)) hints.push('使用 importmap');
  } catch (e) { /* ignore */ }
  return hints;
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
        (SELECT COUNT(*)::int FROM scene_shared v WHERE v.app_id = s.app_id) AS shared_count
      FROM scene_apps s
      ORDER BY s.created_at DESC
    `);
    const active = await sceneStore.getActiveScene();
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
        meta: row.meta || {},
        savesCount: row.saves_count,
        scoresCount: row.scores_count,
        sharedCount: row.shared_count,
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

// ==================== 上传游戏 zip ====================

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
    try {
      const htmlForCheck = await fsp.readFile(indexHtmlPath, 'utf8');
      const hints = sourceEntryHints(htmlForCheck);
      if (hints.length) warnings.push('这个 index.html 看起来是源码入口（' + hints.join('、') + '），大概率打不开；请上传 npm run build 之后的 dist 成品');
      if (fs.existsSync(path.join(targetDir, 'package.json'))) warnings.push('压缩包里带 package.json，像是源码包；如果打开白屏，请改成构建后的 dist 目录再上传');
      const absRefs = htmlForCheck.match(/(?:src|href)=["']\/(?!\/|sdk\/genesis-sdk\.js)[^"']+["']/g);
      if (absRefs && absRefs.length) warnings.push('页面里有以 / 开头的绝对路径资源（如 ' + absRefs[0].slice(0, 80) + '），挂到 /scenes/<slug>/ 下可能 404；建议改成相对路径再上传');
    } catch (e) { /* 提醒失败不影响上传 */ }

    // 6) 登记（已存在则更新 meta/name/authMode，视作覆盖上传）
    let scene;
    if (existing) {
      await query(
        'UPDATE scene_apps SET name = $1, auth_mode = $2, entry = $3, meta = $4, updated_at = NOW() WHERE slug = $5',
        [name, authMode, 'index.html', JSON.stringify({ files: stats.files, bytes: stats.bytes, sdkInjected: injected }), slug]
      );
      scene = await sceneStore.getSceneBySlug(slug);
    } else {
      scene = await sceneStore.insertScene({
        slug, name, authMode, entry: 'index.html',
        meta: { files: stats.files, bytes: stats.bytes, sdkInjected: injected },
      });
    }

    res.json({ success: true, scene, sdkInjected: injected, files: stats.files, bytes: stats.bytes, warnings });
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

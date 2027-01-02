/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 */
const express = require('express');
const cors = require('cors');
const compression = require('compression');
const dotenv = require('dotenv');
const path = require('path');
const { parseJsonValue } = require('./utils/jsonValue');

// 加载环境变量 - 明确指定.env路径
dotenv.config({ path: path.join(__dirname, '..', '.env') });

// ==================== 未安装时进入安装向导 ====================
// 【必须放在 autoFixSecrets 之前】
// autoFixSecrets 在没有 .env 时会拿 .env.example 造一个出来补密钥，
// 一旦它先跑，下面的"无 .env 即未安装"判定就会失效，表现为装不进去、直接启动主程序后崩。
//
// 判定只看 .env 是否存在：没有 .env = 全新机器 → 起安装页；
// 有 .env（无论有没有 INSTALLED=1）一律按已安装处理，老环境升级不会误入安装页。
const installer = require('./installer');
if (!installer.isInstalled()) {
  installer.startInstaller({ port: Number(process.env.PORT) || 3002 });
  module.exports = {};
  return;
}

// ==================== JWT密钥自动修复（弱密钥/占位符自动替换为随机密钥） ====================
// 部署到宝塔面板等新环境时，即使忘记手动修改 .env 中的密钥，
// 首次启动也会自动生成安全随机密钥并写回 .env，杜绝默认密钥泄露风险
require('./services/secretAutoFix').autoFixSecrets();

// ==================== 启动前关键环境变量校验 ====================
if (!process.env.JWT_SECRET) {
  console.error('[FATAL] 缺少环境变量 JWT_SECRET，请在 .env 文件中配置');
  process.exit(1);
}
if (!process.env.ADMIN_JWT_SECRET) {
  console.error('[FATAL] 缺少环境变量 ADMIN_JWT_SECRET，请在 .env 文件中配置');
  process.exit(1);
}

const app = express();

// ==================== 反向代理下的真实客户端 IP（联测修复 D）====================
// 经 Nginx 反代时 req.ip 恒为代理地址，会让 per-IP 限流（游客签票 10 张/小时、
// 游客每 IP 1 连接）把全世界算成同一个 IP。默认按"单层反代"处理；
// 若服务直接暴露公网，请设 TRUST_PROXY=false。详见 middleware/clientIp.js
require('./middleware/clientIp').applyTrustProxy(app);

// ==================== 日志三分流（P8 基建：access / ops / audit）====================
// 必须在所有路由之前挂载，才能记录到全部 HTTP 请求；/health 等噪音路径已过滤
const logger = require('./services/logger');
logger.start();
app.use(logger.httpMiddleware());

// ==================== 路径重复斜杠折叠（联邦心跳「双斜杠 404」修复）====================
// 对端（含本世界自己）存的 worldUrl 带尾斜杠 → 拼出 `//api/federation/info` → 兜底 404。
// 此处只折叠 path（不动 query、不改 originalUrl），放在所有路由/静态之前。详见该文件头部说明。
app.use(require('./middleware/normalizeSlashes'));

// Middleware
app.use(cors({
  origin: '*',
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  exposedHeaders: ['X-Renewed-Token']
}));
// AI 作品接入：云存档上限 256KB，超过全局 100kb 的 JSON 上限 —— 仅对存档路由放宽（必须挂在全局 express.json 之前）
app.use('/api/scene/saves', express.json({ limit: '512kb' }));
// 传送证明上限 99 KB，封装后还包含 base64 和一次性密钥。
app.use('/api/federation/v2/teleport/stage', express.json({ limit: '144kb' }));
// 动作快照和双语 NPC 问答表单可能较大。由对应路由先鉴权，再按独立上限解析。
const parseJson = express.json();
app.use((req, res, next) => {
  const studioForm = req.method === 'POST' && /^\/api\/(?:motion-studio\/tasks|custom-npc(?:\/preview)?)\/?$/i.test(req.path);
  const npcUpdate = req.method === 'PUT' && /^\/api\/custom-npc\/[^/]+\/?$/i.test(req.path);
  if (studioForm || npcUpdate) return next();
  return parseJson(req, res, next);
});
// 启用Gzip压缩 - 关键优化！5.8MB PNG可压缩到几百KB
app.use(compression({
  level: 6,  // 压缩级别 1-9，越高压缩率越好但CPU消耗越大
  threshold: 1024,  // 大于1KB才压缩
  filter: (req, res) => {
    // 静态资源都启用压缩
    if (req.headers['x-no-compression']) return false;
    return compression.filter(req, res);
  }
}));
// 静态资源缓存配置
const oneDay = 1000 * 60 * 60 * 24;
const staticCacheOptions = {
  maxAge: oneDay * 7,    // 默认缓存7天
  etag: true,            // 启用ETag（用于更新时失效）
  lastModified: true,    // 启用Last-Modified
  setHeaders: (res, filePath) => {
    // 图片、模型等不可执行资源 - 强缓存30天
    if (filePath.match(/\.(png|jpg|jpeg|gif|glb|gltf|e8j|mp4|webm|svg|ico|webp)$/i)) {
      res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
    }
    // ★ 音频补进强缓存（2026-11-03）：此前漏配，音频只吃默认的 7 天缓存，
    //   每次改音效都要重新下载一遍全量音频。音频是不可变资源（改了就换文件名），
    //   走 30 天 immutable 是安全的。
    //   注意 .ogg 虽然在上传白名单里，但 Safari 不支持 Ogg Vorbis（项目已有坑），
    //   这里只是缓存策略，解码兼容性另说。
    else if (filePath.match(/\.(mp3|ogg|wav|m4a|aac|opus|weba)$/i)) {
      res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
    }
    // HTML/JS/CSS 不强缓存：每次都向服务器协商校验（ETag 未变则 304 零负载）。
    // 此前 max-age=3600 导致浏览器 1 小时内跑旧 JS，出现"改了代码用户端不生效"
    else if (filePath.match(/\.(html|js|css)$/i)) {
      res.setHeader('Cache-Control', 'no-cache');
    }
    // 字体文件缓存30天
    else if (filePath.match(/\.(woff2?|ttf|otf|eot)$/i)) {
      res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
    }
  }
};

// AI 爬虫门面文件（robots.txt / sitemap.xml / llms.txt）短缓存：
// 上面 staticCacheOptions 的 maxAge(7 天) 会命中 .txt/.xml → 线上改完一周不生效；
// 只对这三个文件放宽到 5 分钟，不动全局策略（.glb 的 30 天 immutable 是性能红线）。
for (const facadeFile of ['robots.txt', 'sitemap.xml', 'llms.txt']) {
  app.get('/' + facadeFile, (req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.sendFile(path.join(__dirname, '../public', facadeFile));
  });
}

// 首页 SEO「服务端注入」（必须注册在 express.static 之前）：
// 后台「🔍 SEO TDK 配置」（system_config: seo_title / seo_description / seo_keywords）是唯一权威数据源，
// 浏览器与 AI 爬虫都拿到注入后的同一份 HTML。此前靠浏览器端 JS 覆盖，
// 而 AI 爬虫/搜索引擎不执行 JS → 后台 SEO 对它们完全无效（见 src/services/seoHtmlInjector.js 头部说明）。
// 注入失败会自动回退静态文件，首页永不 500。
const seoHtmlInjector = require('./services/seoHtmlInjector');
const sceneStore = require('./services/sceneStore');
const playShellPath = path.join(__dirname, '../public/play.html');

/** 作品外壳页（public/play.html，slug 由外壳页从路径/当前首页解析） */
function sendPlayShell(res) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  return res.sendFile(playShellPath);
}

// 首页（2026-12-15 AI 作品接入）：
//   后台「AI 作品接入」把某个作品设为首页运行项（world_config.active_scene=slug）→ 首页出该作品外壳页；
//   未设置（默认 genesis）→ 原 3D 创世主世界（SEO 注入，原行为不变）。
async function serveHome(req, res, next) {
  try {
    const active = await sceneStore.getActiveScene();
    if (active && active !== 'genesis') {
      const scene = await sceneStore.getSceneBySlug(active);
      if (scene && scene.enabled) return sendPlayShell(res);
    }
  } catch (e) { /* 读配置失败 → 回退创世主世界 */ }
  return seoHtmlInjector.handler(req, res, next);
}
app.get(['/', '/index.html'], serveHome);
// 原 3D 创世主世界固定入口：首页被作品占用时，/world 永远能进创世
app.get('/world', seoHtmlInjector.handler);
// 已上传作品直达入口：/play/<slug>（场景是否存在/启用由外壳页拉 /api/scene/public/:slug 判断）
app.get('/play/:slug', (req, res, next) => {
  const slug = String(req.params.slug || '');
  if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(slug)) return next();
  return sendPlayShell(res);
});

app.use(express.static(path.join(__dirname, '../public'), staticCacheOptions));
app.use('/i18n', express.static(path.join(__dirname, '../public/i18n'), staticCacheOptions));

// Database initialization
const { initializeDatabase, query, dbInitIssues } = require('./database/db');
const { ensureAnimationLibrary } = require('./database/seedAnimLibrary');

// Routes
const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/users');
const worldRoutes = require('./routes/world');
const worldLockRoutes = require('./routes/worldLock');
const worldGroundRoutes = require('./routes/worldGround');
const shopRoutes = require('./routes/shop');
const plotRoutes = require('./routes/plot');
const skillRoutes = require('./routes/skills');
const monsterRoutes = require('./routes/monster');
const portalRoutes = require('./routes/portal');
const adminRoutes = require('./routes/admin');
const petsRoutes = require('./routes/pets');            // 公共宠物空间一期：/api/pets 玩家端
const adminPetsRoutes = require('./routes/adminPets');  // 公共宠物空间一期：/api/admin/pets 后台
const sceneRoutes = require('./routes/scene');            // AI 作品接入：/api/scene/* 场景网关
const sceneAdminRoutes = require('./routes/sceneAdmin');  // AI 作品接入：/api/admin/scenes 后台上传/切换
const adminAuthRoutes = require('./routes/adminAuth');
const adminMaintenanceRoutes = require('./routes/adminMaintenance');
const modelLodRoutes = require('./routes/modelLod');  // 模型 LOD 三版方案（管理后台）
const tripoRoutes = require('./routes/tripo');
const aiAssistantRoutes = require('./routes/aiAssistant');
const geometryBuildingRoutes = require('./routes/geometryBuilding');
const { router: federationRouter, initFederation } = require('./routes/federation');
const federationTrustRoutes = require('./routes/federationTrust');
const aiSceneGeneratorRoutes = require('./routes/aiSceneGenerator');
const uploadedModelsRoutes = require('./routes/uploadedModels');
const uploadedModelMetaRoutes = require('./routes/uploadedModelMeta');  // 🤖 上传模型 AI 描述端点
const modelBundleRoutes = require('./routes/modelBundleUpload');  // 📦 多文件资源包上传（glTF/OBJ bundle）
const assetLibraryRoutes = require('./routes/assetLibrary');    // 📂 服务器目录扫描通道（target 决定数据流向）
const partLibraryRoutes = require('./routes/partLibrary');      // 📚 零件库管理 + 检索
const aiProvidersRoutes = require('./routes/aiProviders');
const tagsRoutes = require('./routes/tags');
const configRoutes = require('./routes/config');
const characterTemplatesRoutes = require('./routes/characterTemplates');
const inventoryRoutes = require('./routes/inventory');
const worldPickupRoutes = require('./routes/worldPickups');  // 📍 主世界定时定点发放（奖励管理→拾取物）
const npcRoutes = require('./routes/npc');
const customNpcRoutes = require('./routes/customNpc');
const { router: uiControlsRouter, ensureDefaultControls } = require('./routes/uiControls');
const mediaRoutes = require('./routes/media');
const threeDgsRoutes = require('./routes/threeDgs');
const aiFactoryRoutes = require('./routes/aiFactory');
const galleryRoutes = require('./routes/gallery');
const modelGuardRoutes = require('./routes/modelGuard');
const threejsCodeBlocksRoutes = require('./routes/threejsCodeBlocks');
const threejsImportRoutes = require('./routes/threejsImport');
const freeAssetRoutes = require('./routes/freeAssets');  // 🌐 互联网免费模型库（源白名单 + 下载入库）
const securityQuestionsRoutes = require('./routes/securityQuestions');
const subscriptionRoutes = require('./routes/subscription');
const worldSpatialRoutes = require('./routes/worldSpatial');
const worldDoorsRoutes = require('./routes/worldDoors');  // 🚪 世界门的开关（按 E 开门，状态落 custom_config）
const skyRoutes = require('./routes/sky');
const { worldWriteGuard } = require('./middleware/worldWriteGuard');
const agentApiRoutes = require('./routes/agent');  // AI Agent 接入 API（/api/agent/v1）
// 安全修复（D1/D3/D5②）：挂载层写操作鉴权 / AI 额度限频 / 联邦 sync-user 提权拦截
// 统一策略表与保险丝（SECURITY_GUARD_OFF=1 全放行）见 src/middleware/apiWriteGuard.js
const apiWriteGuard = require('./middleware/apiWriteGuard');
const aiQuotaGuard = require('./middleware/aiQuotaGuard');
const { federationSyncGuard } = require('./middleware/federationSyncGuard');

app.use('/api/auth', authRoutes);
app.use('/api/admin/view-context', require('./routes/admin/viewContext'));  // 👁 MCP 搭建：视角信标上报（世界页管理员 = 玩家 JWT role=admin；必须挂在所有 /api/admin 宽前缀之前，否则被 securityQuestions/adminRoutes 的 admin JWT 拦截）
// 📍 主世界定时定点发放：玩家端（公开读 + 路由内玩家 JWT 拾取）；后台管理端必须挂在 /api/admin 之前
app.use('/api/world-pickups', worldPickupRoutes.playerRouter);
app.use('/api', require('./routes/translations'));
app.use('/api/admin/world-pickups', worldPickupRoutes.adminRouter);
const adminMcp = require('./routes/mcpAdmin');
app.use('/api/admin/mcp-center', require('./middleware/adminAuth').authenticateAdminToken, adminMcp.center);
app.use('/mcp/admin', adminMcp.rpc);
app.use('/api/admin', securityQuestionsRoutes);  // 安全问题管理（需管理员认证）
app.use('/api/users', apiWriteGuard.forMount('/api/users'), userRoutes);
app.use('/api/world/spatial', worldSpatialRoutes);
// 世界动态（世界 Feed，2026-12-14）：只读、无鉴权、不需要 worldWriteGuard。
// 必须挂在 worldRoutes 之前 —— 同前缀下先匹配先赢，否则 /api/world/feed 会先撞上写守卫。
app.use('/api/world', require('./routes/worldFeed'));
// 世界内容写操作仅管理员可用（GET 在守卫内部放行，联邦跨域读取不受影响）
app.use('/api/world', worldWriteGuard, worldRoutes);
app.use('/api/world', worldWriteGuard, worldLockRoutes);
app.use('/api/world', worldWriteGuard, worldGroundRoutes);
// 🚪 门的开关：登录玩家级（守卫 + 路由内双重鉴权），状态写 world_objects.custom_config.doors
app.use('/api/world-doors', apiWriteGuard.forMount('/api/world-doors'), worldDoorsRoutes);
app.use('/api/shop', apiWriteGuard.forMount('/api/shop'), shopRoutes);
app.use('/api/plot', apiWriteGuard.forMount('/api/plot'), plotRoutes);
app.use('/api/skills', apiWriteGuard.forMount('/api/skills'), skillRoutes);
app.use('/api/monster', apiWriteGuard.forMount('/api/monster'), monsterRoutes);
// 安全修复：portal 纳入写守卫。玩家操作由 apiWriteGuard.PATH_RULES 放行（含 /use 跨世界传送入口）
app.use('/api/portal', apiWriteGuard.forMount('/api/portal'), portalRoutes);
// 公共宠物空间一期：玩家端（写操作玩家 JWT，GET /world 公开读放行）
app.use('/api/pets', apiWriteGuard.forMount('/api/pets'), petsRoutes);
// AI 作品接入：场景网关（鉴权在路由内：authenticateSceneToken 只认 scope='scene' 的令牌；
// 不挂 apiWriteGuard —— 它的 user 策略走 authenticateToken，只认主世界令牌，会误杀场景令牌）
app.use('/api/scene', sceneRoutes);
// 后台「AI 作品接入」管理接口（必须挂在 /api/admin 之前，避免被宽前缀先匹配）
app.use('/api/admin/scenes', sceneAdminRoutes);
// 公共宠物空间一期：后台宠物管理（挂载层管理员 JWT；须在 /api/admin 宽前缀之前）
app.use('/api/admin/pets', require('./middleware/adminAuth').authenticateAdminToken, adminPetsRoutes);
app.use('/api/admin-auth', adminAuthRoutes);  // 管理员认证路由
app.use('/api/admin/traffic-insights', require('./middleware/adminAuth').authenticateAdminToken, require('./routes/adminTrafficStats'));  // 📊 数据统计（只读缓存 / 手动刷新聚合；须挂在 /api/admin 宽前缀之前）
app.use('/api/admin', adminRoutes);  // 管理后台路由（需要管理员认证）
app.use('/api/admin/maintenance', adminMaintenanceRoutes);  // 维护工具路由
app.use('/api/admin/model-lod', modelLodRoutes);  // 模型 LOD 管理路由（需管理员认证）
app.use('/api/admin/builder-tokens', require('./middleware/adminAuth').authenticateAdminToken, require('./routes/admin/builderTokens'));  // 🔨 MCP 搭建接管：builder token 管理（管理员）
app.use('/api/tripo', apiWriteGuard.forMount('/api/tripo'), tripoRoutes);  // Tripo AI 3D生成路由
app.use('/api/ai', apiWriteGuard.forMount('/api/ai'), aiAssistantRoutes);  // AI助手路由
app.use('/api/ai-providers', apiWriteGuard.forMount('/api/ai-providers'), aiProvidersRoutes);  // AI提供商配置路由
app.use('/api/geometry-building', apiWriteGuard.forMount('/api/geometry-building'), geometryBuildingRoutes);  // 几何体建筑路由
app.use('/api/federation', federationSyncGuard, federationRouter);  // 联邦系统路由
app.use('/api/federation', federationTrustRoutes);  // 联邦信任审批路由（开关/待审批请求）
app.use('/api/ai-scene', apiWriteGuard.forMount('/api/ai-scene'), aiSceneGeneratorRoutes);  // AI场景生成路由
app.use('/api/ui-controls', uiControlsRouter);  // UI控件路由（包含公开接口和管理员接口）
app.use('/api', apiWriteGuard.forMount('/api'), uploadedModelsRoutes);  // 上传模型路由
app.use('/api', apiWriteGuard.forMount('/api'), uploadedModelMetaRoutes);  // 🤖 上传模型 AI 描述端点（独立小模块）
app.use('/api', apiWriteGuard.forMount('/api'), modelBundleRoutes);  // 📦 多文件资源包上传（glTF/OBJ bundle）
app.use('/api/asset-library', apiWriteGuard.forMount('/api/asset-library'), assetLibraryRoutes);  // 📂 素材目录扫描（与上传同通道，target 决定去 3D 资产库 or 零件库）
app.use('/api/part-library', apiWriteGuard.forMount('/api/part-library'), partLibraryRoutes);      // 📚 零件库管理 + 零件检索（独立主页面用）
app.use('/api/tags', apiWriteGuard.forMount('/api/tags'), tagsRoutes);  // 标签管理路由
app.use('/api/config', configRoutes);  // 配置管理路由
app.use('/api/sound-scenes', require('./routes/soundScenes'));  // 🔊 音效库：场景声源（物件/区域音频，管理员）
// 地形配置（读公开 / 写管理员）：地形 = 地块，一块地形 = 位置+面积+基准高度+生成参数
app.use('/api/terrain', require('./routes/terrain'));
app.use('/api/character-templates', apiWriteGuard.forMount('/api/character-templates'), characterTemplatesRoutes);  // 角色模板路由（管理员）
app.use('/api/inventory', apiWriteGuard.forMount('/api/inventory'), inventoryRoutes);  // 背包/奖励池/掉落物路由
app.use('/api/npc', apiWriteGuard.forMount('/api/npc'), npcRoutes);  // NPC管理路由
app.use('/api/custom-npc', apiWriteGuard.forMount('/api/custom-npc'), customNpcRoutes);  // 定制NPC路由
app.use('/api/media', apiWriteGuard.forMount('/api/media'), mediaRoutes);  // 媒体图片上传路由
app.use('/api/three-dgs', threeDgsRoutes);  // 3D高斯泼溅场景公开只读列表路由
app.use('/api/ai-factory', apiWriteGuard.forMount('/api/ai-factory'), aiFactoryRoutes);  // AI动作工厂路由
app.use('/api/motion-studio', require('./routes/motionStudio'));  // 动作工作室，独立鉴权；不更新角色模板
app.use('/api/gallery', apiWriteGuard.forMount('/api/gallery'), galleryRoutes);  // 画廊系统路由
app.use('/api/model-guard', modelGuardRoutes);  // 远程模型守卫路由（公开读）
app.use('/api/admin/model-guard', modelGuardRoutes);  // 远程模型守卫管理接口（PUT 需管理员鉴权）
app.use('/api/threejs-blocks', threejsCodeBlocksRoutes);  // Three.js 代码库路由（公开读，写需管理员）
app.use('/api/threejs-issues', require('./routes/threejsIssues'));  // Three.js 问题库词条配置（公开读，写需管理员）
app.use('/api/world-ai', require('./worldai/routes/worldAi'));  // 🧠 AI World Brain Phase 2a（config/credentials，鉴权在路由内）
app.use('/api/world-ai', require('./worldai/routes/worldAiRegions'));  // Phase 3.5-1: 区域/建设委托/工具口（同前缀第二个 router，Express 允许）
app.use('/api/gameplay', require('./routes/gameplay'));  // Phase 6: 真人玩法交互（领任务/交互/活动；写请求玩家 JWT）
app.use('/api/world-feedback', apiWriteGuard.forMount('/api/world-feedback'), require('./worldai/routes/worldFeedback'));  // Phase 7: 真人反馈（玩家 JWT；策略 user 见 apiWriteGuard PATH_RULES）
app.use('/api/threejs-blocks', apiWriteGuard.forMount('/api/threejs-blocks'), threejsImportRoutes);    // Three.js URL导入路由（管理员）
app.use('/api/free-assets', apiWriteGuard.forMount('/api/free-assets'), freeAssetRoutes);   // 🌐 互联网免费模型库（providers 公开读 / import 需管理员）
app.use('/api/subscription', subscriptionRoutes);  // 订阅管理路由
app.use('/api/sky', skyRoutes.router);  // 天空库路由（列表公开读，上传/删除需管理员）
app.use('/api/agent/v1', agentApiRoutes);
// Remote MCP 端点（Streamable HTTP，挂在 /mcp）：让"零安装、只填 URL"的 AI 也能进场，
// 并解锁 Smithery / Coze / Dify / 千帆 / 元器 等只收 Remote (HTTP) 的目录站。
// 工具直调本地服务层，限流维度是经 nginx 透传的真实访客 IP（详见 src/agent/mcp/remoteBridge.js）。
app.use(require('./routes/mcp'));  // AI Agent 接入 API（独立 JWT 体系）
app.use('/mcp/build', require('./routes/mcpBuild'));  // 🔨 MCP 搭建接管：世界创建者 AI 的「建世界」端点（agt_ token，独立开关 mcp_build_enabled）
app.use('/api/agent/federation', require('./routes/agentFederation'));  // P5: Agent 联邦传送接收端（公开端点，handoffToken 鉴权）

// P6: AI Agent 自动发现入口（公开无鉴权，RFC 8615 风格 .well-known）
// 仅凭域名即可发现本世界是否开放 AI Agent 接入、API base、WS 端点、能力清单等
const { buildWellKnown } = require('./routes/agent/meta');
app.get('/.well-known/virtual-world-agent.json', async (req, res) => {
  try {
    const doc = await buildWellKnown(req);
    res.set('Cache-Control', 'public, max-age=60');  // 1 分钟缓存（agent_enabled 切换需 60s 热跟进）
    res.json(doc);
  } catch (error) {
    console.error('[Agent] well-known 失败:', error);
    res.status(500).json({ success: false, error: 'well-known 失败', code: 'WELLKNOWN_FAILED' });
  }
});

// 公开模板接口：普通用户 Token 可访问（access_level=public 的激活模板）
app.get('/api/public/character-templates', async (req, res) => {
  const { query } = require('./database/db');
  try {
    const result = await query(`
      SELECT ct.id, ct.name, ct.description, ct.glb_url, ct.thumbnail_url,
             ct.anim_idle_url,
             ct.anim_walk_url, ct.anim_run_url, ct.anim_jump_url,
             ct.anim_attack1_url, ct.anim_attack2_url, ct.anim_attack3_url,
             ct.anim_hit_url, ct.anim_death_url,
             ct.anim_turn_left_url, ct.anim_turn_right_url,
             ct.anim_attack_stab_url, ct.anim_attack_slash_url,
             ct.anim_attack_swing_url, ct.anim_attack_uppercut_url,
             ct.anim_draw_sword_url, ct.anim_sheath_url,
             ct.anim_set, ct.anim_sounds, ct.weapon_sounds,
             ct.weapon_config,
             ct.weapon_id,
             ct.calibration_config,
             ct.weapon_socket_config,
             ct.bone_mapping_config,
             ct.fit_config,
             ct.is_calibrated,
             ct.calibrated_at,
             ct.calibration_version,
             ct.access_level, ct.character_role, ct.sort_order,
             w.name AS weapon_name, w.weapon_type AS weapon_type_from_lib,
             w.glb_url AS weapon_glb_url, w.config AS weapon_lib_config
      FROM character_templates ct
      LEFT JOIN weapons w ON ct.weapon_id = w.id AND w.is_active = TRUE
      WHERE ct.is_active = TRUE
      ORDER BY ct.sort_order, ct.created_at DESC
    `);

    // ── 收集所有模板的 anim_set 中的动画 ID ──
    const allAnimIds = new Set();
    const parsedResult = result.rows.map(tmpl => {
      let animSet = {};
      try {
        animSet = tmpl.anim_set ? (typeof tmpl.anim_set === 'string' ? JSON.parse(tmpl.anim_set) : tmpl.anim_set) : {};
      } catch(e) { /* ignore */ }
      Object.values(animSet).filter(v => v).forEach(id => allAnimIds.add(id));
      return { ...tmpl, _animSet: animSet };
    });

    // ── 批量查询 animation_library，解析 anim_set → glb_url ──
    const animUrlMap = {};
    if (allAnimIds.size > 0) {
      const animLib = await query(
        'SELECT id, anim_key, glb_url FROM animation_library WHERE id = ANY($1) AND is_active = TRUE',
        [Array.from(allAnimIds)]
      );
      animLib.rows.forEach(a => { animUrlMap[a.id] = a.glb_url; });
      console.log(`[public-templates] anim_set 解析: ${allAnimIds.size} 个ID → ${animLib.rows.length} 个有效动画`);
    }
    
    // 解析 JSON 字段
    const templates = parsedResult.map(tmpl => {
      const parsed = { ...tmpl };
      try {
        parsed.anim_sounds = tmpl.anim_sounds ? (typeof tmpl.anim_sounds === 'object' ? tmpl.anim_sounds : JSON.parse(tmpl.anim_sounds)) : null;
        parsed.weapon_sounds = tmpl.weapon_sounds ? (typeof tmpl.weapon_sounds === 'object' ? tmpl.weapon_sounds : JSON.parse(tmpl.weapon_sounds)) : null;
        // 优先用 weapons 表的 config 合并覆盖旧 weapon_config 字段
        const _parseJsonField = (v) => {
          if (!v) return {};
          if (typeof v === 'object') return v;
          try { return JSON.parse(v); } catch(e) { return {}; }
        };
        const baseWeaponConfig = _parseJsonField(tmpl.weapon_config);
        if (tmpl.weapon_id) console.log(`[public-templates] 原始 weapon_id=${tmpl.weapon_id} weapon_lib_config 类型=${typeof tmpl.weapon_lib_config} 值=`, tmpl.weapon_lib_config);
        if (tmpl.weapon_id && tmpl.weapon_lib_config) {
          const libConfig = _parseJsonField(tmpl.weapon_lib_config);
          parsed.weapon_config = Object.assign({}, baseWeaponConfig, libConfig, {
            weapon_id: tmpl.weapon_id,
            weapon_name: tmpl.weapon_name || null,
            weapon_type: tmpl.weapon_type_from_lib || null,
            glb_url: tmpl.weapon_glb_url || null,
          });
          console.log(`[public-templates] 模板 ${tmpl.name} weapon_config 合并结果:`, JSON.stringify(parsed.weapon_config));
        } else {
          parsed.weapon_config = Object.keys(baseWeaponConfig).length ? baseWeaponConfig : null;
        }
        // 清理联表附加字段，不暴露给前端
        delete parsed.weapon_lib_config;
        delete parsed.weapon_name;
        delete parsed.weapon_type_from_lib;
        delete parsed.weapon_glb_url;
        parsed.calibration_config = tmpl.calibration_config ? (typeof tmpl.calibration_config === 'object' ? tmpl.calibration_config : JSON.parse(tmpl.calibration_config)) : null;
        parsed.weapon_socket_config = tmpl.weapon_socket_config ? (typeof tmpl.weapon_socket_config === 'object' ? tmpl.weapon_socket_config : JSON.parse(tmpl.weapon_socket_config)) : null;
        parsed.bone_mapping_config = tmpl.bone_mapping_config ? (typeof tmpl.bone_mapping_config === 'object' ? tmpl.bone_mapping_config : JSON.parse(tmpl.bone_mapping_config)) : null;
        parsed.fit_config = tmpl.fit_config ? (typeof tmpl.fit_config === 'object' ? tmpl.fit_config : JSON.parse(tmpl.fit_config)) : null;
        parsed.is_calibrated = Boolean(tmpl.is_calibrated);
        parsed.calibrated_at = tmpl.calibrated_at ? new Date(tmpl.calibrated_at) : null;
        parsed.calibration_version = tmpl.calibration_version || 1;

        // ── 🆕 从 anim_set 解析动画 URL（新动作库架构）──
        // 若旧字段为空，且 anim_set 中有对应动画，则用 animUrlMap 填充
        const animSet = tmpl._animSet || {};
        const ALL_ANIM_KEYS = ['idle','walk','run','jump','attack1','attack2','attack3','hit','death',
          'turn_left','turn_right','attack_stab','attack_slash','attack_swing','attack_uppercut','draw_sword','sheath'];
        let animSetResolvedCount = 0;
        ALL_ANIM_KEYS.forEach(k => {
          const oldField = `anim_${k}_url`;
          const existingVal = parsed[oldField];
          // 只有旧字段为空时，才用 anim_set + animUrlMap 填充
          if (!existingVal || existingVal === 'null' || existingVal === '') {
            const animLibId = animSet[k];
            if (animLibId && animUrlMap[animLibId]) {
              parsed[oldField] = animUrlMap[animLibId];
              animSetResolvedCount++;
            }
          }
        });
        // 清理内部字段
        delete parsed._animSet;
        if (animSetResolvedCount > 0) {
          console.log(`[public-templates] 模板 ${tmpl.name}: anim_set 解析了 ${animSetResolvedCount} 个动画`);
        }

        console.log(`[public-templates] 解析模板 ${tmpl.name} 成功:`, parsed.calibration_config);
      } catch (error) {
        console.error(`[public-templates] 解析模板 ${tmpl.name} 失败:`, error);
      }
      return parsed;
    });
    
    res.json({ templates });
  } catch (e) {
    console.error('[public-templates]', e);
    res.status(500).json({ error: '获取模板列表失败' });
  }
});

// 调试接口：查看武器库和模板武器绑定情况（临时，含JOIN合并结果）
app.get('/api/debug/weapons', async (req, res) => {
  const { query } = require('./database/db');
  try {
    const weapons = await query('SELECT id, name, weapon_type, config FROM weapons WHERE is_active=TRUE ORDER BY created_at DESC');
    const tmplResult = await query(`
      SELECT ct.id, ct.name, ct.weapon_id, ct.weapon_config,
             w.name AS weapon_name, w.config AS weapon_lib_config
      FROM character_templates ct
      LEFT JOIN weapons w ON ct.weapon_id = w.id AND w.is_active = TRUE
      WHERE ct.is_active = TRUE ORDER BY ct.sort_order
    `);
    const _p = (v) => { if (!v) return {}; if (typeof v === 'object') return v; try { return JSON.parse(v); } catch(e) { return {}; } };
    const templates = tmplResult.rows.map(t => ({
      id: t.id, name: t.name, weapon_id: t.weapon_id,
      weapon_config_raw: _p(t.weapon_config),
      weapon_lib_config: _p(t.weapon_lib_config),
      weapon_config_merged: t.weapon_id && t.weapon_lib_config
        ? Object.assign({}, _p(t.weapon_config), _p(t.weapon_lib_config))
        : _p(t.weapon_config),
    }));
    res.json({ weapons: weapons.rows, templates });
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

// 公开技能接口：无需 Token，读取指定模板的技能列表
app.get('/api/public/character-templates/:id/skills', async (req, res) => {
  const { query } = require('./database/db');
  try {
    const result = await query(
      'SELECT * FROM template_skills WHERE template_id = $1 ORDER BY sort_order, created_at',
      [req.params.id]
    );
    res.json({ skills: result.rows });
  } catch (e) {
    console.error('[public-skills]', e);
    res.status(500).json({ error: '获取技能列表失败' });
  }
});

// 公开武器库接口
app.get('/api/public/character-templates/weapons', async (req, res) => {
  const { query } = require('./database/db');
  try {
    const result = await query(
      'SELECT id, name, weapon_type, glb_url, config, icon_emoji FROM weapons WHERE is_active=TRUE ORDER BY sort_order, created_at DESC'
    );
    res.json({ weapons: result.rows });
  } catch (e) {
    console.error('[public-weapons]', e);
    res.status(500).json({ error: '获取武器库失败' });
  }
});

// Web liveness is independent of the DB result. Bound the wait for a pool slot
// too, and share an outstanding probe so a stalled pool cannot queue more.
let databaseProbe;
app.get('/api/health', async (req, res) => {
  if (!databaseProbe) {
    databaseProbe = query({ text: 'SELECT 1 AS ok', query_timeout: 2500 })
      .then(result => result.rows[0]?.ok === 1, () => false)
      .finally(() => { databaseProbe = null; });
  }
  let timer;
  const database = await Promise.race([
    databaseProbe,
    new Promise(resolve => { timer = setTimeout(() => resolve(null), 3000); })
  ]);
  clearTimeout(timer);
  res.set('Cache-Control', 'no-store').json({ status: 'ok', database, timestamp: new Date() });
});

// 404 handler
app.use((req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// Error handler
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
});

// Initialize and start server

/**
 * 自检并自动修正 world_url
 * 场景：导入他人数据库后 world_url 指向别人的域名（如 miduo100.com）
 * 自动修正为 http://本机IP:PORT
 */
async function autoFixWorldUrl() {
  const os = require('os');

  try {
    const result = await query(
      `SELECT config_value FROM system_config WHERE config_key = 'world_url'`
    );

    if (result.rows.length === 0 || !result.rows[0].config_value) {
      // 全新部署（干净库）：system_config 里没有 world_url 时主动写入本机地址。
      // 历史问题：此处直接 return，导致干净库部署永远拿不到本机地址，只能回落到
      // .env 的 WORLD_URL（可能是别人的域名），联邦回拨必然失败。
      const port = process.env.PORT || 3002;
      const cands = new Set();
      for (const [, addrs] of Object.entries(os.networkInterfaces())) {
        if (!addrs) continue;
        for (const a of addrs) {
          if (a.family === 'IPv4' && !a.internal) cands.add(a.address);
        }
      }
      const ip = cands.values().next().value || '127.0.0.1';
      const fallbackUrl = `http://${ip}:${port}`;
      await query(
        `INSERT INTO system_config (config_key, config_value, description, updated_at)
         VALUES ('world_url', $1, '世界访问URL（首次部署自动生成）', NOW())
         ON CONFLICT (config_key) DO UPDATE SET config_value = $1, updated_at = NOW()`,
        [fallbackUrl]
      );
      console.log(`\n🔧 [自检] 首次部署：已写入初始世界地址 ${fallbackUrl}`);
      console.log('🔧 [自检] 这是本机地址（云服务器公网 IP 不在网卡上，这里是内网 IP）');
      console.log('🔧 [自检] 请在管理后台「系统设置 → 世界URL（对外域名）」改为公网域名/公网 IP\n');
      return;
    }

    const currentUrl = result.rows[0].config_value.trim();

    // 解析 hostname
    let hostname;
    try {
      hostname = new URL(currentUrl).hostname;
    } catch {
      // URL格式异常，跳过
      return;
    }

    // 收集本机所有IP
    const localIps = new Set(['localhost', '127.0.0.1', '::1']);
    const interfaces = os.networkInterfaces();
    for (const [, addrs] of Object.entries(interfaces)) {
      if (!addrs) continue;
      for (const addr of addrs) {
        if (addr.family === 'IPv4' && !addr.internal) {
          localIps.add(addr.address);
        }
      }
    }

    // 是否属于本机？
    if (localIps.has(hostname) || hostname.endsWith('.local') || hostname === os.hostname()) {
      // 是本机地址，无需修正
      return;
    }

    // 检查 url_source 标记：管理员手动设置过的，跳过自动修正
    const urlCheck = await query(
      `SELECT value FROM world_config WHERE key = 'federation_config'`
    );
    if (urlCheck.rows.length > 0) {
      const fedCfg = parseJsonValue(urlCheck.rows[0].value);
      if (fedCfg.url_source === 'manual') {
        console.log(`\n🔧 [自检] world_url 由管理员手动设置为 "${currentUrl}"，跳过自动修正\n`);
        return;
      }
    }

    // 修正：指向外部域名 → 自动改为本机IP
    const port = process.env.PORT || 3002;
    let serverIp = '127.0.0.1';
    for (const ip of localIps) {
      if (ip !== 'localhost' && ip !== '127.0.0.1' && ip !== '::1') {
        serverIp = ip;
        break;
      }
    }

    const correctedUrl = `http://${serverIp}:${port}`;
    console.log(`\n🔧 [自检] world_url 指向外部域名 "${hostname}"`);
    console.log(`🔧 [自检] 自动修正为 "${correctedUrl}"\n`);

    // 修正 system_config
    await query(
      `INSERT INTO system_config (config_key, config_value, description, updated_at)
       VALUES ('world_url', $1, '世界访问URL（部署自检自动修正）', NOW())
       ON CONFLICT (config_key) DO UPDATE SET config_value = $1, updated_at = NOW()`,
      [correctedUrl]
    );

    // 修正 world_config 中的 federation_config JSON（否则 initFederation 读到旧URL）
    const fedResult = await query(
      `SELECT value FROM world_config WHERE key = 'federation_config'`
    );
    if (fedResult.rows.length > 0) {
      const fedConfig = parseJsonValue(fedResult.rows[0].value);
      if (fedConfig.worldUrl && fedConfig.worldUrl !== correctedUrl) {
        fedConfig.worldUrl = correctedUrl;
        await query(
          `UPDATE world_config SET value = $1, updated_at = NOW() WHERE key = 'federation_config'`,
          [JSON.stringify(fedConfig)]
        );
        console.log(`🔧 [自检] federation_config 中的 worldUrl 也已修正`);
      }
    }

  } catch (err) {
    console.warn('[自检] world_url 自检失败（不影响启动）:', err.message);
  }
}

async function start() {
  try {
    // 初始化分三步独立执行：任一步失败都不再阻断后面两步
    // （原先是同一个 try，第一步抛错后 ensureDefaultControls 被静默跳过，
    //   表现为「UI 控件页空白」这类看不见报错的故障）
    try {
      await initializeDatabase();
      console.log('Database initialized');
    } catch (dbError) {
      dbInitIssues.push({ step: 'initializeDatabase', error: dbError.message });
      console.error('❌ 数据库初始化失败（继续启动）:', dbError.message);
    }
    await require('./builder/envGuard').applyEnvDefaults();  // 👁 MCP 安全：服务器模式强制关 mcp_build_enabled（防本地库搬过去）

    // portals 表列懒迁移（幂等）：show_in_list / target_world_name / target_position 可空
    // 放在启动期跑，保证老库升级代码后玩家端读 target_world_name 时列已存在
    try {
      const { ensurePortalColumns } = require('./database/ensurePortalColumns');
      await ensurePortalColumns();
    } catch (e) {
      console.error('❌ portals 列迁移失败（继续启动）:', e.message);
    }

    try {
      await ensureDefaultControls();
    } catch (e) {
      dbInitIssues.push({ step: 'ensureDefaultControls（默认 UI 控件）', error: e.message });
      console.error('❌ 默认 UI 控件初始化失败（「UI 控件」页会缺数据）:', e.message);
    }

    try {
      await autoFixWorldUrl();  // 自检修正 world_url（导入他人数据库后自动修正）
    } catch (e) {
      console.warn('[自检] world_url 自检失败（不影响启动）:', e.message);
    }

    // 动作库种子：表为空时自动补齐，否则角色没有动作可选、只能停在 T-pose
    try {
      const seeded = await ensureAnimationLibrary();
      if (seeded.status === 'inserted') {
        console.log(`✅ 动作库种子数据已补齐（${seeded.count} 条）`);
      } else if (seeded.status === 'skipped' && seeded.count) {
        console.log(`动作库已有 ${seeded.count} 条，跳过种子补齐`);
      } else if (seeded.status === 'failed') {
        console.warn('⚠️ 动作库种子补齐失败（动作库页面可能为空）:', seeded.error);
      }
      if (seeded.missing && seeded.missing.length) {
        console.warn('⚠️ 以下动作的数据存在但文件缺失，对应动作无法播放：');
        for (const m of seeded.missing) console.warn('   ' + m);
      }
    } catch (e) {
      console.warn('[自检] 动作库种子补齐异常（不影响启动）:', e.message);
    }

    await require('./services/monsterRuntime').start().catch(e => dbInitIssues.push({ step: 'monsterRuntime', error: e.message }));

    // 启动自检汇总：一次性把「哪些初始化没成功」摆到日志最显眼处
    if (dbInitIssues.length) {
      console.error('');
      console.error('========== 启动自检：' + dbInitIssues.length + ' 项未通过（对应功能可能缺失）==========');
      for (const it of dbInitIssues) console.error('  ❌ ' + it.step + ' → ' + it.error);
      console.error('==========================================================');
      console.error('');
    } else {
      console.log('✅ 启动自检：数据库建表与默认数据全部正常');
    }

    const PORT = process.env.PORT || 3000;
    const server = app.listen(PORT, async () => {
      console.log(`Server running on http://localhost:${PORT}`);
      logger.ops('服务器已启动', { port: PORT, pid: process.pid });
      console.log(`[MCP] 后台右上角打开「MCP 管理中心」→「一键复制给 AI」，同一连接可搭建和运营。本机入口 http://localhost:${PORT}/admin.html#mcp`);
      // 上传/保存请求可能较慢，避免服务端提前断开导致前端 "Failed to fetch"
      // 15 分钟：实测 380 文件 / 153 零件（含 LOD 变体 + 贴图压缩）服务端处理 107s；
      // 整棵 Kenney 素材树（19 kit）走扫描通道可达数分钟，5 分钟上限会中途掐断。
      server.setTimeout(15 * 60 * 1000);
      server.keepAliveTimeout = 65000;    // 略大于常见负载均衡 60s
      server.headersTimeout = 66000;
      
      // 初始化联邦系统
      try {
        await initFederation();
        console.log('✅ 联邦系统已启动');
      } catch (error) {
        console.error('❌ 联邦系统启动失败:', error);
      }
    });

    // 处理端口占用错误
    server.on('error', (error) => {
      if (error.code === 'EADDRINUSE') {
        console.error(`\n❌ 端口 ${PORT} 已被占用!`);
        console.error('\n请运行以下命令清理端口:');
        console.error(`  netstat -ano | findstr :${PORT}`);
        console.error('  taskkill /F /PID <进程ID>\n');
        process.exit(1);
      } else {
        throw error;
      }
    });

    // WebSocket server — noServer 模式，upgrade 由 upgradeRouter 分发（P3）
    //   /ws/agent → Agent WS（agentWsServer，需 Bearer token 鉴权）
    //   其余路径（含根路径 /）→ 人类 WS（兜底，浏览器 CONFIG.WS_URL 无路径）
    try {
      const { setupWebSocketServer } = require('./websocket/wsServer');
      setupWebSocketServer(server);                       // 创建人类 wss（noServer）
      server.on('upgrade', require('./websocket/upgradeRouter'));  // 路由分发
      require('./websocket/agentWsServer').start();        // 启动 Agent WS（推送/心跳/CHAT 旁路）
      require('./websocket/sceneWsServer').start();        // 启动场景房间 WS（P1.5 同场 /ws/scene）
    } catch (wsError) {
      console.warn('WebSocket server setup failed, continuing without WebSocket:', wsError.message);
    }

    // P4：聊天记录每日归档循环（每小时检查一次 upload_hour；远端关闭时立即 return）
    try {
      require('./services/chatArchiveService').startArchiveLoop();
    } catch (e) {
      console.warn('[Server] 聊天归档循环启动失败（不影响主服务）:', e.message);
    }

    // 2026-11-05：自动天气循环（后台开关此前只有 UI + 存储、无任何消费方，等于死开关）
    try {
      require('./services/weatherCycleService').startWeatherCycleLoop();
    } catch (e) {
      console.warn('[Server] 自动天气循环启动失败（不影响主服务）:', e.message);
    }

    // 2026-12-26：宠物行为阶段轮播（散落/三三两两/聚集，像天气一样循环）
    try {
      require('./services/petBehaviorCycleService').startPetBehaviorCycle();
    } catch (e) {
      console.warn('[Server] 宠物行为阶段轮播启动失败（不影响主服务）:', e.message);
    }

    // 2026-12-23：主世界定时定点发放拾取物（奖励管理 → 定时发放）
    try {
      require('./services/worldPickupService').startWorldPickupLoop();
    } catch (e) {
      console.warn('[Server] 主世界发放循环启动失败（不影响主服务）:', e.message);
    }

    // 2026-09-23：AI 接入数据维护循环（agent_sessions / agent_transient_sessions / token_usage）
    // 背景：三个清理函数此前**全项目零调用**，表只增不减（实测 478 / 796 行）。
    try {
      require('./agent/agentMaintenanceService').startMaintenanceLoop();
    } catch (e) {
      console.warn('[Server] AI 维护循环启动失败（不影响主服务）:', e.message);
    }
  } catch (error) {
    console.error('Failed to start server:', error);
    process.exit(1);
  }
}

start();

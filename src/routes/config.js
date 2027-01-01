/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 */
const express = require('express');
const router = express.Router();
const { query } = require('../database/db');
const { parseJsonValue } = require('../utils/jsonValue');
const { resolveSky, isProceduralId } = require('./sky');
// SEO 默认值同源（首页服务端注入器）：避免"后台看到一套、页面注入另一套"
const seoHtml = require('../services/seoHtmlInjector');
const { DEFAULT_SEO } = seoHtml;
const { FILING_KEYS, FILING_LABELS, normalizeFilings } = require('../services/siteFilings');
const { authenticateAdminToken } = require('../middleware/adminAuth');
// 鉴权口径（2026-09-22 v7 收口）：
//   写接口需管理员 token：POST /character-editor、PUT /world-settings、PUT /weather、PUT /language、PUT /seo、PUT /filings
//   读接口保持公开（前端无 token 调用）：GET /world-settings、/lod-enabled、/weather、/language、/seo、/filings、/character-editor
let _getFederationSystem = null;
let _getCentralConnector = null;
// 延迟引入，避免循环依赖
function getFederationSystem() {
  if (!_getFederationSystem) {
    _getFederationSystem = require('./federation').getFederationSystem;
  }
  return _getFederationSystem();
}
function getCentralConnector() {
  if (!_getCentralConnector) {
    _getCentralConnector = require('./federation').getCentralConnector;
  }
  return _getCentralConnector();
}

// 保存配置（需要管理员 token）
router.post('/character-editor', authenticateAdminToken, async (req, res) => {
    try {
        const { config_key, config_value } = req.body;
        
        if (!config_key || !config_value) {
            return res.status(400).json({ error: '缺少配置键或值' });
        }

        // 使用 UPSERT 操作（INSERT ... ON CONFLICT UPDATE）
        const queryText = `
            INSERT INTO game_config (config_key, config_value, updated_at)
            VALUES ($1, $2, NOW())
            ON CONFLICT (config_key)
            DO UPDATE SET 
                config_value = EXCLUDED.config_value,
                updated_at = NOW()
        `;

        await query(queryText, [config_key, config_value]);

        res.json({ 
            success: true, 
            message: '配置已保存' 
        });
    } catch (error) {
        console.error('保存配置失败:', error);
        res.status(500).json({ 
            error: '保存配置失败', 
            details: error.message 
        });
    }
});

// 加载配置
router.get('/character-editor', async (req, res) => {
    try {
        const { key } = req.query;
        
        if (!key) {
            return res.status(400).json({ error: '缺少配置键' });
        }

        const queryText = 'SELECT config_value FROM game_config WHERE config_key = $1';
        const result = await query(queryText, [key]);

        if (result.rows.length > 0) {
            res.json({
                config_value: result.rows[0].config_value
            });
        } else {
            res.json({
                config_value: null
            });
        }
    } catch (error) {
        console.error('加载配置失败:', error);
        res.status(500).json({ 
            error: '加载配置失败', 
            details: error.message 
        });
    }
});

// ===== 世界基础设置 =====

// 获取世界设置
router.get('/world-settings', async (req, res) => {
  try {
    const result = await query(
      `SELECT config_key, config_value FROM system_config
       WHERE config_key IN ('world_name','world_url','world_description','lod_enabled','lod_near_dist','lod_mid_far_dist','lod_far_dist','lod_mid_cap_mode','lod_mid_max_faces','lod_mid_percent','lod_low_target_faces','allow_guest_teleport')
       ORDER BY config_key`
    );
    const data = {};
    result.rows.forEach(r => { data[r.config_key] = r.config_value; });
    // 兜底：如果数据库还没有，返回环境变量里的值
    // world_url 输出前统一规范化（去尾部斜杠）：库里若存的是历史脏值（如 https://miduo100.com/），
    // 后台输入框会直接显示清洗后的地址，管理员随手保存一次即落库修正
    res.json({
      world_name:        data.world_name        || process.env.WORLD_NAME        || '',
      world_url:         _normWorldUrl(data.world_url || process.env.WORLD_URL || ''),
      world_description: data.world_description || '',
      // 游客传送总开关：缺省视为关闭（只有显式存 'true' 才允许游客传送）
      allow_guest_teleport: data.allow_guest_teleport === 'true',
      // 模型 LOD 分级渲染开关：缺省视为开启（只有显式存的 'false' 才关闭）
      lod_enabled:       data.lod_enabled !== 'false',
      // 未配置时使用 30/80/200，保留管理员设置。
      lod_near_dist:     _lodDist(data.lod_near_dist, 30),
      lod_mid_far_dist:  _lodDist(data.lod_mid_far_dist, 80),
      lod_far_dist:      _lodDist(data.lod_far_dist, 200),
      // 变体压缩标准（2026-09-14 用户决策，后台可调）：生成中/低模时按此执行
      lod_mid_cap_mode:     (data.lod_mid_cap_mode === 'percent') ? 'percent' : 'faces',
      lod_mid_max_faces:    _lodDist(data.lod_mid_max_faces, 50000),
      lod_mid_percent:      _lodDist(data.lod_mid_percent, 25),
      lod_low_target_faces: _lodDist(data.lod_low_target_faces, 100)
    });
  } catch (error) {
    console.error('获取世界设置失败:', error);
    res.status(500).json({ error: '获取世界设置失败', details: error.message });
  }
});

/** LOD 分带距离解析：非法/缺失返回默认值 */
function _lodDist(raw, def) {
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : def;
}

/**
 * 世界URL规范化：去首尾空白 + **去掉尾部多余的 `/`**（后台输入框里多打一个 / 会被清洗掉）
 *   例：`https://miduo100.com/` → `https://miduo100.com`、`http://localhost:3002//` → `http://localhost:3002`
 * 只裁尾部斜杠，不动协议/主机/端口/路径正文；合法性仍由 new URL() 校验。
 * 为什么必须清洗：广播出去的 worldUrl 会被对端直接拼成 `${worldUrl}/api/federation/info`，
 * 带尾斜杠就会拼出双斜杠 `//api/...` → 对端心跳永久 404（见 middleware/normalizeSlashes.js 说明）。
 */
function _normWorldUrl(raw) {
  return String(raw === undefined || raw === null ? '' : raw).trim().replace(/\/+$/, '');
}

// 保存世界设置（需要管理员 token；匿名可写会导致联邦 URL 连锁污染）
router.put('/world-settings', authenticateAdminToken, async (req, res) => {
  try {
    const { world_name, world_url, world_description } = req.body;

    // 写入侧规范化（权威）：前端也会即时清洗，这里是防其他调用方（脚本/旧前端）传入脏值
    const worldUrl = _normWorldUrl(world_url);

    if (!world_name || !worldUrl) {
      return res.status(400).json({ error: '世界名称和世界URL为必填项' });
    }

    // 简单校验URL格式
    try { new URL(worldUrl); } catch {
      return res.status(400).json({ error: '世界URL格式不正确，请输入完整URL，如 https://example.com' });
    }

    // 游客传送总开关（可选字段：未传 = 不改动现有值）
    let allowGuestTeleport = null;
    if (req.body.allow_guest_teleport !== undefined && req.body.allow_guest_teleport !== null) {
      const raw = String(req.body.allow_guest_teleport).toLowerCase();
      if (raw !== 'true' && raw !== 'false') {
        return res.status(400).json({ error: 'allow_guest_teleport 必须是 true 或 false' });
      }
      allowGuestTeleport = raw;
    }

    // 模型 LOD 分级渲染开关（可选字段：未传 = 不改动现有值，避免其他调用方误清空）
    let lodEnabled = null;
    if (req.body.lod_enabled !== undefined && req.body.lod_enabled !== null) {
      const raw = String(req.body.lod_enabled).toLowerCase();
      if (raw !== 'true' && raw !== 'false') {
        return res.status(400).json({ error: 'lod_enabled 必须是 true 或 false' });
      }
      lodEnabled = raw;
    }

    // LOD 分带距离（二期 C，可选字段：未传 = 不改动现有值）
    // 约束：均为正整数，且 高模带 < 中模带 < 低模带；合法范围防止填出离谱值
    const LOD_DIST_RULES = [
      { key: 'lod_near_dist',    min: 5,   max: 150 },
      { key: 'lod_mid_far_dist', min: 10,  max: 300 },
      { key: 'lod_far_dist',     min: 50,  max: 2000 },
    ];
    const lodDists = {};
    for (const rule of LOD_DIST_RULES) {
      const v = req.body[rule.key];
      if (v === undefined || v === null || v === '') continue;
      const n = parseInt(v, 10);
      if (!Number.isFinite(n) || n < rule.min || n > rule.max) {
        return res.status(400).json({ error: `${rule.key} 必须是 ${rule.min}~${rule.max} 之间的整数` });
      }
      lodDists[rule.key] = String(n);
    }

    // 变体压缩标准（可选字段：未传 = 不改动现有值）
    let midCapMode = null;
    if (req.body.lod_mid_cap_mode !== undefined && req.body.lod_mid_cap_mode !== null && req.body.lod_mid_cap_mode !== '') {
      const m = String(req.body.lod_mid_cap_mode).toLowerCase();
      if (m !== 'faces' && m !== 'percent') {
        return res.status(400).json({ error: 'lod_mid_cap_mode 必须是 faces 或 percent' });
      }
      midCapMode = m;
    }
    const LOD_FACE_RULES = [
      { key: 'lod_mid_max_faces',    min: 1000, max: 5000000 },
      { key: 'lod_mid_percent',      min: 1,    max: 99 },
      { key: 'lod_low_target_faces', min: 16,   max: 2000 },
    ];
    const lodFaces = {};
    for (const rule of LOD_FACE_RULES) {
      const v = req.body[rule.key];
      if (v === undefined || v === null || v === '') continue;
      const n = parseInt(v, 10);
      if (!Number.isFinite(n) || n < rule.min || n > rule.max) {
        return res.status(400).json({ error: `${rule.key} 必须是 ${rule.min}~${rule.max} 之间的整数` });
      }
      lodFaces[rule.key] = String(n);
    }
    if (lodDists.lod_near_dist && lodDists.lod_mid_far_dist
      && parseInt(lodDists.lod_near_dist, 10) >= parseInt(lodDists.lod_mid_far_dist, 10)) {
      return res.status(400).json({ error: '高模带距离必须小于中模带距离' });
    }
    if (lodDists.lod_mid_far_dist && lodDists.lod_far_dist
      && parseInt(lodDists.lod_mid_far_dist, 10) >= parseInt(lodDists.lod_far_dist, 10)) {
      return res.status(400).json({ error: '中模带距离必须小于低模带距离' });
    }

    const upsert = async (key, value, desc) => {
      await query(
        `INSERT INTO system_config (config_key, config_value, description, updated_at)
         VALUES ($1, $2, $3, NOW())
         ON CONFLICT (config_key)
         DO UPDATE SET config_value = $2, updated_at = NOW()`,
        [key, value, desc]
      );
    };

    await upsert('world_name',        world_name,        '世界名称');
    await upsert('world_url',         worldUrl,          '世界访问URL（对外域名）');
    await upsert('world_description', world_description || '', '世界描述');
    if (allowGuestTeleport !== null) {
      await upsert('allow_guest_teleport', allowGuestTeleport, '允许游客使用传送门与坐标传送（true/false，默认 false）');
    }
    if (lodEnabled !== null) {
      await upsert('lod_enabled', lodEnabled, '模型LOD分级渲染开关（true/false）');
    }
    const LOD_DIST_DESC = {
      lod_near_dist: 'LOD高模带距离(米)，玩家到模型表面 ≤ 该值用高模',
      lod_mid_far_dist: 'LOD中模带距离(米)，高模带外 ≤ 该值用中模',
      lod_far_dist: 'LOD低模带距离(米)，中模带外 ≤ 该值用低模，超出显示蓝方块',
    };
    for (const [key, value] of Object.entries(lodDists)) {
      await upsert(key, value, LOD_DIST_DESC[key]);
    }
    if (midCapMode !== null) {
      await upsert('lod_mid_cap_mode', midCapMode, 'LOD中模压缩方式：faces=按面数上限 / percent=按压缩百分比');
    }
    const LOD_FACE_DESC = {
      lod_mid_max_faces: 'LOD中模面数上限（faces 模式：不管源多大，中模压到该面数以内）',
      lod_mid_percent: 'LOD中模压缩百分比（percent 模式：中模=源×该%）',
      lod_low_target_faces: 'LOD低模目标面数（低模样式标准）',
    };
    for (const [key, value] of Object.entries(lodFaces)) {
      await upsert(key, value, LOD_FACE_DESC[key]);
    }

    let fedSyncWarning = null;
    // 同步更新联邦系统的 world_config 表（保持两者一致）
    try {
      const FederationSystem = require('../federationSystem');
      const existing = await query(
        'SELECT value FROM world_config WHERE key = $1',
        ['federation_config']
      );
      if (existing.rows.length > 0) {
        const fedConfig = parseJsonValue(existing.rows[0].value);
        fedConfig.worldName  = world_name;
        fedConfig.worldUrl   = worldUrl;
        fedConfig.url_source = 'manual';  // 标记：管理员手工设置，重启时 autoFixWorldUrl 跳过覆盖
        await query(
          'UPDATE world_config SET value = $1, updated_at = NOW() WHERE key = $2',
          [JSON.stringify(fedConfig), 'federation_config']
        );
      } else {
        // federation_config 不存在（新部署/精简导入场景）：创建完整配置并打上 manual 标记，
        // 否则重启后 autoFixWorldUrl 会把公网地址覆盖为本机内网IP
        const worldId = `world_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
        const { publicKey, privateKey } = FederationSystem.generateKeyPair();
        const newFedConfig = {
          worldId,
          worldName: world_name,
          worldUrl: worldUrl,
          privateKey,
          publicKey,
          url_source: 'manual'
        };
        await query(
          `INSERT INTO world_config (key, value, created_at, updated_at)
           VALUES ($1, $2, NOW(), NOW())`,
          ['federation_config', JSON.stringify(newFedConfig)]
        );
        console.log('✅ [world-settings] 已创建 federation_config（含 manual 标记）');
      }
      // 同步更新内存中的联邦系统实例（统一处理）
      const fs = getFederationSystem();
      if (fs) {
        fs.worldName = world_name;
        fs.worldUrl  = worldUrl;
      }
    } catch (syncErr) {
      console.error('同步联邦配置失败:', syncErr.message);
      // 原来只打日志 → 前端只看到保存成功，而「本世界联邦信息」仍是旧地址，极难排查。
      // 现在把失败原因回传给前端展示，避免再出现「提示成功但没生效」。
      fedSyncWarning = `世界设置已保存到基础配置，但同步到联邦系统失败：${syncErr.message}。`
        + '「本世界联邦信息」可能仍显示旧地址，请重启服务后再保存一次。';
    }

    // URL变更后：1) 广播通知所有已连接世界  2) 重新注册到中心世界
    const fs = getFederationSystem();
    let federationWarning = null;
    if (fs) {
      // 1. 通知所有已连接的子世界（trusted_worlds）
      fs.broadcastWorldUrlChange().catch(err =>
        console.warn('[config] 广播URL变更通知失败:', err.message)
      );

      // 2. 重新注册到中心世界
      //    本机 URL 为内网时 registerToCentral 会立即返回 private_url（不发请求），
      //    可同步等待并把警告附带进保存响应；公网地址仍保持异步 fire-and-forget
      const { classifyUrlHost } = require('../services/worldReachabilityChecker');
      const connector = getCentralConnector();
      if (connector) {
        if (classifyUrlHost(fs.worldUrl).type !== 'public' && process.env.FEDERATION_ALLOW_PRIVATE !== '1') {
          const regRes = await connector.registerToCentral();
          if (regRes && regRes.reason === 'private_url') {
            console.warn('[config] 中心世界注册跳过：本世界 URL 为内网地址');
            federationWarning = '当前世界地址为内网/本机地址，其他用户无法访问，未注册到联邦。' +
              '如需加入联邦，请配置公网域名或端口映射后重新保存。';
          }
        } else {
          connector.registerToCentral().catch(err =>
            console.warn('[config] 通知中心世界URL变更失败:', err.message)
          );
        }
      }
    }

    // 回传清洗后的地址：前端可据此把输入框同步为规范值
    res.json({ success: true, message: '世界设置已保存', world_url: worldUrl, federationWarning, fedSyncWarning });
  } catch (error) {
    console.error('保存世界设置失败:', error);
    res.status(500).json({ error: '保存世界设置失败', details: error.message });
  }
});

// ===== 模型 LOD 分级渲染开关（公开只读，前端使用） =====

// 前端启动时读取；缺省视为开启，查询失败也不阻断（返回默认 true）
router.get('/lod-enabled', async (req, res) => {
  try {
    const result = await query(
      `SELECT config_key, config_value FROM system_config
       WHERE config_key IN ('lod_enabled','lod_near_dist','lod_mid_far_dist','lod_far_dist')`
    );
    const data = {};
    result.rows.forEach(r => { data[r.config_key] = r.config_value; });
    res.json({
      enabled: data.lod_enabled !== 'false',
      // 与后台设置页保持一致。
      near: _lodDist(data.lod_near_dist, 30),
      mid: _lodDist(data.lod_mid_far_dist, 80),
      far: _lodDist(data.lod_far_dist, 200),
    });
  } catch (error) {
    console.error('获取LOD分级开关失败:', error);
    res.json({ enabled: true, near: 30, mid: 80, far: 200 });
  }
});

// ===== AI 建楼默认层高（公开只读，服务端 recipe 与前端提示用） =====
// system_config.building_floor_height：后台可调，缺省 2.4m。
// 语义：building recipe 每一层的高度。墙件比它矮时引擎沿高度自动堆叠
//（如 Kenney building_block 只有 0.625m 高，叠 4 块刚好 2.4m 一层）——
// 否则"5 层公寓楼"总高只有 3.1m，像个积木玩具。
router.get('/building-floor-height', async (req, res) => {
  try {
    const result = await query(
      "SELECT config_value FROM system_config WHERE config_key = 'building_floor_height'"
    );
    const raw = result.rows.length ? Number(result.rows[0].config_value) : NaN;
    res.json({ floorHeight: (isFinite(raw) && raw > 0 && raw <= 20) ? raw : 2.4 });
  } catch (error) {
    console.error('获取建楼默认层高失败:', error);
    res.json({ floorHeight: 2.4 });
  }
});

// ===== 天气系统 =====

/**
 * 把前端传来的天空 id 规范化并校验。
 * 合法形态：'default'（默认纯色）/ 'proc:xxx'（内置程序化预设）/ world_sky_presets.id
 * @returns {{ok:true,id:string|number}|{ok:false,status:number,error:string}}
 */
async function normalizeSkyId(input) {
  if (input === undefined || input === null || input === '' || input === 'default') {
    return { ok: true, id: 'default' };
  }
  const raw = String(input);
  if (raw.indexOf('proc:') === 0) {
    // 内置程序化预设：不进库，只需校验 key 合法
    if (!isProceduralId(raw)) return { ok: false, status: 400, error: '无效的天空预设' };
    return { ok: true, id: raw };
  }
  const num = parseInt(raw, 10);
  if (!Number.isInteger(num)) return { ok: false, status: 400, error: '无效的天空ID' };
  const r = await query('SELECT id FROM world_sky_presets WHERE id = $1', [num]);
  if (!r.rows.length) return { ok: false, status: 404, error: '选中的天空不存在' };
  return { ok: true, id: num };
}

// 获取当前天气配置
router.get('/weather', async (req, res) => {
  try {
    const result = await query(
      'SELECT config_value FROM game_config WHERE config_key = \'world_weather\''
    );
    if (result.rows.length > 0) {
      const cfg = JSON.parse(result.rows[0].config_value);
      cfg.sky = await resolveSky(cfg); // 内联当前选中的天空（null = 默认天空）
      res.json(cfg);
    } else {
      res.json({
        type: 'clear',
        intensity: 50,
        wind: 20,
        auto_cycle: false,
        cycle_interval: 30,
        sky_id: 'default',
        sky: null
      });
    }
  } catch (error) {
    console.error('获取天气配置失败:', error);
    res.status(500).json({ error: '获取天气配置失败', details: error.message });
  }
});

// 强度和风力允许 0，只在缺失或无法解析时使用默认值。
function weatherPercent(raw, fallback) {
  const n = parseInt(raw);
  return Number.isNaN(n) ? fallback : Math.min(100, Math.max(0, n));
}

// 保存并广播天气配置（需要管理员 token，已接 authenticateAdminToken）
router.put('/weather', authenticateAdminToken, async (req, res) => {
  try {
    const { type, intensity, wind, auto_cycle, cycle_interval, sky_id, sky_link, sky_map } = req.body;
    const validTypes = ['clear', 'rain', 'snow', 'fog', 'storm'];
    if (!validTypes.includes(type)) {
      return res.status(400).json({ error: '无效的天气类型' });
    }

    // 天空库选中项：'default'（默认天空）/ proc:xxx（内置程序化预设）/ world_sky_presets.id
    const skyNorm = await normalizeSkyId(sky_id);
    if (!skyNorm.ok) return res.status(skyNorm.status).json({ error: skyNorm.error });
    const skyId = skyNorm.id;

    /* 【2026-11-16 天空跟随天气】开联动时按天气分别存天空槽位。
       sky_map[type] = { id, env }，env 覆盖天空记录自带的 use_env；
       未配置的天气回落默认天空（纯色），不会因为漏配而报错。 */
    const nextSkyLink = sky_link === true;
    let skyMap = {};
    if (nextSkyLink) {
      const srcMap = (sky_map && typeof sky_map === 'object') ? sky_map : {};
      for (const t of validTypes) {
        const slot = srcMap[t];
        if (!slot) continue;
        const norm = await normalizeSkyId(slot.id);
        if (!norm.ok) {
          return res.status(norm.status).json({ error: '天气「' + t + '」：' + norm.error });
        }
        if (norm.id === 'default') continue;   // 默认天空不必占槽位
        skyMap[t] = { id: norm.id, env: slot.env === true };
      }
    }

    /* 自动天气循环的计时锚点（2026-11-05，与 services/weatherCycleService.js 配套）：
       已经在循环中（关→关、改强度/天空）就沿用原锚点，不打断周期；
       从"关→开"则重置为现在，保证第一次切换在一个完整间隔之后，而不是立刻变天。 */
    const nextAutoCycle = !!auto_cycle;
    let lastSwitchAt = null;
    if (nextAutoCycle) {
      try {
        const prev = await query(
          'SELECT config_value FROM game_config WHERE config_key = \'world_weather\''
        );
        if (prev.rows.length) {
          const prevCfg = JSON.parse(prev.rows[0].config_value);
          if (prevCfg && prevCfg.auto_cycle === true && prevCfg.last_switch_at) {
            lastSwitchAt = prevCfg.last_switch_at;
          }
        }
      } catch (e) {
        // 读旧配置失败就当"新开启"处理，退化为重置锚点
        console.warn('读取旧天气配置失败，天气循环锚点按新开启处理:', e.message);
      }
      if (!lastSwitchAt) lastSwitchAt = new Date().toISOString();
    }

    const weatherConfig = {
      type,
      intensity:      weatherPercent(intensity, 50),
      wind:           weatherPercent(wind, 20),
      auto_cycle:     nextAutoCycle,
      cycle_interval: Math.min(120, Math.max(5, parseInt(cycle_interval) || 30)),
      last_switch_at: lastSwitchAt,
      sky_id:         skyId,
      sky_link:       nextSkyLink,
      sky_map:        skyMap,
      updated_at:     new Date().toISOString()
    };
    // 解析当前应生效的天空：联动开启时按 type 取槽位，否则用 sky_id
    weatherConfig.sky = await resolveSky(weatherConfig);

    await query(
      `INSERT INTO game_config (config_key, config_value, updated_at)
       VALUES ('world_weather', $1, NOW())
       ON CONFLICT (config_key)
       DO UPDATE SET config_value = $1, updated_at = NOW()`,
      [JSON.stringify(weatherConfig)]
    );

    // 通过 WebSocket 广播给所有玩家
    try {
      const { broadcastToAll } = require('../websocket/wsServer');
      broadcastToAll({
        type: 'WEATHER_CHANGE',
        payload: weatherConfig
      });
    } catch (wsErr) {
      console.warn('WebSocket广播天气失败（可能WS尚未初始化）:', wsErr.message);
    }

    res.json({ success: true, message: '天气已更新并广播', weather: weatherConfig });
  } catch (error) {
    console.error('保存天气配置失败:', error);
    res.status(500).json({ error: '保存天气配置失败', details: error.message });
  }
});

// ===== 系统语言设置 =====

// 获取系统语言设置（公开接口，前端可调用）
router.get('/language', async (req, res) => {
  try {
    const result = await query(
      'SELECT config_value FROM system_config WHERE config_key = $1',
      ['default_language']
    );
    
    if (result.rows.length > 0) {
      res.json({ language: result.rows[0].config_value });
    } else {
      res.json({ language: 'zh-CN' }); // 默认中文
    }
  } catch (error) {
    console.error('获取语言设置失败:', error);
    res.status(500).json({ error: 'Failed to get language setting', details: error.message });
  }
});

// 保存系统语言设置（需要管理员 token，已接 authenticateAdminToken）
router.put('/language', authenticateAdminToken, async (req, res) => {
  try {
    const { language } = req.body;
    
    if (!language || !['zh-CN', 'en-US'].includes(language)) {
      return res.status(400).json({ error: 'Invalid language. Use zh-CN or en-US' });
    }

    await query(
      `INSERT INTO system_config (config_key, config_value, description, updated_at)
       VALUES ('default_language', $1, '系统默认语言', NOW())
       ON CONFLICT (config_key)
       DO UPDATE SET config_value = $1, updated_at = NOW()`,
      [language]
    );

    // 站点默认值仅用于首次语言匹配，不改变在线用户的个人选择。
    res.json({ success: true, message: 'Language updated', language });
  } catch (error) {
    console.error('保存语言设置失败:', error);
    res.status(500).json({ error: 'Failed to save language setting', details: error.message });
  }
});

// ===== 网站备案：单独保存，避免修改世界地址或触发联邦同步 =====
router.get('/filings', async (req, res) => {
  try {
    const { rows } = await query(
      'SELECT config_key, config_value FROM system_config WHERE config_key = ANY($1)',
      [FILING_KEYS]
    );
    res.json(normalizeFilings(Object.fromEntries(rows.map(r => [r.config_key, r.config_value]))));
  } catch (error) {
    console.error('获取网站备案失败:', error);
    res.status(500).json({ error: '获取网站备案失败' });
  }
});

router.put('/filings', authenticateAdminToken, async (req, res) => {
  // 每种备案按“号码、链接”成对更新，空号码清除该项，未提交的另一组保持不变。
  const keys = FILING_KEYS.filter(k => req.body?.[k.replace(/_url$/, '_number')] !== undefined);
  if (!keys.length) return res.status(400).json({ error: '请提交备案号，留空表示清除' });
  let data;
  try {
    data = normalizeFilings(req.body, { strict: true });
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }
  try {
    await query(
      `INSERT INTO system_config (config_key, config_value, description, updated_at)
       SELECT key, value, label, NOW() FROM unnest($1::text[], $2::text[], $3::text[]) AS f(key, value, label)
       ON CONFLICT (config_key) DO UPDATE SET config_value = EXCLUDED.config_value, updated_at = NOW()`,
      [keys, keys.map(k => data[k]), keys.map(k => FILING_LABELS[k])]
    );
    seoHtml._reset();
    res.json({ success: true, ...Object.fromEntries(keys.map(k => [k, data[k]])) });
  } catch (error) {
    console.error('保存网站备案失败:', error);
    res.status(500).json({ error: '保存网站备案失败' });
  }
});

// ===== SEO 配置 =====

// 获取 SEO 配置（公开接口，前端可调用）
router.get('/seo', async (req, res) => {
  try {
    const keys = ['seo_title', 'seo_description', 'seo_keywords'];
    const result = await query(
      `SELECT config_key, config_value FROM system_config
       WHERE config_key = ANY($1)`,
      [keys]
    );
    const data = {};
    // 与首页服务端注入器口径一致：去掉首尾空白
    // （否则会出现"后台标题末尾带空格、爬虫拿到的被 trim"的伪不一致）
    result.rows.forEach(r => { data[r.config_key] = String(r.config_value || '').trim(); });

    res.json({
      seo_title:       data.seo_title       || DEFAULT_SEO.title,
      seo_description: data.seo_description || DEFAULT_SEO.description,
      seo_keywords:    data.seo_keywords    || DEFAULT_SEO.keywords
    });
  } catch (error) {
    console.error('获取SEO配置失败:', error);
    res.status(500).json({ error: '获取SEO配置失败' });
  }
});

// 保存 SEO 配置（需要管理员 token，已接 authenticateAdminToken）
router.put('/seo', authenticateAdminToken, async (req, res) => {
  try {
    const { seo_title, seo_description, seo_keywords } = req.body;

    const upsert = async (key, value, desc) => {
      await query(
        `INSERT INTO system_config (config_key, config_value, description, updated_at)
         VALUES ($1, $2, $3, NOW())
         ON CONFLICT (config_key)
         DO UPDATE SET config_value = $2, description = $3, updated_at = NOW()`,
        [key, value || '', desc]
      );
    };

    await upsert('seo_title',       seo_title,       'SEO标题（Title）');
    await upsert('seo_description', seo_description, 'SEO描述（Description）');
    await upsert('seo_keywords',    seo_keywords,    'SEO关键词（Keywords）');

    res.json({ success: true, message: 'SEO配置已保存' });
  } catch (error) {
    console.error('保存SEO配置失败:', error);
    res.status(500).json({ error: '保存SEO配置失败' });
  }
});

module.exports = router;

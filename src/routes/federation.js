/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 */
/**
 * 联邦系统API路由
 * 处理跨世界传送、世界互联等功能
 */

const express = require('express');
const router = express.Router();
const FederationSystem = require('../federationSystem');
const CentralWorldConnector = require('../centralWorldConnector');
const { query } = require('../database/db');
const { parseJsonValue } = require('../utils/jsonValue');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const crypto = require('crypto');
const axios = require('axios');
const { authenticateToken } = require('../middleware/auth');
const { authenticateAdminToken } = require('../middleware/adminAuth');
const trustManager = require('../services/federationTrustManager');
const { upsertTrustedWorld, endpointKey, backfillEndpointKeys } = require('../services/trustedWorldStore');
const { checkRegistration } = require('../services/worldReachabilityChecker');
const { findOrCreateFederatedUser } = require('../services/federationUserProvisioner');
const { loadTemplateBundle } = require('../services/federatedTemplateBundle');
const fedPetService = require('../services/fedPetService');
const petVisits = require('../services/petVisitService');

// 初始化联邦系统
let federationSystem = null;
let centralConnector = null;

// 检查必要的环境变量
function checkEnvVariables() {
  if (!process.env.JWT_SECRET) {
    console.error('❌ 缺少必要的环境变量: JWT_SECRET');
    throw new Error('缺少必要的环境变量: JWT_SECRET');
  }
}

// 初始化函数（在服务器启动时调用）
async function initFederation() {
  try {
    // 检查环境变量
    checkEnvVariables();
    
    // 从数据库获取或创建世界配置
    const configResult = await query(
      'SELECT * FROM world_config WHERE key = $1',
      ['federation_config']
    );

    let config;
    
    if (configResult.rows.length === 0) {
      // 首次初始化：生成密钥对
      const { publicKey, privateKey } = FederationSystem.generateKeyPair();
      const worldId = generateWorldId();
      
      // 世界地址优先级：后台配过的 system_config.world_url → .env WORLD_URL → 本机地址。
      // 历史问题：只看 .env，导致后台已配好公网地址后，重建身份又被 .env 的旧域名覆盖。
      let initialWorldUrl = '';
      let initialWorldName = '';
      try {
        const sc = await query(
          `SELECT config_key, config_value FROM system_config WHERE config_key IN ('world_url','world_name')`
        );
        for (const row of sc.rows) {
          const v = String(row.config_value || '').trim();
          if (row.config_key === 'world_url' && v) initialWorldUrl = v;
          if (row.config_key === 'world_name' && v) initialWorldName = v;
        }
      } catch (_) { /* 配置表异常时不阻断首次初始化 */ }
      if (!initialWorldUrl) initialWorldUrl = String(process.env.WORLD_URL || '').trim();
      if (!initialWorldUrl) initialWorldUrl = `http://localhost:${process.env.PORT || 3002}`;
      if (!initialWorldName) initialWorldName = String(process.env.WORLD_NAME || '').trim() || '虚拟世界';

      config = {
        worldId,
        worldName: initialWorldName,
        worldUrl: initialWorldUrl,
        privateKey,
        publicKey
      };

      // 保存到数据库
      try {
        await query(
          `INSERT INTO world_config (key, value, created_at) 
           VALUES ($1, $2, NOW())`,
          ['federation_config', JSON.stringify(config)]
        );
        console.log('✅ 联邦系统初始化完成，世界ID:', worldId);

        // 【首次部署赠送1个月订阅】
        try {
          const adminResult = await query(
            `SELECT id FROM admin_users ORDER BY id ASC LIMIT 1`
          );
          if (adminResult.rows.length > 0) {
            const userId = adminResult.rows[0].id;
            // 检查 user_subscriptions 表是否存在
            const tableCheck = await query(
              `SELECT EXISTS (SELECT FROM information_schema.tables WHERE table_name = 'user_subscriptions')`
            );
            if (tableCheck.rows[0].exists) {
              const expiresAt = new Date();
              expiresAt.setMonth(expiresAt.getMonth() + 1);
              await query(
                `INSERT INTO user_subscriptions (user_id, months, amount_cents, payment_method, started_at, expires_at, note)
                 VALUES ($1, 1, 0, 'free_trial', NOW(), $2, '首次部署赠送一个月')`,
                [userId, expiresAt]
              );
              console.log(`🎁 首次部署赠送1个月订阅: 用户ID=${userId}, 到期=${expiresAt.toISOString().split('T')[0]}`);
            }
          } else {
            console.log('⚠️ 首次部署但无管理员用户，跳过赠送订阅');
          }
        } catch (subError) {
          console.warn('⚠️ 赠送订阅失败（可能表未创建）:', subError.message);
        }
      } catch (dbError) {
        console.error('❌ 保存联邦系统配置失败:', dbError);
        throw dbError;
      }
    } else {
      config = parseJsonValue(configResult.rows[0].value);
      console.log('✅ 联邦系统加载完成，世界ID:', config.worldId);
    }

    // 创建联邦系统实例
    federationSystem = new FederationSystem(config);

    // 加载已信任的世界列表
    await loadTrustedWorlds();

    // 创建中心世界连接器
    centralConnector = new CentralWorldConnector(federationSystem);

    // 自动连接到中心世界（如果配置了）
    await centralConnector.autoConnectToCentral();

    // 向中心世界注册（如果连接成功）
    await centralConnector.registerToCentral();

    return federationSystem;

  } catch (error) {
    console.error('❌ 联邦系统初始化失败:', error);
    throw error;
  }
}

// 生成唯一的世界ID
function generateWorldId() {
  return `world_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
}

// 加载已信任的世界列表
async function loadTrustedWorlds() {
  try {
    // 【2026-10-31】补齐 endpoint_key（幂等；旧库首次升级时用，撞唯一索引只告警不阻断）
    await backfillEndpointKeys();

    const result = await query(
      'SELECT * FROM trusted_worlds WHERE enabled = true'
    );

    const byEndpoint = new Map();
    for (const world of result.rows) {
      federationSystem.trustWorld(
        world.world_id,
        world.world_name,
        world.world_url,
        world.public_key
      );

      const key = world.endpoint_key || endpointKey(world.world_url) || String(world.world_url);
      if (!byEndpoint.has(key)) byEndpoint.set(key, []);
      byEndpoint.get(key).push(world.world_id);
    }

    // 同一端点（忽略 http/https）仍有多条 = 改造前留下的历史重复；不自动删，只提示人工处理
    for (const [key, ids] of byEndpoint.entries()) {
      if (ids.length > 1) {
        console.warn(`⚠️ [联邦] 端点 ${key} 存在 ${ids.length} 条信任记录：${ids.join(', ')}；` +
          '请在后台「联邦与传送 → 受信任世界」保留一条并删除其余（或点「重新绑定」）');
      }
    }

    console.log(`✅ 已加载 ${result.rows.length} 个信任的世界（${byEndpoint.size} 个端点）`);
  } catch (error) {
    console.error('加载信任世界列表失败:', error);
  }
}

// 通用错误处理函数
function handleError(res, error, message) {
  console.error(`${message}:`, error);
  res.status(500).json({
    success: false,
    error: error.message || '内部服务器错误'
  });
}

// 获取当前世界信息
router.get('/info', (req, res) => {
  if (!federationSystem) {
    return res.status(503).json({
      success: false,
      error: '联邦系统未初始化'
    });
  }

  res.json({
    success: true,
    world: {
      worldId: federationSystem.worldId,
      worldName: federationSystem.worldName,
      worldUrl: federationSystem.worldUrl,
      publicKey: federationSystem.publicKey
    }
  });
});

// 重新生成本世界ID和密钥对（管理员专用，用于解决世界ID冲突）
router.post('/reset-identity', authenticateAdminToken, async (req, res) => {
  if (!federationSystem) {
    return res.status(503).json({ success: false, error: '联邦系统未初始化' });
  }
  try {
    const { publicKey, privateKey } = FederationSystem.generateKeyPair();
    const newWorldId = `world_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

    const newConfig = {
      worldId: newWorldId,
      worldName: federationSystem.worldName,
      worldUrl: federationSystem.worldUrl,
      privateKey,
      publicKey
    };

    // 更新数据库
    await query(
      `UPDATE world_config SET value = $1, updated_at = NOW() WHERE key = $2`,
      [JSON.stringify(newConfig), 'federation_config']
    );

    // 更新内存
    federationSystem.worldId   = newWorldId;
    federationSystem.publicKey = publicKey;
    federationSystem.privateKey = privateKey;

    res.json({ success: true, message: '世界身份已重置', worldId: newWorldId });
  } catch (error) {
    handleError(res, error, '重置世界身份失败');
  }
});

// 获取已连接的世界列表
router.get('/worlds', (req, res) => {
  if (!federationSystem) {
    return res.status(503).json({
      success: false,
      error: '联邦系统未初始化'
    });
  }

  res.json({
    success: true,
    worlds: federationSystem.getConnectedWorlds()
  });
});

// 获取单个世界详情
router.get('/worlds/:worldId', (req, res) => {
  if (!federationSystem) {
    return res.status(503).json({
      success: false,
      error: '联邦系统未初始化'
    });
  }

  const { worldId } = req.params;
  const world = federationSystem.trustedWorlds.get(worldId);

  if (!world) {
    return res.status(404).json({
      success: false,
      error: '世界不存在或未信任'
    });
  }

  // 模拟世界状态数据
  const worldInfo = {
    worldId: world.worldId,
    worldName: world.worldName,
    worldUrl: world.worldUrl,
    worldDescription: `这是${world.worldName}世界的描述`,
    onlineUsers: Math.floor(Math.random() * 100),
    portalCount: Math.floor(Math.random() * 20),
    status: 'online',
    trustedAt: world.trustedAt
  };

  res.json({
    success: true,
    world: worldInfo
  });
});

// 移除信任世界（管理员专用）
router.delete('/worlds/:worldId', authenticateAdminToken, async (req, res) => {
  if (!federationSystem) {
    return res.status(503).json({ success: false, error: '联邦系统未初始化' });
  }
  const { worldId } = req.params;
  if (!federationSystem.trustedWorlds.has(worldId)) {
    return res.status(404).json({ success: false, error: '世界不存在或未信任' });
  }
  try {
    // 从内存移除
    federationSystem.trustedWorlds.delete(worldId);
    // 从数据库移除
    await query('DELETE FROM trusted_worlds WHERE world_id = $1', [worldId]);
    res.json({ success: true, message: '已移除信任世界' });
  } catch (error) {
    handleError(res, error, '移除信任世界失败');
  }
});

// 获取角色模板资源引用
router.get('/character-templates/references/:templateId', securityCheck, async (req, res) => {
  try {
    const { templateId } = req.params;
    
    const result = await federationSystem.getCharacterTemplateReferences(templateId);
    
    if (result.success) {
      res.json(result);
    } else {
      res.status(404).json(result);
    }
  } catch (error) {
    handleError(res, error, '获取角色模板资源引用失败');
  }
});

// 接收角色模板资源引用
router.post('/character-templates/import-references', securityCheck, async (req, res) => {
  try {
    const importData = req.body;
    
    // 验证请求数据
    if (!importData.sourceWorldId || !importData.sourceTemplateId || !importData.templateData || !importData.resources) {
      return res.status(400).json({
        success: false,
        error: '缺少必要的角色模板信息'
      });
    }

    const result = await federationSystem.importCharacterTemplateReferences(importData);
    
    if (result.success) {
      res.json(result);
    } else {
      res.status(500).json(result);
    }
  } catch (error) {
    handleError(res, error, '导入角色模板资源引用失败');
  }
});

// 获取用户联邦模板列表
router.get('/character-templates/user/:userId', securityCheck, async (req, res) => {
  try {
    const { userId } = req.params;
    
    // 查询用户联邦模板
    // 避免 JOIN 操作，因为字段类型不匹配
    let result;
    if (!isValidUUID(userId)) {
      result = await query(`
        SELECT 
          ft.*
        FROM federation_templates ft
        WHERE ft.user_id IS NULL
      `);
    } else {
      result = await query(`
        SELECT 
          ft.*
        FROM federation_templates ft
        WHERE ft.user_id = $1 OR ft.user_id IS NULL
      `, [userId]);
    }

    // 为了获取模板名称，我们需要单独查询 character_templates 表
    // 但需要处理类型转换
    const templatesWithNames = [];
    for (const template of result.rows) {
      let templateName = '未知模板';
      if (template.local_template_id) {
        try {
          const nameResult = await query(`
            SELECT name 
            FROM character_templates 
            WHERE id::text = $1
          `, [template.local_template_id]);
          
          if (nameResult.rows.length > 0) {
            templateName = nameResult.rows[0].name;
          }
        } catch (error) {
          console.error('获取模板名称失败:', error);
        }
      }
      
      templatesWithNames.push({
        ...template,
        template_name: templateName
      });
    }

    res.json({
      success: true,
      templates: templatesWithNames.map(row => ({
        id: row.id,
        user_id: row.user_id,
        source_world_id: row.source_world_id,
        source_template_id: row.source_template_id,
        local_template_id: row.local_template_id,
        template_name: row.template_name,
        is_federated: false, // 需要从character_templates获取，但为了避免JOIN，我们默认设置为false
        is_active: row.is_active,
        bone_map: row.bone_map,
        anim_adapt: row.anim_adapt,
        created_at: row.created_at,
        updated_at: row.updated_at
      }))
    });
  } catch (error) {
    handleError(res, error, '获取用户联邦模板列表失败');
  }
});

// 验证UUID格式的函数
function isValidUUID(str) {
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  return uuidPattern.test(str);
}

// 切换用户当前使用的模板
router.post('/character-templates/switch', securityCheck, async (req, res) => {
  try {
    const { userId, templateId, templateSource } = req.body;

    if (!userId || !templateId || !templateSource) {
      return res.status(400).json({
        success: false,
        error: '缺少必要的参数'
      });
    }

    if (templateSource === 'local') {
      // 切换到本地模板
      await query(`
        UPDATE federation_templates 
        SET is_active = FALSE 
        WHERE user_id = $1
      `, [userId]);
      
      res.json({
        success: true,
        message: '已切换到本地模板',
        activeTemplate: null
      });
    } else if (templateSource === 'federated') {
      // 切换到联邦模板
      await query(`
        UPDATE federation_templates 
        SET is_active = FALSE 
        WHERE user_id = $1
      `, [userId]);
      
      await query(`
        UPDATE federation_templates 
        SET is_active = TRUE 
        WHERE user_id = $1 AND local_template_id = $2
      `, [userId, templateId]);

      // 获取激活的模板信息
      const activeTemplateResult = await query(`
        SELECT 
          ft.*
        FROM federation_templates ft
        WHERE ft.user_id = $1 AND ft.is_active = TRUE
      `, [userId]);

      // 为了获取模板名称，我们需要单独查询 character_templates 表
      let activeTemplate = null;
      if (activeTemplateResult.rows.length > 0) {
        const template = activeTemplateResult.rows[0];
        let templateName = '未知模板';
        
        if (template.local_template_id) {
          try {
            const nameResult = await query(`
              SELECT name 
              FROM character_templates 
              WHERE id::text = $1
            `, [template.local_template_id]);
            
            if (nameResult.rows.length > 0) {
              templateName = nameResult.rows[0].name;
            }
          } catch (error) {
            console.error('获取模板名称失败:', error);
          }
        }
        
        activeTemplate = {
          ...template,
          template_name: templateName
        };
      }

      res.json({
        success: true,
        message: '已切换到联邦模板',
        activeTemplate: activeTemplate
      });
    } else {
      return res.status(400).json({
        success: false,
        error: '无效的模板来源'
      });
    }
  } catch (error) {
    handleError(res, error, '切换角色模板失败');
  }
});

// 获取联邦模板详细信息
router.get('/character-templates/federated/:templateId', securityCheck, async (req, res) => {
  try {
    const { templateId } = req.params;
    
    const result = await query(`
      SELECT 
        ft.*,
        ct.name AS template_name,
        ct.is_federated,
        ct.source_world_id,
        ct.source_template_id,
        ct.bone_map,
        ct.anim_adapt,
        ct.resource_urls
      FROM federation_templates ft
      LEFT JOIN character_templates ct ON ft.local_template_id = ct.id
      WHERE ft.id = $1
    `, [templateId]);

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: '联邦模板不存在'
      });
    }

    res.json({
      success: true,
      template: result.rows[0]
    });
  } catch (error) {
    handleError(res, error, '获取联邦模板详细信息失败');
  }
});

// 删除联邦模板引用
router.delete('/character-templates/federated/:templateId', securityCheck, async (req, res) => {
  try {
    const { templateId } = req.params;
    
    const result = await query(`
      SELECT * FROM federation_templates WHERE id = $1
    `, [templateId]);

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: '联邦模板不存在'
      });
    }

    const template = result.rows[0];
    
    // 删除联邦模板记录
    await query(`DELETE FROM federation_templates WHERE id = $1`, [templateId]);
    
    // 删除角色模板（如果是联邦创建的）
    await query(`DELETE FROM character_templates WHERE id = $1 AND is_federated = TRUE`, [template.local_template_id]);

    res.json({
      success: true,
      message: '联邦模板引用已删除'
    });
  } catch (error) {
    handleError(res, error, '删除联邦模板引用失败');
  }
});

// 安全检查中间件
function securityCheck(req, res, next) {
  if (!federationSystem) {
    return res.status(503).json({
      success: false,
      error: '联邦系统未初始化'
    });
  }

  // 获取客户端IP
  const clientIp = req.ip || req.connection.remoteAddress || req.socket.remoteAddress || req.connection.socket.remoteAddress;
  
  // 检查IP是否允许访问
  if (!federationSystem.isIpAllowed(clientIp)) {
    return res.status(429).json({
      success: false,
      error: '请求过于频繁，请稍后再试'
    });
  }

  next();
}

// ═══════════════════════════════════════════════════════════════════════════
// 联邦角色「引用式」接口（2026-11-30 新增）
//
// 背景：传送 token 里原先打包角色完整配置（GLB + 17 段动画 + 骨骼映射 + 音效），
// 而 token 走 URL 参数 → 长度随骨骼数线性膨胀（0 骨 6KB / 67 骨 9.7KB），
// 超 Nginx 8K 上限回程直接 414，玩家被困在目标世界无法返回。
// 改造后 token 只带 { sourceWorldUrl, templateId }，目标世界按需回源拉整行记录。
//
// 为什么是两个接口（一个给浏览器、一个给服务器）：
//   签名必须用**调用方私钥**，而私钥只在服务器上。浏览器拿不到私钥，所以：
//     ① 浏览器 → 自己的服务器（同源、玩家 JWT）：POST /fetch-character-template
//     ② 自己的服务器 → 源世界（服务端到服务端、RSA 签名）：GET /character-template/:id
//
// 本段是**纯新增**：不修改任何既有路由，老 token（内联 characterConfig）继续走老路径。
// ═══════════════════════════════════════════════════════════════════════════

const FED_TEMPLATE_TIMEOUT_MS = 3000;          // 回源超时：3s 后一律走降级，绝不拖住进世界
const FED_TEMPLATE_TS_TOLERANCE = 60;          // 时间戳允许偏差（秒），防重放
const FED_TEMPLATE_CACHE_TTL_MS = 30 * 60 * 1000; // 服务端缓存兜底上限（版本键是 glbHash）
const FED_TEMPLATE_CACHE_MAX = 200;            // 缓存条目上限，防内存无界增长
const FED_TEMPLATE_RATE_LIMIT = 300;           // 独立限速桶（次/分钟）
const FED_TEMPLATE_RATE_WINDOW = 60 * 1000;

// 拉模板专用限速桶。
// ⚠️ 刻意不复用 securityCheck：那个桶是**所有联邦接口共用 60 次/分/IP**，
//    而回源请求的 IP 是对方世界服务器 —— 多人同时传送会互相挤占，
//    还会连带把 sync-user / handshake 打到 429。
const _fedTemplateHits = new Map();   // ip -> { count, windowStart }
// 目标世界侧的模板缓存：`实际拨通的源世界地址|templateId` -> { data, at }
// key 里带地址是必须的：同一 templateId 在不同源世界的资源绝对地址不同。
const _fedTemplateCache = new Map();

function fedTemplateRateLimit(req, res, next) {
  const ip = req.ip || req.connection.remoteAddress || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const rec = _fedTemplateHits.get(ip);

  if (!rec || now - rec.windowStart > FED_TEMPLATE_RATE_WINDOW) {
    _fedTemplateHits.set(ip, { count: 1, windowStart: now });
    // 顺带清理过期桶（只在桶数量偏大时做，避免每请求都遍历）
    if (_fedTemplateHits.size > 500) {
      for (const [k, v] of _fedTemplateHits) {
        if (now - v.windowStart > FED_TEMPLATE_RATE_WINDOW) _fedTemplateHits.delete(k);
      }
    }
    return next();
  }

  rec.count++;
  if (rec.count > FED_TEMPLATE_RATE_LIMIT) {
    return res.status(429).json({
      success: false,
      code: 'FEDERATION_RATE_LIMITED',
      error: '请求过于频繁，请稍后再试'
    });
  }
  next();
}

/** 签名原文：`${templateId}|${worldId}|${ts}`（两端必须逐字节一致） */
function fedSignPayload(templateId, worldId, ts) {
  return `${templateId}|${worldId}|${ts}`;
}

/** 用本世界私钥签名（调用方 = 目标世界） */
function signFedTemplateRequest(templateId, worldId, ts) {
  const buf = crypto.sign('sha256', Buffer.from(fedSignPayload(templateId, worldId, ts), 'utf8'), federationSystem.privateKey);
  return buf.toString('base64url');
}

/** 用调用方世界公钥验签（被调用方 = 源世界） */
function verifyFedTemplateSignature(templateId, worldId, ts, sig, publicKey) {
  try {
    if (!publicKey) return false;
    // 容错：标准 base64 的 +/ 被 URL 编码后可能原样传过来
    const normalized = String(sig).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const sigBuf = Buffer.from(normalized, 'base64url');
    return crypto.verify('sha256', Buffer.from(fedSignPayload(templateId, worldId, ts), 'utf8'), publicKey, sigBuf);
  } catch (e) {
    return false;
  }
}

/** 在本世界信任表里按地址找世界（端点头比对：忽略协议、尾斜杠，比端口） */
function findTrustedWorldByUrl(url) {
  const want = endpointKey(String(url || '').trim());
  if (!want) return null;
  for (const w of federationSystem.trustedWorlds.values()) {
    const k = endpointKey(w.worldUrl) || String(w.worldUrl || '');
    if (k === want) return w;
  }
  return null;
}

/**
 * 这个地址是不是「本世界自己」？
 *
 * 为什么必须单独判：角色模板本来就归本世界所有时，玩家 A→B→A 回来，
 * B 透传的 templateRef 仍然指向 A（这是**正确**的多跳行为，不漂移）。
 * 但 A 的信任表里没有自己 —— 按常规 SSRF 白名单会被自己拒掉，
 * 降级成「只有模型」，表现就是回程角色没有动作（2026-11-30 生产实测踩到）。
 *
 * 两个判据：① 等于本世界配置的 worldUrl；② 等于本次请求的 Host
 * （世界可能通过多个域名/IP 访问，浏览器用的那个 origin 一定会出现在 Host 里）。
 */
function isSelfEndpoint(url, req) {
  const want = endpointKey(String(url || '').trim());
  if (!want) return false;
  const selfKey = endpointKey(federationSystem.worldUrl);
  if (selfKey && want === selfKey) return true;
  const hostKey = req && req.get ? endpointKey(`http://${req.get('host') || ''}`) : null;
  return !!(hostKey && want === hostKey);
}

/** 相对资源路径 → 绝对 URL（绝对地址 / 协议相对地址原样保留） */
function absolutizeUrl(u, base) {
  if (typeof u !== 'string') return u;
  const s = u.trim();
  if (!s || s === 'null') return u;
  if (/^https?:\/\//i.test(s)) return s;
  const root = base.replace(/\/+$/, '');
  if (s.startsWith('//')) return root.replace(/^https?:/i, '') + s;
  if (s.startsWith('/')) return root + s;
  return root + '/' + s;
}

/**
 * 音效字典绝对化：值可能是 string / string[] / {url} / {urls:[]} / {synth:{...}}。
 * **绝不改动非 URL 结构** —— `{ synth: {...} }` 是合成音参数，改了就没声音。
 */
function absolutizeSoundDict(dict, base) {
  const out = {};
  Object.keys(dict || {}).forEach(k => {
    const v = dict[k];
    if (typeof v === 'string') {
      out[k] = absolutizeUrl(v, base);
    } else if (Array.isArray(v)) {
      out[k] = v.map(x => (typeof x === 'string' ? absolutizeUrl(x, base) : x));
    } else if (v && typeof v === 'object') {
      const copy = Object.assign({}, v);
      if (typeof copy.url === 'string') copy.url = absolutizeUrl(copy.url, base);
      if (Array.isArray(copy.urls)) copy.urls = copy.urls.map(x => (typeof x === 'string' ? absolutizeUrl(x, base) : x));
      out[k] = copy;
    } else {
      out[k] = v;
    }
  });
  return out;
}

/**
 * 把模板包里所有资源地址变成绝对地址。
 * 用的是**实际拨通了的源世界地址**（不是源世界自报的 worldUrl）——
 * 源世界后台配错域名 / 换过域名时，自报地址可能是死链，而拨通地址一定可达。
 */
function absolutizeTemplate(template, base) {
  if (!template) return template;
  const t = Object.assign({}, template);
  t.glbUrl = template.glbUrl ? absolutizeUrl(template.glbUrl, base) : null;
  t.thumbnailUrl = template.thumbnailUrl ? absolutizeUrl(template.thumbnailUrl, base) : null;
  t.animUrls = {};
  Object.keys(template.animUrls || {}).forEach(k => {
    t.animUrls[k] = absolutizeUrl(template.animUrls[k], base);
  });
  if (template.weaponConfig && typeof template.weaponConfig === 'object') {
    t.weaponConfig = Object.assign({}, template.weaponConfig);
    if (typeof t.weaponConfig.glb_url === 'string') {
      t.weaponConfig.glb_url = absolutizeUrl(t.weaponConfig.glb_url, base);
    }
  }
  t.anim_sounds = absolutizeSoundDict(template.anim_sounds, base);
  t.weapon_sounds = absolutizeSoundDict(template.weapon_sounds, base);
  return t;
}

/**
 * ① 源世界侧：按模板 ID 返回整行配置（服务端到服务端调用）
 *
 * 四重鉴权，缺一不可：
 *   1. worldId ∈ federationSystem.trustedWorlds（**内存 Map**，不查表）
 *      —— trustedWorlds 是启动时从表载入、握手后即时更新的；直接查表会漏掉
 *         「刚握手还没落库」或「要重启才重载」的世界。
 *   2. sig = 调用方私钥对 `${templateId}|${worldId}|${ts}` 的签名，用该世界公钥验
 *      —— worldId 是调用方**自称**的，任何人都能伪造，签名才能证明身份。
 *   3. |now - ts| ≤ 60 秒（防重放）
 *   4. 独立限速桶（中间件，先于以上三步执行）
 *
 * 身份放 query 而非 header：服务端到服务端不受 CORS 约束，放 query 便于 curl 调试，
 * 也不会被 Access-Control-Allow-Headers 白名单卡住。
 */
router.get('/character-template/:templateId', fedTemplateRateLimit, async (req, res) => {
  try {
    if (!federationSystem) {
      return res.status(503).json({ success: false, error: '联邦系统未初始化' });
    }

    const templateId = String(req.params.templateId || '').trim();
    const worldId = String(req.query.worldId || '').trim();
    const ts = String(req.query.ts || '').trim();
    const sig = String(req.query.sig || '').trim();

    if (!templateId || !worldId || !ts || !sig) {
      return res.status(400).json({
        success: false,
        code: 'FEDERATION_BAD_REQUEST',
        error: '缺少必要参数：worldId / ts / sig'
      });
    }

    // ① 信任校验（内存 Map）
    const caller = federationSystem.trustedWorlds.get(worldId);
    if (!caller) {
      console.warn(`[FedTemplate] 拒绝(未信任世界): ${worldId} → ${templateId}`);
      return res.status(403).json({
        success: false,
        code: 'FEDERATION_SOURCE_UNTRUSTED',
        error: '调用方世界未在本世界信任列表中'
      });
    }

    // ② 验签
    if (!verifyFedTemplateSignature(templateId, worldId, ts, sig, caller.publicKey)) {
      console.warn(`[FedTemplate] 拒绝(验签失败): ${caller.worldName || worldId} → ${templateId}`);
      return res.status(403).json({
        success: false,
        code: 'FEDERATION_BAD_SIGNATURE',
        error: '请求签名校验失败'
      });
    }

    // ③ 时间戳（防重放）。签名覆盖了 ts，所以必须先验签再判过期，
    //    否则任何人都能构造"过期"请求来掩盖身份。
    const tsNum = Number(ts);
    const drift = Number.isFinite(tsNum) ? Math.abs(Math.floor(Date.now() / 1000) - tsNum) : Infinity;
    if (drift > FED_TEMPLATE_TS_TOLERANCE) {
      console.warn(`[FedTemplate] 拒绝(时间戳过期): ${caller.worldName || worldId} drift=${drift}s`);
      return res.status(403).json({
        success: false,
        code: 'FEDERATION_STALE_REQUEST',
        error: `请求时间戳偏差过大（${drift}s > ${FED_TEMPLATE_TS_TOLERANCE}s）`
      });
    }

    // ④ 取数据
    const bundle = await loadTemplateBundle(templateId);
    if (!bundle.ok) {
      if (bundle.code === 'INACTIVE') {
        return res.status(410).json({
          success: false,
          code: 'FEDERATION_TEMPLATE_INACTIVE',
          error: '模板已停用'
        });
      }
      return res.status(404).json({
        success: false,
        code: 'FEDERATION_TEMPLATE_NOT_FOUND',
        error: '模板不存在'
      });
    }

    const t = bundle.template;
    console.log(`[FedTemplate] 源世界响应 ${caller.worldName || worldId}: ${templateId}` +
      ` (${Object.keys(t.animUrls).length} 段动画, ${Object.keys(t.boneMapConfig || {}).length} 骨)`);

    res.json({
      success: true,
      template: t,
      sourceWorldUrl: federationSystem.worldUrl
    });
  } catch (error) {
    handleError(res, error, '[FedTemplate] 读取模板失败');
  }
});

/**
 * ② 目标世界侧：浏览器请求本服务器代拉源世界模板（同源，玩家 JWT 鉴权）
 *
 * Body: { sourceWorldUrl, templateId }
 * 服务端动作：用本世界私钥签 `${templateId}|${worldId}|${ts}` → 请求源世界 → 回传前端
 *
 * ⚠️ sourceWorldUrl 来自浏览器，属于**用户可控 URL**，必须防 SSRF：
 *    只允许拨本世界信任表里登记过的端点，否则等于给全网开了个内网探测代理。
 */
router.post('/fetch-character-template', authenticateToken, fedTemplateRateLimit, async (req, res) => {
  const startedAt = Date.now();
  try {
    if (!federationSystem) {
      return res.status(503).json({ success: false, error: '联邦系统未初始化' });
    }

    const sourceWorldUrlRaw = String((req.body && req.body.sourceWorldUrl) || '').trim();
    const templateId = String((req.body && req.body.templateId) || '').trim();

    if (!sourceWorldUrlRaw || !templateId) {
      return res.status(400).json({
        success: false,
        code: 'FEDERATION_BAD_REQUEST',
        error: '缺少必要参数：sourceWorldUrl / templateId'
      });
    }

    // ── 自引用短路：模板就归本世界所有 → 直接读本地库，不走网络 ──
    // 场景：玩家 A→B→A 回来，B 透传的 templateRef 仍指向 A。见 isSelfEndpoint() 注释。
    // 这里连签名都省了：数据本来就在自己的库里，没有任何"跨世界"成分。
    if (isSelfEndpoint(sourceWorldUrlRaw, req)) {
      const selfBase = sourceWorldUrlRaw.replace(/\/+$/, '');
      console.log(`[FedTemplate] 自引用，直接读本地库: ${templateId}`);
      const selfBundle = await loadTemplateBundle(templateId);
      if (!selfBundle.ok) {
        const isInactive = selfBundle.code === 'INACTIVE';
        return res.status(isInactive ? 410 : 404).json({
          success: false,
          code: isInactive ? 'FEDERATION_TEMPLATE_INACTIVE' : 'FEDERATION_TEMPLATE_NOT_FOUND',
          error: isInactive ? '模板已停用' : '模板不存在'
        });
      }
      // 资源地址仍按对外的 sourceWorldUrl 绝对化（与跨世界路径口径一致）
      const selfTemplate = absolutizeTemplate(selfBundle.template, selfBase);
      console.log(`[FedTemplate] 本地命中: ${Object.keys(selfTemplate.animUrls).length} 段动画, ` +
        `${Object.keys(selfTemplate.boneMapConfig || {}).length} 骨`);
      return res.json({
        success: true,
        template: selfTemplate,
        sourceWorldUrl: selfBase,
        local: true
      });
    }

    // SSRF 防护：必须是本世界已信任的端点（端点头比对，忽略协议/尾斜杠）
    const trusted = findTrustedWorldByUrl(sourceWorldUrlRaw);
    if (!trusted) {
      console.warn(`[FedTemplate] 拒绝回源(未信任端点): ${sourceWorldUrlRaw}`);
      return res.status(403).json({
        success: false,
        code: 'FEDERATION_SOURCE_UNTRUSTED',
        error: '该世界不在本世界信任列表中，拒绝回源'
      });
    }
    // ⚠️ 回源用 **token 里带的地址**，而不是信任表里的 worldUrl。
    // 原因（2026-11-30 实测）：信任表的 worldUrl 会被联邦状态监控「纠正」，
    // 出现过 http://127.0.0.1:3999 被改成 https://127.0.0.1:3999 → 回源直接 SSL 报错。
    // token 里的 sourceWorldUrl 是发送端当时的 location.origin，是**浏览器实际用通的地址**，
    // 比库里的历史记录可靠；SSRF 白名单已经在上面按端点校验过了，安全性不变。
    const base = sourceWorldUrlRaw.replace(/\/+$/, '');
    if (trusted.worldUrl && endpointKey(trusted.worldUrl) !== endpointKey(base)) {
      console.warn(`[FedTemplate] 信任表地址与 token 地址不一致（按 token 地址回源）: ` +
        `${trusted.worldUrl} ≠ ${base}`);
    }

    // 缓存命中直接返回（同角色被多人传入同一世界时只拉一次；TTL 内不重复回源）
    const cacheKey = `${endpointKey(base) || base}|${templateId}`;
    const cached = _fedTemplateCache.get(cacheKey);
    if (cached && Date.now() - cached.at < FED_TEMPLATE_CACHE_TTL_MS) {
      const left = Math.round((FED_TEMPLATE_CACHE_TTL_MS - (Date.now() - cached.at)) / 1000);
      console.log(`[FedTemplate] 缓存命中（剩余 TTL ${left}s）: ${base}/${templateId}`);
      return res.json(Object.assign({}, cached.data, { cached: true }));
    }

    console.log(`[FedTemplate] 开始拉取: ${base}/${templateId}`);

    const worldId = federationSystem.worldId;
    const ts = Math.floor(Date.now() / 1000);
    const sig = signFedTemplateRequest(templateId, worldId, ts);
    const url = `${base}/api/federation/character-template/${encodeURIComponent(templateId)}` +
      `?worldId=${encodeURIComponent(worldId)}&ts=${ts}&sig=${encodeURIComponent(sig)}`;

    let upstream;
    try {
      upstream = await axios.get(url, {
        timeout: FED_TEMPLATE_TIMEOUT_MS,
        // ⚠️ 必须显式关掉环境代理（proxy: false）。
        // axios 默认会读 `http_proxy`/`https_proxy`/`all_proxy` 环境变量，把请求塞进代理；
        // 本机实测：设了 http_proxy 后，一个**根本不通**的端口（127.0.0.1:9599）居然返回 200，
        // 因为请求被代理接管了 —— 服务端到服务端的联邦回源必须直连，绝不能走环境代理，
        // 否则源世界地址、错误码、超时全都不可信（生产机上装了代理就会静默串到别处）。
        proxy: false,
        // 4xx 也要读 body（403/404/410 的错误码要原样透传给前端做日志分级）
        validateStatus: (s) => s < 500,
        maxRedirects: 2,
        headers: { 'User-Agent': `Genesis-Federation/${federationSystem.worldId}` }
      });
    } catch (e) {
      const isTimeout = e.code === 'ECONNABORTED' || e.code === 'ETIMEDOUT' || /timeout/i.test(String(e.message));
      console.warn(`[FedTemplate] 失败(${isTimeout ? '超时' : '不可达'}) ${base}: ${e.message}`);
      return res.status(isTimeout ? 504 : 502).json({
        success: false,
        code: isTimeout ? 'FEDERATION_SOURCE_TIMEOUT' : 'FEDERATION_SOURCE_UNREACHABLE',
        error: isTimeout ? '源世界响应超时' : '源世界不可达'
      });
    }

    const body = upstream.data || {};
    if (upstream.status !== 200 || !body.success || !body.template) {
      const passThrough = [400, 403, 404, 410, 429].includes(upstream.status) ? upstream.status : 502;
      const code = body.code || (passThrough === 404 ? 'FEDERATION_TEMPLATE_NOT_FOUND' : 'FEDERATION_SOURCE_ERROR');
      console.warn(`[FedTemplate] 失败(${upstream.status} ${code})，降级: ${base}/${templateId}`);
      return res.status(passThrough).json({
        success: false,
        code,
        error: body.error || `源世界返回 ${upstream.status}`
      });
    }

    // 资源地址绝对化：源世界返回的是库里原样的相对路径
    const template = absolutizeTemplate(body.template, base);
    const payload = {
      success: true,
      template,
      // 用**实际拨通的地址**回填：这就是 templateRef.sourceWorldUrl 的来源，
      // 多跳时透传它即可保证「永远回真正的原始世界取资源」。
      sourceWorldUrl: base
    };
    if (body.sourceWorldUrl && endpointKey(body.sourceWorldUrl) !== endpointKey(base)) {
      console.warn(`[FedTemplate] 源世界自报地址与实际拨通地址不一致（已按实际地址绝对化）: ` +
        `${body.sourceWorldUrl} ≠ ${base}`);
    }

    console.log(`[FedTemplate] 成功: ${Object.keys(template.animUrls).length} 段动画, ` +
      `${Object.keys(template.boneMapConfig || {}).length} 骨, 耗时 ${Date.now() - startedAt}ms`);

    _fedTemplateCache.set(cacheKey, { data: payload, at: Date.now() });
    if (_fedTemplateCache.size > FED_TEMPLATE_CACHE_MAX) {
      // 简单淘汰：删掉最早插入的一条（Map 保持插入顺序）
      const oldest = _fedTemplateCache.keys().next().value;
      if (oldest) _fedTemplateCache.delete(oldest);
    }

    res.json(payload);
  } catch (error) {
    handleError(res, error, '[FedTemplate] 代拉模板失败');
  }
});

// =====================================================================
// 🐾 宠物跨世界随行（引用式，照角色模板的 character-template / fetch-character-template）
// =====================================================================

/** 源站侧：按 petIds 返回宠物 bundle（服务端到服务端，签名四重鉴权） */
router.get('/follow-bundle', fedTemplateRateLimit, async (req, res) => {
  try {
    if (!federationSystem) {
      return res.status(503).json({ success: false, error: '联邦系统未初始化' });
    }

    const petIdsRaw = String(req.query.petIds || '').trim();
    const worldId = String(req.query.worldId || '').trim();
    const ts = String(req.query.ts || '').trim();
    const sig = String(req.query.sig || '').trim();
    const petIds = petIdsRaw ? petIdsRaw.split(',').map(x => x.trim()).filter(Boolean) : [];

    if (!petIds.length || !worldId || !ts || !sig) {
      return res.status(400).json({ success: false, code: 'FEDERATION_BAD_REQUEST', error: '缺少必要参数：petIds / worldId / ts / sig' });
    }

    // ① 信任校验
    const caller = federationSystem.trustedWorlds.get(worldId);
    if (!caller) {
      console.warn(`[FedPet] 拒绝(未信任世界): ${worldId}`);
      return res.status(403).json({ success: false, code: 'FEDERATION_SOURCE_UNTRUSTED', error: '调用方世界未在本世界信任列表中' });
    }

    // ② 验签
    if (!fedPetService.verifyPetRequest(petIds, worldId, ts, sig, caller.publicKey)) {
      console.warn(`[FedPet] 拒绝(验签失败): ${caller.worldName || worldId}`);
      return res.status(403).json({ success: false, code: 'FEDERATION_BAD_SIGNATURE', error: '请求签名校验失败' });
    }

    // ③ 时间戳（防重放）
    const tsNum = Number(ts);
    const drift = Number.isFinite(tsNum) ? Math.abs(Math.floor(Date.now() / 1000) - tsNum) : Infinity;
    if (drift > 60) {
      console.warn(`[FedPet] 拒绝(时间戳过期): ${caller.worldName || worldId} drift=${drift}s`);
      return res.status(403).json({ success: false, code: 'FEDERATION_STALE_REQUEST', error: `请求时间戳偏差过大（${drift}s）` });
    }

    // ④ 取数据（building/ready 且未 hidden），URL 绝对化
    const raw = await fedPetService.loadLocalBundle(petIds);
    const pets = raw.map(p => fedPetService.absolutizePet(p, federationSystem.worldUrl));

    console.log(`[FedPet] 源世界响应 ${caller.worldName || worldId}: ${pets.length} 只`);
    res.json({ success: true, pets, sourceWorldName: federationSystem.worldName });
  } catch (error) {
    handleError(res, error, '[FedPet] 读取宠物 bundle 失败');
  }
});

/** 目标站侧：浏览器请求本服务器代拉源世界宠物（同源，玩家 JWT 鉴权；SSRF 信任表） */
router.post('/fetch-follow-bundle', authenticateToken, fedTemplateRateLimit, async (req, res) => {
  try {
    if (!federationSystem) {
      return res.status(503).json({ success: false, error: '联邦系统未初始化' });
    }
    const sourceWorldUrl = String((req.body && req.body.sourceWorldUrl) || '').trim();
    const petIds = (req.body && req.body.petIds) || [];
    const result = await fedPetService.fetchFollowBundle(federationSystem, sourceWorldUrl, petIds, req);
    if (!result.ok) {
      return res.status(result.status || 502).json({ success: false, code: result.code, error: result.error });
    }
    res.json({ success: true, pets: result.pets, sourceWorldUrl: result.sourceWorldUrl, sourceWorldName: result.sourceWorldName });
  } catch (error) {
    handleError(res, error, '[FedPet] 代拉宠物失败');
  }
});

// 处理握手请求（其他世界建立信任）
router.post('/handshake', securityCheck, async (req, res) => {
  try {
    // 验证请求参数
    if (!req.body.worldId || !req.body.worldName || !req.body.worldUrl || !req.body.publicKey) {
      return res.status(400).json({
        success: false,
        error: '缺少必要的世界信息参数'
      });
    }

    // 注册资格检查：私网/非法 URL 立即拒绝（零网络 I/O），公网 URL 回拨验证
    const hsCheck = await checkRegistration(req.body);
    if (!hsCheck.allowed) {
      console.warn(`⛔ [联邦] 握手请求被拒绝 (${hsCheck.code}): ${req.body.worldName} - ${req.body.worldUrl}`);
      return res.json({ success: false, error: hsCheck.message, code: hsCheck.code });
    }

    const clientIp = req.ip || req.connection.remoteAddress || req.socket.remoteAddress || req.connection.socket.remoteAddress;
    const result = await trustManager.handleIncomingHandshake(req.body, clientIp, federationSystem);

    res.json(result);

  } catch (error) {
    handleError(res, error, '握手请求处理失败');
  }
});

// 向其他世界发起信任请求（需要管理员认证）
router.post('/trust', authenticateAdminToken, securityCheck, async (req, res) => {
  try {
    const { targetWorldUrl } = req.body;

    if (!targetWorldUrl) {
      return res.status(400).json({
        success: false,
        error: '请提供目标世界URL'
      });
    }

    const result = await federationSystem.establishTrust(targetWorldUrl);

    if (result.success) {
      // 保存到数据库
      // 【2026-09-25 加固】先按 worldId 取；取不到再按 URL 反查（兼容返回体缺 worldId 的情况）；
      // 仍然取不到时明确告警 —— 绝不静默跳过写库（静默跳过 = 互信只存在内存，一重启就消失）。
      const stripTrailingSlash = (u) => String(u || '').replace(/\/+$/, '');
      let targetWorld = result.worldId ? federationSystem.trustedWorlds.get(result.worldId) : null;
      if (!targetWorld) {
        const wantUrl = stripTrailingSlash(result.worldUrl || targetWorldUrl);
        targetWorld = Array.from(federationSystem.trustedWorlds.values())
          .find(w => stripTrailingSlash(w.worldUrl) === wantUrl) || null;
      }
      if (targetWorld) {
        try {
          // 【2026-10-31】统一走端点存储层：同一地址换身份时原地改绑，不再堆第二条
          const saveResult = await upsertTrustedWorld({
            worldId: targetWorld.worldId,
            worldName: targetWorld.worldName,
            worldUrl: targetWorld.worldUrl,
            publicKey: targetWorld.publicKey
          }, federationSystem);
          if (!saveResult.success) {
            console.error('❌ 保存信任世界失败:', saveResult.error);
          }
        } catch (dbError) {
          console.error('❌ 保存信任世界失败:', dbError);
          // 数据库错误不影响信任建立，继续返回成功
        }
      } else {
        console.warn('⚠️ [联邦] 握手成功但未能在信任表中定位目标世界，已跳过写库（该信任重启后会丢失）:', targetWorldUrl);
      }
    }

    res.json(result);

  } catch (error) {
    handleError(res, error, '建立信任失败');
  }
});

// 生成跨世界传送Token
//
// 三种调用方式（向后兼容）：
//   ① { targetWorldId }    —— 老调用（联邦面板 / Agent）
//   ② { targetWorldUrl }   —— 只知道对方地址
//   ③ { portalId }         —— 踩传送门：坐标 / 等级 / 冷却 全部从库里取
//
// ⚠️ 传 portalId 时**不信前端传的坐标**。坐标若由前端决定，玩家可以把自己
//    扔进别人世界的任意位置（包括墙里、禁区、其他玩家头顶）。
// 落地坐标语义：portals.target_position 为 NULL = 落到目标世界自己的出生点。
router.post('/teleport/generate', authenticateToken, securityCheck, async (req, res) => {
  try {
    const { targetWorldId, targetWorldUrl, portalId, context } = req.body || {};

    // ① 传送门配置（坐标 / 等级 / 冷却的权威来源）
    let portal = null;
    if (portalId) {
      const pr = await query(
        `SELECT id, name, portal_type, target_position, target_world_url,
                required_level, cooldown_seconds
           FROM portals WHERE id = $1`,
        [portalId]
      );
      if (pr.rows.length === 0) {
        return res.status(404).json({ success: false, error: '传送门不存在' });
      }
      portal = pr.rows[0];
      if (portal.portal_type !== 'remote') {
        return res.status(400).json({ success: false, error: '这不是跨服传送门' });
      }
    }

    // ② 解析目标世界（worldId 优先；否则按门的 URL 在信任表里匹配端点键）
    let worldId = targetWorldId || null;
    const desiredUrl = (portal && portal.target_world_url) || targetWorldUrl || null;

    if (!worldId) {
      if (!desiredUrl) {
        return res.status(400).json({
          success: false,
          error: '请指定目标世界（targetWorldId / targetWorldUrl，或传 portalId）'
        });
      }
      const wantKey = endpointKey(desiredUrl);
      for (const w of federationSystem.trustedWorlds.values()) {
        const k = endpointKey(w.worldUrl) || w.worldUrl;
        if (k === wantKey) { worldId = w.worldId; break; }
      }
      if (!worldId) {
        return res.status(409).json({
          success: false,
          code: 'WORLD_NOT_TRUSTED',
          error: `目标世界还未建立信任：${desiredUrl}。请先到「联邦与传送 → 受信任世界」握手。`
        });
      }
    }

    const targetWorld = federationSystem.trustedWorlds.get(worldId);
    if (!targetWorld) {
      return res.status(409).json({
        success: false,
        code: 'WORLD_NOT_TRUSTED',
        error: '目标世界不存在或未信任'
      });
    }

    // ③ 用户 + 角色（等级、冷却都挂在角色上）
    const userResult = await query(
      'SELECT id, username, email, role FROM users WHERE id = $1',
      [req.user.userId]
    );
    if (userResult.rows.length === 0) {
      return res.status(404).json({ success: false, error: '用户不存在' });
    }
    const user = userResult.rows[0];

    // 角色资料（昵称/真实姓名/个性签名）+ 等级
    const charResult = await query(
      'SELECT id, name, realname, bio, level FROM characters WHERE user_id = $1 ORDER BY created_at ASC LIMIT 1',
      [user.id]
    );
    const character = charResult.rows[0] || null;
    if (character) {
      user.characterName = character.name;
      user.realname = character.realname;
      user.bio = character.bio;
    }

    // ④ 等级 / 冷却校验
    //    跨服门不走 /portal/use，原来这两条限制会整个被绕过 —— 必须在这里补回来
    if (portal) {
      const needLevel = portal.required_level || 1;
      const myLevel = character ? Number(character.level) || 1 : 1;
      if (myLevel < needLevel) {
        return res.status(403).json({
          success: false,
          error: `等级不足：这扇门需要等级 ${needLevel}，你当前 ${myLevel}`
        });
      }

      const cdSeconds = portal.cooldown_seconds || 0;
      if (cdSeconds > 0 && character) {
        // 容错（2026-11-30）：portal_logs 是后加的表，老库可能没有。
        // 冷却校验属于"锦上添花"，绝不能因为表缺失就把整个传送打成 500。
        try {
          const last = await query(
            `SELECT used_at FROM portal_logs
              WHERE portal_id = $1 AND character_id = $2
              ORDER BY used_at DESC LIMIT 1`,
            [portal.id, character.id]
          );
          if (last.rows.length > 0) {
            const elapsed = Date.now() - new Date(last.rows[0].used_at).getTime();
            const remain = cdSeconds * 1000 - elapsed;
            if (remain > 0) {
              return res.status(429).json({
                success: false,
                error: `传送门冷却中，还需 ${Math.ceil(remain / 1000)} 秒`
              });
            }
          }
        } catch (cdErr) {
          console.warn('[teleport/generate] 冷却校验跳过（portal_logs 不可用，不影响传送）:', cdErr.message);
        }
      }
    }

    // ⑤ 落地坐标：门的 target_position（NULL = 目标世界出生点）
    let arrivalPos = null;
    const rawPos = portal ? parseJsonValue(portal.target_position, null) : (context && context.position) || null;
    if (rawPos && [rawPos.x, rawPos.y, rawPos.z].every((v) => Number.isFinite(Number(v)))) {
      arrivalPos = { x: Number(rawPos.x), y: Number(rawPos.y), z: Number(rawPos.z) };
    }

    const teleportContext = Object.assign({}, context || {}, { position: arrivalPos });
    // 只使用服务器核实过的本地宠物与本次在场的外来副本。
    delete teleportContext.petConfig;

    // 🐾 宠物随行（引用式）：查名下已过审宠物（building/ready 未 hidden ≤5）塞 petRefs。
    // 副本沿用 origin_* 透传 → 多跳自然指向原始世界；token 里只放引用，不塞照片/GLB。
    try {
      const petResult = await query(
        `SELECT id, name, origin_world_url, origin_pet_id
           FROM pet_profiles
          WHERE user_id = $1 AND status IN ('building','ready') AND hidden = false
            AND (origin_pet_id IS NULL OR id = ANY($2::uuid[]))
          ORDER BY created_at ASC LIMIT 5`,
        [user.id, petVisits.activeIds()]
      );
      if (petResult.rows.length) {
        const petRefs = petResult.rows.map(p => ({
          sourceWorldUrl: p.origin_pet_id != null ? p.origin_world_url : federationSystem.worldUrl,
          petId: p.origin_pet_id != null ? p.origin_pet_id : p.id,
          name: p.name
        }));
        teleportContext.petConfig = { petRefs };
      }
    } catch (petErr) {
      console.warn('[teleport/generate] 查宠物失败（不影响传送）:', petErr.message);
    }

    // ⑥ 签发（context 写进 token，目标世界 receive 时原样取回）
    const teleportToken = await federationSystem.generateTeleportToken(
      user,
      worldId,
      teleportContext
    );

    // ⑦ 签发即视为使用：宁可多记一次，也不让人靠反复点门绕过冷却
    if (portal && character) {
      try {
        await query(
          'INSERT INTO portal_logs (portal_id, character_id) VALUES ($1, $2)',
          [portal.id, character.id]
        );
      } catch (logErr) {
        console.warn('[teleport/generate] 写 portal_logs 失败（不影响本次传送）:', logErr.message);
      }
    }

    res.json({
      success: true,
      teleportToken,
      targetUrl: targetWorld.worldUrl,
      targetWorldName: targetWorld.worldName,
      portalName: portal ? portal.name : null,
      // 回显用，前端一律以 token 内的 context 为准
      arrivalPosition: arrivalPos
    });

  } catch (error) {
    handleError(res, error, '生成传送Token失败');
  }
});

// 验证并接收来自其他世界的用户
router.post('/teleport/receive', securityCheck, async (req, res) => {
  try {
    const { teleportToken } = req.body;

    if (!teleportToken) {
      return res.status(400).json({
        success: false,
        error: '请提供传送Token'
      });
    }

    // 验证Token
    const verifyResult = await federationSystem.verifyTeleportToken(teleportToken);

    if (!verifyResult.success) {
      return res.status(401).json(verifyResult);
    }

    const { user, context } = verifyResult;
    if (!user || !context) {
      return res.status(400).json({
        success: false,
        error: '无效的传送Token数据'
      });
    }

    // 在本地创建或复用用户账户
    // ⚠️ users.username 是 UNIQUE：本地可能已存在「同名但不同邮箱」的玩家
    //（最常见场景：同一玩家在两个世界用了相同昵称）。
    // 旧实现只用 email 查重后就 INSERT，一旦撞上同名会抛
    // duplicate key value violates unique constraint "users_username_key"
    // → 返回 500「创建用户失败」→ 前端 showLoginScreen() 弹登录框，
    //   玩家点「游客跳过」后就是游客状态（表现为"传送过去但没登录"）。
    // 统一交给 federationUserProvisioner 解析一个不与本地冲突的昵称。
    let localUser;
    let provisioned = null;
    try {
      provisioned = await findOrCreateFederatedUser({
        email: user.email,
        username: user.username,
        worldName: user.fromWorld && user.fromWorld.name,
        worldId: user.fromWorld && user.fromWorld.id
      });
      localUser = provisioned.user;
    } catch (dbError) {
      console.error('❌ 创建联邦用户失败:', dbError);
      return res.status(500).json({
        success: false,
        error: '创建用户失败'
      });
    }

    if (provisioned.renamed) {
      console.warn(`⚠️ [联邦] 昵称「${provisioned.originalUsername}」已被本地用户占用，已为 ${user.email} 分配「${provisioned.finalUsername}」`);
    }

    // 查询或创建对应角色（前端 initializeGame 必须有 characterId）
    let localCharacter;
    try {
      const charResult = await query(
        'SELECT * FROM characters WHERE user_id = $1 ORDER BY created_at ASC LIMIT 1',
        [localUser.id]
      );
      if (charResult.rows.length > 0) {
        localCharacter = charResult.rows[0];
        // 跨世界身份同步：已存在的联邦用户再次传送时，把源站的基本资料同步过来
        // （此前只复用旧角色不更新，导致改了昵称/签名后传送过去仍是旧值或空值）
        const syncName = user.characterName || localCharacter.name;
        const syncRealname = user.realname != null ? user.realname : localCharacter.realname;
        const syncBio = user.bio != null ? user.bio : localCharacter.bio;
        if (syncName !== localCharacter.name || syncRealname !== localCharacter.realname || syncBio !== localCharacter.bio) {
          const upd = await query(
            'UPDATE characters SET name = $1, realname = $2, bio = $3, updated_at = NOW() WHERE id = $4 RETURNING *',
            [syncName, syncRealname, syncBio, localCharacter.id]
          );
          if (upd.rows.length > 0) localCharacter = upd.rows[0];
        }
      } else {
        // 联邦用户首次到达，自动创建默认角色（昵称/真实姓名/个性签名来自源站令牌）
        const displayName = user.characterName || user.username;
        const newCharResult = await query(
          `INSERT INTO characters (user_id, name, realname, bio, level, health, max_health, attack_power, defense, experience, position, respawn_point, created_at, updated_at)
           VALUES ($1, $2, $3, $4, 1, 100, 100, 10, 5, 0, $5, $5, NOW(), NOW()) RETURNING *`,
          [localUser.id, displayName, user.realname || null, user.bio || null, JSON.stringify({ x: 0, y: 0, z: 0 })]
        );
        localCharacter = newCharResult.rows[0];
      }
    } catch (charError) {
      console.error('❌ 查询/创建角色失败:', charError);
      return res.status(500).json({ success: false, error: '角色初始化失败' });
    }

    // 与注册路径对齐：联邦用户同样需要外观记录
    //（注册接口会 INSERT character_appearance，此处原先缺失，
    //  会导致联邦用户在目标世界的外观/装扮读取不到基础行）
    try {
      await query(
        'INSERT INTO character_appearance (character_id) VALUES ($1) ON CONFLICT DO NOTHING',
        [localCharacter.id]
      );
    } catch (appearanceError) {
      // 外观记录不影响登录本身，失败仅告警
      console.warn('⚠️ [联邦] 创建角色外观记录失败（不影响传送登录）:', appearanceError.message);
    }

    // 生成本地JWT Token
    const localToken = jwt.sign(
      { userId: localUser.id },
      process.env.JWT_SECRET,
      { expiresIn: '7d' }
    );

    // 记录传送历史
    try {
      await query(
        `INSERT INTO teleport_history 
         (user_id, source_world_id, source_world_name, target_world_id, target_world_name, context, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, NOW())`,
        [localUser.id, user.fromWorld.id, user.fromWorld.name, federationSystem.worldId,
          federationSystem.worldName, JSON.stringify(context)]
      );
    } catch (dbError) {
      console.error('❌ 记录传送历史失败:', dbError);
      // 传送历史记录失败不影响用户登录
    }

    // 🐾 宠物随行：落本地副本（引用式回源；自引用/失败跳过，绝不阻断传送）
    const petsResult = { brought: 0, skipped: 0 };
    const visitCopies = [];
    try {
      const petRefs = (context.petConfig && Array.isArray(context.petConfig.petRefs))
        ? context.petConfig.petRefs.slice(0, 5)
        : [];
      if (petRefs.length) {
        const byWorld = {};
        petRefs.forEach(r => {
          if (!r || !r.petId || !r.sourceWorldUrl) return;
          (byWorld[r.sourceWorldUrl] = byWorld[r.sourceWorldUrl] || []).push(r);
        });
        for (const srcUrl of Object.keys(byWorld)) {
          const refs = byWorld[srcUrl];
          const petIds = refs.map(r => r.petId);
          // 自引用短路：回程（源站=本世界）不建副本
          if (fedPetService.isSelfEndpoint(federationSystem, srcUrl, req)) {
            petsResult.skipped += refs.length;
            continue;
          }
          const bundle = await fedPetService.fetchFollowBundle(federationSystem, srcUrl, petIds, req);
          if (!bundle.ok || !Array.isArray(bundle.pets)) {
            petsResult.skipped += refs.length;
            continue;
          }
          for (const pd of bundle.pets) {
            const up = await fedPetService.upsertPetCopy(localUser.id, {
              petId: pd.petId,
              name: pd.name,
              message: pd.message,
              photos: pd.photos,
              sound_profile: pd.sound_profile,
              model_url: pd.model_url,
              model_anims: pd.model_anims,
              originWorldUrl: bundle.sourceWorldUrl || srcUrl,
              originWorldName: bundle.sourceWorldName || user.fromWorld.name || null
            });
            if (up && up.ok) {
              visitCopies.push(up);
              petsResult.brought++;
            } else petsResult.skipped++;
          }
        }
        if (petsResult.brought || petsResult.skipped) {
          console.log(`[FedPet] 到达落副本: 带过来 ${petsResult.brought} 只, 跳过 ${petsResult.skipped} 只`);
        }
      }
    } catch (petErr) {
      console.warn('[teleport/receive] 宠物随行处理失败（不影响传送）:', petErr.message);
    }

    if (visitCopies.length) petsResult.visit = petVisits.issue(localCharacter.id, visitCopies);

    res.json({
      success: true,
      message: (provisioned && provisioned.renamed)
        ? `欢迎来自 ${user.fromWorld.name} 的 ${user.username}！本地已有同名玩家，你在本世界显示为「${provisioned.finalUsername}」。`
        : `欢迎来自 ${user.fromWorld.name} 的 ${user.username}！`,
      token: localToken,
      user: {
        id: localUser.id,
        username: localUser.username,
        email: localUser.email,
        role: localUser.role,
        characterId: localCharacter.id
      },
      context,
      characterConfig: context.characterConfig || null,
      inventoryInfo:   context.inventoryInfo   || null,
      pets: petsResult
    });

  } catch (error) {
    handleError(res, error, '接收传送用户失败');
  }
});

// 导出世界配置（用于分享）- 需要管理员认证
router.get('/export', authenticateAdminToken, securityCheck, (req, res) => {
  const config = federationSystem.exportConfig();
  
  res.json({
    success: true,
    config
  });
});

// 导入其他世界配置（需要管理员认证）
router.post('/import', authenticateAdminToken, securityCheck, async (req, res) => {
  try {
    const { config } = req.body;

    if (!config) {
      return res.status(400).json({
        success: false,
        error: '请提供世界配置'
      });
    }

    // 验证配置参数
    if (!config.worldId || !config.worldName || !config.worldUrl || !config.publicKey) {
      return res.status(400).json({
        success: false,
        error: '无效的世界配置格式'
      });
    }

    const result = federationSystem.importConfig(config);

    // 保存到数据库
    try {
      // 【2026-10-31】统一走端点存储层（同地址换身份原地改绑）
      const saveResult = await upsertTrustedWorld({
        worldId: config.worldId,
        worldName: config.worldName,
        worldUrl: config.worldUrl,
        publicKey: config.publicKey
      }, federationSystem);
      if (!saveResult.success) {
        console.error('❌ 保存信任世界失败:', saveResult.error);
      }
    } catch (dbError) {
      console.error('❌ 保存信任世界失败:', dbError);
      // 数据库错误不影响导入结果，继续返回成功
    }

    res.json(result);

  } catch (error) {
    handleError(res, error, '导入世界配置失败');
  }
});

// 接收客户端世界的注册（中心世界专用）- 不需要认证，允许其他世界自动注册
router.post('/register-client', securityCheck, async (req, res) => {
  try {
    const { worldConfig } = req.body;

    if (!worldConfig) {
      return res.status(400).json({
        success: false,
        error: '缺少世界配置'
      });
    }

    // 验证配置参数
    if (!worldConfig.worldId || !worldConfig.worldName || !worldConfig.worldUrl || !worldConfig.publicKey) {
      return res.status(400).json({
        success: false,
        error: '无效的世界配置格式'
      });
    }

    // 注册资格检查：私网/非法 URL 立即拒绝（零网络 I/O），公网 URL 回拨验证
    const regCheck = await checkRegistration(worldConfig);
    if (!regCheck.allowed) {
      console.warn(`⛔ [联邦] 客户端注册被拒绝 (${regCheck.code}): ${worldConfig.worldName} - ${worldConfig.worldUrl}`);
      return res.json({ success: false, error: regCheck.message, code: regCheck.code });
    }

    console.log('📝 收到客户端世界注册:', worldConfig.worldName);

    // 导入配置并建立信任
    const result = federationSystem.importConfig(worldConfig);

    if (result.success) {
      // 保存到数据库
      try {
        // 【2026-10-31】统一走端点存储层（同地址换身份原地改绑）
        const saveResult = await upsertTrustedWorld({
          worldId: worldConfig.worldId,
          worldName: worldConfig.worldName,
          worldUrl: worldConfig.worldUrl,
          publicKey: worldConfig.publicKey,
          isCentral: false
        }, federationSystem);
        if (!saveResult.success) {
          console.error('❌ 保存客户端世界失败:', saveResult.error);
        } else {
          console.log('✅ 客户端世界注册成功:', worldConfig.worldName);
        }
      } catch (dbError) {
        console.error('❌ 保存客户端世界失败:', dbError);
        // 数据库错误不影响注册结果，继续返回成功
      }
    }

    res.json({
      success: true,
      message: '注册成功',
      centralWorld: {
        worldId: federationSystem.worldId,
        worldName: federationSystem.worldName
      }
    });

  } catch (error) {
    handleError(res, error, '客户端注册失败');
  }
});

// 检查中心世界连接状态
router.get('/central-status', securityCheck, async (req, res) => {
  try {
    if (!centralConnector) {
      return res.json({
        success: true,
        hasCentral: false,
        centralUrl: null
      });
    }

    const status = await centralConnector.checkCentralConnection();

    // 【2026-09-25】改为回报 connector 的真实值：原来这里自带 'https://miduo100.com' 兜底，
    // 而真正发请求的 CentralWorldConnector 没有兜底 → 后台显示"已配置中心世界"却从不连接（配置假象）。
    const realCentralUrl = centralConnector.centralWorldUrl || null;

    res.json({
      success: true,
      hasCentral: !!realCentralUrl,
      centralUrl: realCentralUrl,
      ...status
    });

  } catch (error) {
    handleError(res, error, '检查中心世界连接状态失败');
  }
});

// 获取世界状态
router.get('/worlds/:worldId/status', securityCheck, async (req, res) => {
  try {
    const { worldId } = req.params;
    const status = await federationSystem.checkWorldStatus(worldId);

    res.json({
      success: true,
      worldId: worldId,
      ...status
    });

  } catch (error) {
    handleError(res, error, '获取世界状态失败');
  }
});

// 获取所有世界状态
router.get('/worlds/status', securityCheck, async (req, res) => {
  try {
    const statuses = federationSystem.getAllWorldStatus();

    res.json({
      success: true,
      statuses: statuses
    });

  } catch (error) {
    handleError(res, error, '获取所有世界状态失败');
  }
});

// 同步用户数据（从其他世界接收）
router.post('/sync-user', securityCheck, async (req, res) => {
  try {
    const { userId, sourceWorldId, userData } = req.body;

    if (!userId || !sourceWorldId) {
      return res.status(400).json({
        success: false,
        error: '缺少必要的用户信息参数'
      });
    }

    // 验证源世界是否被信任
    const sourceWorld = federationSystem.trustedWorlds.get(sourceWorldId);
    if (!sourceWorld) {
      return res.status(401).json({
        success: false,
        error: '未信任的源世界'
      });
    }

    // 处理用户数据同步
    if (userData) {
      try {
        // 同步用户基本信息
        if (userData.user) {
          const existingUserResult = await query(
            'SELECT * FROM users WHERE id = $1',
            [userId]
          );
          
          if (existingUserResult.rows.length === 0) {
            // 创建新用户
            await query(
              `INSERT INTO users 
               (id, username, email, password_hash)
               VALUES ($1, $2, $3, $4)`,
              [userId, userData.user.username, userData.user.email, 'FEDERATED_USER']
            );
          } else {
            // 更新用户信息
            await query(
              `UPDATE users 
               SET username = $1, email = $2, role = $3, updated_at = NOW()
               WHERE id = $4`,
              [userData.user.username, userData.user.email, userData.user.role, userId]
            );
          }
        }
        
        // 同步角色信息
        if (userData.characters && Array.isArray(userData.characters)) {
          for (const character of userData.characters) {
            const existingCharResult = await query(
              'SELECT * FROM characters WHERE id = $1',
              [character.id]
            );
            
            if (existingCharResult.rows.length === 0) {
              // 创建新角色
              await query(
                `INSERT INTO characters 
                 (id, user_id, name, level, health, max_health, attack_power, defense, experience, position, respawn_point, created_at, updated_at)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NOW(), NOW())`,
                [character.id, userId, character.name, character.level, character.health, character.max_health, 
                 character.attack_power, character.defense, character.experience, character.position, character.respawn_point]
              );
            } else {
              // 更新角色信息
              await query(
                `UPDATE characters 
                 SET name = $1, level = $2, health = $3, max_health = $4, attack_power = $5, defense = $6, 
                     experience = $7, position = $8, respawn_point = $9, updated_at = NOW()
                 WHERE id = $10`,
                [character.name, character.level, character.health, character.max_health, character.attack_power, 
                 character.defense, character.experience, character.position, character.respawn_point, character.id]
              );
            }
          }
        }
        
        // 同步背包物品
        if (userData.inventory && Array.isArray(userData.inventory)) {
          for (const item of userData.inventory) {
            const existingItemResult = await query(
              'SELECT * FROM player_inventory WHERE user_id = $1 AND code_id = $2',
              [userId, item.code_id]
            );
            
            if (existingItemResult.rows.length === 0) {
              // 创建新物品
              await query(
                `INSERT INTO player_inventory 
                 (id, user_id, code_id, acquired_at, is_used)
                 VALUES ($1, $2, $3, $4, $5)`,
                [item.id, userId, item.code_id, item.acquired_at, item.is_used]
              );
            }
          }
        }
        
        console.log('用户数据同步成功:', userId);
        
      } catch (dbError) {
        console.error('同步用户数据到数据库失败:', dbError);
        // 数据库错误不影响同步结果，继续返回成功
      }
    }

    res.json({
      success: true,
      message: '用户数据同步成功',
      userId: userId,
      sourceWorldId: sourceWorldId,
      syncedAt: new Date().toISOString()
    });

  } catch (error) {
    handleError(res, error, '同步用户数据失败');
  }
});

// 【2026-10-31】受信任世界「重新绑定」接口（独立模块，避免继续膨胀本文件）
// POST /api/federation/worlds/:worldId/rebind  —— 对方换身份后原地改绑
// GET  /api/federation/worlds-endpoints        —— 端点重复检测（后台高亮用）
router.use(require('./federationWorldRebind').createFederationWorldRebindRouter({
  getFederationSystem: () => federationSystem
}));

// 导出初始化函数
module.exports = {
  router,
  initFederation,
  getFederationSystem: () => federationSystem,
  getCentralConnector: () => centralConnector
};

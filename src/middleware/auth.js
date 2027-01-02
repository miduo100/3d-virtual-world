/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 */
const jwt = require('jsonwebtoken');
const { query } = require('../database/db');

// JWT token验证中间件
function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ error: '未授权：缺少token' });
  }

  jwt.verify(token, process.env.JWT_SECRET, async (err, user) => {
    if (err) {
      return res.status(403).json({ error: '无效的token' });
    }
    // 【安全红线 · 2026-12-15 AI 作品接入】场景令牌（scope='scene'）只认 /api/scene/*
    // 主世界接口一律拒绝：否则 AI 生成的不受信作品页拿场景令牌就能调主世界的玩家接口
    if (!user || user.scope === 'scene') {
      return res.status(403).json({ error: '无效的token' });
    }
    // 背包、领奖和跨世界传送均取同一份家园会话。失效时禁止回落到本站背包。
    if (user.fedSessionId && /^\/api\/(?:inventory\/|world-pickups\/|gameplay\/|federation\/teleport\/generate)/i.test((req.baseUrl || '') + req.path)) {
      try {
        user.fedHome = await require('../services/federatedHome').loadSession(req, user.fedSessionId, user.userId, user.travelUntil);
      } catch (e) {
        return require('../services/federationTravel').safeError(res, e);
      }
    }
    req.user = user;
    // 安全修复：portal.js 等处用 req.userId（此前只设 req.user，导致 created_by 恒 null、
    // 玩家删不掉自己建的传送门）。与 req.user.userId 同源，不改 JWT payload 结构。
    req.userId = user.userId;

    // 滑动续期：剩余有效期不足 1 天时签发新 token（7 天），
    // 前端 api.js 读取 X-Renewed-Token 响应头更新 localStorage，
    // 保证活跃用户永不掉登录
    const RENEW_THRESHOLD_MS = 24 * 60 * 60 * 1000;
    const remaining = user.exp ? user.exp * 1000 - Date.now() : Infinity;
    if (!user.travelUntil && remaining < RENEW_THRESHOLD_MS) {
      try {
        const payload = { userId: user.userId, username: user.username, fedSessionId: user.fedSessionId };
        const newToken = jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: '7d' });
        res.setHeader('X-Renewed-Token', newToken);
      } catch (e) {
        // 续签失败不影响本次请求
      }
    }

    next();
  });
}

// 管理员权限验证中间件
async function isAdmin(req, res, next) {
  if (req.user?.travelUntil) return res.status(403).json({ error: '临时传送会话不能执行管理员操作' });
  try {
    const userId = req.user.userId;
    const result = await query('SELECT role FROM users WHERE id = $1', [userId]);

    if (!result.rows.length || result.rows[0].role !== 'admin') {
      return res.status(403).json({ error: '需要管理员权限' });
    }

    next();
  } catch (error) {
    console.error('权限验证失败:', error);
    res.status(500).json({ error: '权限验证失败' });
  }
}

module.exports = {
  authenticateToken,
  isAdmin
};


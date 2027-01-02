/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 */
/**
 * sceneAuth.js — AI 作品接入：场景令牌（scope='scene'）
 *
 * 设计（见 docs/创世作品接入规范.md §4.1）：
 *   - 场景令牌只认 /api/scene/*（载荷 { scope:'scene', appId, userId, guest }）
 *   - 主世界令牌（{ userId, username }）不能访问 /api/scene/*（缺 scope → 401）
 *   - 「主世界接口拒绝 scope='scene'」由 middleware/auth.js（authenticateToken）
 *     与 routes/users.js（optionalAuth）、routes/auth.js(/me) 同步把关 —— 改了这头别忘了那头
 */
const jwt = require('jsonwebtoken');
const sceneStore = require('../services/sceneStore');

const SCENE_TOKEN_TTL = '7d';

/** 签发场景令牌 */
function issueSceneToken({ userId, appId, guest = false, fedSessionId, travelUntil, localProfile = false }) {
  return jwt.sign(
    { scope: 'scene', appId, userId, guest: guest === true, fedSessionId, travelUntil,
      localProfile: localProfile === true && !fedSessionId && !travelUntil && !guest },
    process.env.JWT_SECRET,
    { expiresIn: travelUntil ? travelUntil - Math.floor(Date.now() / 1000) : SCENE_TOKEN_TTL }
  );
}

/** 校验请求携带的场景令牌；通过后挂 req.sceneApp / req.sceneUser */
async function authenticateSceneToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  if (!token) {
    return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', error: '未授权：缺少token' });
  }

  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET);
  } catch (e) {
    return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', error: '无效的token' });
  }

  if (!decoded || decoded.scope !== 'scene' || !decoded.appId || !decoded.userId) {
    return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', error: '无效的场景token' });
  }

  try {
    const scene = await sceneStore.getSceneByAppId(decoded.appId);
    if (!scene) {
      return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', error: '场景不存在或已删除' });
    }
    if (!scene.enabled) {
      return res.status(403).json({ success: false, code: 'SCENE_DISABLED', error: '场景已停用' });
    }
    req.sceneApp = scene;
    req.sceneUser = {
      id: String(decoded.userId), scope: 'scene', guest: decoded.guest === true, travelUntil: decoded.travelUntil,
      fedSessionId: decoded.fedSessionId, localProfile: decoded.localProfile === true
    };
    if (decoded.fedSessionId && /\/(?:teleport\/prepare|inventory|rewards\/[^/]+\/claim)\/?$/i.test(req.path)) {
      try {
        req.sceneUser.fedHome = await require('../services/federatedHome').loadSession(req, decoded.fedSessionId, decoded.userId, decoded.travelUntil);
      } catch (e) {
        return require('../services/federationTravel').safeError(res, e);
      }
    }
    return next();
  } catch (e) {
    console.error('[sceneAuth] 场景令牌校验失败:', e.message);
    return res.status(500).json({ success: false, error: '场景鉴权失败' });
  }
}

/** 游客 id：guest_<16位hex> */
function isGuestId(v) {
  return typeof v === 'string' && /^guest_[a-f0-9]{8,32}$/.test(v);
}

module.exports = {
  issueSceneToken,
  authenticateSceneToken,
  isGuestId,
};

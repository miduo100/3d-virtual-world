/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * auth.js — /mcp/build 的 agt_ token 校验 + scope 单点检查（2026-12-16）
 *
 * 校验入口唯一：解析 Bearer → tokenService.verifyToken → req.mcpAuth = {worldId, tokenId, scopes, role, prefix}。
 * 越权/无效统一 TOKEN_INVALID / SCOPE_DENIED，不泄漏"token 是否存在"的差别。
 */
'use strict';

const { verifyToken, OWNER_SCOPES } = require('../../builder/tokenService');
const { isLocalMode } = require('../../builder/envGuard');
const { localStudio } = require('../../middleware/localStudio');
const { getWorldId } = require('../../worldai/config');

/** 本地免 token 身份：全 scope 的 owner（只在 isLocalMode 时用于放行） */
async function localIdentity() {
  return {
    ok: true,
    worldId: await getWorldId(),
    tokenId: null,
    scopes: OWNER_SCOPES.slice(),
    role: 'owner',
    prefix: 'local',
    name: '本地默认身份（免 token）',
    local: true,
  };
}

/** 工具名 → 所需 scope（requiredScope 表） */
const REQUIRED_SCOPE = {
  world_info: 'world:observe',
  object_list: 'world:read',
  object_get: 'world:read',
  asset_search: 'world:assets',
  object_place: 'world:build',
  object_describe: 'world:build',
  object_delete: 'world:build',
  draft_begin: 'world:build',
  draft_status: 'world:build',
  draft_publish: 'world:build',
  draft_rollback: 'world:rollback',
  draft_preview: 'world:build',
  model_describe: 'world:build',
  describe_missing: 'world:read',
  view_context: 'world:view',
  view_screenshot: 'world:view',
  view_capture: 'world:view',
  draft_scene: 'world:build',
  group_list: 'world:read',
  group_create: 'world:build',
  group_transform: 'world:build',
  group_clone: 'world:build',
  object_style: 'world:build',
  sound_list: 'world:assets',
  create_interaction: 'world:build',
  interaction_list: 'world:read',
  building_catalog: 'world:read',
  area_plan: 'world:read',
  area_list: 'world:read',
  create_area: 'world:build',
  create_building: 'world:build',
  create_procedural_building: 'world:build',
  assemble_building: 'world:build',
  object_move: 'world:build',
  object_rotate: 'world:build',
  object_scale: 'world:build',
  object_update: 'world:build',
  asset_import: 'world:assets',
  sky_set: 'world:build',
  sky_list: 'world:read',
  portal_create: 'world:build',
  npc_spawn: 'world:build',
  terrain_list: 'world:read',
  terrain_set_active: 'world:build',
  model_generate: 'world:build',
  model_generate_status: 'world:read',
  // 任务描述和未采用的动作版本仅对搭建者开放。动作工具不能发布场景或替换模板。
  motion_get: 'world:build',
  motion_get_frame: 'world:build',
  motion_compose: 'world:build',
  motion_edit: 'world:build',
  motion_prepare_upload: 'world:build',
  audit_list: 'world:read',
  approval_list: 'world:read',
  bundle_list: 'world:read',
  bundle_place: 'world:build',
  compose_place: 'world:build',
  world_verify: 'world:read',
  create_task: 'world:build',
  modify_task: 'world:build',
  cancel_task: 'world:build',
  create_event: 'world:build',
  create_game: 'world:build',
  modify_event: 'world:build',
  modify_game: 'world:build',
  cancel_event: 'world:build',
  create_reward: 'world:build',
  create_shop: 'world:build',
  create_item: 'world:build',
  gameplay_list: 'world:read',
};

/** 从请求头解析并校验 token，塞进 req.mcpAuth。失败抛 err.code。
 *  本地模式（WORLD_URL 是 localhost）：仅「完全无 token」时放行为本地全权限身份（零配置）；
 *  一旦带了 Authorization 头但 token 无效，仍拒绝（本地/服务器一致，避免错误 token 被静默放行）。 */
async function authenticate(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
  if (!token) {
    if (isLocalMode()) {
      req.mcpAuth = await localIdentity();
      // 一次 HTTP 请求可混合调用多个工具，逐项检查时只给本机直连授予工作室免令牌访问。
      req.mcpAuth.localStudio = !authHeader && localStudio(req);
      return next();
    }
    res.status(401).json({ ok: false, error: 'TOKEN_INVALID：缺少 Bearer token' });
    return;
  }
  try {
    const auth = await verifyToken(token);
    req.mcpAuth = auth;
    next();
  } catch (e) {
    res.status(401).json({ ok: false, error: (e && e.code) ? e.code + '：' + e.message : String(e && e.message) });
  }
}

/** scope 检查：工具名 → 所需 scope。失败抛 SCOPE_DENIED。 */
const DIRECT = new Set(['draft_publish','sky_set','terrain_set_active','model_generate','create_task','modify_task','cancel_task','create_event','create_game','modify_event','modify_game','cancel_event','create_shop','create_item']);
const BRAIN = new Set(['create_building','create_procedural_building','assemble_building','create_area']);
function needsPublish(tool, args = {}) {
  return DIRECT.has(tool) || (BRAIN.has(tool) && args.confirm === true)
    || (['bundle_place','compose_place'].includes(tool) && args.publish === true && args.dryRun !== true);
}
function requireScope(tool, auth, args) {
  const need = REQUIRED_SCOPE[tool];
  if (!need) throw Object.assign(new Error('工具尚未分配权限'), { code: 'SCOPE_DENIED' });
  if (String(tool).startsWith('motion_') && auth?.local && !auth.localStudio) {
    throw Object.assign(new Error('动作工作室仅允许本机同源直连免令牌访问，远程请配置搭建令牌'), { code: 'SCOPE_DENIED' });
  }
  const scopes = (auth && auth.scopes) || [];
  if (!scopes.includes(need)) {
    const err = new Error(`SCOPE_DENIED：本令牌缺少 ${need} 权限（当前：${scopes.join(', ') || '无'}）`);
    err.code = 'SCOPE_DENIED';
    throw err;
  }
  if (needsPublish(tool, args) && !scopes.includes('world:publish')) {
    throw Object.assign(new Error('当前令牌仅可编写草稿。请由管理员发布或授予 world:publish 权限。'), { code: 'SCOPE_DENIED' });
  }
  if (['bundle_place','compose_place'].includes(tool) && args?.autoImport === true && !scopes.includes('world:assets')) {
    throw Object.assign(new Error('自动导入需要 world:assets'), { code: 'SCOPE_DENIED' });
  }
  return true;
}

module.exports = { authenticate, requireScope, REQUIRED_SCOPE, needsPublish };

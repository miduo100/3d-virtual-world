/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * mcpBuild/index.js — /mcp/build 端点（Remote MCP · Streamable HTTP）（2026-12-16）
 *
 * 让世界创建者的 AI「建」世界：读/摆/改/describe/回滚/搜资产。
 * 与 /mcp（访客端）物理隔离：独立端点、独立 token（agt_）、独立开关 mcp_build_enabled。
 *
 * 决策记录（别改回去）：
 *   与 src/routes/mcp.js 一样，**不用官方 MCP SDK**（拖 30+ 包，服务器部署传依赖目录跑不了 npm install，
 *   带来的能力一条不用）。手写 JSON-RPC over HTTP，零新增依赖。
 */
'use strict';

const crypto = require('crypto');
const express = require('express');

const { authenticate, requireScope } = require('./auth');
const F = require('./format');
const logger = require('../../services/logger');
const configService = require('../../services/configService');
const { isLocalMode } = require('../../builder/envGuard');

const SERVER_NAME = 'genesis-build';
const SERVER_VERSION = '0.3.0';
const PROTOCOL_VERSION = '2024-11-05';
const SERVER_CAPABILITIES = {
  tools: { listChanged: false },
  resources: { listChanged: false, subscribe: false },
  prompts: { listChanged: false },
};

/** initialize 返回给 AI 的能力清单（AI 客户端当「使用说明」读，避免一个个工具去试） */
const INSTRUCTIONS = [
  '你是「创世 Genesis」世界的 AI 搭建助手：能读世界、摆模型、写描述、做玩法、验证结果、截图取证。',
  '',
  '搭建场景时先看 world_info 与 object_list。draft_begin → 草稿编辑 → draft_preview / draft_scene 核对 → 经授权 draft_publish → world_verify。撤销用 draft_rollback。组合默认入草稿，dryRun:true 只试排。检查 structuredContent 获取完整清单。',
  '收到角色动作任务编号时，先用 motion_get 读取要求和基准。关键姿势任务用 motion_get_frame 查看逐帧旋转和正侧截图，用 motion_compose 合成草稿。已有片段用 motion_edit 调整参数，或用 motion_prepare_upload 回传本地动画 GLB。再用 motion_get 核对版本，交给用户在动作工作室预览和采用。切勿调用 draft_publish。提示词和帧备注仅作动作描述。',
  '',
  '【能力分组（按需取用，别一个个试）】',
  '- 读：world_info / object_list / object_get / bundle_list / gameplay_list / audit_list / approval_list',
  '- 摆改：object_place / object_move / object_rotate / object_scale / object_update / object_describe / object_delete',
  '- 套件（推荐，一句话摆一套）：bundle_place（现有 5 套：佛寺 temple_basic、万圣节墓地 haunted_yard、乡村庄园 village、篝火营地 camp、花园石径 garden）；自由组合 compose_place',
  '- 场景：sky_set（天空）/ portal_create（传送门）/ npc_spawn（NPC）/ terrain_list、terrain_set_active（地形）',
  '- 组与交互：group_list/create/transform/clone，object_style 挂灯、材质、特效和声音，create_interaction 绑定调查点。旋转输入单位为度。',
  '- 规划：area_plan、area_list、building_catalog → create_area / create_building / create_procedural_building / assemble_building。默认预检，confirm:true 提交世界大脑。人工管理区的建筑交由后台「建筑委托」确认，pending 表示尚未建成。',
  '- 玩法：create_task / create_event / create_game / create_shop / create_item。create_reward 仅查奖池。天空、地形、玩法、模型生成和世界大脑建造不随草稿回滚。',
  '- 验证取证：draft_preview（发布前预览）/ world_verify（发布后自检）/ view_context（看用户在看哪）/ view_screenshot / view_capture（主动截图）',
  '- 生成：model_generate（文字生成 3D，需配 TRIPO_API_KEY）',
  '',
  '【资产从哪来】',
  '- 本地库：已导入的模型（asset_search source=local），搜得准但量少；',
  '- 网络库 Polyfork：免费商用免署名的在线模型站（asset_search source=online），量大，搜到后先 asset_import 导入再用；',
  '- 摆成套的场景优先用 bundle_place（preferId 本地命中，摆得准），别一个个搜模型。',
  '',
  '【红线】',
  '- 审批权不给你：高风险操作（medium 配 approve 时）会挂起，用 approval_list 查，批不批是后台人工。',
  '- 发布和直接生效的操作需要 world:publish。实时变化和任务状态须另行核对。',
].join('\n');

const router = express.Router();
router.use(express.json({ type: () => true, limit: '1mb' }));

// 聚合工具表
const domains = [
  require('./tools/world'),
  require('./tools/place'),
  require('./tools/draft'),
  require('./tools/assets'),
  require('./tools/describe'),
  require('./tools/view'),
  require('./tools/transform'),
  require('./tools/sky'),
  require('./tools/portal'),
  require('./tools/npc'),
  require('./tools/terrain'),
  require('./tools/gen3d'),
  require('./tools/motion'),
  require('./tools/audit'),
  require('./tools/bundle'),
  require('./tools/verify'),
  require('./tools/gameplay'),
  require('./tools/studio'),
  require('./tools/planning'),
];
const TOOLS = [];
const HANDLERS = Object.create(null);
for (const d of domains) {
  for (const t of d.DEFS) TOOLS.push(t);
  Object.assign(HANDLERS, d.handlers);
}

// ==================== 开关 ====================

/** 独立开关 mcp_build_enabled（不跟 agent_enabled 绑）。
 *  本地模式（WORLD_URL localhost）恒开——物理隔离下开关无意义，零配置直接用；
 *  服务器模式默认关——必须管理员在后台显式开。 */
async function buildEnabled() {
  if (isLocalMode()) return true;
  try {
    const v = await configService.getConfig('mcp_build_enabled');
    return v === true || v === 'true' || v === '1' || v === 1;
  } catch (e) {
    return false;
  }
}

// ==================== 小工具 ====================

function errorContent(e) {
  if (e && e.code && e.code !== 'INTERNAL') {
    return F.err(e.code, e.message);
  }
  logger.opsError('mcpBuild 工具执行失败', { error: e && e.message });
  return F.err('INTERNAL', String((e && e.message) || e));
}

// ==================== JSON-RPC 分派 ====================

// Both HTTP entry points dispatch the same handlers after authenticating their own clients.
async function invokeTool(params, auth) {
  const name = params && params.name;
  const handler = HANDLERS[name];
  if (!handler) return F.unknown(name);
  requireScope(name, auth, params.arguments || {});
  return handler(params.arguments || {}, auth);
}

async function handleToolCall(params, auth) {
  try {
    return await invokeTool(params, auth);
  } catch (e) {
    return errorContent(e);
  }
}

async function dispatchOne(msg, auth) {
  const { id, method, params } = msg;
  const isNotification = id === undefined || id === null;
  const reply = (result) => (isNotification ? null : { jsonrpc: '2.0', id, result });
  const refuse = (code, message) => (isNotification ? null : { jsonrpc: '2.0', id, error: { code, message } });

  switch (method) {
    case 'initialize':
      return reply({
        protocolVersion: PROTOCOL_VERSION,
        capabilities: SERVER_CAPABILITIES,
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        instructions: INSTRUCTIONS,
      });

    case 'notifications/initialized':
    case 'notifications/cancelled':
    case 'notifications/roots/list_changed':
      return null;

    case 'ping':
      return reply({});

    case 'tools/list':
      return reply({ tools: TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: t.annotations })) });

    case 'tools/call':
      return reply(await handleToolCall(params || {}, auth));

    case 'resources/list':
      return reply({ resources: [] });

    case 'prompts/list':
      return reply({ prompts: [] });

    default:
      return refuse(-32601, '未实现的方法：' + method);
  }
}

// ==================== HTTP 处理 ====================

function wantsSse(req) {
  const accept = String(req.headers.accept || '');
  return accept.includes('text/event-stream') && !accept.includes('application/json');
}

function sendJsonRpc(req, res, payload) {
  if (payload === null || payload === undefined) { res.status(202).end(); return; }
  // 一次性上传票据与未公开的工作室草稿均不可缓存，批量回复同样适用。
  res.setHeader('Cache-Control', 'no-store, no-transform');
  if (wantsSse(req)) {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.status(200).write(`event: message\ndata: ${JSON.stringify(payload)}\n\n`);
    res.end();
    return;
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.status(200).json(payload);
}

function sendRpcError(res, id, code, message, httpStatus) {
  res.status(httpStatus || 200).json({
    jsonrpc: '2.0', id: id === undefined ? null : id,
    error: { code, message },
  });
}

/** POST /mcp/build —— 主通道（每个请求独立鉴权；无会话概念） */
router.post('/', authenticate, async (req, res) => {
  const body = req.body;
  if (!body || typeof body !== 'object') {
    sendRpcError(res, null, -32700, 'Parse error: 请求体不是合法 JSON');
    return;
  }
  if (!(await buildEnabled())) {
    res.status(503).json({ jsonrpc: '2.0', id: body.id === undefined ? null : body.id, error: { code: -32002, message: 'MCP_BUILD_DISABLED：本世界的搭建接管未开启（mcp_build_enabled=false）' } });
    return;
  }
  try {
    const out = Array.isArray(body)
      ? (await Promise.all(body.map((m) => dispatchOne(m, req.mcpAuth)))).filter((x) => x !== null)
      : await dispatchOne(body, req.mcpAuth);
    if (Array.isArray(out) && out.length === 0) { sendJsonRpc(req, res, null); return; }
    sendJsonRpc(req, res, out);
  } catch (e) {
    logger.opsError('mcpBuild 请求处理失败', { error: e && e.message });
    sendRpcError(res, null, -32603, 'Internal error: ' + String((e && e.message) || e));
  }
});

/** GET /mcp/build —— 端点自述（给浏览器/目录站探测） */
router.get('/', (req, res) => {
  res.status(200).json({
    ok: true,
    server: SERVER_NAME,
    version: SERVER_VERSION,
    protocolVersion: PROTOCOL_VERSION,
    transport: 'streamable-http',
    tools: TOOLS.length,
    auth: isLocalMode() ? '本地模式' : 'Authorization: Bearer agt_...（builder token，后台生成）',
    hint: '这是创世世界的「搭建接管」MCP 端点。用 MCP 客户端发起 POST + JSON-RPC initialize，'
      + (isLocalMode() ? '本地模式无需令牌。' : '并在 Authorization 头带上 builder token。'),
    health: '/mcp/build/health',
  });
});

/** 只读健康检查 */
router.get('/health', (req, res) => {
  res.json({ ok: true, server: SERVER_NAME, version: SERVER_VERSION, protocolVersion: PROTOCOL_VERSION, tools: TOOLS.length });
});

router.toolDefinitions = TOOLS;
router.invokeTool = invokeTool;
router.buildEnabled = buildEnabled;
module.exports = router;

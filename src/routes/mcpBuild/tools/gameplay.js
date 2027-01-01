/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * tools/gameplay.js — 玩法 12 工具（P5-a）（2026-12-16）
 * 11 个动词 1:1 映射 verbRegistry（名字不改），薄封装调 executor.execute（风险沿用 riskGate、审批走 world_approvals）；
 * gameplay_list 只读自查。玩法类不走 draft（D1），每次调用记 mcp_build_audit（D4）。
 */
'use strict';

const { get } = require('../../../worldai/tools/verbRegistry');
const executor = require('../../../worldai/runtime/executor');
const audit = require('../../../builder/auditService');
const { query } = require('../../../database/db');
const F = require('../format');
const { toSchema, validateCall } = require('./gameplaySchema');

// executor 原本只在首次执行时注册动词。tools/list 必须在冷启动时就能拿到全量参数。
executor.ensureLoaded();

const VERB_NAMES = [
  'create_task', 'modify_task', 'cancel_task',
  'create_event', 'create_game', 'modify_event', 'modify_game', 'cancel_event',
  'create_reward', 'create_shop', 'create_item',
];

const DEFS = [
  ...VERB_NAMES.map((name) => {
    const def = get(name);
    if (!def) throw new Error('未注册的玩法动词 ' + name);
    const hint = name === 'create_task' ? '此工具创建的任务不进入真人玩法面板。玩家任务请在后台「玩法设置」或通过管理 MCP 的 admin_save_gameplay_task 发布。'
      : name === 'create_event' || name === 'create_game' ? '创建后状态为 scheduled。winWhen 用 event 字段。'
      : name === 'create_reward' ? '只查余额，不发奖。新建奖励池请使用管理 MCP 的 admin_create_reward_pool。' : '';
    return {
      name,
      description: def.summary + '。' + hint + '独立于场景草稿，直接执行或等待人工审批。场景回滚不会撤销此操作。',
      inputSchema: toSchema(def),
      annotations: { readOnlyHint: false },
    };
  }),
  {
    name: 'gameplay_list',
    description: '只读自查：列出世界里的任务 / 活动 / 商店 / 兑换码摘要（分页 + 状态），给 Agent 收尾自检用。',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['task', 'activity', 'shop', 'code', 'all'], default: 'task' },
        limit: { type: 'number', minimum: 1, maximum: 50, description: '条数，默认 10' },
      },
      required: [], additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
];

/** 薄封装：11 个动词共用（调 executor.execute + requestId 幂等去重 + 记 audit + 渲染结果） */
function makeHandler(name) {
  return async function (args, ctx) {
    const invalid = validateCall(name, args, DEFS.find(d => d.name === name).inputSchema);
    if (invalid) return F.err(...invalid);
    const actor = 'builder:' + (ctx.prefix || 'local');
    const requestId = args && typeof args.requestId === 'string' && args.requestId ? args.requestId : null;
    const cleanArgs = Object.assign({}, args || {});
    if (requestId) delete cleanArgs.requestId; // requestId 只用于工具层幂等，不进 executor params
    try {
      // 幂等：同 world + 同 requestId 已成功过 → 直接返回上次结果，不重复建
      if (requestId) {
        const dup = await query('SELECT tool, result FROM mcp_build_idempotency WHERE world_id=$1 AND request_id=$2 LIMIT 1', [ctx.worldId, requestId]);
        if (dup.rows.length) {
          if (dup.rows[0].tool !== name) return F.err('REQUEST_ID_CONFLICT', 'requestId 已被其他操作使用，请换新键');
          const prev = dup.rows[0].result;
          const lines = [`✅ ${name} 已执行（幂等命中，返回上次结果，不重复建）。`];
          if (prev && typeof prev === 'object') lines.push(`- 结果：${JSON.stringify(prev).slice(0, 220)}`);
          return F.ok(lines.join('\n'), { tool: name, status: 'executed', deduped: true, result: prev });
        }
      }
      const r = await executor.execute(name, cleanArgs, { worldId: ctx.worldId, actor, reason: 'mcp-build' });
      await audit.record({ worldId: ctx.worldId, tokenId: ctx.tokenId, tokenPrefix: ctx.prefix, tool: name, action: name, summary: { code: r && r.code, result: r && r.result } });
      // 成功后写去重表（UNIQUE 兜底，并发下 ON CONFLICT 不报错）
      if (requestId && r && r.ok === true) {
        await query(
          'INSERT INTO mcp_build_idempotency (world_id, request_id, tool, result) VALUES ($1,$2,$3,$4) ON CONFLICT (world_id, request_id) DO NOTHING',
          [ctx.worldId, requestId, name, JSON.stringify(r.result || null)]
        ).catch(() => { /* 去重表写入失败不影响主流程 */ });
      }
      if (r && r.ok === true) {
        const lines = [`✅ ${name} 已执行${r.deduped ? '（executor 幂等命中）' : ''}。`];
        if (r.result) lines.push(`- 结果：${JSON.stringify(r.result).slice(0, 220)}`);
        lines.push('');
        if (name === 'create_task') lines.push('可见范围：' + (cleanArgs.visibility || 'agent_only'));
        lines.push('可用 gameplay_list 核对结果。场景草稿回滚不影响此操作。');
        return F.ok(lines.join('\n'), { tool: name, status: 'executed', result: r.result, deduped: !!r.deduped });
      }
      if (r && r.code === 'AWAITING_APPROVAL') {
        return F.ok(`⏳ ${name} 已挂起待人工审批（approvalId=${r.approvalId || '?'}）。可用 approval_list 查进度。`,
          { tool: name, status: 'awaiting_approval', approvalId: r.approvalId });
      }
      const detail = r?.errors?.map(e => e.path + ' ' + e.message).join('；');
      return F.err(r?.code || 'GAMEPLAY_FAILED', r?.reason || detail || '执行失败');
    } catch (e) {
      return F.err('GAMEPLAY_FAILED', String(e && e.message || e));
    }
  };
}

async function gameplay_list(args, ctx) {
  const kind = String(args.kind || 'task');
  const lim = Math.min(Math.max(parseInt(args.limit, 10) || 10, 1), 50);
  const lines = [];
  const data = {};
  if (kind === 'task' || kind === 'all') {
    const r = await query('SELECT id, title, status, type, visibility FROM world_tasks ORDER BY created_at DESC LIMIT $1', [lim]);
    data.tasks = r.rows;
    lines.push(`【任务】${r.rows.length} 条：`);
    for (const t of r.rows) lines.push(`- [${t.id}] ${t.title}（${t.status}/${t.type}/${t.visibility}）`);
  }
  if (kind === 'activity' || kind === 'all') {
    const r = await query('SELECT id, title, kind AS k, status FROM world_activities ORDER BY created_at DESC LIMIT $1', [lim]);
    data.activities = r.rows;
    lines.push(`【活动/玩法】${r.rows.length} 条：`);
    for (const a of r.rows) lines.push(`- [${a.id}] ${a.title}（${a.k || '?'}/${a.status}）`);
  }
  if (kind === 'shop' || kind === 'all') {
    const r = await query('SELECT id, shop_name FROM shops ORDER BY id DESC LIMIT $1', [lim]);
    data.shops = r.rows;
    lines.push(`【商店】${r.rows.length} 条：`);
    for (const s of r.rows) lines.push(`- [${s.id}] ${s.shop_name}`);
  }
  if (kind === 'code' || kind === 'all') {
    const r = await query('SELECT id, reward_name, is_claimed FROM reward_codes ORDER BY id DESC LIMIT $1', [lim]);
    data.codes = r.rows;
    lines.push(`【兑换码】${r.rows.length} 条：`);
    for (const c of r.rows) lines.push(`- [${c.id}] ${c.reward_name}（${c.is_claimed ? '已领' : '未领'}）`);
  }
  if (!lines.length) return F.err('ARG_INVALID', 'kind 必须是 task / activity / shop / code / all');
  return F.ok(lines.join('\n'), data);
}

const handlers = { gameplay_list };
for (const name of VERB_NAMES) handlers[name] = makeHandler(name);

module.exports = { DEFS, handlers };

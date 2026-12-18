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

const VERB_NAMES = [
  'create_task', 'modify_task', 'cancel_task',
  'create_event', 'create_game', 'modify_event', 'modify_game', 'cancel_event',
  'create_reward', 'create_shop', 'create_item',
];

const DEFS = [
  ...VERB_NAMES.map((name) => {
    const def = get(name);
    const params = (def && def.params) || { type: 'object', properties: {}, additionalProperties: true };
    // 每个动词追加 requestId（幂等键，工具层去重，不进 executor params）
    const schema = {
      type: 'object',
      properties: Object.assign({}, params.properties, {
        requestId: { type: 'string', description: '幂等键（可选，同值重复调用返回上次结果，不重复建）' },
      }),
      required: params.required || [],
      additionalProperties: false,
    };
    return {
      name,
      description: (def && def.summary) || (name + '（World Brain 玩法动词）'),
      inputSchema: schema,
      annotations: { readOnlyHint: false },
    };
  }),
  {
    name: 'gameplay_list',
    description: '只读自查：列出世界里的任务 / 活动 / 商店 / 兑换码摘要（分页 + 状态），给 Agent 收尾自检用。',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', description: 'task（默认）/ activity / shop / code' },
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
    const actor = 'builder:' + (ctx.prefix || 'local');
    const requestId = args && typeof args.requestId === 'string' && args.requestId ? args.requestId : null;
    const cleanArgs = Object.assign({}, args || {});
    if (requestId) delete cleanArgs.requestId; // requestId 只用于工具层幂等，不进 executor params
    try {
      // 幂等：同 world + 同 requestId 已成功过 → 直接返回上次结果，不重复建
      if (requestId) {
        const dup = await query('SELECT result FROM mcp_build_idempotency WHERE world_id=$1 AND request_id=$2 LIMIT 1', [ctx.worldId, requestId]);
        if (dup.rows.length) {
          const prev = dup.rows[0].result;
          const lines = [`✅ ${name} 已执行（幂等命中，返回上次结果，不重复建）。`];
          if (prev && typeof prev === 'object') lines.push(`- 结果：${JSON.stringify(prev).slice(0, 220)}`);
          return F.ok(lines.join('\n'));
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
        lines.push('下一步：gameplay_list 验证落库；想撤用对应 cancel/modify 工具（见各动词的 undo 载荷）。');
        return F.ok(lines.join('\n'));
      }
      if (r && r.code === 'AWAITING_APPROVAL') {
        return F.ok(`⏳ ${name} 已挂起待人工审批（approvalId=${r.approvalId || '?'}）。后台「AI World Brain → 审批」批准后自动续行；用 approval_list 轮询、gameplay_list 验证结果。这是正常流程，不是出错。`);
      }
      return F.err((r && r.code) || 'GAMEPLAY_FAILED', (r && r.reason) || '执行失败');
    } catch (e) {
      return F.err('GAMEPLAY_FAILED', String(e && e.message || e));
    }
  };
}

async function gameplay_list(args, ctx) {
  const kind = String(args.kind || 'task');
  const lim = Math.min(Math.max(parseInt(args.limit, 10) || 10, 1), 50);
  const lines = [];
  if (kind === 'task' || kind === 'all') {
    const r = await query('SELECT id, title, status, type, visibility FROM world_tasks ORDER BY created_at DESC LIMIT $1', [lim]);
    lines.push(`【任务】${r.rows.length} 条：`);
    for (const t of r.rows) lines.push(`- [${t.id}] ${t.title}（${t.status}/${t.type}）`);
  }
  if (kind === 'activity' || kind === 'all') {
    const r = await query('SELECT id, title, kind AS k, status FROM world_activities ORDER BY created_at DESC LIMIT $1', [lim]);
    lines.push(`【活动/玩法】${r.rows.length} 条：`);
    for (const a of r.rows) lines.push(`- [${a.id}] ${a.title}（${a.k || '?'}/${a.status}）`);
  }
  if (kind === 'shop' || kind === 'all') {
    const r = await query('SELECT id, shop_name FROM shops ORDER BY id DESC LIMIT $1', [lim]);
    lines.push(`【商店】${r.rows.length} 条：`);
    for (const s of r.rows) lines.push(`- [${s.id}] ${s.shop_name}`);
  }
  if (kind === 'code' || kind === 'all') {
    const r = await query('SELECT id, reward_name, code FROM reward_codes ORDER BY id DESC LIMIT $1', [lim]);
    lines.push(`【兑换码】${r.rows.length} 条：`);
    for (const c of r.rows) lines.push(`- [${c.id}] ${c.reward_name}（${c.code.slice(0, 12)}…）`);
  }
  if (!lines.length) lines.push('（无数据）');
  return F.ok(lines.join('\n'));
}

const handlers = { gameplay_list };
for (const name of VERB_NAMES) handlers[name] = makeHandler(name);

module.exports = { DEFS, handlers };

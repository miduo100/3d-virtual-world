/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * tools/audit.js — audit_list / approval_list（P3 治理，纯读）（2026-12-16）
 */
'use strict';

const { query } = require('../../../database/db');
const F = require('../format');

const DEFS = [
  {
    name: 'audit_list',
    description: '查本世界 builder 的写操作审计记录（mcp_build_audit）：工具/动作/时间/摘要。最近 N 条。',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'number', minimum: 1, maximum: 100, description: '条数，默认 20' } },
      required: [], additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'approval_list',
    description: '查本世界待人工审批的 World AI 操作（world_approvals）。高风险动作（如 remove_building）会挂起等批准。',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'number', minimum: 1, maximum: 100, description: '条数，默认 20' } },
      required: [], additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
];

async function audit_list(args, ctx) {
  const lim = Math.min(Math.max(parseInt(args.limit, 10) || 20, 1), 100);
  const r = await query(
    'SELECT id, token_prefix, tool, action, request_id, summary, created_at FROM mcp_build_audit WHERE world_id = $1 ORDER BY id DESC LIMIT $2',
    [ctx.worldId, lim]
  );
  const lines = [`最近 ${r.rows.length} 条 builder 审计：`];
  if (!r.rows.length) lines.push('- （无记录）');
  for (const a of r.rows) {
    let brief = '';
    try { const s = a.summary || {}; brief = s.opCount ? `${s.opCount} 步` : (s.sky_id !== undefined ? 'sky=' + s.sky_id : ''); } catch (e) {}
    lines.push(`- #${a.id} ${a.tool}(${a.action}) ${brief}｜${a.token_prefix}｜${new Date(a.created_at).toLocaleTimeString('zh-CN', { hour12: false })}`);
  }
  return F.ok(lines.join('\n'));
}

async function approval_list(args, ctx) {
  const lim = Math.min(Math.max(parseInt(args.limit, 10) || 20, 1), 100);
  const r = await query(
    `SELECT id, target_type, target_id, risk_tier, payload, created_at FROM world_approvals
      WHERE world_id = $1 AND (decision IS NULL OR decision = '')
      ORDER BY created_at DESC LIMIT $2`,
    [ctx.worldId, lim]
  );
  const lines = [`待审批的 World AI 操作 ${r.rows.length} 条：`];
  if (!r.rows.length) lines.push('- （无待审批项）');
  for (const a of r.rows) {
    let tool = '';
    try { const p = a.payload || {}; tool = (p.toolName || p.tool || '').toString().slice(0, 40); } catch (e) {}
    lines.push(`- ${a.id} ${a.target_type}${tool ? '（' + tool + '）' : ''}｜风险 ${a.risk_tier}｜${new Date(a.created_at).toLocaleTimeString('zh-CN', { hour12: false })}`);
  }
  lines.push('');
  lines.push('下一步：审批在后台「AI World Brain → 审批」里做；builder token 只读不批（红线：不把审批权给 AI）。');
  return F.ok(lines.join('\n'));
}

module.exports = { DEFS, handlers: { audit_list, approval_list } };

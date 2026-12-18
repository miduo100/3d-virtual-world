/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * auditService.js — builder 写操作审计（2026-12-16）
 *
 * 新表 mcp_build_audit，不借用 logAdminAction；token 只记 prefix，绝不整串。
 */
'use strict';

const { query } = require('../database/db');
const { getWorldId } = require('../worldai/config');

/**
 * 记一条审计（失败不阻断主流程，只告警一次）。
 * @param {{worldId?, tokenId?, tokenPrefix?, tool, action, requestId?, summary?}} o
 */
async function record(o) {
  const worldId = o.worldId || await getWorldId();
  try {
    await query(
      `INSERT INTO mcp_build_audit (world_id, token_id, token_prefix, tool, request_id, action, summary)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [worldId, o.tokenId || null, o.tokenPrefix || null, o.tool, o.requestId || null,
        o.action, JSON.stringify(o.summary || {})]
    );
  } catch (e) {
    console.warn('[builder.audit] 审计写入失败（不阻断）:', e && e.message);
  }
}

module.exports = { record };

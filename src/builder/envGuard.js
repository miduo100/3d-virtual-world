/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * envGuard.js — MCP 搭建「本地 / 服务器」环境守卫（2026-12-16）
 *
 * 本地模式（WORLD_URL 是回环地址 localhost / 127.0.0.1 / ::1）→ 免 token + 开关默认开；
 * 服务器模式（公网域名/IP，含局域网 IP）→ 强制要 token + 启动时强制关开关（防本地数据库搬库带过去）。
 * 判断唯一依据 = WORLD_URL（.env 显式配置），不采信请求来源 IP（Nginx 反代下全是 127.0.0.1 会误判）。
 */
'use strict';

/** 是否"本地模式"：WORLD_URL 是纯本机回环地址。局域网 IP 不算（局域网内其他设备可访问）。 */
function isLocalMode() {
  const url = String(process.env.WORLD_URL || '');
  return /localhost|127\.0\.0\.1|\[::1\]|^::1/i.test(url);
}

/** 服务器模式启动守卫：若开关 true（疑似本地库搬来）强制关 + 告警。返回当前环境摘要。 */
async function applyEnvDefaults() {
  if (isLocalMode()) {
    return { mode: 'local', tokenRequired: false, switchDefault: 'on' };
  }
  const { query } = require('../database/db');
  try {
    const r = await query("SELECT config_value FROM system_config WHERE config_key = 'mcp_build_enabled' LIMIT 1");
    if (r.rows.length && (r.rows[0].config_value === 'true' || r.rows[0].config_value === true)) {
      await query("UPDATE system_config SET config_value = 'false' WHERE config_key = 'mcp_build_enabled'");
      console.warn('⚠️ [MCP 安全] 服务器模式（WORLD_URL 非 localhost）但 mcp_build_enabled=true（疑似从本地数据库带来），已强制关闭。请在服务器后台显式开启并重新签发 token。');
    }
  } catch (e) {
    console.warn('[MCP 安全] 环境守卫检查失败:', e && e.message);
  }
  return { mode: 'server', tokenRequired: true, switchDefault: 'off' };
}

module.exports = { isLocalMode, applyEnvDefaults };

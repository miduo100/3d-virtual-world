/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * format.js — 给 AI 看的文本渲染（2026-12-16）
 *
 * 统一「下一步 / 限制 / 红线」口气，同 world_*.js 风格；硬上限 4KB，超了截断并提示。
 */
'use strict';

/** 文本硬上限（字节，UTF-8） */
const MAX_TEXT_BYTES = 4000;

/** 组装 MCP 工具返回的 content 结构 */
function ok(text, structuredContent) {
  const result = { content: [{ type: 'text', text: clip(text) }] };
  if (structuredContent && typeof structuredContent === 'object') result.structuredContent = structuredContent;
  return result;
}

/** 错误返回：isError + 人话 + 错误码，不吐裸堆栈 */
function err(code, message) {
  return { content: [{ type: 'text', text: `❌ ${code}：${message}` }], isError: true };
}

/** 未知工具 */
function unknown(name) {
  return err('UNKNOWN_TOOL', `未知工具：${name}`);
}

/** 截断到硬上限，末尾写明「已截断，可缩小查询」 */
function clip(text) {
  const s = String(text == null ? '' : text);
  if (Buffer.byteLength(s, 'utf8') <= MAX_TEXT_BYTES) return s;
  const bytes = Buffer.from(s);
  let end = MAX_TEXT_BYTES - 40;
  while ((bytes[end] & 0xc0) === 0x80) end--;
  const out = bytes.toString('utf8', 0, end);
  return out + '\n\n（已截断，可缩小查询范围）';
}

/** 分页参数归一（默认 20，上限 100） */
function page(n) {
  const v = parseInt(n, 10);
  return Number.isFinite(v) ? Math.min(Math.max(v, 1), 100) : 20;
}

module.exports = { MAX_TEXT_BYTES, ok, err, unknown, clip, page };

'use strict';

// Only these four settings belong on the public site. Never expose other system_config rows.
const FILING_LABELS = {
  icp_number: 'ICP 备案号',
  icp_url: 'ICP 备案链接',
  police_number: '公安备案号',
  police_url: '公安备案链接'
};
const FILING_KEYS = Object.keys(FILING_LABELS);

function validLink(value) {
  if (!/^https?:\/\/[^/]/i.test(value) || /[\s\\<>"\x00-\x1f\x7f]/.test(value)) return false;
  try {
    const url = new URL(value);
    return !!url.hostname && !url.username && !url.password;
  } catch {
    return false;
  }
}

// Reject invalid edits. On reads, an invalid stored value must not break the home page.
function normalizeFilings(input, { strict = false } = {}) {
  const result = {};
  for (const key of FILING_KEYS) {
    const raw = input?.[key] ?? '';
    const value = typeof raw === 'string' ? raw.trim() : '';
    const link = key.endsWith('_url');
    const valid = typeof raw === 'string' && (!value || (link
      ? value.length <= 2048 && validLink(value)
      : value.length <= 80 && !/[<>\x00-\x1f\x7f]/.test(value)));
    if (strict && !valid) {
      throw new TypeError(FILING_LABELS[key] + (link
        ? '请填写完整的 HTTP 或 HTTPS 地址，不能包含登录信息，最多 2048 个字符'
        : '请填写纯文本，最多 80 个字符'));
    }
    result[key] = valid ? value : '';
  }
  if (!result.icp_number) result.icp_url = '';
  if (!result.police_number) result.police_url = '';
  return result;
}

module.exports = { FILING_KEYS, FILING_LABELS, normalizeFilings };

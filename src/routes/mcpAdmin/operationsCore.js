'use strict';

const { tool, edit, int } = require('./libraryCore');

// 后台统计均以北京时间自然日计，包含今天，今天只统计到查询时刻。
const range = { days: { ...int(1, 30), description: '包含今天，默认近 7 个北京时间自然日' } };
const paging = { limit: int(1, 20), offset: int(0, 1000000) };
const dayMs = 86400000;
function period({ days = 7 }, now = Date.now()) {
  const startMs = Math.floor((now + 8 * 3600000) / dayMs) * dayMs - 8 * 3600000 - (days - 1) * dayMs;
  const iso = ms => new Date(ms).toISOString();
  const start = iso(startMs), end = iso(now);
  return {
    window: { days, start, end, timeZone: 'Asia/Shanghai' }, bounds: [start, end],
    previous: [iso(startMs - days * dayMs), iso(now - days * dayMs)]
  };
}

// 列名及 SQL 全部来自模块常量。兼容线上 timestamp 和 timestamptz 两类旧列。
const during = column => `${column} BETWEEN $1::timestamptz AND $2::timestamptz`;
const rows = async (ctx, sql, params = []) => (await ctx.query(sql, params)).rows;
const one = async (...args) => (await rows(...args))[0];
const read = (scope, ...args) => ({ ...tool(...args), scope });
const change = (scope, ...args) => ({ ...edit(...args), scope });
function resultPage({ offset = 0, limit = 10 }, items) {
  return { offset, limit, items: items.slice(0, limit), nextOffset: items.length > limit ? offset + limit : null };
}
const lockOnConfirm = ctx => ctx.confirming ? ' FOR UPDATE' : '';
module.exports = { range, paging, period, during, rows, one, read, change, resultPage, lockOnConfirm };

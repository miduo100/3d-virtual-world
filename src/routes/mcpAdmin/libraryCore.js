'use strict';

const { isDeepStrictEqual } = require('node:util');

const str = (maxLength, minLength = 1) => ({ type: 'string', minLength, maxLength });
const choice = (...values) => ({ type: 'string', enum: values });
const int = (minimum, maximum) => ({ type: 'integer', minimum, maximum });
const num = (minimum, maximum) => ({ type: 'number', minimum, maximum });
const bool = { type: 'boolean' };
const uuid = { ...str(36, 36), pattern: '^[A-Fa-f0-9]{8}(-[A-Fa-f0-9]{4}){3}-[A-Fa-f0-9]{12}$' };
const paging = { limit: int(1, 30), offset: int(0, 1000000) };
const page = (args, rows, total = rows.length) => {
  const { offset = 0, limit = 15 } = args;
  return { offset, limit, total, items: rows, nextOffset: offset + rows.length < total ? offset + rows.length : null };
};

class InputError extends Error {}
function check(condition, message) {
  if (!condition) throw new InputError(message);
}
function guarded(action) {
  return async (args, ctx) => {
    try { return await action(args, ctx); }
    catch (err) {
      if (err instanceof InputError && ctx.reject) return ctx.reject(err.message);
      throw err;
    }
  };
}
function label(value, max = 100) {
  check(typeof value === 'string' && value === value.trim() && value.length > 0 && value.length <= max
    && !/[<>\x00-\x1f\x7f\\/]/.test(value), '名称或标签长度或字符不符合要求');
  return value;
}
function tool(name, description, properties, required, run) {
  return { name, description, scope: 'library',
    inputSchema: { type: 'object', properties, required, additionalProperties: false }, run: guarded(run) };
}

// 事务和审批由管理入口统一处理。只保留当前目标行的锁，预览中只允许已筛选的字段。
function edit(name, description, properties, required, prepare) {
  // 每次审批创建新的事务上下文。确认阶段执行刚复核过的计划，避免首次新增配置时
  // 在复核与写入之间出现并发插入，导致新增操作在重新规划时变成覆盖操作。
  const confirmed = new WeakMap();
  async function plan(args, ctx) {
    const change = await prepare(args, ctx);
    check(!isDeepStrictEqual(change.before, change.after), '参数与现有设置相同');
    return change;
  }
  return {
    ...tool(name, description, properties, required, async (args, ctx) => {
      check(ctx.confirming === true, '请先由管理员在后台核准此变更');
      const cached = confirmed.get(ctx);
      confirmed.delete(ctx);
      check(!cached || isDeepStrictEqual(cached.args, args), '参数与审批复核时不一致');
      const { apply, ...review } = cached ? cached.change : await plan(args, ctx);
      const result = await apply();
      check(result && isDeepStrictEqual(result.value, review.after), '保存结果与预览不一致，已中止');
      return { ...review, savedVersion: result.version };
    }),
    write: true,
    preview: guarded(async (args, ctx) => {
      confirmed.delete(ctx);
      const change = await plan(args, ctx);
      const { apply, ...review } = change;
      if (ctx.confirming) confirmed.set(ctx, { args: structuredClone(args), change });
      return review;
    })
  };
}

// table、fields、condition 和 patch 键均来自模块内固定定义，不接收调用者传入的 SQL 标识符。
async function lock(ctx, table, id, fields, condition = 'TRUE') {
  const result = await ctx.query('SELECT id, xmin::text AS version, ' + fields + ' FROM ' + table +
    ' WHERE id = $1 AND (' + condition + ')' + (ctx.confirming ? ' FOR UPDATE' : ''), [id]);
  check(result.rows.length === 1, '目标不存在、已停用或不可修改');
  return result.rows[0];
}
function save(ctx, table, row, patch, fields, project) {
  return async () => {
    const sets = Object.keys(patch).map((key, i) => key + ' = $' + (i + 3));
    const result = await ctx.query('UPDATE ' + table + ' SET ' + sets.join(', ') +
      ', updated_at = NOW() WHERE id = $1 AND xmin::text = $2 RETURNING xmin::text AS version, ' + fields,
      [row.id, row.version, ...Object.values(patch)]);
    check(result.rows.length === 1, '目标已改变，请重新预览');
    const saved = result.rows[0];
    return { version: saved.version, value: project(saved) };
  };
}
module.exports = { str, choice, int, num, bool, uuid, paging, page, check, label, tool, edit, lock, save };

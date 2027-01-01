'use strict';

function paging(input = {}) {
  function integer(value, fallback, max) {
    const n = Number(value);
    return Number.isSafeInteger(n) && n > 0 ? Math.min(n, max) : fallback;
  }
  const pageSize = integer(input.pageSize ?? input.limit, 20, 100);
  const page = integer(input.page, 1, 100000000);
  return {page, pageSize, offset: (page - 1) * pageSize};
}

// Count before applying OFFSET. An out-of-date bookmark or a deletion on the last
// page returns the closest valid page, including when the result set is empty.
async function selectPage(query, input, fields, source, params, order) {
  const {page: requested, pageSize} = paging(input);
  const count = await query('SELECT COUNT(*) AS total ' + source, params);
  const total = Number(count.rows[0].total);
  const page = Math.min(requested, Math.ceil(total / pageSize) || 1);
  const sql = 'SELECT ' + fields + ' ' + source + ' ORDER BY ' + order +
    ' LIMIT $' + (params.length+1) + ' OFFSET $' + (params.length+2);
  const rows = total ? (await query(sql, [...params, pageSize, (page-1)*pageSize])).rows : [];
  return {rows, total, page, pageSize};
}

module.exports = { paging, selectPage };

'use strict';

// 一次草稿写入中的所有 DAO 共用同一条 PostgreSQL 连接。并发请求各自隔离。
const { AsyncLocalStorage } = require('node:async_hooks');
const db = require('../database/db');
const current = new AsyncLocalStorage();

function query(sql, params) {
  const client = current.getStore();
  return client ? client.query(sql, params) : db.query(sql, params);
}

async function transaction(work) {
  if (current.getStore()) return work();
  const client = await db.pool.connect();
  let discard;
  try {
    await client.query('BEGIN');
    const result = await current.run(client, work);
    const end = await client.query('COMMIT');
    if (end.command === 'ROLLBACK') throw new Error('草稿事务已中止，变更未生效');
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (rollbackError) { discard = rollbackError; }
    throw err;
  } finally {
    client.release(discard);
  }
}

module.exports = { query, transaction };

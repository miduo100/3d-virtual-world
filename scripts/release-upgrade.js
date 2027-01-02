'use strict';
// 只读取站点自己的 .env，要求操作者明确指定已有库名。
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');
async function main() {
  const root = path.resolve(__dirname, '..');
  const env = require('dotenv').parse(fs.readFileSync(path.join(root, '.env')));
  if (!env.DB_NAME || env.DB_NAME !== process.argv[2] || !env.DB_HOST ||
      !env.DB_PORT || !env.DB_USER || !env.DB_PASSWORD) {
    throw new Error('核对 .env 的 DB_* 配置，执行 node scripts/release-upgrade.js 已备份的数据库名');
  }
  const db = new Client({host: env.DB_HOST, port: Number(env.DB_PORT), user: env.DB_USER,
    password: env.DB_PASSWORD, database: env.DB_NAME, connectionTimeoutMillis: 10000});
  await db.connect();
  try {
    await db.query('BEGIN');
    await db.query("SET LOCAL lock_timeout = '10s'");
    const { rows } = await db.query("SELECT current_database() AS name, to_regclass('public.world_config') AS world, to_regclass('public.scene_reward_rules') AS rules, to_regclass('public.admin_users') AS admins");
    const site = rows[0];
    if (site.name !== env.DB_NAME || !site.world || !site.rules || !site.admins) {
      throw new Error('不是支持的创世数据库，请先核对原版本。');
    }
    const sql = fs.readFileSync(path.join(root, 'database/release_upgrade.sql'), 'utf8');
    await db.query(sql);
    await db.query('COMMIT');
    console.log('数据库增量升级完成。');
  } catch (err) {
    await db.query('ROLLBACK');
    throw err;
  } finally {
    await db.end();
  }
}
main().catch(err => {console.error(err.message); process.exitCode = 1;});

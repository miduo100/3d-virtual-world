'use strict';

// node --test scripts/test-activity-home-reward.js
// 单连接临时表。实际读写、加解密及活动结算，仅替换发奖边界、场景清场和事件日志。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');

test('异步活动结算绑定报名时的家园，直接登录和智能体不继承其他活动授权', async t => {
  const file = name => readFileSync(path.join(__dirname, '..', name), 'utf8');
  const conf = require('dotenv').parse(file('.env'));
  assert.ok(['127.0.0.1', 'localhost', '::1'].includes(conf.DB_HOST));
  const db = new (require('pg').Client)({ host: conf.DB_HOST, port: conf.DB_PORT,
    database: conf.DB_NAME, user: conf.DB_USER, password: conf.DB_PASSWORD });
  await db.connect();
  t.after(() => db.end());
  const query = (sql, args) => db.query(sql.replaceAll('CREATE TABLE IF NOT EXISTS', 'CREATE TEMP TABLE IF NOT EXISTS'), args);
  await query('SET search_path TO pg_temp,pg_catalog');
  await query('CREATE TEMP TABLE users(id UUID PRIMARY KEY); CREATE TEMP TABLE reward_codes(id UUID PRIMARY KEY)');
  for (const name of ['federation_delivery', 'world_activities', 'federation_delivery']) {
    await query(file('database/migrations/add_' + name + '.sql'));
  }
  const first = async (sql, args) => (await query(sql, args)).rows[0];
  const create = async () => (await first(
    "INSERT INTO world_activities(world_id,kind,title,status) VALUES('B','social_mixer','Test','running') RETURNING id")).id;
  process.env.JWT_SECRET = randomUUID();
  const grants = [];
  function stub(modulePath, exports) {
    const id = require.resolve(modulePath);
    require.cache[id] = { loaded: true, exports };
  }
  stub('../src/database/db', { query, pool: { connect: async () => ({ query, release() {} }) } });
  stub('../src/worldai/perception/eventLog', { log() {} });
  stub('../src/worldai/journal/batchJournal', { rollbackBatch: async () => ({ ok: true, deleted: 0 }) });
  stub('../src/worldai/gameplay/rewardService', { grantToActor: async params => {
    grants.push(params);
    return { ok: true, granted: true };
  } });
  const activities = require('../src/worldai/gameplay/activityService');
  const userId = randomUUID(), other = randomUUID();
  await query('INSERT INTO users(id) VALUES ($1),($2)', [userId, other]);
  const transfer = worldId => ({ userId, home: { worldId, userId: randomUUID(), grant: randomUUID() } });
  const toA = transfer('A'), toC = transfer('C');
  const one = await create(), two = await create(), local = await create();
  const enroll = (id, target) => activities.join(id, 'human', userId, target);

  await t.test('首次报名原子存密文，重复参加不改变目的地，其他身份不能代领', async () => {
    const r = await enroll(one, toA);
    assert.equal(r.ok, true);
    assert.equal(JSON.stringify(r).includes(toA.home.grant), false);
    assert.equal((await enroll(one, toC)).deduped, true);
    assert.equal((await enroll(two, toC)).ok, true);
    assert.equal((await activities.join(one, 'human', other, toA)).ok, false);
    assert.equal((await activities.join(one, 'agent', 'actor', toA)).ok, false);
    assert.equal((await activities.join(one, 'human', other)).ok, true);
    assert.equal((await activities.join(one, 'agent', 'actor')).ok, true);
    assert.equal((await enroll(local)).ok, true);
    assert.equal((await enroll(local, toA)).deduped, true);
    const boxes = await query('SELECT * FROM federation_activity_homes');
    assert.equal(boxes.rowCount, 2);
    for (const box of boxes.rows) {
      assert.equal(box.local_user_id, userId);
      assert.equal(box.grant_box.includes(toA.home.grant), false);
      assert.equal(box.grant_box.includes(toC.home.grant), false);
    }
    const failed = await create();
    await assert.rejects(enroll(failed, { ...toA, home: { ...toA.home, userId: 'invalid' } }));
    assert.equal((await query('SELECT 1 FROM world_activity_participants WHERE activity_id=$1', [failed])).rowCount, 0);
  });
  await t.test('跨活动独立还原家园，重复结算不重发，活动结果不含授权', async () => {
    for (const id of [two, one, local]) {
      const r = await activities.settle(id);
      assert.equal(r.ok, true);
      assert.equal((await activities.settle(id)).deduped, true);
      assert.doesNotMatch(JSON.stringify(r), /grant_box|home_user_id|home_world_id|transfer/);
      assert.equal(JSON.stringify(r).includes(toA.home.grant), false);
      assert.equal(JSON.stringify(r).includes(toC.home.grant), false);
      assert.equal((await query('SELECT 1 FROM federation_activity_homes WHERE activity_id=$1', [id])).rowCount, 0);
    }
    assert.equal(grants.length, 5);
    for (const g of grants) {
      const expected = g.actorId !== userId ? undefined : g.interactionKey === 'activity:' + one ? toA
        : g.interactionKey === 'activity:' + two ? toC : undefined;
      assert.deepEqual(g.transfer, expected);
    }
  });
  await t.test('损坏的授权拒绝发奖且保留活动可重试，取消清除授权', async () => {
    const id = await create();
    await enroll(id, toA);
    await query("UPDATE federation_activity_homes SET grant_box='invalid'::bytea WHERE activity_id=$1", [id]);
    assert.equal((await activities.settle(id)).ok, false);
    assert.equal((await activities.findById(id)).status, 'running');
    assert.equal(grants.length, 5);
    assert.equal((await activities.cancel(id)).ok, true);
    assert.equal((await query('SELECT 1 FROM federation_activity_homes')).rowCount, 0);
    assert.equal((await activities.settle(id)).ok, false);
  });
});

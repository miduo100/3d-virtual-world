'use strict';

// node --test scripts/test-instant-actor.js
// 本机单连接、临时表。家园和当地用不同用户模拟，联邦网络替换为真实家园入账方法。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');

test('交互发奖和任务领奖在当前世界提交后立即投递家园', async t => {
  const file = name => readFileSync(path.join(__dirname, '..', name), 'utf8');
  const cfg = require('dotenv').parse(file('.env'));
  assert.ok(['127.0.0.1', 'localhost', '::1'].includes(cfg.DB_HOST));
  assert.equal(cfg.DB_NAME, ({ '3010': 'genesis_aigame', '3002': 'virtual_world' })[cfg.PORT]);
  const db = new (require('pg').Client)({ host: cfg.DB_HOST, port: cfg.DB_PORT,
    database: cfg.DB_NAME, user: cfg.DB_USER, password: cfg.DB_PASSWORD });
  await db.connect();
  t.after(() => db.end());
  const query = (sql, args) => db.query(sql.replaceAll('CREATE TABLE IF NOT EXISTS', 'CREATE TEMP TABLE IF NOT EXISTS'), args);
  const first = async (sql, args) => (await query(sql, args)).rows[0];
  await query('SET search_path TO pg_temp,pg_catalog');
  for (const table of ['users', 'monsters', 'world_interactions', 'world_regions']) {
    await query('CREATE TEMP TABLE ' + table + ' (id UUID PRIMARY KEY)');
  }
  const init = file('database/init.sql');
  await query(init.slice(init.indexOf('CREATE TABLE IF NOT EXISTS reward_pools'), init.indexOf('CREATE TABLE IF NOT EXISTS npcs')));
  for (const name of ['world_reward_grants', 'world_tasks_mini', 'world_tasks_p6', 'federation_delivery']) {
    await query(file('database/migrations/add_' + name + '.sql'));
  }

  const actorId = randomUUID(), home = { worldId: 'A', userId: randomUUID(), grant: randomUUID() };
  await query('INSERT INTO users(id) VALUES($1),($2)', [actorId, home.userId]);
  process.env.JWT_SECRET = randomUUID();
  let leased = 0;
  const pool = { connect: async () => {
    leased++;
    return { query, release() { leased--; } };
  } };
  require.cache[require.resolve('../src/database/db')] = { loaded: true, exports: { query, pool } };
  require.cache[require.resolve('../src/worldai/config')] = { loaded: true, exports: { getWorldId: async () => 'B' } };
  const delivery = require('../src/services/homeDelivery');
  const { grantToActor } = require('../src/worldai/gameplay/rewardService');
  const sent = [];
  let offline = false;
  require('../src/services/federatedHome').requestHome = async (destination, action, payload) => {
    sent.push({ destination, action, payload, leased });
    if (offline) throw new Error('模拟家园暂不可达');
    return delivery.handleHome(action, { sourceWorldId: 'B', userId: destination.userId, payload });
  };
  const addPool = async key => (await first('INSERT INTO reward_pools(pool_name) VALUES($1) RETURNING id', [key])).id;
  const addCode = poolId => first("INSERT INTO reward_codes(pool_id,code,reward_name) VALUES($1,$2,'券') RETURNING id,code",
    [poolId, randomUUID()]);
  const grant = (interactionKey, source) => grantToActor({
    actorType: 'human', actorId, worldId: 'B', interactionKey, ...source, transfer: { userId: actorId, home }
  });
  const counts = async () => (await first(`SELECT
    (SELECT count(*) FROM world_reward_grants)::int AS grants,
    (SELECT count(*) FROM player_inventory WHERE user_id=$1)::int AS local,
    (SELECT count(*) FROM federation_reward_outbox)::int AS queued,
    (SELECT count(*) FROM player_inventory WHERE user_id=$2)::int AS received`, [actorId, home.userId]));
  const copies = async code => (await query(`SELECT p.user_id FROM player_inventory p
    JOIN reward_codes c ON c.id=p.code_id WHERE c.code=$1`, [code])).rows.map(r => r.user_id).sort();

  await t.test('空池或待发登记失败均回滚，补货重试只发一份', async () => {
    const poolId = await addPool('Gift');
    const claim = () => grant('interaction:1', { poolKey: 'Gift' });
    assert.equal((await claim()).code, 'POOL_EMPTY');
    const coupon = await addCode(poolId);
    await query('ALTER TABLE federation_reward_outbox ADD CONSTRAINT reject_stage CHECK(false) NOT VALID');
    assert.equal((await claim()).code, 'CLAIM_FAILED');
    await query('ALTER TABLE federation_reward_outbox DROP CONSTRAINT reject_stage');
    assert.deepEqual(await counts(), { grants: 0, local: 0, queued: 0, received: 0 });
    assert.equal((await first('SELECT is_claimed FROM reward_codes WHERE id=$1', [coupon.id])).is_claimed, false);
    assert.equal(sent.length, 0);
    const result = await claim();
    assert.equal(result.sentHome, true);
    assert.equal(sent[0].payload.deliveryId, result.inventoryId);
    assert.deepEqual(await copies(coupon.code), [actorId, home.userId].sort());
    assert.equal((await claim()).deduped, true);
    assert.equal(sent.length, 1);
    assert.deepEqual(await counts(), { grants: 1, local: 1, queued: 1, received: 1 });
  });

  await t.test('指定券码遇家园断线时留在当地，后台无须玩家再次传送即可补发', async () => {
    const coupon = await addCode(await addPool('Gift2'));
    const claim = () => grant('interaction:2', { codeId: coupon.id });
    offline = true;
    const result = await claim();
    offline = false;
    assert.equal(result.pending, true);
    assert.deepEqual(await copies(coupon.code), [actorId]);
    assert.equal((await claim()).deduped, true);
    assert.equal(sent.length, 2);
    await query('UPDATE federation_reward_outbox SET next_attempt_at=now() WHERE delivery_id=$1', [result.inventoryId]);
    await delivery.retryPending();
    await delivery.retryPending();
    assert.equal(sent.length, 3);
    assert.deepEqual(sent[1].payload, sent[2].payload);
    assert.deepEqual(await copies(coupon.code), [actorId, home.userId].sort());
  });

  await t.test('任务路由在领取成功后即发，事务末尾失败不消耗领取资格', async () => {
    const poolId = await addPool('Task');
    const coupon = await addCode(poolId);
    const task = await first(`INSERT INTO world_tasks(world_id,title,source_template,origin,visibility,reward)
      VALUES('B','Test','admin_route_v1','human','human_only',$1) RETURNING id`, [{ poolId }]);
    await query("INSERT INTO world_task_progress(task_id,actor_type,actor_id,status) VALUES($1,'human',$2,'completed')",
      [task.id, actorId]);
    const tasks = require('../src/worldai/gameplay/playerTasks');
    await query('ALTER TABLE world_task_progress ADD CONSTRAINT reject_grant CHECK(NOT reward_granted)');
    await assert.rejects(tasks.claimReward('B', actorId, task.id, { userId: actorId, home }), { constraint: 'reject_grant' });
    await query('ALTER TABLE world_task_progress DROP CONSTRAINT reject_grant');
    assert.deepEqual(await counts(), { grants: 2, local: 2, queued: 2, received: 2 });
    assert.equal(sent.length, 3);
    const handler = require('../src/routes/gameplay').stack.find(l => l.route.path === '/tasks/:id/reward').route.stack.at(-1).handle;
    const claim = async () => {
      const req = { params: { id: task.id }, user: { userId: actorId, fedHome: home } };
      let result;
      await handler(req, { json(data) { result = data; } });
      return result;
    };
    assert.equal((await claim()).sentHome, true);
    assert.equal((await claim()).deduped, true);
    assert.deepEqual(await copies(coupon.code), [actorId, home.userId].sort());
    assert.deepEqual(await counts(), { grants: 3, local: 3, queued: 3, received: 3 });
    assert.equal(sent.length, 4);
    for (const request of sent) {
      assert.equal(request.leased, 0);
      assert.equal(request.action, 'deliver');
      assert.deepEqual(request.destination, home);
    }
  });
});

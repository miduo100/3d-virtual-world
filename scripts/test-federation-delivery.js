'use strict';

// node --test scripts/test-federation-delivery.js
// 只连接本机开发库的单一会话，使用 pg_temp 临时表和模拟联邦传输；断开后自动清除。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');

test('跨世界掉落事务、重投和家园回执', async t => {
  const root = path.join(__dirname, '..');
  const config = require('dotenv').parse(readFileSync(path.join(root, '.env')));
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(config.DB_HOST));
  assert.equal(config.DB_NAME, ({ '3010': 'genesis_aigame', '3002': 'virtual_world' })[config.PORT]);
  const db = new Client({ host: config.DB_HOST, port: config.DB_PORT, user: config.DB_USER,
    password: config.DB_PASSWORD, database: config.DB_NAME });
  await db.connect();
  const query = (sql, args) => db.query(sql.replaceAll('CREATE TABLE IF NOT EXISTS', 'CREATE TEMP TABLE IF NOT EXISTS'), args);
  const first = async (sql, args) => (await query(sql, args)).rows[0];
  try {
    await query('SET search_path TO pg_temp,pg_catalog');
    await query('CREATE TEMP TABLE users (id UUID PRIMARY KEY); CREATE TEMP TABLE monsters (id UUID PRIMARY KEY,drop_max_per_user int)');
    await query('CREATE TEMP TABLE display_translations (LIKE public.display_translations)');
    const init = readFileSync(path.join(root, 'database/init.sql'), 'utf8');
    await query(init.slice(init.indexOf('CREATE TABLE IF NOT EXISTS reward_pools'), init.indexOf('CREATE TABLE IF NOT EXISTS npcs')));
    const actor = randomUUID();
    const home = { worldId: 'home', userId: randomUUID(), grant: 'test-grant-' + randomUUID() };
    const sourceWorldId = 'source';
    const poolId = randomUUID();
    await query('INSERT INTO users VALUES ($1),($2)', [actor, home.userId]);
    await query("INSERT INTO reward_pools(id,pool_name) VALUES ($1,'test')", [poolId]);
    const makeDrop = async (code = randomUUID()) => {
      const reward = await first(`INSERT INTO reward_codes(pool_id,code,reward_name,reward_desc,platform_url,expires_at)
        VALUES ($1,$2,'测试','说明','https://example.test/item',now()+interval '7 days') RETURNING id`, [poolId, code]);
      const drop = await first("INSERT INTO world_drops(code_id,expires_at) VALUES ($1,now()+interval '1 hour') RETURNING id", [reward.id]);
      return drop.id;
    };
    const states = id => first(`SELECT d.is_picked,c.is_claimed,c.claimed_by,o.delivered_at,o.grant_box,o.last_error,o.inventory_id,o.attempts
      FROM world_drops d JOIN reward_codes c ON c.id=d.code_id LEFT JOIN federation_reward_outbox o ON o.delivery_id=d.id WHERE d.id=$1`, [id]);

    process.env.JWT_SECRET = randomUUID();
    process.env.ADMIN_JWT_SECRET = randomUUID();
    require.cache[require.resolve('../src/database/db')] = {
      exports: { query, pool: { connect: async () => ({ query, release() {} }) } }
    };
    const service = require('../src/services/homeDelivery');
    await service.ensureSchema();
    await service.ensureSchema();
    const receive = (action, payload, userId = home.userId) => service.handleHome(action, { userId, sourceWorldId, payload });
    let behavior = 'ok';
    let sends = 0;
    let seenGrant;
    const attempts = [];
    async function requestHome(destination, action, payload) {
      assert.equal(destination.worldId, home.worldId);
      assert.equal(destination.userId, home.userId);
      attempts.push([action, payload?.deliveryId]);
      if (behavior === 'offline') {
        throw Object.assign(new Error('unavailable'), { status: 503, code: 'HOME_UNAVAILABLE' });
      }
      if (action !== 'deliver') return receive(action, payload);
      sends++;
      seenGrant = destination.grant;
      if (behavior === 'expired') throw Object.assign(new Error('expired'), { status: 403 });
      if (behavior === 'bad-ack') return { ok: true, inventoryId: randomUUID(), deliveryId: randomUUID() };
      const result = await receive(action, payload);
      if (behavior === 'lost-ack') throw new Error('response lost after commit');
      return result;
    }
    require.cache[require.resolve('../src/services/federatedHome')] = {
      exports: { getHome: req => req.user.fedHome, requestHome }
    };
    const routes = require('../src/routes/inventory').stack;
    const call = async (route, params, fields = {}) => {
      const req = { params, user: { userId: actor, fedHome: home }, body: { homeUserId: actor, homeWorldApiUrl: 'https://ignored.invalid' }, ...fields };
      const res = { statusCode: 200, set() {}, status(n) { this.statusCode = n; return this; }, json(data) { this.data = data; } };
      const handler = routes.find(layer => layer.route.path === route).route.stack.at(-1).handle;
      await handler(req, res);
      return res;
    };
    const pick = dropId => call('/drops/:dropId/pick', { dropId });
    const bag = () => call('/bag/:userId', { userId: actor });
    const localItems = async () => {
      const result = await call('/bag/:userId', { userId: actor }, { user: { userId: actor, username: 'pilot' } });
      assert.equal(result.statusCode, 200);
      return result.data.items;
    };
    const count = async table => (await first('SELECT count(*)::int AS n FROM ' + table)).n;
    const due = id => query('UPDATE federation_reward_outbox SET next_attempt_at=now() WHERE delivery_id=$1', [id]);

    await t.test('缺少家园授权、本地入包失败或待发登记失败均不消耗掉落，旧远程写接口停用', async () => {
      const id = await makeDrop();
      const visitor = { user: { userId: actor, fedHome: { ...home, grant: null } } };
      assert.equal((await call('/drops/:dropId/pick', { dropId: id }, visitor)).statusCode, 403);
      assert.equal((await call('/drops/:dropId/mark-picked', { dropId: id }, visitor)).statusCode, 403);
      assert.equal((await states(id)).is_picked, false);
      assert.equal(await count('player_inventory'), 0);
      await query('ALTER TABLE player_inventory ADD CONSTRAINT reject_local CHECK (false) NOT VALID');
      assert.equal((await pick(id)).statusCode, 500);
      await query('ALTER TABLE player_inventory DROP CONSTRAINT reject_local');
      assert.equal((await states(id)).is_claimed, false);
      assert.equal((await states(id)).is_picked, false);
      assert.equal(await count('federation_reward_outbox'), 0);
      await query("ALTER TABLE federation_reward_outbox ADD CONSTRAINT reject_test CHECK (home_world_id <> 'home')");
      assert.equal((await pick(id)).statusCode, 500);
      await query('ALTER TABLE federation_reward_outbox DROP CONSTRAINT reject_test');
      const state = await states(id);
      assert.equal(state.is_picked, false);
      assert.equal(state.is_claimed, false);
      assert.equal(await count('player_inventory'), 0);
      assert.equal(await count('federation_reward_outbox'), 0);
      assert.equal((await call('/remote-add', {})).statusCode, 409);
      assert.equal((await call('/bag/:userId', { userId: home.userId })).statusCode, 403);
      assert.equal(sends, 0);
      assert.deepEqual(attempts, []);
    });

    await t.test('已提交但响应丢失，重试返回相同回执且不重复入包', async () => {
      const id = await makeDrop('SAME-TEXT');
      behavior = 'lost-ack';
      const pending = await pick(id);
      assert.equal(pending.statusCode, 202);
      assert.equal(pending.data.pending, true);
      assert.doesNotMatch(JSON.stringify(pending.data), /SAME-TEXT|test-grant/);
      let state = await states(id);
      assert.equal(state.claimed_by, actor);
      assert.equal(state.is_picked, true);
      assert.equal(state.delivered_at, null);
      assert.equal(state.grant_box.includes(home.grant), false);
      assert.equal((await bag()).data.pendingCount, 1);
      assert.equal((await pick(id)).statusCode, 202);
      assert.equal(await count('player_inventory'), 2);
      const backup = await localItems();
      assert.equal(backup.length, 1);
      assert.equal(backup[0].code, 'SAME-TEXT');
      assert.equal(await count('federation_reward_receipts'), 1);
      await assert.rejects(query('DELETE FROM reward_pools WHERE id=$1', [poolId]), { constraint: 'federation_reward_outbox_code_id_fkey' });
      behavior = 'ok';
      await due(id);
      await service.retryPending();
      state = await states(id);
      assert.ok(state.delivered_at);
      assert.equal(state.grant_box, null);
      assert.equal(state.attempts, 2);
      assert.equal((await pick(id)).data.item.id, state.inventory_id);
      const result = await bag();
      assert.equal(result.data.pendingCount, 0);
      assert.equal(result.data.items.length, 1);
      assert.equal(result.data.items[0].code, 'SAME-TEXT');
      assert.equal(result.data.items[0].id, state.inventory_id);
      assert.equal(result.data.items[0].platform_url, 'https://example.test/item');
      assert.ok(result.data.items[0].expires_at);
      assert.notEqual(backup[0].id, state.inventory_id);
      assert.deepEqual(await localItems(), backup);
      assert.equal(await count('player_inventory'), 2);
      assert.equal(await count('federation_reward_receipts'), 1);
      assert.equal(sends, 2);
      const duplicate = { deliveryId: id, code: 'SAME-TEXT', rewardName: '测试' };
      await assert.rejects(receive('deliver', duplicate, actor), { status: 409 });
      await assert.rejects(receive('deliver', { ...duplicate, code: 'changed' }), { status: 409 });
    });

    await t.test('家园完全离线时直接在当地留存并排队，恢复后按原掉落号补发一次', async () => {
      const id = await makeDrop('OFFLINE');
      const sent = attempts.length;
      const localBefore = (await localItems()).length;
      const homeBefore = (await receive('bag', {})).items.length;
      behavior = 'offline';
      const pending = await pick(id);
      assert.equal(pending.statusCode, 202);
      assert.equal(pending.data.pending, true);
      assert.doesNotMatch(JSON.stringify(pending.data), /OFFLINE|test-grant/);
      assert.equal((await pick(id)).statusCode, 202);
      assert.deepEqual(attempts.slice(sent), [['deliver', id]], '先完成本地事务，不使用远程预检');
      const state = await states(id);
      assert.equal(state.claimed_by, actor);
      assert.equal(state.is_picked, true);
      assert.equal(state.delivered_at, null);
      assert.equal(state.last_error, 'DELIVERY');
      assert.equal(state.attempts, 1);
      const local = await localItems();
      assert.equal(local.length, localBefore + 1);
      assert.equal(local.filter(x => x.code === 'OFFLINE').length, 1);
      assert.equal((await receive('bag', {})).items.length, homeBefore);
      behavior = 'ok';
      await due(id);
      await service.retryPending();
      await service.retryPending();
      const receipt = await states(id);
      assert.ok(receipt.delivered_at);
      assert.equal(receipt.grant_box, null);
      assert.equal(receipt.attempts, 2);
      assert.equal((await pick(id)).data.item.id, receipt.inventory_id);
      assert.deepEqual(attempts.slice(sent), [['deliver', id], ['deliver', id]]);
      assert.deepEqual(await localItems(), local);
      const remote = (await bag()).data;
      assert.equal(remote.pendingCount, 0);
      assert.equal(remote.items.length, homeBefore + 1);
      assert.deepEqual(remote.items.filter(x => x.code === 'OFFLINE').map(x => x.id), [receipt.inventory_id]);
    });

    await t.test('错误回执不确认，授权过期后只有同家园同用户能恢复', async () => {
      const id = await makeDrop();
      behavior = 'bad-ack';
      assert.equal((await pick(id)).statusCode, 202);
      assert.equal((await states(id)).last_error, 'DELIVERY');
      await due(id);
      behavior = 'expired';
      await service.retryPending();
      assert.equal((await states(id)).last_error, 'AUTH');
      assert.equal(await service.refreshGrant({ ...home, worldId: 'other' }), 0);
      assert.equal(await service.refreshGrant({ ...home, userId: actor }), 0);
      assert.equal(await service.refreshGrant({ ...home, grant: 'renewed' }), 1);
      behavior = 'ok';
      await service.retryPending();
      assert.equal(seenGrant, 'renewed');
      assert.ok((await states(id)).delivered_at);
    });

    await t.test('家园入包异常回滚收据和券，旧 mark-picked 不泄露券码', async () => {
      const id = await makeDrop();
      const before = await count('reward_codes');
      // 仅模拟家园写失败，允许发奖世界先持久化玩家自己的那份。
      await query("ALTER TABLE player_inventory ADD CONSTRAINT reject_test CHECK (user_id <> '" + home.userId + "') NOT VALID");
      const localBefore = (await localItems()).length;
      assert.equal((await call('/drops/:dropId/mark-picked', { dropId: id })).statusCode, 202);
      assert.equal((await localItems()).length, localBefore + 1);
      assert.equal(await count('reward_codes'), before);
      assert.equal((await first('SELECT count(*)::int AS n FROM federation_reward_receipts WHERE delivery_id=$1', [id])).n, 0);
      await query('ALTER TABLE player_inventory DROP CONSTRAINT reject_test');
      await due(id);
      await service.retryPending();
      const ack = await call('/drops/:dropId/mark-picked', { dropId: id });
      assert.equal(ack.data.pending, false);
      assert.equal(ack.data.item.code, undefined);
      assert.equal(await count('reward_codes'), before + 1);
      assert.equal((await localItems()).length, localBefore + 1);
    });

    await t.test('跨世界同码文本独立入包，危险领取链接置空', async () => {
      const payload = { deliveryId: randomUUID(), code: 'SAME-TEXT', rewardName: 'another', platformUrl: 'javascript:alert(1)' };
      const ack = await service.handleHome('deliver', { sourceWorldId: 'other', userId: home.userId, payload });
      const entry = (await bag()).data.items.find(i => i.id === ack.inventoryId);
      assert.equal(entry.platform_url, null);
      assert.equal(entry.reward_name, 'another');
      assert.equal((await pick(await makeDrop())).data.pending, false);
    });
  } finally {
    await db.end();
  }
});

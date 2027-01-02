'use strict';

// node --test scripts/test-reward-transfer.js
// 主世界地面拾取和凭码兑换。只用本机临时表及回环 HTTP，家园传输用同一临时会话内的真实入账逻辑。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const jwt = require('jsonwebtoken');

test('主世界即时奖励只投递本次新增的库存', async t => {
  const file = name => readFileSync(path.join(__dirname, '..', name), 'utf8');
  const config = require('dotenv').parse(file('.env'));
  assert.ok(['127.0.0.1', 'localhost', '::1'].includes(config.DB_HOST));
  assert.equal(config.DB_NAME, ({ '3010': 'genesis_aigame', '3002': 'virtual_world' })[config.PORT]);
  const db = new (require('pg').Client)({ host: config.DB_HOST, port: config.DB_PORT, database: config.DB_NAME,
    user: config.DB_USER, password: config.DB_PASSWORD });
  await db.connect();
  t.after(() => db.end());
  const query = (sql, args) => db.query(sql.replaceAll('CREATE TABLE IF NOT EXISTS', 'CREATE TEMP TABLE IF NOT EXISTS'), args);
  const first = async (sql, args) => (await query(sql, args)).rows[0];
  await query('SET search_path TO pg_temp,pg_catalog');
  await query('CREATE TEMP TABLE users(id UUID PRIMARY KEY); CREATE TEMP TABLE trusted_worlds(id UUID)');
  for (const table of ['reward_pools', 'reward_codes', 'player_inventory']) {
    await query('CREATE TEMP TABLE ' + table + ' (LIKE public.' + table + ' INCLUDING DEFAULTS INCLUDING INDEXES)');
  }
  for (const migration of ['add_federation_travel', 'add_federation_delivery', 'add_world_pickups']) {
    await query(file('database/migrations/' + migration + '.sql'));
  }

  const localUser = randomUUID();
  const home = { worldId: 'A', userId: randomUUID(), grant: 'test-' + randomUUID() };
  await query('INSERT INTO users VALUES ($1),($2)', [localUser, home.userId]);
  process.env.JWT_SECRET = randomUUID();
  process.env.ADMIN_JWT_SECRET = randomUUID();
  const sign = claims => jwt.sign({ userId: localUser, ...claims }, process.env.JWT_SECRET, { expiresIn: '2d' });
  const visitor = async info => {
    const id = randomUUID();
    await query("INSERT INTO federation_home_sessions VALUES ($1,$2,$3,NOW()+INTERVAL '15 minutes')", [id, localUser, info]);
    return sign({ fedSessionId: id, travelUntil: Math.floor(Date.now() / 1000) + 900 });
  };
  const visiting = await visitor(home);
  const noGrant = await visitor({ ...home, grant: null });
  const direct = sign({ username: 'pilot' });

  let leased = 0;
  const pool = { query, connect: async () => {
    leased++;
    return { query, release() { leased--; } };
  } };
  require.cache[require.resolve('../src/database/db')] = { loaded: true, exports: { query, pool } };
  require.cache[require.resolve('../src/websocket/wsServer')] = { loaded: true, exports: { broadcastToAll() {} } };
  const delivery = require('../src/services/homeDelivery');
  const sent = [];
  let offline = false;
  require('../src/services/federatedHome').requestHome = async (destination, action, payload) => {
    sent.push({ destination, action, id: payload.deliveryId, code: payload.code, leased });
    if (offline) throw new Error('home offline');
    return delivery.handleHome(action, { sourceWorldId: 'B', userId: destination.userId, payload });
  };

  const app = require('express')();
  app.use(require('express').json());
  app.use('/api/world-pickups', require('../src/routes/worldPickups').playerRouter);
  // 此处特意不挂通用写入守卫，验证兑换路由自身也会认证并加载家园会话。
  app.use('/api/inventory', require('../src/routes/inventory'));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';
  const fixture = async (kind, reserved = false) => {
    const poolId = (await first("INSERT INTO reward_pools(pool_name) VALUES('Test') RETURNING id")).id;
    const code = randomUUID();
    const codeId = (await first("INSERT INTO reward_codes(pool_id,code,reward_name,is_claimed) VALUES ($1,$2,'Gift',$3) RETURNING id",
      [poolId, code, reserved])).id;
    let pickup;
    if (kind === 'pick') {
      const rule = await first("INSERT INTO world_pickup_rules(name) VALUES ('Gift') RETURNING id");
      pickup = (await first("INSERT INTO world_pickups(rule_id,round_no,pool_id,expires_at) VALUES($1,1,$2,NOW()+INTERVAL '1 hour') RETURNING id",
        [rule.id, poolId])).id;
    }
    const url = base + (pickup ? 'world-pickups/' + pickup + '/pick' : 'inventory/redeem');
    async function claim(token, status = 200, extra = {}) {
      const res = await fetch(url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
        body: JSON.stringify({ ...(pickup ? { x: 0, y: 0, z: 0 } : { code }), ...extra })
      });
      const result = await res.json();
      assert.equal(res.status, status, [kind, result.code, result.error].join(' '));
      assert.ok(!JSON.stringify(result).includes(home.grant));
      return result;
    }
    const state = () => first('SELECT c.is_claimed, c.claimed_by, p.id, o.attempts, o.inventory_id, o.home_user_id, ' +
      '(SELECT status FROM world_pickups WHERE id=$3) AS status FROM reward_codes c ' +
      'LEFT JOIN player_inventory p ON p.code_id=c.id AND p.user_id=$1 ' +
      'LEFT JOIN federation_reward_outbox o ON o.delivery_id=p.id WHERE c.id=$2', [localUser, codeId, pickup]);
    return { code, codeId, claim, state };
  };

  for (const kind of ['pick', 'redeem']) {
    await t.test(kind + ' 当前玩家身份、同事务留存和即时投递，重复操作不重发', async () => {
      const reward = await fixture(kind, kind === 'redeem');
      const before = sent.length;
      const result = await reward.claim(visiting, 200, { home: { userId: 'untrusted' }, userId: home.userId });
      assert.equal(result.sentHome, true);
      assert.equal(result.pending, false);
      const id = kind === 'pick' ? result.item.id : result.inventoryId;
      assert.ok(id);
      assert.deepEqual(sent.slice(before), [{ destination: home, action: 'deliver', id, code: reward.code, leased: 0 }]);
      const state = await reward.state();
      assert.equal(state.id, id);
      assert.equal(state.claimed_by, localUser);
      assert.equal(state.home_user_id, home.userId);
      assert.equal(state.attempts, 1);
      assert.ok(state.inventory_id && state.inventory_id !== id);
      const receipt = await first('SELECT user_id,inventory_id FROM federation_reward_receipts WHERE source_world_id=$1 AND delivery_id=$2', ['B', id]);
      assert.deepEqual(receipt, { user_id: home.userId, inventory_id: state.inventory_id });
      if (kind === 'redeem') {
        const duplicate = await reward.claim(visiting);
        assert.equal(duplicate.deduped, true);
        assert.equal(duplicate.inventoryId, id);
      } else {
        assert.equal((await reward.claim(visiting, 410)).code, 'PICKUP_GONE');
      }
      assert.equal(sent.length, before + 1);
      assert.deepEqual(await reward.state(), state);
    });

    await t.test(kind + ' 未登录、无授权或超出范围时不消耗奖励，直登只留本地', async () => {
      const reward = await fixture(kind);
      const before = sent.length;
      const initial = await reward.state();
      await reward.claim(null, 401);
      assert.equal((await reward.claim(noGrant, 403, { home, grant: home.grant })).code, 'HOME_AUTH_REQUIRED');
      if (kind === 'pick') assert.equal((await reward.claim(visiting, 400, { x: 500 })).code, 'TOO_FAR');
      assert.deepEqual(await reward.state(), initial);
      const result = await reward.claim(direct, 200, { transfer: { home }, grant: home.grant });
      assert.equal(result.sentHome, undefined);
      const local = await reward.state();
      assert.ok(local.id);
      assert.equal(local.attempts, null);
      if (kind === 'redeem') assert.equal((await reward.claim(visiting)).deduped, true);
      assert.equal(sent.length, before);
    });

    await t.test(kind + ' 已有库存冲突只复用本地记录，不补建投递', async () => {
      const reward = await fixture(kind);
      const before = sent.length;
      const prior = await first('INSERT INTO player_inventory(user_id,code_id) VALUES($1,$2) RETURNING id', [localUser, reward.codeId]);
      const result = await reward.claim(visiting);
      assert.equal(kind === 'pick' ? result.item.id : result.inventoryId, prior.id);
      if (kind === 'redeem') assert.equal(result.deduped, true);
      assert.equal((await reward.state()).attempts, null);
      assert.equal(sent.length, before);
    });

    await t.test(kind + ' 待发登记异常回滚整笔领取，网络异常则保留库存并允许原号补发', async () => {
      const reward = await fixture(kind);
      const before = sent.length;
      const initial = await reward.state();
      await query('ALTER TABLE federation_reward_outbox ADD CONSTRAINT reject_transfer CHECK (false) NOT VALID');
      try { await reward.claim(visiting, 500); }
      finally { await query('ALTER TABLE federation_reward_outbox DROP CONSTRAINT reject_transfer'); }
      assert.deepEqual(await reward.state(), initial);
      assert.equal(sent.length, before);
      offline = true;
      try {
        const result = await reward.claim(visiting);
        assert.equal(result.pending, true);
        assert.equal(result.sentHome, false);
      } finally { offline = false; }
      const pending = await reward.state();
      assert.ok(pending.id);
      assert.equal(pending.attempts, 1);
      assert.equal(pending.inventory_id, null);
      await query('UPDATE federation_reward_outbox SET next_attempt_at=NOW() WHERE delivery_id=$1', [pending.id]);
      await delivery.retryPending();
      const delivered = await reward.state();
      assert.equal(delivered.attempts, 2);
      assert.ok(delivered.inventory_id);
      assert.equal(delivered.id, pending.id);
      assert.deepEqual(sent.slice(before).map(x => x.id), [pending.id, pending.id]);
    });
  }
});

'use strict';

// node --test scripts/test-instant-scene.js
// 回环 HTTP 走实际场景令牌、会话、领奖和背包接口，跨站请求转入临时表上的家园处理器。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { readFileSync } = require('node:fs');
const path = require('node:path');

test('场景奖励沿用原始家园会话', async t => {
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
  await query(`CREATE TEMP TABLE users(id UUID PRIMARY KEY);
    CREATE TEMP TABLE monsters(id UUID PRIMARY KEY);
    CREATE TEMP TABLE trusted_worlds(id UUID PRIMARY KEY);
    CREATE TEMP TABLE display_translations(LIKE public.display_translations);
    CREATE TEMP TABLE scene_apps(app_id TEXT PRIMARY KEY, enabled BOOLEAN)`);
  const init = file('database/init.sql');
  await query(init.slice(init.indexOf('CREATE TABLE IF NOT EXISTS reward_pools'), init.indexOf('CREATE TABLE IF NOT EXISTS npcs')));
  for (const name of ['federation_travel', 'federation_delivery', 'scene_rewards', 'scene_reward_total_cap']) {
    await query(file('database/migrations/add_' + name + '.sql'));
  }
  const appId = 'scn_12345678', userId = randomUUID();
  const home = { worldId: 'A', userId: randomUUID(), grant: randomUUID() };
  await query('INSERT INTO users VALUES ($1),($2)', [userId, home.userId]);
  await query('INSERT INTO scene_apps VALUES ($1,true)', [appId]);
  const poolId = (await first("INSERT INTO reward_pools(pool_name) VALUES ('test') RETURNING id")).id;
  await query(`INSERT INTO scene_reward_rules(app_id,rule_key,title,pool_id)
    VALUES($1,'first','通关',$2),($1,'second','通关',$2)`, [appId, poolId]);
  await query("INSERT INTO reward_codes(pool_id,code,reward_name) VALUES ($1,'scene-gift','场景奖励')", [poolId]);
  process.env.JWT_SECRET = randomUUID();
  let leased = 0;
  const pool = { connect: async () => {
    leased++;
    return { query, release() { leased--; } };
  } };
  const stub = (name, exports) => { require.cache[require.resolve(name)] = { loaded: true, exports }; };
  stub('../src/database/db', { query, pool });
  stub('../src/routes/federation', {});
  // 本测试不登录注册，避免启动登录限流的常驻清理任务。
  const unused = () => () => assert.fail('unexpected login');
  stub('../src/middleware/loginRateLimiter', { loginRateLimiter: unused, registerRateLimiter: unused });
  const delivery = require('../src/services/homeDelivery');
  const sent = [];
  require('../src/services/federatedHome').requestHome = async (destination, action, payload) => {
    sent.push({ destination, action, leased });
    return delivery.handleHome(action, { userId: destination.userId, sourceWorldId: 'B', payload });
  };
  // A 原有一张券。新券在两端都有，只有原有券能区分读的是哪个背包。
  await delivery.handleHome('deliver', { userId: home.userId, sourceWorldId: 'C',
    payload: { deliveryId: randomUUID(), code: 'only-at-home', rewardName: '此前奖励' } });
  const { issueSceneToken } = require('../src/middleware/sceneAuth');
  const visitor = async info => {
    const fedSessionId = randomUUID();
    if (info) await query("INSERT INTO federation_home_sessions VALUES ($1,$2,$3,now()+interval '15 minutes')",
      [fedSessionId, userId, info]);
    return issueSceneToken({ appId, userId, fedSessionId, travelUntil: Math.floor(Date.now() / 1000) + 900 });
  };
  const visiting = await visitor(home), expired = await visitor(), denied = await visitor({ ...home, grant: null });
  const direct = issueSceneToken({ appId, userId, localProfile: true });
  const app = require('express')();
  app.use(require('express').json());
  app.use('/api/scene', require('../src/routes/scene'));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = 'http://127.0.0.1:' + server.address().port + '/api/scene/';
  const request = async (token, route, body, status = 200) => {
    const res = await fetch(base + route, { method: body ? 'POST' : 'GET', body: JSON.stringify(body),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      redirect: 'error', signal: AbortSignal.timeout(5000) });
    const data = await res.json();
    assert.equal(res.status, status, route + ' ' + (data.error || ''));
    assert.ok(!JSON.stringify(data).includes(home.grant));
    return data;
  };
  const pending = async ruleKey => {
    const result = await request(visiting, 'rewards/request', { ruleKey });
    assert.equal(result.pending, true);
    return 'rewards/' + result.claimId + '/claim';
  };
  await t.test('缺少授权或会话过期时不得扣券、写入当地或发往其他家园', async () => {
    const route = await pending('first');
    assert.equal((await request(expired, route, {}, 401)).code, 'SESSION_EXPIRED');
    assert.equal((await request(expired, 'inventory', undefined, 401)).code, 'SESSION_EXPIRED');
    assert.equal((await request(denied, route, { home, userId }, 403)).code, 'HOME_AUTH_REQUIRED');
    assert.equal((await first('SELECT status FROM scene_reward_claims')).status, 'pending');
    assert.equal((await first('SELECT is_claimed FROM reward_codes WHERE pool_id=$1', [poolId])).is_claimed, false);
    assert.equal((await query('SELECT 1 FROM player_inventory WHERE user_id=$1', [userId])).rowCount, 0);
    assert.equal((await query('SELECT 1 FROM federation_reward_outbox')).rowCount, 0);
    assert.equal(sent.length, 0);
  });
  await t.test('领取提交后马上送往 A，重复领取不重发，背包区分来访和直接登录', async () => {
    const route = await pending('second');
    const r = await request(visiting, route, { home: { worldId: 'F', userId }, code: 'ignored' });
    assert.equal(r.sentHome, true);
    assert.equal(r.item.code, 'scene-gift');
    assert.deepEqual(sent, [{ destination: home, action: 'deliver', leased: 0 }]);
    const row = await first('SELECT * FROM federation_reward_outbox WHERE delivery_id=$1', [r.inventoryId]);
    assert.ok(row.delivered_at);
    assert.equal(row.local_user_id, userId);
    assert.equal(row.home_user_id, home.userId);
    assert.equal(row.grant_box, null);
    const codes = async token => (await request(token, 'inventory')).items.map(item => item.code).sort();
    assert.deepEqual(await codes(visiting), ['only-at-home', 'scene-gift']);
    assert.deepEqual(await codes(direct), ['scene-gift']);
    await new Promise(resolve => setTimeout(resolve, 425)); // 领奖按钮限流 400ms
    assert.equal((await request(visiting, route, {})).deduped, true);
    assert.deepEqual(sent.slice(1), [{ destination: home, action: 'bag', leased: 0 }]);
  });
});

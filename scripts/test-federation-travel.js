'use strict';
// 多个真实 Express 实例，每个世界只使用一个本机 PostgreSQL 临时会话。
// 无需已有测试账号，绝不向现用信任站发送请求。
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');

// 两种协议都只访问回环端口。测试反代传递原始域名和协议，避免被当成本机特例。
function forwarded(worldUrl) {
  const url = new URL(worldUrl);
  return { 'X-Forwarded-Proto': url.protocol.slice(0, -1), 'X-Forwarded-Host': url.host };
}

async function runWorld() {
  const { worldId, protocol } = workerData;
  const file = name => readFileSync(path.resolve(__dirname, '..', name), 'utf8');
  const conf = require('dotenv').parse(file('.env'));
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(conf.DB_HOST));
  assert.equal(conf.DB_NAME, ({ '3010': 'genesis_aigame', '3002': 'virtual_world' })[conf.PORT]);
  const db = new (require('pg').Client)({ host: conf.DB_HOST, port: conf.DB_PORT, database: conf.DB_NAME,
    user: conf.DB_USER, password: conf.DB_PASSWORD });
  await db.connect();
  const query = (sql, args) => db.query(sql.replaceAll('CREATE TABLE IF NOT EXISTS', 'CREATE TEMP TABLE IF NOT EXISTS'), args);
  await query('SET search_path TO pg_temp,pg_catalog');
  for (const table of ['users','characters','character_appearance','reward_pools','reward_codes','player_inventory',
    'world_drops','monsters','trusted_worlds','token_usage','world_config','teleport_history','pet_profiles',
    'display_translations','portals','portal_logs','scene_apps']) {
    await query('CREATE TEMP TABLE ' + table + ' (LIKE public.' + table + ' INCLUDING DEFAULTS INCLUDING INDEXES)');
  }
  await query(file('database/migrations/add_federation_travel.sql'));
  // 本地拾取会写事件。序列也要在临时会话内新建，不能沿用正式表的 nextval。
  await query(file('database/migrations/add_world_events.sql').replace('CREATE SEQUENCE', 'CREATE TEMP SEQUENCE'));
  await query("INSERT INTO scene_apps(app_id,slug,name) VALUES('demo','demo','Visit')");
  const user = (await query("INSERT INTO users(username,email,password_hash) VALUES('pilot','pilot@example.test','TEST') RETURNING id")).rows[0];
  const code = (await query("WITH p AS (INSERT INTO reward_pools(pool_name) VALUES('Test') RETURNING id) INSERT INTO reward_codes(pool_id,code,reward_name) SELECT id,'CHECK-1','Gift' FROM p RETURNING id,pool_id")).rows[0];
  let dropId, monsterId;
  if (workerData.combat) {
    // 末站走真实击杀结算，不预先创建掉落。只替代 WS 在线位置和广播，临时怪物必掉一张券。
    const position = { x: -0.9, y: 1.5, z: 73.8, manualHeight: true };
    await query('CREATE TEMP TABLE world_rules (pve_enabled boolean, created_at timestamptz); INSERT INTO world_rules VALUES(true,now())');
    const actor = (await query("INSERT INTO characters(user_id,name) VALUES($1,'pilot') RETURNING id", [user.id])).rows[0];
    const players = new Map([[actor.id, { characterId: actor.id, position }]]);
    require.cache[require.resolve('../src/websocket/wsServer')] = {
      loaded: true, exports: { getPlayerPositions: () => players, broadcastToAll() {} }
    };
    monsterId = (await query('INSERT INTO monsters(spawn_position,health,max_health,defense,drop_rate,drop_pool_id,is_active) ' +
      'VALUES ($1,1,1,0,1,$2,true) RETURNING id', [position, code.pool_id])).rows[0].id;
  } else {
    dropId = (await query("INSERT INTO world_drops(code_id,expires_at) VALUES($1,now()+interval '5 minutes') RETURNING id", [code.id])).rows[0].id;
  }
  process.env.AUTO_CONNECT_CENTRAL = 'false';
  // 让旧版能力测试只受本次 /info 声明控制，隔离启动环境的站长白名单。
  delete process.env.FEDERATION_LEGACY_REWARD_ORIGINS;
  process.env.FEDERATION_ALLOW_PRIVATE = protocol ? '0' : '1';
  process.env.JWT_SECRET = randomUUID();
  process.env.ADMIN_JWT_SECRET = randomUUID();
  const dbModule = require.resolve('../src/database/db');
  require.cache[dbModule] = { loaded: true, exports: { query, pool: { query, connect: async () => ({ query, release() {} }) } } };
  const express = require('express');
  const app = express();
  const upstreams = new Map();
  const requests = [];
  if (protocol) {
    app.set('trust proxy', 'loopback');
    app.use((req, res, next) => {
      requests.push(req.protocol + '://' + req.hostname + req.path);
      next();
    });
  }
  require('axios').interceptors.request.use(config => {
    const url = new URL(config.url);
    const local = upstreams.get(url.origin);
    assert.ok(local, '只允许访问本次测试用的世界');
    config.url = local + url.pathname + url.search;
    config.proxy = false;
    config.maxRedirects = 0;
    if (protocol) Object.assign(config.headers, forwarded(url.origin));
    return config;
  });
  const federation = require('../src/routes/federation');
  const guard = require('../src/middleware/apiWriteGuard');
  app.use(express.json());
  let homeOffline = false;
  app.post(['/api/federation/home', '/api/federation/v2/home'], (req, res, next) =>
    homeOffline ? res.status(503).json({ success: false }) : next());
  let legacyMode = null;
  const hasModernStage = () => !legacyMode || legacyMode === 'v2' || legacyMode === 'partial';
  app.get('/api/federation/info', (req, res, next) => {
    if (!legacyMode) return next();
    res.json({ success: true, world: { worldId, worldUrl, publicKey: legacyMode === 'changed' ? 'changed' : keys.publicKey,
      ...(hasModernStage() && { travelVersion: 2 }),
      ...(legacyMode === 'partial' && { legacyRewardCode: true,
        homeRewards: { version: 1, immediate: true, localCopy: true, retry: 'true' } }),
      ...(legacyMode === 'reward' && { legacyRewardCode: true }) } });
  });
  app.post('/api/federation/v2/teleport/stage', (req, res, next) =>
    hasModernStage() ? next() : res.status(404).json({ error: 'Not found' }));
  app.use('/api/federation', federation.router);
  app.use('/api/scene', require('../src/routes/scene'));
  app.use('/api/inventory', guard.forMount('/api/inventory'), require('../src/routes/inventory'));
  if (workerData.combat) app.use('/api/monster', guard.forMount('/api/monster'), require('../src/routes/monster'));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const local = 'http://127.0.0.1:' + server.address().port;
  const worldUrl = protocol ? protocol + '://' + worldId.toLowerCase() + '.example.test' : local;
  const FederationSystem = require('../src/federationSystem');
  const keys = FederationSystem.generateKeyPair();
  await query("INSERT INTO world_config(key,value) VALUES('federation_config',$1)", [{ worldId, worldUrl, worldName: worldId, ...keys }]);
  const fed = await federation.initFederation();
  const token = jwt.sign({ userId: user.id, username: 'pilot' }, process.env.JWT_SECRET, { expiresIn: '1h' });
  parentPort.postMessage({ worldId, worldUrl, local, publicKey: keys.publicKey, userId: user.id, token, dropId, monsterId });
  parentPort.on('message', async msg => {
    if (msg === 'close') {
      server.closeAllConnections();
      server.close();
      await db.end();
      parentPort.postMessage(true);
    } else if (msg && Object.hasOwn(msg, 'legacyMode')) {
      legacyMode = msg.legacyMode;
      parentPort.postMessage(true);
    } else if (msg === 'old-proof') {
      parentPort.postMessage(await fed.generateTeleportToken({
        id: user.id, email: 'pilot@example.test', username: 'pilot', role: 'user'
      }, 'B', { inventoryInfo: { homeWorldToken: 'do-not-return' } }));
    } else if (msg?.legacyRelay) {
      // 模拟旧站 B 签往 C，只有从 A 收到的 homeWorld*，没有新版授权。
      const { homeWorldApiUrl, homeWorldUserId, homeWorldToken } = msg.legacyRelay;
      parentPort.postMessage(await fed.generateTeleportToken({
        id: user.id, email: msg.email || 'pilot@example.test', username: 'pilot', role: 'user'
      }, 'C', { inventoryInfo: { homeWorldApiUrl, homeWorldUserId, homeWorldToken } }));
    } else if (msg === 'expire-views') {
      const rows = await query("UPDATE federation_arrivals SET expires_at=NOW()-INTERVAL '1 second' WHERE code_hash LIKE 'legacy-view:%'");
      parentPort.postMessage(rows.rowCount);
    } else if (msg === 'count') {
      const rows = await query('SELECT COUNT(*)::integer AS n FROM player_inventory');
      parentPort.postMessage(rows.rows[0].n);
    } else if (msg === 'requests') {
      parentPort.postMessage(requests);
    } else if (msg && Object.hasOwn(msg, 'homeOffline')) {
      homeOffline = msg.homeOffline;
      parentPort.postMessage(true);
    } else if (msg === 'retry') {
      await query('UPDATE federation_reward_outbox SET next_attempt_at=now() WHERE delivery_id=$1 AND delivered_at IS NULL', [dropId]);
      await require('../src/services/homeDelivery').retryPending();
      parentPort.postMessage(true);
    } else if (msg === 'deliveries') {
      const result = await query('SELECT delivery_id,home_world_id,home_user_id,attempts,inventory_id FROM federation_reward_outbox');
      parentPort.postMessage(result.rows);
    } else if (msg === 'receipts') {
      const result = await query('SELECT source_world_id,delivery_id,user_id,inventory_id FROM federation_reward_receipts ORDER BY source_world_id');
      parentPort.postMessage(result.rows);
    } else if (msg === 'redeliver') {
      // 用同一掉落号再次发起真实投递，覆盖家园已入包、外站丢失回执的情形。
      const session = await query('SELECT home FROM federation_home_sessions WHERE user_id=$1', [user.id]);
      const ack = await require('../src/services/federatedHome').requestHome(session.rows[0].home, 'deliver', {
        deliveryId: dropId, code: 'CHECK-1', rewardName: 'Gift'
      });
      parentPort.postMessage(ack.inventoryId);
    } else if (msg === 'expire') {
      // 只推进该临时世界的应用时钟。短会话必须在 30 分钟后失效。
      const clock = Date.now;
      Date.now = () => clock() + 31 * 60 * 1000;
      parentPort.postMessage(true);
    } else {
      for (const peer of msg) {
        upstreams.set(peer.worldUrl, peer.local);
        const scheme = new URL(peer.worldUrl).protocol.slice(0, -1);
        if (peer.worldId !== worldId) fed.trustWorld(peer.worldId, peer.worldId, peer.worldUrl, peer.publicKey,
          { [scheme]: peer.worldUrl, policy: scheme, ...peer.entrypoints });
      }
      parentPort.postMessage(true);
    }
  });
}

if (!isMainThread) {
  runWorld().catch(e => { throw e; });
} else {
  const { test } = require('node:test');
  test('落地地址跟随握手，凭据仍受安全通道限制，身份异常停止传送', () => {
    const { playerEntry, selectEntry } = require('../src/services/worldEntry');
    const world = { worldId: 'B', worldUrl: 'http://b.test',
      entrypoints: { http: 'http://b.test', https: 'https://b.test', policy: 'http' } };
    const fed = { worldStatus: new Map() };
    const pick = protocol => playerEntry({ protocol, hostname: 'a.test' }, fed, world);
    assert.equal(pick('http').targetUrl, 'http://b.test');
    assert.equal(pick('http').guestOnly, true);
    assert.deepEqual(pick('https'), { targetUrl: 'http://b.test', reason: 'handshake-http', guestOnly: true });
    assert.equal(selectEntry(fed, world, 'https', true).targetUrl, 'https://b.test');
    world.entrypoints.policy = 'https';
    assert.deepEqual(pick('http'), { targetUrl: 'https://b.test', reason: 'handshake-https', guestOnly: true });
    assert.equal(pick('https').guestOnly, false);
    world.entrypoints.policy = 'auto';
    assert.equal(pick('https').reason, 'saved-http');
    world.worldUrl = 'https://b.test';
    assert.deepEqual(pick('http'), { targetUrl: 'https://b.test', reason: 'saved-https', guestOnly: true });
    fed.worldStatus.set('B', { protocols: { http: { status: 'online' }, https: { status: 'offline' } } });
    assert.throws(() => pick('http'), { code: 'HTTPS_REQUIRED' });
    fed.worldStatus.clear();
    world.worldUrl = 'http://b.test';
    world.entrypoints.http = null;
    assert.deepEqual(pick('http'), { targetUrl: 'https://b.test', reason: 'https-only', guestOnly: true });
    world.entrypoints = { http: 'http://b.test' };
    assert.deepEqual(pick('https'), { targetUrl: 'http://b.test', reason: 'saved-http', guestOnly: true });
    assert.throws(() => selectEntry(fed, world, 'http', true), { code: 'HTTPS_REQUIRED' });
    fed.worldStatus.set('B', { status: 'offline' });
    assert.throws(() => pick('https'), { code: 'WORLD_UNAVAILABLE' });
    fed.worldStatus.set('B', { identityChanged: true });
    assert.throws(() => pick('http'), { code: 'IDENTITY_CHANGED' });
  });

  async function startWorlds(t, protocols = {}, combatWorld) {
    const workers = [];
    const rpc = async (w, msg) => {
      const result = once(w, 'message');
      w.postMessage(msg);
      return (await result)[0];
    };
    t.after(async () => {
      for (const w of workers) {
        if (w.threadId >= 0) await Promise.race([rpc(w, 'close'), new Promise(r => setTimeout(r, 800).unref())]).catch(() => {});
        await w.terminate();
      }
    });
    const names = Object.keys(protocols).length ? Object.keys(protocols) : ['A','B','C'];
    const worlds = await Promise.all(names.map(async name => {
      const w = new Worker(__filename, { workerData: { worldId: name, protocol: protocols[name], combat: name === combatWorld } });
      workers.push(w);
      return (await once(w, 'message'))[0];
    }));
    for (const w of workers) await rpc(w, worlds.map(({ worldId, worldUrl, local, publicKey }) => ({ worldId, worldUrl, local, publicKey })));
    async function call(world, path, auth, body, status = 200, origin) {
      const response = await fetch(world.local + '/api/' + path, {
        method: body ? 'POST' : 'GET', redirect: 'error',
        headers: { 'Content-Type': 'application/json', ...forwarded(world.worldUrl), ...(origin && { Origin: origin }),
          ...(auth && { Authorization: 'Bearer ' + auth }) },
        body: body && JSON.stringify(body), signal: AbortSignal.timeout(12000)
      });
      const data = await response.json();
      assert.equal(response.status, status, path + ' ' + (data.error || response.status));
      if (auth && jwt.decode(auth)?.travelUntil) {
        assert.equal(response.headers.get('X-Renewed-Token'), null, path + ' 临时会话不可滑动续期');
      }
      return data;
    }
    return { workers, worlds, call, rpc };
  }

  test('奖励能力按已验证的 /info 展示，缺少完整声明可正常传送，不能被伪造字段降级', { timeout: 45000 }, async t => {
    const { workers, worlds: [a,b,c], call, rpc } = await startWorlds(t, { A:'https', B:'https', C:'http' });
    const info = await call(b, 'federation/info');
    assert.equal(info.world.travelVersion, 2);
    assert.deepEqual(info.world.homeRewards, { version: 1, immediate: true, localCopy: true, retry: true });
    const entry = (target, query = '') => call(a, 'federation/entry?worldId=' + target.worldId + query);
    assert.equal((await entry(b)).homeRewardMode, 'unknown');
    const modern = await entry(b, '&account=1&homeRewardMode=legacy-monster&legacyRewardCode=true');
    assert.equal(modern.homeRewardMode, 'server');
    assert.equal(modern.legacyAccount, false);
    assert.equal(modern.legacyDirect, false);
    // 缓存温热时，不查询账号能力的请求仍不推断奖励去向。
    assert.equal((await entry(b, '&account=0&homeRewardMode=server')).homeRewardMode, 'unknown');
    assert.equal((await entry(b, '&account=1&secure=1')).homeRewardMode, 'unknown');

    await rpc(workers[2], { legacyMode: 'v2' });
    const early = await entry(c, '&account=1&homeRewardMode=server&legacyRewardCode=true');
    assert.equal(early.homeRewardMode, 'unknown');
    assert.equal(early.legacyAccount, false);
    assert.equal(early.legacyDirect, false);
    const generate = 'federation/teleport/generate';
    const body = { targetWorldId: c.worldId, travelVersion: 2 };
    // 旧版直发参数不能将有 travelVersion 的站点降级，即使对方同时自报旧能力。
    for (const mode of ['v2', 'partial']) {
      await rpc(workers[2], { legacyMode: mode });
      const rejected = await call(a, generate, a.token, {
        ...body, allowLegacyAccount: true, allowLegacyDirect: true, allowLegacyInventoryView: true,
        legacyRewardCode: true, homeRewardMode: 'legacy-monster'
      }, 409, a.worldUrl);
      assert.equal(rejected.code, 'PEER_CHANGED');
      assert.equal(rejected.teleportToken, undefined);
      const fresh = await entry(c, '&account=1');
      assert.equal(fresh.homeRewardMode, 'unknown');
      assert.equal(fresh.legacyAccount, false);
      assert.equal(fresh.legacyDirect, false);
      const trip = await call(a, generate, a.token, body);
      assert.match(trip.teleportToken, /^ft2_[A-Za-z0-9_-]{43}$/);
      const arrival = await call(c, 'federation/teleport/receive', null, { teleportToken: trip.teleportToken });
      assert.equal(arrival.inventoryInfo.homeWorldId, a.worldId);
      assert.equal(arrival.inventoryInfo.legacyAccount, undefined);
    }
  });

  test('旧 HTTP 世界经两次核对和确认后只收到短期账号签名和模型，不带家园授权', { timeout: 45000 }, async t => {
    const { workers, worlds: [a,b,c], call, rpc } = await startWorlds(t, { A:'https', B:'http', C:'http' });
    const generate = 'federation/teleport/generate';
    const templateRef = { templateId: randomUUID(), sourceWorldUrl: a.worldUrl };
    const body = { targetWorldId: b.worldId, travelVersion: 2, allowLegacyAccount: true, context: {
      characterConfig: { templateRef, glbUrl: a.worldUrl + '/hero.glb', private: 'never-send' },
      customData: { secret: 'never-send' }, inventoryInfo: { grant: 'never-send' }, inventory: ['never-send']
    } };
    await rpc(workers[1], { legacyMode: 'old' });
    const entry = await call(a, 'federation/entry?worldId=B&account=1');
    assert.equal(entry.legacyAccount, true);
    assert.equal(entry.homeRewardMode, 'legacy-local');
    assert.equal(entry.legacyDirect, false);
    assert.equal(entry.teleportToken, undefined);
    const refused = await call(a, generate, a.token, { ...body, allowLegacyAccount: false });
    assert.equal(refused.teleportToken, undefined);
    const trip = await call(a, generate, a.token, body);
    assert.equal(trip.targetUrl, b.worldUrl);
    assert.equal(trip.guestOnly, false);
    assert.equal(trip.legacyAccount, true);
    assert.equal(trip.inventorySync, false);
    const verify = ticket => jwt.verify(ticket, a.publicKey, { algorithms: ['RS256'], issuer: 'A', audience: 'B' });
    const proof = verify(trip.teleportToken);
    assert.equal(proof.scope, 'legacy-player');
    assert.equal(proof.email, 'pilot@example.test');
    assert.equal(proof.exp - proof.iat, 45);
    assert.equal(proof.context.inventoryInfo, null);
    assert.deepEqual(proof.context.characterConfig.templateRef, templateRef);
    assert.doesNotMatch(JSON.stringify(proof), /never-send|realname|bio|avatar|homeWorldToken|"grant"/);
    const session = await call(a, 'scene/auth/exchange', a.token, { appId: 'demo' });
    const scene = await call(a, 'scene/teleport/prepare', session.token, {
      worldId: 'B', travelVersion: 2, allowLegacyAccount: true, data: { secret: 'never-send' },
      characterConfig: body.context.characterConfig
    });
    assert.equal(scene.url, b.worldUrl + '/');
    assert.deepEqual(verify(scene.teleportToken).context.characterConfig.templateRef, templateRef);
    assert.doesNotMatch(JSON.stringify(verify(scene.teleportToken)), /never-send/);
    await rpc(workers[1], { legacyMode: 'changed' });
    assert.equal((await call(a, generate, a.token, body, 409)).code, 'IDENTITY_CHANGED');
    await rpc(workers[1], { legacyMode: null });
    assert.equal((await call(a, generate, a.token, body, 409)).code, 'PEER_CHANGED');
    assert.equal((await call(a, 'federation/entry?worldId=B&account=1')).legacyAccount, false);

    const inbound = { teleportToken: await rpc(workers[2], 'old-proof') };
    const receive = 'federation/teleport/receive';
    await call(b, receive, null, inbound, 401);
    await rpc(workers[2], { legacyMode: 'old' });
    const arrived = await call(b, receive, null, inbound);
    const sessionData = jwt.decode(arrived.token);
    assert.equal(sessionData.exp, sessionData.travelUntil);
    assert.ok(sessionData.exp - sessionData.iat <= 1800);
    assert.equal(arrived.user.id, b.userId);
    assert.equal(arrived.inventoryInfo.legacyAccount, true);
    assert.equal(arrived.inventoryInfo.homeWorldId, c.worldId);
    assert.doesNotMatch(JSON.stringify(arrived), /do-not-return|homeWorldToken/);
    // 旧入站会话没有家园签发的授权，不能把奖励误落到同邮箱的本站用户。
    const denied = await call(b, 'inventory/drops/' + b.dropId + '/pick', arrived.token, {}, 403);
    assert.equal(denied.code, 'HOME_AUTH_REQUIRED');
    assert.equal(await rpc(workers[1], 'count'), 0);
    assert.deepEqual(await rpc(workers[1], 'deliveries'), []);
    assert.ok((await call(b, 'inventory/drops', b.token)).drops.some(d => d.id === b.dropId));
    await call(b, receive, null, inbound, 401);
  });

  test('A → 旧 B → 新 C 只接力家园清单和投递，回 A 仍须核实原登录', { timeout: 45000 }, async t => {
    const { workers, worlds: [a,b,c], call, rpc } = await startWorlds(t, { A:'https', B:'http', C:'http' });
    const generate = 'federation/teleport/generate';
    const receive = 'federation/teleport/receive';
    const bag = (w, token) => call(w, 'inventory/bag/' + w.userId, token);
    const depart = (source, token) => call(source, generate, token, {
      targetWorldId: b.worldId, travelVersion: 2, allowLegacyAccount: true,
      allowLegacyDirect: true, allowLegacyInventoryView: true
    }, 200, source.worldUrl);
    const infoOf = (source, trip) => jwt.verify(trip.teleportToken, source.publicKey, {
      algorithms: ['RS256'], issuer: source.worldId, audience: b.worldId
    }).context.inventoryInfo;
    const live = (source, trip) => {
      assert.equal(trip.legacyDirect, true);
      const info = infoOf(source, trip);
      assert.equal(info.homeWorldApiUrl, a.worldUrl + '/api/federation/legacy-home');
      assert.equal(info.homeWorldUserId, a.userId);
      assert.match(info.homeWorldToken, /^fbl1_[A-Za-z0-9_-]{43}$/);
      assert.equal(info.grant, undefined);
      return info;
    };
    await rpc(workers[1], { legacyMode: 'old' });
    const readOnly = await depart(a, a.token);
    assert.equal(readOnly.legacyDirect, false);
    assert.equal(infoOf(a, readOnly).homeWorldToken, undefined);
    assert.match(infoOf(a, readOnly).token, /^fbv1_/);

    await rpc(workers[1], { legacyMode: 'reward' });
    await call(a, 'inventory/drops/' + a.dropId + '/pick', a.token, {});
    const info = live(a, await depart(a, a.token));
    const entry = await call(a, 'federation/entry?account=1&worldId=B');
    assert.equal(entry.legacyDirect, true);
    assert.equal(entry.homeRewardMode, 'legacy-monster');
    const voucher = { sourceWorldUrl: b.worldUrl, homeUserId: a.userId, rewardName: 'Legacy gift', code: 'LEGACY-GIFT' };
    const oldPickup = () => call(a, 'federation/legacy-home/api/inventory/remote-add', info.homeWorldToken, voucher, 200, b.worldUrl);
    assert.equal((await oldPickup()).inserted, true);
    assert.equal((await oldPickup()).inserted, false);
    assert.deepEqual((await bag(a, a.token)).items.map(i => i.code).sort(), ['CHECK-1', 'LEGACY-GIFT']);

    const relay = async email => {
      const teleportToken = await rpc(workers[1], { legacyRelay: info, email });
      const proof = jwt.verify(teleportToken, b.publicKey, { algorithms: ['RS256'], issuer: 'B', audience: 'C' });
      assert.deepEqual(Object.keys(proof.context.inventoryInfo).sort(), ['homeWorldApiUrl', 'homeWorldToken', 'homeWorldUserId']);
      const arrived = await call(c, receive, null, { teleportToken });
      await call(c, receive, null, { teleportToken }, 401);
      assert.doesNotMatch(JSON.stringify(arrived), /fbl1_|homeWorldToken|"grant"/);
      return arrived;
    };
    // B 的签名和有效短期授权仍须对应原账号。不匹配可传送角色，但没有领取权限。
    const mismatch = await relay('different@example.test');
    assert.equal(mismatch.inventoryInfo.legacyAccount, true);
    assert.equal(mismatch.inventoryInfo.homeWorldId, 'B');
    const pick = 'inventory/drops/' + c.dropId + '/pick';
    await call(c, pick, mismatch.token, {}, 403);
    assert.equal(await rpc(workers[2], 'count'), 0);

    const atC = await relay();
    assert.equal(atC.user.id, c.userId);
    assert.equal(atC.inventoryInfo.homeWorldId, 'A');
    assert.equal(atC.inventoryInfo.homeWorldUserId, a.userId);
    const session = jwt.decode(atC.token);
    assert.equal(session.travelUntil, session.exp);
    assert.ok(session.travelUntil > session.iat && session.travelUntil <= session.iat + 1800);
    const redacted = async names => {
      const { items } = await bag(c, atC.token);
      assert.deepEqual(items.map(i => i.reward_name).sort(), names);
      for (const item of items) assert.deepEqual(Object.keys(item).sort(), ['acquired_at','is_used','reward_name']);
    };
    await redacted(['Gift','Legacy gift']);
    const item = await call(c, pick, atC.token, {});
    assert.equal(item.pending, false);
    assert.equal((await call(c, pick, atC.token, {})).item.id, item.item.id);
    await redacted(['Gift','Gift','Legacy gift']);
    const inHome = (await bag(a, a.token)).items;
    assert.equal(inHome.length, 3);
    assert.ok(inHome.some(i => i.id === item.item.id && i.code === 'CHECK-1'));
    assert.deepEqual((await bag(c, c.token)).items.map(i => i.code), ['CHECK-1']);
    assert.deepEqual(await Promise.all(workers.map(w => rpc(w, 'count'))), [2, 0, 1]);
    const trip = await call(c, generate, atC.token, { targetWorldId: 'A', travelVersion: 2 });
    const back = await call(a, receive, null, { teleportToken: trip.teleportToken });
    assert.equal(back.returnedHome, true);
    assert.equal(back.inventoryInfo.legacyAccount, true);
    assert.equal(back.user.id, a.userId);
    assert.doesNotMatch(JSON.stringify(back), /fbl1_|homeWorldToken|"grant"/);
    await call(a, 'inventory/bag/' + a.userId, back.token, null, 403);
    assert.deepEqual((await bag(a, a.token)).items, inHome);

    // 反向组合：A 通过新版授权先到 C，C 再去旧站 B 仍由 A 签发原账号的凭据。
    const toC = await call(a, generate, a.token, { targetWorldId: 'C', travelVersion: 2 });
    const modern = await call(c, receive, null, { teleportToken: toC.teleportToken });
    const onward = live(c, await depart(c, modern.token));
    const list = await call(a, 'federation/legacy-home/api/inventory/bag/' + a.userId, onward.homeWorldToken, null, 200, b.worldUrl);
    assert.equal(list.items.length, 3);
    assert.doesNotMatch(JSON.stringify(list), /CHECK-1|LEGACY-GIFT/);
  });

  test('旧世界只读清单限授权用户和站点，过期后拒绝访问，不暴露兑换码或家园登录', { timeout: 45000 }, async t => {
    const { workers, worlds: [home,peer,other], call, rpc } = await startWorlds(t, { A:'https', B:'http', C:'http' });
    const normal = 'inventory/bag/' + home.userId;
    const view = 'federation/legacy-view/api/' + normal;
    await call(home, 'inventory/drops/' + home.dropId + '/pick', home.token, {});
    const before = await call(home, normal, home.token);
    assert.equal(before.items[0].code, 'CHECK-1');
    await rpc(workers[1], { legacyMode: 'old' });
    const entry = await call(home, 'federation/entry?account=1&worldId=B');
    assert.equal(entry.legacyViewOrigin, home.worldUrl);
    const generate = (origin, consent) => call(home, 'federation/teleport/generate', home.token,
      { targetWorldId: 'B', travelVersion: 2, allowLegacyAccount: true, allowLegacyInventoryView: consent },
      200, origin);
    assert.equal((await generate(other.worldUrl, true)).legacyInventoryView, false);
    assert.equal((await generate(home.worldUrl, false)).legacyInventoryView, false);
    const trip = await generate(home.worldUrl, true);
    assert.equal(trip.legacyInventoryView, true);
    const info = jwt.decode(trip.teleportToken).context.inventoryInfo;
    assert.deepEqual(Object.keys(info).sort(), ['apiBaseUrl', 'token', 'userId']);
    assert.equal(info.apiBaseUrl, home.worldUrl + '/api/federation/legacy-view');
    assert.equal(info.userId, home.userId);
    assert.match(info.token, /^fbv1_[A-Za-z0-9_-]{43}$/);
    const { items } = await call(home, view, info.token, null, 200, peer.worldUrl);
    assert.equal(items.length, 1);
    assert.equal(items[0].reward_name, 'Gift');
    assert.equal(items[0].is_used, false);
    assert.deepEqual(Object.keys(items[0]).sort(), ['acquired_at','is_used','reward_desc','reward_name']);
    assert.doesNotMatch(JSON.stringify(items), /CHECK-1/);
    await call(home, normal, info.token, null, 403, peer.worldUrl);
    await call(home, view, info.token, null, 403, other.worldUrl);
    await call(home, view.replace(home.userId, other.userId), info.token, null, 403, peer.worldUrl);
    await call(home, view, home.token, null, 403, peer.worldUrl);
    assert.equal(await rpc(workers[0], 'expire-views'), 1);
    await call(home, view, info.token, null, 403, peer.worldUrl);
    assert.deepEqual(await call(home, normal, home.token), before);
  });

  test('双入口家园从 HTTP 出发到旧站，清单仍限定 HTTPS、指定站点和当前账号', { timeout: 45000 }, async t => {
    const { workers, worlds: [home, peer, other], call, rpc } = await startWorlds(t, { A:'https', B:'http', C:'http' });
    const plain = { ...home, worldUrl: home.worldUrl.replace('https:', 'http:') };
    await rpc(workers[1], { legacyMode: 'old' });
    const entry = await call(plain, 'federation/entry?account=1&worldId=B');
    assert.equal(entry.legacyAccount, true);
    assert.equal(entry.targetUrl, peer.worldUrl);
    assert.equal(entry.legacyViewOrigin, plain.worldUrl);
    const body = { targetWorldId: 'B', travelVersion: 2, allowLegacyAccount: true, allowLegacyInventoryView: true };
    const start = (origin, data = body) => call(plain, 'federation/teleport/generate', home.token, data, 200, origin);
    for (const origin of [undefined, 'null', other.worldUrl, home.worldUrl, plain.worldUrl + ':8080']) {
      const rejected = await start(origin);
      assert.equal(rejected.legacyInventoryView, false);
      assert.equal(jwt.decode(rejected.teleportToken).context.inventoryInfo, null);
    }
    assert.equal((await start(plain.worldUrl, { ...body, allowLegacyInventoryView: false })).legacyInventoryView, false);
    await call(home, 'inventory/drops/' + home.dropId + '/pick', home.token, {});
    const trip = await start(plain.worldUrl);
    assert.equal(trip.legacyInventoryView, true);
    const info = jwt.verify(trip.teleportToken, home.publicKey, { algorithms: ['RS256'], issuer:'A', audience:'B' }).context.inventoryInfo;
    assert.deepEqual(Object.keys(info).sort(), ['apiBaseUrl','token','userId']);
    assert.equal(info.apiBaseUrl, home.worldUrl + '/api/federation/legacy-view');
    assert.equal(info.userId, home.userId);
    assert.match(info.token, /^fbv1_[A-Za-z0-9_-]{43}$/);
    const view = 'federation/legacy-view/api/inventory/bag/' + home.userId;
    await call(plain, view, info.token, null, 403, peer.worldUrl);
    await call(home, view, info.token, null, 403, other.worldUrl);
    await call(home, view.replace(home.userId, peer.userId), info.token, null, 403, peer.worldUrl);
    const result = await call(home, view, info.token, null, 200, peer.worldUrl);
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].reward_name, 'Gift');
    assert.doesNotMatch(JSON.stringify(result), /CHECK-1|platform_url/);
    assert.equal(await rpc(workers[0], 'expire-views'), 1);
    await call(home, view, info.token, null, 403, peer.worldUrl);
  });

  for (const protocols of [
    { A: 'http', B: 'http', C: 'http' },
    { A: 'https', B: 'http', C: 'https' }
  ]) {
    const sequence = Object.values(protocols).join(' → ');
    test(sequence + ' 连续拾取两张同码券，无需回程，家园即时入账，发奖世界各留一份', { timeout: 45000 }, async t => {
      const { workers, worlds: [a,b,c], call, rpc } = await startWorlds(t, protocols);
      const bag = async (world, token) => (await call(world, 'inventory/bag/' + world.userId, token)).items;
      const jump = async (from, to, token) => {
        const trip = await call(from, 'federation/teleport/generate', token, { targetWorldId: to.worldId, travelVersion: 2 });
        assert.equal(trip.targetUrl, to.worldUrl);
        assert.match(trip.teleportToken, /^ft2_[A-Za-z0-9_-]{43}$/);
        const visit = await call(to, 'federation/teleport/receive', null, { teleportToken: trip.teleportToken });
        assert.equal(visit.inventoryInfo.homeWorldId, a.worldId);
        assert.equal(visit.inventoryInfo.homeWorldUserId, a.userId);
        return visit.token;
      };
      const pick = async (world, token) => {
        const path = 'inventory/drops/' + world.dropId + '/pick';
        const result = await call(world, path, token, {});
        assert.equal(result.pending, false);
        assert.ok(result.item.id);
        assert.equal(result.item.code, undefined);
        assert.equal((await call(world, path, token, {})).item.id, result.item.id);
        return result.item.id;
      };
      const assertBag = async (world, token, ids) => {
        const items = await bag(world, token);
        assert.deepEqual(items.map(x => x.id).sort(), [...ids].sort());
        assert.ok(items.every(x => x.code === 'CHECK-1' && !x.is_used));
      };
      const atB = await jump(a, b, a.token);
      const fromB = await pick(b, atB);
      await assertBag(a, a.token, [fromB]);
      assert.equal(await rpc(workers[0], 'count'), 1);
      const atC = await jump(b, c, atB);
      await assertBag(c, atC, [fromB]);
      const fromC = await pick(c, atC);
      assert.notEqual(fromB, fromC);
      const ids = [fromB, fromC];
      // A 从未接收回程，两个来访窗口都读 A 的同一批物品。
      assert.ok(!(await rpc(workers[0], 'requests')).includes(a.worldUrl + '/api/federation/teleport/receive'));
      await assertBag(a, a.token, ids);
      await assertBag(b, atB, ids);
      await assertBag(c, atC, ids);
      const receipts = [];
      for (const [idx, world, inventoryId] of [[1,b,fromB], [2,c,fromC]]) {
        // 当地独立登录只看本站留存。发奖后重投原号也不能多出第二份。
        const [local, ...rest] = await bag(world, world.token);
        assert.equal(rest.length, 0);
        assert.equal(local.code, 'CHECK-1');
        assert.ok(local.id && !ids.includes(local.id));
        assert.equal(await rpc(workers[idx], 'redeliver'), inventoryId);
        assert.deepEqual(await rpc(workers[idx], 'deliveries'), [{
          delivery_id: world.dropId, home_world_id: 'A', home_user_id: a.userId, attempts: 1, inventory_id: inventoryId
        }]);
        receipts.push({ source_world_id: world.worldId, delivery_id: world.dropId, user_id: a.userId, inventory_id: inventoryId });
      }
      assert.deepEqual(await rpc(workers[0], 'receipts'), receipts);
      assert.deepEqual(await Promise.all(workers.map(w => rpc(w, 'count'))), [2, 1, 1]);
    });
  }

  test('新版 A→B→C→D→E→F 连跳，末站击杀后家园与 F 各一份，中转世界零库存', { timeout: 60000 }, async t => {
    const { worlds, workers, call, rpc } = await startWorlds(t, {
      A:'https', B:'http', C:'https', D:'http', E:'https', F:'http'
    }, 'F');
    const a = worlds[0], f = worlds.at(-1);
    const tokens = [a.token];
    let arrival, deadline;
    for (let i = 1; i < worlds.length; i++) {
      const from = worlds[i - 1], to = worlds[i];
      const trip = await call(from, 'federation/teleport/generate', tokens[i - 1], { targetWorldId: to.worldId, travelVersion: 2 });
      assert.equal(trip.targetUrl, to.worldUrl);
      deadline ??= trip.travelUntil;
      assert.ok(deadline && trip.travelUntil === deadline);
      arrival = await call(to, 'federation/teleport/receive', null, { teleportToken: trip.teleportToken });
      assert.equal(arrival.inventoryInfo.homeWorldId, a.worldId);
      assert.equal(arrival.inventoryInfo.homeWorldUserId, a.userId);
      tokens.push(arrival.token);
    }
    const hit = await call(f, 'monster/' + f.monsterId + '/take-damage', arrival.token, {
      characterId: arrival.user.characterId, damage: 1
    });
    assert.equal(hit.isDead, true);
    assert.ok(hit.drop?.dropId);
    const path = 'inventory/drops/' + hit.drop.dropId + '/pick';
    const result = await call(f, path, arrival.token, {});
    assert.equal(result.pending, false);
    assert.equal((await call(f, path, arrival.token, {})).item.id, result.item.id);
    assert.deepEqual(await Promise.all(workers.map(w => rpc(w, 'count'))), [1,0,0,0,0,1]);
    assert.deepEqual(await rpc(workers[0], 'receipts'), [{
      source_world_id: 'F', delivery_id: hit.drop.dropId, user_id: a.userId, inventory_id: result.item.id
    }]);
    assert.ok(!(await rpc(workers[0], 'requests')).includes(a.worldUrl + '/api/federation/teleport/receive'));
    for (const [idx, world] of worlds.entries()) {
      const bag = async token => (await call(world, 'inventory/bag/' + world.userId, token)).items;
      assert.deepEqual((await bag(tokens[idx])).map(item => item.id), [result.item.id]);
      const local = await bag(world.token);
      assert.deepEqual(local.map(item => item.code), world === a || world === f ? ['CHECK-1'] : []);
      if (world === f) assert.notEqual(local[0].id, result.item.id);
    }
  });

  test('HTTP 家园投递端离线，B 本地留存并排队，恢复后不用回程即可自动补发', { timeout: 45000 }, async t => {
    const { workers, worlds: [a,b], call, rpc } = await startWorlds(t, { A:'http', B:'http', C:'http' });
    const trip = await call(a, 'federation/teleport/generate', a.token, { targetWorldId: 'B', travelVersion: 2 });
    const atB = await call(b, 'federation/teleport/receive', null, { teleportToken: trip.teleportToken });
    const bag = (world, token) => call(world, 'inventory/bag/' + world.userId, token);
    const pick = (status) => call(b, 'inventory/drops/' + b.dropId + '/pick', atB.token, {}, status);
    await rpc(workers[0], { homeOffline: true });
    assert.equal((await pick(202)).pending, true);
    assert.equal((await pick(202)).pending, true);
    const attempted = (await rpc(workers[0], 'requests')).filter(url => url.endsWith('/home'));
    assert.deepEqual(attempted, [a.worldUrl + '/api/federation/v2/home']);
    assert.deepEqual((await bag(a, a.token)).items, []);
    const local = (await bag(b, b.token)).items;
    assert.deepEqual(local.map(x => x.code), ['CHECK-1']);
    const queued = { delivery_id: b.dropId, home_world_id: 'A', home_user_id: a.userId, attempts: 1, inventory_id: null };
    assert.deepEqual(await rpc(workers[1], 'deliveries'), [queued]);
    await rpc(workers[0], { homeOffline: false });
    assert.equal((await bag(b, atB.token)).pendingCount, 1);
    await rpc(workers[1], 'retry');
    await rpc(workers[1], 'retry');
    const saved = await pick(200);
    assert.equal(saved.pending, false);
    assert.ok(saved.item.id && saved.item.id !== local[0].id);
    assert.deepEqual(await rpc(workers[1], 'deliveries'), [{ ...queued, attempts: 2, inventory_id: saved.item.id }]);
    assert.deepEqual((await bag(a, a.token)).items.map(x => x.id), [saved.item.id]);
    const synced = await bag(b, atB.token);
    assert.equal(synced.pendingCount, 0);
    assert.deepEqual(synced.items.map(x => x.id), [saved.item.id]);
    assert.deepEqual((await bag(b, b.token)).items, local);
  });

  test('三个独立世界登录、掉落、家园查询、多跳与回程', { timeout: 45000 }, async t => {
    const { workers, worlds: [a,b,c], call, rpc } = await startWorlds(t);
    const jump = async (source, target, token) => {
      const r = await call(source, 'federation/teleport/generate', token, {
        targetWorldId: target.worldId, context: { inventoryInfo: { homeWorldToken: 'must-ignore' } }
      });
      assert.equal(r.targetUrl, target.worldUrl);
      assert.match(r.teleportToken, /^ft1_[A-Za-z0-9_-]{43}$/);
      const input = { teleportToken: r.teleportToken };
      const arrival = await call(target, 'federation/teleport/receive', null, input);
      await call(target, 'federation/teleport/receive', null, input, 401);
      assert.equal(arrival.user.id, target.userId);
      assert.doesNotMatch(JSON.stringify(arrival), /must-ignore|homeWorldToken|"grant"/);
      assert.equal(jwt.decode(arrival.token).fedHome, undefined);
      return arrival;
    };
    const atB = await jump(a,b,a.token);
    assert.equal(atB.inventoryInfo.homeWorldId, 'A');
    const pick = 'inventory/drops/' + b.dropId + '/pick';
    const first = await call(b, pick, atB.token, {});
    assert.equal(first.pending, false);
    assert.equal((await call(b, pick, atB.token, {})).item.id, first.item.id);
    const bag = async (w, token) => (await call(w,'inventory/bag/' + w.userId, token)).items;
    assert.equal((await bag(b, atB.token))[0].code, 'CHECK-1');
    assert.equal(await rpc(workers[1], 'count'), 1);
    assert.equal(await rpc(workers[0], 'count'), 1);
    const atC = await jump(b,c,atB.token);
    assert.equal(atC.inventoryInfo.homeWorldId, 'A');
    assert.equal((await bag(c, atC.token))[0].code, 'CHECK-1');
    const back = await jump(c,a,atC.token);
    assert.equal(back.inventoryInfo, null);
    assert.equal((await bag(a, back.token)).length, 1);

    // 同源主会话换场景，再从作品传送。场景与主世界令牌不能相互替代。
    const ex = await call(b,'scene/auth/exchange',atB.token,{ appId:'demo' });
    await call(b,'inventory/bag/' + b.userId,ex.token,null,403);
    const trip = await call(b,'scene/teleport/prepare',ex.token, { worldUrl:c.worldUrl, data:{ step:2 } });
    const to = new URL(trip.url);
    assert.equal(to.searchParams.has('token'), false);
    assert.equal(to.hash, '#token=' + trip.teleportToken);
    const inScene = await call(c,'scene/teleport/receive',null,{ appId:'demo', teleportToken:trip.teleportToken });
    assert.equal(inScene.arrival.data.step, 2);
    assert.equal(inScene.inventoryInfo.homeWorldId, 'A');
    assert.equal((await bag(c,inScene.mainToken))[0].code, 'CHECK-1');
    await call(c,'federation/teleport/receive',null,{teleportToken:trip.teleportToken},401);
    const next = await call(c,'scene/teleport/prepare',inScene.token,{ worldId:'A' });
    const landed = await call(a,'federation/teleport/receive',null,{teleportToken:next.teleportToken});
    assert.equal(landed.inventoryInfo, null);
    assert.equal(landed.user.id, a.userId);
    await call(c,'federation/entry?url=' + encodeURIComponent('http://untrusted.invalid'), null, null, 409);
  });

  test('HTTP 家园与 HTTPS 世界双向传送，背包去重和作品短会话沿用原期限', { timeout: 45000 }, async t => {
    const { workers, worlds: [a,b,c], call, rpc } = await startWorlds(t, { A:'http', B:'https', C:'http' });
    const generate = 'federation/teleport/generate';
    const receive = 'federation/teleport/receive';
    const bag = (w, token) => call(w, 'inventory/bag/' + w.userId, token);
    const entry = await call(a, 'federation/entry?worldId=B');
    assert.equal(entry.targetUrl, b.worldUrl);
    assert.equal(entry.guestOnly, true);
    assert.equal((await call(b, 'federation/entry?worldId=A')).targetUrl, a.worldUrl);
    const old = await call(a, generate, a.token, { targetWorldId: 'B' });
    assert.equal(old.guestOnly, true);
    assert.equal(old.teleportToken, undefined);
    await call(a, receive, null, { teleportToken: 'ft1_' + 'a'.repeat(43) }, 403);

    let deadline;
    function short(token) {
      const user = jwt.decode(token);
      assert.equal(user.travelUntil, deadline);
      assert.equal(user.exp, deadline);
      assert.ok(user.exp > user.iat && user.exp - user.iat <= 1800);
      assert.equal(user.fedHome, undefined);
    }
    async function jump(source, target, token) {
      const trip = await call(source, generate, token, { targetWorldId: target.worldId, travelVersion: 2 });
      assert.equal(trip.targetUrl, target.worldUrl);
      assert.equal(trip.guestOnly, false);
      assert.match(trip.teleportToken, /^ft2_[A-Za-z0-9_-]{43}$/);
      deadline ??= trip.travelUntil;
      assert.equal(trip.travelUntil, deadline);
      const ticket = { teleportToken: trip.teleportToken };
      const arrival = await call(target, receive, null, ticket);
      await call(target, receive, null, ticket, 401);
      short(arrival.token);
      assert.equal(arrival.user.id, target.userId);
      assert.doesNotMatch(JSON.stringify(arrival), /homeWorldToken|"grant"/);
      return arrival;
    }
    const atB = await jump(a, b, a.token);
    assert.equal(atB.inventoryInfo.homeWorldId, a.worldId);
    assert.equal(atB.inventoryInfo.travelUntil, deadline);
    const pick = 'inventory/drops/' + b.dropId + '/pick';
    const first = await call(b, pick, atB.token, {});
    assert.equal(first.pending, false);
    assert.equal((await call(b, pick, atB.token, {})).item.id, first.item.id);
    assert.equal(await rpc(workers[1], 'redeliver'), first.item.id);
    assert.equal(await rpc(workers[0], 'count'), 1);
    assert.equal(await rpc(workers[1], 'count'), 1);
    assert.ok((await rpc(workers[0], 'requests')).includes(a.worldUrl + '/api/federation/v2/home'));
    assert.deepEqual((await bag(b, atB.token)).items.map(item => item.code), ['CHECK-1']);

    // 刻意跨过一秒，重新签满 30 分钟和沿用原截止时间的结果必须不同。
    await new Promise(resolve => setTimeout(resolve, 1050));
    const back = await jump(b, a, atB.token);
    assert.equal(back.inventoryInfo, null);
    assert.equal((await bag(a, back.token)).items.length, 1);
    const ex = await call(b, 'scene/auth/exchange', atB.token, { appId: 'demo' });
    short(ex.token);
    const scene = await call(b, 'scene/teleport/prepare', ex.token, { worldId: 'C', travelVersion: 2 });
    assert.equal(scene.targetUrl, c.worldUrl);
    assert.match(scene.teleportToken, /^ft2_[A-Za-z0-9_-]{43}$/);
    assert.equal(new URL(scene.url).hash, '#token=' + scene.teleportToken);
    assert.equal(new URL(scene.url).searchParams.has('token'), false);
    const atC = await call(c, 'scene/teleport/receive', null, { appId: 'demo', teleportToken: scene.teleportToken });
    short(atC.token);
    short(atC.mainToken);
    assert.equal(atC.inventoryInfo.homeWorldId, 'A');
    assert.deepEqual((await bag(c, atC.mainToken)).items.map(item => item.code), ['CHECK-1']);
    assert.equal(await rpc(workers[2], 'count'), 0);
    await rpc(workers[2], 'expire');
    await call(c, 'inventory/bag/' + c.userId, atC.mainToken, null, 403);
    await call(c, 'scene/teleport/prepare', atC.token, { worldId: 'A', travelVersion: 2 }, 401);
  });

  test('从 HTTPS 家园去纯 HTTP 世界拾取，奖励走 HTTPS，回程按手动握手落在 HTTP', { timeout: 45000 }, async t => {
    const { workers, worlds: [,b,c], call, rpc } = await startWorlds(t, { A:'http', B:'https', C:'http' });
    const bHttp = { ...b, worldUrl: b.worldUrl.replace('https:', 'http:') };
    // B 同时开放两个协议。C 管理员通过 HTTP 握手，服务端另有验证过的 HTTPS 入口。
    await rpc(workers[2], [{
      worldId: b.worldId, worldUrl: bHttp.worldUrl, publicKey: b.publicKey, local: b.local,
      entrypoints: { policy: 'http', http: bHttp.worldUrl, https: b.worldUrl }
    }]);
    const generate = 'federation/teleport/generate';
    const receive = 'federation/teleport/receive';
    const outbound = await call(b, generate, b.token, { targetWorldId: c.worldId, travelVersion: 2 });
    assert.equal(outbound.targetUrl, c.worldUrl);
    assert.match(outbound.teleportToken, /^ft2_[A-Za-z0-9_-]{43}$/);
    const atC = await call(c, receive, null, { teleportToken: outbound.teleportToken });
    assert.equal(atC.inventoryInfo.homeWorldId, 'B');
    const pick = await call(c, 'inventory/drops/' + c.dropId + '/pick', atC.token, {});
    assert.equal(pick.pending, false);
    assert.equal(await rpc(workers[2], 'redeliver'), pick.item.id);
    assert.equal(await rpc(workers[1], 'count'), 1);
    assert.equal(await rpc(workers[2], 'count'), 1);
    const bag = async (w, token) => (await call(w, 'inventory/bag/' + w.userId, token)).items.map(item => item.id);
    assert.deepEqual(await bag(c, atC.token), [pick.item.id]);
    assert.deepEqual(await bag(b, b.token), [pick.item.id]);
    const home = await call(c, generate, atC.token, { targetWorldId: b.worldId, travelVersion: 2 });
    assert.equal(home.targetUrl, bHttp.worldUrl);
    assert.equal(home.reason, 'handshake-http');
    assert.match(home.teleportToken, /^ft2_[A-Za-z0-9_-]{43}$/);
    const back = await call(bHttp, receive, null, { teleportToken: home.teleportToken });
    assert.equal(back.inventoryInfo, null);
    assert.equal(back.user.id, b.userId);
    const result = jwt.decode(back.token);
    assert.equal(result.exp, outbound.travelUntil);
    assert.ok(result.exp > Math.floor(Date.now() / 1000));
    assert.deepEqual(await bag(bHttp, back.token), [pick.item.id]);
    const bRequests = await rpc(workers[1], 'requests');
    assert.ok(bRequests.includes(b.worldUrl + '/api/' + generate));
    assert.ok(bRequests.includes(b.worldUrl + '/api/federation/home'));
    assert.ok(bRequests.includes(b.worldUrl + '/api/federation/v2/teleport/stage'));
    assert.ok(!bRequests.some(url => url.startsWith(bHttp.worldUrl + '/api/federation/') && url.endsWith('/home')));
    assert.ok(bRequests.includes(bHttp.worldUrl + '/api/' + receive));
    const cRequests = await rpc(workers[2], 'requests');
    assert.ok(cRequests.includes(c.worldUrl + '/api/federation/v2/teleport/stage'));
    assert.ok(cRequests.includes(c.worldUrl + '/api/' + receive));
  });
}

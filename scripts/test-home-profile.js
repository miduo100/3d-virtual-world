'use strict';
// node --test scripts/test-home-profile.js
// 每个世界独立加载真实路由，所有账号均在独立的 PostgreSQL 临时会话中创建。
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');

const email = 'pilot@example.test';
const demo = { appId: 'demo' };
const receive = 'federation/teleport/receive';
const forwarded = origin => ({
  'X-Forwarded-Proto': new URL(origin).protocol.slice(0, -1),
  'X-Forwarded-Host': new URL(origin).host
});

async function runWorld() {
  const { worldId, protocol } = workerData;
  const file = name => readFileSync(path.resolve(__dirname, '..', name), 'utf8');
  const conf = require('dotenv').parse(file('.env'));
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(conf.DB_HOST), '仅支持本机测试库');
  const db = new (require('pg').Client)({
    host: conf.DB_HOST, port: conf.DB_PORT, database: conf.DB_NAME, user: conf.DB_USER, password: conf.DB_PASSWORD
  });
  await db.connect();
  await db.query('SET search_path TO pg_temp,pg_catalog');
  // LIKE 只复制表结构，不复制正式数据或外键。应用执行的建表迁移也只建临时表。
  for (const table of ['users', 'characters', 'character_appearance', 'equipment', 'skills',
    'trusted_worlds', 'token_usage', 'world_config', 'teleport_history', 'pet_profiles',
    'display_translations', 'portals', 'portal_logs', 'scene_apps', 'reward_codes']) {
    await db.query('CREATE TEMP TABLE ' + table + ' (LIKE public.' + table + ' INCLUDING DEFAULTS INCLUDING INDEXES)');
  }
  const query = (sql, args) => db.query(sql.replaceAll('CREATE TABLE IF NOT EXISTS', 'CREATE TEMP TABLE IF NOT EXISTS'), args);
  await query(file('database/migrations/add_federation_travel.sql'));
  const dbModule = require.resolve('../src/database/db');
  const client = { query, release() {} };
  require.cache[dbModule] = { loaded: true, exports: { query, pool: { query, connect: async () => client } } };
  await query("INSERT INTO scene_apps(app_id,slug,name) VALUES('demo','demo','Visit')");
  const create = async (username, address) => {
    const user = (await query("INSERT INTO users(username,email,password_hash) VALUES($1,$2,'TEST') RETURNING id",
      [username, address])).rows[0];
    const character = (await query('INSERT INTO characters(user_id,name,realname,bio) VALUES($1,$2,$3,$4) RETURNING id',
      [user.id, '昵称' + username, '私密姓名' + username, '简介' + username])).rows[0];
    return { username, userId: user.id, characterId: character.id };
  };
  const pilot = await create('pilot' + worldId, email);
  const other = await create('other', 'other@example.test');
  process.env.AUTO_CONNECT_CENTRAL = 'false';
  process.env.FEDERATION_ALLOW_PRIVATE = '0';
  process.env.JWT_SECRET = randomUUID();
  process.env.ADMIN_JWT_SECRET = randomUUID();
  const token = jwt.sign({ userId: pilot.userId, username: pilot.username }, process.env.JWT_SECRET, { expiresIn: '1h' });

  const peers = new Map();
  require('axios').interceptors.request.use(config => {
    const url = new URL(config.url);
    const local = peers.get(url.origin);
    assert.ok(local, '只允许本轮测试的回环端口');
    config.url = local + url.pathname + url.search;
    config.proxy = false;
    config.maxRedirects = 0;
    Object.assign(config.headers, forwarded(url.origin));
    return config;
  });
  const express = require('express');
  const app = express();
  const federation = require('../src/routes/federation');
  const guard = require('../src/middleware/apiWriteGuard');
  const worldUrl = protocol + '://' + worldId.toLowerCase() + '.example.test';
  const keys = require('../src/federationSystem').generateKeyPair();
  let legacy = false;
  app.set('trust proxy', 'loopback');
  app.use(express.json());
  app.get('/api/federation/info', (req, res, next) => {
    if (!legacy) return next();
    res.json({ success: true, world: { worldId, worldUrl, publicKey: keys.publicKey } });
  });
  app.use('/api/federation', federation.router);
  app.use('/api/auth', require('../src/routes/auth'));
  app.use('/api/users', guard.forMount('/api/users'), require('../src/routes/users'));
  app.use('/api/scene', require('../src/routes/scene'));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const local = 'http://127.0.0.1:' + server.address().port;
  await query("INSERT INTO world_config(key,value) VALUES('federation_config',$1)", [{ worldId, worldUrl, worldName: worldId, ...keys }]);
  const fed = await federation.initFederation();
  // 同时检查服务器之间的实际传送载荷，防止接收端仅仅隐藏已发出的真实姓名。
  const issue = fed.generateTeleportToken.bind(fed);
  fed.generateTeleportToken = async (...args) => {
    const proof = await issue(...args);
    const data = jwt.decode(proof);
    assert.ok(data);
    assert.doesNotMatch(JSON.stringify(data), /realname|私密姓名|password_hash/);
    const grant = data.context?.inventoryInfo?.grant;
    if (grant) assert.doesNotMatch(JSON.stringify(jwt.decode(grant)), /realname|私密姓名|@example\.test|password_hash/);
    return proof;
  };
  parentPort.postMessage({ worldId, worldUrl, local, publicKey: keys.publicKey, token, ...pilot, otherId: other.characterId });
  parentPort.on('message', async msg => {
    if (msg === 'close') {
      server.closeAllConnections();
      server.close();
      await db.end();
    } else if (msg === 'profile') {
      const result = await query(`SELECT u.username,u.email,c.name,c.realname,COALESCE(c.bio,'') AS bio
        FROM users u JOIN characters c ON u.id=c.user_id WHERE c.id=$1`, [pilot.characterId]);
      return parentPort.postMessage(result.rows[0]);
    } else if (msg === 'expire') {
      const result = await query("UPDATE federation_arrivals SET expires_at=NOW()-INTERVAL '1 second' " +
        "WHERE code_hash LIKE 'profile-edit:%' AND expires_at BETWEEN NOW()+INTERVAL '23 hours 59 minutes' AND NOW()+INTERVAL '24 hours'");
      return parentPort.postMessage(result.rowCount);
    } else if (msg === 'legacy') {
      legacy = true;
      return parentPort.postMessage(await fed.generateTeleportToken({
        id: pilot.userId, username: pilot.username, email, role: 'user', characterName: '旧站昵称', bio: '旧站简介'
      }, 'A', {}));
    } else {
      for (const peer of msg) {
        peers.set(peer.worldUrl, peer.local);
        const scheme = new URL(peer.worldUrl).protocol.slice(0, -1);
        if (peer.worldId !== worldId) fed.trustWorld(peer.worldId, peer.worldId, peer.worldUrl, peer.publicKey,
          { [scheme]: peer.worldUrl, policy: scheme });
      }
    }
    parentPort.postMessage(true);
  });
}

async function startWorlds(t, protocol) {
  const workers = [];
  async function rpc(worker, message) {
    const response = once(worker, 'message');
    worker.postMessage(message);
    return (await response)[0];
  }
  t.after(async () => {
    for (const worker of workers) {
      if (worker.threadId >= 0) {
        await Promise.race([rpc(worker, 'close'), new Promise(r => setTimeout(r, 1000).unref())]).catch(() => {});
      }
      await worker.terminate();
    }
  });
  const worlds = await Promise.all(['A', 'B', 'C'].map(async worldId => {
    const worker = new Worker(__filename, { workerData: { worldId, protocol } });
    workers.push(worker);
    const world = (await once(worker, 'message'))[0];
    return { ...world, expire: () => rpc(worker, 'expire'), snapshot: () => rpc(worker, 'profile'), oldProof: () => rpc(worker, 'legacy') };
  }));
  const peers = worlds.map(({ worldId, worldUrl, local, publicKey }) => ({ worldId, worldUrl, local, publicKey }));
  await Promise.all(workers.map(worker => rpc(worker, peers)));
  return worlds;
}

async function call(world, route, token, body, denied = false) {
  const method = !body ? 'GET' : route.endsWith('/profile') ? 'PUT' : 'POST';
  const response = await fetch(world.local + '/api/' + route, {
    method, redirect: 'error', signal: AbortSignal.timeout(12000),
    headers: { 'Content-Type': 'application/json', ...forwarded(world.worldUrl),
      ...(token && { Authorization: 'Bearer ' + token }) },
    body: body && JSON.stringify(body)
  });
  const data = await response.json();
  const label = [world.worldId, method, route, response.status, data.code, data.error].join(' ');
  if (denied) {
    assert.ok([400, 401, 403, 404, 409, 422].includes(response.status), '应拒绝 ' + label);
    assert.notEqual(data.success, true, label);
  } else {
    assert.equal(response.status, 200, label);
  }
  return data;
}

const character = world => 'users/character/' + world.characterId;
const mainSave = world => character(world) + '/profile';
const sceneProfile = 'scene/profile';
const exchange = (w, token) => call(w, 'scene/auth/exchange', token, demo);
const privateFields = /@example\.test|私密姓名/;
const noPrivate = data => assert.doesNotMatch(JSON.stringify(data), privateFields);

async function jump(source, target, token, scene = false) {
  const trip = await call(source, scene ? 'scene/teleport/prepare' : 'federation/teleport/generate', token,
    { travelVersion: 2, [scene ? 'worldId' : 'targetWorldId']: target.worldId });
  assert.match(trip.teleportToken, /^ft[12]_[A-Za-z0-9_-]{43}$/);
  const ticket = { teleportToken: trip.teleportToken };
  const arrived = scene ? await call(target, 'scene/teleport/receive', null, { ...ticket, ...demo })
    : await call(target, receive, null, ticket);
  await call(target, receive, null, ticket, true);
  assert.equal(arrived.user.id, target.userId);
  return arrived;
}

async function profiles(world, token, mode, expected) {
  const session = await exchange(world, token);
  const main = await call(world, character(world), token);
  const scene = await call(world, sceneProfile, session.token);
  const sceneSession = await call(world, 'scene/session', session.token);
  const me = await call(world, 'auth/me', token);
  assert.equal(me.localLogin, mode === 'home');
  if (mode !== 'home') noPrivate(me);
  for (const data of [main, scene, sceneSession]) {
    assert.equal(data.profilePolicy?.mode, mode, world.worldId + ' 资料模式');
    if (expected) {
      assert.equal(data.character.name, expected.name);
      assert.equal(data.character.bio || '', expected.bio);
    }
    if (mode !== 'home') {
      noPrivate(data);
      assert.ok(!data.profilePolicy.pending, '临时身份不得查看待确认记录');
    }
  }
  if (mode !== 'home') noPrivate(session);
  assert.deepEqual(scene.profilePolicy.pending, main.profilePolicy.pending);
  return { sceneToken: session.token, pending: main.profilePolicy.pending };
}

if (!isMainThread) {
  runWorld().catch(error => { throw error; });
} else {
  const { test } = require('node:test');
  for (const protocol of ['https', 'http']) test(protocol + ' 家园资料审批、跨站只读、同邮箱隔离和旧站回程',
    { timeout: 60000 }, async t => {
      const [a, b, c] = await startWorlds(t, protocol);
      const beforeB = await b.snapshot();
      const beforeC = await c.snapshot();
      const saved = { name: '阿青', realname: '私密姓名甲', bio: '我的介绍', email };
      await call(a, mainSave(a), a.token, saved);
      const original = { ...saved, username: a.username };
      assert.deepEqual(await a.snapshot(), original);
      const home = await profiles(a, a.token, 'home', original);
      noPrivate(await call(a, character(a)));
      noPrivate(await call(a, 'users/character/' + a.otherId, a.token));
      await call(a, mainSave(a), a.token, { ...saved, name: '不应部分保存', email: 'other@example.test' }, true);
      await call(a, mainSave(a), a.token, { ...saved, username: 'forbidden' }, true);
      assert.deepEqual(await a.snapshot(), original);
      assert.ok(!home.pending);
      await call(a, 'users/character/' + a.otherId + '/profile', a.token, saved, true);

      const atB = await jump(a, b, a.token);
      noPrivate(atB);
      const visit = await profiles(b, atB.token, 'visit', original);
      await profiles(b, b.token, 'home', beforeB);
      assert.deepEqual(await b.snapshot(), beforeB);
      const change = { name: '阿白', bio: '修改后的简介' };
      const confirmed = { ...change, confirmHome: true };
      for (const [route, token] of [[mainSave(b), atB.token], [sceneProfile, visit.sceneToken]]) {
        for (const body of [change, { ...confirmed, email: 'new@example.test' },
          { ...confirmed, realname: '私密姓名乙' }, { ...confirmed, decision: 'accept', pendingId: randomUUID() }]) {
          await call(b, route, token, body, true);
        }
      }
      await call(b, 'users/character/' + b.otherId + '/profile', atB.token, confirmed, true);
      assert.ok(!(await profiles(a, a.token, 'home', original)).pending);
      const proposed = await call(b, mainSave(b), atB.token, confirmed);
      assert.equal(proposed.success, true);
      assert.equal(proposed.pending, true);
      noPrivate(proposed);
      const { pending } = await profiles(a, a.token, 'home', original);
      assert.ok(pending?.id);
      assert.equal(pending.fromWorldName, 'B');
      assert.equal(pending.name, change.name);
      assert.equal(pending.bio, change.bio);
      const accept = { decision: 'accept', pendingId: pending.id };
      await call(b, mainSave(b), atB.token, accept, true);
      const back = await jump(b, a, atB.token);
      assert.equal(back.returnedHome, true);
      assert.equal(atB.returnedHome, false);
      const returned = await profiles(a, back.token, 'readonly', original);
      await call(a, mainSave(a), back.token, accept, true);
      await call(a, sceneProfile, returned.sceneToken, confirmed, true);
      assert.deepEqual(await a.snapshot(), original);
      assert.deepEqual(await b.snapshot(), beforeB);
      await call(a, mainSave(a), a.token, { ...accept, decision: 'reject' });
      await call(a, mainSave(a), a.token, accept, true);
      assert.ok(!(await profiles(a, a.token, 'home', original)).pending);
      assert.deepEqual(await a.snapshot(), original);

      // 后一次提议替换前一份，旧确认、超时确认和家园主动保存后的确认都无效。
      await call(b, mainSave(b), atB.token, confirmed);
      const p1 = (await profiles(a, a.token, 'home', original)).pending;
      await call(b, mainSave(b), atB.token, { ...confirmed, name: '新版建议' });
      const p2 = (await profiles(a, a.token, 'home', original)).pending;
      assert.equal(p2.name, '新版建议');
      assert.notEqual(p1.id, p2.id);
      await call(a, mainSave(a), a.token, { decision: 'accept', pendingId: p1.id }, true);
      assert.equal((await profiles(a, a.token, 'home', original)).pending.id, p2.id);
      assert.equal(await a.expire(), 1);
      assert.ok(!(await profiles(a, a.token, 'home', original)).pending);
      await call(a, mainSave(a), a.token, { decision: 'accept', pendingId: p2.id }, true);
      await call(b, mainSave(b), atB.token, confirmed);
      const p3 = (await profiles(a, a.token, 'home', original)).pending;
      await call(a, mainSave(a), a.token, { name: saved.name });
      assert.ok(!(await profiles(a, a.token, 'home', original)).pending);
      await call(a, mainSave(a), a.token, { decision: 'accept', pendingId: p3.id }, true);
      assert.deepEqual(await a.snapshot(), original);

      // 多跳沿用 A 家园。经作品提交清空简介，再由家园直接登录的作品会话确认。
      const fresh = await jump(a, b, a.token);
      const atC = await jump(b, c, (await exchange(b, fresh.token)).token, true);
      noPrivate(atC);
      await profiles(c, atC.mainToken, 'visit', original);
      const clear = { name: '小白', bio: '', confirmHome: true };
      const request = await call(c, sceneProfile, atC.token, clear);
      assert.equal(request.success, true);
      assert.equal(request.pending, true);
      noPrivate(request);
      const review = (await profiles(a, a.token, 'home', original)).pending;
      assert.ok(review?.id && review.id !== pending.id);
      assert.equal(review.fromWorldName, 'C');
      assert.equal(review.name, clear.name);
      assert.equal(review.bio || '', '');
      await call(a, mainSave(a), a.token, accept, true);
      assert.deepEqual(await a.snapshot(), original);
      const approve = { decision: 'accept', pendingId: review.id };
      await call(a, sceneProfile, home.sceneToken, approve);
      await call(a, sceneProfile, home.sceneToken, approve, true);
      const updated = { ...original, name: clear.name, bio: '' };
      assert.deepEqual(await a.snapshot(), updated);
      assert.ok(!(await profiles(a, a.token, 'home', updated)).pending);
      assert.deepEqual(await b.snapshot(), beforeB);
      assert.deepEqual(await c.snapshot(), beforeC);

      // 旧会话不能再提交过时资料。重新传送读取刚批准的新昵称和空简介。
      await call(b, mainSave(b), atB.token, confirmed, true);
      const again = await jump(a, b, a.token);
      await profiles(b, again.token, 'visit', updated);
      // 旅途中家园改邮箱，回程仍应定位到原家园账号。
      const newEmail = 'changed@example.test';
      await call(a, mainSave(a), a.token, { name: updated.name, email: newEmail });
      const arrived = await jump(b, a, again.token);
      assert.equal(arrived.returnedHome, true);
      assert.deepEqual(await a.snapshot(), { ...updated, email: newEmail });
      await call(a, mainSave(a), a.token, { name: updated.name, email });

      // 旧站可持本世界的有效签名返回，却没有家园授权。不能以同邮箱覆盖家园。
      const ticket = { teleportToken: await c.oldProof() };
      const legacy = await call(a, receive, null, ticket);
      await call(a, receive, null, ticket, true);
      const readonly = await profiles(a, legacy.token, 'readonly');
      await call(a, mainSave(a), legacy.token, confirmed, true);
      await call(a, sceneProfile, readonly.sceneToken, confirmed, true);
      assert.deepEqual(await a.snapshot(), updated);
      assert.ok(!(await profiles(a, a.token, 'home', updated)).pending);
    });
}

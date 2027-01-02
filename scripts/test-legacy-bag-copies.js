// node --test scripts/test-legacy-bag-copies.js
// 仅临时表，旧站背包 GET 在内存中应答。
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const jwt = require('jsonwebtoken');
const axios = require('axios');

test('旧站券码只在授权回程归档，去重、原券保护、凭据隔离及故障降级', async t => {
  const file = name => readFileSync(path.resolve(__dirname, '..', name), 'utf8');
  const conf = require('dotenv').parse(file('.env'));
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(conf.DB_HOST));
  const db = new (require('pg').Client)({ host: conf.DB_HOST, port: conf.DB_PORT,
    database: conf.DB_NAME, user: conf.DB_USER, password: conf.DB_PASSWORD });
  await db.connect();
  t.after(() => db.end());
  const query = (sql, args) => db.query(sql.replaceAll('CREATE TABLE IF NOT EXISTS', 'CREATE TEMP TABLE IF NOT EXISTS'), args);
  await query('SET search_path TO pg_temp,pg_catalog');
  for (const table of ['users','trusted_worlds','player_inventory','reward_codes']) {
    await query('CREATE TEMP TABLE ' + table + ' (LIKE public.' + table + ' INCLUDING DEFAULTS INCLUDING INDEXES)');
  }
  for (const name of ['travel','delivery','delivery']) {
    await query(file('database/migrations/add_federation_' + name + '.sql'));
  }
  const moduleId = require.resolve('../src/database/db');
  require.cache[moduleId] = { loaded: true, exports: { query } };
  const copies = require('../src/services/legacyBagCopies');
  const id = randomUUID(), remote = randomUUID(), other = randomUUID();
  await query("INSERT INTO users(id,username,email,password_hash) VALUES($1,'pilot','pilot@example.test','TEST')", [id]);
  process.env.JWT_SECRET = randomUUID();
  process.env.FEDERATION_ALLOW_PRIVATE = '0';
  const origin = 'http://home.example.test', site = 'http://legacy.example.test:3002';
  const peer = { worldId: 'B', worldName: '旧站', publicKey: 'legacy-key', worldUrl: site };
  const fed = { worldId: 'A', worldUrl: 'https://home.example.test', trustedWorlds: new Map([['B', peer]]), worldStatus: new Map() };
  const user = { userId: id, username: 'pilot' };
  const request = (actor = user, o = origin) => {
    const login = jwt.sign(actor, process.env.JWT_SECRET, { expiresIn: '1h' });
    return { user: actor, protocol: 'http', get: f => f === 'origin' ? o : 'Bearer ' + login,
      body: { allowLegacyBagCopy: true } };
  };
  const req = request();
  const source = { id: remote, fromWorld: { id: 'B' } };
  const credential = jwt.sign({ userId: remote }, randomUUID(), { expiresIn: '1h' });
  const info = { userId: remote, apiBaseUrl: site, token: credential, items: [{ code: 'not-from-bag' }] };
  const gift = { id: randomUUID(), code: 'SAMPLE-01', reward_name: 'sf', is_used: false,
    acquired_at: new Date().toISOString(), reward_desc: 'never transfer', platform_url: 'http://unknown.example.test/' };
  let rows = [gift];
  const calls = [];
  const network = t.mock.method(axios, 'get', async (url, opts) => {
    calls.push({ url, opts });
    return { data: { items: rows } };
  });
  const copy = (r = req, i = info) => copies.collect(fed, r, id, source, i);
  const allow = () => copies.allow(fed, req, id, peer);
  const denied = async (...args) => assert.deepEqual(await copy(...args), { status: 'unavailable' });
  await t.test('要求同源本人登录、同一世界和有效出发授权', async () => {
    await denied();
    assert.equal(await copies.allow(fed,{...req, body:{}},id,peer), false);
    assert.equal(await copies.allow(fed, request({ ...user, fedSessionId: randomUUID() }),id,peer), false);
    assert.equal(await allow(), true);
    await denied(request({ userId: other, username: 'other' }));
    await denied(request({ userId: id }));
    await denied(request({ ...user, travelUntil: 1234 }));
    await denied(request(user, 'https://home.example.test'));
    await denied(req,{ ...info, userId: other });
    await denied(req,{ ...info, apiBaseUrl:'http://other.example.test' });
    await denied(req,{ ...info, token:jwt.sign({ userId: remote },process.env.JWT_SECRET,{ expiresIn:'1h' }) });
    fed.worldStatus.set('B', { identityChanged:true });
    await denied();
    fed.worldStatus.clear();
    await query("UPDATE federation_arrivals SET expires_at=now()-interval '1 second'");
    await denied();
    assert.equal(calls.length, 0);
  });
  await t.test('只向登记的 B 读取 B 本人背包，不接收自报奖励或写入本地奖池', async () => {
    assert.equal(await allow(), true);
    assert.deepEqual(await copy(), { status:'ok', added:1, total:1 });
    await denied();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, site + '/api/inventory/bag/' + remote);
    assert.equal(calls[0].opts.maxRedirects, 0);
    assert.equal(calls[0].opts.headers.Authorization, 'Bearer ' + credential);
    assert.equal((await query('SELECT 1 FROM reward_codes')).rowCount, 0);
    assert.equal((await query('SELECT 1 FROM player_inventory')).rowCount, 0);
    assert.deepEqual(await copies.withCopies(other, [], true), []);
    const publicBag = await copies.withCopies(id, []);
    assert.equal(publicBag.length, 1);
    assert.equal(publicBag[0].code, null);
    const saved = await copies.withCopies(id, [], true);
    assert.equal(saved[0].code, gift.code);
    assert.equal(saved[0].source_world_name, peer.worldName);
    assert.equal(saved[0].legacy_external, true);
    assert.equal(saved[0].platform_url, null);
    assert.equal(saved[0].reward_desc, null);
    assert.equal(JSON.stringify(saved).includes(credential), false);
  });
  await t.test('重复往返和并发回程不会重复入包，已用状态不会倒退', async () => {
    rows = [{...gift,is_used:true,used_at:new Date().toISOString()}, {...gift, id:randomUUID()}];
    await allow();
    const results = await Promise.all([copy(),copy()]);
    assert.equal(results.filter(r=>r.status === 'ok' && r.added === 0).length, 1);
    rows = [gift];
    await allow();
    assert.equal((await copy()).added, 0);
    const bag = await copies.withCopies(id, [], true);
    assert.equal(bag.length, 1);
    assert.equal(bag[0].is_used, true);
  });
  await t.test('响应异常、超时不会误报入包，也不会删除原有券', async () => {
    rows = [{ ...gift, id:randomUUID(), code:null }];
    await allow();
    await denied();
    network.mock.mockImplementation(async () => { throw new Error('timeout'); });
    await allow();
    await denied();
    assert.equal((await copies.withCopies(id, [], true)).length, 1);
  });
});

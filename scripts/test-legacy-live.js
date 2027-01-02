'use strict';
// node --test scripts/test-legacy-live.js
// 每次运行只连本机临时表和回环 HTTP，所有固定域名只作协议/来源标识。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const express = require('express');
const jwt = require('jsonwebtoken');

test('旧站即时发券的家园授权和外站券隔离', async t => {
  const file = name => readFileSync(path.resolve(__dirname, '..', name), 'utf8');
  const conf = require('dotenv').parse(file('.env'));
  assert.ok(['localhost','127.0.0.1','::1'].includes(conf.DB_HOST));
  const db = new (require('pg').Client)({ host: conf.DB_HOST, port: conf.DB_PORT,
    database: conf.DB_NAME, user: conf.DB_USER, password: conf.DB_PASSWORD });
  await db.connect();
  t.after(() => db.end());
  const query = (sql, args) => db.query(sql.replaceAll('CREATE TABLE IF NOT EXISTS', 'CREATE TEMP TABLE IF NOT EXISTS'), args);
  await query('SET search_path TO pg_temp,pg_catalog');
  for (const table of ['users','trusted_worlds','reward_pools','reward_codes','player_inventory','display_translations']) {
    await query('CREATE TEMP TABLE ' + table + ' (LIKE public.' + table + ' INCLUDING DEFAULTS INCLUDING INDEXES)');
  }
  for (const name of ['travel', 'delivery']) await query(file('database/migrations/add_federation_' + name + '.sql'));
  const dbModule = require.resolve('../src/database/db');
  require.cache[dbModule] = { loaded:true, exports:{ query } };
  process.env.JWT_SECRET = randomUUID();
  process.env.ADMIN_JWT_SECRET = randomUUID();
  process.env.FEDERATION_ALLOW_PRIVATE = '0';
  const live = require('../src/services/legacyLiveBag');
  const old = require('../src/services/legacyInventoryView');
  const { safeError } = require('../src/services/federationTravel');
  const a = 'https://a.example.test';
  const peer = id => ({ worldId:id, worldName:'World ' + id, publicKey:randomUUID(), worldUrl:'http://' + id.toLowerCase() + '.example.test:3002' });
  const b = peer('B'), c = peer('C'), later = peer('D');
  const fed = { worldId:'A', worldUrl:a, trustedWorlds:new Map([['B',b],['C',c]]), worldStatus:new Map() };
  const owner = randomUUID(), other = randomUUID();
  const actor = { userId:owner, username:'pilot' };
  const login = jwt.sign(actor, process.env.JWT_SECRET, { expiresIn:'1h' });
  await query("INSERT INTO users(id,username,email,password_hash) VALUES ($1,'pilot','one@example.test','TEST'), ($2,'second','two@example.test','TEST')",
    [owner, other]);
  await query("WITH p AS (INSERT INTO reward_pools(pool_name) VALUES('Home') RETURNING id), " +
    "c AS (INSERT INTO reward_codes(pool_id,code,reward_name,is_claimed,claimed_by) " +
    "SELECT id,'HOME-PRIVATE','Original',true,$1 FROM p RETURNING id) " +
    "INSERT INTO player_inventory(user_id,code_id,is_used) SELECT $1,id,false FROM c", [owner]);
  const homeState = async () => (await query('SELECT * FROM reward_codes FULL JOIN player_inventory pi ON pi.code_id=reward_codes.id')).rows;
  const initial = await homeState();
  const external = async () => (await query('SELECT * FROM federation_legacy_bag_items')).rows;
  const app = express();
  app.set('trust proxy', 'loopback');
  app.use(express.json());
  const router = express.Router();
  const next = (req,res,go) => go();
  live.mount(router, () => fed, next, safeError);
  old.mount(router, () => fed, next, safeError);
  app.use('/api/federation', router);
  app.use('/api/inventory', require('../src/routes/inventory'));
  const server = app.listen(0,'127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const root = 'http://127.0.0.1:' + server.address().port;
  const prefix = '/api/federation/legacy-home/api/inventory';
  const departure = (user = actor, body = {}, origin = a) => ({
    protocol:new URL(origin).protocol.slice(0,-1), user, get:name => name==='origin' ? origin : null,
    body:{ travelVersion:2, allowLegacyAccount:true, allowLegacyInventoryView:true, allowLegacyDirect:true, ...body }
  });
  const leave = request => live.departure(fed,request,owner,b,b.worldUrl);
  let ticket;
  const currency = { homeUserId:owner, rewardName:'<b>sf</b>', code:'LEGACY-01', sourceWorldUrl:b.worldUrl };
  const call = async ({ auth = ticket, origin = b.worldUrl, protocol = 'https', endpoint = prefix + '/remote-add',
    get = false, body = {}, status = 200 } = {}) => {
    const res = await fetch(root + endpoint, {
      method:get ? 'GET':'POST', redirect:'error', signal:AbortSignal.timeout(4000),
      headers:{ 'X-Forwarded-Proto':protocol, 'Content-Type':'application/json',
        ...(origin && {Origin:origin}), ...(auth && {Authorization:'Bearer ' + auth}) },
      body:get ? undefined : JSON.stringify({...currency,...body})
    });
    const data = await res.json();
    assert.equal(res.status,status,[endpoint,status,data.code].join(' '));
    if (status !== 200) assert.notEqual(data.success,true);
    if (endpoint.startsWith(prefix)) {
      assert.match(res.headers.get('cache-control'),/no-store/);
      if (status === 200) assert.equal(res.headers.get('access-control-allow-origin'),origin);
    }
    if (endpoint.startsWith(prefix) || auth === ticket) assert.ok(!res.headers.get('x-renewed-token'));
    for (const secret of [auth, ticket, login]) if (secret) assert.ok(!JSON.stringify(data).includes(secret));
    return data;
  };

  await t.test('要求本人明确同意，限定家园、用户和有效时段，只存授权摘要', async () => {
    for (const req of [departure(undefined,{allowLegacyDirect:false}), departure(undefined,{allowLegacyInventoryView:false}),
      departure({...actor,userId:other}),departure({userId:owner}),departure({...actor,guest:true}),
      departure({...actor,fedSessionId:randomUUID()}),departure(actor,{},b.worldUrl)]) {
      assert.equal(await leave(req),null);
    }
    assert.throws(() => live.address({...fed,worldUrl:'http://a.example.test'}));
    await assert.rejects(live.issue(fed,owner,b.worldId,c.worldUrl));
    await assert.rejects(live.issue(fed,owner,b.worldId,b.worldUrl,Math.floor(Date.now()/1000)-1));
    const link = await leave(departure());
    ticket = link.homeWorldToken;
    assert.ok(live.isTicket(ticket));
    assert.equal(link.homeWorldUserId,owner);
    assert.equal(link.homeWorldApiUrl,a + '/api/federation/legacy-home');
    assert.ok(!JSON.stringify(link).includes(login));
    const rows = (await query("SELECT code_hash,proof,extract(epoch FROM expires_at-now())::int ttl FROM federation_arrivals WHERE code_hash LIKE 'legacy-home:%'")).rows;
    assert.equal(rows.length,1);
    assert.ok(rows[0].ttl > 1700 && rows[0].ttl <= 1800);
    assert.ok(!JSON.stringify(rows).includes(ticket));
    await assert.rejects(live.resolve(fed,ticket,b.worldUrl,owner,c.worldId));
    await assert.rejects(live.resolve({...fed,worldId:'another'},ticket,b.worldUrl,owner));
  });

  await t.test('登录令牌与只读令牌不能追加外站券；直发授权不能操作本地接口', async () => {
    const view=await old.issue(fed,departure(),owner,b,b.worldUrl);
    for (const auth of [null,login,view.token,ticket.slice(0,-1),ticket+'x']) await call({auth,status:403});
    await call({get:true,endpoint:'/api/federation/legacy-view/api/inventory/bag/'+owner,status:403});
    await call({get:true,endpoint:'/api/inventory/bag/'+owner,status:403});
    await call({endpoint:'/api/inventory/remote-add',status:409});
    assert.equal((await external()).length,0);
  });

  await t.test('拒绝换号、跨来源、未授权世界、新增世界、密钥轮换和 HTTP 家园接收', async () => {
    await call({get:true,endpoint:prefix+'/bag/'+other,status:403});
    await call({body:{homeUserId:other},status:403});
    await call({protocol:'http',status:403});
    await call({origin:c.worldUrl,status:403});
    await call({body:{sourceWorldUrl:c.worldUrl},status:403});
    for (const origin of [null,later.worldUrl,b.worldUrl+'/',b.worldUrl.replace('http:','https:')]) {
      await call({origin,body:{sourceWorldUrl:origin},status:403});
    }
    fed.trustedWorlds.set(later.worldId,later);
    await call({origin:later.worldUrl,body:{sourceWorldUrl:later.worldUrl},status:403});
    fed.worldStatus.set(b.worldId,{identityChanged:true});
    await call({status:403});
    fed.worldStatus.clear();
    fed.trustedWorlds.set(b.worldId,{...b,publicKey:randomUUID()});
    await call({status:403});
    fed.trustedWorlds.delete(b.worldId);
    await call({status:403});
    fed.trustedWorlds.set(b.worldId,b);
    assert.equal((await external()).length,0);
  });

  await t.test('拒绝缺失券码、不合法名称或超限正文', async () => {
    for (const body of [{code:''},{code:'   '},{code:'x'.repeat(501)},{code:'\0'},
      {rewardName:null},{rewardName:'\0'},{rewardName:'y'.repeat(201)}]) await call({body,status:400});
    assert.equal((await external()).length,0);
  });

  await t.test('同一来源并发重放幂等；仅保留外站原码，拒绝提交者指定来源身份、链接和使用状态', async () => {
    const injected = { sourceWorldName:'bad', sourceWorldId:'D', platformUrl:'https://ignored.example.test',
      rewardDesc:'ignored', is_used:true, userId:other, sourceItemId:randomUUID() };
    const results = await Promise.all([call({body:injected}),call({body:injected})]);
    assert.equal(results.filter(r=>r.inserted).length,1);
    assert.ok(results.some(r=>!r.inserted && r.message?.includes('已存在')));
    const rows = await external();
    assert.equal(rows.length,1);
    assert.equal(rows[0].user_id,owner);
    assert.equal(rows[0].source_world_id,b.worldId);
    assert.equal(rows[0].source_world_name,b.worldName);
    assert.notEqual(rows[0].source_item_id,injected.sourceItemId);
    assert.equal(rows[0].code,currency.code);
    assert.equal(rows[0].is_used,false);
    assert.doesNotMatch(JSON.stringify(rows),/ignored/);
    const cReply=await call({origin:c.worldUrl,body:{sourceWorldUrl:c.worldUrl}});
    assert.equal(cReply.inserted,true);
    assert.equal((await external()).length,2);
    assert.deepEqual(await homeState(),initial);
  });

  await t.test('外站清单只读脱敏，登录家园后本人可查看券码，其他用户不可见', async () => {
    const list=await call({get:true,endpoint:prefix+'/bag/'+owner,origin:c.worldUrl});
    assert.equal(list.items.length,3);
    assert.doesNotMatch(JSON.stringify(list),/HOME-PRIVATE|LEGACY-01|<b>|ignored/);
    for (const r of list.items) assert.deepEqual(Object.keys(r).sort(),['acquired_at','is_used','reward_desc','reward_name']);
    const {items}=await call({auth:login,get:true,endpoint:'/api/inventory/bag/'+owner});
    assert.equal(items.filter(r=>r.legacy_external===true && r.code===currency.code).length,2);
    assert.equal(items.filter(r=>r.code==='HOME-PRIVATE').length,1);
    const auth=jwt.sign({userId:other,username:'second'},process.env.JWT_SECRET,{expiresIn:'1h'});
    const otherBag=await call({auth,get:true,endpoint:'/api/inventory/bag/'+other});
    assert.equal(otherBag.items.length,0);
    await call({auth,get:true,endpoint:'/api/inventory/bag/'+owner,status:403});
  });

  await t.test('过期后不可查看和写入，先前入账记录不受影响', async () => {
    await query("UPDATE federation_arrivals SET expires_at=now()-interval '1 second' WHERE code_hash LIKE 'legacy-home:%'");
    await call({get:true,endpoint:prefix+'/bag/'+owner,status:403});
    await call({body:{code:'EXPIRED'},status:403});
    assert.equal((await external()).length,2);
    assert.deepEqual(await homeState(),initial);
    for(const table of ['federation_reward_receipts','federation_reward_outbox']) {
      assert.equal((await query('SELECT 1 FROM '+table)).rowCount,0);
    }
  });
});

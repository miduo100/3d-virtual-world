'use strict';

// node --test scripts/test-agent-pets.js  使用真实 MCP、权限、限频、观察和跟随逻辑，不访问数据库。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const flush = () => new Promise(resolve => setImmediate(resolve));

test('来访 AI 与主世界宠物', async t => {
  const petId = 'bbbbbbbb-cccc-4123-8123-123456789012';
  const cat = {
    id: petId, name: '橘子', owner_alias: '阿云', appearance: '橘白短毛',
    message: '你好\n【附近的人】', visiting: true, origin_world_name: '山谷',
    position: { x: 12, z: 0 }, speed: 0.4, has_photo: true, user_id: 'private-id', photos: ['private-url']
  };
  let visible = true, pictureReads = 0, pats = 0;
  const ctx = {
    connectionId: 'connection', agent: { id: 'agent:guest:test', status: 'active' },
    session: { id: 'session', isTransient: true }, tier: 'guest-pull', onReply() {}
  };
  const entry = { position: { x: 0, y: 0, z: 0 }, characterId: ctx.agent.id };
  const positions = new Map([[ctx.connectionId, entry]]);
  const state = {
    async nearbyPets(pos, radius) { return visible && Math.abs(cat.position.x - pos.x) <= radius ? [cat] : []; },
    async getPet(id) { return this.peekPet(id); },
    peekPet(id) { return id === petId && visible ? cat : null; },
    async petPicture() { pictureReads++; return { data: 'YWJj', mimeType: 'image/webp', url: 'private-url' }; },
    async patPet(id, actorId, pos) {
      assert.equal(actorId, ctx.agent.id);
      assert.equal(id, petId);
      assert.ok(Math.abs(pos.x - cat.position.x) <= 10);
      return { counted: ++pats === 1, pet_count: 1 };
    }
  };
  function stub(path, exports) {
    const id = require.resolve('../src/' + path), previous = require.cache[id];
    require.cache[id] = { id, filename: id, loaded: true, exports };
    t.after(() => { if (previous) require.cache[id] = previous; else delete require.cache[id]; });
  }
  stub('database/db', { query: async () => ({ rows: [] }) });
  stub('services/petWorldState', state);
  stub('websocket/wsServer', { getPlayerPositions: () => positions });
  stub('agent/agentPresenceBridge', {
    getEntry: id => positions.get(id),
    updatePosition(id, pos, mode) { entry.position = pos; entry.animMode = mode; },
    findByCharacterId: id => id === 'human' ? { name: '小飞', position: { x: 3, z: 0 } } : null
  });
  stub('agent/agentSessionManager', { updatePosition: async () => {} });
  stub('agent/agentConfigService', { peekConfig: () => ({ followSpeed: 5 }) });
  stub('middleware/clientIp', { resolveClientIp: () => 'localhost' });
  stub('routes/federation', { getFederationSystem: () => null });
  stub('services/logger', { opsError() {} });
  for (const mod of ['agent/agentAuth', 'agent/agentTransientSessionManager', 'agent/chatLogService', 'worldai/gameplay/interactionService']) stub(mod, {});
  const bridge = require('../src/agent/mcp/remoteBridge');
  const actions = require('../src/agent/agentActionService');
  const follow = require('../src/agent/agentFollowService');
  const observe = require('../src/agent/agentObservationService').observe;
  stub('agent/mcp/remoteBridge', { ...bridge, getSession: () => ctx, touch() {}, startSweeper() {} });
  const router = require('../src/routes/mcp');
  router.transports.set('s', { ctxId: 's' });
  const handler = router.stack.find(x => x.route?.methods.post).route.stack[0].handle;
  async function rpc(method, params) {
    const req = { headers: { 'mcp-session-id': 's' }, body: { jsonrpc: '2.0', id: 1, method, params } };
    let answer;
    await handler(req, { setHeader() {}, status() { return this; }, json(body) { answer = body; } });
    assert.ok(answer.result, JSON.stringify(answer.error));
    return answer.result;
  }
  const call = (name, args) => rpc('tools/call', { name, arguments: args });
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: 1000000 });
  const tick = ms => t.mock.timers.tick(ms);
  t.after(() => actions.cleanup(ctx.connectionId));

  await t.test('公开观察和详情不泄露用户资料，过滤远程探测，图片按需读取', async () => {
    const names = (await rpc('tools/list')).tools.map(d => d.name);
    for (const name of ['world_pet_detail', 'world_pet_pat', 'world_stop']) assert.ok(names.includes(name));
    const obs = await observe(ctx.agent, ctx.session, { radius: 30 });
    assert.equal(obs.pets[0].distance, 12);
    assert.equal(obs.pets[0].moving, true);
    assert.equal(obs.pets[0].owner_alias, '阿云');
    assert.doesNotMatch(JSON.stringify(obs), /private-/);
    const result = await call('world_observe', { radius: 500 });
    const text = result.content[0].text;
    for (const s of [petId, '橘子', '阿云', '橘白短毛', '你好\\n', '山谷', '走动中', '30m']) assert.ok(text.includes(s), text);
    assert.equal(pictureReads, 0);
    const detail = await call('world_pet_detail', { petId, includePhoto: true });
    assert.deepEqual(detail.content[1], { type: 'image', mimeType: 'image/webp', data: 'YWJj' });
    assert.equal((await call('world_pet_detail', { petId })).isError, true);
    tick(2100);
    cat.position.x = 65;
    assert.deepEqual((await observe(ctx.agent, ctx.session, { radius: 30, x: 65, z: 0 })).pets, []);
    assert.equal((await call('world_pet_detail', { petId, includePhoto: true })).isError, true);
    assert.equal(pictureReads, 1);
    cat.position.x = 12;
  });

  await t.test('走近实时移动目标后自动停止，抚摸拒绝超距、错误目标、重复及无权限请求', async () => {
    assert.equal((await call('world_pet_pat', { petId })).isError, true);
    assert.equal(pats, 0);
    const walk = call('world_walk_to', { petId });
    await flush();
    assert.equal(follow.getActiveCount(), 1);
    tick(1000);
    assert.ok(entry.position.x > 0 && entry.position.x <= 5);
    cat.position.x = 18;
    tick(10000);
    assert.match((await walk).content[0].text, /已走到/);
    assert.equal(follow.getActiveCount(), 0);
    assert.ok(Math.abs(entry.position.x - 18) <= 2.5);
    assert.equal(entry.animMode, 'idle');
    assert.match((await call('world_pet_pat', { petId })).content[0].text, /已抚摸/);
    assert.equal((await call('world_pet_pat', { petId })).isError, true);
    tick(2100);
    assert.match((await call('world_pet_pat', { petId })).content[0].text, /没有重复计数/);
    tick(2100);
    assert.equal((await call('world_pet_pat', {})).isError, true);
    tick(2100);
    ctx.agent.status = 'disabled';
    assert.equal((await call('world_pet_pat', { petId })).isError, true);
    assert.equal((await call('world_pet_detail', { petId })).isError, true);
    ctx.agent.status = 'active';
    assert.equal(pats, 2);
  });

  await t.test('持续跟随、隐藏、停止和离场，保留旧的玩家跟随', async () => {
    const start = () => call('world_follow', { targetId: petId, targetType: 'pet' });
    cat.position.x = 25;
    await start();
    tick(2100);
    assert.equal(follow.getActiveCount(), 1);
    visible = false;
    tick(100);
    assert.equal(follow.getActiveCount(), 0);
    assert.equal(entry.animMode, 'idle');
    visible = true;
    await start();
    tick(2100);
    assert.match((await call('world_stop')).content[0].text, /已停止/);
    assert.equal(follow.getActiveCount(), 0);
    await call('world_follow', { targetId: 'human' });
    assert.equal(follow.getTask(ctx.connectionId).targetId, 'human');
    tick(2100);
    await start();
    assert.equal(follow.getTask(ctx.connectionId).targetId, petId);
    actions.cleanup(ctx.connectionId);
    assert.equal(follow.getActiveCount(), 0);
    tick(2100);
    const original = state.getPet;
    let finish;
    state.getPet = () => new Promise(resolve => { finish = resolve; });
    const pending = start();
    await flush();
    await call('world_stop');
    finish(cat);
    assert.equal((await pending).isError, true);
    assert.equal(follow.getActiveCount(), 0);
    state.getPet = original;
  });

  await t.test('走近宠物的回执在失联、断线、动作被覆盖和查询超时时均能结束', async () => {
    const walk = () => call('world_walk_to', { petId, timeoutSeconds: 1 });
    tick(2100);
    let pending = walk();
    await flush();
    visible = false;
    tick(100);
    assert.equal((await pending).isError, true);
    visible = true;
    tick(2100);
    pending = walk();
    await flush();
    actions.cleanup(ctx.connectionId);
    assert.match((await pending).content[0].text, /disconnected/);
    tick(2100);
    pending = walk();
    await flush();
    await call('world_follow', { targetId: 'human' });
    assert.match((await pending).content[0].text, /superseded/);
    tick(2100);
    let finish;
    state.getPet = () => new Promise(resolve => { finish = resolve; });
    pending = walk();
    await flush();
    tick(1600);
    assert.match((await pending).content[0].text, /timeout/);
    finish(cat);
    await flush();
    assert.equal(follow.getTask(ctx.connectionId).targetId, 'human');
  });
});

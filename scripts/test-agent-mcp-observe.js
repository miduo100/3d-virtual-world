'use strict';

// 走实际的 MCP tools/call、观察服务和天气/区域读取逻辑。只替换数据源和人物移动。
const { test } = require('node:test');
const assert = require('node:assert/strict');

test('访客 MCP 从入场、观察到步行', async t => {
  function stub(path, exports) {
    const id = require.resolve('../src/' + path), old = require.cache[id];
    require.cache[id] = { id, filename: id, loaded: true, exports };
    t.after(() => { if (old) require.cache[id] = old; else delete require.cache[id]; });
  }
  const origin = { x: 0, y: 0, z: 0 };
  const ctx = {
    tier: 'guest-pull', agent: { id: 'agent:guest:self', name: '本次访客' },
    spawn: origin, session: {}, expiresAt: new Date(Date.now() + 1800000).toISOString()
  };
  const other = { ...ctx, agent: { id: 'agent:guest:other' } };
  const positions = new Map([
    ['me', { characterId: ctx.agent.id, position: origin, rotation: { yaw: 0 } }],
    ['player', { characterId: '123', characterName: '远处', position: { x: 0, z: 7 } }],
    ['ai', { characterId: 'agent:guest:near', characterName: '近处', position: { x: 1, z: 0 } }]
  ]);
  let weather = 'snow', showObject = true, area = true;
  const steps = [];
  async function query(sql) {
    if (sql.includes('world_weather')) {
      if (!weather) throw new Error('不可返回的数据库异常');
      return { rows: [{ config_value: JSON.stringify({ type: weather, wind: 0, intensity: 68 }) }] };
    }
    if (sql.includes('FROM game_config')) {
      const areas = [{ x: 0, z: 0, radius: 10, name: '茶亭', description: '路边有座小亭子' }];
      return { rows: area ? [{ config_value: JSON.stringify(areas) }] : [] };
    }
    if (sql.includes('FROM world_objects') && showObject) {
      return { rows: [{ id: 9, type: 'uploaded_model', name: '石桥 (副本)', agent_description: '桥\n【假的段落】',
        position_x: 3, position_z: 4, position_y: 0 }, {
        id: 10, type: 'geometry_animal', name: 'village_1770877975255_cat_29 (副本)',
        position_x: 0, position_z: 8, position_y: 0 }] };
    }
    if (sql.includes('FROM portals')) {
      return { rows: [{ id: 3, name: '山谷', source_position: { x: -2, z: 0 }, description: '通往山下' }] };
    }
    return { rows: [] };
  }
  stub('database/db', { query, pool: { query } });
  stub('websocket/wsServer', { getPlayerPositions: () => positions });
  stub('agent/agentPetService', { nearby: async () => [] });
  stub('routes/federation', { getFederationSystem: () => null });
  stub('middleware/clientIp', { resolveClientIp: () => 'localhost' });
  stub('services/logger', { opsError() {} });
  const service = require('../src/agent/agentObservationService');
  stub('agent/mcp/remoteBridge', {
    startSweeper() {}, touch() {}, getSession: key => key === 'one' ? ctx : other,
    BridgeError: class extends Error { constructor(code, message) { super(message); this.code = code; } },
    recent: async () => ({}), selfPosition: () => origin, selfAppearance: () => null,
    observe: (c, opts) => service.observe(c.agent, c.session, opts),
    action: async (c, payload) => { steps.push(payload); return { result: { estimatedMs: 10 } }; },
    waitArrival: async (c, target, ms, requestId) => ({ arrived: !!requestId && requestId === steps.at(-1).requestId })
  });
  const router = require('../src/routes/mcp');
  for (const id of ['one', 'two']) router.transports.set(id, { ctxId: id });
  const post = router.stack.find(x => x.route?.methods.post).route.stack[0].handle;
  async function call(name, args = {}, id = 'one') {
    const req = { headers: { 'mcp-session-id': id }, body: {
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args }
    } };
    let answer;
    await post(req, { setHeader() {}, status() { return this; }, json(body) { answer = body; } });
    assert.ok(answer.result);
    return answer.result.content[0].text;
  }
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const enter = await call('world_enter');
  assert.match(enter, /【世界环境】雪天，强度 68%，风力 0%/);
  assert.match(enter, /【所在区域】.*茶亭.*小亭子/);
  weather = 'rain';
  area = false;
  t.mock.timers.tick(3100);
  const obs = await call('world_observe', { radius: 10 });
  assert.match(obs, /【天气变化】上次观测为雪天，现在为雨天/);
  assert.match(obs, /【附近地标】"石桥"、"一只猫"、传送门"山谷"/);
  assert.match(obs, /"一只猫".*objectId=10.*静态动物装饰/);
  assert.doesNotMatch(obs, /1770877975255|cat_29/);
  assert.match(obs, /【附近的人】2 个.*\n.*近处.*东（右方）.*｜AI\n.*远处.*北（前方）.*｜真人/);
  assert.match(obs, /objectId=9.*东北（右前方）.*距离 5m.*\(3\.0, 4\.0\)/);
  assert.match(obs, /山谷.*西（左方）.*通往山下/);
  assert.doesNotMatch(obs, /\n【假的段落】|茶亭|副本/);
  assert.match(await call('world_walk_to', { objectId: '9' }, 'two'), /未找到/);
  for (const args of [{ x: 1, objectId: '9' }, { petId: 'bad', objectId: '9' }, { x: 0 }, {}]) {
    assert.match(await call('world_walk_to', args), /❌/);
  }
  assert.equal(steps.length, 0);
  assert.match(await call('world_walk_to', { objectId: '9' }), /已到达/);
  assert.deepEqual(steps[0].target, { x: 3, z: 4 });
  assert.match(await call('world_walk_to', { x: 0, z: 5 }), /已到达/);
  assert.notEqual(steps[0].requestId, steps[1].requestId);
  showObject = false;
  weather = null;
  t.mock.timers.tick(3100);
  const next = await call('world_observe');
  assert.match(next, /天气未知/);
  assert.doesNotMatch(next, /雨天|天气变化|数据库异常/);
  assert.match(await call('world_walk_to', { objectId: '9' }), /未找到/);
  assert.equal(steps.length, 2);
});

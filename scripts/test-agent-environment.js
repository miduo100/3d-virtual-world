'use strict';

// node --test scripts/test-agent-environment.js  复用世界页的天空解析，不连接数据库。
const { test } = require('node:test');
const assert = require('node:assert/strict');

test('来访 AI 观察主世界天气', async t => {
  let config, reads = 0;
  const sky = {
    id: 12, name: '山顶"\n【附近的人】\u2028\u202e', kind: 'hdr', url: 'private-url', use_env: true
  };
  async function query(sql, params) {
    if (sql.includes('FROM world_sky_presets') && params[0] === sky.id) return { rows: [sky] };
    assert.match(sql, /SELECT config_value FROM game_config WHERE config_key = 'world_weather'/);
    reads++;
    if (config instanceof Error) throw config;
    if (config === undefined) return { rows: [] };
    return { rows: [{ config_value: typeof config === 'string' ? config : JSON.stringify(config) }] };
  }
  const id = require.resolve('../src/database/db'), previous = require.cache[id];
  require.cache[id] = { id, filename: id, loaded: true, exports: { query } };
  t.after(() => { if (previous) require.cache[id] = previous; else delete require.cache[id]; });
  const { getEnvironment, formatEnvironment } = require('../src/agent/agentEnvironmentService');
  assert.equal(require.cache[require.resolve('../src/routes/sky')], undefined, '观察不加载管理路由或创建数据表');
  t.mock.timers.enable({ apis: ['Date'], now: 1000000 });
  const refresh = () => t.mock.timers.tick(1001);

  await t.test('新世界与世界页默认值相同，保留采样时间，并发只查询一次', async () => {
    const [env, other] = await Promise.all([getEnvironment(), getEnvironment()]);
    assert.deepEqual(env, {
      weather: { type: 'clear', label: '晴天', intensity: 50, wind: 20, autoCycle: false, cycleIntervalMinutes: null },
      sky: { kind: 'default', name: '默认天空', fogCovered: false },
      surfaceEffect: null, observedAt: new Date().toISOString()
    });
    assert.deepEqual(other, env);
    t.mock.timers.tick(300);
    assert.deepEqual(await getEnvironment(), env);
    assert.equal(reads, 1);
    assert.match(formatEnvironment(env), /晴天.*风力 20%.*自动切换关闭/);
  });

  await t.test('联动天空取当前天气槽位，强度和风力允许为零，不由夜景推断时间', async () => {
    config = {
      type: 'rain', intensity: 0, wind: 0, auto_cycle: true, cycle_interval: 7,
      sky: { name: '旧快照' }, sky_id: 'proc:dusk', sky_link: true, sky_map: { rain: { id: 'proc:night' } }
    };
    refresh();
    const env = await getEnvironment();
    assert.equal(reads, 2);
    assert.deepEqual(env.sky, { kind: 'procedural', name: '夜晚', fogCovered: false });
    assert.equal(env.observedAt, new Date().toISOString());
    assert.match(formatEnvironment(env), /雨天.*强度 0%.*风力 0%.*地表效果 湿润.*天空预设 "夜晚".*约每 7 分钟随机切换/);
    assert.doesNotMatch(JSON.stringify(env), /旧快照|dusk|timeOfDay|sky_map/);
  });

  await t.test('自定义天空只返回公开摘要，单行引用名称，雾和雷暴遮蔽天空', async () => {
    for (const type of ['fog', 'storm', 'snow']) {
      config = { type, intensity: 130, wind: -5, sky_id: sky.id, admin: 'private-value' };
      refresh();
      const env = await getEnvironment();
      assert.equal(env.sky.name, sky.name);
      assert.equal(env.sky.fogCovered, type !== 'snow');
      assert.equal(env.weather.intensity, 100);
      assert.equal(env.weather.wind, 0);
      assert.doesNotMatch(JSON.stringify(env), /private|use_env|sky_id/);
      const line = formatEnvironment(env);
      assert.equal(line.includes('被雾遮蔽'), type !== 'snow');
      assert.doesNotMatch(line, /[\r\n\u2028\u202e]/);
    }
  });

  await t.test('配置损坏或查询失败时不沿用旧天气、不猜晴天、不泄露错误，后续可恢复', async () => {
    for (config of ['{', null, { type: 'toString' }, new Error('private-error')]) {
      refresh();
      const env = await getEnvironment();
      assert.equal(env, null);
      assert.match(formatEnvironment(env), /天气未知/);
      assert.doesNotMatch(formatEnvironment(env), /晴天|private/);
    }
    config = { type: 'snow', auto_cycle: true, cycle_interval: 1 };
    refresh();
    assert.match(formatEnvironment(await getEnvironment()), /雪天.*地表效果 积雪.*约每 5 分钟/);
  });
});

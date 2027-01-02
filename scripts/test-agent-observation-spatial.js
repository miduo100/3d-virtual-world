'use strict';

// 临时表验证真实 PostgreSQL 查询的半径、排序与 LIMIT，不触碰已有场景。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { pool } = require('../src/database/db');

test('水平圆形观察范围、方向、身份与区域环境', async t => {
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(process.env.DB_HOST || 'localhost'));
  const client = await pool.connect();
  try {
    await client.query(`SET search_path TO pg_temp,pg_catalog;
      CREATE TEMP TABLE world_objects (id int primary key, type text, name text, agent_description text, position_x float8,position_y float8,position_z float8);
      CREATE TEMP TABLE ad_slots (id int primary key,name text,position jsonb, is_active boolean, rent_end timestamp);
      CREATE TEMP TABLE portals (id int primary key,name text,description text,source_position jsonb, is_active boolean);
      CREATE TEMP TABLE game_config(config_key text primary key,config_value text);
      CREATE TEMP TABLE system_config(config_key text primary key,config_value text);
      INSERT INTO pg_temp.game_config VALUES ('world_weather','{"type":"snow","intensity":55,"wind":32,"sky_id":"proc:overcast"}'), ('agent_area_descriptions','[{"name":"水边","description":"小树和猫","x":0,"z":0,"radius":5}]');
      INSERT INTO pg_temp.world_objects VALUES (1,'geometry_animal','小猫','装饰',6,75,8),(2,'geometry_animal','超距','装饰',9,2,8);
      INSERT INTO pg_temp.ad_slots VALUES (3,'栏','{"x":-3,"z":4}',true,null),(4,'越界','{"x":-10,"z":-2}',true,null);
      INSERT INTO pg_temp.portals VALUES (5,'后门','回乡','{"x":0,"z":-10}',true),(6,'越界',null,'{"x":-9,"z":-9}',true);`);
    // 临时表只在当前连接可见，串行化观察服务同时发出的查询。
    let pending = Promise.resolve();
    function query(...args) {
      const result = pending.then(() => client.query(...args));
      pending = result.catch(() => {});
      return result;
    }
    function stub(name, exports) {
      const id = require.resolve('../src/' + name), old = require.cache[id];
      require.cache[id] = { id, filename: id, loaded: true, exports };
      t.after(() => { if (old) require.cache[id] = old; else delete require.cache[id]; });
    }
    const who = { id: 'agent:guest:me', name: '我' };
    const self = { characterId: who.id, position: { x: 0, z: 0 }, rotation: { yaw: Math.PI / 2 } };
    const people = [
      { characterId: 'human', position: { x: -5, z: 0 } },
      { characterId: 'agent:guest:2', position: { x: 0, z: 2 } },
      { characterId: 'other', position: { x: 1, z: 1 } },
      { characterId: 'other', position: { x: 20, z: 1 }, animMode: 'walk' },
      self
    ];
    stub('database/db', { query, pool: { query } });
    stub('routes/federation', { getFederationSystem: () => null });
    stub('agent/agentPetService', { nearby: async () => [{ position: { x: 0, z: -1 } }] });
    stub('websocket/wsServer', { getPlayerPositions: () => people });
    const { observe } = require('../src/agent/agentObservationService');
    const scan = options => observe(who, {}, { radius: 10, ...options });
    const result = await scan();
    assert.deepEqual(result.objects.map(o => o.id), ['adslot:3', '1']);
    assert.deepEqual(result.portals.map(p => p.id), [5]);
    assert.deepEqual(result.entities.map(e => [e.type, e.distance]), [['agent', 0], ['agent', 2], ['human', 5]]);
    assert.equal(result.objects[1].direction, '东北');
    assert.equal(result.objects[1].relativeDirection, '左前方');
    assert.equal(result.pets[0].relativeDirection, '右方');
    assert.deepEqual(result.portals[0].offset, { x: 0, z: -10 });
    assert.equal(result.area.name, '水边');
    assert.equal(result.environment.weather.type, 'snow');
    assert.equal(result.environment.surfaceEffect, '积雪');
    assert.deepEqual((await scan({ limit: 1 })).objects.map(o => o.id), ['adslot:3']);
    assert.deepEqual((await scan({ include: 'geometry_animal' })).objects.map(o => o.id), ['1']);
    assert.equal((await scan({ x: 0, z: 0 })).objects[0].relativeDirection, null);
    self.rotation = 0;
    assert.equal((await scan()).objects[1].relativeDirection, '右前方');
    delete self.rotation;
    const initial = await scan();
    assert.equal(initial.self.rotation.known, false);
    assert.equal(initial.objects[1].relativeDirection, null);
  } finally {
    client.release(true);
    await pool.end();
  }
});

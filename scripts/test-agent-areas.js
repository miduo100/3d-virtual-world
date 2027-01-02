'use strict';

// Only fixture tables on one local connection. No production config, admin account or MCP token is used.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { pool } = require('../src/database/db');

test('area editor, visitor disclosure, match order, revision and audit', async () => {
  const expected = { '3010': 'genesis_aigame', '3002': 'virtual_world' }[process.env.PORT];
  assert.ok(expected && process.env.DB_NAME === expected);
  assert.ok(['localhost', '127.0.0.1', '::1'].includes(process.env.DB_HOST || 'localhost'));
  const client = await pool.connect();
  const query = client.query.bind(client);
  let server;
  try {
    await query(`SET search_path TO pg_temp, pg_catalog;
      CREATE TEMP TABLE game_config (config_key text PRIMARY KEY, config_value text, updated_at timestamp);
      CREATE TEMP TABLE mcp_admin_log (site text, admin_id int, token_id uuid, action text, status text, approval_id uuid)`);
    const fixture = { query, connect: async () => ({ query, release() {} }) };
    require.cache[require.resolve('../src/database/db')].exports = { pool: fixture, query };
    require.cache[require.resolve('../src/routes/federation')] = {
      exports: { getFederationSystem: () => ({ worldId: 'area-test' }) }
    };
    process.env.ADMIN_JWT_SECRET = 'fixture-only';
    const service = require('../src/agent/agentAreaService');
    const center = require('../src/routes/mcpAdmin/center')(new Map());
    const app = express();
    app.use(express.json());
    app.use('/areas-test', (req, res, next) => {
      if (req.get('authorization') !== 'fixture') return res.sendStatus(401);
      req.adminUser = { id: 1 };
      next();
    }, center);
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    const url = 'http://127.0.0.1:' + server.address().port + '/areas-test/areas';
    async function request(body, status = 200, headers = {}) {
      const response = await fetch(url, {
        method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
        headers: { 'Content-Type': 'application/json', authorization: 'fixture', ...headers }
      });
      assert.equal(response.status, status);
      return response.headers.get('content-type')?.includes('json') ? response.json() : null;
    }
    const point = { x: 0, z: 0 };
    assert.equal(await service.getArea(point), null);
    assert.equal(service.formatArea(null), '');
    const region = { ...point, radius: 50, name: '广场', description: '中心水池' };
    const area = { ...point, radius: 5, name: '水边', description: '石桥\n石阶\u202e' };
    const second = { ...area, x: 4, name: '茶馆' };
    const initial = await request();
    assert.deepEqual(initial.areas, []);
    const save = { areas: [region, area, second], revision: initial.revision };
    await request(save, 401, { authorization: '' });
    await request(save, 403, { origin: 'https://invalid.example' });
    for (const invalid of [{ name: ' ' }, { description: 'a'.repeat(501) }, { x: null },
      { z: '1' }, { radius: 0 }, { radius: 10001 }, { private: 'hidden' }]) {
      await request({ ...save, areas: [{ ...region, ...invalid }] }, 400);
    }
    await request({ ...save, areas: Array(initial.maxAreas + 1).fill(region) }, 400);
    await request(save);
    await request(save, 409);
    const match = await service.getArea(point);
    assert.deepEqual(match, { name: '水边', description: '石桥 石阶' });
    assert.match(service.formatArea(match), /【所在区域】.*水边.*石桥 石阶/);
    assert.equal((await service.getArea({ x: 3, z: 0 })).name, '茶馆');
    assert.equal((await service.getArea({ x: 0, z: -5 })).name, '水边');
    assert.equal((await service.getArea({ x: 0, z: -5.01 })).name, '广场');
    assert.equal(await service.getArea({ x: 40, z: 40 }), null);
    const saved = await request();
    await request({ areas: [region], revision: saved.revision });
    assert.equal((await service.getArea(point)).name, '广场');
    await request({ areas: [], revision: saved.revision }, 409);
    await request({ areas: [], revision: (await request()).revision });
    assert.equal(await service.getArea(point), null);
    assert.equal((await query('SELECT * FROM pg_temp.mcp_admin_log')).rowCount, 3);
    await query("UPDATE pg_temp.game_config SET config_value='invalid'");
    service.invalidate();
    assert.equal(await service.getArea(point), null);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    client.release(true);
    await pool.end();
  }
});

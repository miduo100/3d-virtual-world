'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

// Exercise the actual discovery handlers without opening a port or connecting to a database.
test('public discovery links, guest MCP access and project source', async t => {
  const config = { agentEnabled: true };
  let configured = true;
  const world = { worldName: 'Example', worldUrl: 'http://localhost:3010' };
  function stub(path, exports) {
    const filename = require.resolve(path);
    const previous = require.cache[filename];
    require.cache[filename] = { id: filename, filename, loaded: true, exports };
    t.after(() => {
      if (previous) require.cache[filename] = previous;
      else delete require.cache[filename];
    });
  }
  stub('../src/agent/agentAuth', { isConfigured: () => configured });
  stub('../src/agent/agentConfigService', { getConfig: async () => config });
  stub('../src/routes/federation', { getFederationSystem: () => world });
  const router = require('../src/routes/agent/meta');
  t.after(() => { delete require.cache[require.resolve('../src/routes/agent/meta')]; });

  async function discover(headers) {
    const req = { headers, url: '/capabilities', method: 'GET' };
    const doc = await router.buildWellKnown(req);
    const capabilities = await new Promise((resolve, reject) => {
      router.handle(req, { json: resolve, status: () => ({ json: reject }) }, reject);
    });
    for (const key of ['mcp', 'mcpGuide', 'llms', 'sourceGuide']) {
      assert.equal(capabilities.endpoints[key], doc.endpoints[key]);
    }
    for (const key of ['mcp', 'source', 'actions', 'tiers']) assert.deepEqual(capabilities[key], doc[key]);
    return doc;
  }

  const doc = await discover({
    host: 'localhost:3010',
    'x-forwarded-host': 'world.example, localhost:3010',
    'x-forwarded-proto': 'https, http'
  });
  assert.equal(doc.endpoints.mcp, 'https://world.example/mcp');
  assert.equal(doc.endpoints.llms, 'https://world.example/llms.txt');
  assert.equal(doc.endpoints.mcpGuide, 'https://world.example/agents/#mcp');
  assert.equal(doc.endpoints.sourceGuide, 'https://world.example/agents/#source');
  assert.equal(doc.endpoints.websocket, 'wss://world.example/ws/agent');
  assert.equal(doc.mcp.enabled, true);
  assert.equal(doc.mcp.transport, 'streamable-http');
  assert.equal(doc.mcp.tier, 'guest-pull');
  assert.equal(doc.mcp.requiresApiKey, false);
  assert.equal(doc.mcp.canManageWorld, false);
  assert.ok(doc.mcp.handshake.includes('tools/list'));
  assert.ok(doc.mcp.suggestedTools.includes('world_discover'));
  const repo = 'https://github.com/miduo100/3d-virtual-world';
  assert.equal(doc.source.repository, repo);
  assert.equal(doc.source.cloneUrl, repo + '.git');
  assert.equal(doc.source.downloadZip, repo + '/archive/refs/heads/master.zip');

  world.worldUrl = 'http://localhost:3002';
  const staging = await discover({ host: '127.0.0.1:3010' });
  assert.equal(staging.world.url, 'http://127.0.0.1:3010');
  assert.equal(staging.endpoints.mcp, 'http://127.0.0.1:3010/mcp');
  assert.equal(staging.endpoints.websocket, 'ws://127.0.0.1:3010/ws/agent');
  world.worldUrl = 'https://world.example';
  config.agentEnabled = false;
  const disabled = await discover({ host: 'localhost:3010' });
  assert.equal(disabled.endpoints.mcp, world.worldUrl + '/mcp');
  assert.equal(disabled.mcp.enabled, false);
  config.agentEnabled = true;
  configured = false;
  assert.equal((await discover({ host: 'localhost:3010' })).mcp.enabled, false);
});

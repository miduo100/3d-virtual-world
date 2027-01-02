// node --test scripts/test-site-filings.js
// Exercise the API and home page together. All DB fixtures are transaction-local.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');
const { normalizeFilings } = require('../src/services/siteFilings');

const empty = { icp_number: '', icp_url: '', police_number: '', police_url: '' };
test('only allow plain labels and absolute HTTP(S) links on public reads', () => {
  assert.deepEqual(normalizeFilings({ unrelated: 'hidden', icp_url: 'https://example.org/' }), empty);
  assert.deepEqual(normalizeFilings({ police_number: '<script>1</script>' }), empty);
  for (const url of ['javascript:foo', 'data:text/html,abc', '//example.org', 'https://', 'http:///bad',
    'http://user:pass@example.org', 'https://example.org/"', 'https://ex ample.org', 'https://x/' + 'x'.repeat(2048)]) {
    const data = { icp_number: 'ICP', icp_url: url };
    assert.deepEqual(normalizeFilings(data), { ...empty, icp_number: 'ICP' });
    assert.throws(() => normalizeFilings(data, { strict: true }), TypeError);
  }
});

test('filings API, permissions, storage, immediate home page update and clearing', async t => {
  const db = require('../src/database/db');
  const client = await db.pool.connect();
  const query = client.query.bind(client);
  let server;
  try {
    await query('BEGIN');
    await query('SET LOCAL search_path = pg_temp');
    await query(`
      CREATE TEMP TABLE system_config (config_key text PRIMARY KEY, config_value text, description text, updated_at timestamp);
      INSERT INTO system_config VALUES ('world_name','preserve me'), ('unrelated','hidden');
      CREATE TEMP TABLE admin_users (id int, username text, email text, full_name text, is_active boolean);
      INSERT INTO admin_users VALUES (1, 'fixture', '', '', true);
    `);
    db.query = query;
    // Don't run the unrelated sky module's startup migration.
    const sky = require.resolve('../src/routes/sky');
    require.cache[sky] = { id: sky, filename: sky, loaded: true, exports: {} };
    process.env.ADMIN_JWT_SECRET = require('node:crypto').randomUUID();
    const { generateAdminToken } = require('../src/middleware/adminAuth');
    const token = generateAdminToken({ id: 1, username: 'fixture' });
    const app = express();
    app.use(express.json());
    app.use('/api/config', require('../src/routes/config'));
    app.get('/', require('../src/services/seoHtmlInjector').handler);
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port;
    const endpoint = base + '/api/config/filings';
    const get = async () => (await fetch(endpoint)).json();
    const home = async () => {
      const html = await (await fetch(base)).text();
      assert.doesNotMatch(html, /<!-- SITE_FILINGS -->/);
      return html.match(/<div class="guide-filings">([\s\S]*?)<\/div>/)?.[1] ?? '';
    };
    const put = async (body, status = 200, loggedIn = true) => {
      const res = await fetch(endpoint, {
        method: 'PUT', body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json', ...(loggedIn ? { Authorization: 'Bearer ' + token } : {}) }
      });
      assert.equal(res.status, status);
      if (status === 200) assert.equal((await res.json()).success, true);
    };
    await t.test('empty by default, rejects unauthenticated and invalid writes', async () => {
      assert.deepEqual(await get(), empty);
      assert.equal(await home(), '');
      await put({ icp_number: 'ICP' }, 401, false);
      await put({}, 400);
      await put({ icp_number: ['ICP'] }, 400);
      await put({ icp_number: '<img src=x>' }, 400);
      await put({ police_number: '1'.repeat(81) }, 400);
      await put({ icp_number: 'ICP', police_number: '123', police_url: 'javascript:bad' }, 400);
      assert.deepEqual(await get(), empty);
    });
    await t.test('each pair is independent and the public HTML updates on save', async () => {
      await put({ icp_number: '  京ICP备00000000号-1  ', world_name: 'unrelated edit' });
      assert.deepEqual(await get(), { ...empty, icp_number: '京ICP备00000000号-1' });
      assert.equal(await home(), '<span>京ICP备00000000号-1</span>');
      const police = { police_number: '京公网安备 00000000000000 号', police_url: 'https://beian.mps.gov.cn/#/query/webSearch?code=00000000000000' };
      await put(police);
      assert.deepEqual(await get(), { ...empty, ...police, icp_number: '京ICP备00000000号-1' });
      const html = await home();
      assert.ok(html.includes('href="' + police.police_url + '"'));
      assert.match(html, /rel="noopener noreferrer"/);
      assert.match(html, /京ICP备00000000号-1/);
      await put({ icp_number: 'A & B', icp_url: ' https://example.org/?a=1&b=2 ', police_number: '  ' });
      const escaped = await home();
      assert.match(escaped, /A &amp; B/);
      assert.match(escaped, /a=1&amp;b=2/);
      assert.doesNotMatch(escaped, /公安|公网安备|mps\.gov/);
      await put({ icp_number: '', icp_url: 'https://example.org/' });
      assert.deepEqual(await get(), empty);
      assert.equal(await home(), '');
      assert.equal((await query("SELECT config_value FROM system_config WHERE config_key='world_name'")).rows[0].config_value, 'preserve me');
    });
  } finally {
    if (server) server.close();
    await query('ROLLBACK');
    client.release();
    await db.pool.end();
  }
});

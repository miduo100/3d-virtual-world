// node --test scripts/test_federation_travel_frontend.cjs
// 在隔离的虚拟窗口里运行实际浏览器脚本。所有请求都在内存中处理。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname, '../public', file), 'utf8');
const ticket = 'ft1_' + 'A'.repeat(43);
const remote = { success: true, targetUrl: 'https://peer.test', teleportToken: ticket };
const legacy = { homeWorldApiUrl: 'http://home.test', homeWorldUserId: 'home-id', homeWorldToken: 'home-session' };
const ok = body => Response.json(body);

function browser(href = 'https://source.test/', initial = {}) {
  const storage = data => Object.assign(Object.create({
    getItem(k) { return this[k] ?? null; },
    setItem(k, v) { this[k] = String(v); },
    removeItem(k) { delete this[k]; }
  }), data);
  const location = new URL(href);
  const calls = [];
  const notices = [];
  const scope = {
    location, calls, notices, URL, URLSearchParams, AbortController, AbortSignal, setTimeout, clearTimeout, atob,
    CONFIG: { API_BASE: location.origin + '/api' },
    localStorage: storage({ userId: 'local-id', token: 'local-session', selectedTemplateId: 'test', ...initial }),
    sessionStorage: storage({}),
    history: { replaceState(_, __, value) { location.href = value; } },
    document: { readyState: 'loading', addEventListener() {}, getElementById() {} },
    console: { log() {}, warn() {}, error() {} },
    confirm: () => false,
    UI: { showNotification: (...args) => notices.push(args), addChatMessage: (...args) => notices.push(args) },
    PlayerText: { locale: () => 'zh-CN', message: s => s, t: s => s, content: (_, name) => name },
    THREE: { Vector3: class {}, Ray: class {}, Euler: class {} },
    GAME_STATE: { userId: 'local-id', characterId: 'local-character' },
    async fetch(url, options) {
      calls.push({ url: new URL(url, location), options });
      return scope.respond(calls.at(-1));
    }
  };
  scope.window = scope;
  vm.createContext(scope);
  for (const script of ['federationTravel', 'api', 'portalLocale', 'portalManager', 'federationUI', 'player']) {
    vm.runInContext(read('js/' + script + '.js'), scope, { filename: script });
  }
  scope.portals = vm.runInContext('PortalManager', scope);
  scope.travel = scope.FederationTravel;
  return scope;
}

test('signed trip sends only the local Authorization header to the source and only a short code in the fragment', async () => {
  const w = browser();
  w.respond = () => ok(remote);
  await w.portals.teleportToRemotePortal('one', { target_world_url: 'http://peer.test' });
  assert.equal(w.calls[0].url.pathname, '/api/federation/entry');
  assert.equal(w.calls[0].options.credentials, 'omit');
  const { url, options } = w.calls[1];
  assert.equal(url.href, 'https://source.test/api/federation/teleport/generate');
  assert.equal(options.headers.Authorization, 'Bearer local-session');
  assert.equal(options.redirect, 'error');
  assert.equal(JSON.parse(options.body).portalId, 'one');
  assert.equal(JSON.parse(options.body).context.characterConfig.templateRef.templateId, 'test');
  assert.doesNotMatch(options.body, /inventoryInfo|local-session|home-session/);
  assert.equal(w.location.href, 'https://peer.test/?teleport=true#token=' + ticket);
  const peer = browser(w.location.href);
  assert.equal(peer.location.href, 'https://peer.test/');
  assert.equal(peer.travel.takeArrival(), ticket);
  assert.equal(peer.travel.takeArrival(), null);
  assert.equal(browser('https://peer.test/?teleport=true&token=old').travel.takeArrival(), 'old');
  assert.throws(() => peer.travel.destination({ ...remote, teleportToken: 'local-session' }));
  assert.throws(() => peer.travel.destination({ ...remote, targetUrl: 'http://peer.test' }));
});

test('HTTP source confirms anonymous navigation through the same resolver for the panel and physical portal', async () => {
  const w = browser('http://source.test/');
  w.respond = () => ok({ success: true, targetUrl: 'http://peer.test' });
  assert.equal(await w.travel.travel({ targetWorldId: 'peer-id' }), false);
  assert.equal(w.location.hostname, 'source.test');
  assert.equal(w.calls[0].url.searchParams.get('worldId'), 'peer-id');
  w.confirm = () => true;
  await w.Player.prototype.teleportThroughPortal.call({}, 'one', { portalType: 'remote', targetWorldUrl: 'http://peer.test' });
  assert.equal(w.location.href, 'http://peer.test/');
  assert.equal(w.calls.length, 2);
  for (const { url, options } of w.calls) {
    assert.equal(url.pathname, '/api/federation/entry');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.headers, undefined);
  }
});

const peer = { worldId: 'w4', worldUrl: 'http://peer.test:3002', identityChanged: false };
const oldEntry = { success: true, targetUrl: peer.worldUrl, travelVersion: 2, legacyAccount: true };
const oldTrip = { ...oldEntry, guestOnly: false, inventorySync: false, teleportToken: 'header.payload.signature' };

test('HTTPS to a verified older HTTP world keeps the account and model, only after one consent', async () => {
  for (const locale of ['zh-CN','en-US']) {
    const w = browser();
    w.PlayerText.locale = () => locale;
    w.respond = ({url}) => ok(url.pathname.endsWith('/entry') ? oldEntry : oldTrip);
    assert.equal(await w.travel.travel({ targetWorldId: peer.worldId }), false);
    assert.equal(w.calls.length, 1);
    assert.equal(w.calls[0].url.searchParams.get('account'), '1');
    assert.equal(w.calls[0].options.credentials, 'omit');
    const warnings = [];
    w.confirm = msg => !!warnings.push(msg);
    const ui = vm.runInContext('Object.create(FederationUI.prototype)', w);
    await ui.performTeleport(peer.worldId, 'Peer', null);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], locale === 'en-US' ? /account.*model.*inventory.*rewards/ : /携带账号和角色模型.*当地背包.*奖励只存当地/);
    assert.match(warnings[0], /HTTP.*(邮箱|email)/);
    const { url, options } = w.calls.at(-1);
    assert.equal(url.href, 'https://source.test/api/federation/teleport/generate');
    assert.equal(JSON.parse(options.body).allowLegacyAccount, true);
    assert.equal(JSON.parse(options.body).context.characterConfig.templateRef.templateId, 'test');
    assert.equal(w.location.href, peer.worldUrl + '/?teleport=true&token=' + oldTrip.teleportToken);
    assert.doesNotMatch(w.location.href, /local-session|home-session/);
  }
});

test('old worlds accept teleport at the trusted entry, including a root-only site with no /world', async () => {
  for (const targetUrl of ['http://dove.test', 'http://world.test:3005/', 'https://peer.test/world', 'http://world.test:3002/entry/']) {
    const w = browser();
    w.confirm = () => true;
    w.respond = ({url}) => ok({ ...(url.pathname.endsWith('/entry') ? oldEntry : oldTrip), targetUrl });
    assert.equal(await w.travel.travel({ targetWorldId: 'trusted' }), true);
    assert.equal(w.location.href, new URL(targetUrl).href + '?teleport=true&token=' + oldTrip.teleportToken);
    assert.ok(w.calls.every(c => c.url.origin === 'https://source.test'));
  }
});

test('legacy query is forbidden without consent, on destination change and for unrelated tickets', async () => {
  const w = browser();
  const inbound = browser('http://source.test/?teleport=true&token=' + oldTrip.teleportToken);
  assert.equal(inbound.location.href, 'http://source.test/');
  assert.equal(inbound.travel.takeArrival(), oldTrip.teleportToken);
  assert.equal(inbound.travel.takeArrival(), null);
  w.confirm = () => true;
  assert.throws(() => w.travel.destination(oldTrip));
  for (const change of [{ legacyAccount: false }, { guestOnly: true }, { inventorySync: true },
    { teleportToken: ticket }, { teleportToken: 'local-session' }, { targetUrl: 'http://changed.test' }]) {
    w.respond = ({url}) => ok(url.pathname.endsWith('/entry') ? oldEntry : { ...oldTrip, ...change });
    await assert.rejects(w.travel.travel({ targetWorldId: peer.worldId }));
    assert.equal(w.location.href, 'https://source.test/');
  }
});

test('a confirmed HTTPS home visit can request a legacy item view and resume the original local login', async () => {
  for (const locale of ['en-US', 'zh-CN']) {
    const w = browser();
    w.PlayerText.locale = () => locale;
    const messages = [];
    w.confirm = msg => !!messages.push(msg);
    w.respond = ({ url }) => ok(url.pathname.endsWith('/entry') ?
      { ...oldEntry, legacyViewOrigin: 'https://source.test' } :
      { ...oldTrip, legacyInventoryView: true, legacyViewWorldId: peer.worldId, legacyBagCopy: true });
    await w.travel.travel({ targetWorldId: peer.worldId });
    assert.equal(messages.length, 1);
    assert.match(messages[0], /30 (分钟|minutes)/);
    assert.match(messages[0], locale === 'en-US'
      ? /home inventory.*stored there first.*not appear at home immediately.*same tab.*30 minutes.*copies.*issuing world/
      : /家园背包.*新券先存当地.*不会立即增加.*30 分钟.*同一标签页.*直接传回家园.*个人背包.*外站券码副本.*发放世界/);
    assert.equal(w.location.pathname, '/');
    assert.equal(JSON.parse(w.calls.at(-1).options.body).allowLegacyInventoryView, true);
    assert.equal(JSON.parse(w.calls.at(-1).options.body).allowLegacyBagCopy, true);
    assert.equal(JSON.parse(w.sessionStorage.legacyBagVisit).copy, true);
    assert.equal(JSON.parse(w.sessionStorage.legacyBagVisit).origin, 'https://source.test');
    assert.doesNotMatch(w.location.href, /legacyBag|collectLegacy|local-session/i);
    assert.doesNotMatch(w.sessionStorage.legacyBagVisit, /local-session|header.payload/);
    const returning = browser();
    const arrival = { user: { id: 'local-id' }, inventoryInfo: { legacyAccount: true, homeWorldId: peer.worldId } };
    const resume = async (localLogin, id, info = arrival) => {
      returning.sessionStorage.legacyBagVisit = w.sessionStorage.legacyBagVisit;
      returning.respond = ({ url, options }) => {
        assert.equal(url.href, 'https://source.test/api/auth/me');
        assert.equal(options.headers.Authorization, 'Bearer local-session');
        assert.equal(options.redirect, 'error');
        return ok({ success: true, localLogin, user: { id } });
      };
      return returning.travel.homeLoginOnReturn(info);
    };
    assert.equal(await resume(true, 'local-id', { ...arrival, user: { id: 'another' } }), null);
    assert.equal(await resume(true, 'local-id', { ...arrival, inventoryInfo: { legacyAccount: true, homeWorldId: 'unknown' } }), null);
    assert.equal(returning.calls.length, 0);
    assert.equal(await resume(false, 'local-id'), null);
    assert.equal(await resume(true, 'wrong-id'), null);
    assert.equal(await resume(true, 'local-id'), 'local-session');
    assert.equal(await returning.travel.homeLoginOnReturn(arrival), null);
  }
});

test('HTTP home to an old HTTP root requests the view only after confirmation and resumes only at the same origin', async () => {
  const origin = 'http://source.test';
  const w = browser(origin + '/world');
  w.respond = ({ url }) => ok(url.pathname.endsWith('/entry') ?
    { ...oldEntry, legacyViewOrigin: origin } :
    { ...oldTrip, legacyInventoryView: true, legacyViewWorldId: peer.worldId, legacyBagCopy: true });
  assert.equal(await w.travel.travel({ targetWorldId: peer.worldId }), false);
  assert.equal(w.calls.length, 1);
  assert.equal(w.sessionStorage.legacyBagVisit, undefined);
  const messages = [];
  w.confirm = message => !!messages.push(message);
  assert.equal(await w.travel.travel({ targetWorldId: peer.worldId }), true);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /30 分钟.*家园背包/);
  assert.match(messages[0], /HTTP 未加密/);
  assert.equal(w.location.href, peer.worldUrl + '/?teleport=true&token=' + oldTrip.teleportToken);
  const sent = JSON.parse(w.calls.at(-1).options.body);
  assert.equal(sent.allowLegacyInventoryView, true);
  assert.equal(sent.allowLegacyBagCopy, true);
  assert.equal(sent.allowLegacyAccount, true);
  assert.doesNotMatch(JSON.stringify(sent), /local-session|inventoryInfo|homeWorldToken/);
  const marker = w.sessionStorage.legacyBagVisit;
  assert.equal(JSON.parse(marker).origin, origin);
  assert.doesNotMatch(marker, /local-session|header.payload/);
  const arrival = { user: { id: 'local-id' }, inventoryInfo: { legacyAccount: true, homeWorldId: peer.worldId } };
  for (const destination of [origin, origin + ':3002', 'https://source.test', 'http://other.test']) {
    const b = browser(destination);
    b.sessionStorage.legacyBagVisit = marker;
    b.respond = () => ok({ success: true, localLogin: true, user: { id: 'local-id' } });
    assert.equal(await b.travel.homeLoginOnReturn(arrival), destination === origin ? 'local-session' : null);
    assert.equal(b.calls.length, destination === origin ? 1 : 0);
    if (b.calls.length) {
      assert.equal(b.calls[0].url.href, origin + '/api/auth/me');
      assert.equal(b.calls[0].options.mode, 'same-origin');
      assert.equal(b.calls[0].options.redirect, 'error');
    }
  }
});

test('legacy view is not requested for mismatched origins, old preflight or managed visitors', async () => {
  const visitor = { managedInventoryOwner: 'local-id' };
  for (const [url, legacyViewOrigin, initial] of [
    ['http://source.test', 'https://source.test'],
    ['https://other.test', 'https://source.test'],
    ['https://source.test', 'https://source.test', visitor],
    ['http://source.test', 'http://source.test', { ...visitor, managedTravelUntil: Math.floor(Date.now() / 1000) + 60 }],
    ['http://source.test:8080', 'http://source.test'],
    ['http://source.test', null]
  ]) {
    const w = browser(url, initial);
    const warnings = [];
    w.confirm = text => !!warnings.push(text);
    w.respond = ({ url }) => ok(url.pathname.endsWith('/entry') ? { ...oldEntry, legacyViewOrigin } : oldTrip);
    await w.travel.travel({ targetWorldId: peer.worldId });
    assert.equal(JSON.parse(w.calls.at(-1).options.body).allowLegacyInventoryView, false);
    assert.equal(JSON.parse(w.calls.at(-1).options.body).allowLegacyBagCopy, undefined);
    assert.equal(w.sessionStorage.legacyBagVisit, undefined);
    assert.match(warnings[0], /当地背包.*HTTPS.*直接登录/);
  }
});

test('a failed home view reports local-only inventory without blocking account transfer or reusing a previous visit', async () => {
  for (const locale of ['zh-CN', 'en-US']) {
    const w = browser();
    w.PlayerText.locale = () => locale;
    w.sessionStorage.legacyBagVisit = 'stale';
    const alerts = [];
    w.confirm = () => true;
    w.alert = text => alerts.push(text);
    w.respond = ({ url }) => ok(url.pathname.endsWith('/entry') ?
      { ...oldEntry, legacyViewOrigin: 'https://source.test' } : { ...oldTrip, legacyInventoryView: false });
    assert.equal(await w.travel.travel({ targetWorldId: peer.worldId }), true);
    assert.equal(alerts.length, 1);
    assert.match(alerts[0], locale === 'en-US' ? /local inventory.*directly at home/ : /当地背包.*直接登录/);
    assert.equal(w.sessionStorage.legacyBagVisit, undefined);
    assert.equal(w.location.href, peer.worldUrl + '/?teleport=true&token=' + oldTrip.teleportToken);
  }
});

function oldServer(w, worlds = [peer], site = {}) {
  w.respond = ({ url }) => {
    switch (url.pathname) {
      case '/api/federation/entry': return Response.json({ error: 'Not found' }, { status: 404 });
      case '/api/federation/info': return ok({ success: true, world: { worldId: 'local', ...site } });
      case '/api/federation/worlds': return ok({ success: true, worlds });
      default: assert.fail(url.pathname);
    }
  };
}

test('updated panel with old HTTP backend visits only a confirmed, trusted world without any credentials', async () => {
  const w = browser('http://source.test/');
  oldServer(w);
  assert.equal(await w.travel.travel({ targetWorldId: 'w4' }), false);
  assert.equal(w.location.hostname, 'source.test');
  w.confirm = () => true;
  const ui = vm.runInContext('Object.create(FederationUI.prototype)', w);
  await ui.performTeleport('w4', 'World 4', null);
  assert.equal(w.location.href, 'http://peer.test:3002/');
  assert.equal(w.calls.length, 6);
  for (const { url, options } of w.calls) {
    assert.equal(url.origin, 'http://source.test');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.mode, 'same-origin');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers, undefined);
    assert.equal(options.body, undefined);
  }
  const portal = browser('http://source.test/');
  oldServer(portal);
  await portal.travel.visit('http://peer.test:3002/');
  assert.equal(portal.location.href, 'http://peer.test:3002/');
});

test('legacy guest lookup rejects other IDs, ports, ambiguous records, identity changes and mixed deployments', async () => {
  const w = browser('http://source.test/');
  w.confirm = () => true;
  for (const records of [[], [peer,peer], [{ ...peer, worldId: 'other' }], [{ ...peer, identityChanged: true }],
    [{ ...peer, status: 'offline' }], [{ ...peer, entrypoints: { policy: 'https' } }],
    [{ ...peer, worldUrl: 'http://peer.test/?token=secret' }], [{ ...peer, worldUrl: 'javascript:alert(1)' }]]) {
    oldServer(w, records);
    await assert.rejects(w.travel.travel({ targetWorldId: 'w4' }));
  }
  oldServer(w);
  await assert.rejects(w.travel.visit('http://peer.test:3005'), { code: 'WORLD_NOT_TRUSTED' });
  oldServer(w, [peer], { travelVersion: 1 });
  await assert.rejects(w.travel.visit(null, 'w4'), { code: 'LOCAL_UPDATE_REQUIRED' });
  assert.equal(w.location.href, 'http://source.test/');
});

test('authoritative errors block travel, old trusted public HTTP links are reachable from HTTPS without a ticket', async () => {
  for (const code of ['IDENTITY_CHANGED','WORLD_NOT_TRUSTED','WORLD_UNAVAILABLE','HTTPS_REQUIRED','FEDERATION_UNAVAILABLE']) {
    const w = browser('http://source.test/');
    w.respond = () => Response.json({ success: false, code }, { status: code === 'WORLD_NOT_TRUSTED' ? 404 : 503 });
    await assert.rejects(w.travel.visit(null, 'w4'), { code });
    assert.equal(w.calls.length, 1);
  }
  const secure = browser();
  oldServer(secure);
  await secure.travel.visit(null, 'w4');
  assert.equal(secure.calls.length, 3);
  assert.equal(secure.location.href, peer.worldUrl + '/');
  secure.confirm = () => true;
  assert.equal(secure.travel.destination({ success: true, targetUrl: peer.worldUrl, guestOnly: true }), peer.worldUrl + '/');
});

test('signed HTTP trips in both directions prompt before issuing a short code and keep the home inventory same-origin', async () => {
  const code = 'ft2_' + 'b'.repeat(43);
  for (const [source, target] of [['https://source.test',peer.worldUrl], ['http://source.test','https://peer.test'], ['http://source.test',peer.worldUrl]]) {
    const w = browser(source);
    w.respond = ({ url }) => ok({ success: true, targetUrl: target, travelVersion: 2,
      ...(!url.pathname.endsWith('/entry') && { teleportToken: code }) });
    assert.equal(await w.travel.travel({ targetWorldId: 'w4' }), false);
    assert.equal(w.calls.length, 1);
    w.confirm = message => /HTTP/.test(message);
    assert.equal(await w.travel.travel({ targetWorldId: 'w4' }), true);
    const post = w.calls.at(-1);
    assert.equal(post.url.origin, source);
    assert.equal(JSON.parse(post.options.body).travelVersion, 2);
    assert.equal(w.location.href, target + '/?teleport=true#token=' + code);
    const dest = browser(w.location.href);
    assert.equal(dest.location.href, target + '/');
    assert.equal(dest.travel.takeArrival(), code);
    assert.equal(dest.travel.takeArrival(), null);
    dest.travel.newSession({ managed: true, travelUntil: Math.floor(Date.now()/1000)+120 }, 'local-id');
    dest.respond = () => ok({ items: [] });
    await dest.travel.inventory();
    assert.equal(dest.calls[0].url.origin, target);
    assert.equal(dest.calls[0].url.pathname, '/api/inventory/bag/local-id');
    dest.localStorage.managedTravelUntil = '1';
    await assert.rejects(dest.travel.inventory(), /重新传送/);
  }
  assert.throws(() => browser('http://peer.test/?teleport=true#token='+ticket).travel.takeArrival());
  assert.equal(browser('http://peer.test/?teleport=true&token='+code).travel.takeArrival(), null);
});

test('a destination changed after confirmation is rejected and old peers allow an explicit visit without identity', async () => {
  const w = browser();
  w.confirm = () => true;
  w.respond = ({url}) => url.pathname.endsWith('/entry') ? ok({ ...remote, travelVersion: 2 }) : ok({ ...remote, targetUrl:'https://other.test' });
  await assert.rejects(w.travel.travel({ targetWorldId:'w4' }), { code:'WORLD_NOT_TRUSTED' });
  assert.equal(w.location.href, 'https://source.test/');
  w.respond = () => ok({ success:true, travelVersion:2, targetUrl:peer.worldUrl, guestOnly:true, reason:'peer-update' });
  let steps = 0;
  w.confirm = () => ++steps < 2;
  assert.equal(await w.travel.travel({ targetWorldId:'w4' }), false);
  assert.equal(w.location.href, 'https://source.test/');
  w.confirm = () => true;
  assert.equal(await w.travel.travel({ targetWorldId:'w4' }), true);
  assert.equal(w.location.href, peer.worldUrl+'/');
});

test('guest-only target never receives a ticket, even if included in the response', async () => {
  const w = browser();
  assert.equal(w.travel.destination({ ...remote, guestOnly: true }), null);
  w.confirm = () => true;
  assert.equal(w.travel.destination({ ...remote, guestOnly: true }), 'https://peer.test/');
  w.respond = () => ok({ success: true, targetUrl: 'https://peer.test' });
  await w.travel.visit('http://peer.test');
  assert.equal(w.location.href, 'https://peer.test/');
  assert.equal(w.calls[0].options.credentials, 'omit');
});

test('legacy HTTP home is upgraded only after an exact trusted HTTPS match, with no redirect or unsafe fallback', async () => {
  const w = browser(undefined, legacy);
  w.respond = ({ url }) => url.pathname.endsWith('/entry') ? ok({ success: true, targetUrl: 'https://home.test' }) : ok({ items: [] });
  await w.travel.inventory();
  assert.equal(w.calls[0].url.searchParams.get('secure'), '1');
  assert.equal(w.calls[0].options.headers, undefined);
  const { url, options } = w.calls[1];
  assert.equal(url.href, 'https://home.test/api/inventory/bag/home-id');
  assert.equal(options.redirect, 'error');
  assert.equal(options.credentials, 'omit');
  assert.equal(options.headers.Authorization, 'Bearer home-session');
  await assert.rejects(w.travel.travel({ targetWorldId: 'next' }), /重新传送/);
  await w.Player.prototype._autoPickDrop({ dropId: 'drop' });
  assert.match(w.notices[0][1], /重新传送/);
  assert.equal(w.calls.length, 2);
  for (const targetUrl of ['http://home.test', 'https://other.test', 'https://home.test:7443', 'https://home.test/a', 'https://me@home.test']) {
    const b = browser(undefined, legacy);
    b.respond = () => ok({ success: true, targetUrl });
    await assert.rejects(b.travel.inventory(), /重新传送/);
    assert.equal(b.calls.length, 1);
  }
  const http = browser('http://source.test/', legacy);
  await assert.rejects(http.travel.inventory(), /重新传送/);
  assert.equal(http.calls.length, 0);
});

test('an arrival clears previous account data, then reads and picks only through the current world', async () => {
  const w = browser(undefined, { ...legacy, federatedToken: 'old-token', gs_token_previous: 'old-scene' });
  w.travel.newSession({ managed: true }, 'local-id');
  assert.equal(w.localStorage.homeWorldToken, undefined);
  assert.equal(w.localStorage.federatedToken, undefined);
  assert.equal(w.localStorage.gs_token_previous, undefined);
  w.respond = ({ url }) => url.pathname.endsWith('/pick') ? ok({ pending: true, item: { rewardName: 'test' } }) : ok({ items: [] });
  await w.travel.inventory();
  await w.Player.prototype._autoPickDrop({ dropId: 'drop' });
  assert.match(w.notices[0][0], /待同步/);
  assert.deepEqual(w.calls.map(c => c.url.href), ['https://source.test/api/inventory/bag/local-id', 'https://source.test/api/inventory/drops/drop/pick']);
  w.respond = () => Response.json({ error: '无效的token' }, { status: 403 });
  w.AuthPrompt = { prompt: () => assert.fail('must not refresh a federated authorization into a local one') };
  await assert.rejects(w.travel.inventory(), /重新传送/);
  w.travel.newSession(null, 'local-id');
  assert.equal(w.travel.managed(), false);
});

function sceneWindow(w) {
  const replies = [];
  const child = { postMessage: m => replies.push(m) };
  const frame = { contentWindow: child, setAttribute() {}, style: {} };
  w.document.readyState = 'interactive';
  w.document.getElementById = id => id === 'gameFrame' ? frame : id === 'pf-main' ? null :
    { style: {}, addEventListener() {}, classList: { remove() {} } };
  w.i18n = { init: async () => {} };
  w.addEventListener = (name, handler) => { if (name === 'message') w.message = handler; };
  w.parent = w;
  w.setInterval = () => 1;
  w.setTimeout = fn => fn();
  w.document.createElement = () => ({ style: {}, remove() {} });
  w.document.body = { appendChild: el => w.notices.push(el.textContent) };
  return { child, frame, replies };
}

test('scene arrival and return use separate local credentials and never expose a pass to the work', async () => {
  const w = browser('https://source.test/play/park?teleport=true#token=' + ticket, legacy);
  const { child, frame, replies } = sceneWindow(w);
  const user = { id: 'new-id', username: 'Traveller' };
  w.respond = ({ url }) => {
    switch (url.pathname) {
      case '/api/scene/public/park': return ok({ scene: { enabled: true, appId: 'park', name: 'Park' } });
      case '/api/scene/teleport/receive': return ok({
        token: 'scene-session', mainToken: 'main-session', user, characterId: 'character',
        inventoryInfo: { managed: true }, arrival: { data: { flag: 1 } }
      });
      case '/api/scene/session': return ok({ user });
      case '/api/federation/entry': return ok({ success: true, targetUrl: remote.targetUrl, travelVersion: 2 });
      case '/api/scene/teleport/prepare': return ok({ ...remote, url: 'https://peer.test/?teleport=true#token=' + ticket });
      default: return ok({});
    }
  };
  vm.runInContext(read('js/playShell.js'), w);
  const tick = () => new Promise(resolve => setImmediate(resolve));
  await tick();
  assert.equal(frame.src, '/scenes/park/index.html');
  assert.equal(w.localStorage.token, 'main-session');
  assert.equal(w.localStorage.gs_token_park, 'scene-session');
  assert.equal(w.localStorage.homeWorldToken, undefined);
  for (const method of ['init', 'teleport.go']) {
    w.message({ source: child, data: { __genesis: 1, kind: 'rpc', id: 1, method, params: { worldId: 'peer-id' } } });
    await tick();
  }
  assert.equal(w.calls.at(-1).options.headers.Authorization, 'Bearer scene-session');
  assert.equal(replies[0].result.arrival.data.flag, 1);
  assert.equal(replies[1].ok, true);
  assert.doesNotMatch(JSON.stringify(replies), /ft1_|main-session|scene-session|home-session/);
  assert.equal(w.location.href, 'https://peer.test/?teleport=true#token=' + ticket);
  w.location.href = 'https://source.test/play/park';
  w.confirm = () => true;
  w.respond = ({url}) => ok(url.pathname.endsWith('/entry') ? { ...oldEntry, legacyViewOrigin: w.location.origin } :
    { ...oldTrip, legacyInventoryView: true, legacyViewWorldId: peer.worldId, legacyBagCopy: true });
  w.message({ source: child, data: { __genesis: 1, kind: 'rpc', id: 2, method: 'teleport.go', params: { worldId: 'w4' } } });
  await tick();
  const body = JSON.parse(w.calls.at(-1).options.body);
  assert.equal(body.allowLegacyAccount, true);
  assert.equal(body.allowLegacyBagCopy, undefined); // 当前玩家仍是外站来访，不能给出家园授权
  assert.equal(w.sessionStorage.legacyBagVisit, undefined);
  assert.equal(body.characterConfig.templateRef.templateId, 'test');
  assert.equal(w.location.href, peer.worldUrl + '/?teleport=true&token=' + oldTrip.teleportToken);
  assert.doesNotMatch(JSON.stringify(replies), /header.payload.signature|main-session|scene-session/);
});

test('已在家园直接登录的作品页只在确认后申请券码副本许可', async () => {
  const w = browser('https://source.test/play/park', { gs_token_park: 'scene-session' });
  const { child, replies } = sceneWindow(w);
  w.respond = ({ url }) => {
    switch (url.pathname) {
      case '/api/scene/public/park': return ok({ scene: { enabled: true, appId: 'park', name: 'Park' } });
      case '/api/scene/session': return ok({ user: { id: 'local-id' } });
      case '/api/federation/entry': return ok({ ...oldEntry, legacyViewOrigin: w.location.origin });
      case '/api/scene/teleport/prepare': return ok({
        ...oldTrip, legacyInventoryView: true, legacyViewWorldId: peer.worldId, legacyBagCopy: true
      });
      default: return ok({});
    }
  };
  vm.runInContext(read('js/playShell.js'), w);
  const tick = () => new Promise(resolve => setImmediate(resolve));
  await tick();
  for (const approved of [false, true]) {
    w.confirm = () => approved;
    w.message({ source: child, data: { __genesis: 1, kind: 'rpc', id: 1, method: 'teleport.go', params: { worldId: 'w4' } } });
    await tick();
    assert.equal(w.calls.at(-1).url.pathname, approved ? '/api/scene/teleport/prepare' : '/api/federation/entry');
    if (!approved) assert.equal(w.sessionStorage.legacyBagVisit, undefined);
  }
  const { options } = w.calls.at(-1);
  assert.equal(options.headers.Authorization, 'Bearer scene-session');
  assert.equal(JSON.parse(options.body).allowLegacyBagCopy, true);
  assert.equal(JSON.parse(w.sessionStorage.legacyBagVisit).copy, true);
  assert.doesNotMatch(JSON.stringify(replies), /local-session|scene-session|legacyBagCopy|signature/);
});

test('新版回家仅沿用本站已验证的同一账号登录', async () => {
  for (const origin of ['http://source.test', 'https://source.test']) {
    const w = browser(origin);
    const arrival = { user: { id: 'local-id' }, returnedHome: true };
    assert.equal(await w.travel.homeLoginOnReturn({ ...arrival, returnedHome: false }), null);
    assert.equal(await w.travel.homeLoginOnReturn({ ...arrival, user: { id: 'other' } }), null);
    assert.equal(w.calls.length, 0);
    for (const [localLogin, id, expected] of [[false, 'local-id', null], [true, 'other', null], [true, 'local-id', 'local-session']]) {
      w.respond = ({ url, options }) => {
        assert.equal(url.href, origin + '/api/auth/me');
        assert.equal(options.mode, 'same-origin');
        return ok({ success: true, localLogin, user: { id } });
      };
      assert.equal(await w.travel.homeLoginOnReturn(arrival), expected);
    }
  }
});

const legacyTicket = (world = peer.worldId) => 'header.' +
  Buffer.from(JSON.stringify({ iss: world, sourceWorldId: world })).toString('base64url') + '.signature';
const visitMarker = changes => JSON.stringify({ copy: true, userId: 'local-id', origin: 'https://source.test',
  until: Date.now() + 60_000, worldId: peer.worldId, ...changes });

test('旧站未授予副本权限时只恢复登录，游客出发不保留历史许可', async () => {
  for (const legacyBagCopy of [false, undefined, 'true']) {
    const w = browser();
    w.confirm = () => true;
    w.alert = msg => w.notices.push(msg);
    w.respond = ({ url }) => ok(url.pathname.endsWith('/entry') ? { ...oldEntry, legacyViewOrigin: w.location.origin }
      : { ...oldTrip, legacyInventoryView: true, legacyViewWorldId: peer.worldId, legacyBagCopy });
    await w.travel.travel({ targetWorldId: peer.worldId });
    assert.match(w.notices[0], /无法保存外站券码副本/);
    assert.equal(JSON.parse(w.sessionStorage.legacyBagVisit).copy, undefined);
    w.location.href = 'https://source.test/';
    w.sessionStorage.legacyBagVisit = visitMarker();
    await w.travel.visit(peer.worldUrl);
    assert.equal(w.sessionStorage.legacyBagVisit, undefined);
    assert.equal(w.calls.at(-1).options.headers, undefined);
  }
});

test('回程授权严格限于原标签、来源、账号、旧站和 30 分钟窗口', () => {
  for (const [marker, storage, token] of [
    [null], ['{'], [visitMarker({ copy: false })], [visitMarker({ copy: 1 })], [visitMarker({ origin: null })],
    [visitMarker({ origin: 'http://source.test' })], [visitMarker({ origin: 'https://source.test:8443' })],
    [visitMarker({ until: Date.now() - 1000 })], [visitMarker({ until: Date.now() + 3600_000 })],
    [visitMarker({ userId: 'wrong-user' })], [visitMarker(), { managedInventoryOwner: 'local-id' }],
    [visitMarker(), legacy], [visitMarker(), { token: null }], [visitMarker(), { token: 'a\nb' }],
    [visitMarker(), {}, ticket], [visitMarker(), {}, legacyTicket('elsewhere')], [visitMarker(), {}, oldTrip.teleportToken]
  ]) {
    const w = browser(undefined, storage);
    if (marker) w.sessionStorage.legacyBagVisit = marker;
    const req = w.travel.receiveRequest(token || legacyTicket());
    assert.equal(req.headers.Authorization, undefined);
    assert.equal(req.body.collectLegacyItems, undefined);
    assert.equal(w.calls.length, 0);
  }
});

function browserFunction(w, file, name) {
  const expression = new RegExp('^( *)(?:async )?function ' + name + '\\([^\\n]*\\) \\{[\\s\\S]*?^\\1\\}', 'm');
  return vm.runInContext('(' + read('js/' + file + '.js').match(expression)[0] + ')', w);
}

for (const scene of [false, true]) {
  const page = scene ? 'scene' : 'world';
  test(page + ' / original sign-in and bag permission reach only local endpoints, even if collection fails', async () => {
    for (const origin of ['https://source.test', 'http://source.test']) {
      for (const result of [{ status: 'ok', added: 2, total: 3 }, { status: 'unavailable' }]) {
        const w = browser(origin + (scene ? '/play/park' : '/world') + '?teleport=true&token=' + legacyTicket());
        w.sessionStorage.legacyBagVisit = visitMarker({ origin });
        const en = origin.startsWith('https');
        w.PlayerText.locale = () => en ? 'en-US' : 'zh-CN';
        const user = { id: 'local-id', username: 'Visitor', characterId: 'character' };
        const path = scene ? '/api/scene/teleport/receive' : '/api/federation/teleport/receive';
        w.respond = ({ url }) => {
          switch (url.pathname) {
            case '/api/scene/public/park': return ok({ scene: { enabled: true, appId: 'park', name: 'Park' } });
            case path: return ok({ success: true, user, token: 'temporary', mainToken: 'temporary',
              inventoryInfo: { legacyAccount: true, homeWorldId: peer.worldId }, legacyBagResult: result });
            case '/api/auth/me': return ok({ success: true, user, localLogin: true });
            case '/api/scene/auth/exchange': return ok({ user, token: 'scene-session' });
            case '/api/scene/session': return ok({ user });
            default: return ok({});
          }
        };
        if (scene) {
          const { frame, child, replies } = sceneWindow(w);
          vm.runInContext(read('js/playShell.js'), w);
          await new Promise(resolve => setImmediate(resolve));
          assert.equal(frame.src, '/scenes/park/index.html');
          w.message({ source: child, data: { __genesis: 1, kind: 'progress', progress: 1 } });
          w.message({ source: child, data: { __genesis: 1, kind: 'rpc', id: 1, method: 'init', params: {} } });
          await new Promise(resolve => setImmediate(resolve));
          assert.equal(replies[0].ok, true);
          assert.doesNotMatch(JSON.stringify(replies), /local-session|scene-session|collectLegacyItems|legacyBagResult|signature/);
        } else {
          w.setTimeout = fn => fn();
          w.rememberPetVisit = () => {};
          w.initializeGame = async () => {};
          w.showLoginScreen = () => assert.fail('Collection must not interrupt sign-in');
          await browserFunction(w, 'main', 'handleTeleportArrival')(w.travel.takeArrival());
        }
        const receive = w.calls.find(call => call.url.pathname === path);
        assert.equal(receive.options.headers.Authorization, 'Bearer local-session');
        assert.equal(receive.options.mode, 'same-origin');
        assert.equal(receive.options.redirect, 'error');
        assert.equal(receive.options.credentials, 'omit');
        assert.deepEqual(JSON.parse(receive.options.body), { teleportToken: legacyTicket(), collectLegacyItems: true,
          ...(scene && { appId: 'park' }) });
        assert.equal(w.localStorage.token, 'local-session');
        assert.equal(w.sessionStorage.legacyBagVisit, undefined);
        for (const call of w.calls) {
          assert.equal(call.url.origin, origin);
          assert.doesNotMatch(call.url.href, /collectLegacy|local-session|signature/);
          if (call !== receive) assert.doesNotMatch(call.options.body || '', /collectLegacy|local-session|signature/);
        }
        const message = JSON.stringify(w.notices);
        assert.match(message, result.status === 'ok' ? (en ? /Read 3.*added 2/ : /外站券 3 张.*新增 2 张/)
          : (en ? /unavailable/ : /未能读取外站背包/));
      }
    }
  });

  test(page + ' / external vouchers render as text, with no external links and the original code copied', async () => {
    const w = browser();
    w.addEventListener = () => {};
    w.setTimeout = () => {};
    vm.runInContext(read('i18n/player.js'), w);
    function element() {
      return {
        style: {}, dataset: {}, children: [], buttons: {},
        appendChild(el) { this.children.push(el); },
        querySelector(key) { return this.buttons[key] ||= element(); },
        addEventListener(kind, cb) { this[kind] = cb; }
      };
    }
    w.document.body = element();
    w.document.createElement = element;
    const list = element();
    w.document.getElementById = () => list;
    let copied;
    w.navigator = { clipboard: { writeText: async value => { copied = value; } } };
    const file = scene ? 'playShell' : 'main';
    if (scene) w.esc = browserFunction(w, file, 'esc');
    w.showItemDetail = browserFunction(w, file, 'showItemDetail');
    const item = { legacy_external: true, reward_name: '<img src=bad>', source_world_name: '<b>World</b>',
      code: '</div><script>bad()</script>', platform_url: 'https://forbidden.test/redeem', is_used: false };
    browserFunction(w, file, 'renderInventoryItems')([item]);
    const tile = list.children[0];
    assert.match(tile.children[0].textContent, /外站券/);
    tile.click();
    const modal = w.document.body.children[0];
    assert.doesNotMatch(modal.innerHTML + tile.innerHTML, /<img|<script|<a |forbidden.test|onclick=/);
    assert.match(modal.innerHTML, /&lt;img/);
    assert.match(modal.innerHTML, /&lt;script/);
    const source = modal.querySelector('[data-voucher-origin]').children;
    assert.match(source[0].textContent, /核销以发放世界为准/);
    assert.equal(source[1].textContent, item.source_world_name);
    await modal.querySelector('#copy-code-btn').click();
    assert.equal(copied, item.code);
  });
}


test('仅已确认可回码的旧站才申请直发，直接出发和连跳均说明授权范围', async () => {
  for (const locale of ['zh-CN', 'en-US']) for (const visiting of [true, false]) for (const capable of [true, false]) {
    const w = browser('https://source.test', visiting ? { managedInventoryOwner: 'local-id' } : {});
    w.PlayerText.locale = () => locale;
    w.respond = ({ url }) => ok(url.pathname.endsWith('/entry')
      ? { ...oldEntry, legacyViewOrigin: w.location.origin, legacyDirect: capable }
      : { ...oldTrip, legacyDirect: capable, legacyInventoryView: capable || !visiting, legacyBagCopy: !visiting, legacyViewWorldId: peer.worldId });
    assert.equal(await w.travel.travel({ targetWorldId: peer.worldId }), false);
    assert.equal(w.calls.length, 1);
    let message;
    w.confirm = text => { message = text; return true; };
    assert.equal(await w.travel.travel({ targetWorldId: peer.worldId }), true);
    const body = JSON.parse(w.calls.at(-1).options.body);
    assert.equal(body.allowLegacyDirect, capable || undefined);
    assert.equal(body.allowLegacyBagCopy, !visiting || undefined);
    assert.equal(/立即发回最初家园|immediately send monster vouchers/.test(message), capable);
    assert.doesNotMatch(w.calls.at(-1).options.body, /homeWorldToken|inventoryInfo|local-session/);
  }
});


test('传送协议和奖励能力分开判断，混合协议提示只在确认支持时说明重试', async () => {
  for (const locale of ['zh-CN','en-US']) for (const mode of ['server','unknown',undefined]) {
    const w = browser();
    w.PlayerText.locale = () => locale;
    w.respond = () => ok({ success: true, targetUrl: 'http://peer.test', travelVersion: 2, homeRewardMode: mode });
    let text;
    w.confirm = message => { text = message; return false; };
    assert.equal(await w.travel.travel({ targetWorldId: peer.worldId }), false);
    assert.match(text, /HTTP/);
    assert.equal(/发放世界保留并重试|keeps a copy and retries/.test(text), mode === 'server');
    assert.equal(w.calls.length, 1);
  }
});

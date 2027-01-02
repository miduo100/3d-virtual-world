'use strict';
// 运行真实的世界页脚本，使用隔离的身份响应、画布和剪贴板。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const THREE = require('three');

const flush = () => new Promise(resolve => setImmediate(resolve));
function world({ role = 'admin', guest = false, id = 'one', token = 'world' } = {}) {
  const elements = new Set(), copies = [], posts = [];
  const storage = { token, userId: 'one', adminToken: 'back-office', userInfo: '{"role":"admin"}' };
  const window = new EventTarget(), document = new EventTarget();
  const canvas = Object.assign(new EventTarget(), {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
    toDataURL: () => 'data:image/jpeg;base64,AA=='
  });
  document.body = { appendChild: el => elements.add(el) };
  document.createElement = tag => Object.assign(new EventTarget(), {
    tag, style: {}, remove() { elements.delete(this); }
  });
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(5, 10, 10);
  camera.lookAt(5, 0, 3);
  camera.updateMatrixWorld();
  const renderer = { domElement: canvas, render() { env.renders++; } };
  const env = {
    window, document, THREE, Event, AbortController, CONFIG: { API_BASE: '/api' },
    setTimeout() {}, clearTimeout() {},
    setInterval(fn) { env.tick = fn; return 1; }, clearInterval() { env.tick = null; },
    localStorage: { getItem: key => storage[key], setItem: (key, value) => { storage[key] = value; } },
    navigator: { clipboard: { writeText: async text => copies.push(text) } },
    storage, copies, posts, elements, renders: 0, status: 200,
    async fetch(url, options) {
      if (url === '/api/auth/me') return { ok: true, json: async () => ({ user: { id, role } }) };
      if (url === '/api/renew') return { ok: true, headers: { get: () => 'renewed' }, json: async () => ({}) };
      posts.push({ url, token: options.headers.Authorization, body: JSON.parse(options.body) });
      return { ok: env.status === 200, status: env.status };
    },
    click(el) { el.dispatchEvent(Object.assign(new Event('click'), { clientX: 50, clientY: 50 })); },
    request() { window.WSClient.handleMessage({ type: 'BUILDER_CAPTURE_REQUEST', requestId: 'probe' }); }
  };
  window.GAME_STATE = { isGuest: guest, userId: storage.userId, isLoggedIn: false };
  window.WSClient = { handleMessage() {} };
  window.gameWorld = { camera, renderer, scene: {} };
  for (const script of ['api', 'buildingManager', 'editorTakePoint', 'worldViewBeacon', 'worldViewShot']) {
    const file = path.join(__dirname, '../public/js', script + '.js');
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), env, { filename: file });
  }
  class Manager extends window.BuildingManager {
    setupTransformControls() {}
    setupEventListeners() {}
    createAdminUI() {}
  }
  env.manager = window.gameWorld.buildingManager = new Manager(window.gameWorld, camera, renderer);
  env.canvas = canvas;
  return env;
}

test('后台登录记录不能让游客、普通账号、无凭据或身份不符的页面启用工具', async () => {
  for (const input of [{ guest: true }, { role: 'user' }, { token: '' }, { id: 'other' }]) {
    const w = world(input);
    await flush();
    w.window.worldViewBeacon.start();
    w.request();
    w.click(w.canvas);
    assert.equal(w.elements.size, 0);
    assert.equal(w.window.worldViewBeacon._diag().running, false);
    assert.equal(w.copies.length + w.renders + w.posts.length, 0);
  }
});

test('管理员可取点、手动和自动截图，退出后清除提示并停用旧入口', async () => {
  const w = world();
  assert.equal(w.elements.size, 0);
  await flush();
  const [pick, tip, shot] = w.elements;
  w.click(pick);
  w.click(w.canvas);
  w.click(shot);
  w.request();
  await w.tick();
  assert.match(tip.textContent, /已复制/);
  assert.deepEqual(w.copies, ['5.00 3.00']);
  assert.equal(w.renders, 2);
  assert.equal(w.posts.length, 3);
  assert.equal(w.posts[1].body.requestId, 'probe');
  assert.ok(w.posts.every(p => p.token === 'Bearer world'));
  delete w.storage.token;
  w.click(w.canvas);
  w.request();
  w.window.dispatchEvent(Object.assign(new Event('storage'), { key: 'token' }));
  w.click(pick);
  w.click(shot);
  w.click(w.canvas);
  w.request();
  assert.equal(w.elements.size, 0);
  assert.equal(w.window.editorTakePoint._diag().active, false);
  assert.equal(w.window.worldViewBeacon._diag().running, false);
  assert.equal(w.copies.length, 1);
  assert.equal(w.renders, 2);
  assert.equal(w.posts.length, 3);
});

test('旧身份的校验结果不能启用新会话的工具', async () => {
  const w = world();
  w.storage.token = 'another-session';
  await flush();
  assert.equal(w.elements.size, 0);
  assert.equal(w.manager.isAdmin, false);
});

test('同页续期后重新校验，服务端撤销权限后关闭两个入口', async () => {
  for (const status of [401, 403]) {
    const w = world();
    await flush();
    await w.window.API.request('GET', '/renew');
    await flush();
    w.manager.revokeAdminPermission('world');
    assert.equal(w.elements.size, 3);
    w.status = status;
    if (status === 401) await w.tick();
    else w.request();
    await flush();
    assert.equal(w.posts[0].token, 'Bearer renewed');
    assert.equal(w.elements.size, 0);
    assert.equal(w.manager.isAdmin, false);
    w.request();
    assert.equal(w.posts.length, 1);
  }
});

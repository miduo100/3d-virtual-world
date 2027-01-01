'use strict';
// node --test scripts/test-portal-localization.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { portalText, returnText } = require('../src/services/portalLocalization');

const original = { name: '长寿门', description: '通往广场', portalType: 'remote' };
const portal = { ...original, ...portalText({ ...original, translations: {
  'en-US': { name: 'Longevity Gate', description: 'To the plaza', locked: true }
} }) };

function client() {
  const env = vm.createContext({ console, i18n: { getCurrentLocale: () => 'en-US' } });
  env.window = env;
  env.load = file => vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/js', file + '.js'), 'utf8'), env);
  env.load('portalLocale');
  return env;
}

test('both source languages and translated return suffixes', () => {
  const back = returnText(portal.name, portal);
  assert.equal(back.name, '长寿门 (返回)');
  assert.equal(back.translations['en-US'].name, 'Longevity Gate (Return)');
  const en = portalText({ name: 'Plaza', translations: { 'zh-CN': { name: '广场' } } });
  assert.equal(en.source_locale, 'en-US');
  assert.equal(returnText('Plaza', en).translations['zh-CN'].name, '广场 (返回)');
  assert.throws(() => portalText({ name: 'Plaza', source_locale: 'fr-FR' }));
  assert.throws(() => portalText({ name: 'Plaza', translations: { 'en-US': {} } }));
  assert.throws(() => portalText({ name: 'Plaza', translations: { 'zh-CN': { name: 123 } } }));
});

test('legacy edits preserve locked translations but only display reviewed fields', () => {
  const { field } = client().PortalLocale;
  const update = { name: '长寿桥' };
  const changed = { ...portal, ...update, ...portalText(update, portal) };
  assert.equal(changed.translations['en-US'].name, 'Longevity Gate');
  assert.equal(changed.translations['en-US'].locked, true);
  assert.equal(field(changed), '长寿桥');
  assert.equal(field(changed, 'description'), 'To the plaza');
  const saved = portalText({ translations: { 'en-US': { name: 'Longevity Bridge' } } }, changed);
  assert.equal(field({ ...changed, ...saved }), 'Longevity Bridge');
});

test('switching language redraws the same texture without touching portal identity', () => {
  const env = client();
  env.load('world');
  const world = Object.create(env.World.prototype);
  const drawn = [];
  const ctx = {
    fillRect() {}, clearRect() {}, strokeRect() {},
    fillText(value) { drawn.push(value); },
    measureText(value) { return { width: value.length * 18 }; }
  };
  const map = { image: { getContext: () => ctx, width: 512, height: 128 } };
  const gate = { ...portal, nameSprite: { material: { map } } };
  world.portals = new Map([['stable-id', gate]]);
  world.refreshPortalLabels();
  env.i18n.getCurrentLocale = () => 'zh-CN';
  world.refreshPortalLabels();
  assert.deepEqual(drawn, ['Longevity Gate', 'Cross-world portal', '长寿门', '跨服传送门']);
  assert.equal(map.needsUpdate, true);
  assert.equal(world.portals.get('stable-id').name, original.name);
  assert.equal(gate.nameSprite.material.map, map);
});

test('a late AI result cannot overwrite a manual edit or a new portal', async () => {
  const env = client();
  const nodes = {};
  const get = id => nodes[id] ??= {
    value: '', style: {}, dataset: {}, maxLength: 200, querySelectorAll: () => [], querySelector: () => get('save'),
    addEventListener(type, fn) { this[type] = fn; }
  };
  env.addEventListener = () => {};
  env.document = { getElementById: get };
  env.load('admin');
  let complete;
  env.apiRequest = async endpoint => endpoint.endsWith('settings')
    ? { enabled: true, auto: true }
    : new Promise(resolve => { complete = resolve; });
  const editor = vm.runInContext('portalEditor', env);
  await editor.open();
  const input = (key, value) => {
    const target = get('portal-' + key);
    target.value = value;
    get('portalForm').input({ target });
  };
  input('name', '长寿门');
  const request = get('portal-translation-draft').onclick();
  input('translated-name', 'My Gate');
  complete({ name: 'AI name', description: '' });
  await request;
  const data = { name: '长寿门', description: '' };
  assert.equal(await editor.attach(data), true);
  assert.equal(data.translations['en-US'].name, 'My Gate');
  assert.equal(data.translations['en-US'].locked, true);
  editor.close();
  await editor.open();
  const pending = get('portal-translation-draft').onclick();
  editor.close();
  await editor.open(portal);
  complete({ name: 'Old result', description: '' });
  await pending;
  assert.equal(get('portal-translated-name').value, 'Longevity Gate');
});

test('an open list and a proximity prompt update on the same switch without refetching or changing the destination', async () => {
  const env = client();
  const nodes = {
    'portal-manager': { style: { display: 'block' } },
    'portal-hint': { dataset: {} },
    'portals-list': { style: {} },
    'scenes-portal-list': { style: {} }
  };
  const events = {};
  env.addEventListener = (event, fn) => { events[event] = fn; };
  env.document = { getElementById: id => nodes[id] };
  env.THREE = { Ray: class {}, Vector3: class {}, Euler: class {} };
  env.i18n.content = (kind, text) => kind === 'scene' && env.i18n.getCurrentLocale() === 'en-US' ? 'Seaside Town' : text;
  env.load('player');
  env.load('portalManager');
  const manager = vm.runInContext('PortalManager', env);
  const gate = {
    ...portal, id: 'stable', portal_type: 'remote', is_active: true,
    source_position: { x: 1, y: 2, z: 3 }, target_world_url: 'https://example.org',
    creator_name: '<untrusted>'
  };
  env.player = Object.assign(Object.create(env.Player.prototype), { nearPortal: gate });
  await manager.loadPortalsList([gate]);
  await manager.loadScenesList([{ name: '海边小镇', slug: 'seaside' }]);
  events['genesis:locale']();
  assert.match(nodes['portal-hint'].innerHTML, /Longevity Gate/);
  assert.match(nodes['portals-list'].innerHTML, /To the plaza/);
  assert.match(nodes['portals-list'].innerHTML, /&lt;untrusted&gt;/);
  assert.match(nodes['scenes-portal-list'].innerHTML, /Seaside Town/);
  env.i18n.getCurrentLocale = () => 'zh-CN';
  events['genesis:locale']();
  assert.match(nodes['portals-list'].innerHTML, /长寿门/);
  assert.match(nodes['portal-hint'].innerHTML, /长寿门/);
  assert.match(nodes['scenes-portal-list'].innerHTML, /海边小镇/);
  assert.equal(gate.target_world_url, 'https://example.org');
});

test('a live admin switch preserves unsaved inputs and a 404 prevents losing translations', async () => {
  const env = client();
  const nodes = {};
  const get = id => nodes[id] ??= {
    value: '', style: {}, dataset: {}, maxLength: 200, querySelectorAll: () => [], querySelector: () => get('save'),
    addEventListener(type, fn) { this[type] = fn; }, classList: { contains: () => true }
  };
  const events = {};
  env.addEventListener = (name, fn) => { events[name] = fn; };
  env.document = { getElementById: get, querySelectorAll: () => [] };
  env.localStorage = { getItem: () => 'mock' };
  env.fetch = async () => ({ status: 404, json() { throw Error('HTML response'); } });
  const alerts = [];
  env.alert = text => alerts.push(text);
  env.load('admin');
  const editor = vm.runInContext('portalEditor', env);
  await editor.open();
  const input = (key, value) => {
    const target = get('portal-' + key);
    target.value = value;
    get('portalForm').input({ target });
  };
  input('name', 'Sunset');
  input('translated-name', '日落');
  input('translated-description', '手写说明');
  input('type', 'remote');
  input('landing-mode', 'position');
  input('target-x', '456.25');
  env.i18n.getCurrentLocale = () => 'zh-CN';
  events['genesis:locale']();
  assert.equal(get('target-position-label').textContent, '落地坐标 (x, y, z)');
  assert.equal(get('portal-name').value, 'Sunset');
  assert.equal(get('portal-translated-name').value, '日落');
  assert.equal(get('portal-translated-description').value, '手写说明');
  assert.equal(get('portal-target-x').value, '456.25');
  env.i18n.getCurrentLocale = () => 'en-US';
  events['genesis:locale']();
  assert.equal(get('target-position-label').textContent, 'Arrival coordinates (x, y, z)');
  assert.equal(get('portal-translation-lock').checked, true);
  assert.equal(await editor.attach({}), false);
  assert.match(alerts[0], /restart the server/);
  env.fetch = async () => { throw Error('offline'); };
  await editor.open();
  input('translated-name', '日落');
  const data = {};
  assert.equal(await editor.attach(data), true);
  assert.equal(data.translations['zh-CN'].name, '日落');
});

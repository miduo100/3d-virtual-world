'use strict';
// node --test scripts/test_pet_motion.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const THREE = require('three');
const { buildPlan, sample, planKey } = require('../public/js/petMotion');

const start = Date.parse('2026-12-31T12:00:00Z');
const pets = Array.from({ length: 80 }, (_, i) => ({
  id: 'pet-' + i, pos_x: String(i % 9 - 4), pos_z: i % 7, pos_y: 3
}));
function phase(type, at = start) {
  return {
    phaseKey: type + '-1', phaseType: type, since: new Date(at).toISOString(), motionVersion: 1,
    gather: { x: -4, z: 8 }, gatherMax: 23, gatherRadius: 15,
    roamCenter: { x: 100, z: -70 }, roamRadius: 80, groupsMin: 2, groupsMax: 4
  };
}
function distance(a, b) {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

test('四阶段可跳到任意时刻，名单顺序、点赞、换模型和上次采样时间不影响位置', () => {
  const changed = pets.slice().reverse().map(p => ({ ...p, model_url: 'new.glb', like_count: 8 }));
  for (const type of ['free', 'groups', 'gather', 'roam']) {
    const data = phase(type);
    const plan = buildPlan(pets, data);
    const other = buildPlan(changed, data);
    const states = new Set();
    for (const dt of [1e10, 60000, 125, 44001, 30200, 0]) {
      for (const pet of pets) {
        const pose = sample(plan, pet.id, start + dt);
        assert.deepEqual(pose, sample(other, pet.id, start + dt));
        assert.ok(Number.isFinite(pose.heading));
        assert.ok(pose.speed >= 0 && pose.speed < 1.21);
        states.add(pose.speed === 0 ? 'rest' : 'walk');
        if (type === 'roam') assert.ok(distance(pose, data.roamCenter) <= data.roamRadius);
        if (type === 'free') assert.ok(distance(pose, { x: pet.pos_x, z: pet.pos_z }) <= 20);
      }
    }
    assert.equal(states.size, 2);
    assert.equal(sample(plan, 'missing', start), null);
  }
});

test('聚集圈容量涵盖行走和停留，轮换关闭后使用共同纪元', () => {
  const data = { ...phase('gather'), since: null };
  const plan = buildPlan(pets, data);
  assert.equal(plan.since, 0);
  for (let dt = 0; dt < 1000000; dt += 3791) {
    const core = pets.filter(p => distance(sample(plan, p.id, start + dt), data.gather) <= data.gatherRadius);
    assert.equal(core.length, data.gatherMax);
  }
});

test('分队仅局部调整，单只加入或离开不会导致全场换队', () => {
  const roster = Array.from({ length: 500 }, (_, i) => ({ id: 'uuid-' + i, pos_x: i % 25, pos_z: i % 17 }));
  const data = phase('groups');
  const before = buildPlan(roster, data);
  const after = buildPlan([{ id: 'new', pos_x: 2, pos_z: 3 }, ...roster], data);
  const moved = roster.filter(p => distance(sample(before, p.id, start + 65000), sample(after, p.id, start + 65000)) > 0.01);
  assert.ok(moved.length < 20, '换队数量 ' + moved.length);
});

test('缓存只依赖名单、出生锚点和当前与上一阶段的运动参数', () => {
  const data = { ...phase('gather'), previous: phase('groups', start - 60000) };
  const key = planKey(pets, data);
  const edited = pets.map(p => ({ ...p, pos_x: Number(p.pos_x), pos_y: 9, like_count: 102, appearance: '花猫' })).reverse();
  assert.equal(planKey(edited, { ...data, name: '改名', since: start }), key);
  assert.notEqual(planKey(pets.slice(1), data), key);
  assert.notEqual(planKey(pets, { ...data, gatherRadius: 20 }), key);
  assert.notEqual(planKey(pets, { ...data, previous: { ...data.previous, groupsMin: 3 } }), key);
  edited[0].pos_z++;
  assert.notEqual(planKey(edited, data), key);
});

test('相邻阶段从同一交接点出发，休息、走路和循环交界都不跳跃', () => {
  const previous = phase('free', start - 60000);
  const next = { ...phase('groups'), previous };
  const from = buildPlan(pets, previous);
  const to = buildPlan(pets, next);
  const late = buildPlan(pets, phase('groups'));
  for (const { id } of pets) {
    assert.equal(distance(sample(from, id, start), sample(to, id, start)), 0);
    assert.deepEqual(sample(to, id, start + 55000), sample(late, id, start + 55000));
    let last = sample(to, id, start);
    for (let dt = 250; dt <= 180000; dt += 250) {
      const pose = sample(to, id, start + dt);
      assert.ok(distance(last, pose) <= 0.31);
      last = pose;
    }
  }
});

test('浏览器与服务端共享轨迹，304 校时、远处唤醒和重连后保持同步，面板转义自填内容', async () => {
  let local = 250, server = start + 7300, frame, begin, click, panel;
  const scene = new THREE.Scene();
  const player = { position: new THREE.Vector3(1000, 0, 0) };
  const window = { player, gameWorld: {
    scene, camera: new THREE.PerspectiveCamera(), getGroundHeight: () => 6,
    renderer: { domElement: { addEventListener(_, fn) { click = fn; } } }
  } };
  const cat = { ...pets[0], name: 'cat', owner_alias: '<owner>', appearance: '<b>orange</b>' };
  const data = phase('free');
  const plan = buildPlan([cat], data);
  let etag = '"world"', builds = 0;
  const requests = [];
  const env = vm.createContext({
    window, performance: { now: () => local },
    THREE: {
      ...THREE, Clock: class { getDelta() { return 0; } },
      Raycaster: class { setFromCamera() {} intersectObjects(objects) { return [{ object: objects[0] }]; } }
    },
    document: {
      body: { appendChild(el) { panel = el; } },
      createElement: () => ({
        getContext: () => ({ fillRect() {}, fillText() {} }), style: {}, querySelector: () => ({})
      })
    },
    setInterval(fn) { begin = fn; }, clearInterval() {}, requestAnimationFrame(fn) { frame = fn; },
    fetch: async (_, options) => {
      const tag = options.headers['If-None-Match'];
      requests.push(tag);
      return {
        status: tag === etag ? 304 : 200,
        headers: { get: k => k === 'X-Pet-Time' ? String(server) : etag },
        json: () => ({ success: true, behavior: data, pets: [{ ...cat }] })
      };
    }
  });
  for (const file of ['petMotion', 'worldPets']) {
    vm.runInContext(fs.readFileSync(require.resolve('../public/js/' + file + '.js'), 'utf8'), env);
  }
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const api = window.WorldPets;
  const build = window.PetMotion.buildPlan;
  window.PetMotion.buildPlan = (...args) => { builds++; return build(...args); };
  begin();
  await flush();
  frame();
  assert.equal(api._diagPerf().rendered, 0);
  assert.equal(api.positionOf(cat.id).y, 3);
  assert.equal(distance(api.positionOf(cat.id), sample(plan, cat.id, server)), 0);
  server += 245000;
  api.onWorldState();
  await flush();
  local += 1500;
  server += 1500;
  const pose = sample(plan, cat.id, server);
  player.position.set(pose.x, 6, pose.z);
  frame();
  assert.equal(distance(api.positionOf(cat.id), pose), 0);
  assert.equal(api.positionOf(cat.id).y, 6);
  assert.equal(distance(scene.getObjectByName('pet-photo').parent.position, pose), 0);
  click({ clientX: 10, clientY: 10, stopPropagation() {} });
  assert.match(panel.innerHTML, /&lt;owner&gt;/);
  assert.match(panel.innerHTML, /&lt;b&gt;orange&lt;\/b&gt;/);
  cat.like_count = 1;
  etag = '"liked"';
  await api.refresh();
  assert.equal(builds, 1, '只改点赞数，不重建计划');
  // 轮询在途时收到 B 阶段，随后漏掉服务器切回 A 的广播。重连必须接受 A 的完整快照。
  const pending = api.refresh();
  api.onBehaviorChange(phase('roam'));
  await pending;
  assert.equal(api._diagRoam().phaseType, 'roam');
  api.onWorldState();
  await flush();
  assert.equal(requests.at(-1), undefined);
  assert.equal(api._diagRoam().phaseType, 'free');
  assert.equal(distance(api.positionOf(cat.id), pose), 0);
  api.onVisitChange({ removed: [cat.id] });
  assert.equal(api.positionOf(cat.id), null);
  assert.equal(api._diagPerf().rendered, 0);
});

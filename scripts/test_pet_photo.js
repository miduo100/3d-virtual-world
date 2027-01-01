'use strict';
// node --test scripts/test_pet_photo.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const THREE = require('three');

test('宠物照片在两档分辨率和缓存命中时保留 sRGB，正面始终朝向相机', async () => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera();
  const window = {
    gameWorld: { scene, camera, renderer: { domElement: { addEventListener() {} } } },
    player: { position: new THREE.Vector3() }, devicePixelRatio: 1
  };
  const pet = { id: 'cat', photos: [{ thumb: 'thumb.webp', mid: 'mid.webp' }] };
  const loads = [];
  let start, frame;
  vm.runInNewContext(fs.readFileSync(require.resolve('../public/js/worldPets.js'), 'utf8'), {
    window, performance,
    document: { createElement: () => ({ getContext: () => ({ fillRect() {}, fillText() {} }) }) },
    THREE: {
      ...THREE,
      Clock: class { getDelta() { return 0; } },
      TextureLoader: class { load(url, ok) { loads.push(url); ok(new THREE.Texture()); } }
    },
    setInterval(fn) { start = fn; }, clearInterval() {},
    requestAnimationFrame(fn) { frame = fn; },
    fetch: async () => ({ headers: { get: () => null }, json: () => ({ success: true, pets: [pet] }) })
  });
  start();
  await new Promise(resolve => setImmediate(resolve));
  camera.position.set(0, 2, 4);
  frame();
  const mesh = scene.getObjectByName('pet-photo');
  const thumb = mesh.material.map;
  assert.equal(thumb.colorSpace, THREE.SRGBColorSpace);
  assert.ok(mesh.getWorldDirection(new THREE.Vector3()).z > 0.999);
  camera.position.set(-4, 2, 0);
  window.devicePixelRatio = 2;
  frame();
  assert.notEqual(mesh.material.map, thumb);
  assert.equal(mesh.material.map.colorSpace, THREE.SRGBColorSpace);
  assert.ok(mesh.getWorldDirection(new THREE.Vector3()).x < -0.999);
  window.player.position.z = 25;
  frame();
  assert.equal(mesh.material.map, thumb);
  assert.deepEqual(loads, ['thumb.webp', 'mid.webp']);
});

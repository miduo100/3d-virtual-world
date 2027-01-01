// 只为配置了 builderTint / builderEffect 的上传模型创建实例状态。
(function () {
  'use strict';
  const applier = window.CustomConfigApplier;
  if (!applier || applier.builderEffectsInstalled) return;
  const original = applier.apply;
  const bindings = new WeakMap();
  const active = new Set();
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const low = (navigator.deviceMemory || 8) <= 4 || (navigator.hardwareConcurrency || 8) <= 4;
  const maxSources = low ? 4 : 12;
  const range = low ? 28 : 55;
  const effects = {
    fireflies: { color: 0xe6ff82, size: 0.18, count: 20, speed: 0.09 },
    embers: { color: 0xff8726, size: 0.12, count: 24, speed: 0.43 },
    snow: { color: 0xf1fbff, size: 0.10, count: 36, speed: 0.24 },
    mist: { color: 0xc5d7e5, size: 2.9, count: 8, speed: 0.11 },
  };
  let timer = null;
  let layer = null;

  function tint(state) {
    if (!state.tint || state.replaced.length) return;
    const copies = new Map();
    function copy(material) {
      if (!material?.color || !material.clone || material.userData?.builderTint === state.tint) return material;
      if (!copies.has(material)) {
        const clone = material.clone();
        clone.color.set(state.tint);
        clone.userData.builderTint = state.tint;
        copies.set(material, clone);
      }
      return copies.get(material);
    }
    state.root.traverse(child => {
      if (!child.isMesh || !child.material) return;
      const previous = child.material;
      const next = Array.isArray(previous) ? previous.map(copy) : copy(previous);
      if (previous === next) return;
      state.replaced.push({ child, previous, next });
      child.material = next;
    });
    state.copies = copies;
  }

  function restore(state) {
    for (const { child, previous, next } of state.replaced) {
      if (child.material === next) child.material = previous;
    }
    state.replaced.length = 0;
    state.copies?.forEach(material => material.dispose());
    state.copies = null;
  }

  function clearLayer() {
    if (!layer) return;
    for (const batch of layer.batches.values()) {
      batch.removeFromParent();
      batch.dispose?.();
      batch.geometry.dispose();
      batch.material.dispose(); // 径向纹理由 CustomConfigApplier 共享。
    }
    layer = null;
  }

  function batchFor(name, scene) {
    if (!layer.batches.has(name)) {
      const mist = name === 'mist';
      const material = new THREE.MeshBasicMaterial({
        map: applier.getCircleTexture(), color: effects[name].color,
        transparent: true, depthWrite: false, opacity: mist ? 0.095 : 0.88,
        blending: mist || name === 'snow' ? THREE.NormalBlending : THREE.AdditiveBlending,
        toneMapped: false,
      });
      // 采用面向相机的实例化四边形，避免 WebGPU 点图元尺寸固定为 1 像素。
      const batch = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), material, maxSources * effects[name].count);
      batch.name = 'BuilderEffect:' + name;
      batch.frustumCulled = false;
      batch.raycast = function () {};
      batch.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      batch.count = 0;
      scene.add(batch);
      layer.batches.set(name, batch);
    }
    return layer.batches.get(name);
  }

  function draw(state, t, camera) {
    const { effect, root } = state;
    const spec = effects[effect];
    const batch = batchFor(effect, layer.scene);
    const { sprite } = layer;
    const base = root.position;
    const n = low ? Math.ceil(spec.count / 2) : spec.count;
    for (let i = 0; i < n; i++) {
      const seed = i * 2.39996 + state.phase;
      const f = (t * spec.speed + i * 0.618 + state.phase) % 1;
      const wave = Math.sin(Math.PI * f);
      let x, y, z, size = spec.size;
      if (effect === 'fireflies') {
        x = 2.6 * Math.sin(seed + t * 0.31);
        z = 2.4 * Math.cos(seed * 2 + t * 0.38);
        y = 1.15 + 0.77 * Math.sin(seed * 3 + t * 0.67);
        size *= 0.24 + 0.76 * wave * wave;
      } else if (effect === 'embers') {
        x = (0.38 + f * 0.42) * Math.sin(seed + f * 3) + f * f * 0.55;
        z = 0.49 * Math.cos(seed - f * 2);
        y = 0.3 + f * 2.75;
        size *= wave * (1.4 - f);
      } else if (effect === 'snow') {
        x = Math.sin(seed) * 2.8 + Math.sin(f * 6 + seed) * 0.55;
        z = Math.cos(seed * 2) * 2.5;
        y = (1 - f) * 4.8;
        size *= Math.min(1, wave * 3);
      } else {
        x = 5 * (f - 0.5);
        z = 1.6 * Math.cos(seed);
        y = 0.4 + 0.25 * Math.sin(seed + 3 * f);
        size *= wave;
      }
      sprite.position.set(base.x + x, base.y + y, base.z + z);
      sprite.quaternion.copy(camera.quaternion);
      sprite.scale.set(size, effect === 'mist' ? size * 0.46 : size, 1);
      sprite.updateMatrix();
      batch.setMatrixAt(batch.count++, sprite.matrix);
    }
  }

  function tick() {
    timer = null;
    if (!active.size || document.hidden || reduce?.matches) { clearLayer(); return; }
    const { camera, scene } = window.gameWorld || {};
    if (layer && layer.scene !== scene) clearLayer();
    if (!camera || !scene) { timer = setTimeout(tick, 500); return; }
    if (!layer) layer = {
      scene, batches: new Map(), sprite: new THREE.Object3D(), frustum: new THREE.Frustum(),
      matrix: new THREE.Matrix4(), sphere: new THREE.Sphere(new THREE.Vector3(), 5),
    };
    const { batches, sphere, frustum, matrix } = layer;
    frustum.setFromProjectionMatrix(matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse), camera.coordinateSystem);
    const near = [];
    for (const state of active) {
      const root = state.root;
      if (root.parent !== scene || !root.visible) continue;
      state.distance = root.position.distanceToSquared(camera.position);
      if (state.distance > range * range) continue;
      sphere.center.copy(root.position);
      if (frustum.intersectsSphere(sphere)) near.push(state);
    }
    near.sort((a, b) => a.distance - b.distance);
    batches.forEach(batch => { batch.count = 0; });
    const t = performance.now() * 0.001;
    for (let i = 0; i < Math.min(maxSources, near.length); i++) draw(near[i], t, camera);
    batches.forEach(batch => {
      batch.visible = batch.count > 0;
      if (batch.visible) batch.instanceMatrix.needsUpdate = true;
    });
    timer = setTimeout(tick, near.length ? (low ? 66 : 33) : 450);
  }

  function refresh() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (!active.size || document.hidden || reduce?.matches) clearLayer();
    else timer = setTimeout(tick, 0);
  }
  function detach(state) {
    restore(state);
    if (active.delete(state) && !active.size) refresh();
  }
  function install(root, cfg) {
    const color = /^#[0-9a-f]{6}$/i.test(cfg.builderTint) ? cfg.builderTint : null;
    const effect = Object.hasOwn(effects, cfg.builderEffect) ? cfg.builderEffect : null;
    if (!color && !effect) return;
    const state = { root, effect, tint: color, phase: Math.random() * 6.28, replaced: [] };
    state.add = function () {
      // 远景 LOD 变体借高模材质；只给直接挂在世界场景里的高模发射粒子。
      if (!root.parent?.isScene) { restore(state); return; }
      tint(state);
      if (effect) {
        active.add(state);
        if (timer === null) refresh();
      }
    };
    state.remove = () => detach(state);
    root.addEventListener('added', state.add);
    root.addEventListener('removed', state.remove);
    bindings.set(root, state);
    if (root.parent) state.add();
    else tint(state);
  }

  applier.apply = function (root, data) {
    const old = bindings.get(root);
    if (old) {
      root.removeEventListener('added', old.add);
      root.removeEventListener('removed', old.remove);
      detach(old);
      bindings.delete(root);
    }
    const result = original.apply(this, arguments);
    if (root && data?.type === 'uploaded_model' && data.custom_config) {
      let cfg = data.custom_config;
      if (typeof cfg === 'string') { try { cfg = JSON.parse(cfg); } catch (_) { return result; } }
      if (cfg) install(root, cfg);
    }
    return result;
  };
  applier.builderEffectsInstalled = true;
  document.addEventListener('visibilitychange', refresh);
  reduce?.addEventListener?.('change', refresh);
})();

// Shared by the armory and the world. The weapon's local forward direction is -Z.
window.SaberFX = (() => {
  'use strict';
  // tint, cycle length, radial travel, shard size, length along blade
  const profiles = {
    spark:     [0xffbe65, .62, .075, .0033, 2.5],
    fire:      [0xff5a18, .48, .061, .0051, 3.4],
    ice:       [0x9deaff, 1.4, .047, .0045, 1.7],
    lightning: [0xffed76, .24, .044, .0032, 5.6],
    dark:      [0xcc77ff, 1.2, .068, .0057, 1.6],
    holy:      [0xffefa0, 1.5, .070, .0042, 2.9],
    poison:    [0x70ff87, .86, .054, .0055, 1.2]
  };

  function remove(mesh) {
    mesh.removeFromParent();
    mesh.geometry.dispose();
    mesh.material.dispose();
    mesh.dispose?.(); // instance buffers
  }

  // Each layer needs only one draw. Animate from absolute time so distant effects
  // can be suspended without keeping a simulation running for every character.
  function particles(T, parent, type, config, tint) {
    const spec = profiles[type === 'frost' ? 'ice' : type];
    if (!Array.isArray(spec)) return null;
    const [color, period, spread, size, elongation] = spec;
    const mesh = new T.InstancedMesh(new T.OctahedronGeometry(1),
      new T.MeshBasicMaterial({ color: tint ?? color, toneMapped: false, transparent: true,
        depthWrite: false, blending: T.AdditiveBlending, opacity: .84 }), 20);
    mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
    mesh.name = 'saber-particles-' + type;
    mesh.frustumCulled = mesh.visible = false;
    parent.add(mesh);
    const point = new T.Object3D();
    return {
      mesh,
      update(time, detail) {
        mesh.visible = detail;
        if (!detail) return;
        for (let i = 0; i < mesh.count; i++) {
          const phase = (time / period * (.85 + i % 5 * .075) + i * .618) % 1;
          const angle = i * 2.4 + time * (type === 'dark' ? 2.1 : .47);
          const u = .03 + .75 * ((i * .382 + .25) % 1) + phase * .20;
          const r = .013 + spread * phase;
          window.SaberVisual.pointAt(config, u, point.position);
          point.position.x += Math.cos(angle) * r;
          point.position.y += Math.sin(angle) * r;
          point.rotation.set(.43 * Math.sin(angle), .38 * Math.cos(angle), angle);
          const s = size * Math.sin(Math.PI * phase) * (.72 + i % 3 * .22);
          point.scale.set(s, s, s * elongation);
          point.updateMatrix();
          mesh.setMatrixAt(i, point.matrix);
        }
        mesh.instanceMatrix.needsUpdate = true;
      }
    };
  }

  // Record actual blade positions in world space. Transform them back to the
  // current local frame, so the ribbon follows a moving arm without rotating with it.
  function ribbon(T, parent, config, color) {
    const length = Number(config.blade_length) || .8;
    const capacity = 18, life = .155;
    const samples = Array.from({length: capacity}, () => ({
      a: new T.Vector3(), b: new T.Vector3(), time: 0
    }));
    const local = new T.Matrix4(), v = new T.Vector3();
    const geom = new T.BufferGeometry(), index = [];
    const pos = new T.BufferAttribute(new Float32Array(capacity * 6), 3).setUsage(T.DynamicDrawUsage);
    const rgba = new T.BufferAttribute(new Float32Array(capacity * 8), 4).setUsage(T.DynamicDrawUsage);
    for (let i = 0; i < capacity * 2 - 2; i += 2) index.push(i, i+1, i+2, i+2, i+1, i+3);
    geom.setAttribute('position', pos);
    geom.setAttribute('color', rgba);
    geom.setIndex(index);
    const mesh = new T.Mesh(geom, new T.MeshBasicMaterial({color, vertexColors: true,
      toneMapped: false, transparent: true, depthWrite: false, side: T.DoubleSide,
      blending: T.AdditiveBlending, forceSinglePass: true}));
    mesh.frustumCulled = mesh.visible = false;
    mesh.name = 'saber-trail';
    parent.add(mesh);
    let count = 0, head = 0;
    return {
      mesh,
      update(time, active, detail) {
        if (!detail) count = 0;
        while (count && time - samples[(head + count - 1) % capacity].time > life) count--;
        mesh.visible = false;
        if (!detail || (!active && count < 2)) return;
        parent.updateWorldMatrix(true, false);
        const world = parent.matrixWorld;
        if (active) {
          head = (head + capacity - 1) % capacity;
          const sample = samples[head];
          window.SaberVisual.pointAt(config, .08, sample.a).applyMatrix4(world);
          window.SaberVisual.pointAt(config, .99, sample.b).applyMatrix4(world);
          sample.time = time;
          if (count && sample.a.distanceToSquared(samples[(head+1) % capacity].a) > length * length) count = 0;
          count = Math.min(count + 1, capacity);
        }
        if (count < 2) return;
        local.copy(world).invert();
        for (let i = 0; i < count; i++) {
          const sample = samples[(head + i) % capacity];
          const strength = (1 - (time - sample.time) / life) ** 2;
          v.copy(sample.a).applyMatrix4(local);
          pos.setXYZ(2*i, v.x, v.y, v.z);
          v.copy(sample.b).applyMatrix4(local);
          pos.setXYZ(2*i+1, v.x, v.y, v.z);
          rgba.setXYZW(2*i, 1, 1, 1, .018 * strength);
          rgba.setXYZW(2*i+1, 1, 1, 1, .48 * strength);
        }
        geom.setDrawRange(0, (count-1)*6);
        pos.needsUpdate = rgba.needsUpdate = true;
        mesh.visible = true;
      }
    };
  }

  function create(T, parent, config = {}) {
    const baseColor = config.blade_color ?? 0x00ffff;
    const idle = particles(T, parent, config.particle_type, config);
    let skill, trail, color = baseColor;
    return {
      update(seconds, swinging, detail = true) {
        idle?.update(seconds, detail);
        skill?.update(seconds, detail);
        if (!trail && detail && swinging && config.trail_enabled !== false) {
          trail = ribbon(T, parent, config, color);
        }
        trail?.update(seconds, swinging, detail);
      },
      setSkill(type, tint) {
        if (skill) remove(skill.mesh);
        skill = particles(T, parent, type, config, tint);
        color = tint ?? baseColor;
        trail?.mesh.material.color.set(color);
      },
      dispose() {
        for (const layer of [idle, skill, trail]) if (layer) remove(layer.mesh);
      }
    };
  }
  return {create};
})();

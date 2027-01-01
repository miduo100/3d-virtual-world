// Pose snapshots use normalized local xyzw, ordered by MotionEngine.joints.
// The scaffold is screen-space only; it never joins the rig or GLB scene.
(function () {
  'use strict';
  const T = typeof window === 'undefined' ? require('three') : window.THREE;
  const vec = () => new T.Vector3();
  const quat = () => new T.Quaternion();
  const pos = b => b.getWorldPosition(vec());
  const world = b => b.getWorldQuaternion(quat());

  // GLTFLoader assigns unique names in skin-read order. On some older rigs the
  // first skin belongs to a visor, so the identity leaf gets the original name
  // and the articulated parent gets "_1". Correct only proven duplicate leaves
  // before the existing mesh rebinding step, never unrelated numbered bones.
  function canonicalizeJoints(model) {
    model.traverse(b => {
      const p = b.parent;
      if (!b.isBone || !p?.isBone || b.children.length || !b.userData.name ||
          b.userData.name !== p.userData.name || p.name !== b.name + '_1') return;
      if (b.position.lengthSq() > 1e-12 || b.quaternion.angleTo(quat()) > 1e-6 ||
          b.scale.distanceToSquared(vec().setScalar(1)) > 1e-12) return;
      [p.name, b.name] = [b.name, p.name];
    });
  }
  function read(joints) {
    return Array.from(joints.values()).flatMap(b => b.quaternion.clone().normalize().toArray());
  }
  function apply(joints, rotations) {
    let i = 0;
    for (const bone of joints.values()) {
      bone.quaternion.fromArray(rotations, i).normalize();
      i += 4;
    }
  }
  function firstPose(joints, rest, clip) {
    const indices = new Map([...joints.keys()].map((name, i) => [name + '.quaternion', i * 4]));
    const result = rest.slice();
    let count = 0;
    for (const track of clip.tracks) {
      const index = indices.get(track.name);
      if (index == null || !track.times.length) continue;
      const q = quat().fromArray(track.createInterpolant().evaluate(0));
      if (Number.isFinite(q.lengthSq()) && q.lengthSq() > 1e-10) {
        q.normalize().toArray(result, index);
        count++;
      }
    }
    return count ? result : null;
  }

  // Fall back to common aliases when the model has not declared a platform.
  function roles(joints, config = {}) {
    const names = new Map();
    for (const [name, bone] of joints) {
      names.set(name.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/^mixamorig\d*/, ''), bone);
    }
    const map = {};
    function find(key, ...aliases) {
      const b = joints.get(config[key]) || aliases.map(n => names.get(n)).find(Boolean);
      if (b) map[key] = b;
    }
    find('hips', 'hips', 'pelvis', 'jbipchips');
    find('spine', 'spine', 'spine01', 'jbipcspine');
    find('chest', 'spine1', 'chest', 'spine02', 'jbipcchest');
    find('upper_chest', 'spine2', 'upperchest', 'spine03', 'jbipcupperchest');
    find('neck', 'neck', 'neck01', 'jbipcneck');
    find('head', 'head', 'jbipchead');
    for (const side of ['right', 'left']) {
      const initial = side[0];
      function bind(key, ...ends) {
        find(side + '_' + key, ...ends.flatMap(e =>
          [side + e, initial + e, e + initial, 'jbip' + initial + e]));
      }
      bind('upper_arm', 'arm', 'upperarm');
      bind('lower_arm', 'forearm', 'lowerarm', 'elbow');
      bind('hand', 'hand', 'wrist');
      bind('thigh', 'upleg', 'upperleg', 'thigh');
      bind('calf', 'leg', 'lowerleg', 'calf', 'shin', 'knee');
      bind('foot', 'foot', 'ankle');
      bind('toes', 'toebase', 'toes');
    }
    return map;
  }

  // Use a rigidly hand-weighted vertex in the actual skinned mesh. The hand's
  // local +Y axis rarely matches a sword, and the weapon may have its own IBM.
  function detectWeapon(model, rig) {
    model.updateMatrixWorld(true);
    const hands = [rig.right_hand, rig.left_hand].filter(Boolean);
    if (!hands.length) return null;
    const point = vec();
    let longest = .36, weapon = null; // The stage normalizes body height to 2.
    model.traverseVisible(mesh => {
      if (!mesh.isMesh || !mesh.geometry?.attributes.position) return;
      const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
      for (const hand of hands) {
        const index = mesh.skeleton?.bones.indexOf(hand) ?? -1;
        if (mesh.isSkinnedMesh) {
          if (index < 0 || !skinIndex || !skinWeight) continue;
        } else if (!hand.getObjectById(mesh.id)) continue;
        const origin = pos(hand);
        for (let i = 0; i < position.count; i++) {
          if (mesh.isSkinnedMesh && (skinIndex.getX(i) !== index || skinWeight.getX(i) < .96)) continue;
          mesh.getVertexPosition(i, point).applyMatrix4(mesh.matrixWorld);
          const distance = point.distanceTo(origin);
          if (Number.isFinite(distance) && distance > longest) {
            longest = distance;
            weapon = { boneName: hand.name, tip: hand.worldToLocal(point.clone()).toArray() };
          }
        }
      }
    });
    return weapon;
  }

  function setWorld(bone, q) {
    bone.quaternion.copy(world(bone.parent).invert().multiply(q)).normalize();
  }
  function aim(bone, point, target, limit = Math.PI) {
    const p = pos(bone), from = point.clone().sub(p), to = target.clone().sub(p);
    if (Math.min(from.lengthSq(), to.lengthSq()) < 1e-10) return;
    const delta = quat().setFromUnitVectors(from.normalize(), to.normalize());
    if (limit < Math.PI) delta.copy(quat().rotateTowards(delta, limit));
    setWorld(bone, delta.multiply(world(bone)));
  }

  // Analytic two-link IK. Transport the original bend plane to the new reach
  // direction, so dragging from an already posed frame preserves elbow roll.
  function solve(chain, target) {
    const { upper, lower, end, pole } = chain;
    const a = pos(upper), b = pos(lower), c = pos(end);
    const l = b.distanceTo(a), m = c.distanceTo(b);
    if (Math.min(l, m) < 1e-5) return;
    const old = c.clone().sub(a).normalize(), axis = target.clone().sub(a);
    const d = T.MathUtils.clamp(axis.length(), Math.abs(l - m) + 1e-6, l + m - 1e-6);
    if (axis.lengthSq() < 1e-10) axis.copy(old);
    if (axis.lengthSq() < 1e-10) return;
    axis.normalize();
    const bend = b.clone().sub(a).projectOnPlane(old);
    if (bend.length() < .025 * l) bend.copy(pole).projectOnPlane(old);
    if (bend.lengthSq() < 1e-10) bend.set(1, 0, 0).projectOnPlane(old);
    bend.applyQuaternion(quat().setFromUnitVectors(old, axis)).projectOnPlane(axis).normalize();
    const x = (l * l - m * m + d * d) / (2 * d);
    const y = Math.sqrt(Math.max(0, l * l - x * x));
    const middle = a.clone().addScaledVector(axis, x).addScaledVector(bend, y);
    aim(upper, b, middle);
    aim(lower, pos(end), a.clone().addScaledVector(axis, d));
  }

  function chainsFor(rig) {
    const chains = [];
    for (const side of ['right', 'left']) {
      for (const leg of [false, true]) {
        const [upper, lower, end] = (leg ? ['thigh', 'calf', 'foot'] : ['upper_arm', 'lower_arm', 'hand'])
          .map(part => rig[side + '_' + part]);
        if (!upper || !lower || !end || !upper.getObjectById(lower.id) || !lower.getObjectById(end.id)) continue;
        const pole = leg ? vec().set(0, 0, 1) : vec().set(side === 'right' ? -.6 : .6, -1, -.5);
        chains.push({ upper, lower, end, pole, leg });
      }
    }
    return chains;
  }

  function modelRoles(model, joints) {
    const platform = window.BoneAdapter?.detectModelPlatform(model)?.[0]?.platform;
    return roles(joints, window.PLATFORM_BONE_MAPS?.[platform]);
  }

  // Derive the character's facing from its shoulders. Local bone axes differ
  // between exporters, even on rigs using the same joint names.
  function idlePoses(model, joints, rig, chains) {
    const arms = chains.filter(c => !c.leg);
    const neck = rig.neck || rig.head;
    // A duplicate skin can name an unconnected leaf Spine_1. Animate a real
    // ancestor of the neck, even when only the lower spine is shared.
    const chest = neck && [rig.chest, rig.upper_chest, rig.spine].find(b => b !== neck && b?.getObjectById(neck.id));
    const across = () => pos(rig.left_upper_arm).sub(pos(rig.right_upper_arm)).setY(0).normalize();
    const shoulders = !!(rig.left_upper_arm && rig.right_upper_arm && across().lengthSq() > .99);
    const canRelaxArms = shoulders && arms.length === 2 && arms.every(({ upper, lower, end }) =>
      pos(upper).distanceTo(pos(lower)) > 1e-5 && pos(lower).distanceTo(pos(end)) > 1e-5);
    const canBreathe = shoulders && !!chest;
    function armsSpread() {
      if (!canRelaxArms) return false;
      const side = across();
      return arms.every(({upper, lower}) =>
        Math.abs(pos(lower).sub(pos(upper)).normalize().dot(side)) > .55);
    }
    function sample(bones, pose) {
      const saved = bones.map(b => b.quaternion.clone());
      try {
        const side = across();
        if (!side.lengthSq()) return null;
        pose(side);
        return read(joints);
      } finally {
        bones.forEach((b, i) => b.quaternion.copy(saved[i]));
        model.updateMatrixWorld(true);
      }
    }
    function relaxedPose() {
      if (!canRelaxArms) return null;
      return sample(arms.flatMap(a => [a.upper, a.lower]), side => {
        const up = vec().set(0, 1, 0), forward = vec().crossVectors(side, up);
        for (const { upper, lower, end } of arms) {
          const out = upper === rig.left_upper_arm ? 1 : -1;
          // Keep the elbows clear of the rib cage, with wrists slightly forward.
          aim(upper, pos(lower), pos(upper).sub(up).addScaledVector(side, .34 * out).addScaledVector(forward, -.05));
          aim(lower, pos(end), pos(lower).sub(up).addScaledVector(side, .07 * out).addScaledVector(forward, .32));
        }
      });
    }
    function breathPose() {
      if (!canBreathe) return null;
      return sample([chest, neck], side => {
        const lift = T.MathUtils.degToRad(1.5);
        setWorld(chest, quat().setFromAxisAngle(side, -lift).multiply(world(chest)));
        setWorld(neck, quat().setFromAxisAngle(side, lift * .8).multiply(world(neck)));
      });
    }
    return { canRelaxArms, canBreathe, armsSpread, relaxedPose, breathPose };
  }

  // Fit once in the user's camera basis. Retain depth when projecting the tip:
  // a sword swung towards the lens needs more room than the same sword behind
  // the shoulder. Sample between keys too, even when both tips are below head.
  function frameAll(view, model, joints, weapon, samples, subdivisions) {
    if (!samples.length) return;
    const { camera, controls } = view;
    const rotation = camera.quaternion.clone(), inverse = rotation.clone().invert();
    const box = new T.Box3();
    const fy = 1.08 / Math.tan(camera.fov * Math.PI / 360), fx = fy / camera.aspect;
    let left = -Infinity, right = -Infinity, top = -Infinity, bottom = -Infinity;
    const p = vec(), q = quat();
    const hand = weapon && joints.get(weapon.boneName);
    const original = read(joints);
    function include() {
      p.applyQuaternion(inverse);
      box.expandByPoint(p);
      left = Math.max(left, p.z - fx * p.x);
      right = Math.max(right, p.z + fx * p.x);
      top = Math.max(top, p.z + fy * p.y);
      bottom = Math.max(bottom, p.z - fy * p.y);
    }
    try {
      for (let i = 0; i < samples.length; i++) {
        const count = i ? subdivisions : 1;
        for (let step = 1; step <= count; step++) {
          let k = 0;
          for (const b of joints.values()) {
            b.quaternion.fromArray(samples[i], k).normalize();
            if (step < count) b.quaternion.slerp(q.fromArray(samples[i - 1], k).normalize(), 1 - step / count);
            k += 4;
          }
          model.updateMatrixWorld(true);
          for (const b of joints.values()) {
            p.setFromMatrixPosition(b.matrixWorld);
            include();
          }
          if (hand) {
            p.fromArray(weapon.tip).applyMatrix4(hand.matrixWorld);
            include();
          }
        }
      }
    } finally {
      apply(joints, original);
      model.updateMatrixWorld(true);
    }
    const center = box.getCenter(vec());
    const distance = Math.max(2.4, Math.max(left + fx * center.x, right - fx * center.x) + .16 * fx - center.z,
      Math.max(top - fy * center.y, bottom + fy * center.y) + .16 * fy - center.z);
    if (!Number.isFinite(distance)) return;
    controls.target.copy(center.applyQuaternion(rotation));
    camera.position.set(0, 0, distance).applyQuaternion(rotation).add(controls.target);
    controls.update();
    view.draw();
  }

  function fitClip(view, model, clip) {
    const joints = window.MotionEngine.joints(model);
    const weapon = detectWeapon(model, modelRoles(model, joints));
    const offsets = new Map([...joints.keys()].map((name, i) => [name + '.quaternion', i * 4]));
    const samplers = clip.tracks.filter(t => offsets.has(t.name))
      .map(t => ({ index: offsets.get(t.name), sampler: t.createInterpolant() }));
    const rest = read(joints);
    const frames = [];
    const count = Math.min(240, Math.max(36, Math.ceil(clip.duration * 60)));
    for (let i = 0; i <= count; i++) {
      const pose = rest.slice();
      const time = clip.duration * i / count;
      for (const { index, sampler } of samplers) {
        const v = sampler.evaluate(time);
        for (let j = 0; j < 4; j++) pose[index + j] = v[j];
      }
      frames.push(pose);
    }
    frameAll(view, model, joints, weapon, frames, 1);
  }

  // Orthographic views share framing, dimensions and light. Capture directly
  // after rendering to the existing context (preserveDrawingBuffer is false).
  function capture(view, model) {
    const { renderer, canvas, scene } = view;
    const edge = Math.min(canvas.width, canvas.height);
    if (!edge) throw Error('3D preview unavailable');
    const out = document.createElement('canvas');
    out.width = out.height = 256;
    const ctx = out.getContext('2d');
    model.updateMatrixWorld(true);
    const bounds = new T.Box3().setFromObject(model, true);
    const center = bounds.getCenter(vec()), size = bounds.getSize(vec());
    const radius = Math.max(size.x, size.y, size.z) * .55;
    const w = radius * canvas.width / edge, h = radius * canvas.height / edge;
    const camera = new T.OrthographicCamera(-w, w, h, -h, .01, 100);
    function shot(direction) {
      camera.position.copy(center).addScaledVector(direction, radius + 2);
      camera.lookAt(center);
      renderer.render(scene, camera);
      ctx.fillStyle = '#16263b';
      ctx.fillRect(0, 0, 256, 256);
      ctx.drawImage(canvas, (canvas.width - edge) / 2, (canvas.height - edge) / 2, edge, edge, 0, 0, 256, 256);
      const jpeg = out.toDataURL('image/jpeg', .82);
      return jpeg.length < 65536 ? jpeg : out.toDataURL('image/jpeg', .55);
    }
    try {
      return { front: shot(vec().set(0, 0, 1)), side: shot(vec().set(-1, 0, 0)) };
    } finally { view.draw(); }
  }

  function create({ view, model, joints, current, rest, idle, en, onSelect, onChange, onError, onDispose }) {
    const { canvas, camera, controls, scene } = view;
    const rig = modelRoles(model, joints);
    const chains = chainsFor(rig);
    const weapon = detectWeapon(model, rig);
    const hand = weapon ? joints.get(weapon.boneName) : rig.right_hand;
    const tip = () => weapon ? hand.localToWorld(vec().fromArray(weapon.tip)) : pos(hand);
    const original = { pose: read(joints), target: controls.target.clone(), position: camera.position.clone(),
      fog: scene.fog, cursor: canvas.style.cursor, enabled: controls.enabled };
    const overlay = document.createElement('canvas');
    overlay.className = 'pose-joints';
    overlay.setAttribute('aria-hidden', 'true');
    overlay.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;';
    const ctx = overlay.getContext('2d');
    const main = new Set(Object.entries(rig).filter(([k]) => !/^(neck|chest)$|_toes$/.test(k)).map(([, b]) => b));
    if (main.size < 4) {
      for (const bone of joints.values()) {
        if (!/finger|thumb|pinky|index|ring|middle|twist|_end|hair/i.test(bone.name)) main.add(bone);
        if (main.size >= 26) break;
      }
    }
    const legs = new Set(Object.entries(rig).filter(([key]) => /_(thigh|calf|foot|toes)$/.test(key)).map(([, b]) => b));
    const lines = [];
    for (const b of main) {
      let parent = b.parent;
      while (parent && !main.has(parent)) parent = parent.parent;
      if (parent) lines.push([parent, b]);
    }
    let selected, drag, disposed = false, visible = true, lockFeet = true;
    let points = [], ghost = null, trail = [], hovered;
    const locked = b => lockFeet && legs.has(b);
    const lockedError = () => onError?.(en ? 'Unlock feet to pose the legs.' : '调整腿部前，请先取消锁定双脚。');
    function project(point) {
      const p = point.clone().project(camera);
      return { x: (1 + p.x) * canvas.clientWidth / 2, y: (1 - p.y) * canvas.clientHeight / 2, z: p.z };
    }
    function stroke(from, to, color, width) {
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(to.x, to.y);
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.stroke();
    }
    function drawOverlay() {
      if (disposed) return;
      const width = canvas.clientWidth, height = canvas.clientHeight;
      if (!width || !height) return;
      if (overlay.width !== canvas.width || overlay.height !== canvas.height) {
        overlay.width = canvas.width;
        overlay.height = canvas.height;
      }
      ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
      ctx.clearRect(0, 0, width, height);
      points = [];
      if (!visible) return;
      if (ghost) {
        for (const [a, b] of lines) stroke(project(ghost.get(a)), project(ghost.get(b)), '#c0d2ff66', 5);
      }
      if (trail.length) {
        ctx.setLineDash([4, 5]);
        for (let i = 1; i < trail.length; ++i) stroke(project(trail[i - 1]), project(trail[i]), '#fec06aa6', 2);
        ctx.setLineDash([]);
      }
      const drawn = new Set(main);
      if (selected) drawn.add(selected);
      for (const b of drawn) points.push({ bone: b, ...project(pos(b)) });
      for (const [a, b] of lines) stroke(project(pos(a)), project(pos(b)), '#81daff99', 1.6);
      if (weapon) {
        const p = { bone: hand, tip: true, ...project(tip()) };
        stroke(project(pos(hand)), p, '#ffcd8299', 1.8);
        points.push(p);
      }
      points = points.filter(p => Math.abs(p.z) < 1).sort((a, b) => b.z - a.z);
      for (const p of points) {
        const active = p.bone === selected || p.bone === hovered;
        const r = active || p.tip ? 6 : 4.5;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.beginPath();
        if (p.tip) {
          ctx.rotate(Math.PI / 4);
          ctx.rect(-r, -r, 2 * r, 2 * r);
        } else ctx.arc(0, 0, r, 0, 2 * Math.PI);
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#0b243c';
        ctx.fillStyle = active || p.tip ? '#ffce7a' : locked(p.bone) ? '#a3adbd' : '#75e2ff';
        ctx.fill();
        ctx.stroke();
        if (active) {
          ctx.beginPath();
          ctx.arc(0, 0, r + 3.5, 0, 2 * Math.PI);
          ctx.strokeStyle = '#ffce7a';
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
        ctx.restore();
      }
    }
    function resetCamera() {
      const box = new T.Box3().setFromObject(model, true);
      const center = box.getCenter(vec()), size = box.getSize(vec());
      const d = Math.max(2, size.y, size.x / camera.aspect) * .63 / Math.tan(camera.fov * Math.PI / 360) + size.z * .48;
      controls.target.copy(center);
      camera.position.copy(center).add(vec().set(0, d * .06, d));
      controls.update();
      view.draw();
    }
    function viewAngle(name) {
      if (disposed || drag || !['front', 'side', 'threeQuarter'].includes(name)) return;
      const angle = name === 'side' ? -Math.PI / 2 : name === 'threeQuarter' ? -Math.PI / 4 : 0;
      camera.position.set(Math.sin(angle), name === 'threeQuarter' ? .12 : 0, Math.cos(angle));
      camera.position.multiplyScalar(4).add(controls.target);
      camera.lookAt(controls.target);
      frameAll(view, model, joints, weapon, [read(joints)], 1);
    }
    function valid(data) {
      return data?.length === joints.size * 4 && data.every(Number.isFinite);
    }
    function keepTipInFrame() {
      if (!weapon || !visible || drag || !canvas.clientHeight || !canvas.clientWidth) return;
      const point = project(tip());
      if (Math.abs(point.z) > 1 || Math.abs(point.y / canvas.clientHeight - .5) > .48 ||
          Math.abs(point.x / canvas.clientWidth - .5) > .48) {
        frameAll(view, model, joints, weapon, [read(joints)], 1);
      }
    }
    function set(data) {
      if (disposed || !valid(data)) return;
      apply(joints, data);
      view.draw();
      keepTipInFrame();
    }
    function select(name) {
      if (disposed) return;
      selected = joints.get(name);
      drawOverlay();
      onSelect?.(selected?.name || null);
    }
    function configure(options) {
      if (disposed) return;
      const wasVisible = visible;
      if ('visible' in options) {
        visible = !!options.visible;
        if (!visible) {
          hovered = null;
          canvas.style.cursor = original.cursor;
        }
      }
      if ('lockFeet' in options) lockFeet = !!options.lockFeet;
      if ('ghost' in options || 'trail' in options) {
        const pose = read(joints);
        try {
          if ('ghost' in options) {
            ghost = null;
            if (valid(options.ghost)) {
              apply(joints, options.ghost);
              ghost = new Map(Array.from(main, b => [b, pos(b)]));
            }
          }
          if ('trail' in options) {
            trail = [];
            if (hand) {
              for (const data of options.trail || []) {
                if (!valid(data)) continue;
                apply(joints, data);
                trail.push(tip());
              }
            }
          }
        } finally { apply(joints, pose); }
        model.updateMatrixWorld(true);
      }
      drawOverlay();
      if (!wasVisible && visible) keepTipInFrame();
    }
    function anchorFeet(bone, update) {
      const anchors = [];
      if (lockFeet) {
        for (const c of chains) {
          if (c.leg && bone.getObjectById(c.upper.id)) anchors.push([c, pos(c.end), world(c.end)]);
        }
      }
      update();
      for (const [c, point, rotation] of anchors) {
        solve(c, point);
        setWorld(c.end, rotation);
      }
    }
    function rotate(axis, deltaDegrees, absolute = false) {
      if (disposed || !selected || !['x', 'y', 'z'].includes(axis) || !Number.isFinite(deltaDegrees)) return false;
      if (locked(selected)) { lockedError(); return false; }
      anchorFeet(selected, () => {
        if (absolute) selected.rotation[axis] = deltaDegrees * Math.PI / 180;
        else selected.rotateOnAxis(vec().setComponent('xyz'.indexOf(axis), 1), deltaDegrees * Math.PI / 180);
      });
      view.draw();
      keepTipInFrame();
      return true;
    }

    function locate(e) {
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left, y = e.clientY - rect.top;
      let hit, distance = e.pointerType === 'touch' ? 19 : 11;
      for (const p of points) {
        const d = Math.hypot(p.x - x, p.y - y);
        if (d <= distance) { hit = p; distance = d; }
      }
      return hit;
    }
    function stop(e) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
    function down(e) {
      if (drag) { stop(e); return; }
      if (!visible || e.button !== 0 || !e.isPrimary) return;
      const p = locate(e);
      if (!p) return; // Leave empty-space and wheel interactions to OrbitControls.
      stop(e);
      select(p.bone.name);
      if (locked(p.bone)) { lockedError(); return; }
      canvas.setPointerCapture(e.pointerId);
      controls.enabled = false;
      canvas.style.cursor = 'grabbing';
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, pose: read(joints), point: p, moved: false };
    }
    function move(e) {
      if (!drag) {
        if (!visible || e.buttons || e.pointerType === 'touch') return;
        const next = locate(e)?.bone;
        if (next !== hovered) {
          hovered = next;
          canvas.style.cursor = next ? (locked(next) ? 'not-allowed' : 'grab') : original.cursor;
          drawOverlay();
        }
        return;
      }
      if (drag.id !== e.pointerId) return;
      stop(e);
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 2) return;
      drag.moved = true;
      const { point: p } = drag;
      const b = p.bone;
      const target = vec().set(2 * (p.x + dx) / canvas.clientWidth - 1,
        1 - 2 * (p.y + dy) / canvas.clientHeight, p.z).unproject(camera);
      apply(joints, drag.pose);
      const end = chains.find(c => c.end === b);
      const mid = chains.find(c => c.lower === b);
      if (p.tip) {
        aim(b, tip(), target);
      } else if (end) {
        const shoulder = end.upper.parent;
        const reach = pos(end.lower).distanceTo(pos(end.upper)) + pos(end.lower).distanceTo(pos(b));
        if (!end.leg && shoulder?.isBone && shoulder !== rig.upper_chest &&
            /shoulder|clavicle/i.test(shoulder.name) && target.distanceTo(pos(end.upper)) > reach) {
          aim(shoulder, pos(end.upper), target, Math.PI / 7);
        }
        solve(end, target);
      } else if (mid) {
        aim(mid.upper, pos(b), target);
      } else {
        // Waist, torso and head handles pivot at the selected joint.
        const x = vec().set(1, 0, 0).applyQuaternion(camera.quaternion);
        const y = vec().set(0, 1, 0).applyQuaternion(camera.quaternion);
        const delta = quat().setFromAxisAngle(y, dx * .012).multiply(quat().setFromAxisAngle(x, dy * .012));
        anchorFeet(b, () => setWorld(b, delta.multiply(world(b))));
      }
      view.draw();
    }
    function finish(e) {
      if (!drag || drag.id !== e.pointerId) return;
      stop(e);
      const last = drag;
      drag = null;
      controls.enabled = original.enabled;
      canvas.style.cursor = original.cursor;
      if (canvas.hasPointerCapture(last.id)) canvas.releasePointerCapture(last.id);
      if (!last.moved) return;
      if (e.type === 'pointercancel') { set(last.pose); return; }
      keepTipInFrame();
      onChange?.();
    }
    function leave() {
      if (drag || !hovered) return;
      hovered = null;
      canvas.style.cursor = original.cursor;
      drawOverlay();
    }
    const listeners = {
      pointerdown: down, pointermove: move, pointerup: finish, pointercancel: finish,
      lostpointercapture: finish, pointerleave: leave
    };
    function dispose() {
      if (disposed) return;
      disposed = true;
      for (const [name, handler] of Object.entries(listeners)) canvas.removeEventListener(name, handler, true);
      if (drag && canvas.hasPointerCapture(drag.id)) canvas.releasePointerCapture(drag.id);
      drag = null;
      view.setOverlay(null);
      overlay.remove();
      canvas.style.cursor = original.cursor;
      scene.fog = original.fog;
      apply(joints, original.pose);
      controls.enabled = original.enabled;
      controls.target.copy(original.target);
      camera.position.copy(original.position);
      controls.update();
      view.draw();
      onDispose?.();
    }
    try {
      canvas.after(overlay);
      for (const [name, handler] of Object.entries(listeners)) canvas.addEventListener(name, handler, true);
      view.setOverlay(drawOverlay);
      scene.fog = null;
      apply(joints, idle || current || rest);
      model.updateMatrixWorld(true);
      resetCamera();
    } catch (error) {
      dispose();
      throw error;
    }
    return { model, boneNames: [...joints.keys()], current, rest, idle, weapon, resetCamera, viewAngle,
      ...idlePoses(model, joints, rig, chains),
      frameAll: poses => { if (!disposed) frameAll(view, model, joints, weapon, poses.filter(valid), 5); },
      read: () => read(joints), set, select, controls: configure, rotate, capture: () => capture(view, model), dispose };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { read, apply, firstPose, roles, detectWeapon, solve, chainsFor, idlePoses, create, fitClip, canonicalizeJoints };
  } else window.MotionPoseView = { read, apply, firstPose, create, fitClip, canonicalizeJoints };
})();

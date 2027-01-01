// Shared recipe limits. The server can read these without loading a renderer.
(function () {
  'use strict';

  const defaults = Object.freeze({ speed: 1, armSwing: 1, lean: 0, headTilt: 0 });
  const ranges = Object.freeze({
    speed: [0.5, 2], armSwing: [0, 1.6], lean: [-15, 25], headTilt: [-20, 20]
  });
  const three = () => typeof window === 'undefined' ? require('three') : window.THREE;

  function bodyPart(name) {
    const key = name.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/^mixamorig\d*|^jbip/, '');
    if (/^(?:spine\d*|chest|upperchest|cspine\d*|cchest|cupperchest)$/.test(key)) return 'spine';
    if (/^(?:c?head)$/.test(key)) return 'head';
    if (/^c?neck\d*$/.test(key)) return 'neck';
    if (/^(?:(?:left|right|l|r)(?:upper|lower|fore)?arm|(?:upper|lower|fore)?arm[lr])$/.test(key)) return 'arm';
    return null;
  }

  // Quaternion signs are arbitrary. Average samples in one hemisphere, weighted
  // by their time spans, so zero swing holds the actual arm pose of this clip.
  function swing(T, track, amount) {
    const { times, values } = track;
    const first = new T.Quaternion().fromArray(values);
    const sample = new T.Quaternion();
    const sum = new T.Vector4(0, 0, 0, 0);
    for (let i = 0; i < times.length; i++) {
      sample.fromArray(values, i * 4);
      const span = times[Math.min(times.length - 1, i + 1)] - times[Math.max(0, i - 1)];
      sum.addScaledVector(sample, first.dot(sample) < 0 ? -span : span);
    }
    const center = new T.Quaternion(sum.x, sum.y, sum.z, sum.w).normalize();
    const result = new T.Quaternion();
    for (let i = 0; i < values.length; i += 4) {
      result.slerpQuaternions(center, sample.fromArray(values, i), amount).toArray(values, i);
    }
  }

  // Rotations in the file are local. Convert the character's horizontal axis
  // into the parent's bind space before applying the extra pitch.
  function pitch(T, track, bone, degrees) {
    const axis = new T.Vector3(1, 0, 0);
    if (bone?.parent) axis.applyQuaternion(bone.parent.getWorldQuaternion(new T.Quaternion()).invert());
    const delta = new T.Quaternion().setFromAxisAngle(axis, degrees * Math.PI / 180);
    const q = new T.Quaternion();
    for (let i = 0; i < track.values.length; i += 4) {
      q.fromArray(track.values, i).premultiply(delta).normalize().toArray(track.values, i);
    }
  }

  // Only use joints deforming the visible mesh or their parents. A GLB can
  // contain extra, identically named skeletons that never drive the character.
  function joints(model) {
    const map = new Map();
    model.traverse(node => {
      if (!node.isSkinnedMesh) return;
      for (const joint of node.skeleton.bones) {
        for (let b = joint; b?.isBone && !map.has(b.name); b = b.parent) map.set(b.name, b);
      }
    });
    return map;
  }

  // The source has already gone through the same retargeting as the world.
  // Keep it immutable to allow A/B comparison and repeated edits in any order.
  function transform(source, params = {}, { model, en = false } = {}) {
    const T = three();
    const fail = (zh, english) => { throw new Error(en ? english : zh); };
    const p = { ...defaults, ...params };
    for (const [key, value] of Object.entries(p)) {
      const range = Object.hasOwn(ranges, key) && ranges[key];
      if (!range || !Number.isFinite(value) || value < range[0] || value > range[1]) {
        fail('动作参数无效 · ' + key, 'Invalid motion parameter · ' + key);
      }
    }
    if (!Number.isFinite(source?.duration) || source.duration <= 0) {
      fail('没有有效的动作时长', 'Missing or invalid clip duration');
    }
    const bones = model && joints(model);
    const rotations = source.tracks.filter(t => t.name.endsWith('.quaternion'));
    const parts = { arm: [], spine: [], neck: [], head: [] };
    const tracks = [];
    let moving = false;
    for (const original of rotations) {
      const name = original.name.slice(0, -'.quaternion'.length);
      if (bones && !bones.has(name)) continue;
      const track = original.clone();
      const { times, values } = track;
      if (!times.length || values.length !== 4 * times.length ||
          !times.every((t, i) => Number.isFinite(t) && t >= 0 && (!i || t > times[i - 1]))) {
        fail('旋转轨道格式不支持 · ' + name, 'Unsupported rotation track · ' + name);
      }
      const start = new T.Quaternion().fromArray(values).normalize();
      const q = new T.Quaternion();
      let changes = false;
      for (let i = 0; i < values.length; i += 4) {
        q.fromArray(values, i);
        if (!Number.isFinite(q.lengthSq()) || q.lengthSq() < 1e-10) {
          fail('骨骼旋转无效 · ' + name, 'Invalid joint rotation · ' + name);
        }
        q.normalize().toArray(values, i);
        if (Math.abs(q.dot(start)) < 1 - 1e-9) changes = true;
      }
      moving ||= changes;
      const part = bodyPart(name);
      if (part && (part !== 'arm' || changes)) parts[part].push({ track, bone: bones?.get(name) });
      track.scale(1 / p.speed);
      tracks.push(track);
    }
    if (!tracks.length || tracks.length < rotations.length * 0.25) {
      fail('动作骨骼与角色不匹配，请换用同骨架动作', 'Skeleton mismatch. Select a motion for this rig.');
    }
    if (!moving) fail('没有可播放的骨骼运动，文件可能只有静止姿势', 'No animated joints. This may be a static pose.');
    if (p.armSwing !== 1) {
      if (!parts.arm.length) fail('此片段没有可调整的摆臂动作', 'No animated arm joints for swing adjustment');
      for (const { track } of parts.arm) swing(T, track, p.armSwing);
    }
    if (p.lean) {
      if (!parts.spine.length) fail('缺少脊柱轨道，无法调整前倾', 'No spine track for lean adjustment');
      for (const { track, bone } of parts.spine) pitch(T, track, bone, p.lean / parts.spine.length);
    }
    if (p.headTilt) {
      const head = parts.head[0] || parts.neck[0];
      if (!head) fail('缺少头颈轨道，无法调整低头角度', 'No head or neck track for tilt adjustment');
      pitch(T, head.track, head.bone, p.headTilt);
    }
    const clip = new T.AnimationClip(source.name, source.duration / p.speed, tracks);
    return { clip, bones: bones?.size ?? tracks.length, tracks: tracks.length, applied: p };
  }

  // A single animation, with float32 time and rotation data only. We keep the
  // joint names and hierarchy for GLTFLoader, without exporting the model or
  // other scene objects. All payloads are already 4-byte aligned.
  function animationGLB(clip, model) {
    const T = three();
    const bones = joints(model);
    const nodes = [], roots = [], indices = new Map();
    const accessors = [], bufferViews = [], chunks = [];
    const animation = { name: clip.name, channels: [], samplers: [] };
    let byteLength = 0;
    function joint(bone) {
      if (indices.has(bone)) return indices.get(bone);
      const node = { name: bone.name, translation: bone.position.toArray() };
      const index = nodes.push(node) - 1;
      indices.set(bone, index);
      if (bone.parent?.isBone) {
        const parent = nodes[joint(bone.parent)];
        (parent.children ||= []).push(index);
      } else roots.push(index);
      return index;
    }
    function accessor(data, type) {
      const bufferView = bufferViews.push({ buffer: 0, byteOffset: byteLength, byteLength: data.byteLength }) - 1;
      byteLength += data.byteLength;
      chunks.push(data);
      const item = { bufferView, componentType: 5126, type, count: data.length / (type === 'VEC4' ? 4 : 1) };
      if (type === 'SCALAR') {
        item.min = [data[0]];
        item.max = [data[data.length - 1]];
      }
      return accessors.push(item) - 1;
    }
    for (const track of clip.tracks) {
      const node = joint(bones.get(track.name.slice(0, -'.quaternion'.length)));
      let times = track.times, values = track.values;
      // The longest source track might have been a discarded translation.
      // Preserve its duration by holding the last pose until the clip ends.
      const end = Math.fround(clip.duration);
      if (times[times.length - 1] < end) {
        const extended = new Float32Array(times.length + 1);
        extended.set(times);
        extended[times.length] = end;
        times = extended;
        const held = new Float32Array(values.length + 4);
        held.set(values);
        held.set(values.subarray(-4), values.length);
        values = held;
      }
      const sampler = animation.samplers.push({
        input: accessor(times, 'SCALAR'), output: accessor(values, 'VEC4'),
        interpolation: track.getInterpolation() === T.InterpolateDiscrete ? 'STEP' : 'LINEAR'
      }) - 1;
      animation.channels.push({ sampler, target: { node, path: 'rotation' } });
    }
    const json = new TextEncoder().encode(JSON.stringify({
      asset: { version: '2.0', generator: 'Genesis Motion Studio' },
      scene: 0, scenes: [{ nodes: roots }], nodes, animations: [animation],
      accessors, bufferViews, buffers: [{ byteLength }]
    }));
    const padding = new Uint8Array((4 - json.length % 4) % 4).fill(32);
    const length = json.length + padding.length;
    const header = new Uint32Array([0x46546c67, 2, 28 + length + byteLength, length, 0x4e4f534a]);
    const bin = new Uint32Array([byteLength, 0x004e4942]);
    return new Blob([header, json, padding, bin, ...chunks], { type: 'model/gltf-binary' });
  }

  const api = { ranges, defaults, joints, transform, animationGLB };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.MotionEngine = api;
})();

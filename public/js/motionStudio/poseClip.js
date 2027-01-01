// The editor and motion_compose share one clock, curve convention and GLB pose space.
(function () {
  'use strict';

  const T = typeof window === 'undefined' ? require('three') : window.THREE;
  const curves = new Set(['linear', 'smooth', 'in', 'out']);
  const recovery = 0.45;

  function sequence({ frames, options }) {
    if (!options?.returnToStart || frames.length < 2) return frames;
    return [...frames, { duration: recovery, curve: 'smooth', rotations: frames[0].rotations }];
  }

  function duration(poses) {
    return sequence(poses).reduce((total, frame) => total + frame.duration, 0);
  }

  // Validate only playback data. Screenshots, descriptions and task options live in the studio layer.
  function validate(poses, en = false) {
    const { boneNames, frames } = poses || {};
    if (!Array.isArray(frames) || frames.length < 2 || frames.length > 64) {
      return en ? 'Record 2 to 64 poses.' : '请记录 2 至 64 个关键姿势。';
    }
    if (!Array.isArray(boneNames) || !boneNames.length || boneNames.length > 256) {
      return en ? 'The rig must have 1 to 256 bones.' : '角色需要 1 至 256 根骨骼。';
    }
    const names = new Set();
    for (const name of boneNames) {
      const key = typeof name === 'string' && T.PropertyBinding.sanitizeNodeName(name.trim());
      if (!key || !/^[\p{L}\p{N}_. :()+-]{1,128}$/u.test(name) || names.has(key) || Object.hasOwn(Object.prototype, key)) {
        return en ? 'Invalid or duplicate bone name.' : '骨骼名称无效或重复。';
      }
      names.add(key);
    }
    const first = new T.Quaternion(), q = new T.Quaternion();
    let changed = false;
    for (const [i, frame] of frames.entries()) {
      const { duration: seconds, curve, rotations } = frame || {};
      if (!Number.isFinite(seconds) || (i ? seconds < 0.05 || seconds > 10 : seconds !== 0) || !curves.has(curve)) {
        return en ? 'Check the timing and curve of pose ' + (i + 1) + '.' : '请检查第 ' + (i + 1) + ' 帧的时长和曲线。';
      }
      if (!Array.isArray(rotations) || rotations.length !== boneNames.length * 4 || !rotations.every(Number.isFinite)) {
        return en ? 'Invalid joint data at pose ' + (i + 1) + '.' : '第 ' + (i + 1) + ' 帧的关节数据有误。';
      }
      for (let j = 0; j < rotations.length; j += 4) {
        const size = q.fromArray(rotations, j).lengthSq();
        if (!Number.isFinite(size) || Math.abs(size - 1) > 0.05) {
          return en ? 'Invalid rotation at pose ' + (i + 1) + '.' : '第 ' + (i + 1) + ' 帧的关节旋转无效。';
        }
        if (i && !changed) {
          first.fromArray(frames[0].rotations, j).normalize();
          changed = Math.abs(first.dot(q.normalize())) < 1 - 1e-9;
        }
      }
    }
    if (duration(poses) > 120 + 1e-9) {
      return en ? 'Shorten the motion to 120 seconds, including recovery.' : '请将动作总时长缩短到 120 秒以内，包含回到起始姿势的时间。';
    }
    if (!changed) {
      return en ? 'All poses are identical. Move a joint in at least one pose.' : '所有姿势都一样。请在其中一帧移动关节，再试一次。';
    }
    return null;
  }

  // At a smooth waypoint blend incoming and outgoing angular speeds. Both tangents
  // are projected onto the shared key's tangent plane. Reversals and holds stop;
  // two collinear movements at the same speed pass through without a pause.
  function endSlope(a, b, c, seconds, nextSeconds) {
    const ab = a.dot(b), bc = b.dot(c);
    const sinProduct = Math.sqrt(Math.max(0, 1 - ab * ab) * Math.max(0, 1 - bc * bc));
    if (sinProduct < 1e-10) return 0;
    const ac = a.dot(c) * (ab < 0 ? -1 : 1) * (bc < 0 ? -1 : 1);
    const alignment = Math.max(0, Math.min(1, (Math.abs(ab * bc) - ac) / sinProduct));
    const speed = Math.acos(Math.min(1, Math.abs(ab))) / seconds;
    const next = Math.acos(Math.min(1, Math.abs(bc))) / nextSeconds;
    return alignment * 2 * next / (speed + next);
  }

  // The curve belongs to the destination key. Timing changes only the fraction
  // along the shortest quaternion arc, never the pose itself.
  function interpolate(frames, i, u) {
    const before = frames[i - 2], from = frames[i - 1], to = frames[i], after = frames[i + 1];
    const a = new T.Quaternion(), b = new T.Quaternion(), q = new T.Quaternion();
    const result = new Array(from.rotations.length);
    for (let j = 0; j < result.length; j += 4) {
      a.fromArray(from.rotations, j).normalize();
      b.fromArray(to.rotations, j).normalize();
      let t = u;
      if (to.curve === 'in') t = u * u;
      if (to.curve === 'out') t = u * (2 - u);
      if (to.curve === 'smooth') {
        const start = before && from.curve === 'smooth'
          ? endSlope(b, a, q.fromArray(before.rotations, j).normalize(), to.duration, from.duration) : 0;
        const end = after?.curve === 'smooth'
          ? endSlope(a, b, q.fromArray(after.rotations, j).normalize(), to.duration, after.duration) : 0;
        t = u * u * (3 - 2 * u) + u * (1 - u) * ((1 - u) * start - u * end);
      }
      a.slerp(b, t).normalize().toArray(result, j);
    }
    return result;
  }

  function sample(poses, time) {
    const frames = sequence(poses);
    if (!frames.length) return [];
    if (time <= 0 || !Number.isFinite(time)) return frames[0].rotations.slice();
    let start = 0;
    for (let i = 1; i < frames.length; i++) {
      const span = frames[i].duration;
      if (time < start + span) return interpolate(frames, i, (time - start) / span);
      start += span;
    }
    return frames[frames.length - 1].rotations.slice();
  }

  function clip(poses, en = false) {
    const issue = validate(poses, en);
    if (issue) throw new Error(issue);
    const frames = sequence(poses);
    const { boneNames } = poses;
    // glTF LINEAR interpolates quaternion keys with SLERP. Uniform subdivisions
    // per curve preserve short strikes even for long clips. Pin every key exactly
    // and stay within the upload budget of 250,000 rotation samples.
    const budget = Math.floor(250000 / boneNames.length) - 1;
    const steps = Math.min(24, Math.floor(budget / (frames.length - 1)));
    const times = [0], values = boneNames.map(() => []);
    const current = new T.Quaternion(), previous = new T.Quaternion();
    function append(rotations) {
      for (let j = 0; j < values.length; j++) {
        const track = values[j];
        current.fromArray(rotations, j * 4).normalize();
        if (track.length && current.dot(previous.fromArray(track, track.length - 4)) < 0) {
          track.push(-current.x, -current.y, -current.z, -current.w);
        } else current.toArray(track, track.length);
      }
    }
    append(frames[0].rotations);
    let start = 0;
    for (let i = 1; i < frames.length; i++) {
      const frame = frames[i];
      // Include the midpoint even on straight segments. Near a half turn, float32
      // rounding of the end keys alone can otherwise select the opposite arc.
      const divisions = frame.curve === 'linear' ? 2 : steps;
      for (let k = 1; k < divisions; k++) {
        times.push(start + frame.duration * k / divisions);
        append(interpolate(frames, i, k / divisions));
      }
      start += frame.duration;
      times.push(start);
      append(frame.rotations);
    }
    const tracks = boneNames.map((name, i) => {
      const data = values[i];
      // Keep static tracks to restore the recorded stance even on a T-pose model.
      const held = data.every((v, j) => Math.abs(v - data[j % 4]) < 1e-10);
      return new T.QuaternionKeyframeTrack(name + '.quaternion',
        held ? [0, start] : times, held ? data.slice(0, 8) : data);
    });
    // These rotations are already local to the edited avatar, including any bind compensation.
    return new T.AnimationClip('GenesisLocalPose', start, tracks);
  }

  const api = { duration, validate, sample, clip };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.PoseClip = api;
})();

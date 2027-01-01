'use strict';

// 不解析上传者的场景树、材质和扩展。仅从已界定的 BIN 区间读取骨骼旋转，
// 再用干净的 Document 写出动作片段，原始文件不会被保存或提供下载。
const { StudioError } = require('./motionStudio');
const MAX_BYTES = 10 * 1024 * 1024;
const invalid = (message = '请上传有效的自包含 GLB 2.0 动作文件') => {
  throw new StudioError('INVALID_CLIP', message, 422);
};

function parseContainer(data) {
  if (!Buffer.isBuffer(data) || data.length < 32 || data.length > MAX_BYTES ||
      data.toString('latin1', 0, 4) !== 'glTF' || data.readUInt32LE(4) !== 2 ||
      data.readUInt32LE(8) !== data.length || data.readUInt32LE(16) !== 0x4e4f534a) invalid();
  const jsonSize = data.readUInt32LE(12);
  const end = 20 + jsonSize;
  if (jsonSize > 1024 * 1024 || jsonSize % 4 || end + 8 > data.length ||
      data.readUInt32LE(end + 4) !== 0x004e4942 || end + 8 + data.readUInt32LE(end) !== data.length) invalid();
  let gltf;
  try {
    gltf = JSON.parse(data.toString('utf8', 20, end));
  } catch {
    invalid();
  }
  const bin = data.subarray(end + 8);
  const { buffers, animations, nodes, images } = gltf || {};
  if (gltf?.asset?.version !== '2.0' || !Array.isArray(buffers) || buffers.length !== 1 ||
      !Number.isInteger(buffers[0]?.byteLength) || buffers[0].uri != null ||
      buffers[0].byteLength > bin.length || bin.length - buffers[0].byteLength > 3 ||
      (images && (!Array.isArray(images) || images.some(im => im?.uri != null)))) invalid();
  if (!Array.isArray(animations) || animations.length !== 1 || !Array.isArray(animations[0]?.channels) ||
      animations[0].channels.length > 1024 || !Array.isArray(animations[0].samplers) ||
      !Array.isArray(nodes) || nodes.length > 1024) invalid('请提供只含一段骨骼动作的 GLB');
  return { gltf, bin: bin.subarray(0, buffers[0].byteLength) };
}

function entry(list, index) {
  if (!Array.isArray(list) || !Number.isInteger(index) || !list[index]) invalid();
  return list[index];
}

function floats(gltf, bin, index, width, count) {
  const a = entry(gltf.accessors, index);
  const v = entry(gltf.bufferViews, a.bufferView);
  // 已有动作库经过 gltfpack 处理，常用有符号归一化整数存储四元数。
  const bytes = width === 4 && a.normalized === true
    ? (a.componentType === 5122 ? 2 : a.componentType === 5120 ? 1 : 0)
    : (a.componentType === 5126 && !a.normalized ? 4 : 0);
  const stride = v.byteStride ?? width * bytes;
  const start = v.byteOffset ?? 0, offset = a.byteOffset ?? 0;
  if (!bytes || a.type !== (width === 4 ? 'VEC4' : 'SCALAR') ||
      a.count !== count || a.sparse || v.buffer !== 0 || v.extensions ||
      ![stride, start, offset, v.byteLength].every(n => Number.isSafeInteger(n) && n >= 0) ||
      stride % 4 || start % bytes || offset % bytes || stride < width * bytes || stride > 252 ||
      start + v.byteLength > bin.length || offset + (count - 1) * stride + bytes * width > v.byteLength) {
    invalid('旋转关键帧需使用标准浮点时间和四元数');
  }
  const out = new Float32Array(count * width);
  for (let i = 0; i < count; i++) {
    for (let j = 0; j < width; j++) {
      const pos = start + offset + i * stride + j * bytes;
      const value = bytes === 4 ? bin.readFloatLE(pos) :
        Math.max(-1, bytes === 2 ? bin.readInt16LE(pos) / 32767 : bin.readInt8(pos) / 127);
      if (!Number.isFinite(value)) invalid('动作关键帧含无效数值');
      out[i * width + j] = value;
    }
  }
  return out;
}

// Only locked pose tasks have an exact pose contract. Use the same quaternion
// interpolants as the editor so sparse/held tracks and equivalent signs work.
function checkLockedPoses(poses, name, tracks) {
  const { QuaternionKeyframeTrack, InterpolateDiscrete, InterpolateLinear } = require('three');
  function mismatch(reason) {
    throw new StudioError('POSE_MISMATCH', reason +
      '。请用 motion_compose 合成，或从工作室导出 GenesisLocalPose，保留全部骨骼及每个锁定姿势的关键帧', 422);
  }
  if (name !== 'GenesisLocalPose') mismatch('锁定姿势需要当前模型的局部旋转片段 GenesisLocalPose');
  const times = new Set([0]);
  const channels = poses.boneNames.map(bone => {
    const track = tracks.get(bone);
    if (!track) mismatch('缺少锁定的骨骼 ' + bone);
    for (const time of track.times) times.add(time);
    const method = track.interpolation === 'STEP' ? InterpolateDiscrete : InterpolateLinear;
    return new QuaternionKeyframeTrack(bone, track.times, track.values, method).createInterpolant(new Float64Array(4));
  });
  const keys = [...times].sort((a, b) => a - b);
  const tolerance = Math.cos(0.1 * Math.PI / 360); // 0.1 degree rounding tolerance, antipodal signs accepted
  function match(bone, time, pose) {
    const v = channels[bone].evaluate(time);
    const i = 4 * bone;
    const dot = v[0]*pose[i] + v[1]*pose[i+1] + v[2]*pose[i+2] + v[3]*pose[i+3];
    return Math.abs(dot) >= tolerance;
  }
  function matches(time, pose) {
    return channels.every((_, j) => match(j, time, pose));
  }
  const frames = poses.frames;
  if (!matches(0, frames[0].rotations)) mismatch('第 1 帧与上传动作的起始姿势不一致');
  let cursor = 1;
  for (let i = 1; i < frames.length; i++) {
    const pose = frames[i].rotations, prev = frames[i-1].rotations;
    // Test the largest changed joint first, then the full rig. Each candidate
    // time is visited at most once, in playback order, regardless of retiming.
    let marker = 0, best = Infinity;
    for (let j = 0; j < pose.length; j += 4) {
      const dot = Math.abs(prev[j]*pose[j] + prev[j+1]*pose[j+1] + prev[j+2]*pose[j+2] + prev[j+3]*pose[j+3]);
      if (dot < best) { marker = j/4; best = dot; }
    }
    while (cursor < keys.length && (!match(marker, keys[cursor], pose) || !matches(keys[cursor], pose))) cursor++;
    if (cursor >= keys.length) mismatch('按顺序未找到与第 ' + (i+1) + ' 帧一致的锁定姿势');
    cursor++;
  }
  const target = poses.options.returnToStart ? frames[0] : frames.at(-1);
  if (!matches(keys.at(-1), target.rotations)) mismatch(poses.options.returnToStart ? '结尾没有恢复至第 1 帧' : '结尾未保持最后一帧');
}

async function sanitizeClip(data, lockedPoses = null) {
  const { gltf, bin } = parseContainer(data);
  const { Document, NodeIO } = await import('@gltf-transform/core');
  const { PropertyBinding, Quaternion } = require('three');
  const source = gltf.animations[0];
  const doc = new Document();
  const buffer = doc.createBuffer();
  const scene = doc.createScene();
  doc.getRoot().setDefaultScene(scene);
  // 姿势编辑器按当前模型局部坐标导出。仅保留这个标记，以免播放时再次做骨架补偿。
  const clip = doc.createAnimation(source.name === 'GenesisLocalPose' ? 'GenesisLocalPose' : 'Motion');
  const names = new Set();
  const tracks = lockedPoses ? new Map() : null;
  let moving = false, keys = 0;
  for (const channel of source.channels) {
    if (channel?.target?.path !== 'rotation') continue;
    const { name } = entry(gltf.nodes, channel.target.node);
    if (typeof name !== 'string' || !/^[\p{L}\p{N}_. :()+-]{1,128}$/u.test(name)) {
      invalid('所有旋转骨骼都需要有效名称');
    }
    const binding = PropertyBinding.sanitizeNodeName(name.trim());
    if (!binding || names.has(binding) || Object.hasOwn(Object.prototype, binding)) {
      invalid('旋转骨骼名称为空、保留或重复');
    }
    names.add(binding);
    const sampler = entry(source.samplers, channel.sampler);
    const interpolation = sampler.interpolation ?? 'LINEAR';
    if (!['LINEAR', 'STEP'].includes(interpolation)) invalid('请导出 LINEAR 或 STEP 旋转轨道');
    const { count } = entry(gltf.accessors, sampler.input);
    if (!Number.isInteger(count) || count < 1 || count > 18000 || (keys += count) > 250000) invalid('关键帧数量异常或超过上限');
    const times = floats(gltf, bin, sampler.input, 1, count);
    const values = floats(gltf, bin, sampler.output, 4, count);
    const q = new Quaternion();
    let first;
    for (let i = 0; i < count; i++) {
      if (times[i] < 0 || times[i] > 120 || (i && times[i] <= times[i - 1])) {
        invalid('关键帧时间需递增，片段最长 120 秒');
      }
      q.fromArray(values, i * 4);
      if (Math.abs(q.lengthSq() - 1) > 0.05) invalid('骨骼旋转不是有效的单位四元数');
      q.normalize().toArray(values, i * 4);
      if (!i) first = q.clone();
      else if (Math.abs(first.dot(q)) < 1 - 1e-9 && times[i] - times[0] >= 0.001) moving = true;
    }
    tracks?.set(binding, { times, values, interpolation });
    const node = doc.createNode(binding);
    scene.addChild(node);
    const dest = doc.createAnimationSampler().setInterpolation(interpolation)
      .setInput(doc.createAccessor().setType('SCALAR').setArray(times).setBuffer(buffer))
      .setOutput(doc.createAccessor().setType('VEC4').setArray(values).setBuffer(buffer));
    clip.addSampler(dest);
    clip.addChannel(doc.createAnimationChannel().setTargetNode(node).setTargetPath('rotation').setSampler(dest));
  }
  if (lockedPoses) checkLockedPoses(lockedPoses, source.name, tracks);
  if (!moving) invalid('没有可播放的骨骼旋转，请勿上传静止姿势或空模型');
  return Buffer.from(await new NodeIO().writeBinary(doc));
}

module.exports = { sanitizeClip, MAX_BYTES };

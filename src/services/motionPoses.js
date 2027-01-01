'use strict';

const { PropertyBinding } = require('three');
const { StudioError } = require('./motionStudio');
const { readRig } = require('./motionRig');
const { validate } = require('../../public/js/motionStudio/poseClip');

const prefix = 'data:image/jpeg;base64,';
const bytes = 64 * 1024;
const invalid = message => { throw new StudioError('INVALID_POSES', message, 422); };

async function jpeg(uri, frame) {
  const reason = '第 ' + frame + ' 帧需要有效的 JPEG 正面和侧面截图，每张至多 256 × 256 像素、64 KiB';
  if (typeof uri !== 'string' || !uri.startsWith(prefix) || uri.length > prefix.length + 4 * Math.ceil(bytes / 3)) invalid(reason);
  const base64 = uri.slice(prefix.length);
  const raw = Buffer.from(base64, 'base64');
  if (raw.length > bytes || raw[0] !== 255 || raw[1] !== 216 || raw.toString('base64') !== base64) invalid(reason);
  // 验证真实图像并移除元数据。拒绝任何外链、非 JPEG 载荷和超大输入。
  const sharp = require('sharp');
  try {
    const input = sharp(raw, { limitInputPixels: 256 * 256, failOn: 'warning' });
    const { width, height, format } = await input.metadata();
    if (format === 'jpeg' && width <= 256 && height <= 256) {
      const clean = await input.jpeg({ quality: 90 }).toBuffer();
      if (clean.length <= bytes) return clean;
    }
  } catch { /* 不返回图像库内部信息 */ }
  invalid(reason);
}

function normalize(values) {
  const output = values.slice();
  for (let i = 0; i < output.length; i += 4) {
    const norm = Math.hypot(output[i], output[i+1], output[i+2], output[i+3]);
    for (let j = i; j < i + 4; j++) output[j] /= norm;
  }
  return output;
}

async function prepare(poses) {
  const { boneNames, frames, options, weapon } = poses;
  if (!Array.isArray(boneNames) || !boneNames.length || boneNames.length > 256) invalid('当前支持 1 至 256 根骨骼');
  if (!Array.isArray(frames) || frames.length < 2 || frames.length > 64) invalid('需要记录 2 至 64 帧');
  const switches = ['lockPoses', 'coordinate', 'returnToStart'];
  if (!options || switches.some(k => typeof options[k] !== 'boolean')) invalid('请指定姿势锁定、身体协调和回到起点选项');
  const summary = {
    boneNames, frames: [], options: Object.fromEntries(switches.map(k => [k, options[k]]))
  };
  if (weapon != null) {
    if (!boneNames.includes(weapon.boneName) || !Array.isArray(weapon.tip) || weapon.tip.length !== 3 ||
        !weapon.tip.every(v => Number.isFinite(v) && Math.abs(v) <= 1e6)) invalid('武器骨骼或剑尖局部坐标无效');
    summary.weapon = { boneName: weapon.boneName, tip: weapon.tip };
  }
  const problem = validate(poses);
  if (problem) invalid(problem);
  if (boneNames.some(n => PropertyBinding.sanitizeNodeName(n) !== n)) invalid('请使用角色实际加载的骨骼名称');
  const data = [];
  for (const [i, { duration, curve, rotations, note = '', front, side }] of frames.entries()) {
    if (typeof note !== 'string' || note.length > 120 || note.includes('\0')) invalid('每个关键姿势的说明至多 120 字');
    summary.frames.push({ duration, curve, note: note.trim() });
    const [a, b] = await Promise.all([jpeg(front, i+1), jpeg(side, i+1)]);
    data.push({ rotations: normalize(rotations), front: a, side: b });
  }
  return { summary, frames: data };
}

async function checkRig(modelUrl, boneNames) {
  if (!modelUrl) invalid('此模板没有可用的角色模型');
  const rig = await readRig(modelUrl);
  // 外部模型或超大模型的骨架无法安全地从本站读取，此时仍校验已提交的整组关节数据。
  if (!rig.boneNames.length || rig.truncated) return;
  const names = new Set(rig.boneNames.map(name => PropertyBinding.sanitizeNodeName(name)));
  if (boneNames.some(n => !names.has(n)) || names.size !== boneNames.length) {
    throw new StudioError('MODEL_CHANGED', '角色骨架与关键姿势不匹配，请重新加载模型', 409);
  }
}

async function saveFrames(db, worldId, taskId, frames) {
  const values = [worldId, taskId];
  const tuples = frames.map(({ rotations, front, side }, i) => {
    const offset = values.length;
    values.push(JSON.stringify(rotations), front, side);
    return '($1,$2,' + (i + 1) + ',$' + (offset + 1) + ',$' + (offset + 2) + ',$' + (offset + 3) + ')';
  });
  await db.query('INSERT INTO motion_studio_frames (world_id,task_id,frame,rotations,front,side) VALUES ' +
    tuples.join(','), values);
}

async function readFrames(db, worldId, task, frame, images) {
  const frames = task.poses.frames;
  const params = [worldId, task.id];
  if (frame !== undefined) {
    if (!Number.isInteger(frame) || frame < 1 || frame > frames.length) invalid('关键帧序号应在 1 至 ' + frames.length + ' 之间');
    params.push(frame);
  }
  const { rows } = await db.query('SELECT frame,rotations' + (images ? ',front,side' : '') +
    ' FROM motion_studio_frames WHERE world_id=$1 AND task_id=$2' +
    (frame === undefined ? ' ORDER BY frame' : ' AND frame=$3'), params);
  if (rows.length !== (frame === undefined ? frames.length : 1)) {
    throw new StudioError('MISSING_FRAME', '关键姿势不完整，请重新提交任务', 409);
  }
  return rows.map(row => ({
    ...frames[row.frame - 1], rotations: row.rotations,
    ...(images && { front: prefix + row.front.toString('base64'), side: prefix + row.side.toString('base64') })
  }));
}

function checkSegments(poses, segments) {
  if (segments === undefined) return;
  if (!Array.isArray(segments) || segments.length !== poses.frames.length - 1 ||
      segments.some(s => !s || typeof s !== 'object' || !Object.hasOwn(s, 'duration') || !Object.hasOwn(s, 'curve') ||
        Object.keys(s).length !== 2)) {
    invalid('请为相邻两帧各提供一组 duration 和 curve，不含起始帧或自动回到起点的时间');
  }
  const frames = poses.frames.map((f, i) => i === 0 ? f : { ...f, ...segments[i - 1] });
  const problem = validate({ ...poses, frames });
  if (problem) invalid(problem);
}

module.exports = { prepare, checkRig, saveFrames, readFrames, checkSegments };

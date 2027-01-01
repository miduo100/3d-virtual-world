/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * verifyService.js — 发布后自检（穷人版 critic.play，P4）（2026-12-16）
 * 纯服务端几何检查，不渲染：贴地 / 边界 / 重叠 / 视野。回答"对象 X 现在的状态对不对 / 在不在视野里"。
 */
'use strict';

const wl = require('./writeLayer');
const terrainGround = require('../worldai/assembly/terrainGround');
const viewStore = require('./viewContextStore');

const FLOAT_TOLERANCE = 0.5;   // 贴地容差（米）
const FOV_BUFFER = 1.2;        // 视野夹角缓冲系数

/** 相机前向向量（与 worldViewBeacon 的 yaw 约定同源：0°=+Z、90°=+X，pitch 负=俯视） */
function forwardOf(cam) {
  const yaw = ((Number(cam.yaw) || 0) * Math.PI) / 180;
  const pitch = ((Number(cam.pitch) || 0) * Math.PI) / 180;
  return { x: Math.sin(yaw) * Math.cos(pitch), y: Math.sin(pitch), z: Math.cos(yaw) * Math.cos(pitch) };
}

/** 视野检查：目标是否在相机前向 ±(fov/2×buffer) 内 */
function inView(cam, tx, tz) {
  const dx = tx - Number(cam.x), dz = tz - Number(cam.z);
  const dist = Math.hypot(dx, dz);
  if (dist < 0.01) return { onScreen: true, dist: 0, angle: 0 };
  const f = forwardOf(cam);
  const fLen = Math.hypot(f.x, f.z) || 1;
  const dot = (dx * f.x + dz * f.z) / (dist * fLen);
  const angle = Math.acos(Math.max(-1, Math.min(1, dot))) * 180 / Math.PI;
  const halfFov = ((Number(cam.fov) || 60) / 2) * FOV_BUFFER;
  return { onScreen: angle <= halfFov, dist: Number(dist.toFixed(1)), angle: Number(angle.toFixed(1)) };
}

/** 检查单个对象。camera 不传则回退 viewStore.latest() 信标相机，都没有则跳过视野。 */
async function checkObject(objectId, camera) {
  const o = await wl.getObject(objectId);
  const checks = [];
  let expectedY = null;

  // 贴地
  try {
    expectedY = await terrainGround.groundAt(o.position.x, o.position.z);
    const dy = o.position.y - expectedY;
    if (Math.abs(dy) > FLOAT_TOLERANCE) {
      checks.push({ key: 'floating', level: dy > 0 ? 'warn' : 'warn', label: dy > 0 ? `floating（悬空，y=${o.position.y}，期望 ${expectedY.toFixed(1)}）` : `buried（陷入地下，y=${o.position.y}，期望 ${expectedY.toFixed(1)}）` });
    } else {
      checks.push({ key: 'ground', level: 'ok', label: `贴地正常（y=${o.position.y}，期望 ${expectedY.toFixed(1)}）` });
    }
  } catch (e) {
    checks.push({ key: 'ground', level: 'skip', label: '贴地检查跳过（地形读不到）' });
  }

  // 边界
  if (Math.abs(o.position.x) > wl.WORLD_HALF_EXTENT || Math.abs(o.position.z) > wl.WORLD_HALF_EXTENT) {
    checks.push({ key: 'bounds', level: 'err', label: `out_of_bounds（x=${o.position.x}, z=${o.position.z}，边界 ±${wl.WORLD_HALF_EXTENT}）` });
  } else {
    checks.push({ key: 'bounds', level: 'ok', label: `边界内（x=${o.position.x}, z=${o.position.z}）` });
  }

  // 重叠
  const newRadius = wl.footprintRadius(o.unit_radius, o.scale.x, o.scale.z);
  const searchRadius = Math.max(20, newRadius * 2);
  const nearby = await wl.nearbyOf(o.position.x, o.position.z, searchRadius, String(o.id), newRadius);
  const conflicts = nearby.filter((n) => n.conflict);
  if (conflicts.length) {
    checks.push({ key: 'overlap', level: 'warn', label: `与 ${conflicts.length} 个对象重叠：${conflicts.map((c) => `[${c.id}] ${c.name || '(无名)'}`).join('、')}` });
  } else {
    checks.push({ key: 'overlap', level: 'ok', label: `附近 ${searchRadius.toFixed(1)}m 内未发现水平重叠` });
  }

  // 视野
  let cam = camera;
  if (!cam) { const rec = viewStore.latest(); cam = rec ? rec.view : null; }
  if (cam && typeof cam.x === 'number') {
    const v = inView(cam, o.position.x, o.position.z);
    checks.push({ key: 'view', level: v.onScreen ? 'ok' : 'warn', label: v.onScreen ? `on_screen（距离 ${v.dist}m，偏角 ${v.angle}°）` : `off_screen（距离 ${v.dist}m，偏角 ${v.angle}°，相机没对着它）` });
  } else {
    checks.push({ key: 'view', level: 'skip', label: '视野检查跳过（无相机参数，也无管理员信标）' });
  }

  // 信息项
  const info = { visible: o.visible !== false, has_collision: !!o.has_collision, is_locked: !!o.is_locked };

  const errs = checks.filter((c) => c.level === 'err').length;
  const warns = checks.filter((c) => c.level === 'warn').length;
  const verdict = errs ? '❌ 有问题' : (warns ? '⚠️ 基本正常，有提醒' : '✅ 全部正常');

  return { object: { id: String(o.id), name: o.name, type: o.type, position: o.position, expectedY, info }, checks, verdict, info };
}

/** 区域自检：检查某坐标附近是否可摆放（贴地/边界/重叠/视野），无特定对象。 */
async function checkArea(x, z, radius = 30, camera, objectRadius = 1) {
  if (![x, z, radius, objectRadius].every(Number.isFinite) || radius <= 0 || objectRadius <= 0) {
    throw Object.assign(new Error('x/z 必须为有限坐标，radius 和 objectRadius 必须为有限正数'), { code: 'POSITION_INVALID' });
  }
  const checks = [];
  // 边界
  try {
    await wl.guardPlacement(x, z);
    checks.push({ key: 'bounds', level: 'ok', label: '落点在边界内' });
  } catch (e) {
    if (e.code !== 'OUT_OF_BOUNDS' && e.code !== 'SPAWN_PROTECTED') throw e;
    checks.push({ key: 'bounds', level: 'err', label: e.message });
  }
  // 贴地
  try {
    const gy = await terrainGround.groundAt(x, z);
    checks.push({ key: 'ground', level: 'ok', label: `贴地高度 y=${gy.toFixed(1)}` });
  } catch (e) {
    checks.push({ key: 'ground', level: 'skip', label: '贴地检查跳过' });
  }
  // 重叠（附近对象）
  const searchRadius = Math.max(radius, objectRadius);
  const nearby = await wl.nearbyOf(x, z, searchRadius, -1, objectRadius);
  const conflicts = nearby.filter((n) => n.conflict);
  const info = `拟放半径 ${objectRadius}m，搜索半径 ${searchRadius}m`;
  if (conflicts.length) {
    checks.push({ key: 'overlap', level: 'warn', label: `${info}，可能与 ${conflicts.length === 20 ? '至少 ' : ''}${conflicts.length} 个对象水平重叠：${conflicts.slice(0, 5).map(o => '[' + o.id + '] ' + (o.name || '无名') + ' ' + o.distance + 'm').join('、')}` });
  } else {
    checks.push({ key: 'overlap', level: 'ok', label: `${info}，未发现水平重叠` });
  }
  // 视野
  let cam = camera;
  if (!cam) { const rec = viewStore.latest(); cam = rec ? rec.view : null; }
  if (cam && typeof cam.x === 'number') {
    const v = inView(cam, x, z);
    checks.push({ key: 'view', level: v.onScreen ? 'ok' : 'warn', label: v.onScreen ? `on_screen（距离 ${v.dist}m）` : `off_screen（距离 ${v.dist}m，偏角 ${v.angle}°）` });
  } else {
    checks.push({ key: 'view', level: 'skip', label: '视野检查跳过（无相机/信标）' });
  }
  const errs = checks.filter((c) => c.level === 'err').length;
  const warns = checks.filter((c) => c.level === 'warn').length;
  const verdict = errs ? '❌ 有问题' : (warns ? '⚠️ 基本正常' : '✅ 全部正常');
  return { area: { x, z, radius: searchRadius, objectRadius }, checks, verdict };
}

module.exports = { checkObject, checkArea, inView, forwardOf };

/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * writeTransform.js — builder 对象变换写层（P1）（2026-12-16）
 * moveObject / rotateObject / scaleObject / updateObjectFlags。
 * 从 writeLayer.js 拆出（避免其超 500 行）；相对摆放/贴地/边界依赖 writeLayer 的纯函数（惰性 require 防循环）。
 */
'use strict';

const { query } = require('../database/db');
const terrainGround = require('../worldai/assembly/terrainGround');

/** 读对象当前变换（供 move/rotate/scale 前取值） */
async function _transformOf(id) {
  const r = await query(
    'SELECT id, position_x, position_y, position_z, rotation_x, rotation_y, rotation_z, scale_x, scale_y, scale_z FROM world_objects WHERE id = $1::int LIMIT 1',
    [id]
  );
  if (!r.rows.length) {
    const err = new Error('OBJECT_NOT_FOUND：找不到该对象');
    err.code = 'OBJECT_NOT_FOUND';
    throw err;
  }
  return r.rows[0];
}

/** 相对方位向量（three.js 局部 -Z 为「前方」） */
function dirOf(relation, ryDeg) {
  const rad = ryDeg * Math.PI / 180;
  const dirs = {
    center: { x: 0, z: 0 }, front: { x: -Math.sin(rad), z: -Math.cos(rad) },
    back: { x: Math.sin(rad), z: Math.cos(rad) }, right: { x: Math.cos(rad), z: -Math.sin(rad) },
    left: { x: -Math.cos(rad), z: Math.sin(rad) },
  };
  return dirs[relation] || dirs.center;
}

/** 移动：改 position（可相对 relativeTo，或绝对 x/z；snap 可贴地）。返回 { id, position, prev } */
async function moveObject(args) {
  const a = args || {};
  const id = a.objectId != null ? a.objectId : a.id;
  if (id == null) { const e = new Error('ARG_MISSING：objectId 必填'); e.code = 'ARG_MISSING'; throw e; }
  const cur = await _transformOf(id);
  let x = Number(cur.position_x), z = Number(cur.position_z), y = Number(cur.position_y);
  if (a.relativeTo != null) {
    const { getObject } = require('./writeLayer');
    const rel = await getObject(a.relativeTo);
    const d = Number(a.distance) || 2;
    const dir = dirOf(a.relation, (rel.rotation && rel.rotation.y) || 0);
    x = rel.position.x + dir.x * d; z = rel.position.z + dir.z * d;
  } else {
    if (a.x != null) x = Number(a.x);
    if (a.z != null) z = Number(a.z);
    if (a.y != null) y = Number(a.y);
  }
  const { guardPlacement } = require('./writeLayer');
  await guardPlacement(x, z);
  if (a.snap === 'ground') { try { y = await terrainGround.groundAt(x, z); } catch (e) { y = 0; } }
  const r = await query(
    'UPDATE world_objects SET position_x=$1, position_y=$2, position_z=$3, updated_at=NOW() WHERE id=$4::int RETURNING id',
    [x, y, z, id]
  );
  return { id: String(id), position: { x, y, z }, prev: { x: cur.position_x, y: cur.position_y, z: cur.position_z } };
}

/** 旋转：改 rotation_y（度）。返回 { id, rotation_y, prev } */
async function rotateObject(args) {
  const a = args || {};
  const id = a.objectId != null ? a.objectId : a.id;
  const rotY = Number(a.rotation_y);
  if (id == null) { const e = new Error('ARG_MISSING：objectId 必填'); e.code = 'ARG_MISSING'; throw e; }
  if (!Number.isFinite(rotY)) { const e = new Error('ARG_MISSING：rotation_y 必填（度）'); e.code = 'ARG_MISSING'; throw e; }
  const cur = await _transformOf(id);
  const r = await query('UPDATE world_objects SET rotation_y=$1, updated_at=NOW() WHERE id=$2::int RETURNING id', [rotY, id]);
  return { id: String(id), rotation_y: rotY, prev: cur.rotation_y };
}

/** 缩放：改 scale_x/y/z（支持 uniform 一键等比）。返回 { id, scale, prev } */
async function scaleObject(args) {
  const a = args || {};
  const id = a.objectId != null ? a.objectId : a.id;
  if (id == null) { const e = new Error('ARG_MISSING：objectId 必填'); e.code = 'ARG_MISSING'; throw e; }
  const cur = await _transformOf(id);
  let sx = Number(cur.scale_x), sy = Number(cur.scale_y), sz = Number(cur.scale_z);
  if (a.uniform != null) { sx = sy = sz = Number(a.uniform); }
  if (a.scale_x != null) sx = Number(a.scale_x);
  if (a.scale_y != null) sy = Number(a.scale_y);
  if (a.scale_z != null) sz = Number(a.scale_z);
  const r = await query('UPDATE world_objects SET scale_x=$1, scale_y=$2, scale_z=$3, updated_at=NOW() WHERE id=$4::int RETURNING id',
    [sx, sy, sz, id]);
  return { id: String(id), scale: { x: sx, y: sy, z: sz }, prev: { x: cur.scale_x, y: cur.scale_y, z: cur.scale_z } };
}

/** 属性更新：has_collision/visible/cast_shadow/receive_shadow/is_locked（只改显式传入的）。 */
async function updateObjectFlags(args) {
  const a = args || {};
  const id = a.objectId != null ? a.objectId : a.id;
  if (id == null) { const e = new Error('ARG_MISSING：objectId 必填'); e.code = 'ARG_MISSING'; throw e; }
  const cur = await query('SELECT has_collision, visible, cast_shadow, receive_shadow, is_locked FROM world_objects WHERE id=$1::int', [id]);
  if (!cur.rows.length) { const e = new Error('OBJECT_NOT_FOUND：找不到该对象'); e.code = 'OBJECT_NOT_FOUND'; throw e; }
  const c = cur.rows[0];
  const nc = a.has_collision != null ? !!a.has_collision : c.has_collision;
  const nv = a.visible != null ? !!a.visible : c.visible;
  const ncs = a.cast_shadow != null ? !!a.cast_shadow : c.cast_shadow;
  const nrs = a.receive_shadow != null ? !!a.receive_shadow : c.receive_shadow;
  const nl = a.is_locked != null ? !!a.is_locked : c.is_locked;
  await query('UPDATE world_objects SET has_collision=$1, visible=$2, cast_shadow=$3, receive_shadow=$4, is_locked=$5, updated_at=NOW() WHERE id=$6::int',
    [nc, nv, ncs, nrs, nl, id]);
  return { id: String(id), flags: { has_collision: nc, visible: nv, cast_shadow: ncs, receive_shadow: nrs, is_locked: nl }, prev: c };
}

module.exports = { moveObject, rotateObject, scaleObject, updateObjectFlags };

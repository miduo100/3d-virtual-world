/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * bundleLayout.js — 组合套件布局计算（P2.5）（2026-12-16）
 * 锚点 (x, z, r) + 槽位局部坐标 (u, v) → 世界坐标；变体/子集展开。
 * r 单位度：前向 f=(sin r, cos r)（0°=+Z，90°=+X），右向 ru=(-cos r, sin r)（three 右手系）。
 */
'use strict';

/** 锚点 + 局部坐标 → 世界坐标（四舍五入 0.01m）。返回 {x, z}。 */
function localToWorld(anchor, u, v) {
  const r = ((Number(anchor.rotation) || 0) * Math.PI) / 180;
  const f = { x: Math.sin(r), z: Math.cos(r) };        // 前向
  const ru = { x: -f.z, z: f.x };                        // 右向
  const x = Number(anchor.x) + Number(u) * ru.x + Number(v) * f.x;
  const z = Number(anchor.z) + Number(u) * ru.z + Number(v) * f.z;
  return { x: Math.round(x * 100) / 100, z: Math.round(z * 100) / 100 };
}

/** 展开一个槽位为多件摆放计划：每件 { slotKey, label, index, world:{x,z}, rotation_y } */
function expandSlot(slot, anchor, startIdx) {
  const layouts = Array.isArray(slot.layout) ? slot.layout : [{ u: 0, v: 0 }];
  return layouts.map((lp, i) => {
    const pos = localToWorld(anchor, lp.u, lp.v);
    return {
      slotKey: slot.key,
      label: layouts.length > 1 ? `${slot.label} #${i + 1}` : slot.label,
      index: startIdx + i,
      world: pos,
      rotation_y: (Number(anchor.rotation) || 0) + (Number(slot.rot_off) || 0),
      slot,
    };
  });
}

/** 按变体 key 列表 + 槽位表，展开成完整摆放计划（有序）。返回 { plans, skipped } */
function expandBundle(bundle, anchor, slotKeys) {
  const map = {};
  for (const s of bundle.slots) map[s.key] = s;
  const plans = [];
  let idx = 0;
  for (const k of slotKeys) {
    const slot = map[k];
    if (!slot || !Object.hasOwn(map, k)) throw Object.assign(new Error('未知槽位 ' + k), { code: 'SLOT_NOT_FOUND' });
    plans.push(...expandSlot(slot, anchor, idx));
    idx += (Array.isArray(slot.layout) ? slot.layout.length : 0);
  }
  return { plans, slotMap: map };
}

/** 解析要摆的槽位 key 列表：parts 参数优先，否则 variant，否则 full */
function resolveSlotKeys(bundle, parts, variant) {
  if (parts !== undefined && (!Array.isArray(parts) || !parts.length || new Set(parts).size !== parts.length)) {
    throw Object.assign(new Error('parts 必须是非空、不重复的槽位列表'), { code: 'PARTS_INVALID' });
  }
  const v = variant ?? 'full';
  if (!parts && !Object.hasOwn(bundle.variants, v)) {
    throw Object.assign(new Error('未知变体 ' + v + '。可用：' + Object.keys(bundle.variants).join(', ')), { code: 'VARIANT_NOT_FOUND' });
  }
  const keys = parts || bundle.variants[v];
  const valid = bundle.slots.map(s => s.key);
  const invalid = keys.filter(k => !valid.includes(k));
  if (invalid.length) throw Object.assign(new Error('未知槽位 ' + invalid.join(', ') + '。可用：' + valid.join(', ')), { code: 'SLOT_NOT_FOUND' });
  return keys.slice();
}

module.exports = { localToWorld, expandSlot, expandBundle, resolveSlotKeys };

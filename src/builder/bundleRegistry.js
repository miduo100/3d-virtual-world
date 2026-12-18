/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * bundleRegistry.js — 组合套件注册表（P2.5）（2026-12-16）
 * 启动时读 src/builder/bundles/*.json，校验必填字段，导出 list() / get(id)。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const BUNDLES_DIR = path.join(__dirname, 'bundles');

let _loaded = false;
let _bundles = []; // 校验通过的 bundle 对象

function _validate(b) {
  const errs = [];
  if (!b || typeof b !== 'object') return ['不是合法对象'];
  if (!b.id || typeof b.id !== 'string') errs.push('缺 id');
  if (!b.title || typeof b.title !== 'string') errs.push('缺 title');
  if (!Array.isArray(b.slots) || !b.slots.length) errs.push('slots 必须是非空数组');
  else {
    b.slots.forEach((s, i) => {
      if (!s.key || typeof s.key !== 'string') errs.push(`slots[${i}] 缺 key`);
      if (!s.label || typeof s.label !== 'string') errs.push(`slots[${i}] 缺 label`);
    });
  }
  if (b.variants !== undefined && (typeof b.variants !== 'object' || b.variants === null)) errs.push('variants 必须是对象');
  return errs;
}

function load() {
  if (_loaded) return;
  _loaded = true;
  let files = [];
  try { files = fs.readdirSync(BUNDLES_DIR); } catch (e) { files = []; }
  for (const f of files) {
    if (!f.endsWith('.json')) continue;
    try {
      const raw = fs.readFileSync(path.join(BUNDLES_DIR, f), 'utf-8');
      const b = JSON.parse(raw);
      const errs = _validate(b);
      if (errs.length) {
        console.warn(`[bundleRegistry] 跳过 ${f}（校验失败）: ${errs.join('; ')}`);
        continue;
      }
      if (!b.variants) b.variants = {};
      _bundles.push(b);
    } catch (e) {
      console.warn(`[bundleRegistry] 读取 ${f} 失败: ${e && e.message}`);
    }
  }
}

/** 摘要列表（不含 slots 详情） */
function list() {
  load();
  return _bundles.map((b) => {
    const variants = Object.keys(b.variants || {});
    const partCounts = {};
    for (const v of variants) {
      partCounts[v] = _slotKeyCount(b, b.variants[v]);
    }
    return {
      id: b.id,
      title: b.title,
      description: b.description || '',
      slotCount: b.slots.length,
      variants,
      partCounts,
    };
  });
}

/** 某变体/子集的件数（layout 数组长度累加） */
function _slotKeyCount(bundle, keys) {
  const map = {};
  for (const s of bundle.slots) map[s.key] = s;
  let n = 0;
  for (const k of keys) {
    const slot = map[k];
    if (!slot) continue;
    n += (Array.isArray(slot.layout) ? slot.layout.length : 0);
  }
  return n;
}

/** 按 id 取完整 bundle（含 slots） */
function get(id) {
  load();
  return _bundles.find((b) => b.id === id) || null;
}

module.exports = { list, get, _load: load };

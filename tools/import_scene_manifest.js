#!/usr/bin/env node
/**
 * import_scene_manifest.js —— 按场景清单把拆好的 GLB 批量摆进创世世界
 * 济宁米多信息科技有限公司 · 创世 Genesis 资产链路
 *
 * 它解决的问题：一堆单件 GLB + 一份 manifest.json，导入后**不用人工一个个调坐标**。
 *
 * 走的是产品自身的接口，不直接写库：
 *   ① POST /api/upload-model-zip   整包上传（自动入库 + LOD + 压贴图）
 *   ② POST /api/world/objects      逐件建世界对象（编辑器同款接口，字段完整）
 *   —— 之所以不走 batchJournal：那条是 AI 专用写库路径，会强制 origin='ai'
 *      并过 AI 围栏/预算守卫，人工导入不该混进去。
 *
 * 鉴权：/api/world 的写请求要 Bearer token（admin 用户 JWT 或后台 admin JWT）。
 *   从后台登录后的 localStorage 里取，用 --token 传进来。
 *
 * 用法
 *   # 先看会建什么（不写库）
 *   node tools/import_scene_manifest.js --manifest parts/manifest.json --zip parts.zip --token XXX
 *   # 确认后真写
 *   node tools/import_scene_manifest.js ... --commit
 *
 * 常用参数
 *   --api       默认 http://localhost:3002
 *   --world-id  默认 1
 *   --zip       可选；给了就先上传，再用返回的 path 建对象
 *   --asset-prefix 已单独上传过时，用此前缀拼 model_path（如 /models/uploaded/bundle-123）
 */
'use strict';

const fs = require('fs');
const path = require('path');

function parseArgs(argv) {
  const o = {
    manifest: null, zip: null, api: 'http://localhost:3002', worldId: '1',
    token: '', commit: false, assetPrefix: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--manifest') o.manifest = next();
    else if (a === '--zip') o.zip = next();
    else if (a === '--api') o.api = next().replace(/\/+$/, '');
    else if (a === '--world-id') o.worldId = next();
    else if (a === '--token') o.token = next();
    else if (a === '--asset-prefix') o.assetPrefix = next().replace(/\/+$/, '');
    else if (a === '--commit') o.commit = true;
    else if (a === '-h' || a === '--help') o.help = true;
  }
  return o;
}

const USAGE = `
import_scene_manifest.js —— 按清单批量摆放场景物件

  --manifest <path>      manifest.json（必填）
  --zip <path>           先上传这个 zip（可选）
  --asset-prefix <url>   已上传过时，用它拼 model_path
  --api <url>            默认 http://localhost:3002
  --world-id <id>        默认 1
  --token <jwt>          /api/world 写接口鉴权
  --commit               真正写库（不加则只预览）
`;

function headers(o, extra) {
  const h = Object.assign({}, extra || {});
  if (o.token) h['Authorization'] = 'Bearer ' + o.token;
  return h;
}

async function uploadZip(o) {
  const buf = fs.readFileSync(o.zip);
  const fd = new FormData();
  fd.append('file', new Blob([buf]), path.basename(o.zip));
  const res = await fetch(o.api + '/api/upload-model-zip', {
    method: 'POST', body: fd, headers: headers(o),
  });
  const text = await res.text();
  let j;
  try { j = JSON.parse(text); } catch { throw new Error('上传返回非 JSON：' + text.slice(0, 200)); }
  if (!res.ok || !j.success) throw new Error('上传失败 ' + res.status + '：' + (j.error || text.slice(0, 200)));
  return j;
}

async function listExisting(o) {
  const url = o.api + '/api/world/objects?world_id=' + encodeURIComponent(o.worldId);
  let res;
  try {
    res = await fetch(url, { headers: headers(o) });
  } catch (e) {
    console.log('      ! 连不上 ' + o.api + '（' + e.message + '），跳过幂等检查');
    return [];
  }
  if (!res.ok) return [];
  const j = await res.json().catch(() => null);
  const arr = (j && (j.objects || j.data || j.rows)) || [];
  return Array.isArray(arr) ? arr : [];
}

function dedupeKey(name, x, y, z) {
  const r = (v) => (Math.round(Number(v || 0) * 1000) / 1000).toFixed(3);
  return String(name) + '|' + r(x) + '|' + r(y) + '|' + r(z);
}

/**
 * Git Bash(MSYS) 会把以 / 开头的参数改写成盘符路径，
 * 例如 --asset-prefix /models/uploaded/x → F:/.../models/uploaded/x。
 * 这里把它截回 /models/uploaded/... 形态；不带前导斜杠的也补上。
 */
function normalizePrefix(p) {
  if (!p) return p;
  let s = String(p).replace(/\\/g, '/');
  const m = s.match(/\/models\/uploaded\/.*$/);
  if (m) s = m[0];
  if (!s.startsWith('/')) s = '/' + s;
  return s.replace(/\/+$/, '');
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (o.help || !o.manifest) {
    console.log(USAGE);
    process.exit(o.manifest ? 0 : 1);
  }
  const manifest = JSON.parse(fs.readFileSync(o.manifest, 'utf8'));
  if (o.assetPrefix) o.assetPrefix = normalizePrefix(o.assetPrefix);
  const items = (manifest.objects || []).filter((x) => x && x.file);
  if (!items.length) throw new Error('manifest 里没有 objects');
  console.log(`清单：${path.basename(o.manifest)}  共 ${items.length} 件  world_id=${o.worldId}`);

  // ── ① 上传整包（可选），建立 文件名 → model_path 映射
  const pathMap = new Map();
  if (o.zip) {
    console.log(`\n[1/3] 上传 ${path.basename(o.zip)} …`);
    const up = await uploadZip(o);
    for (const m of (up.models || [])) {
      const key = path.basename(String(m.name || ''), path.extname(String(m.name || '')));
      pathMap.set(key, m.path);
    }
    console.log(`      入库 ${up.modelCount || (up.models || []).length} 个模型，目录 ${up.bundleName || '-'}`);
    if (up.textureCompression && up.textureCompression.error) {
      console.log('      ! 贴图压缩异常：' + up.textureCompression.error);
    }
  } else if (o.assetPrefix) {
    for (const it of items) pathMap.set(path.basename(it.file, '.glb'), o.assetPrefix + '/' + it.file);
  }

  // ── ② 已存在的对象（幂等：同 名字+坐标 视为已存在）
  console.log('[2/3] 读取世界现有对象 …');
  const existing = await listExisting(o);
  const seen = new Set(existing.map((r) => dedupeKey(r.name, r.position_x, r.position_y, r.position_z)));
  console.log(`      现有 ${existing.length} 个对象`);

  // ── ③ 组装并（可选）写入
  const plan = [];
  let noPath = [], dup = 0;
  for (const it of items) {
    const key = path.basename(it.file, path.extname(it.file));
    const mp = pathMap.get(key);
    if (!mp) { noPath.push(it.file); continue; }
    const pos = it.pos || [0, 0, 0];
    if (seen.has(dedupeKey(it.name, pos[0], pos[1], pos[2]))) { dup++; continue; }
    plan.push({
      type: it.type || 'uploaded_model',
      name: it.name || key,
      model_path: mp,
      model_type: 'glb',
      position_x: Number(pos[0] || 0),
      position_y: Number(pos[1] || 0),
      position_z: Number(pos[2] || 0),
      rotation_x: 0,
      rotation_y: Number(it.rot_y || 0),
      rotation_z: 0,
      scale_x: Number(it.scale || 1),
      scale_y: Number(it.scale || 1),
      scale_z: Number(it.scale || 1),
      has_collision: it.collision !== false,
      world_id: o.worldId,
    });
  }

  console.log(`\n[3/3] 计划创建 ${plan.length} 件（已存在跳过 ${dup}${noPath.length ? '，缺模型 ' + noPath.length : ''}）`);
  console.log('─'.repeat(78));
  console.log('  #  名称                 坐标(x, y, z)                碰撞  model_path');
  plan.forEach((p, i) => {
    const c = `(${p.position_x.toFixed(1)}, ${p.position_y.toFixed(1)}, ${p.position_z.toFixed(1)})`;
    console.log(
      String(i + 1).padStart(3) + '  ' + String(p.name).slice(0, 18).padEnd(19) +
      c.padEnd(27) + (p.has_collision ? ' 是 ' : ' 否 ') + ' ' + p.model_path
    );
  });
  console.log('─'.repeat(78));
  if (noPath.length) console.log('缺模型（清单有、上传结果里没有）：' + noPath.slice(0, 10).join(', '));

  if (!o.commit) {
    console.log('\n预览模式，未写库。确认无误后加 --commit 再跑一次。');
    return;
  }

  console.log('\n开始写入 …');
  let ok = 0, fail = 0;
  const errors = [];
  for (const p of plan) {
    try {
      const res = await fetch(o.api + '/api/world/objects', {
        method: 'POST',
        headers: headers(o, { 'Content-Type': 'application/json' }),
        body: JSON.stringify(p),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.success) throw new Error((j.error || 'HTTP ' + res.status) + (j.details ? ' / ' + j.details : ''));
      ok++;
      if (ok % 10 === 0) console.log(`  已创建 ${ok}/${plan.length}`);
    } catch (e) {
      fail++;
      errors.push(p.name + ': ' + e.message);
    }
  }
  console.log(`\n完成：成功 ${ok}，失败 ${fail}`);
  if (errors.length) {
    console.log('失败明细：');
    errors.slice(0, 20).forEach((e) => console.log('  - ' + e));
    if (errors.length > 20) console.log(`  … 其余 ${errors.length - 20} 条省略`);
  }
  console.log('\n刷新编辑器即可看到全部物件落在原位。');
}

main().catch((e) => {
  console.error('\n[错误] ' + e.message);
  if (/401|未授权|token/i.test(e.message)) console.error('提示：/api/world 写接口需要 --token（后台登录后的 JWT）');
  process.exit(1);
});

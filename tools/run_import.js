#!/usr/bin/env node
/**
 * run_import.js —— 一条命令把拆好的场景导进创世（登录 → 上传 → 摆位 → 写入）
 * 济宁米多信息科技有限公司 · 创世 Genesis 资产链路
 *
 * 它比 import_scene_manifest.js 更省事：不需要你自己打 zip、不需要手抄 token。
 * 走的是产品自身的两个接口：
 *   POST /api/admin-auth/login        拿管理员 token
 *   POST /api/upload-model-bundle     文件夹上传（files[] + relPaths），自动入库 + LOD + 压贴图
 *   POST /api/world/objects           逐件建世界对象（编辑器同款接口）
 *
 * 用法
 *   node tools/run_import.js --parts "_test_blender_scenes/flat_sem" --world-id 1 \
 *        --place 300,300 --user admin --pass admin123456
 *
 *   加 --dry 只预览不写库；加 --delete 会先删掉同前缀的旧对象再导入。
 *
 * 参数
 *   --parts <dir>      含 manifest.json 与 glb/ 或 gltf/ 的目录（必填）
 *   --world-id <id>    目标世界，默认 1
 *   --place x,z        落点偏移（世界坐标），默认 0,0
 *   --api <url>        默认 http://localhost:3002
 *   --user / --pass    后台账号（默认 admin / admin123456，仅本地开发）
 *   --token <jwt>      已有 token 时可直接给，跳过登录
 *   --prefix <str>     对象名前缀，默认用 manifest 里的 name
 *   --delete           先删除同名旧对象（按名字匹配）
 *   --dry              只打印计划，不写库
 */
'use strict';

const fs = require('fs');
const path = require('path');

function parseArgs(argv) {
  const o = {
    parts: null, worldId: '1', place: [0, 0], api: 'http://localhost:3002',
    user: 'admin', pass: 'admin123456', token: '', delete: false, dry: false,
    prefix: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = argv[i + 1];
    if (a === '--parts') { o.parts = v; i++; }
    else if (a === '--world-id') { o.worldId = v; i++; }
    else if (a === '--place') {
      const p = String(v || '0,0').split(',').map(Number);
      o.place = [p[0] || 0, p[1] || 0]; i++;
    }
    else if (a === '--api') { o.api = String(v).replace(/\/+$/, ''); i++; }
    else if (a === '--user') { o.user = v; i++; }
    else if (a === '--pass') { o.pass = v; i++; }
    else if (a === '--token') { o.token = v; i++; }
    else if (a === '--prefix') { o.prefix = v; i++; }
    else if (a === '--delete') o.delete = true;
    else if (a === '--dry') o.dry = true;
  }
  return o;
}

const H = (token, extra) => Object.assign({ Authorization: 'Bearer ' + token }, extra || {});

async function login(o) {
  if (o.token) return o.token;
  const res = await fetch(o.api + '/api/admin-auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: o.user, password: o.pass }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.token) throw new Error('登录失败：' + (j.error || res.status));
  return j.token;
}

async function uploadBundle(o, token, files, subdir) {
  const fd = new FormData();
  const rels = [];
  for (const f of files) {
    const name = path.basename(f);
    rels.push(name);
    fd.append('files', new Blob([fs.readFileSync(f)]), name);
  }
  fd.append('relPaths', JSON.stringify(rels));
  fd.append('target', 'model');
  const res = await fetch(o.api + '/api/upload-model-bundle', {
    method: 'POST', body: fd, headers: H(token),
  });
  const text = await res.text();
  let j;
  try { j = JSON.parse(text); } catch { throw new Error('上传返回非 JSON：' + text.slice(0, 200)); }
  if (!res.ok) throw new Error('上传失败 ' + res.status + '：' + (j.error || text.slice(0, 200)));
  return j;
}

async function listObjects(o, token) {
  const res = await fetch(o.api + '/api/world/objects?world_id=' + encodeURIComponent(o.worldId),
    { headers: H(token) });
  if (!res.ok) return [];
  const j = await res.json().catch(() => null);
  const arr = (j && (j.objects || j.data || j.rows)) || [];
  return Array.isArray(arr) ? arr : [];
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (!o.parts) {
    console.log('用法: node tools/run_import.js --parts <目录> --world-id 1 --place 300,300 [--dry] [--delete]');
    process.exit(1);
  }
  const manifestPath = path.join(o.parts, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const items = manifest.objects || [];
  const sub = fs.existsSync(path.join(o.parts, 'glb')) ? 'glb' : 'gltf';
  const dir = path.join(o.parts, sub);
  // .gltf 格式是「多文件」：.gltf + .bin + 外置贴图，必须整目录一起传，
  // 否则服务器只登记 .gltf，运行时贴图 404。.glb 单文件时这里自然只剩模型本身。
  const MODEL_EXT = new Set(['.gltf', '.glb', '.obj']);
  const ASSET_EXT = new Set(['.gltf', '.glb', '.obj', '.bin', '.png', '.jpg', '.jpeg', '.webp']);
  const all = fs.readdirSync(dir).filter((n) => ASSET_EXT.has(path.extname(n).toLowerCase()));
  const files = all.map((n) => path.join(dir, n));
  const missing = items.filter((it) => !fs.existsSync(path.join(dir, it.file)));
  const nModel = all.filter((n) => MODEL_EXT.has(path.extname(n).toLowerCase())).length;
  console.log(`清单 ${items.length} 件；目录里模型 ${nModel} 个、附属文件 ${files.length - nModel} 个${missing.length ? '，清单缺 ' + missing.length : ''}`);
  if (!nModel) throw new Error('目录里没有可上传的模型文件（.gltf/.glb）');

  const token = await login(o);
  console.log('登录成功');

  // 上传
  console.log(`上传 ${files.length} 个文件 …`);
  const up = await uploadBundle(o, token, files, sub);
  const bundleName = up.bundleName;
  const models = up.models || up.files || [];
  const pathMap = new Map();
  for (const m of models) {
    const key = String(m.name || '').toLowerCase();
    pathMap.set(key, m.path);
  }
  console.log(`入库 ${models.length} 个模型，目录 ${bundleName}`);

  // 现有对象（幂等 + 可选清理）
  const existing = await listObjects(o, token);
  const names = new Set(items.map((it) => it.name));
  const dup = existing.filter((r) => names.has(r.name));

  if (o.delete && dup.length) {
    console.log(`删除同名旧对象 ${dup.length} 个 …`);
    for (const r of dup) {
      await fetch(o.api + '/api/world/objects/' + r.id, { method: 'DELETE', headers: H(token) })
        .catch(() => null);
    }
  }

  // 组装
  const existingKey = new Set(existing.map((r) => `${r.name}|${Math.round(r.position_x)}|${Math.round(r.position_z)}`));
  const plan = [];
  for (const it of items) {
    const key = path.basename(it.file, path.extname(it.file)).toLowerCase();
    const mp = pathMap.get(key) || `/models/uploaded/${bundleName}/${it.file}`;
    const pos = it.pos || [0, 0, 0];
    const px = Number(pos[0]) + o.place[0];
    const pz = Number(pos[2]) + o.place[1];
    if (!o.delete && existingKey.has(`${it.name}|${Math.round(px)}|${Math.round(pz)}`)) continue;
    plan.push({
      type: it.type || 'uploaded_model',
      name: o.prefix ? `${o.prefix}${it.name}` : it.name,
      model_path: mp,
      model_type: path.extname(it.file).slice(1),
      position_x: px,
      position_y: Number(pos[1] || 0),
      position_z: pz,
      rotation_x: 0, rotation_y: Number(it.rot_y || 0), rotation_z: 0,
      scale_x: Number(it.scale || 1), scale_y: Number(it.scale || 1), scale_z: Number(it.scale || 1),
      has_collision: it.collision !== false,
      world_id: o.worldId,
    });
  }

  console.log(`\n计划写入 ${plan.length} 件：`);
  console.log('  名称                          坐标(x,y,z)                   面数');
  plan.forEach((p) => {
    const src = items.find((it) => (o.prefix ? o.prefix + it.name : it.name) === p.name);
    console.log('  ' + String(p.name).slice(0, 28).padEnd(29) +
      `(${p.position_x.toFixed(1)}, ${p.position_y.toFixed(1)}, ${p.position_z.toFixed(1)})`.padEnd(30) +
      (src ? src.tris : ''));
  });

  if (o.dry) { console.log('\n预览模式，未写库。去掉 --dry 再跑一次。'); return; }

  console.log('\n写入中 …');
  let ok = 0, fail = 0;
  const errs = [];
  for (const p of plan) {
    try {
      const res = await fetch(o.api + '/api/world/objects', {
        method: 'POST', headers: H(token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify(p),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.success) throw new Error((j.error || res.status) + (j.details ? ' / ' + j.details : ''));
      ok++;
    } catch (e) {
      fail++; errs.push(p.name + ': ' + e.message);
    }
  }
  console.log(`完成：成功 ${ok}，失败 ${fail}`);
  errs.slice(0, 10).forEach((e) => console.log('  - ' + e));
  console.log('\n打开编辑器，搜对象名前缀即可看到；坐标已按落点偏移。');
}

main().catch((e) => { console.error('[错误] ' + e.message); process.exit(1); });

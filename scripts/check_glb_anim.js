/**
 * check_glb_anim.js —— 导入前的动画体检：这个 GLB 会不会在世界里自动动起来
 *
 * 用法：
 *   node scripts/check_glb_anim.js public/models/uploaded/xxx.glb
 *   node scripts/check_glb_anim.js public/models/uploaded          # 扫目录
 *
 * 判定规则和 public/js/npcAnimator.js 的 canAnimate() 保持一致：
 *   1. 无蒙皮              → 静态件，本来就不该动
 *   2. 自带动画 + 骨 2~300 + 蒙皮 1~32  → 会播它自己的动作（不挑骨架命名）
 *   3. 没有自带动画，但骨名是 Mixamo 那套（Hips/Spine2/LeftForeArm/RightUpLeg，
 *      兼容 mixamorig: 前缀）→ 会套本地 Idle
 *   4. 其它（如 VRM 风格 Chest/Eye.L、无动作）→ 不会动，保持静态摆件
 */
const fs = require('fs');
const path = require('path');

const CORE = ['Hips', 'Spine2', 'LeftForeArm', 'RightUpLeg'];
const normBone = (n) => String(n || '').replace(/^mixamorig:?/i, '');

function readGlbJson(file) {
  const d = fs.readFileSync(file);
  if (d.length < 20 || d.readUInt32LE(0) !== 0x46546c67) return null;
  const jsonLen = d.readUInt32LE(12);
  if (jsonLen < 8 || jsonLen > 64 * 1024 * 1024) return null;
  return JSON.parse(d.slice(20, 20 + jsonLen).toString('utf8'));
}

function inspect(file) {
  let j;
  try { j = readGlbJson(file); } catch (e) { return { file, error: '解析失败: ' + e.message }; }
  if (!j) return { file, error: '不是有效 GLB' };

  const nodes = j.nodes || [];
  const skins = j.skins || [];
  const anims = j.animations || [];
  const skinned = nodes.filter((n) => n.mesh !== undefined && n.skin !== undefined).length;
  const names = nodes.map((n) => n.name || '');

  if (!skins.length || !skinned) {
    return { file, verdict: 'static', bones: 0, skinned, anims: anims.length, why: '无蒙皮（静态摆件，正常）' };
  }

  const joints = (skins[0].joints || []).map((i) => names[i] || '');
  const norm = joints.map(normBone);
  const bones = joints.length;
  const hasHips = norm.includes('Hips');
  const core = CORE.every((k) => norm.includes(k));

  if (anims.length && bones >= 2 && bones <= 300 && skinned >= 1 && skinned <= 32) {
    const idle = anims.find((a) => /idle|stand|breath|default/i.test(a.name || '')) || anims[0];
    return { file, verdict: 'own', bones, skinned, anims: anims.length, play: idle && idle.name, why: '会播自带动作' };
  }
  if (hasHips && core && bones >= 15 && bones <= 300 && skinned <= 32) {
    return { file, verdict: 'ref', bones, skinned, anims: anims.length, play: 'Idle（本地参考）', why: '骨架兼容，会套本地 Idle' };
  }

  let why = [];
  if (!hasHips) why.push('骨名不是 Hips 体系');
  else if (!core) why.push('缺 Mixamo 关键骨（' + CORE.filter((k) => !norm.includes(k)).join('/') + '）');
  if (!anims.length) why.push('没有自带动画');
  if (bones > 300) why.push('骨骼 ' + bones + ' 超过 300');
  if (skinned > 32) why.push('蒙皮网格 ' + skinned + ' 超过 32');
  return { file, verdict: 'no', bones, skinned, anims: anims.length, why: '不会动：' + (why.join('，') || '未知') };
}

/* ------------------------------ 主流程 ------------------------------ */
const arg = process.argv[2];
if (!arg) {
  console.log('用法: node scripts/check_glb_anim.js <glb 文件或目录>');
  process.exit(1);
}

const root = path.resolve(arg);
const files = [];
(function walk(p) {
  const st = fs.existsSync(p) ? fs.statSync(p) : null;
  if (!st) return;
  if (st.isDirectory()) fs.readdirSync(p).forEach((f) => walk(path.join(p, f)));
  else if (/\.glb$/i.test(p)) files.push(p);
})(root);

const TAG = { static: '  静态', own: '✓ 自带动作', ref: '✓ 套 Idle', no: '✗ 不会动', error: '✗ 读不了' };
const rows = files.map(inspect);
const counts = rows.reduce((m, r) => ((m[r.verdict] = (m[r.verdict] || 0) + 1), m), {});

if (rows.length === 1) {
  const r = rows[0];
  console.log('文件   :', path.basename(r.file));
  if (r.error) { console.log('结果   :', r.error); process.exit(0); }
  console.log('骨骼   :', r.bones, '根 | 蒙皮网格:', r.skinned, '个 | 自带动画:', r.anims, '个');
  console.log('结论   :', TAG[r.verdict].trim(), '——', r.why);
  if (r.play) console.log('会播   :', r.play);
} else {
  console.log('扫描', rows.length, '个 GLB');
  Object.keys(counts).forEach((k) => console.log('  ' + TAG[k] + ' : ' + counts[k]));
  console.log('\n== 会动的（' + ((counts.own || 0) + (counts.ref || 0)) + ' 个）==');
  rows.filter((r) => r.verdict === 'own' || r.verdict === 'ref').forEach((r) => {
    console.log('  ' + TAG[r.verdict] + '  ' + path.basename(r.file).slice(0, 46).padEnd(48) + '骨' + String(r.bones).padStart(3) + ' 播 ' + (r.play || '?'));
  });
  console.log('\n== 带骨骼但不会动的（' + (counts.no || 0) + ' 个）==');
  rows.filter((r) => r.verdict === 'no').forEach((r) => {
    console.log('  ' + path.basename(r.file).slice(0, 46).padEnd(48) + '骨' + String(r.bones).padStart(3) + ' ' + r.why);
  });
}

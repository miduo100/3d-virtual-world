/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 */
/**
 * 维护工具 - 脚本执行逻辑
 * 数据库清理预览与确认见 adminMaintenancePreview.js
 * 行数: ~350 行，符合 ≤500 行规范
 */
const { query } = require('../database/db');
const fs = require('fs');
const path = require('path');
const charAssets = require('./adminMaintenanceCharAssets');

// ==================== 常量 ====================

const SCRIPT_IDS = {
  CLEANUP_MODEL_PATH: 'cleanup_invalid_model_path',
  CHECK_REFERENCES: 'check_broken_references',
  CLEANUP_UPLOADS: 'cleanup_orphan_uploads',
  CLEANUP_ORPHAN_OBJECTS: 'cleanup_orphan_objects',
  REFRESH_GEOMETRY: 'refresh_geometry_buildings',
  VERIFY_DB: 'verify_db_schema',
};

const SCRIPTS_LIST = [
  { id: SCRIPT_IDS.CLEANUP_MODEL_PATH, label: '清理无效 model_url', category: 'cleanup',
    description: '预览并清空失效的模型路径', dangerous: true },
  { id: SCRIPT_IDS.CHECK_REFERENCES, label: '检查文件引用完整性', category: 'check',
    description: '检查 buildings、character_templates、world_objects、weapons 中的文件引用是否有效', dangerous: false },
  { id: SCRIPT_IDS.CLEANUP_UPLOADS, label: '清理孤立上传文件', category: 'cache',
    description: '扫描 uploads/ 目录，找出未被数据库引用的孤立文件并清理', dangerous: true },
  { id: SCRIPT_IDS.CLEANUP_ORPHAN_OBJECTS, label: '清理孤立世界对象引用', category: 'cleanup',
    description: '预览将重置的建筑引用及将删除的孤立几何体对象', dangerous: true },
  { id: SCRIPT_IDS.REFRESH_GEOMETRY, label: '重新初始化基础几何体', category: 'repair',
    description: '确保 14 种基础几何体建筑存在于 buildings 表', dangerous: false },
  { id: SCRIPT_IDS.VERIFY_DB, label: '数据库完整性验证', category: 'check',
    description: '检查关键表结构、必填字段、种子数据是否完整', dangerous: false },
  // 角色资产清理（实现在 adminMaintenanceCharAssets.js）
  ...charAssets.SCRIPT_ENTRIES,
];

// ==================== 脚本 2: 检查文件引用完整性 ====================

async function checkBrokenReferences(logExecution, updateLog) {
  const scriptId = SCRIPT_IDS.CHECK_REFERENCES;
  await logExecution(scriptId, '检查文件引用完整性', 'check', 'running', {}, 0, null);

  const broken = [];
  const publicDir = path.join(__dirname, '../../public');

  const buildings = await query(`SELECT id, building_name, model_url FROM buildings WHERE model_url IS NOT NULL AND model_url != ''`);
  for (const b of buildings.rows) {
    if (b.model_url.startsWith('geometry:')) continue;
    if (!fs.existsSync(path.join(publicDir, b.model_url.replace(/^\//, '')))) {
      broken.push({ table: 'buildings', id: b.id, name: b.building_name, path: b.model_url, type: 'model_url' });
    }
  }

  const chars = await query(`SELECT id, name, glb_url FROM character_templates WHERE glb_url IS NOT NULL AND glb_url != ''`);
  for (const c of chars.rows) {
    if (!fs.existsSync(path.join(publicDir, c.glb_url.replace(/^\//, '')))) {
      broken.push({ table: 'character_templates', id: c.id, name: c.name, path: c.glb_url, type: 'glb_url' });
    }
  }

  const objects = await query(`SELECT id, type, model_path FROM world_objects WHERE model_path IS NOT NULL AND model_path != ''`);
  for (const o of objects.rows) {
    if (o.model_path.startsWith('geometry:')) continue;
    if (!fs.existsSync(path.join(publicDir, o.model_path.replace(/^\//, '')))) {
      broken.push({ table: 'world_objects', id: o.id, name: o.type, path: o.model_path, type: 'model_path' });
    }
  }

  const weapons = await query(`SELECT id, name, glb_url FROM weapons WHERE glb_url IS NOT NULL AND glb_url != ''`);
  for (const w of weapons.rows) {
    if (!fs.existsSync(path.join(publicDir, w.glb_url.replace(/^\//, '')))) {
      broken.push({ table: 'weapons', id: w.id, name: w.name, path: w.glb_url, type: 'glb_url' });
    }
  }

  const totalChecked = buildings.rows.length + chars.rows.length + objects.rows.length + weapons.rows.length;
  const summary = broken.length === 0
    ? `✅ 全部正常！共检查 ${totalChecked} 个文件引用，无断裂引用`
    : `⚠️ 发现 ${broken.length} 个断裂引用（共检查 ${totalChecked} 个引用）`;

  await updateLog(scriptId, 'success', { summary, detail: broken }, broken.length, null);
  return { success: true, message: summary, brokenCount: broken.length, totalChecked, broken };
}

// ==================== 脚本 3: 清理孤立上传文件 ====================

async function cleanupOrphanUploads(logExecution, updateLog, dryRun) {
  const scriptId = SCRIPT_IDS.CLEANUP_UPLOADS;
  await logExecution(scriptId, '清理孤立上传文件', 'cleanup', 'running', {}, 0, null);

  const dbFiles = new Set();
  const addPaths = (rows, field) => {
    for (const r of rows) {
      const val = r[field];
      if (val && val !== '' && !val.startsWith('geometry:')) dbFiles.add(val.replace(/^\//, ''));
    }
  };
  addPaths((await query(`SELECT model_url FROM buildings WHERE model_url IS NOT NULL`)).rows, 'model_url');
  addPaths((await query(`SELECT glb_url FROM character_templates WHERE glb_url IS NOT NULL`)).rows, 'glb_url');
  addPaths((await query(`SELECT model_path FROM world_objects WHERE model_path IS NOT NULL`)).rows, 'model_path');
  addPaths((await query(`SELECT glb_url FROM weapons WHERE glb_url IS NOT NULL`)).rows, 'glb_url');
  addPaths((await query(`SELECT thumbnail_url FROM character_templates WHERE thumbnail_url IS NOT NULL`)).rows, 'thumbnail_url');

  const uploadsDir = path.join(__dirname, '../../public/uploads');
  const orphans = [];
  if (fs.existsSync(uploadsDir)) {
    for (const file of fs.readdirSync(uploadsDir)) {
      const relPath = 'uploads/' + file;
      if (!dbFiles.has(relPath)) orphans.push(relPath);
    }
  }

  if (!dryRun && orphans.length > 0) {
    for (const f of orphans) {
      try { fs.unlinkSync(path.join(uploadsDir, path.basename(f))); } catch (e) { /* skip */ }
    }
  }

  const summary = dryRun
    ? `🔍 预览模式：发现 ${orphans.length} 个孤立文件（未实际删除）`
    : `🗑️ 已清理 ${orphans.length} 个孤立文件`;

  await updateLog(scriptId, 'success', { summary, detail: { orphans, dryRun } }, orphans.length, null);
  return { success: true, message: summary, orphanCount: orphans.length, orphans, dryRun };
}

// ==================== 脚本 5: 重新初始化基础几何体 ====================

async function refreshGeometryBuildings(logExecution, updateLog, dbQuery = query, preview = false) {
  const scriptId = SCRIPT_IDS.REFRESH_GEOMETRY;
  await logExecution(scriptId, '重新初始化基础几何体建筑', 'repair', 'running', {}, 0, null);

  const defaultBuildings = [
    { name: '立方体', model_url: 'geometry:box', tags: '["基础几何体","立方体"]' },
    { name: '球体', model_url: 'geometry:sphere', tags: '["基础几何体","球体"]' },
    { name: '圆柱体', model_url: 'geometry:cylinder', tags: '["基础几何体","圆柱体"]' },
    { name: '圆锥体', model_url: 'geometry:cone', tags: '["基础几何体","圆锥体"]' },
    { name: '平面', model_url: 'geometry:plane', tags: '["基础几何体","平面"]' },
    { name: '圆环', model_url: 'geometry:torus', tags: '["基础几何体","圆环"]' },
    { name: '圆环结', model_url: 'geometry:torus_knot', tags: '["基础几何体","圆环结"]' },
    { name: '二十面体', model_url: 'geometry:icosahedron', tags: '["基础几何体","二十面体"]' },
    { name: '十二面体', model_url: 'geometry:dodecahedron', tags: '["基础几何体","十二面体"]' },
    { name: '八面体', model_url: 'geometry:octahedron', tags: '["基础几何体","八面体"]' },
    { name: '四面体', model_url: 'geometry:tetrahedron', tags: '["基础几何体","四面体"]' },
    { name: '环形', model_url: 'geometry:ring', tags: '["基础几何体","环形"]' },
    { name: '旋转体', model_url: 'geometry:lathe', tags: '["基础几何体","旋转体"]' },
    { name: '胶囊体', model_url: 'geometry:capsule', tags: '["基础几何体","胶囊体"]' },
  ];

  // Ensure system plot exists for geometry buildings (FK constraint)
  const SYS_PLOT_ID = '00000000-0000-0000-0000-000000000001';
  const sysPlot = await dbQuery(`SELECT id FROM plots WHERE id = $1`, [SYS_PLOT_ID]);
  if (preview) {
    const known = await dbQuery('SELECT model_url FROM buildings WHERE model_url = ANY($1::text[])', [defaultBuildings.map(b => b.model_url)]);
    const present = new Set(known.rows.map(b => b.model_url));
    return { createSystemPlot: !sysPlot.rowCount, missing: defaultBuildings.filter(b => !present.has(b.model_url)).map(b => b.name) };
  }
  if (sysPlot.rows.length === 0) {
    // Get any existing user as owner (FK to users table)
    const anyUser = await dbQuery(`SELECT id FROM users LIMIT 1`);
    const ownerId = anyUser.rows[0] ? anyUser.rows[0].id : SYS_PLOT_ID;
    await dbQuery(`INSERT INTO plots (id, owner_id, position, size) VALUES ($1, $2, '{}'::jsonb, '{}'::jsonb)`, [SYS_PLOT_ID, ownerId]);
  }

  let added = 0, skipped = 0;
  for (const b of defaultBuildings) {
    const existing = await dbQuery(
      `SELECT id FROM buildings WHERE model_url = $1`,
      [b.model_url]
    );
    if (existing.rows.length === 0) {
      await dbQuery(
        `INSERT INTO buildings (plot_id, building_name, model_url, category, auto_tags) VALUES ($1,$2,$3,'geometry',$4::jsonb)`,
        [SYS_PLOT_ID, b.name, b.model_url, b.tags]
      );
      added++;
    } else { skipped++; }
  }

  const summary = `添加 ${added} 个缺失的几何体建筑，${skipped} 个已存在无需添加`;
  await updateLog(scriptId, 'success', { summary }, added, null);
  return { success: true, message: summary, added, skipped, total: defaultBuildings.length };
}

// ==================== 脚本 6: 数据库完整性验证 ====================

async function verifyDbSchema(logExecution, updateLog) {
  const scriptId = SCRIPT_IDS.VERIFY_DB;
  await logExecution(scriptId, '数据库完整性验证', 'check', 'running', {}, 0, null);

  const checks = [];
  let passCount = 0, failCount = 0;

  const criticalTables = ['users', 'characters', 'buildings', 'character_templates', 'weapons', 'world_objects', 'ai_providers', 'maintenance_logs'];
  for (const table of criticalTables) {
    const r = await query(`SELECT 1 FROM information_schema.tables WHERE table_name=$1 AND table_schema='public'`, [table]);
    if (r.rows.length > 0) { passCount++; checks.push({ table, status: 'PASS' }); }
    else { failCount++; checks.push({ table, status: 'FAIL', reason: '表不存在' }); }
  }

  // Field checks adapted to actual schema
  const fieldChecks = [
    { table: 'buildings', field: 'model_url' },
    { table: 'character_templates', field: 'glb_url' },
    { table: 'ai_providers', field: 'config_schema' },
    { table: 'world_objects', field: 'model_path' },
  ];
  for (const fc of fieldChecks) {
    const r = await query(
      `SELECT 1 FROM information_schema.columns WHERE table_name=$1 AND column_name=$2 AND table_schema='public'`,
      [fc.table, fc.field]
    );
    if (r.rows.length > 0) { passCount++; checks.push({ check: `${fc.table}.${fc.field}`, status: 'PASS' }); }
    else { failCount++; checks.push({ check: `${fc.table}.${fc.field}`, status: 'FAIL', reason: '字段缺失' }); }
  }

  const aiProviders = await query(`SELECT COUNT(*)::int as cnt FROM ai_providers`);
  checks.push({ check: 'AI提供商种子数据', status: aiProviders.rows[0].cnt > 0 ? 'PASS' : 'WARN', count: aiProviders.rows[0].cnt });

  const summary = failCount === 0 ? `✅ 全部通过！${passCount} 项检查均正常` : `⚠️ ${passCount}/${passCount + failCount} 项通过，${failCount} 项失败`;
  const resultData = { summary, detail: { checks, passCount, failCount } };
  await updateLog(scriptId, 'success', resultData, failCount, null);
  return { success: failCount === 0, message: summary, checks, passCount, failCount };
}

// ==================== 导出 ====================

module.exports = {
  SCRIPT_IDS,
  SCRIPTS_LIST,
  checkBrokenReferences,
  cleanupOrphanUploads,
  refreshGeometryBuildings,
  verifyDbSchema,
  cleanupOrphanCharModels: charAssets.cleanupOrphanCharacterModels,
  cleanupOrphanCharAnims: charAssets.cleanupOrphanCharacterAnims,
};

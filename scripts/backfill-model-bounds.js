/**
 * backfill-model-bounds.js — 一次性回填历史模型的尺度半径
 *
 * 用途：world_editor 的「范围加载」改用「到模型边缘的距离」判定后，
 *       需要 model_bounds 里有每个模型的 unit_radius。上传接口已自动写入，
 *       这个脚本补历史数据。
 *
 * 运行：node scripts/backfill-model-bounds.js
 * 幂等：已有记录的模型会跳过，可以重复跑。
 */
const { backfillMissing, recordModelBounds, getBoundsMap } = require('../src/services/modelBounds');
const { query } = require('../src/database/db');

async function backfillWorldObjectsExtra() {
  // 场景里被引用、但不在 uploaded_models 表里的模型（直接丢进 models/ 目录的）
  const known = await getBoundsMap();
  const r = await query(
    `SELECT DISTINCT model_path FROM world_objects
      WHERE type = 'uploaded_model' AND model_path IS NOT NULL`
  );
  const candidates = (r.rows || [])
    .map((row) => String(row.model_path || ''))
    .filter((p) => p && !known.has(p) && /\.(glb|obj)$/i.test(p));
  let ok = 0;
  for (const p of candidates) {
    const v = await recordModelBounds(p, 'backfill');
    if (v != null) ok++;
  }
  return { total: candidates.length, ok };
}

(async () => {
  const started = Date.now();
  let totalOk = 0;
  let round = 0;

  // 1) uploaded_models 表里的历史模型
  while (true) {
    const r = await backfillMissing({ limit: 100 });
    totalOk += r.succeeded;
    console.log(
      `[第 ${++round} 批] 处理 ${r.processed} · 成功 ${r.succeeded} · 跳过 ${r.skipped} · 剩余 ${r.remaining}`
    );
    if (!r.processed || r.remaining === 0) break;
    if (round > 200) { console.warn('批次保护退出'); break; }
  }

  // 2) 场景里引用了、但不在上传表里的模型
  try {
    const extra = await backfillWorldObjectsExtra();
    totalOk += extra.ok;
    console.log(`[场景补充] 候选 ${extra.total} 个 · 成功 ${extra.ok} 个`);
  } catch (e) {
    console.warn('[场景补充] 失败（忽略）:', e && e.message);
  }

  const table = await query('SELECT COUNT(*)::int AS n FROM model_bounds');
  console.log(
    `\n✅ 回填完成：本次写入 ${totalOk} 条，累计表内 ${table.rows[0].n} 条，耗时 ${((Date.now() - started) / 1000).toFixed(1)}s`
  );
  process.exit(0);
})().catch((e) => {
  console.error('❌ 回填失败:', e);
  process.exit(1);
});

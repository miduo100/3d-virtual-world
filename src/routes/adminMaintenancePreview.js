// The toolbar may predate the server upgrade. A missing confirm flag must always be read-only.
const { createHash, randomUUID } = require('node:crypto');
const { access } = require('node:fs/promises');
const path = require('node:path');

const publicDir = path.resolve(__dirname, '../../public');
const geometry = new Set(['box', 'sphere', 'cylinder', 'cone', 'plane', 'torus',
  'torus_knot', 'icosahedron', 'dodecahedron', 'octahedron', 'tetrahedron', 'ring', 'lathe', 'capsule']);

async function invalidPath(value) {
  if (value.startsWith('geometry:')) return !geometry.has(value.slice(9));
  // External URLs and virtual assets cannot be checked as local files.
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(value)) return false;
  const fullPath = path.resolve(publicDir, value.split(/[?#]/)[0].replace(/^[/\\]+/, ''));
  if (!fullPath.startsWith(publicDir + path.sep)) return false;
  try {
    await access(fullPath);
    return false;
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return true;
    throw error;
  }
}

async function modelPathPlan(db) {
  const { rows } = await db.query(`
    SELECT 'buildings.model_url' AS field, id::text AS id, xmin::text AS revision, model_url AS value
    FROM buildings WHERE model_url <> '' AND model_url NOT LIKE 'models/%' AND model_url NOT LIKE 'uploads/%'
    UNION ALL
    SELECT 'world_objects.model_path', id::text, xmin::text, model_path
    FROM world_objects WHERE model_path <> '' AND model_path NOT LIKE 'models/%' AND model_path NOT LIKE 'uploads/%'
      AND model_path NOT LIKE 'geometry:%' AND model_path NOT LIKE 'geometry_building:%'
    ORDER BY field, id`);
  const clear = [];
  for (const row of rows) {
    if (await invalidPath(row.value)) clear.push(row);
  }
  return { clear, remove: [] };
}

async function orphanObjectPlan(db) {
  // One action per object. A deletion supersedes clearing a broken reference.
  const { rows } = await db.query(`
    WITH candidates AS (
      SELECT wo.id::text AS id, wo.xmin::text AS revision, wo.name, wo.model_path, wo.building_id,
        (wo.type = 'geometry_building' AND (
          COALESCE(wo.model_path, '') = '' OR (
            wo.model_path LIKE 'geometry_building:%' AND NOT EXISTS (
              SELECT 1 FROM geometry_buildings gb
              WHERE gb.id::text = substring(wo.model_path from 'geometry_building:(.+)$')
            )
          )
        )) AS orphan,
        (wo.building_id IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM buildings b WHERE b.id::text = wo.building_id::text
        )) AS invalid_ref
      FROM world_objects wo
    )
    SELECT * FROM candidates WHERE orphan OR invalid_ref ORDER BY id`);
  const clear = [], remove = [];
  for (const row of rows) {
    const { id, revision, name } = row;
    if (row.orphan) remove.push({ field: 'world_objects', id, revision, name, value: row.model_path });
    else clear.push({ field: 'world_objects.building_id', id, revision, name, value: row.building_id });
  }
  return { clear, remove };
}

const statements = {
  'buildings.model_url': 'UPDATE buildings SET model_url = NULL',
  'world_objects.model_path': 'UPDATE world_objects SET model_path = NULL',
  'world_objects.building_id': 'UPDATE world_objects SET building_id = NULL',
  'world_objects': 'DELETE FROM world_objects'
};

async function applyPlan(client, plan) {
  for (const [field, sql] of Object.entries(statements)) {
    const targets = field === 'world_objects' ? plan.remove : plan.clear;
    const ids = targets.filter(row => row.field === field).map(row => row.id);
    if (!ids.length) continue;
    const result = await client.query(sql + ' WHERE id::text = ANY($1::text[])', [ids]);
    if (result.rowCount !== ids.length) throw Object.assign(new Error('Row count changed'), { code: '40001' });
  }
}

const digest = plan => createHash('sha256').update(JSON.stringify(plan)).digest('hex');
const sample = rows => rows.slice(0, 5).map(({ field, id, name, value }) => ({ field, id, name, value }));
const stale = res => res.status(409).json({ error: 'PREVIEW_CHANGED', message: '预览失效或清理范围已变化，请重新预览' });

function previewCleanup(pool, scriptId, label, scan) {
  // Keep only the latest single-use preview per administrator and operation.
  // A restart or routing to a different worker fails closed and requires another preview.
  const pending = new Map();
  return async (req, res) => {
    const owner = req.adminUser.id;
    const now = Date.now();
    for (const [id, ticket] of pending) {
      if (ticket.expires <= now) pending.delete(id);
    }
    res.set('Cache-Control', 'no-store');
    let client;
    try {
      if (req.method !== 'POST' || req.body?.confirm !== true) {
        pending.delete(owner);
        const plan = await scan(pool);
        const clearCount = plan.clear.length, deleteCount = plan.remove.length;
        const previewId = clearCount || deleteCount ? randomUUID() : null;
        if (previewId) pending.set(owner, { previewId, hash: digest(plan), expires: Date.now() + 300000 });
        return res.json({
          success: true, dryRun: true, previewId, clearCount, deleteCount,
          samples: { clear: sample(plan.clear), remove: sample(plan.remove) }
        });
      }

      const ticket = pending.get(owner);
      if (!ticket || ticket.previewId !== req.body.previewId) return stale(res);
      pending.delete(owner);
      client = await pool.connect();
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      await client.query("SET LOCAL lock_timeout = '3s'");
      // Recheck all IDs, actions and PostgreSQL row revisions before the first write.
      const plan = await scan(client);
      if (ticket.expires <= Date.now() || digest(plan) !== ticket.hash) {
        await client.query('ROLLBACK');
        return stale(res);
      }
      await applyPlan(client, plan);
      const clearCount = plan.clear.length, deleteCount = plan.remove.length;
      const summary = '已清空 ' + clearCount + ' 条引用，删除 ' + deleteCount + ' 个世界对象';
      await client.query(`INSERT INTO maintenance_logs
        (script_id, script_label, category, status, result_summary, result_detail, affected_rows, executed_by, finished_at)
        VALUES ($1, $2, 'cleanup', 'success', $3, $4, $5, $6, NOW())`,
      [scriptId, label, summary, JSON.stringify(plan), clearCount + deleteCount, String(owner)]);
      await client.query('COMMIT');
      return res.json({ success: true, dryRun: false, clearCount, deleteCount, message: summary });
    } catch (error) {
      if (client) await client.query('ROLLBACK').catch(() => {});
      if (error.code === '40001') return stale(res);
      console.error('维护工具执行失败', scriptId, error.code);
      return res.status(500).json({ error: 'CLEANUP_FAILED', message: '清理检查或执行失败，请重新预览' });
    } finally {
      client?.release();
    }
  };
}

module.exports = { previewCleanup, modelPathPlan, orphanObjectPlan, applyPlan };

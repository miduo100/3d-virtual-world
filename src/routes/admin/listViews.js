'use strict';

// Mounted after authenticateAdminToken. Only return columns used in the admin tables.
const router = require('express').Router();
const { query } = require('../../database/db');
const { selectPage } = require('../../utils/adminPagination');

function list(path, spec) {
  router.get(path, async (req, res) => {
    const input = req.query;
    const params = [];
    const conditions = [];
    const bind = value => { params.push(value); return '$' + params.length; };
    const where = clause => conditions.push(clause);
    const text = v => typeof v === 'string' ? v.trim().slice(0, 500) : '';
    const search = (value, ...columns) => {
      if (!text(value)) return;
      const p = bind('%' + text(value) + '%');
      where('(' + columns.map(field => field + ' ILIKE ' + p).join(' OR ') + ')');
    };
    try {
      const { fields, source, time, order } = spec({ input, ids: req.params, bind, where, search });
      if (time) {
        const from = text(input.from);
        const to = text(input.to);
        const valid = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d)) &&
          new Date(d).toISOString().slice(0, 10) === d;
        if ((from && !valid(from)) || (to && !valid(to)) || (from && to && from > to)) {
          return res.status(400).json({ error: 'INVALID_DATE_RANGE' });
        }
        if (from) where(time + ' >= ' + bind(from) + '::date');
        if (to) where(time + ' < (' + bind(to) + '::date + 1)');
      }
      const sql = source + (conditions.length ? ' WHERE ' + conditions.join(' AND ') : '');
      const page = await selectPage(query, input, fields, sql, params, order);
      res.set('Cache-Control', 'no-store').json(page);
    } catch (err) {
      console.error('[admin list]', path, err.message);
      res.status(500).json({ error: 'LIST_QUERY_FAILED' });
    }
  });
}

// The editor still needs full geometry_data from its own endpoint.
list('/geometry-buildings', ({ input, search }) => {
  search(input.q, 'name', 'template_id', 'id::text');
  // The editor reuses designs first. Keep automatically created world landmarks searchable.
  const recent = 'created_at DESC, id DESC';
  const order = input.order === 'editor'
    ? "CASE WHEN template_id = 'landmark' THEN 1 ELSE 0 END, " + recent : recent;
  return {
    fields: 'id, name, template_id AS "templateId", created_at AS "createdAt"',
    source: 'FROM geometry_buildings', order
  };
});

// Auto-tagging is a library-wide action. Fetch only the eligible IDs, on demand.
router.get('/untagged-model-ids', async (_req, res) => {
  try {
    const result = await query(`SELECT id FROM uploaded_models
      WHERE part_category = 'model' AND COALESCE(cardinality(tags), 0) = 0 ORDER BY id`);
    res.json({ ids: result.rows.map(row => row.id) });
  } catch (err) {
    console.error('[admin untagged models]', err.message);
    res.status(500).json({ error: 'LIST_QUERY_FAILED' });
  }
});

list('/orders', ({ input, where, bind, search }) => {
  search(input.q, 'o.id::text', 'o.buyer_id::text', 'u.username');
  if (input.status) where('o.status = ' + bind(input.status));
  return {
    fields: 'o.id, o.buyer_id, u.username, o.quantity, o.total_price, o.status, o.created_at',
    source: 'FROM orders o LEFT JOIN users u ON u.id = o.buyer_id',
    time: 'o.created_at', order: 'o.created_at DESC, o.id DESC'
  };
});

list('/issued-rewards', ({ input, where, search }) => {
  search(input.q, 'u.username', 'pi.user_id::text', 'rc.reward_name', 'rc.code');
  search(input.pool, 'rp.pool_name');
  if (input.status === 'used') where('pi.is_used IS TRUE');
  if (input.status === 'unused') where('pi.is_used IS NOT TRUE');
  return {
    fields: 'pi.id, pi.user_id, pi.acquired_at, pi.is_used, u.username, rc.reward_name, rc.code, rp.pool_name',
    source: `FROM player_inventory pi LEFT JOIN users u ON u.id = pi.user_id
      JOIN reward_codes rc ON rc.id = pi.code_id JOIN reward_pools rp ON rp.id = rc.pool_id`,
    time: 'pi.acquired_at', order: 'pi.acquired_at DESC, pi.id DESC'
  };
});

list('/reward-pools/:poolId/codes', ({ input, ids, where, bind, search }) => {
  where('rc.pool_id = ' + bind(ids.poolId));
  search(input.q, 'u.username', 'rc.claimed_by::text', 'rc.reward_name', 'rc.code');
  if (input.status === 'claimed') where('rc.is_claimed IS TRUE');
  if (input.status === 'unclaimed') where('rc.is_claimed IS NOT TRUE');
  return {
    fields: 'rc.id, rc.code, rc.reward_name, rc.is_claimed, rc.created_at, rc.claimed_at, u.username',
    source: 'FROM reward_codes rc LEFT JOIN users u ON u.id = rc.claimed_by',
    time: 'rc.created_at', order: 'rc.created_at DESC, rc.id DESC'
  };
});

list('/pickup-rules/:ruleId/records', ({ input, ids, where, bind, search }) => {
  where('p.rule_id = ' + bind(ids.ruleId));
  search(input.q, 'u.username', 'p.picked_by::text', 'rc.reward_name');
  search(input.pool, 'rp.pool_name');
  if (input.status) where('p.status = ' + bind(input.status));
  return {
    fields: `p.id, p.round_no, p.status, p.position, p.spawned_at, p.picked_at,
      u.username, rc.reward_name, rp.pool_name`,
    source: `FROM world_pickups p LEFT JOIN users u ON u.id = p.picked_by
      LEFT JOIN reward_codes rc ON rc.id = p.code_id LEFT JOIN reward_pools rp ON rp.id = p.pool_id`,
    time: 'p.spawned_at', order: 'p.spawned_at DESC, p.slot, p.id'
  };
});

list('/audit-history', ({ input, where, bind, search }) => {
  if (input.scope) where('log.scope = ' + bind(input.scope));
  if (input.action) where('log.action = ' + bind(input.action));
  if (input.unknown === '1') where('log.changed_by IS NULL');
  search(input.operator, 'a.username', 'log.changed_by::text');
  search(input.q, 'log.config_key', 'log.provider');
  return {
    // No configuration values (or copies of them) leave the database.
    fields: 'log.*, a.username',
    source: `FROM (
      SELECT l.id, 'provider' AS scope, p.display_name AS provider, l.action, l.config_key,
        l.changed_at, l.changed_by, l.ip_address::text AS ip_address
      FROM ai_provider_audit_log l LEFT JOIN ai_providers p ON p.id = l.provider_id
      UNION ALL
      SELECT id, 'system', NULL, CASE WHEN old_value = 'DELETED' AND new_value = ''
        THEN 'deleted' ELSE 'config_updated' END, config_key, changed_at, changed_by, ip_address::text
      FROM config_audit_log
    ) log LEFT JOIN admin_users a ON a.id = log.changed_by`,
    time: 'log.changed_at', order: 'log.changed_at DESC, log.scope, log.id DESC'
  };
});

module.exports = router;

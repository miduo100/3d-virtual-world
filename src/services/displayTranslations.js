'use strict';

const catalog = require('../../public/i18n/content');
const visits = require('./petVisitService');

const kinds = Object.keys(catalog);
const restricted = ['rewardDetail','rewardPool'];
const petFilter = "status IN ('building','ready') AND NOT hidden AND (origin_pet_id IS NULL OR id = ANY($1::uuid[]))";

// Pet text must disappear from the public glossary when the animal leaves the public roster.
async function entries(query, admin = false) {
  const {rows} = await query('SELECT kind,original,source_locale AS "sourceLocale",translation FROM display_translations ' +
    'WHERE kind = ANY($1::text[]) ORDER BY kind,original', [admin ? kinds : kinds.filter(k=>!restricted.includes(k))]);
  if (admin || !rows.some(item=>item.kind==='pet')) return rows;
  const visible = await query(`SELECT DISTINCT btrim(value,E' \\r\\n\\t') AS original
    FROM pet_profiles CROSS JOIN LATERAL unnest(ARRAY[name,message,appearance]) AS value
    WHERE ${petFilter} AND value IS NOT NULL`, [visits.activeIds()]);
  const allowed = new Set(visible.rows.map(r=>r.original));
  return rows.filter(item=>item.kind!=='pet' || allowed.has(item.original));
}

// Redemption details travel only with an authenticated owner's inventory, never in the public glossary.
const inventorySelect = `SELECT pi.id, pi.acquired_at, pi.is_used, pi.used_at,
    rc.reward_name, rc.reward_desc, rc.code, rc.platform_url, rc.expires_at,
    CASE WHEN dt.translation IS NOT NULL THEN
      json_build_object('sourceLocale',dt.source_locale,'translation',dt.translation)
    END AS reward_desc_i18n
  FROM player_inventory pi JOIN reward_codes rc ON rc.id = pi.code_id
  LEFT JOIN display_translations dt ON dt.kind='rewardDetail' AND dt.original=btrim(rc.reward_desc, E' \\r\\n\\t')
  WHERE pi.user_id = $1 ORDER BY pi.acquired_at DESC`;

module.exports = {catalog,kinds,restricted,petFilter,entries,inventorySelect};

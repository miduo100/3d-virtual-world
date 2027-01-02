'use strict';

const {reject} = require('./shared');
const {portalText} = require('../../services/portalLocalization');

// Keep portal translations on the portal. Identical signs can lead to different places.
// Only read display fields. Coordinates, destinations and access rules never enter a proposal.
async function read(ctx,ids) {
  const {rows} = await ctx.query(
    `SELECT id,name,description,source_locale,translations,xmin::text AS revision
       FROM portals WHERE is_active ${ids ? 'AND id=ANY($1::uuid[])' : ''}
       ORDER BY id` + (ctx.confirming ? ' FOR UPDATE' : ''), ids ? [ids] : []);
  return rows;
}

function inspect(portal,field) {
  const original = portal[field]?.trim();
  if (!original) return null;
  // Legacy portals may not yet have a language. Use the editor's inference for the entire portal.
  const sourceLocale = portal.source_locale || portalText({name:portal.name,description:portal.description}).source_locale;
  const targetLocale = sourceLocale==='zh-CN' ? 'en-US' : 'zh-CN';
  const existing = portal.translations?.[targetLocale];
  const translation = existing?.[field]?.trim() || null;
  const locked = existing?.locked === true;
  const needsReview = !!existing?.needs_review?.[field];
  const missing = !translation || needsReview;
  const invalid = value=> value && (value.length>10000 || /[<>\x00-\x08\x0b\x0c\x0e-\x1f]|https?:\/\/|www\./i.test(value));
  if (invalid(original) || invalid(translation) || !/[a-z]|\p{Script=Han}/iu.test(original) ||
      !['zh-CN','en-US'].includes(sourceLocale) || (missing && locked)) return {status:'skipped',locked};
  return {kind:'portal',portalId:portal.id,field,original,sourceLocale,targetLocale,translation,locked,needsReview,
    status:missing ? 'missing' : 'published'};
}

// Portals occupy the first part of the shared, stable page order. Count fields, not unique strings.
async function scan(ctx,{offset,limit,missingOnly,summaryOnly}) {
  const coverage = {kind:'portal',missing:0,translated:0,skipped:0,lockedSkipped:0,portals:0};
  const items = [];
  let total = 0;
  for (const portal of await read(ctx)) {
    coverage.portals++;
    for (const field of ['name','description']) {
      const item = inspect(portal,field);
      if (!item) continue;
      if (item.status==='skipped') {
        coverage.skipped++;
        if (item.locked) coverage.lockedSkipped++;
        continue;
      }
      if (item.status==='missing') coverage.missing++;
      else coverage.translated++;
      if (missingOnly && item.status!=='missing') continue;
      if (!summaryOnly && total>=offset && items.length<=limit) items.push(item);
      total++;
    }
  }
  return {coverage,items,total};
}

async function preview(ctx,entries,replaceExisting) {
  const rows = await read(ctx,entries.map(e=>e.portalId));
  const seen = new Set();
  return entries.map(entry=>{
    const {portalId,field} = entry;
    const portal = rows.find(p=>p.id===portalId);
    const item = portal && inspect(portal,field);
    if (item?.locked) reject('该门译文已锁定，请在「联邦与传送」中核对','TRANSLATION_LOCKED',409);
    if (!item || item.status==='skipped' || item.original!==entry.original.trim() ||
        (entry.sourceLocale && entry.sourceLocale!==item.sourceLocale)) {
      reject('传送门原文、语言或状态已变化，请重新扫描','STALE_PREVIEW',409);
    }
    const key = portalId+'/'+field;
    if (seen.has(key)) reject('请勿重复提交同一扇门的同一字段');
    seen.add(key);
    if (item.status==='published' && !replaceExisting) reject('已有传送门译文，请重新检查缺项','TRANSLATION_EXISTS',409);
    const translation = entry.translation.trim();
    if (field==='name' && translation.length>200) reject('传送门译名最多 200 个字符');
    if (item.translation===translation && !item.needsReview) reject('与当前译文相同');
    const before = item.translation ? {translation:item.translation,needsReview:item.needsReview} : null;
    return {kind:'portal',portalId,field,original:item.original,revision:portal.revision,before,
      after:{sourceLocale:item.sourceLocale,translation},targetLocale:item.targetLocale};
  });
}

async function save(ctx,changes) {
  const grouped = new Map();
  for (const {portalId,revision,targetLocale,field,after} of changes) {
    if (!grouped.has(portalId)) grouped.set(portalId,{revision,targetLocale,values:{}});
    grouped.get(portalId).values[field] = after.translation;
  }
  // One update per door, even when the batch contains both fields. Preserve every other locale,
  // untouched translations, review flags and any additional metadata from the portal editor.
  for (const [id,{revision,targetLocale,values}] of grouped) {
    const saved = await ctx.query(`
      UPDATE portals SET translations=jsonb_set(translations,ARRAY[$2::text],
        coalesce(translations->$2,'{}'::jsonb) || $3::jsonb ||
        jsonb_build_object('locked',false,'needs_review',
          coalesce(translations->$2->'needs_review','{}'::jsonb) - $4::text[])),updated_at=now()
      WHERE id=$1 AND is_active AND xmin::text=$5
        AND (translations->$2->>'locked') IS DISTINCT FROM 'true'`,
    [id,targetLocale,JSON.stringify(values),Object.keys(values),revision]);
    if (saved.rowCount!==1) reject('传送门已变化，请重新预览','STALE_PREVIEW',409);
  }
}

module.exports = {scan,preview,save};

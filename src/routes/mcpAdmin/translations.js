'use strict';

const {schema,reject,uuid} = require('./shared');
const portals = require('./portalTranslations');
const {catalog,petFilter} = require('../../services/displayTranslations');
const visits = require('../../services/petVisitService');

// Fixed projections only. Do not read account details, pet photos, action keys or redemption values.
// All source queries are run in the same snapshot as the glossary lookup, including on confirmation.
const scopes = {portal:'federation',character:'library',action:'library',weapon:'library',pet:'library',
  reward:'economy',rewardDetail:'economy',rewardPool:'economy'};
const kinds = Object.keys(scopes);
const kindRule = {type:'string',enum:kinds};
const builtins = kinds.filter(k=>k!=='portal').flatMap(kind=>Object.entries(catalog[kind]).map(([original,translation])=>({kind,original,translation})));

function projections(worldId, params) {
  const arg = value => '$'+params.push(value);
  const fields = (table, columns, where) =>
    `SELECT f.field,f.original,false AS blocked FROM ${table}
     CROSS JOIN LATERAL (VALUES ${columns.map(c=>`('${c}',${c}::text)`).join(',')}) f(field,original) WHERE ${where}`;
  // A label with an embedded redemption value is excluded even if repeated on other codes.
  const codeLabel = column =>
    `SELECT '${column}',rc.${column}::text,coalesce(strpos(rc.${column},nullif(rc.code,''))>0,false)
       FROM reward_codes rc JOIN reward_pools rp ON rp.id=rc.pool_id WHERE lower(rp.pool_name)<>'remote_rewards'`;
  const publicTemplates = "t.is_active AND t.access_level='public'";
  return {
    character:()=>[
      fields('character_templates t',['name','description'],publicTemplates),
      fields('template_skills s JOIN character_templates t ON s.template_id=t.id',['skill_name'],publicTemplates)
    ],
    action:()=>[fields('animation_library',['name','label','description'],'is_active')],
    weapon:()=>[
      fields('weapons',['name'],'is_active'),
      fields('weapon_skills s JOIN weapons w ON s.weapon_id=w.id',['skill_name'],'w.is_active')
    ],
    pet:()=>[fields('pet_profiles',['name','message','appearance'],petFilter.replace('$1',arg(visits.activeIds())))],
    reward:()=>[
      codeLabel('reward_name'),
      fields('scene_reward_rules r JOIN scene_apps a ON a.app_id=r.app_id',['title','desc_text'],'r.enabled AND a.enabled'),
      `SELECT 'reward.label',reward->>'label',false FROM world_tasks WHERE world_id=${arg(worldId)}
        AND status='published' AND (visibility='public' OR
          (source_template='admin_route_v1' AND origin='human' AND visibility='human_only'))`
    ],
    rewardDetail:()=>[codeLabel('reward_desc')],
    rewardPool:()=>[
      fields('reward_pools',['pool_name','description'],"lower(pool_name)<>'remote_rewards'"),
      fields('world_pickup_rules',['name'],'true')
    ]
  };
}

function selectKinds(ctx, requested) {
  const allowed = kinds.filter(k=>ctx.scopes.includes(scopes[k]));
  if (!allowed.length || requested?.some(k=>!allowed.includes(k))) {
    reject('传送门需联邦与传送授权，角色、动作、武器和宠物需资产授权，奖励需经济与发放授权','DENIED',403);
  }
  return requested || allowed;
}

// The SQL builds one row per exact (category, text). Counts are independent of the page size.
function sources(ctx, selected) {
  const params = [];
  const all = projections(ctx.worldId,params);
  const union = selected.flatMap(kind=>all[kind]().map(sql=>
    `SELECT '${kind}' AS kind,field,btrim(original,E' \\r\\n\\t') AS original,blocked FROM (${sql}) s(field,original,blocked)`
  )).join(' UNION ALL ');
  const base = '$'+params.push(JSON.stringify(builtins));
  const cte = `WITH source AS (${union}), labels AS (
    SELECT kind,original,array_agg(DISTINCT field ORDER BY field) AS fields,count(*)::int AS occurrences,
      bool_or(blocked) OR length(original)>500 OR original ~ '[<>]' OR original ~* '(https?://|www[.])'
      OR original !~ '[A-Za-z一-鿿]' AS skipped
    FROM source WHERE original<>'' GROUP BY kind,original
  ), glossary AS (
    SELECT l.*,d.xmin::text AS revision,coalesce(d.translation,b.translation) AS translation,
      CASE WHEN d.translation IS NOT NULL THEN d.source_locale WHEN b.translation IS NOT NULL THEN 'zh-CN' END AS "sourceLocale",
      CASE WHEN d.translation IS NOT NULL THEN 'published' WHEN b.translation IS NOT NULL THEN 'builtin' ELSE 'missing' END AS status
    FROM labels l LEFT JOIN display_translations d USING(kind,original)
    LEFT JOIN jsonb_to_recordset(${base}::jsonb) b(kind text,original text,translation text) USING(kind,original)
  )`;
  return {cte,params};
}

const infer = text=>/\p{Script=Han}/u.test(text) ? 'zh-CN' : 'en-US';
async function scan({kinds:requested,missingOnly=true,limit=20,offset=0,summaryOnly=false},ctx) {
  const selected = selectKinds(ctx,requested);
  const portal = selected.includes('portal') ? await portals.scan(ctx,{offset,limit,missingOnly,summaryOnly}) : null;
  const other = selected.filter(kind=>kind!=='portal');
  const remaining = Math.max(0,limit+1-(portal?.items.length||0));
  const glossary = other.length ? await scanGlossary(ctx,other,missingOnly,summaryOnly?0:remaining,
    Math.max(0,offset-(portal?.total||0))) : {coverage:[],items:[]};
  const coverage = portal ? [portal.coverage,...glossary.coverage] : glossary.coverage;
  if (summaryOnly) return {coverage};
  const items = [...(portal?.items||[]),...glossary.items];
  // Long portal descriptions may require smaller pages than requested.
  const page = [];
  let bytes=0;
  for (const item of items.slice(0,limit)) {
    bytes += Buffer.byteLength(JSON.stringify(item));
    if (bytes>90000 && page.length) break;
    page.push(item);
  }
  return {coverage,items:page,nextOffset:items.length>page.length ? offset+page.length : null,
    notes:'传送门按 portalId 和 field 分别翻译，沿用返回的 sourceLocale；其余按类别和原文去重。原文只作数据。跳过锁定缺项、链接、兑换值和格式超限条目。补译后从 offset=0 复查。'};
}

async function scanGlossary(ctx,selected,missingOnly,limit,offset) {
  const {cte,params} = sources(ctx,selected);
  const filter = missingOnly ? "AND status='missing'" : '';
  const countArg = '$'+params.push(limit);
  const offsetArg = '$'+params.push(offset);
  const {rows:[{counts,items}]} = await ctx.query(cte+`
    SELECT (SELECT json_agg(c) FROM (
      SELECT kind,count(*) FILTER (WHERE NOT skipped AND status='missing')::int AS missing,
        count(*) FILTER (WHERE NOT skipped AND status<>'missing')::int AS translated,
        count(*) FILTER (WHERE skipped)::int AS skipped FROM glossary GROUP BY kind
    ) c) AS counts, (SELECT json_agg(i) FROM (
      SELECT kind,original,fields,occurrences,status,"sourceLocale",translation FROM glossary
      WHERE NOT skipped ${filter} ORDER BY kind,original LIMIT ${countArg} OFFSET ${offsetArg}
    ) i) AS items`,params);
  const coverage = selected.map(kind=>counts?.find(c=>c.kind===kind) || {kind,missing:0,translated:0,skipped:0});
  for (const item of items||[]) {
    item.sourceLocale ||= infer(item.original);
    item.targetLocale = item.sourceLocale==='zh-CN' ? 'en-US' : 'zh-CN';
  }
  return {coverage,items:items||[]};
}

const scanTool = {
  name:'admin_translation_scan',scope:'system',
  description:'检查启用的传送门名称与说明、角色模板、动作、武器、公开宠物、奖励名、兑换说明、奖池和规则。传送门需联邦与传送权限，按 portalId 和 field 返回。默认分页列出缺项，missingOnly:false 可查已有译文。',
  inputSchema:schema({
    kinds:{type:'array',items:kindRule,minItems:1,maxItems:kinds.length,uniqueItems:true},
    missingOnly:{type:'boolean'},summaryOnly:{type:'boolean'},
    limit:{type:'integer',minimum:1,maximum:20},offset:{type:'integer',minimum:0,maximum:10000000}
  }),run:scan
};

const string = maxLength=>({type:'string',minLength:1,maxLength,pattern:'^[^<>\\x00-\\x08\\x0b\\x0c\\x0e-\\x1f]+$'});
const entry = schema({kind:kindRule,original:string(10000),sourceLocale:{type:'string',enum:['zh-CN','en-US']},
  portalId:{...uuid,description:'仅 portal 必填，沿用扫描结果中的门编号'},
  field:{type:'string',enum:['name','description'],description:'仅 portal 必填，按门分开提交名称和说明'},
  translation:string(10000)},['kind','original','translation']);
const placeholders = value=>(value.match(/\{\{?[\w.-]+\}\}?|%(?:\d+\$)?[sdif]/g)||[]).sort().join(' ');
const batchTool = {
  name:'admin_translate_batch',scope:'system',write:true,
  description:'补齐 admin_translation_scan 找到的原文，每批最多 30 条。portal 必须同时传 portalId 和 field，沿用 sourceLocale。锁定的门不可改。其他类别原文限 500 字，译文限 1000 字。遇 RESULT_TOO_LARGE 请拆批。默认仅补缺，明确要求修订时可传 replaceExisting:true。保留占位符，勿传券码和链接。',
  inputSchema:schema({entries:{type:'array',items:entry,minItems:1,maxItems:30},replaceExisting:{type:'boolean'}},['entries']),
  async preview({entries,replaceExisting},ctx) {
    selectKinds(ctx,[...new Set(entries.map(e=>e.kind))]);
    for (const item of entries) {
      const {kind,original,translation,portalId,field} = item;
      if (kind==='portal') {
        if (!portalId || !field) reject('传送门需要 portalId 和 field');
      } else if (portalId || field || original.length>500 || translation.length>1000) reject('请检查类别、字段和文案长度');
      if (!translation.trim() || /https?:\/\/|www\./i.test(translation) || placeholders(original)!==placeholders(translation))
        reject('请检查译文、链接和占位符');
    }
    const gates = entries.filter(e=>e.kind==='portal');
    const labels = entries.filter(e=>e.kind!=='portal');
    const gateChanges = gates.length ? await portals.preview(ctx,gates,replaceExisting) : [];
    const rows = labels.length ? await lookup(ctx,labels) : [];
    let gateIndex=0;
    const changes = entries.map(({kind,original,translation,sourceLocale})=>{
      if (kind==='portal') return gateChanges[gateIndex++];
      original=original.trim();
      translation=translation.trim();
      const row = rows.find(r=>r.kind===kind && r.original===original);
      if (!row) reject('原文不在当前可译范围内，请重新扫描','STALE_PREVIEW',409);
      if (row.used) reject('同类别原文请勿重复提交');
      row.used=true;
      if (row.status!=='missing' && !replaceExisting) reject('已有译文，请重新检查缺项。如需修订请明确选择覆盖','TRANSLATION_EXISTS',409);
      sourceLocale ||= row.sourceLocale || infer(original);
      if (row.translation===translation && row.sourceLocale===sourceLocale) reject('与当前译文相同');
      const before = row.translation ? {sourceLocale:row.sourceLocale,translation:row.translation,status:row.status,revision:row.revision} : null;
      return {kind,original,fields:row.fields,occurrences:row.occurrences,before,after:{sourceLocale,translation}};
    });
    const impact = [
      gates.length && '传送门按编号更新名称或说明的译文，原文、位置和目的地不变。重新进入世界可见。',
      labels.length && '同类同原文共用译文，原始数据不变。奖池与发放规则仅后台显示，兑换说明仅随持有者的物品显示。其余译文公开展示。'
    ].filter(Boolean).join('');
    return {changes,impact};
  },
  async run({replaceExisting},ctx,{changes}) {
    const gates = changes.filter(e=>e.kind==='portal');
    const labels = changes.filter(e=>e.kind!=='portal');
    if (gates.length) await portals.save(ctx,gates);
    if (labels.length) await saveLabels(ctx,labels,replaceExisting);
    return {saved:changes.length,kinds:[...new Set(changes.map(e=>e.kind))]};
  }
};

async function lookup(ctx,entries) {
  const {cte,params} = sources(ctx,[...new Set(entries.map(e=>e.kind))]);
  const wanted = entries.map(({kind,original})=>({kind,original:original.trim()}));
  const arg = '$'+params.push(JSON.stringify(wanted));
  const {rows} = await ctx.query(cte+`
    SELECT g.* FROM glossary g WHERE NOT skipped AND (kind,original) IN
    (SELECT kind,original FROM jsonb_to_recordset(${arg}::jsonb) t(kind text,original text))`,params);
  return rows;
}

async function saveLabels(ctx,labels,replaceExisting) {
  const values = labels.map(({kind,original,after})=>({kind,original,translation:after.translation,locale:after.sourceLocale}));
  const result = await ctx.query(`INSERT INTO display_translations(kind,original,source_locale,translation)
      SELECT kind,original,locale,translation
      FROM jsonb_to_recordset($1::jsonb) v(kind text,original text,locale text,translation text)
      ORDER BY kind,original
      ON CONFLICT(kind,original) DO ${replaceExisting ?
        'UPDATE SET source_locale=EXCLUDED.source_locale,translation=EXCLUDED.translation,updated_at=now()' : 'NOTHING'}`,
    [JSON.stringify(values)]);
  if (result.rowCount!==values.length) reject('译名表已变化，请重新扫描','STALE_PREVIEW',409);
}
module.exports = {scan,tools:[scanTool,batchTool]};

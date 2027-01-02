'use strict';

const { schema } = require('./shared');
const { kinds, restricted } = require('../../services/displayTranslations');
const { isDeepStrictEqual } = require('node:util');

// Explicit projections per domain. Never expose arbitrary table names, columns or SQL.
const lists={
  world:{
    works:['scene_apps','slug','name','enabled,status,auth_mode,updated_at'],
    scenes_daily:[`(SELECT slug,to_char((entered_at AT TIME ZONE 'Asia/Shanghai')::date,'YYYY-MM-DD') AS day,
      count(*)::int AS entries, count(DISTINCT user_id)::int AS unique_users,
      count(*) FILTER (WHERE peak_players>=2)::int AS multiplayer_sessions,
      count(*) FILTER (WHERE returned_to_world)::int AS returns
      FROM scene_arrivals WHERE entered_at>=now()-interval '90 days' GROUP BY slug,day) AS visits`,
      "slug||'/'||day", 'slug','day,unique_users,multiplayer_sessions,returns,entries'],
    objects:['world_objects','id','name','type,position_x,position_y,position_z,visible,is_locked,has_collision,group_id,updated_at'],
    groups:['world_object_groups','id','name','color,sort_order,updated_at'],
    monsters:['monsters','id','monster_type','level,is_active,max_health,attack_power,defense,respawn_seconds,kill_count,spawn_position'],
    npcs:['custom_npcs','id','name','tag,chat_mode,status,is_active,voice_enabled,updated_at'],
    plots:['plots','id','id::text','position,size,created_at'],
    terrain:['terrains','id','name','is_active,is_builtin,width,depth,pos_x,pos_z,base_y'],
    interactions:['world_interactions','id','label','enabled,interaction_type,region_key,radius,daily_count'],
    regions:['world_regions','id','name','region_key,status,last_active_at'],
    ai_missions:['world_missions','id','status','monthly_budget,started_at,finished_at,updated_at'],
    construction:['world_build_missions','id','title','region_key,status,created_at,started_at,finished_at'],
    approvals:['world_approvals','id','target_type','risk_tier,decision,created_at,expires_at'],
    drafts:['mcp_build_drafts','id','status','op_count,created_at,expires_at,published_at,rolledback_at'],
    tasks:['world_tasks','id','title','status,type,region_key,completion_count,expires_at'],
    activities:['world_activities','id','title','kind,status,region_key,scheduled_at,started_at,finished_at'],
    gallery:['gallery_configs','id','name','is_active,total_photos,total_videos,matrix_width,updated_at']
  },
  system:{
    controls:['ui_controls','control_id','control_name','category,position_x,position_y,width,height,is_enabled,is_visible,mobile_width,mobile_height,updated_at'],
    translations:["(SELECT * FROM display_translations WHERE kind NOT IN ('rewardDetail','rewardPool','pet')) AS public_entries","kind||'/'||original",'original','kind,source_locale,translation,updated_at'],
    providers:['ai_providers','id','display_name','provider_type,is_enabled,is_default,updated_at'],
    agents:['agents','id','name','status,can_teleport,push_tier,created_at'],
    users:['users','id',"left(username,1)||'***'",'role,federation_user,created_at'],
    characters:['characters','id','name','level,health,max_health,attack_power,defense,experience,last_online']
  },
  economy:{
    orders:['orders','id','status','quantity,total_price,created_at'],
    shop_items:['shop_items','id','item_name','price,quantity,updated_at'],
    ads:['ad_slots','id','name','is_active,rent_start,rent_end,trigger_type,portal_type'],
    distribution:['world_pickup_rules','id','name','enabled,current_round,per_round_count,refresh_interval_sec,last_round_at,next_round_at'],
    pickups:['world_pickups','id','status','rule_id,round_no,spawned_at,expires_at,picked_at']
  }
};
const scoped=new Set(['world_approvals','world_regions','world_activities','world_tasks','mcp_build_drafts',
  'world_ai_configs','world_missions','world_build_missions','world_interactions']);
const entryNames={
  world:['admin_world_catalog','世界与作品、90 天每日到访、物体与编组、地形地块、怪物、NPC、区域建设、世界大脑、审批、活动、记忆空间'],
  system:['admin_system_catalog','控件布局、语言翻译、模型提供商、AI Agent、脱敏用户与角色属性'],
  economy:['admin_economy_catalog','订单、商店物品、广告位租期、奖励定点发放规则和拾取记录']
};
const choice=values=>({type:'string',enum:values});
const text=maxLength=>({type:'string',minLength:1,maxLength,pattern:'^[^<>\\x00-\\x1f]+$'});
const integer=(minimum,maximum)=>({type:'integer',minimum,maximum});
const offset={type:'string',pattern:'^(auto|-?[0-9]{1,4}([.][0-9]{1,3})?(px|%))$'};
const size={type:'string',pattern:'^(auto|[0-9]{1,4}([.][0-9]{1,3})?(px|%))$'};
const bool={type:'boolean'};
const tools=Object.entries(lists).map(([scope,entries])=>({
  name:entryNames[scope][0],scope,description:entryNames[scope][1]+'。按名称或编号检索，不指定 collection 时列出各类总数。',
  inputSchema:schema({collection:choice(Object.keys(entries)),search:text(100),limit:integer(1,40),offset:integer(0,1000000)}),
  async run({collection,search='',limit=15,offset=0},ctx) {
    if (!collection) {
      const counts={};
      for (const [key,[table]] of Object.entries(entries)) {
        const byWorld=scoped.has(table);
        const row=await ctx.query('SELECT count(*)::int AS n FROM '+table+(byWorld?' WHERE world_id=$1':''),byWorld?[ctx.worldId]:[]);
        counts[key]=row.rows[0].n;
      }
      return {counts,asOf:new Date().toISOString()};
    }
    const [table,id,name,fields]=entries[collection];
    const byWorld=scoped.has(table);
    const query=`SELECT (${id})::text AS id, left((${name})::text,500) AS name, ${fields} FROM ${table}
      WHERE ($1='' OR strpos(lower((${name})::text),lower($1))>0 OR (${id})::text=$1)
      ${byWorld?'AND world_id=$4':''} ORDER BY ${collection==='scenes_daily'?'day DESC,':''} (${id}) DESC LIMIT $2 OFFSET $3`;
    const values=[search.trim(),limit+1,offset];
    if (byWorld) values.push(ctx.worldId);
    const {rows}=await ctx.query(query,values);
    return {collection,items:rows.slice(0,limit),nextOffset:rows.length>limit?offset+limit:null};
  }
}));

// Only simple, reversible fields whose normal editor has no post-save side effects.
function fieldsTool(name,scope,description,table,key,columns) {
  const allowed=Object.keys(columns);
  return {
    name,scope,description,write:true,
    inputSchema:schema({id:text(120),changes:{...schema(columns),minProperties:1}},['id','changes']),
    async preview({id,changes},ctx) {
      if (Object.values(changes).some(x=>typeof x==='string' && !x.trim())) ctx.reject('文本不能为空');
      const fields=allowed.join(',');
      const {rows:[row]}=await ctx.query('SELECT xmin::text AS revision,'+fields+' FROM '+table+
        ' WHERE '+key+'::text=$1'+(ctx.confirming?' FOR UPDATE':''),[id]);
      if (!row) ctx.reject('找不到要修改的记录');
      const {revision,...before}=row;
      const after={...before,...changes};
      if (isDeepStrictEqual(before,after)) ctx.reject('与当前值相同');
      return {id,revision,before,after};
    },
    async run({id,changes},ctx) {
      const keys=allowed.filter(k=>Object.hasOwn(changes,k));
      const assignments=keys.map((key,i)=>key+'=$'+(i+2));
      const values=[id,...keys.map(k=>changes[k])];
      if (table==='ui_controls') assignments.push('updated_by=$'+values.push(ctx.adminId));
      const {rows:[saved]}=await ctx.query('UPDATE '+table+' SET '+assignments.join(',')+',updated_at=now() WHERE '+key+
        '::text=$1 RETURNING '+allowed.join(','),values);
      if (!saved || keys.some(k=>!isDeepStrictEqual(saved[k],changes[k]))) ctx.reject('保存校验失败');
      return {id,saved};
    }
  };
}
tools.push(
  fieldsTool('admin_edit_control','system','调整界面控件的桌面位置、大小、可见性、启用状态。id 使用 control_id，刷新客户端后复核布局',
    'ui_controls','control_id',{position_x:offset,position_y:offset,width:size,height:size,is_visible:bool,is_enabled:bool}),
  fieldsTool('admin_edit_gaussian','library','重命名高斯场景','scene_3dgs','id',{scene_name:text(100)}),
  fieldsTool('admin_rename_work','world','按作品 slug 修改显示名称，保留入口和首页设置','scene_apps','slug',{name:text(100)}),
  fieldsTool('admin_edit_ad','economy','修改广告位名称或暂停、启用广告位，保留租期和目标','ad_slots','id',{name:text(100),is_active:bool})
);

tools.push({
  name:'admin_translate',scope:'system',write:true,description:'发布或修订单条中英译文。请保持原文精确匹配，预览已有人工译文后再提交',
  inputSchema:schema({kind:choice(kinds),
    original:text(500),sourceLocale:choice(['zh-CN','en-US']),translation:text(1000)},['kind','original','sourceLocale','translation']),
  async preview({kind,original,sourceLocale,translation},ctx) {
    if (restricted.includes(kind) && !ctx.scopes.includes('economy')) ctx.reject('需要经济与发放权限','DENIED',403);
    if (['action','weapon','pet'].includes(kind) && !ctx.scopes.includes('library')) ctx.reject('需要资产、声音与角色权限','DENIED',403);
    if (!original.trim() || !translation.trim()) ctx.reject('原文和译文不能为空');
    const {rows:[before]}=await ctx.query('SELECT source_locale,translation,xmin::text AS revision FROM display_translations WHERE kind=$1 AND original=$2'+
      (ctx.confirming?' FOR UPDATE':''),[kind,original.trim()]);
    return {kind,original:original.trim(),before:before||null,after:{source_locale:sourceLocale,translation:translation.trim()}};
  },
  async run({kind,original,sourceLocale,translation},ctx) {
    const {rows:[saved]}=await ctx.query(`INSERT INTO display_translations(kind,original,source_locale,translation)
      VALUES($1,$2,$3,$4) ON CONFLICT(kind,original) DO UPDATE SET source_locale=$3,translation=$4,updated_at=now()
      RETURNING kind,original,source_locale,translation`,[kind,original.trim(),sourceLocale,translation.trim()]);
    return {saved};
  }
});
module.exports=tools;

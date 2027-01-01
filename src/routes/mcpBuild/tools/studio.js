'use strict';
const draft = require('../../../builder/draftService');
const {query} = require('../../../builder/draftDb');
const {members,previewers,soundFiles,check,text} = require('../../../builder/extendedDraftOps');
const F = require('../format');

const str={type:'string'},num={type:'number'},oid={type:['string','integer']};
const base={draftId:str,requestId:{type:'string',minLength:1,maxLength:120}};
const move={dx:num,dy:num,dz:num,rotation:{type:'number',description:'相对转角（度），绕 Y 轴'},scale:{type:'number',exclusiveMinimum:0},pivot:{type:'object',properties:{x:num,y:num,z:num},description:'默认使用成员中心'}};
const def=(name,description,properties={},required=[],readOnly=false)=>({
  name,description,inputSchema:{type:'object',properties:readOnly?properties:{...base,...properties},additionalProperties:false,
    required:readOnly?required:['draftId','requestId',...required]},annotations:{readOnlyHint:readOnly}
});
const rgb={type:['string','null'],description:'十六进制 #rrggbb，null 清除'};
const DEFS=[
  def('draft_scene','草稿三维坐标、场景对象、审核提示。可指定 route 折线检查道路净宽，返回近似阻挡，未做物理模拟。此处对象 rx/ry/rz 是 Three.js 弧度。',{draftId:str,route:{type:'array',minItems:2,maxItems:40,items:{type:'object',properties:{x:num,z:num},required:['x','z']}},width:num},['draftId'],true),
  def('group_list','查已有编组、成员数量、中心和 ID，供整组操作。',{q:str,offset:num,limit:num},[],true),
  def('group_create','将 1–200 个未分组的独立上传模型编组，进入草稿。',{ids:{type:'array',items:oid,maxItems:200},name:str},['ids','name']),
  def('group_transform','在草稿中整体移动、旋转、等比缩放模型组。最多 200 件。',{groupId:str,...move},['groupId']),
  def('group_clone','在草稿中复制模型组，可同时变换，保留外观。交互点需另行绑定。',{groupId:str,name:str,...move},['groupId','name']),
  def('object_style','草稿中设置模型色调、自发光、点光、粒子和本地空间音效。灯列表替换原点光（[] 清除），其他项目可传 null 清除。',{
    objectId:oid,tint:rgb,emissive:rgb,intensity:num,effect:{enum:[null,'fireflies','embers','snow','mist']},sound:{type:['string','null']},volume:num,radius:num,
    lights:{type:'array',maxItems:4,items:{type:'object',properties:{x:num,y:num,z:num,color:str,intensity:num,distance:num,halo:{type:'boolean'}},additionalProperties:false}}
  },['objectId']),
  def('sound_list','列出可用的本地音效文件名。',{q:str,limit:num,offset:num},[],true),
  def('create_interaction','新增调查点，指定 objectId 或 x/z，玩家按 F 显示文字。object_interact 目标使用 inspect:加 key。只进入草稿，不发奖。',{
    objectId:oid,key:str,label:str,message:str,radius:num,objectTag:str,x:num,y:num,z:num
  },['key','label','message']),
  def('interaction_list','核对已启用交互点及可用于任务的交互标识。',{q:str,limit:num,offset:num},[],true),
];
const handlers={};
for(const {name,annotations} of DEFS) if(!annotations.readOnlyHint) handlers[name]=async(a,ctx)=>{
  text(a.draftId,64,'草稿 ID');text(a.requestId,120,'幂等键');
  const args={};
  for(const k of Object.keys(DEFS.find(d=>d.name===name).inputSchema.properties))if(a[k]!==undefined)args[k]=a[k];
  if(name.startsWith('group_')){
    if(name!=='group_create') text(a.groupId,36,'组 ID');
    args.memberIds=(await members(args)).map(o=>o.id);
  }
  const p=await previewers[name](args);
  const r=await draft.appendOp({draftId:a.draftId,worldId:ctx.worldId,tool:name,requestId:a.requestId,args},ctx);
  return F.ok((r.duplicate?'已在草稿':'已加入草稿')+' #'+r.op.seq+' · '+p.after+'。请用 draft_scene 查看并确认发布。',{draftId:a.draftId,seq:r.op.seq,duplicate:r.duplicate,warnings:p.warnings});
};
handlers.draft_scene=async(a,ctx)=>{
  const scene=await require('../../../builder/draftScene').describe(a.draftId,ctx.worldId,a);
  return F.ok('草稿 '+scene.draft.id+' · '+scene.rows.length+' 步，预览 '+scene.objects.length+' 件。坐标见 structuredContent。'+(scene.route?'通道近似阻挡 '+scene.route.obstacles.length+' 件。':'')+
    '\n'+scene.rows.filter(r=>r.warnings.length).map(r=>'#'+r.seq+' '+r.warnings.join('，')).join('\n'),scene);
};
function page(a){return [F.page(a.limit),Math.max(0,Math.floor(Number(a.offset)||0))]}
function listed(items,offset,limit,format){
  const hasNext=items.length>limit;items=items.slice(0,limit);
  return F.ok(items.map(format).join('\n')||'暂无匹配项',{items,nextOffset:hasNext?offset+items.length:null});
}
handlers.group_list=async a=>{
  const [n,off]=page(a);
  const r=await query(`SELECT g.id,g.name,count(o.id)::int AS count,avg(o.position_x) AS x,avg(o.position_z) AS z,
    (array_agg(o.id ORDER BY o.id))[1:200] AS ids FROM world_object_groups g JOIN world_objects o ON o.group_id=g.id
    WHERE g.name ILIKE $1 GROUP BY g.id ORDER BY g.created_at DESC,g.id LIMIT $2 OFFSET $3`,['%'+String(a.q||'').slice(0,80)+'%',n+1,off]);
  return listed(r.rows,off,n,o=>o.name+' ['+o.id+'] '+o.count+'件');
};
handlers.sound_list=async a=>{
  const [n,off]=page(a);
  const files=(await soundFiles()).filter(f=>f.toLowerCase().includes(String(a.q||'').toLowerCase()));
  return listed(files.slice(off,off+n+1),off,n,f=>f);
};
handlers.interaction_list=async(a,ctx)=>{
  const [n,off]=page(a);
  const r=await query(`SELECT id,key,label,interaction_type||':'||key AS "interactionKey",position,radius,world_object_id AS "objectId"
    FROM world_interactions WHERE enabled=true AND world_id=$1 AND (label ILIKE $2 OR key ILIKE $2)
    ORDER BY created_at DESC,id LIMIT $3 OFFSET $4`,[ctx.worldId,'%'+String(a.q||'').slice(0,80)+'%',n+1,off]);
  return listed(r.rows,off,n,o=>o.interactionKey+' · '+o.label);
};
module.exports={DEFS,handlers};


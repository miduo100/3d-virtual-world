'use strict';
// These handlers run inside the same draft transaction as ordinary placements.
const { query } = require('./draftDb');
const wl = () => require('./writeLayer');
const MAX_GROUP = 200;
function check(ok, message, code = 'INVALID_ARGUMENT') {
  if (!ok) throw Object.assign(new Error(message), { code });
}
function number(value, min, max, label) {
  check(typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max, label + ' 须为 ' + min + ' 到 ' + max + ' 之间的数值');
  return value;
}
function text(value, max, label) {
  check(typeof value === 'string' && value.trim() && value.length <= max, label + ' 必填，最长 ' + max + ' 字符');
  return value.trim();
}
function id(value) {
  check(/^\d{1,10}$/.test(String(value)) && Number(value)>0 && Number(value)<=2147483647, '对象 ID 无效');
  return Number(value);
}
async function newGroup(name, firstId) {
  const row = await query('INSERT INTO world_object_groups(world_id,name) SELECT world_id::text,$1 FROM world_objects WHERE id=$2 RETURNING id', [text(name,80,'组名'),firstId]);
  check(row.rows.length, '找不到编组对象');
  return row.rows[0].id;
}
async function attachGroup(args, result, ctx) {
  const groups = ctx.groups || (ctx.groups = new Map());
  const name = text(args.groupName,80,'组名');
  if (!groups.has(name)) groups.set(name, await newGroup(name,result.id));
  result.groupId = groups.get(name);
  await query('UPDATE world_objects SET group_id=$1 WHERE id=$2', [result.groupId,result.id]);
}
async function dropEmptyGroup(groupId) {
  await query('DELETE FROM world_object_groups g WHERE g.id=$1 AND NOT EXISTS (SELECT 1 FROM world_objects WHERE group_id=g.id)',[groupId]);
}
const COLUMNS = 'id,type,name,model_path,position_x,position_y,position_z,rotation_x,rotation_y,rotation_z,scale_x,scale_y,scale_z,group_id,is_locked,visible,has_collision,origin,entity_id';
async function members(a, lock = false) {
  const group = a.groupId != null;
  if (group) check(/^[0-9a-f-]{36}$/i.test(a.groupId),'groupId 必须是编组 UUID');
  else check(Array.isArray(a.ids) && a.ids.length && a.ids.length <= MAX_GROUP, '请提供 1 至 200 个对象 ID');
  const ids = !group && [...new Set(a.ids.map(id))];
  const res = await query('SELECT '+COLUMNS+' FROM world_objects WHERE '+(group?'group_id=$1':'id=ANY($1::int[])')+' ORDER BY id LIMIT 201'+(lock?' FOR UPDATE':''),[group?a.groupId:ids]);
  const rows = res.rows;
  check(rows.length && rows.length <= MAX_GROUP && (group || rows.length===ids.length),'未找到所有目标，或编组超过 200 件');
  check(rows.every(o=>!o.is_locked && !o.entity_id && o.type==='uploaded_model'), '只支持未锁定、未绑定建筑实体的独立模型');
  if(a.memberIds) check(JSON.stringify(rows.map(o=>o.id))===JSON.stringify(a.memberIds),'编组成员已变动，请重做草稿','DRAFT_CHANGED');
  return rows;
}
function moved(rows, a) {
  const angle = number(a.rotation ?? 0,-3600,3600,'旋转角度') * Math.PI / 180;
  const scale = number(a.scale ?? 1,.01,100,'缩放');
  const c = Math.cos(angle), s = Math.sin(angle);
  const pivot = a.pivot || {};
  const center = k => number(pivot[k] ?? rows.reduce((v,r)=>v+r['position_'+k],0)/rows.length,-10000,10000,'轴心');
  const x=center('x'),y=center('y'),z=center('z');
  const [dx,dy,dz]=['dx','dy','dz'].map(k=>number(a[k]??0,-2000,2000,k));
  return rows.map(o=>{
    const u=(o.position_x-x)*scale, v=(o.position_z-z)*scale;
    return { ...o, position_x:x+dx+u*c+v*s, position_z:z+dz+v*c-u*s,
      position_y:y+dy+(o.position_y-y)*scale, rotation_y:o.rotation_y+angle,
      scale_x:o.scale_x*scale,scale_y:o.scale_y*scale,scale_z:o.scale_z*scale };
  });
}
async function checkPositions(rows) {
  for (const o of rows) {
    await wl().guardPlacement(o.position_x,o.position_z);
    number(o.position_y,-10000,10000,'高度');
    for(const value of [o.scale_x,o.scale_y,o.scale_z]) number(Math.abs(value),0.0001,1000,'缩放');
  }
}
async function setTransforms(rows) {
  const r=await query(`UPDATE world_objects o SET position_x=t.position_x,position_y=t.position_y,position_z=t.position_z,
    rotation_y=t.rotation_y,scale_x=t.scale_x,scale_y=t.scale_y,scale_z=t.scale_z,updated_at=NOW()
    FROM jsonb_to_recordset($1::jsonb) AS t(id int,position_x float8,position_y float8,position_z float8,rotation_y float8,scale_x float8,scale_y float8,scale_z float8)
    WHERE o.id=t.id RETURNING o.id`,[JSON.stringify(rows)]);
  check(r.rows.length===rows.length,'部分成员已被移除，请先核对编组');
  // Bound inspection points follow the model. Unrelated interaction types keep their own coordinates.
  await query(`UPDATE world_interactions i SET position=jsonb_build_object('x',o.position_x,'y',o.position_y,'z',o.position_z),updated_at=NOW()
    FROM world_objects o WHERE i.world_object_id=o.id AND i.payload->>'followModel'='true' AND o.id=ANY($1::int[])`, [rows.map(o=>o.id)]);
}
const groupOps = {};
for(const tool of ['group_create','group_transform','group_clone']){
  groupOps[tool]={
    async run(a,ctx){
      const rows=await members(a,true), ids=rows.map(o=>o.id);
      if(tool==='group_create'){
        check(rows.every(o=>!o.group_id),'请选择未分组的对象');
        const groupId=await newGroup(a.name,ids[0]);
        await query('UPDATE world_objects SET group_id=$1,updated_at=NOW() WHERE id=ANY($2::int[])',[groupId,ids]);
        return { groupId,ids };
      }
      const next=moved(rows,a);
      await checkPositions(next);
      if(tool==='group_transform'){
        await setTransforms(next);
        return { ids,prev:rows };
      }
      const groupId=await newGroup(a.name,ids[0]), copies=[];
      for(const p of next){
        const r=await query(`INSERT INTO world_objects
          (type,name,model_path,model_type,world_id,group_id,origin,created_by,position_x,position_y,position_z,rotation_x,rotation_y,rotation_z,
          scale_x,scale_y,scale_z,has_collision,agent_description,custom_config,cast_shadow,receive_shadow,visible)
          SELECT type,name,model_path,model_type,world_id,$2,'ai',$3,$4,$5,$6,rotation_x,$7,rotation_z,$8,$9,$10,has_collision,
          agent_description,custom_config,cast_shadow,receive_shadow,visible FROM world_objects WHERE id=$1 RETURNING id`,
          [p.id,groupId,ctx.tokenPrefix,p.position_x,p.position_y,p.position_z,p.rotation_y,p.scale_x,p.scale_y,p.scale_z]);
        copies.push(r.rows[0].id);
      }
      return {ids:copies,groupId};
    },
    buildUndo:r=>r,
    async undo({undo:u}){
      if(tool==='group_transform') return setTransforms(u.prev);
      const stmt=tool==='group_create'?'UPDATE world_objects SET group_id=NULL,updated_at=NOW()':'DELETE FROM world_objects';
      const r=await query(stmt+' WHERE id=ANY($1::int[]) AND group_id=$2 RETURNING id',[u.ids,u.groupId]);
      check(r.rows.length===u.ids.length,'编组已改变，撤回已中止');
      await dropEmptyGroup(u.groupId);
    },
  };
}
const fs = require('node:fs/promises');
const path = require('node:path');
const SOUND_DIR=path.join(__dirname,'../../public/uploads/character-templates/sounds');
async function soundFiles(){
  const list=await fs.readdir(SOUND_DIR,{withFileTypes:true}).catch(e=>{if(e.code==='ENOENT')return [];throw e});
  return list.filter(f=>f.isFile() && /\.(ogg|wav|mp3|m4a|aac|flac|webm)$/i.test(f.name)).map(f=>f.name).sort();
}
function color(v) { check(/^#[a-fA-F0-9]{6}$/.test(v),'颜色格式应为 #rrggbb');return v; }
async function stylePatch(a) {
  const patch={};
  if(a.tint!==undefined) patch.builderTint=a.tint===null?null:color(a.tint);
  if(a.emissive!==undefined){
    patch.emissive=a.emissive===null?null:color(a.emissive);
    patch.emissiveIntensity=a.emissive===null?null:number(a.intensity??1,0,8,'发光强度');
  }
  if(a.effect!==undefined){
    check([null,'fireflies','mist','embers','snow'].includes(a.effect),'不支持该粒子类型');
    patch.builderEffect=a.effect;
  }
  if(a.lights!==undefined) {
    check(Array.isArray(a.lights) && a.lights.length<=4,'每个物件最多 4 盏灯');
    patch.lighting=a.lights.length?{lights:a.lights.map((l,k)=>({
      id:'builder_'+k,type:'point',color:color(l.color||'#ffda9a'),
      intensity:number(l.intensity??3,0,100,'灯光强度'),distance:number(l.distance??10,.1,100,'灯光范围'),
      offset:{x:number(l.x??0,-50,50,'局部 X'),y:number(l.y??1,-50,50,'局部 Y'),z:number(l.z??0,-50,50,'局部 Z')},
      enabled:true,halo:l.halo!==false
    }))}:null;
  }
  if(a.sound!==undefined){
    if(a.sound===null) patch.audio=null;
    else{
      check((await soundFiles()).includes(a.sound),'请使用 sound_list 中的本地音效文件名');
      patch.audio={url:'/uploads/character-templates/sounds/'+encodeURIComponent(a.sound),radius:number(a.radius??16,1,150,'声音半径'),
        volume:number(a.volume??.4,0,1,'音量'),minDist:1,loop:true,falloff:'linear'};
    }
  }
  check(Object.keys(patch).length,'没有指定需要修改的样式');
  return patch;
}
async function setConfig(objectId,patch){
  const remove=Object.keys(patch).filter(k=>patch[k]===null);
  const keep=Object.fromEntries(Object.entries(patch).filter(([,v])=>v!==null));
  const r=await query(`UPDATE world_objects SET custom_config=NULLIF((COALESCE(custom_config,'{}'::jsonb)-$2::text[])||$3::jsonb,'{}'::jsonb),
    updated_at=NOW() WHERE id=$1 RETURNING id`,[objectId,remove,JSON.stringify(keep)]);
  check(r.rows.length,'物件不存在');
}
async function interaction(a,get=wl().getObject){
  const key=text(a.key,60,'交互标识');
  check(/^[a-z0-9_-]+$/i.test(key),'交互标识请使用字母、数字、下划线或连字符');
  const target=a.objectId == null ? null : await get(id(a.objectId));
  const pos=target?.position||{x:number(a.x,-1000,1000,'X'),y:number(a.y??0,-10000,10000,'Y'),z:number(a.z,-1000,1000,'Z')};
  await wl().guardPlacement(pos.x,pos.z);
  return {key,pos,radius:number(a.radius??3,.5,30,'半径'),label:text(a.label,100,'提示'),
    payload:{message:text(a.message,400,'交互内容'),objectTag:a.objectTag?text(a.objectTag,50,'标签'):'',followModel:!!target}};
}
const executors={...groupOps,
  object_style:{
    async run(a){
      const objectId=id(a.objectId),patch=await stylePatch(a);
      const o=(await query('SELECT custom_config FROM world_objects WHERE id=$1 AND type=\'uploaded_model\' AND NOT coalesce(is_locked,false) FOR UPDATE',[objectId])).rows[0];
      check(o,'仅支持未锁定的上传模型');
      const prev=Object.fromEntries(Object.keys(patch).map(k=>[k,o.custom_config?.[k]??null]));
      await setConfig(objectId,patch);
      return {id:objectId,prev};
    },buildUndo:r=>r,async undo({undo:u}){await setConfig(u.id,u.prev)}
  },
  create_interaction:{
    async run(a,ctx){
      const p=await interaction(a);
      const r=await query(`INSERT INTO world_interactions(world_id,world_object_id,interaction_type,key,label,position,radius,payload,origin,enabled)
        VALUES($1,$2,'inspect',$3,$4,$5::jsonb,$6,$7::jsonb,'ai',true) RETURNING id`,
        [ctx.worldId,a.objectId||null,p.key,p.label,JSON.stringify(p.pos),p.radius,JSON.stringify(p.payload)]);
      return {id:r.rows[0].id};
    },buildUndo:r=>r,async undo({undo:u},ctx){
      const r=await query("DELETE FROM world_interactions WHERE id=$1 AND world_id=$2 AND origin='ai' RETURNING id",[u.id,ctx.worldId]);
      check(r.rows.length,'未找到交互点');
    }
  }
};
const previewers={
  async object_style(a,state){
    const o=await (state?.get||wl().getObject)(id(a.objectId));
    check(o.type==='uploaded_model'&&!o.is_locked,'请指定未锁定的上传模型');
    return {kind:'modify',before:o.name||o.id,after:'修改 '+Object.keys(await stylePatch(a)).join('、'),warnings:[]};
  },
  async create_interaction(a,state){
    const p=await interaction(a,state?.get);
    return {kind:'create',before:'新建调查点',after:p.label+' (inspect:'+p.key+') · '+p.payload.message,warnings:[],point:p.pos};
  }
};
for(const tool of Object.keys(groupOps)) previewers[tool]=async (a,state,seq)=>{
  const from=await members(a);
  const prior=new Map();
  if(state)for(const o of from){
    const d=await state.get(o.id);
    prior.set(o.id,d);
    Object.assign(o,{position_x:d.position.x,position_y:d.position.y,position_z:d.position.z,
      scale_x:d.scale.x,scale_y:d.scale.y,scale_z:d.scale.z,rotation_y:wl().radians(d.rotation.y)});
  }
  if(tool==='group_create') check(!from.some(o=>o.group_id),'请选择未分组的模型');
  if(tool!=='group_transform') text(a.name,80,'新组名');
  const objects=tool==='group_create'?from:moved(from,a);
  if(tool!=='group_create') await checkPositions(objects);
  if(state&&tool!=='group_create')for(const o of objects){
    const d=prior.get(o.id);
    state.set({...d,id:tool==='group_clone'?'copy-'+seq+'-'+o.id:o.id,step:seq,
      position:{x:o.position_x,y:o.position_y,z:o.position_z},rotation:{...d.rotation,y:wl().degrees(o.rotation_y)},
      scale:{x:o.scale_x,y:o.scale_y,z:o.scale_z}});
  }
  return {kind:tool==='group_clone'?'create':'modify',before:from.length+' 件模型',
    after:(tool==='group_create'?'编组 '+a.name:tool==='group_clone'?'复制为 '+a.name:'整体变换')+' · '+objects.length+' 件',
    objects,warnings:tool==='group_clone'&&!a.dx&&!a.dy&&!a.dz?['复制在原中心，可能与原组重叠']:[]};
};
module.exports={executors,previewers,attachGroup,dropEmptyGroup,soundFiles,members,check,number,text,COLUMNS,moved};


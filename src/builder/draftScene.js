'use strict';
const {query}=require('./draftDb');
const draft=require('./draftService');
const {COLUMNS,check,number}=require('./extendedDraftOps');
const {radians}=require('./writeLayer');
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const creates=['object_place','npc_spawn','portal_create','group_clone','create_interaction'];
function summary(d,ops){
  const status=d.status==='open' && new Date(d.expires_at)<new Date()?'expired':d.status;
  const counts={create:0,modify:0,del:0};
  for(const o of ops) counts[creates.includes(o.tool)?'create':o.tool==='object_delete'?'del':'modify']++;
  const label=ops.find(o=>o.label)?.label || d.summary?.label || '草稿 '+d.id.slice(0,8);
  return {id:d.id,status,op_count:ops.length,created_at:d.created_at,expires_at:d.expires_at,published_at:d.published_at,
    label:String(label).slice(0,90),summary:counts};
}
async function recent(worldId,limit){
  const {rows}=await query(`SELECT d.*,coalesce(ops.list,'[]'::jsonb) AS ops FROM
    (SELECT id,status,summary,created_at,expires_at,published_at FROM mcp_build_drafts WHERE world_id=$1 ORDER BY created_at DESC LIMIT $2) d
    LEFT JOIN LATERAL (SELECT jsonb_agg(jsonb_build_object('tool',tool,'label',coalesce(args->>'groupName',args->>'name',args->>'label')) ORDER BY seq) AS list
    FROM mcp_build_draft_ops WHERE draft_id=d.id) ops ON true ORDER BY d.created_at DESC`,[worldId,Math.min(100,Math.max(1,Number.parseInt(limit,10)||30))]);
  return rows.map(d=>summary(d,d.ops));
}
function visual(o,kind,seq){
  return {id:String(o.id),name:o.name||o.type,model_path:o.model_path||'',kind,seq,
    x:o.position_x,y:o.position_y,z:o.position_z,rx:o.rotation_x||0,ry:o.rotation_y||0,rz:o.rotation_z||0,
    sx:o.scale_x??1,sy:o.scale_y??1,sz:o.scale_z??1,collision:!!o.has_collision,visible:o.visible!==false};
}
function distance(p,a,b){
  const x=b.x-a.x,z=b.z-a.z,t=Math.max(0,Math.min(1,((p.x-a.x)*x+(p.z-a.z)*z)/(x*x+z*z||1)));
  return Math.hypot(a.x+t*x-p.x,a.z+t*z-p.z);
}
function inspectRoute(route,width,objects,partial){
  const obstacles=[],unknown=[];
  for(const item of objects){
    if(item.kind==='delete'||!item.collision)continue;
    const d=Math.min(...route.slice(1).map((p,i)=>distance(item,route[i],p)));
    if(item.radius==null)unknown.push(item.id);
    else if(d<width/2+item.radius)obstacles.push({id:item.id,name:item.name,clearance:+(d-item.radius).toFixed(2)});
  }
  return {width,obstacles,unknown,partial,method:'水平包围半径估算，仅检查开启碰撞的对象，未模拟地形、高度和实际行走'};
}
async function describe(draftId,worldId,opts={}){
  check(uuid.test(draftId),'草稿编号无效');
  const {draft:d,ops}=await draft.readOps(draftId,worldId);
  // A published object already occupies its position. Replaying the original plan here
  // would count the object itself as an obstacle and apply group transforms twice.
  const preview=d.status==='open'?await draft.previewOps(draftId,worldId):{draft:d,rows:ops.map(o=>({
    tool:o.tool,kind:creates.includes(o.tool)?'create':o.tool==='object_delete'?'delete':'modify',
    before:'',after:o.args.name||o.args.label||o.args.groupName||o.args.model_path||String(o.args.objectId||o.args.groupId||o.tool),
    warnings:[]
  }))};
  check(preview.rows.length===ops.length && preview.draft.status===d.status,'草稿已变化，请刷新','DRAFT_CHANGED');
  const info=summary(d,ops.map(o=>({tool:o.tool,label:o.args?.groupName||o.args?.name||o.args?.label})));
  const ids=new Set();
  for(const o of ops){
    if(o.tool.startsWith('object_') && o.args.objectId)ids.add(Number(o.args.objectId));
    if(d.status==='published' && o.tool==='object_place' && o.undo?.id)ids.add(Number(o.undo.id));
    if(d.status==='published' && o.tool.startsWith('group_'))for(const id of o.undo?.ids||[])ids.add(+id);
  }
  const records=ids.size?(await query('SELECT '+COLUMNS+' FROM world_objects WHERE id=ANY($1::int[])',[[...ids].filter(Number.isInteger)])).rows:[];
  const existing=new Map(records.map(r=>[String(r.id),r])),scene=new Map(),rows=[];
  for(const [i,op] of ops.entries()){
    const p=preview.rows[i], a=op.args, seq=op.seq;
    const {before,after,warnings,kind,tool}=p;
    rows.push({seq,tool,before,after,kind,warnings:warnings||[]});
    if(tool.startsWith('group_')){
      const source=d.status==='published'?(op.undo?.ids||[]).map(id=>existing.get(String(id))).filter(Boolean):p.objects||[];
      for(const raw of source){
        const v=visual(raw,kind,seq);
        if(tool==='group_clone'&&d.status!=='published') v.id='copy-'+seq+'-'+v.id;
        v.groupName=a.name;scene.set(v.id,v);
      }
    }else if(creates.includes(tool)){
      const real=d.status==='published'&&tool==='object_place'&&existing.get(String(op.undo?.id));
      const point=p.point || a;
      const v=real?visual(real,'create',seq):{id:'new-'+seq,name:a.name||a.label||tool,model_path:a.model_path||a.model_url||'',
        x:point.x,y:point.y??a.y??0,z:point.z,rx:0,ry:radians(a.rotation_y||0),rz:0,
        sx:a.scale_x??1,sy:a.scale_y??1,sz:a.scale_z??1,kind:'create',seq,collision:a.has_collision===true};
      if(![v.x,v.y,v.z].every(Number.isFinite))continue;
      v.groupName=a.groupName;scene.set(v.id,v);
    }else if(tool.startsWith('object_')&&existing.has(String(a.objectId))){
      const key=String(a.objectId);
      const v=scene.get(key)||visual(existing.get(key),kind,seq);
      v.seq=seq;v.kind=kind;
      if(d.status!=='published'){
        if(tool==='object_move') for(const k of ['x','y','z']) v[k]=p.point?.[k]??a[k]??v[k];
        if(tool==='object_rotate')v.ry=radians(a.rotation_y);
        if(tool==='object_scale')for(const k of ['x','y','z'])v['s'+k]=a.uniform??a['scale_'+k]??v['s'+k];
        if(tool==='object_update'&&a.has_collision!=null)v.collision=a.has_collision;
      }
      scene.set(key,v);
    }
  }
  let partial=false;
  const route=opts.route, width=number(opts.width??2,.2,40,'通路宽度');
  if(route!==undefined)check(Array.isArray(route)&&route.length>=2&&route.length<=40&&route.every(p=>p&&[p.x,p.z].every(v=>Number.isFinite(v)&&Math.abs(v)<=1000)),'请提供 2–40 个有效路径坐标');
  const points=[...scene.values(),...(route||[])];
  if(points.length){
    const xs=points.map(o=>o.x),zs=points.map(o=>o.z),pad=route?width/2+30:8;
    const near=(await query('SELECT '+COLUMNS+' FROM world_objects WHERE position_x BETWEEN $1 AND $2 AND position_z BETWEEN $3 AND $4 ORDER BY id LIMIT 401',
      [Math.min(...xs)-pad,Math.max(...xs)+pad,Math.min(...zs)-pad,Math.max(...zs)+pad])).rows;
    partial=near.length>400;
    for(const o of near.slice(0,400))if(!scene.has(String(o.id)))scene.set(String(o.id),visual(o,'context',null));
  }
  const objects=[...scene.values()];
  const paths=[...new Set(objects.map(o=>o.model_path).filter(Boolean))];
  const bounds=paths.length?(await query('SELECT path,unit_radius FROM model_bounds WHERE path=ANY($1::text[])',[paths])).rows:[];
  const radii=new Map(bounds.map(o=>[o.path,o.unit_radius]));
  for(const o of objects)o.radius=(radii.get(o.model_path)||0)*Math.max(Math.abs(o.sx),Math.abs(o.sz))||null;
  return {draft:info,rows,objects,summary:info.summary,partial,revision:[d.id,d.status,ops.length,ops.at(-1)?.id||0].join('/'),
    ...(route?{route:inspectRoute(route,width,objects,partial)}:{})};
}
module.exports={recent,describe,inspectRoute};


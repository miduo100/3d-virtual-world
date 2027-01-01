'use strict';
// Region and building changes use the existing World AI validator and execution journal.
// Unconfirmed requests only compile a plan. They never invoke the executor.
const F = require('../format');
const {query} = require('../../../builder/draftDb');
const {check,number} = require('../../../builder/extendedDraftOps');
const wl = require('../../../builder/writeLayer');
const executor = require('../../../worldai/runtime/executor');
const registry = require('../../../worldai/tools/verbRegistry');
const {validate} = require('../../../worldai/tools/validate');
const regions = require('../../../worldai/regions/regionService');
const compiler = require('../../../worldai/builder/specCompiler');
const building = require('../../../worldai/builder/buildingSpec');
const audit = require('../../../builder/auditService');
const realtime = require('../../../builder/realtimeBroadcast');
const managed = require('../../../builder/managedConstruction');
const str={type:'string'}, num={type:'number'};
const obj=(properties,required=[])=>({type:'object',properties,required,additionalProperties:false});
const def=(name,description,properties={},required=[],readOnlyHint=true)=>({
  name,description,inputSchema:obj(properties,required),annotations:{readOnlyHint}
});
const bounds={...obj({x:num,z:num,width:num,depth:num},['x','z','width','depth']),description:'x、z 为矩形最小坐标，宽深以米计'};
const regionId={type:'string',pattern:'^[a-z0-9_]{2,60}$',description:'area_list 返回的 regionKey'};
const confirm={type:'boolean',default:false,description:'默认只预检。true 提交世界大脑。人工管理区的建筑转后台委托，需发布权限，不进入搭建草稿'};
const spec={type:'object',required:['buildingType'],properties:{
  name:str,buildingType:str,footprint:obj({width:num,depth:num},['width','depth']),
  levels:{type:'array',maxItems:10,items:obj({floors:{type:'integer'},heightPerFloor:num},['floors','heightPerFloor'])},
  style:{type:'object',properties:{roofStyle:{enum:['flat','gable','pyramid','dome']},palette:{type:'object'}}},
  seed:{type:'integer'},openings:{type:'object'},budget:{type:'object'}
}};
const parts={type:'array',minItems:1,maxItems:100,items:obj({
  partKey:str,partRole:str,templateId:str,params:{type:'object'},assetPath:str,position:obj({x:num,y:num,z:num}),
  rotation:{type:'number',description:'局部 Y 轴角度，单位度'},
  repeat:obj({axis:{enum:['x','y','z']},count:{type:'integer',minimum:1,maximum:400},step:num},['axis','count','step'])
})};
const buildingArgs={regionId,x:num,z:num,confirm};
const base=['regionId','x','z'];
const DEFS=[
  def('building_catalog','查询建筑模板、可用参数、几何预算和示例。'),
  def('area_list','查询当前世界可见的已登记区域及其边界。指定 missionId 时查询建筑委托进度。',{missionId:str},[],true),
  def('area_plan','为矩形区域预留十字街道和四块建筑用地，统计已有对象及占路情况。只读。',{bounds,roadWidth:num,setback:num},['bounds']),
  def('create_area','预检管理区域。confirm=true 时直接登记，不创建建筑。',{regionKey:regionId,name:str,bounds,purpose:{...str,maxLength:40},notes:str,confirm},['regionKey','name','bounds'],false),
  ...['create_building','create_procedural_building'].map(name=>def(name,
    (name==='create_building'?'优先匹配资产，允许程序化回退。':'按规格编译程序化建筑。')+'默认预检，confirm=true 提交，人工管理区将生成建筑委托，待管理员审核后才会建成。',{...buildingArgs,spec},[...base,'spec'],false)),
  def('assemble_building','用本地资产或模板零件按局部坐标装配建筑，支持重复排列。默认预检，confirm=true 提交，人工管理区将生成建筑委托，待管理员审核后才会建成。',
    {...buildingArgs,name:str,parts},[...base,'parts'],false)
];
const example={buildingType:'house',footprint:{width:8,depth:6},levels:[{floors:2,heightPerFloor:3.2}],style:{roofStyle:'gable'}};
const handlers={};
handlers.building_catalog=async()=>{
  const templates=compiler.getTemplateSchema();
  return F.ok(Object.entries(templates).map(([id,v])=>id+' · '+v.name).join('\n')+'\n示例 '+JSON.stringify(example),
    {templates,example,limits:{maxComponents:400,maxTriangles:60000},partExample:{templateId:'tower',params:{height:6},repeat:{axis:'x',count:2,step:12}}});
};
handlers.area_list=async(a,ctx)=>{
  if(a.missionId){
    const result=await query("SELECT id,region_key,status,executed_stats FROM world_build_missions WHERE world_id=$1 AND origin='mcp_build' AND id=$2",[ctx.worldId,a.missionId]);
    check(result.rows[0],'未找到该建筑委托','MISSION_NOT_FOUND');
    return F.ok(JSON.stringify(result.rows[0]),{mission:result.rows[0]});
  }
  const items=(await regions.listRegions(ctx.worldId)).map(({region_key:regionKey,name,bounds,autonomy,status})=>({regionKey,name,bounds,autonomy,status}));
  return F.ok(items.map(r=>r.regionKey+' · '+r.name+' · '+JSON.stringify(r.bounds)).join('\n')||'还没有已登记区域',{items});
};
const inside=(b,x,z)=>x>=b.x&&z>=b.z&&x<=b.x+b.width&&z<=b.z+b.depth;
async function verifyBox(b) {
  const limit=wl.WORLD_HALF_EXTENT;
  check(b&&typeof b==='object','缺少边界');
  for(const k of ['x','z'])number(b[k],-limit,limit,k);
  for(const k of ['width','depth'])number(b[k],.1,limit*2,k);
  check(b.x+b.width<=limit&&b.z+b.depth<=limit,'区域超出世界范围','OUT_OF_BOUNDS');
  const raw=(await query("SELECT config_value FROM system_config WHERE config_key='world_spawn_point' LIMIT 1")).rows[0]?.config_value;
  const spawn=typeof raw==='string'?JSON.parse(raw):raw, pos=spawn?.position||spawn;
  if(pos&&Number.isFinite(+pos.x)&&Number.isFinite(+pos.z)){
    const clamp=(p,k,size)=>Math.max(b[k],Math.min(b[k]+b[size],p[k]));
    await wl.guardPlacement(clamp(pos,'x','width'),clamp(pos,'z','depth'));
  }
}
handlers.area_plan=async({bounds:b,roadWidth=6,setback=2})=>{
  await verifyBox(b);
  const {x,z,width,depth}=b, cx=x+width/2, cz=z+depth/2;
  number(roadWidth,1,100,'道路宽度');number(setback,0,100,'退距');
  const w=(width-roadWidth)/2-2*setback,d=(depth-roadWidth)/2-2*setback;
  check(w>=1&&d>=1,'用地空间不足，请增大区域或减小路宽和退距');
  const lots=[];
  for(const ix of [-1,1])for(const iz of [-1,1])lots.push({
    x:cx+ix*(width+roadWidth)/4,z:cz+iz*(depth+roadWidth)/4,width:w,depth:d,occupied:0
  });
  const roads=[{x,z:cz-roadWidth/2,width,depth:roadWidth},{x:cx-roadWidth/2,z,width:roadWidth,depth}];
  const {rows}=await query('SELECT position_x AS x,position_z AS z FROM world_objects WHERE position_x BETWEEN $1 AND $2 AND position_z BETWEEN $3 AND $4',[x,x+width,z,z+depth]);
  for(const lot of lots)lot.occupied=rows.filter(o=>Math.abs(o.x-lot.x)<=w/2&&Math.abs(o.z-lot.z)<=d/2).length;
  const blocked=rows.filter(o=>roads.some(r=>inside(r,o.x,o.z))).length;
  return F.ok('4 块用地 · 区域已有 '+rows.length+' 件 · 道路范围 '+blocked+' 件。仅按对象中心估算。\n'+lots.map(l=>JSON.stringify(l)).join('\n'),
    {bounds:b,roads,lots,blocked,total:rows.length,method:'用地坐标取中心，道路坐标取最小值。仅统计对象中心，不模拟物理碰撞。'});
};
function ensure(result) {
  if(!result.ok)throw Object.assign(new Error((result.errors||[]).map(e=>e.path+' '+e.message).join('，')||result.reason||result.hint||'预检失败'),{code:result.code||'INVALID_ARGUMENT'});
  return result;
}
async function validateParts(p){
  const templates=compiler.getTemplateSchema(),seen=new Set(),points=[];
  let total=0;
  for(const [index,part] of p.parts.entries()){
    check(part&&!!part.templateId!==!!part.assetPath,'部件应指定一个模板或本地模型路径');
    check(part.rotationY===undefined,'部件使用 rotation（度）');
    if(part.rotation!=null){part.rotationY=wl.radians(number(part.rotation,-3600,3600,'部件角度'));delete part.rotation;}
    if(part.templateId){
      check(Object.hasOwn(templates,part.templateId),'找不到模板 '+part.templateId);
      for(const [k,v] of Object.entries(part.params||{})){
        check(Object.hasOwn(templates[part.templateId].params,k),'模板不支持参数 '+k);
        number(v,0,/color/i.test(k)?0xffffff:200,k);
      }
      const result=ensure(compiler.compile({parts:[{templateId:part.templateId,params:part.params}]}));
      total+=result.components.length*(part.repeat?.count??1);
      check(total<=400,'模板展开超过 400 个几何组件');
    }else{
      check(/^\/(uploads|models)\/[^?#]+\.(glb|gltf)$/i.test(part.assetPath)&&!part.assetPath.includes('..'),'需要本地模型路径');
      check((await query('SELECT 1 FROM uploaded_models WHERE path=$1 LIMIT 1',[part.assetPath])).rows.length,'模型未入库');
    }
    if(part.repeat){
      const {count,step,axis}=part.repeat;
      check(Number.isInteger(count)&&count>=1&&count<=400&&['x','y','z'].includes(axis)&&step!==0,'无效重复配置');
      number(step,-500,500,'步长');
    }
    for(const k of ['x','y','z'])number(part.position?.[k]??0,-1000,1000,'部件坐标');
    const parts=compiler.expandRepeat({...part,partKey:part.partKey||'part_'+(index+1)});
    for(const entry of parts){
      check(typeof entry.partKey==='string'&&entry.partKey.trim().length>0&&entry.partKey.length<=60,'展开后的部件标识应为 1 至 60 字符');
      check(!seen.has(entry.partKey),'部件标识重复 '+entry.partKey);
      seen.add(entry.partKey);
      const {x=0,y=0,z=0}=entry.position||{};
      number(y,-1000,1000,'部件高度');
      points.push({x:p.x+x,z:p.z+z});
    }
  }
  return {parts:points.length,components:total,points};
}
for(const {name,inputSchema:schema,annotations} of DEFS)if(!annotations.readOnlyHint)handlers[name]=async(a,ctx)=>{
  executor.ensureLoaded();
  const def=registry.get(name);
  for(const key of schema.required)check(a[key]!=null,'缺少参数 '+key);
  for(const key of Object.keys(a))check(Object.hasOwn(schema.properties,key),'未支持参数 '+key);
  const {confirm=false,...p}=JSON.parse(JSON.stringify(a));
  check(typeof confirm==='boolean','confirm 必须为布尔值');
  const area=name==='create_area', key=area?p.regionKey:p.regionId;
  check(typeof key==='string'&&new RegExp(regionId.pattern).test(key),'区域标识限 2–60 位小写字母、数字、下划线');
  if(area){p.autonomy='managed';check(!p.purpose||p.purpose.length<=40,'用途最多 40 字');}
  ensure(validate(def,p));
  if(p.parts)check(Array.isArray(p.parts)&&p.parts.length>0&&p.parts.length<=100,'部件列表需 1–100 项');
  if(p.spec){
    check(!p.spec.parts&&['auto','procedural_only',undefined].includes(p.spec.assembly),'多部件请用 assemble_building，建筑生成仅支持 auto 或 procedural_only');
    check((p.spec.levels?.length||0)<=10,'层组过多');
    for(const k of ['entrances','windowsPerFloor'])if(p.spec.openings?.[k]!=null)number(p.spec.openings[k],0,64,k);
    if(name==='create_procedural_building')p.spec.assembly='procedural_only';
  }
  if(def.preValidate)ensure(await def.preValidate(p));
  const region=await regions.getRegion(ctx.worldId,key);
  let detail={},warnings=[];
  if(area){
    check(!region,'区域标识已被使用','REGION_EXISTS');
    await verifyBox(p.bounds);
    detail={bounds:p.bounds,autonomy:p.autonomy};
  }else{
    await wl.guardPlacement(p.x,p.z);
    if(!region)warnings.push('该区域尚未登记，执行前先 create_area');
    if(region)check(region.status!=='sealed','该区域已封存');
    if(p.parts){
      detail=await validateParts(p);
      for(const point of detail.points){
        await wl.guardPlacement(point.x,point.z);
        if(region)check(inside(region.bounds,point.x,point.z),'部件落点超出区域边界');
      }
    }else{
      const s=ensure(building.validate(p.spec)).spec;
      const {width,depth}=s.footprint;
      const x=p.x-width/2,z=p.z-depth/2;
      await verifyBox({x,z,width,depth});
      if(region)check(inside(region.bounds,x,z)&&inside(region.bounds,x+width,z+depth),'建筑足迹超出区域边界');
      detail={footprint:s.footprint,procedural:ensure(compiler.compile(s)).meta};
    }
    if(confirm)check(region,'区域尚未登记','REGION_NOT_FOUND');
    detail.site=await managed.inspectSite(ctx.worldId,region,p,detail);
    if(detail.site.conflicts.length){
      warnings.push('与现有对象足迹重叠，请调整位置后再提交 '+detail.site.conflicts.join(', '));
      check(!confirm,warnings.at(-1),'SITE_OCCUPIED');
    }
    if(detail.site.requiresReview&&!ctx.approvedMission){
      warnings.push('此区域需要管理员审核建筑委托');
      if(confirm){
        const missionId=await managed.submit(ctx,name,a,detail);
        return F.ok('已提交建筑委托 '+missionId+'，请到后台 MCP 管理中心 → 建筑委托确认。尚未放入世界。',{status:'pending',missionId});
      }
    }
  }
  if(!confirm)return F.ok('已完成预检，尚未写入。'+warnings.join('。')+'\n'+JSON.stringify(detail),
    {tool:name,preview:true,regionKey:key,detail,warnings});
  const result=await executor.execute(name,p,{worldId:ctx.worldId,actor:'builder:'+ctx.prefix,regionKey:key,missionId:ctx.approvedMission||null,reason:'mcp-build'});
  try{await audit.record({worldId:ctx.worldId,tokenId:ctx.tokenId,tokenPrefix:ctx.prefix,tool:name,action:name==='create_procedural_building'?'create_building':name,summary:{code:result.code,result:result.result}});}
  catch(e){warnings.push('审计补记失败，请核对世界大脑执行记录');}
  if(result.code==='AWAITING_APPROVAL')return F.ok('已送审，尚未执行。'+result.approvalId,{status:'pending',approvalId:result.approvalId});
  if(!result.ok)return F.err(result.code||'BUILD_FAILED',result.reason||result.hint||'执行未成功');
  if(result.result?.entityId){
    try{
      const ids=(await query('SELECT id FROM world_objects WHERE entity_id=$1',[result.result.entityId])).rows.map(r=>r.id);
      if(ids.length)await realtime.worldObjectsChanged({action:'publish',ids,objectIds:ids,tools:[name],worldId:ctx.worldId,tokenPrefix:ctx.prefix});
    }catch(e){warnings.push('建筑已创建，实时通知失败，请刷新查看');}
  }
  return F.ok('已执行 '+name+' · '+JSON.stringify(result.result)+' '+warnings.join('。'),{...result,warnings});
};
module.exports={DEFS,handlers};


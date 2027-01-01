'use strict';
// A managed build uses a real mission. Its plan is deterministic and needs no LLM.
// Only the admin controller may claim a submitted plan. MCP cannot supply its own missionId.
const {query}=require('./draftDb');
const {check}=require('./extendedDraftOps');
const audit=require('./auditService');
const service=require('../worldai/missions/missionService');
const guard=require('../worldai/regions/boundsGuard');
const regions=require('../worldai/regions/regionService');
const budget=require('../worldai/runtime/budget');
const allowed=new Set(['create_building','create_procedural_building','assemble_building']);
const SOURCE='mcp_build';
async function inspectSite(worldId,region,p,detail){
  const cfg=(await query('SELECT autonomy,budget FROM world_ai_configs WHERE world_id=$1',[worldId])).rows[0];
  const limits=budget.pick(cfg?.budget);
  const effective=regions.effectiveAutonomy(cfg?.autonomy||'managed',region?.autonomy||'managed');
  const points=detail.points||[{x:p.x,z:p.z}];
  check(points.length<=limits.newObjectsPerRun,'部件数超出世界单次创建预算 '+limits.newObjectsPerRun,'BUDGET_EXCEEDED');
  const raw=(await query("SELECT config_value FROM system_config WHERE config_key='world_spawn_point' LIMIT 1")).rows[0]?.config_value;
  const config=typeof raw==='string'?JSON.parse(raw):raw;
  const spawn=config?.position||config||{x:0,z:0};
  const rows=region?await guard.loadObstacles(region.bounds,{pad:15}):[];
  const boxes=rows.map(o=>({id:o.id,box:guard.aabbOf(o)}));
  const hits=new Set();
  const size=detail.footprint?{w:detail.footprint.width,d:detail.footprint.depth}:guard.DEFAULT_FOOTPRINT;
  for(const {x,z} of points){
    const box=guard.aabbOf({position_x:x,position_z:z},size);
    const dx=Math.max(0,Math.abs(x-Number(spawn.x||0))-size.w/2);
    const dz=Math.max(0,Math.abs(z-Number(spawn.z||0))-size.d/2);
    check(Math.hypot(dx,dz)>=limits.protectedSpawnRadius,'建筑侵入出生保护区','SPAWN_PROTECTED');
    if(region)check(guard.contains(region.bounds,box.minX,box.minZ)&&guard.contains(region.bounds,box.maxX,box.maxZ),'建筑或零件足迹超出区域');
    for(const item of boxes)if(guard.overlaps(box,item.box))hits.add(item.id);
  }
  return {effective,requiresReview:effective==='managed',conflicts:[...hits].slice(0,20)};
}
async function submit(ctx,tool,args,detail){
  check(allowed.has(tool),'建筑工具无效');
  const title=String(args.name||args.spec?.name||args.spec?.buildingType||'零件装配').slice(0,100);
  const plan={tool,args,detail};
  const by=String('builder:'+ctx.prefix).slice(0,64);
  const old=await query("SELECT id FROM world_build_missions WHERE world_id=$1 AND origin=$2 AND created_by=$3 AND status='draft' AND plan=$4::jsonb LIMIT 1",
    [ctx.worldId,SOURCE,by,JSON.stringify(plan)]);
  if(old.rows[0])return old.rows[0].id;
  const created=await query(`INSERT INTO world_build_missions
    (world_id,region_key,title,prompt,constraints,autonomy_snapshot,status,plan,provider_resolution,origin,created_by)
    VALUES ($1,$2,$3,$4,'{"placement_policy":"avoid"}','managed','draft',$5::jsonb,'{"source":"mcp_fixed_plan"}',$6,$7)
    RETURNING id`,[ctx.worldId,args.regionId,title,'MCP 建筑方案 '+tool+' @ '+args.x+', '+args.z,JSON.stringify(plan),SOURCE,by]);
  const id=created.rows[0].id;
  await audit.record({worldId:ctx.worldId,tokenId:ctx.tokenId,tokenPrefix:ctx.prefix,tool,action:'submit',summary:{missionId:id}});
  return id;
}
async function recent(worldId){
  return (await query(`SELECT id,title,region_key,status,created_at,plan,executed_stats FROM world_build_missions
    WHERE world_id=$1 AND origin=$2 ORDER BY (status='draft') DESC,created_at DESC LIMIT 50`,[worldId,SOURCE])).rows;
}
async function decide({worldId,adminId,id,action,body}){
  check(body?.confirm===true&&allowed.has(body.plan?.tool)&&['approve','cancel'].includes(action),'请审核建筑委托后确认');
  const cancel=action==='cancel';
  const r=await query(`UPDATE world_build_missions SET status=$1::varchar,
    started_at=CASE WHEN $1::varchar='running' THEN NOW() ELSE started_at END,
    finished_at=CASE WHEN $1::varchar='cancelled' THEN NOW() ELSE NULL END
    WHERE world_id=$2 AND id=$3 AND origin=$4 AND status='draft' AND plan=$5::jsonb RETURNING plan,region_key`,
    [cancel?'cancelled':'running',worldId,id,SOURCE,JSON.stringify(body.plan)]);
  check(r.rows.length,'该委托已变更或已处理','DRAFT_CHANGED');
  const prefix='admin:'+String(adminId||'local').slice(0,30);
  await audit.record({worldId,tokenPrefix:prefix,tool:body.plan.tool,action,summary:{missionId:id}});
  if(cancel)return {message:'已取消建筑委托'};
  const {plan,region_key}=r.rows[0];
  let response;
  try{
    check(plan.args.regionId===region_key,'委托区域不匹配');
    const handler=require('../routes/mcpBuild/tools/planning').handlers[plan.tool];
    response=await handler({...plan.args,confirm:true},{worldId,prefix,approvedMission:id});
    check(!response.isError,response.content[0].text,'BUILD_FAILED');
  }catch(e){
    await service.setStatus(id,'failed',{stats:{error:String(e.message).slice(0,400)}});
    throw e;
  }
  const result=response.structuredContent;
  await service.setStatus(id,'completed',{stats:{...result.result,approvalId:result.approvalId,executionId:result.executionId}});
  return {message:response.content[0].text,...result};
}
module.exports={inspectSite,submit,recent,decide};


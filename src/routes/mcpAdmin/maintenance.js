'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const scripts=require('../adminMaintenanceScripts');
const {modelPathPlan,orphanObjectPlan,applyPlan}=require('../adminMaintenancePreview');
const {schema}=require('./shared');

const noop=async()=>{};
const tasks=scripts.SCRIPTS_LIST.map(({id,label,category})=>({id,label,category}));
const choices=tasks.map(t=>t.id);
const repair='refresh_geometry_buildings';
const plans={cleanup_invalid_model_path:modelPathPlan,cleanup_orphan_objects:orphanObjectPlan};
const fileScans={
  cleanup_orphan_uploads:scripts.cleanupOrphanUploads,
  cleanup_orphan_char_models:scripts.cleanupOrphanCharModels,
  cleanup_orphan_char_anims:scripts.cleanupOrphanCharAnims
};
const running=new Set();
const base=path.resolve(__dirname,'../../../public');
async function candidates(task,ctx) {
  if (running.size) ctx.reject('正在检查文件，请稍后再试');
  running.add(task);
  try {
    const result=await fileScans[task](noop,noop,true);
    const files=[];
    let bytes=0;
    for (const entry of result.orphans) {
      const rel=entry.rel||entry;
      const absolute=path.resolve(base,rel);
      if (!absolute.startsWith(base+path.sep+'uploads'+path.sep)) continue;
      const info=await fs.lstat(absolute).catch(()=>null);
      if (!info?.isFile()) continue;
      bytes+=info.size;
      if (files.length<20) files.push({file:path.basename(rel),bytes:info.size});
    }
    return {task,mode:'scan',bytes,examples:files,
      note:'仅列出旧维护扫描器未识别引用的候选文件，并非可安全删除的清单。未执行删除，字节合计不等于实际释放量。'};
  } finally { running.delete(task); }
}
async function inspect({task},ctx) {
  if (task===repair) {
    return {task,...await scripts.refreshGeometryBuildings(noop,noop,ctx.query,true)};
  }
  if (plans[task]) {
    const plan=await plans[task](ctx.client);
    const sample=rows=>rows.slice(0,12).map(({id,name,field})=>({id,name:name?.slice(0,80),field}));
    if (ctx.confirming) ctx.maintenancePlan=plan;
    return {task,clear:plan.clear.length,remove:plan.remove.length,
      examples:{clear:sample(plan.clear),remove:sample(plan.remove)},fingerprint:createHash('sha256').update(JSON.stringify(plan)).digest('hex'),
      impact:'实际清理将写入数据库，清空失效字段或删除孤立对象。不会删除磁盘文件。'};
  }
  if (fileScans[task]) return candidates(task,ctx);
  if (task==='verify_db_schema') return {task,...await scripts.verifyDbSchema(noop,noop)};
  const {brokenCount,totalChecked,broken}=await scripts.checkBrokenReferences(noop,noop);
  return {task,brokenCount,totalChecked,examples:broken.slice(0,30).map(({table,id,type})=>({table,id,type})),
    note:'本地文件存在性检查，外部地址和虚拟资源需另行核实。'};
}
module.exports=[
  {name:'admin_maintenance',scope:'maintenance',description:'列出全部维护任务及近期执行日志。指定 task 执行只读诊断或预览清理，不修改业务数据和文件。',
    inputSchema:schema({task:{type:'string',enum:choices}}),
    async run(args,ctx) {
      if (args.task) return inspect(args,ctx);
      const logs=await ctx.query(`SELECT script_id,status,affected_rows,started_at,finished_at FROM maintenance_logs
        ORDER BY started_at DESC LIMIT 25`);
      return {tasks,logs:logs.rows};
    }
  },
  {name:'admin_maintenance_apply',scope:'maintenance',write:true,
    description:'预览补齐基础几何体、清理无效模型路径或孤立对象。只处理数据库，清理会移除字段或记录，须逐次确认。',
    inputSchema:schema({task:{type:'string',enum:[repair,...Object.keys(plans)]}},['task']),
    async preview(args,ctx) {
      const plan=await inspect(args,ctx);
      if (!plan.clear && !plan.remove && !plan.createSystemPlot && !plan.missing?.length) ctx.reject('检查已通过，没有待处理项');
      return plan;
    },
    async run({task},ctx) {
      const info=tasks.find(t=>t.id===task);
      const plan=ctx.maintenancePlan;
      let result,affected;
      if (task===repair) {
        const {added,skipped}=await scripts.refreshGeometryBuildings(noop,noop,ctx.query);
        const check=await inspect({task},ctx);
        if (check.createSystemPlot || check.missing.length) ctx.reject('几何体复查失败');
        result={task,added,skipped}; affected=added;
      } else {
        await applyPlan(ctx.client,plan);
        const after=await plans[task](ctx.client);
        if (after.clear.length || after.remove.length) ctx.reject('清理后复查未通过，请重新扫描');
        result={task,cleared:plan.clear.length,removed:plan.remove.length};
        affected=result.cleared+result.removed;
      }
      await ctx.query(`INSERT INTO maintenance_logs
        (script_id,script_label,category,status,result_summary,result_detail,affected_rows,executed_by,finished_at)
        VALUES($1,$2,$3,'success',$4,$5,$6,$7,now())`,
        [task,info.label,info.category,'MCP · '+info.label,JSON.stringify(plan||result),affected,String(ctx.adminId)]);
      return result;
    }
  }
];

'use strict';
// Mounted behind the existing admin authentication on /api/admin/builder-tokens.
const router=require('express').Router();
const {getWorldId}=require('../../worldai/config');
const draft=require('../../builder/draftService');
const scene=require('../../builder/draftScene');
const {worldInfo}=require('../../builder/writeLayer');
const {isLocalMode}=require('../../builder/envGuard');
const {REQUIRED_SCOPE,needsPublish}=require('../mcpBuild/auth');
const handle=fn=>async(req,res)=>{
  res.set('Cache-Control','no-store');
  try{res.json({ok:true,...await fn(req)});}
  catch(e){
    const code=String(e.code||'');
    const known=/^[A-Z_]{4,}$/.test(code);
    res.status(code==='DRAFT_CHANGED'||code==='DRAFT_CLOSED'?409:known?400:500)
      .json({ok:false,code:known?code:'STUDIO_FAILED',error:known?e.message:'读取搭建数据失败，请检查服务日志'});
    if(!known)console.error('[builderStudio]',e.message);
  }
};
router.get('/status',handle(async req=>{
  const mcp=require('../mcpBuild');
  const tools=mcp.toolDefinitions.map(t=>{
    const scope=REQUIRED_SCOPE[t.name];
    return {name:t.name,description:t.description,scope:needsPublish(t.name)?[scope,'world:publish']:scope,readOnly:!!t.annotations?.readOnlyHint};
  });
  const schemaReady=tools.every(t=>t.scope)&&['create_task','modify_task','cancel_task','create_event','create_game','modify_event','modify_game','cancel_event','create_reward','create_shop','create_item'].every(name=>
    mcp.toolDefinitions.find(t=>t.name===name)?.inputSchema.required?.length>0);
  return {mode:isLocalMode()?'local':'server',port:req.socket.localPort,enabled:await mcp.buildEnabled(),worldName:(await worldInfo()).name,tools,schemaReady};
}));
router.get('/drafts',handle(async req=>({drafts:await scene.recent(await getWorldId(),req.query.limit)})));
router.get('/drafts/:id',handle(async req=>scene.describe(req.params.id,await getWorldId())));
for(const action of ['publish','rollback']) router.post('/drafts/:id/'+action,handle(async req=>{
  const worldId=await getWorldId(),draftId=req.params.id;
  const detail=await scene.describe(draftId,worldId);
  if(req.body?.confirm!==true||req.body.revision!==detail.revision)
    throw Object.assign(new Error('草稿已变化，请刷新并重新确认'),{code:'DRAFT_CHANGED'});
  if(action==='publish'&&detail.rows.some(r=>r.kind==='unknown'))
    throw Object.assign(new Error('草稿存在预览失败的步骤，请重新检查'),{code:'DRAFT_INVALID'});
  const result=await draft[action]({worldId,draftId,expectedCount:detail.rows.length,tokenId:null,tokenPrefix:'admin:'+String(req.adminUser?.id||'').slice(0,32)});
  return {message:result.warning||(action==='publish'?'已发布 '+result.published+' 步':'已撤回草稿'),rev:result.rev,ids:result.ids};
}));
const managed=require('../../builder/managedConstruction');
router.get('/missions',handle(async()=>({missions:await managed.recent(await getWorldId())})));
for(const action of ['approve','cancel'])router.post('/missions/:id/'+action,handle(async req=>managed.decide({
  worldId:await getWorldId(),adminId:req.adminUser?.id||req.adminUser?.username,
  id:req.params.id,action,body:req.body
})));
module.exports=router;


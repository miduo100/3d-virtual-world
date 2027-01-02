'use strict';

const {randomUUID,randomBytes}=require('node:crypto');
const express=require('express');
const {pool}=require('../../database/db');
const {scopes,audit,guard,object,hmac,identity,fault,transaction,reject,validate,uuid,schema,
  petDirectScope,canReviewPetsDirectly,moduleScopes}=require('./shared');
const {available}=require('./approvals');
const {buildHandoff}=require('./handoff');
const areaService=require('../../agent/agentAreaService');
const translations=require('./translations');

const catalog=t=>({name:t.name,description:t.description,scope:t.scope||'common',write:!!(t.write||t.chatOnly),building:!!t.building});
function endpointFor(req) {
  // guard has already checked that a browser Origin matches this site's Host.
  let url;
  try { url=new URL(req.get('origin') || req.protocol+'://'+req.get('host')); }
  catch { reject('无法识别本站地址'); }
  if (url.username || url.password || !['https:','http:'].includes(url.protocol)) reject('无法识别本站地址');
  return url.origin+'/mcp/admin';
}

const issuance=schema({
  name:{type:'string',minLength:1,maxLength:80},
  scopes:{type:'array',minItems:1,maxItems:scopes.length,uniqueItems:true,items:{type:'string',enum:scopes.map(s=>s.id)}},
  allowWrite:{type:'boolean'},allowPetReviewDirect:{type:'boolean'},expiresInDays:{type:'integer',minimum:1,maximum:365}
},['name','scopes','allowWrite','expiresInDays']);

function center(tools) {
  const router=express.Router();
  router.use(guard);
  function api(handler) {
    return async(req,res)=>{
      try {
        const auth={...identity(),adminId:req.adminUser.id,ip:req.ip};
        const output=await handler(req,auth);
        res.json(output);
      } catch(e) {
        const issue=fault(e);
        res.status(issue.status).json({error:issue.message,code:issue.code});
      }
    };
  }
  router.get('/',api(async(req,{site,adminId,worldId,worldName,port})=>{
    const owner=[site,adminId];
    const [state,tokens,logs]=await Promise.all([
      pool.query('SELECT enabled FROM mcp_admin_settings WHERE site=$1',[site]),
      pool.query(`SELECT id,name,prefix,mode,scopes,(allow_write AND mode='chat') AS "allowWrite",created_at AS "createdAt",expires_at AS "expiresAt",
        pair_until AS "pairUntil",(pair_until IS NOT NULL) AS "pairPending",last_seen_at AS "lastSeenAt",revoked_at AS "revokedAt" FROM mcp_admin_tokens
        WHERE site=$1 AND admin_id=$2 ORDER BY (revoked_at IS NULL AND least(expires_at,pair_until)>now()) DESC,created_at DESC LIMIT 150`,owner),
      pool.query(`SELECT l.created_at AS "createdAt",t.name AS "tokenName",l.action,l.status,l.approval_id AS "approvalId"
        FROM mcp_admin_log l LEFT JOIN mcp_admin_tokens t ON l.token_id=t.id
        WHERE l.site=$1 AND l.admin_id=$2 ORDER BY l.id DESC LIMIT 80`,owner)
    ]);
    return {enabled:!!state.rows[0]?.enabled,worldId,worldName,port,endpoint:'/mcp/admin',scopes,
      tools:Array.from(tools.values(),catalog),tokens:tokens.rows.map(t=>({...t,
        scopes:moduleScopes(t.scopes),allowPetReviewDirect:canReviewPetsDirectly(t)})),logs:logs.rows};
  }));
  router.get('/translation-coverage',api(async(req,auth)=>transaction(db=>
    translations.scan({summaryOnly:true},{...auth,query:db.query.bind(db),scopes:['federation','library','economy']}),true)));
  router.get('/areas',api(async()=>({...await areaService.readAreas(),maxAreas:areaService.MAX_AREAS})));
  router.post('/areas',api(async({body},auth)=>{
    const areas=areaService.normalizeAreas(body?.areas);
    if (!areas || typeof body.revision!=='string' || !/^\d{1,10}$/.test(body.revision))
      reject('请检查区域名称、介绍、坐标和半径');
    await transaction(async db=>{
      if (!await areaService.writeAreas(db,areas,body.revision))
        reject('区域介绍已被修改，请刷新后重试','CONFLICT',409);
      await audit(db,auth,'agent_area_descriptions','executed');
    });
    areaService.invalidate();
    return {success:true};
  }));
  router.post('/settings',api(async({body},auth)=>{
    validate(schema({enabled:{type:'boolean'}},['enabled']),body);
    return transaction(async db=>{
      await db.query('INSERT INTO mcp_admin_settings(site,enabled) VALUES($1,$2) ON CONFLICT(site) DO UPDATE SET enabled=EXCLUDED.enabled',[auth.site,body.enabled]);
      await audit(db,auth,'settings',body.enabled?'enabled':'disabled');
      return {enabled:body.enabled};
    });
  }));
  async function issue(req,auth,quick) {
    if (!object(req.body)) reject('请提供有效的授权参数');
    const input=quick ? {name:'我的 AI',scopes:scopes.map(s=>s.id),allowWrite:true,expiresInDays:30,...req.body} : req.body;
    validate(issuance,input);
    const {name,scopes:granted,allowWrite,expiresInDays,allowPetReviewDirect=false}=input;
    if (allowPetReviewDirect && (!allowWrite || !granted.includes('library')))
      reject('直接审核宠物需要「资产、声音与角色」模块的修改权限');
    const tokenScopes=allowPetReviewDirect ? [...granted,petDirectScope] : granted;
    if (!name.trim() || /[<>\x00-\x1f]/.test(name)) reject('请填写有效的客户端名称');
    return transaction(async db=>{
      if (quick) {
        const changed=await db.query('INSERT INTO mcp_admin_settings(site,enabled) VALUES($1,true) ON CONFLICT(site) DO UPDATE SET enabled=true WHERE NOT mcp_admin_settings.enabled',[auth.site]);
        if (changed.rowCount) await audit(db,auth,'settings','enabled');
      } else {
        const state=await db.query('SELECT enabled FROM mcp_admin_settings WHERE site=$1 FOR UPDATE',[auth.site]);
        if (!state.rows[0]?.enabled) reject('请先开启管理 MCP','DISABLED',409);
      }
      const count=await db.query('SELECT count(*) FROM mcp_admin_tokens WHERE site=$1 AND admin_id=$2 AND revoked_at IS NULL AND least(expires_at,pair_until)>now()',[auth.site,auth.adminId]);
      if (Number(count.rows[0].count)>=100) reject('已有 100 个有效授权，请先撤销闲置授权');
      const secret=randomBytes(32).toString('hex'),tokenId=randomUUID();
      const token=quick?'pair:'+secret:'adm_'+secret;
      const {rows:[times]}=await db.query(`INSERT INTO mcp_admin_tokens
        (id,site,admin_id,name,prefix,token_hash,scopes,allow_write,expires_at,mode,pair_until)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now()+make_interval(days=>$9),'chat',
          CASE WHEN $10 THEN now()+interval '10 minutes' END)
        RETURNING expires_at AS "expiresAt",pair_until AS "pairUntil"`,
      [tokenId,auth.site,auth.adminId,name.trim(),quick?'ai_'+tokenId.slice(0,8):token.slice(0,12),hmac(token),tokenScopes,allowWrite,expiresInDays,quick]);
      await audit(db,{...auth,tokenId},'token',quick?'pairing':'created');
      if (!quick) return {token,id:tokenId};
      const endpoint=endpointFor(req);
      const ctx={mode:'chat',scopes:granted,allowWrite};
      const text=buildHandoff({endpoint:endpoint+'?pair='+secret,worldId:auth.worldId,worldName:auth.worldName,
        ...times,scopes:granted,allowWrite,allowPetReviewDirect,tools:[...tools.values()].filter(t=>available(t,ctx)).map(catalog)});
      return {text,id:tokenId,endpoint,...times};
    });
  }
  router.post('/connect',api((req,auth)=>issue(req,auth,true)));
  router.post('/tokens',api((req,auth)=>issue(req,auth,false)));
  router.post('/tokens/:id/revoke',api(async({params:{id}},auth)=>{
    validate(uuid,id);
    return transaction(async db=>{
      const revoked=await db.query(`UPDATE mcp_admin_tokens SET revoked_at=now() WHERE id=$1 AND site=$2 AND admin_id=$3 AND revoked_at IS NULL`,[id,auth.site,auth.adminId]);
      if (!revoked.rowCount) reject('授权不存在或已撤销','NOT_FOUND',404);
      await db.query("UPDATE mcp_admin_approvals SET status='expired' WHERE token_id=$1 AND status='pending'",[id]);
      await audit(db,{...auth,tokenId:id},'token','revoked');
      return {success:true};
    });
  }));
  return router;
}
module.exports=center;

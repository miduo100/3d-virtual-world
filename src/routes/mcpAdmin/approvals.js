'use strict';

const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { transaction, reject, validate, schema, uuid, audit, fault, hmac } = require('./shared');
const { describe } = require('./changeSummary');

const requestId = {type:'string', pattern:'^[A-Za-z0-9_.:-]{1,96}$',
  description:'可选的幂等编号。重试同一次操作时复用，其他操作请更换编号。'};
const previewOnly = {type:'boolean', description:'true 表示只查看预览，不创建对话确认单。'};
const statusFields = `id,tool,preview,result,
  CASE WHEN status='pending' AND expires_at<=clock_timestamp() THEN 'expired' ELSE status END AS status,
  expires_at AS "expiresAt",created_at AS "createdAt"`;

function publicTool(tool) {
  if (tool.building) return tool.definition;
  const {name,description,inputSchema,write,chatOnly} = tool;
  return {
    name,
    description: write ? description + ' 默认生成待确认预览。展示全部改动和风险后，必须停下等待用户明确回复，禁止自行确认。' : description,
    inputSchema: write ? {...inputSchema,properties:{...inputSchema.properties,requestId,previewOnly}} : inputSchema,
    annotations:{readOnlyHint:!(write || chatOnly),destructiveHint:!!chatOnly,openWorldHint:false}
  };
}
function available(t,ctx) {
  if (t.building) {
    return ctx.mode==='chat' && ctx.scopes.includes('build') && (ctx.allowWrite===true || t.safeRead);
  }
  if (t.chatOnly && !ctx.scopes.some(s=>s!=='build')) return false;
  return (!t.scope || ctx.scopes.includes(t.scope)) &&
    (!(t.write || t.chatOnly) || (ctx.mode==='chat' && ctx.allowWrite===true));
}
function context(client,auth,confirming=false) {
  return {...auth,client,query:client.query.bind(client),reject,confirming};
}
function clean(result,limit=98304) {
  const json=JSON.stringify(result);
  if (!json || Buffer.byteLength(json)>limit) reject('结果过大，请缩小范围或分页','RESULT_TOO_LARGE');
  return JSON.parse(json);
}

// 确认码用于避免混淆多个方案，不能证明客户端收到了真人回复。
function codeFor(auth,ticket) {
  return hmac(JSON.stringify(['mcp-chat-v1',auth.site,auth.tokenId,ticket.id,ticket.tool])).slice(0,8).toUpperCase();
}
function present(ticket,auth) {
  if (ticket.status!=='pending' || !available(confirmTool,auth)) return ticket;
  const confirmationCode=codeFor(auth,ticket);
  return {...ticket,...describe(ticket.tool,ticket.preview),confirmationCode,
    next:'尚未执行。请展示目标、全部变更、风险和截止时间，停下等待用户在下一条消息中明确确认或取消。严禁自行确认。仅在收到对应答复后使用本单 id 和 confirmationCode 调用 admin_confirm_change，不向用户展示或索取确认码。'};
}

async function existing(db,auth,request,name,args) {
  // 自动编号包含 '/'，无法与客户端可选编号碰撞。无编号时只复用仍可确认的方案。
  const filter=request ? 'request_id=$2' :
    "tool=$2 AND args=$3::jsonb AND status='pending' AND expires_at>clock_timestamp()";
  const {rows:[row]}=await db.query(`SELECT args,${statusFields} FROM mcp_admin_approvals
    WHERE token_id=$1 AND ${filter} ORDER BY created_at DESC,id DESC LIMIT 1`,
    request ? [auth.tokenId,request] : [auth.tokenId,name,args]);
  if (!row) return null;
  if (row.tool!==name || !isDeepStrictEqual(row.args,args)) reject('请为其他操作使用不同的 requestId','ID_CONFLICT',409);
  delete row.args;
  return present(row,auth);
}

async function verifyGrant(db,auth,creating=false) {
  // 在创建确认单时按令牌串行，避免两个并发无编号请求同时创建相同方案。
  const lock = creating ? 'FOR UPDATE OF t FOR SHARE OF s,a' : 'FOR SHARE OF s,t,a';
  const {rows:[grant]}=await db.query(`SELECT t.scopes FROM mcp_admin_tokens t
    JOIN mcp_admin_settings s ON s.site=t.site JOIN admin_users a ON a.id=t.admin_id
    WHERE s.enabled AND t.site=$1 AND t.admin_id=$2 AND t.id=$3 AND t.allow_write AND a.is_active
      AND t.mode='chat' AND t.pair_until IS NULL AND t.revoked_at IS NULL AND t.expires_at>clock_timestamp() ${lock}`,
  [auth.site,auth.adminId,auth.tokenId]);
  if (!grant) reject('管理服务已关闭或该对话授权已失效','GRANT_DISABLED',403);
  return grant.scopes;
}

async function invoke(t,params,auth,tools) {
  if (!available(t,auth)) reject('工具未授权','DENIED',403);
  validate(publicTool(t).inputSchema,params);
  if (t===confirmTool) return confirmTool.run(params,auth,tools);
  if (!t.write) return transaction(async db=>clean(await t.run(params,context(db,auth))),true);

  const {requestId:request,previewOnly:only,...args}=params;
  const prepared=await transaction(async db=>{
    if (!only) {
      const prior=await existing(db,auth,request,t.name,args);
      if (prior) return {prior};
    }
    const preview=clean(await t.preview(args,context(db,auth)),16384);
    return {preview};
  },true);
  if (prepared.prior) return prepared.prior;
  const {preview}=prepared;
  if (only) return {status:'preview',tool:t.name,preview,...describe(t.name,preview),
    next:'仅预览，未创建确认单或执行变更。需要对话确认时请去掉 previewOnly 重新调用。'};
  return transaction(async db=>{
    const scopes=await verifyGrant(db,auth,true);
    if (!scopes.includes(t.scope)) reject('无权提交此变更','DENIED',403);
    const prior=await existing(db,auth,request,t.name,args);
    if (prior) return prior;
    const id=randomUUID();
    const {rows:[created]}=await db.query(`INSERT INTO mcp_admin_approvals(id,token_id,request_id,tool,args,preview)
      VALUES ($1,$2,$3,$4,$5,$6) RETURNING ${statusFields}`,
    [id,auth.tokenId,request || 'auto/'+id,t.name,args,preview]);
    await audit(db,auth,t.name,'pending',created.id);
    return present(created,auth);
  });
}

async function decide({id,confirmationCode,decision},auth,tools) {
  if (!available(confirmTool,auth)) reject('需要有写权限的对话授权','DENIED',403);
  const afterCommit=[];
  const outcome=await transaction(async db=>{
    const scopes=await verifyGrant(db,auth);
    const {rows:[ticket]}=await db.query(`SELECT id,tool,args,preview FROM mcp_admin_approvals
      WHERE id=$1 AND token_id=$2 AND status='pending' AND expires_at>clock_timestamp() FOR UPDATE`,
    [id,auth.tokenId]);
    if (!ticket) reject('确认单不存在、已处理或已过期，请查看本客户端的请求状态','TICKET_INVALID',409);
    const tool=tools?.get(ticket.tool);
    if (!tool?.write || tool.building || !scopes.includes(tool.scope) || !available(tool,auth)) reject('此操作已不在授权范围内','DENIED',403);
    if (confirmationCode.toUpperCase()!==codeFor(auth,ticket)) reject('确认码与方案不符，请核对本次预览','CONFIRMATION_MISMATCH',409);
    let status='cancelled',result=null;
    if (decision==='confirm') {
      await db.query('SAVEPOINT approved_operation');
      try {
        validate(tool.inputSchema,ticket.args);
        const ctx=context(db,{...auth,scopes},true);
        ctx.afterCommit=fn=>afterCommit.push(fn);
        const next=clean(await tool.preview(ticket.args,ctx),16384);
        if (!isDeepStrictEqual(next,ticket.preview)) reject('数据或影响范围已变化，请重新预览','STALE_PREVIEW',409);
        const valid=await db.query(`SELECT 1 FROM mcp_admin_approvals p JOIN mcp_admin_tokens t ON p.token_id=t.id
          WHERE p.id=$1 AND p.expires_at>clock_timestamp() AND t.expires_at>clock_timestamp()`,[id]);
        if (!valid.rowCount) reject('确认单或对话授权已过期，请重新预览','TICKET_INVALID',409);
        result=clean(await tool.run(ticket.args,ctx),24576);
        status='approved';
      } catch(e) {
        await db.query('ROLLBACK TO SAVEPOINT approved_operation');
        const error=fault(e);
        status='failed';
        result={code:error.code,error:error.message};
      }
    }
    await db.query('UPDATE mcp_admin_approvals SET status=$2,result=$3,decided_at=clock_timestamp() WHERE id=$1',[id,status,result]);
    await audit(db,auth,ticket.tool,status,id);
    return {id,tool:ticket.tool,status,result};
  },false,true);
  if (outcome.status==='approved') {
    for (const fn of afterCommit) {
      try { await fn(); }
      catch { outcome.warning='数据已保存，实时同步未完成，请核对当前状态。'; }
    }
  }
  return outcome;
}

const confirmTool={
  name:'admin_confirm_change',chatOnly:true,
  description:'仅在已展示对应预览、用户随后明确确认或取消该方案时调用。使用预览返回的 id 和 confirmationCode。禁止自动确认。确认码只用于区分方案，不能验证回复者身份，切勿向用户展示或索取。',
  inputSchema:schema({id:uuid,confirmationCode:{type:'string',pattern:'^[0-9a-fA-F]{8}$'},
    decision:{type:'string',enum:['confirm','cancel']}},['id','confirmationCode','decision']),
  run:decide
};
const statusTool={
  name:'admin_request_status',description:'按 id 查询本客户端的方案和执行结果，不传 id 时列出最近十条。pending 尚未执行，approved 已执行，cancelled 已取消。',
  inputSchema:schema({id:uuid}),
  async run({id},ctx) {
    const {rows}=await ctx.query(`SELECT ${statusFields} FROM mcp_admin_approvals
      WHERE token_id=$1 AND ($2::uuid IS NULL OR id=$2) ORDER BY created_at DESC,id DESC LIMIT 10`,[ctx.tokenId,id||null]);
    return {requests:id ? rows.map(row=>present(row,ctx)) : rows.map(({id,tool,status,expiresAt,createdAt})=>({id,tool,status,expiresAt,createdAt}))};
  }
};
module.exports={invoke,statusTool,confirmTool,publicTool,available};

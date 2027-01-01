'use strict';

// Unified grants have their own site, lifetime and revocation checks. No local fallback,
// secondary bearer, loopback request or dependency on the legacy transport's switch.
const builder = require('../mcpBuild');
const { pool } = require('../../database/db');
const { REQUIRED_SCOPE, needsPublish } = require('../mcpBuild/auth');
const { object, reject } = require('./shared');

const observer = ['world:observe','world:read','world:assets'];
const editor = [...observer,'world:build','world:rollback','world:view','world:publish'];
const additionalEffects = new Set(['asset_import','draft_rollback','view_capture']);
const combinations = new Set(['bundle_place','compose_place']);
const confirmation = {
  type:'boolean',
  description:'只在向用户说明本次影响并得到明确同意后传 true。预检、试排和普通草稿编辑无需此字段。'
};

// Upload tickets can outlive a connection. Recheck its grant before accepting bytes.
async function canUpload({site,tokenId,adminId}) {
  const {rowCount}=await pool.query(`SELECT 1 FROM mcp_admin_tokens t
    JOIN admin_users a ON a.id=t.admin_id JOIN mcp_admin_settings s ON s.site=t.site
    WHERE t.site=$1 AND t.id=$2 AND t.admin_id=$3 AND s.enabled AND a.is_active AND t.mode='chat'
      AND t.revoked_at IS NULL AND t.pair_until IS NULL AND t.expires_at>now()
      AND t.allow_write AND 'build'=ANY(t.scopes)`,[site,tokenId,adminId]);
  return rowCount===1;
}

function requiresConfirmation(name,args) {
  return needsPublish(name,args) || additionalEffects.has(name) ||
    (combinations.has(name) && args.autoImport===true && args.dryRun!==true);
}

function define({name,description,inputSchema,annotations}) {
  const scope=REQUIRED_SCOPE[name];
  if (!editor.includes(scope)) throw new Error('Missing integrated builder scope for '+name);
  const write=annotations?.readOnlyHint!==true;
  // Reading a motion task marks it read. Draft reads may expire a draft. View tools
  // access a live user's camera. Keep these out of restricted, observation-only grants.
  const safeRead=!write && observer.includes(scope);
  const guarded=requiresConfirmation(name,{confirm:true,publish:true});
  if (guarded) {
    description+=' 发布、回滚、导入、主动截图或直接生效时，需先在对话中获得用户明确同意，再传 confirmedInChat:true。';
    inputSchema={...inputSchema,properties:{...inputSchema.properties,confirmedInChat:confirmation}};
  }
  const definition={name,description,inputSchema,annotations};
  async function run(input,auth) {
    if (!object(input)) reject('请提供搭建工具需要的参数');
    for (const field of ['confirmedInChat','publish','confirm','autoImport','dryRun']) {
      if (Object.hasOwn(input,field) && typeof input[field]!=='boolean') reject(field+' 必须是布尔值');
    }
    if (requiresConfirmation(name,input) && input.confirmedInChat!==true)
      reject('尚未执行。请说明本次操作的对象、影响及可能费用，等用户明确同意后，使用原参数和 confirmedInChat:true 调用。','CONFIRM_IN_CHAT',409);
    const {confirmedInChat,...args}=input;
    const ctx={
      ok:true,role:'builder',worldId:auth.worldId,tokenId:auth.tokenId,
      prefix:'admin:'+auth.tokenId.slice(0,8),name:auth.tokenName,
      scopes:auth.allowWrite ? editor.slice() : observer.slice()
    };
    if (name==='motion_prepare_upload' || name==='motion_compose') ctx.canUpload=()=>canUpload(auth);
    try {
      // Preserve native schema, requestId, draft transactions, images and upload tickets.
      return await builder.invokeTool({name,arguments:args},ctx);
    } catch (e) {
      if (/^(ARG_|DRAFT_|SCOPE_|REQUEST_ID_|OBJECT_|ASSET_|MODEL_|REGION_|SITE_|SPAWN_|POSITION_|OUT_OF_BOUNDS)/.test(e.code||'')) {
        reject(e.message,e.code);
      }
      throw e;
    }
  }
  return {name,description,definition,scope:'build',building:true,safeRead,write,run};
}

const tools=builder.toolDefinitions.map(define);
const instructions=[
  '此连接同时支持世界搭建。先用 world_info、object_list 核对现场。按用户要求用 draft_begin 开草稿，带 draftId 编辑，用 draft_preview 或 draft_scene 核对。',
  '同意制作草稿不等于同意发布。发布、回滚、联网导入、主动截图、付费生成和直接生效的操作，先说明对象、影响、费用，等用户明确同意后才传 confirmedInChat:true。建筑预检通过后按需另传 confirm:true。用 world_verify 核对结果，业务待处理不表示已建成。',
  '动作任务用 motion_get 核对基准，关键姿势用 motion_get_frame 查看正侧截图和关节旋转，用 motion_compose 合成。按授权用 motion_edit 或 motion_prepare_upload 调整或上传草稿，再回读版本。上传票据只用于同站上传。动作不走场景发布流程。'
].join('\n');
module.exports={tools,instructions};

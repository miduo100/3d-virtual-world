'use strict';

const { createHmac } = require('node:crypto');
const { pool } = require('../../database/db');

const scopes = [
  ['build', '世界搭建与动作', 'World building and motion'],
  ['stats', '运营与数据统计', 'Traffic and analytics'],
  ['federation', '联邦与传送', 'Federation and portals'],
  ['system', '系统配置', 'System settings'],
  ['security', '安全与题库', 'Security and questions'],
  ['library', '资产、声音与角色', 'Assets, sound and characters'],
  ['world', '世界、作品与建设', 'World, works and building'],
  ['economy', '经济与发放', 'Economy and distribution'],
  ['maintenance', '维护工具', 'Maintenance']
].map(([id,label,labelEn]) => ({id,label,labelEn}));

// 额外授权不加入默认模块列表。只有管理员签发时显式勾选，令牌中才保存该标记。
const petDirectScope = 'pet_review_direct';
function canReviewPetsDirectly(ctx) {
  return ctx?.mode === 'chat' && ctx.allowWrite === true &&
    ctx.scopes.includes('library') && ctx.scopes.includes(petDirectScope);
}
function moduleScopes(granted) { return granted.filter(s => s !== petDirectScope); }

class SafeError extends Error {
  constructor(message, code='INVALID_ARGUMENT', status=400) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
function reject(...args) { throw new SafeError(...args); }
function fault(e) {
  if (e instanceof SafeError) return e;
  if (['40001','55P03','40P01'].includes(e.code)) return new SafeError('数据正在变化，请刷新后重试', 'CONFLICT', 409);
  if (e.code === '57014') return new SafeError('查询时间过长，请缩小条件', 'TIMEOUT', 503);
  console.error('[MCP admin]', e.code || e.name, e.stack?.split('\n').find(line=>line.startsWith('    at ')));
  return new SafeError('操作未完成，请检查服务日志及数据库迁移', 'UNAVAILABLE',503);
}
function hmac(value) {
  return createHmac('sha256',process.env.ADMIN_JWT_SECRET).update(value).digest('hex');
}
function identity() {
  const system = require('../federation').getFederationSystem();
  if (!system?.worldId) reject('本站世界身份尚未初始化', 'WORLD_NOT_READY', 503);
  const worldId = String(system.worldId);
  const port = Number(process.env.PORT || 3002);
  const site = hmac(JSON.stringify(['mcp-admin-site',worldId,port,process.env.DB_NAME,process.env.WORLD_URL]));
  return {site,worldId,worldName:system.worldName || worldId,port};
}
async function transaction(fn, read=false, consistent=false) {
  const client = await pool.connect();
  try {
    await client.query(read ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' :
      consistent ? 'BEGIN ISOLATION LEVEL REPEATABLE READ' : 'BEGIN');
    await client.query("SET LOCAL statement_timeout = '15s'; SET LOCAL lock_timeout = '3s'");
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch(e) {
    await client.query('ROLLBACK').catch(()=>{});
    throw e;
  } finally { client.release(); }
}
function audit(db,ctx,action,status,approvalId=null) {
  return db.query('INSERT INTO mcp_admin_log(site,admin_id,token_id,action,status,approval_id) VALUES ($1,$2,$3,$4,$5,$6)',
    [ctx.site,ctx.adminId,ctx.tokenId||null,action,status,approvalId]);
}
function object(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
const uuid = {type:'string',pattern:'^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$'};
function schema(properties={}, required=[]) {
  return {type:'object',additionalProperties:false,properties,required};
}
// Validate the small, closed subset of JSON Schema used by these tools before dispatch.
function validate(rule,v,path='arguments') {
  const invalid = () => reject('参数无效或缺失 '+path);
  if (rule.enum && !rule.enum.includes(v)) invalid();
  if (v===null && Array.isArray(rule.type) && rule.type.includes('null')) return;
  const type = Array.isArray(rule.type) ? rule.type.find(t=>t!=='null') : rule.type;
  switch(type) {
    case 'object': {
      if (!object(v) || Object.keys(v).length < (rule.minProperties||0)) invalid();
      for (const k of rule.required || []) if (!Object.hasOwn(v,k)) reject('缺少参数 '+path+'.'+k);
      for (const k of Object.keys(v)) {
        if (!Object.hasOwn(rule.properties,k) || ['constructor','__proto__','prototype'].includes(k)) invalid();
        validate(rule.properties[k],v[k],path+'.'+k);
      }
      break;
    }
    case 'array':
      if (!Array.isArray(v) || v.length>(rule.maxItems??100) || v.length<(rule.minItems||0)
          || (rule.uniqueItems && new Set(v).size!==v.length)) invalid();
      v.forEach(x=>validate(rule.items,x,path+'[]'));
      break;
    case 'string':
      if (typeof v!=='string' || v.length>(rule.maxLength??2000) || v.length<(rule.minLength||0)
          || v.includes('\0') || (rule.pattern && !(new RegExp(rule.pattern)).test(v))) invalid();
      if (rule.format==='uuid') validate(uuid,v,path);
      break;
    case 'integer':
    case 'number':
      if (!Number.isFinite(v) || (type==='integer' && !Number.isSafeInteger(v)) ||
        v<(rule.minimum??-Infinity) || v>(rule.maximum??Infinity)) invalid();
      break;
    case 'boolean': if (typeof v!=='boolean') invalid(); break;
    default: invalid();
  }
}
function guard(req,res,next) {
  res.set('Cache-Control','private, no-store, no-transform');
  if (req.headers.origin) {
    let trusted=false;
    try {
      const url=new URL(req.headers.origin);
      trusted = ['https:','http:'].includes(url.protocol) && url.host === req.get('host')
        && (url.protocol===req.protocol+':' || url.protocol==='https:');
    } catch {}
    if (!trusted) return res.status(403).json({code:'BAD_ORIGIN',error:'请使用本站地址'});
  }
  next();
}
module.exports={audit,guard,hmac,identity,transaction,SafeError,fault,reject,object,scopes,schema,uuid,validate,
  petDirectScope,canReviewPetsDirectly,moduleScopes};

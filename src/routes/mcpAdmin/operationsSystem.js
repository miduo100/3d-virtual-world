'use strict';

const { check, label, bool, choice, int, str } = require('./libraryCore');
const { range, paging, period, during, rows, one, read, change, resultPage, lockOnConfirm } = require('./operationsCore');

// 仅公开明确列出的字段，不转发配置表、审计旧值、外部提供商密钥或安全问题答案。
// 范围与 routes/config.js 的世界设置一致。世界身份和地址由原流程联动更新，不在此写。
const fields = {
  default_language: choice('zh-CN', 'en-US'),
  world_description: str(500, 0), allow_guest_teleport: bool, lod_enabled: bool,
  lod_near_dist: int(5, 150), lod_mid_far_dist: int(10, 300), lod_far_dist: int(50, 2000),
  lod_mid_cap_mode: choice('faces', 'percent'), lod_mid_max_faces: int(1000, 5000000),
  lod_mid_percent: int(1, 99), lod_low_target_faces: int(16, 2000),
  seo_title: str(200, 0), seo_description: str(500, 0), seo_keywords: str(500, 0)
};
const defaults = {
  default_language: 'zh-CN',
  world_description: '', allow_guest_teleport: false, lod_enabled: true,
  lod_near_dist: 30, lod_mid_far_dist: 80, lod_far_dist: 200,
  lod_mid_cap_mode: 'faces', lod_mid_max_faces: 50000, lod_mid_percent: 25, lod_low_target_faces: 100,
  seo_title: '', seo_description: '', seo_keywords: ''
};

async function getSettings(ctx) {
  const config = { ...defaults }, versions = {}, stored = {};
  const db = await rows(ctx, `SELECT config_key, xmin::text AS version, is_sensitive,
      CASE WHEN is_sensitive IS NOT TRUE THEN config_value END AS value
    FROM system_config WHERE config_key=ANY($1::text[]) ORDER BY config_key${lockOnConfirm(ctx)}`, [Object.keys(fields)]);
  for (const row of db) {
    const key = row.config_key;
    check(!row.is_sensitive, '所选配置组存在敏感字段，请在后台核对');
    versions[key] = row.version;
    stored[key] = row.value;
    const v = row.value;
    switch (fields[key].type) {
      case 'integer': config[key] = parseInt(v, 10) > 0 ? parseInt(v, 10) : defaults[key]; break;
      case 'boolean': config[key] = key === 'lod_enabled' ? v !== 'false' : v === 'true'; break;
      default: config[key] = fields[key].enum ? (fields[key].enum.includes(v) ? v : defaults[key]) : (v || '');
    }
  }
  return { config, versions, stored };
}
const settings = read('system', 'admin_system_settings', '查看本站默认语言、世界描述、游客传送、模型 LOD、SEO、AI 提供商、Agent 和聊天归档设置。',
  {}, [], async (_, ctx) => {
    const { config } = await getSettings(ctx);
    const providers = await rows(ctx, `SELECT id,display_name,is_enabled,is_default FROM ai_providers ORDER BY id LIMIT 50`);
    const agentKeys = ['agent_enabled','agent_push_default','agent_voice_relay','max_agents','agent_max_connections_per_agent',
      'agent_max_speed','agent_follow_speed','agent_observe_rate_key','chat_log_enabled','chat_log_retention_days',
      'chat_log_remote_enabled','chat_log_remote_provider','chat_log_upload_hour'];
    const values = await rows(ctx, `SELECT config_key,config_value FROM system_config
      WHERE config_key=ANY($1::text[]) AND is_sensitive IS NOT TRUE`, [agentKeys]);
    const agentAndArchive = Object.fromEntries(values.map(row => [row.config_key, row.config_value]));
    return { worldName: ctx.worldName, config, providers, agentAndArchive,
      notes: '空白 SEO 字段表示使用后台默认内容。Agent 及归档仅展示已保存的非敏感开关和参数，不含凭证、聊天原文或归档地址。' };
  });

const setWorld = change('system', 'admin_set_world_settings', '提交部分系统参数修改，可选默认语言、游客传送、模型 LOD、世界描述、SEO。仅传需改动字段，需对话确认。',
  fields, [], async (args, ctx) => {
    const keys = Object.keys(args).sort();
    check(keys.length && keys.every(k => Object.hasOwn(fields, k)), '请提供要修改的系统参数');
    // 对新部署尚不存在的键也要防止审批复核和执行之间发生并发插入。
    if (ctx.confirming) await ctx.query('LOCK TABLE system_config IN SHARE ROW EXCLUSIVE MODE');
    const { config, versions, stored } = await getSettings(ctx);
    const before = {}, after = {};
    for (const key of keys) {
      if (typeof args[key] === 'string') check(!/[<>\x00-\x1f\x7f]/.test(args[key]), '仅支持纯文本内容');
      if (args[key] !== config[key]) {
        before[key] = config[key];
        after[key] = args[key];
      }
    }
    const next = { ...config, ...after };
    check(next.lod_near_dist < next.lod_mid_far_dist && next.lod_mid_far_dist < next.lod_far_dist, 'LOD 距离必须满足高模带 < 中模带 < 低模带');
    return {
      target: 'system_config', version: versions, before, after,
      impact: after.allow_guest_teleport ? '将允许游客使用传送门与坐标传送。客户端需重新加载配置。' : '客户端重新加载配置后生效。',
      apply: async () => {
        for (const [key, value] of Object.entries(after)) {
          await ctx.query(`INSERT INTO system_config(config_key,config_value,updated_by,updated_at)
            VALUES($1,$2,$3,now()) ON CONFLICT(config_key) DO UPDATE SET config_value=EXCLUDED.config_value,
              updated_by=EXCLUDED.updated_by, updated_at=now()`, [key, String(value), ctx.adminId]);
          await ctx.query(`INSERT INTO config_audit_log(config_key,old_value,new_value,changed_by,ip_address,changed_at)
            VALUES($1,$2,$3,$4,$5,now())`, [key, stored[key] ?? null, String(value), ctx.adminId, ctx.ip || null]);
        }
        const saved = await getSettings(ctx);
        return { version: saved.versions, value: Object.fromEntries(Object.keys(after).map(key => [key, saved.config[key]])) };
      }
    };
  });

const audit = read('system', 'admin_config_audit', '按时间查询配置和 AI 提供商配置审计，不返回内容、地址或凭据。历史未写审计的操作不可回溯。',
  { ...range, ...paging }, [], async (args, ctx) => {
    const { window, bounds } = period(args);
    const log = await rows(ctx, `
      SELECT id, source, field, changed_at FROM (
        SELECT id, 'system' AS source, CASE WHEN config_key=ANY($3::text[]) THEN config_key ELSE '[隐藏字段]' END AS field, changed_at
        FROM config_audit_log WHERE ${during('changed_at')}
        UNION ALL
        SELECT id,'ai_provider','[提供商配置]',changed_at FROM ai_provider_audit_log WHERE ${during('changed_at')}
      ) changes ORDER BY changed_at DESC,source,id DESC LIMIT $4 OFFSET $5`,
    [...bounds, Object.keys(fields), (args.limit ?? 10) + 1, args.offset ?? 0]);
    return { window, ...resultPage(args, log) };
  });

const security = read('security', 'admin_login_security', '检查登录安全，按管理员、用户汇总登录成功、失败、未知账号、重复失败来源及当前锁定账号数量。无账号和 IP 明细。',
  range, [], async (args, ctx) => {
    const { window, bounds } = period(args);
    const attempts = await rows(ctx, `
      WITH sources AS (
        SELECT target_type, ip_address, count(*) FILTER (WHERE success) AS successes,
          count(*) FILTER (WHERE NOT success) AS failures,
          count(*) FILTER (WHERE NOT success AND reason='username_not_found') AS unknown_user,
          max(created_at) FILTER (WHERE NOT success) AS last_failure
        FROM login_attempts WHERE ${during('created_at')} GROUP BY target_type,ip_address
      )
      SELECT target_type,sum(successes)::int AS successes, sum(failures)::int AS failures,
        sum(unknown_user)::int AS unknown_user, max(last_failure) AS last_failure,
        count(*) FILTER (WHERE failures>1)::int AS repeat_failure_ips, max(failures)::int AS most_failures_one_ip
      FROM sources GROUP BY target_type ORDER BY target_type`, bounds);
    const locks = await rows(ctx, `SELECT target_type,count(DISTINCT username)::int AS locked_accounts
      FROM account_lockouts WHERE unlocked_at IS NULL AND (unlock_at IS NULL OR unlock_at>now())
      GROUP BY target_type ORDER BY target_type`);
    return { window, attempts, locks, notes: '只统计已有的登录尝试和有效锁定记录。重复失败可能来自共享网络或误输，不能据此断定存在攻击。' };
  });

const questions = read('security', 'admin_security_questions', '分页查看安全问题、启用情况、排序和绑定用户数。禁止查询答案或个人绑定关系。',
  paging, [], async (args, ctx) => {
    const items = await rows(ctx, `SELECT q.id,q.question_text,q.is_active,q.sort_order,count(u.id)::int AS usage_count
      FROM security_questions q LEFT JOIN users u ON u.security_question_id=q.id
      GROUP BY q.id ORDER BY q.sort_order,q.id LIMIT $1 OFFSET $2`, [(args.limit ?? 10) + 1, args.offset ?? 0]);
    return resultPage(args, items);
  });
const questionFields = 'id, question_text, sort_order, is_active, xmin::text AS version';
const questionValue = r => ({ question: r.question_text, sortOrder: r.sort_order, active: r.is_active });
const saveQuestion = change('security', 'admin_save_security_question', '创建或更新安全问题。创建时提供 question，编辑时提供 id。已绑定用户的题目禁止改文案，不能停用最后一题。需对话确认。',
  { id: int(1, 2147483647), question: str(200), active: bool, sortOrder: int(0, 100000) }, [], async (args, ctx) => {
    if (ctx.confirming) await ctx.query('LOCK TABLE security_questions IN SHARE ROW EXCLUSIVE MODE');
    const existing = args.id ? await one(ctx, `SELECT ${questionFields} FROM security_questions WHERE id=$1${lockOnConfirm(ctx)}`, [args.id]) : null;
    check(!args.id || existing, '安全问题不存在');
    check(existing || args.question, '新建安全问题必须填写题目');
    const before = existing ? questionValue(existing) : null;
    const after = {
      question: args.question === undefined ? before.question : label(args.question.trim(), 200),
      sortOrder: args.sortOrder ?? before?.sortOrder ?? 0,
      active: args.active ?? before?.active ?? true
    };
    const usage = existing ? (await one(ctx, 'SELECT count(*)::int AS users FROM users WHERE security_question_id=$1', [args.id])).users : 0;
    check(!usage || after.question === before.question, '已有用户绑定此问题，请新建题目代替修改原文');
    const state = await one(ctx, `SELECT count(*) FILTER (WHERE is_active)::int AS other_active,
        count(*) FILTER (WHERE question_text=$1)::int AS duplicate
      FROM security_questions WHERE id IS DISTINCT FROM $2`, [after.question, args.id ?? null]);
    check(!state.duplicate, '安全问题已存在');
    check(after.active || state.other_active > 0, '必须保留至少一道启用的安全问题');
    return {
      target: { questionId: args.id ?? null, boundUsers: usage }, before, after, version: existing?.version ?? null,
      apply: async () => {
        const values = [after.question, after.sortOrder, after.active];
        const row = existing
          ? await one(ctx, `UPDATE security_questions SET question_text=$1,sort_order=$2,is_active=$3,updated_at=now()
              WHERE id=$4 AND xmin::text=$5 RETURNING ${questionFields}`, [...values, args.id, existing.version])
          : await one(ctx, `INSERT INTO security_questions(question_text,sort_order,is_active)
              VALUES($1,$2,$3) RETURNING ${questionFields}`, values);
        check(row, '安全问题已变化，请重新预览');
        return { version: { id: row.id, version: row.version }, value: questionValue(row) };
      }
    };
  });

module.exports = [settings, setWorld, audit, security, questions, saveQuestion];

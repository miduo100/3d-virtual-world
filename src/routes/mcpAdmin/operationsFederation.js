'use strict';

const { createPublicKey, createHash } = require('node:crypto');
const { bool, uuid, choice, check, lock, save, str, label } = require('./libraryCore');
const { range, paging, period, during, rows, one, read, change, resultPage, lockOnConfirm } = require('./operationsCore');

// federationTrustManager: 无配置行默认需审批，已有配置只认 JSON 布尔 true。
const requiresApproval = `coalesce(value::jsonb -> 'trustRequiresApproval' = 'true'::jsonb,false)`;
const trustSettings = ctx => one(ctx, `SELECT xmin::text AS version, ${requiresApproval} AS required,
  jsonb_typeof(value::jsonb)='object' AS valid FROM world_config WHERE key='federation_config'${lockOnConfirm(ctx)}`);

function heartbeat(id) {
  // 不调用主动探测（会发起外部请求并回写 URL），也不用旧管理接口的模拟在线状态。
  const fed = require.cache[require.resolve('../federation')]?.exports?.getFederationSystem?.();
  const last = fed?.worldStatus?.get(id);
  if (!last?.lastChecked) return null;
  return { checkedAt: last.lastChecked, status: last.status, identityChanged: last.identityChanged ?? null };
}

const federation = read('federation', 'admin_federation', '近期有哪些联邦世界申请、获批、加入本地信任、改绑或移除，哪些仍待审批。查询当前受信任世界及最近心跳。各清单分别分页。',
  { ...range, ...paging, eventType: choice('added', 'rebound', 'enabled', 'disabled', 'removed', 'requested', 'approved', 'rejected') }, [],
  async (args, ctx) => {
    const { window, bounds } = period(args);
    const page = [(args.limit ?? 10) + 1, args.offset ?? 0];
    const approval = await trustSettings(ctx);
    const counts = await one(ctx, `
      SELECT (SELECT count(*)::int FROM trusted_worlds WHERE enabled) AS trusted,
        (SELECT count(*)::int FROM pending_trust_requests WHERE status='pending') AS pending,
        (SELECT min(created_at) FROM mcp_trust_events) AS earliest_recorded_event`);
    const eventCounts = await rows(ctx, `
      SELECT event_type, count(*)::int AS events, count(DISTINCT world_id)::int AS worlds
      FROM mcp_trust_events WHERE ${during('created_at')} GROUP BY event_type ORDER BY event_type`, bounds);
    const events = await rows(ctx, `
      SELECT id, event_type, world_id, previous_world_id, world_name, created_at
      FROM mcp_trust_events WHERE ${during('created_at')} AND ($3::text IS NULL OR event_type=$3)
      ORDER BY created_at DESC,id DESC LIMIT $4 OFFSET $5`, [...bounds, args.eventType ?? null, ...page]);
    const pending = await rows(ctx, `
      SELECT id, world_id, world_name, created_at AS first_recorded_at, updated_at AS last_updated_at
      FROM pending_trust_requests WHERE status='pending' ORDER BY updated_at DESC,id LIMIT $1 OFFSET $2`, page);
    const trusted = await rows(ctx, `
      SELECT world_id, world_name, is_central, created_at AS row_created_at, updated_at AS row_updated_at,
        (${during('created_at')}) AS row_created_in_window
      FROM trusted_worlds WHERE enabled ORDER BY created_at DESC,world_id LIMIT $3 OFFSET $4`, [...bounds, ...page]);
    return {
      window, requiresManualApproval: approval?.required ?? true, counts, eventCounts,
      events: resultPage(args, events), pendingNow: resultPage(args, pending),
      trustedNow: resultPage(args, trusted.map(t => ({ ...t, lastHeartbeat: heartbeat(t.world_id) }))),
      notes: '事件仅在安装采集后记录，无历史补录。eventType 只筛选事件列表。approved 是审批同意，added 是本地信任记录新增，不能相加或推定双向互信。改绑会沿用原行创建时间。待审和受信任列表为当前快照，心跳为空表示未知。'
    };
  });

const teleports = read('federation', 'admin_teleports', '按世界统计联邦入站、出站签发及去重账号，另列 Agent 入站会话和出站准备。出站签发无法证明对方成功接收。',
  { ...range, ...paging }, [], async (args, ctx) => {
    const { window, bounds } = period(args);
    const schema = await one(ctx, `SELECT bool_and(NOT attnotnull) AS accepts_legacy_rows
      FROM pg_attribute WHERE attrelid='teleport_history'::regclass AND attname IN ('target_world_id','target_world_name')`);
    // 旧入站记录未填目标世界。新版本显式写入接收世界以兼容非空约束。
    const grouped = await rows(ctx, `
      WITH movement AS (
        SELECT CASE WHEN target_world_id IS NULL OR target_world_id=$3 THEN 'player_inbound'
                    WHEN source_world_id=$3 THEN 'player_outbound_issued' ELSE 'unclassified' END AS flow,
          CASE WHEN target_world_id IS NULL OR target_world_id=$3 THEN source_world_id ELSE target_world_id END AS peer_id,
          CASE WHEN target_world_id IS NULL OR target_world_id=$3 THEN source_world_name ELSE target_world_name END AS peer_name,
          created_at::timestamptz AS stamp, user_id::text AS player
        FROM teleport_history WHERE ${during('created_at')}
        UNION ALL
        SELECT 'agent_inbound_session',source_world_id,source_world_name,created_at,NULL
          FROM agent_transient_sessions WHERE ${during('created_at')}
        UNION ALL
        SELECT 'agent_outbound_prepared',target_world_id,NULL,used_at,NULL
          FROM token_usage WHERE principal_type='agent' AND source_world_id=$3 AND ${during('used_at')}
      ), counts AS (
        SELECT flow, peer_id, max(peer_name) AS peer_name, count(*)::int AS records, max(stamp) AS latest,
          CASE WHEN flow LIKE 'player_%' THEN count(DISTINCT player)::int END AS unique_accounts,
          grouping(peer_id) AS total_row FROM movement
        GROUP BY GROUPING SETS ((flow,peer_id),(flow))
      )
      SELECT * FROM counts WHERE total_row=1 UNION ALL
      (SELECT * FROM counts WHERE total_row=0 ORDER BY unique_accounts DESC NULLS LAST,records DESC,flow,peer_id LIMIT $4 OFFSET $5)
      ORDER BY total_row DESC,unique_accounts DESC NULLS LAST,records DESC,flow,peer_id`, [...bounds, ctx.worldId, (args.limit ?? 10) + 1, args.offset ?? 0]);
    const totals = { player_inbound: 0, player_outbound_issued: 0, agent_inbound_session: 0, agent_outbound_prepared: 0 };
    const peers = [];
    for (const { total_row, ...row } of grouped) {
      if (total_row) totals[row.flow] = row.records;
      else peers.push(row);
    }
    if (!schema.accepts_legacy_rows && !totals.player_inbound) totals.player_inbound = null;
    return {
      window, totals, legacyInboundMayBeIncomplete: !schema.accepts_legacy_rows,
      byPeer: resultPage(args, peers),
      notes: '入站为本地接收历史，unique_accounts 按账号去重，出站为凭证签发。旧版可能因目标字段非空约束漏记入站。Agent 短期记录有 7 天清理机制，出站只证明开始准备。传送门使用另查 admin_portals。'
    };
  });

const portals = read('federation', 'admin_portals', '按近期使用量列出传送门、目标世界或作品、启停、可见性、冷却和等级要求，可按类型及启用状态筛选。',
  { ...range, ...paging, type: choice('remote', 'local', 'scene'), active: bool }, [], async (args, ctx) => {
    const { window, bounds } = period(args);
    const data = await rows(ctx, `
      SELECT p.id, p.name, p.portal_type, p.target_world_name, p.target_scene_slug, p.is_active, p.show_in_list,
        p.required_level, p.cooldown_seconds, count(l.id)::int AS uses, max(l.used_at) AS last_used_in_window
      FROM portals p LEFT JOIN portal_logs l ON l.portal_id=p.id AND ${during('l.used_at')}
      WHERE ($3::text IS NULL OR p.portal_type=$3) AND ($4::boolean IS NULL OR p.is_active=$4)
      GROUP BY p.id ORDER BY uses DESC,p.id LIMIT $5 OFFSET $6`,
    [...bounds, args.type ?? null, args.active ?? null, (args.limit ?? 10) + 1, args.offset ?? 0]);
    return { window, ...resultPage(args, data), notes: '仅按 portal_logs 汇总现存门的使用记录。未经过门的传送不计入，不能用作抵达数。' };
  });

const setPortal = change('federation', 'admin_set_portal_active', '预览并提交单个传送门的启停变更。不可修改目的地，需对话确认。',
  { id: uuid, active: bool }, ['id', 'active'], async ({ id, active }, ctx) => {
    const row = await lock(ctx, 'portals', id, 'name, portal_type, target_scene_slug, target_world_name, is_active');
    if (active && row.portal_type === 'scene') {
      const scene = await one(ctx, `SELECT enabled FROM scene_apps WHERE slug=$1${ctx.confirming ? ' FOR SHARE' : ''}`, [row.target_scene_slug]);
      check(scene?.enabled, '关联的 AI 作品不存在或已停用');
    }
    return {
      target: { id, name: row.name, type: row.portal_type, scene: row.target_scene_slug, world: row.target_world_name },
      version: row.version, before: { active: row.is_active }, after: { active },
      apply: save(ctx, 'portals', row, { is_active: active }, 'is_active', r => ({ active: r.is_active }))
    };
  });

const setTrust = change('federation', 'admin_set_trust_approval', '调整信任请求是否需要人工审批。关闭会自动同意通过握手检查的新请求，须管理员确认。',
  { required: bool }, ['required'], async ({ required }, ctx) => {
    const config = await trustSettings(ctx);
    check(config?.valid, '联邦设置未初始化，不能修改审批模式');
    return {
      target: 'federation_config.trustRequiresApproval', version: config.version,
      before: { required: config.required }, after: { required },
      impact: required ? '新请求须经管理员批准，现有信任不变。' : '高风险！新请求通过握手检查后会自动建立信任，无需逐个审批。现有待审批请求不会批量处理。',
      apply: async () => {
        // 在数据库内只修改一个布尔值。联邦凭证不进入查询结果、审批或工具输出。
        const saved = await one(ctx, `UPDATE world_config
          SET value=jsonb_set(value::jsonb, '{trustRequiresApproval}', to_jsonb($1::boolean)), updated_at=now()
          WHERE key='federation_config' AND xmin::text=$2
          RETURNING xmin::text AS version, ${requiresApproval} AS required`, [required, config.version]);
        check(saved, '联邦设置已变化，请重新预览');
        return { version: saved.version, value: { required: saved.required } };
      }
    };
  });

// 审批只能新增，不允许像主动重绑一样覆盖既有记录。沿用信任存储的端点归一方式。
async function newTrust(request, ctx) {
  const { endpointKey, stripTrailingSlash } = require('../../services/trustedWorldStore');
  const { classifyUrlHost } = require('../../services/worldReachabilityChecker');
  const fed = require('../federation').getFederationSystem();
  check(fed && fed.worldId === ctx.worldId, '本世界联邦身份未就绪');
  const url = stripTrailingSlash(request.world_url);
  check(classifyUrlHost(url).type === 'public', '仅支持审批公网世界地址');
  const parsed = new URL(url);
  check(!parsed.username && !parsed.password && !parsed.search && !parsed.hash && !/[\\\s]/.test(url),
    '地址包含凭据、参数或异常字符，请在联邦后台核对');
  const endpoint = endpointKey(url);
  const id = request.world_id;
  const name = label(request.world_name, 200);
  check(/^[a-zA-Z0-9_.:-]{1,100}$/.test(id) && id !== ctx.worldId && endpoint && endpoint !== endpointKey(fed.worldUrl),
    '不能信任本世界或无效身份');
  let key;
  try {
    if (/^-----BEGIN PUBLIC KEY-----[\s\w+/=]+-----END PUBLIC KEY-----$/.test(request.public_key.trim())) {
      key = createPublicKey(request.public_key);
    }
  } catch { /* 无效公钥统一拒绝 */ }
  check(key?.asymmetricKeyType === 'rsa', '申请公钥无法验证，请在联邦后台核对');
  const fingerprint = createHash('sha256').update(key.export({format:'der',type:'spki'})).digest('hex');
  if (ctx.confirming) await ctx.query('LOCK TABLE trusted_worlds IN SHARE ROW EXCLUSIVE MODE');
  const existing = await rows(ctx, 'SELECT world_id,world_url,endpoint_key FROM trusted_worlds');
  const conflict = () => fed.trustedWorlds.has(id) ||
    Array.from(fed.trustedWorlds.values()).some(w => endpointKey(w.worldUrl) === endpoint);
  check(!conflict() && !existing.some(w => w.world_id === id || w.endpoint_key === endpoint || endpointKey(w.world_url) === endpoint),
    '该身份或端点已有绑定，请在联邦后台核对。审批不会自动覆盖或改绑。');
  return {
    target: { endpoint, protocol: parsed.protocol, publicKeyFingerprintSHA256: fingerprint },
    async insert() {
      check(typeof ctx.afterCommit === 'function', '未接入事务提交回调');
      const saved = await one(ctx, `INSERT INTO trusted_worlds
        (world_id,world_name,world_url,public_key,endpoint_key,is_central,enabled,created_at,updated_at)
        VALUES($1,$2,$3,$4,$5,false,true,now(),now()) ON CONFLICT DO NOTHING RETURNING world_id`,
      [id,name,url,request.public_key,endpoint]);
      check(saved?.world_id === id, '身份或端点已发生变化，未建立信任');
      ctx.afterCommit(() => {
        if (!conflict()) fed.trustWorld(id,name,url,request.public_key);
      });
    }
  };
}

const decideTrust = change('federation', 'admin_decide_trust_request', '处理单项联邦待审申请，按请求 id 和 worldId 复核。人工批准后仅建立本地信任或拒绝申请，不远程探测、不覆盖旧身份。',
  { id: uuid, worldId: str(100), decision: choice('approve','reject') }, ['id','worldId','decision'],
  async ({ id, worldId, decision }, ctx) => {
    const request = await lock(ctx, 'pending_trust_requests', id, 'world_id,world_name,world_url,public_key', "status='pending'");
    check(request.world_id === worldId, '申请身份已变更，请重新查询待审批列表');
    const approve = decision === 'approve';
    const trust = approve ? await newTrust(request, ctx) : null;
    const after = { status: approve ? 'approved' : 'rejected' };
    return {
      target: { requestId:id, worldId, worldName:request.world_name, ...trust?.target },
      version: request.version, before: { status:'pending' }, after,
      impact: approve ? '请核实端点和公钥指纹。将允许来自该身份的联邦请求，未向对端验证互信。' : '拒绝此申请，不移除既有信任。',
      apply: async () => {
        if (trust) await trust.insert();
        const saved = await one(ctx, `UPDATE pending_trust_requests SET status=$1,updated_at=now()
          WHERE id=$2 AND world_id=$3 AND status='pending' AND xmin::text=$4
          RETURNING status,xmin::text AS version`, [after.status,id,worldId,request.version]);
        check(saved, '申请已变更，未处理');
        return { version: saved.version, value: { status:saved.status } };
      }
    };
  });

module.exports = [federation, teleports, portals, setPortal, setTrust, decideTrust];

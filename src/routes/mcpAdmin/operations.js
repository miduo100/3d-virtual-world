'use strict';

const { range, paging, period, during, rows, one, read, resultPage } = require('./operationsCore');

function online() {
  // 仅查询实际运行进程的 WS 数据，离线测试和服务未就绪均返回未知。
  const ws = require.cache[require.resolve('../../websocket/wsServer')]?.exports;
  if (!ws?.getWss?.()) return null;
  const { total, user, guest } = ws.getOnlineStats();
  return { total, user, guest };
}

const metrics = (ctx, bounds) => one(ctx, `
  SELECT COUNT(*)::int AS sessions, COUNT(DISTINCT session_key)::int AS visitors,
    COUNT(DISTINCT session_key) FILTER (WHERE visitor_type='guest')::int AS guest_visitors,
    COUNT(DISTINCT session_key) FILTER (WHERE visitor_type='user')::int AS user_visitors,
    (SELECT count(*)::int FROM users WHERE ${during('created_at')}) AS new_accounts,
    (SELECT count(*)::int FROM login_attempts WHERE success AND target_type='user' AND ${during('created_at')}) AS successful_user_logins,
    (SELECT count(*)::int FROM orders WHERE ${during('created_at')}) AS orders,
    (SELECT count(*)::int FROM scene_arrivals WHERE ${during('entered_at')}) AS scene_entries,
    (SELECT count(*)::int FROM portal_logs WHERE ${during('used_at')}) AS portal_uses
  FROM visitor_sessions WHERE ${during('entered_at')}`, bounds);

const overview = read('stats', 'admin_overview', '全站近况和前期对比。进世界访客、在线、新账号、登录、订单、传送门、作品、当前数据量与待办。网站请求量另用 admin_traffic。',
  range, [], async (args, ctx) => {
    const { window, bounds, previous } = period(args);
    const current = await metrics(ctx, bounds);
    const prior = await metrics(ctx, previous);
    const changePercent = Object.fromEntries(Object.keys(current).map(k => [
      k, prior[k] ? Math.round((current[k] / prior[k] - 1) * 1000) / 10 : null
    ]));
    const inventory = await one(ctx, `
      SELECT (SELECT count(*)::int FROM users) AS accounts,
        (SELECT count(*)::int FROM characters) AS characters,
        (SELECT count(*)::int FROM agents WHERE status='active') AS enabled_agents,
        (SELECT count(*)::int FROM generated_buildings WHERE status='completed') AS completed_buildings,
        (SELECT count(*)::int FROM scene_apps WHERE enabled) AS enabled_works,
        (SELECT count(*)::int FROM portals WHERE is_active) AS enabled_portals,
        (SELECT count(*)::int FROM trusted_worlds WHERE enabled) AS trusted_worlds,
        pg_database_size(current_database()) AS database_bytes`);
    const work = await one(ctx, `
      SELECT (SELECT count(*)::int FROM pending_trust_requests WHERE status='pending') AS pending_trust_requests,
        (SELECT count(*)::int FROM world_approvals WHERE world_id=$1 AND decision='pending'
          AND (expires_at IS NULL OR expires_at>now())) AS world_ai_approvals,
        (SELECT count(*)::int FROM mcp_build_drafts WHERE world_id=$1 AND status='open' AND expires_at>now()) AS open_build_drafts,
        (SELECT count(*)::int FROM ad_slots WHERE is_active AND rent_end BETWEEN now() AND now()+interval '7 days') AS ad_slots_expiring_in_7d`,
    [ctx.worldId]);
    return {
      window, current, prior: { start: previous[0], end: previous[1], ...prior }, changePercent,
      online: online(), inventory, work,
      notes: '进世界访客按 session_key 去重，在线仅当前 WS 进程。新增账号含联邦自动建户。对比时间整体前移相同天数，前期零值不算增幅。数据库字节数为当前整个库，不能推算历史增长。'
    };
  });

const traffic = read('stats', 'admin_traffic', '网站请求量、真人/常驻/爬虫及内部 IP 分类、逐日趋势，统计方式同后台。仅返回汇总。默认 7 天。',
  { days: { type: 'integer', enum: [1, 7, 30] } }, [], async ({ days = 7 }, ctx) => {
    let data;
    try {
      data = await require('../adminTrafficStats').readTraffic(days);
    } catch (error) {
      if (error.code === 'REFRESH_THROTTLED') return ctx.reject('正在汇总其他时间段，请稍后再试。');
      if (error.code === 'ENOENT') return ctx.reject('访问日志不可用，请查看 admin_visits 的进世界会话统计。');
      throw error;
    }
    const { rangeDays, logDaysCovered, logDays, startDate, endDate, generatedAt, retentionDays } = data;
    const summary = { rangeDays, logDaysCovered, logDays, startDate, endDate, generatedAt, retentionDays, timeZone: 'Asia/Shanghai' };
    if (!logDaysCovered) return { ...summary, available: false, notes: '没有覆盖该范围的访问日志，不能判定访问量为零。' };
    return {
      ...summary, available: true, requestsWithIp: data.requestsWithIp, composition: data.composition, dailyTrend: data.dailyTrend,
      notes: '有 IP 的请求含内部流量。分类按 IP 去重，真人按交互行为估计。日趋势排除内部 IP，machine 包括常驻和爬虫。仅统计有日志的日期，缺失日期不补零，今日未结束。聚合缓存最长 60 秒。'
    };
  });

const visits = read('stats', 'admin_visits', '逐日用户注册、进世界访客与会话、实时在线、游客/登录用户平均及中位停留秒数。',
  range, [], async (args, ctx) => {
    const { window, bounds } = period(args);
    const duration = await rows(ctx, `
      SELECT visitor_type, count(*)::int AS sessions, count(DISTINCT session_key)::int AS visitors,
        count(seconds)::int AS qualified_closed, round(avg(seconds))::int AS avg_seconds,
        round(percentile_cont(0.5) WITHIN GROUP (ORDER BY seconds))::int AS median_seconds
      FROM (SELECT visitor_type,session_key,
            CASE WHEN left_at <= $2::timestamptz AND duration_sec >= 10 THEN duration_sec END AS seconds
            FROM visitor_sessions WHERE ${during('entered_at')}) v
      GROUP BY visitor_type ORDER BY visitor_type`, bounds);
    const daily = await rows(ctx, `
      WITH v AS (
        SELECT (entered_at AT TIME ZONE 'Asia/Shanghai')::date AS day, count(*)::int AS sessions,
               count(DISTINCT session_key)::int AS visitors,
               count(DISTINCT session_key) FILTER (WHERE visitor_type='guest')::int AS guest_visitors,
               count(DISTINCT session_key) FILTER (WHERE visitor_type='user')::int AS user_visitors
        FROM visitor_sessions WHERE ${during('entered_at')} GROUP BY 1
      ), u AS (
        SELECT (created_at::timestamptz AT TIME ZONE 'Asia/Shanghai')::date AS day, count(*)::int AS new_accounts
        FROM users WHERE ${during('created_at')} GROUP BY 1
      )
      SELECT d.day::date::text AS day, coalesce(sessions,0) AS sessions, coalesce(visitors,0) AS visitors,
        coalesce(guest_visitors,0) AS guest_visitors, coalesce(user_visitors,0) AS user_visitors,
        coalesce(new_accounts,0) AS new_accounts
      FROM generate_series($1::timestamptz AT TIME ZONE 'Asia/Shanghai', $2::timestamptz AT TIME ZONE 'Asia/Shanghai', interval '1 day') d(day)
      LEFT JOIN v ON v.day=d.day::date LEFT JOIN u ON u.day=d.day::date ORDER BY 1`, bounds);
    return {
      window, online: online(), duration, daily,
      notes: '按进入日期统计，session_key 每日去重，跨日不可直接相加。停留仅纳入已结束且至少 10 秒的会话。在线仅当前 WS 进程，null 表示不可用。新增账号含联邦自动建户。'
    };
  });

const economy = read('economy', 'admin_economy', '按下单状态汇总金额和数量，查询奖池可用库存、预留、发放、使用、广告租期及主世界定时投放。不返回兑换码、付款标识或买家信息。',
  { ...range, ...paging }, [], async (args, ctx) => {
    const { window, bounds } = period(args);
    const orders = await rows(ctx, `
      SELECT status, count(*)::int AS orders, sum(quantity) AS units, sum(total_price) AS order_value
      FROM orders WHERE ${during('created_at')} GROUP BY status ORDER BY status LIMIT 30`, bounds);
    const rewards = await rows(ctx, `
      SELECT p.id, left(p.pool_name,100) AS pool_name,
        count(DISTINCT c.id) FILTER (WHERE NOT c.is_claimed AND (c.expires_at IS NULL OR c.expires_at > now())
          AND NOT EXISTS (SELECT 1 FROM world_drops d WHERE d.code_id=c.id AND NOT d.is_picked AND d.expires_at>now()))::int AS available,
        count(DISTINCT c.id) FILTER (WHERE NOT c.is_claimed AND c.expires_at <= now())::int AS expired_unclaimed,
        count(DISTINCT c.id) FILTER (WHERE c.is_claimed AND c.claimed_by IS NULL)::int AS reserved_or_unassigned,
        count(i.id) FILTER (WHERE ${during('i.acquired_at')})::int AS issued,
        count(i.id) FILTER (WHERE i.is_used AND ${during('i.used_at')})::int AS used
      FROM reward_pools p LEFT JOIN reward_codes c ON c.pool_id=p.id
      LEFT JOIN player_inventory i ON i.code_id=c.id
      GROUP BY p.id ORDER BY available ASC, p.id LIMIT $3 OFFSET $4`,
    [...bounds, (args.limit ?? 10) + 1, args.offset ?? 0]);
    const active = await one(ctx, `
      SELECT (SELECT count(*)::int FROM world_pickup_rules WHERE enabled) AS pickup_rules,
        (SELECT count(*)::int FROM world_pickups WHERE status='active' AND expires_at>now()) AS active_pickups,
        (SELECT count(*)::int FROM ad_slots WHERE is_active AND (rent_end IS NULL OR rent_end>now()) AND (rent_start IS NULL OR rent_start<=now())) AS current_ad_slots,
        (SELECT count(*)::int FROM ad_slots WHERE is_active AND rent_end BETWEEN now() AND now()+interval '7 days') AS expiring_in_7d`);
    return { window, orders, rewards: resultPage(args, rewards), active,
      notes: '订单金额按下单时间和当前状态汇总，不代表到账。奖池按可用库存升序分页，库存为当前值，发放与使用分别按入包时间和使用时间统计。' };
  });

module.exports = [overview, traffic, visits, economy, ...require('./operationsFederation'), ...require('./operationsSystem')];

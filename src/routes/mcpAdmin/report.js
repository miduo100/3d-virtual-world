'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { read, range, period, during, one, rows } = require('./operationsCore');

// The ordinary subscription route may grant a trial. Only read explicitly attributed records here.
const subscription = read('system', 'admin_subscription_status', '查询当前管理员在本站有明确世界归属的订阅到期时间和剩余天数。', {}, [],
  async (_, ctx) => {
    const record = await one(ctx, `
      SELECT expires_at AS "expiresAt", expires_at <= now() AS expired,
        GREATEST(0, CEIL(EXTRACT(EPOCH FROM expires_at - now()) / 86400))::int AS "remainingDays"
      FROM user_subscriptions
      WHERE world_id = $1 AND user_id::text = $2::text AND expires_at IS NOT NULL
      ORDER BY expires_at DESC LIMIT 1`, [ctx.worldId, ctx.adminId]);
    return record
      ? { available: true, ...record, notes: '仅核对本站当前管理员的时间有效期，不判断版本授权。' }
      : { available: false, notes: '没有明确归属本站和当前管理员的记录，无法判断是否到期。旧记录可能缺少世界标识。' };
  });

const usage = read('stats', 'admin_ai_usage', '近 1 至 30 天的 AI 调用量、重试、令牌消耗、耗时、失败率及错误类别。', range, [],
  async (args, ctx) => {
    const { window, bounds } = period(args);
    const summary = await one(ctx, `
      SELECT COUNT(*)::int AS calls, COUNT(*) FILTER (WHERE NOT ok)::int AS failures,
        ROUND(100.0 * COUNT(*) FILTER (WHERE NOT ok) / NULLIF(COUNT(*),0),2)::float AS "failurePercent",
        COALESCE(SUM(GREATEST(attempts-1,0)),0)::float AS retries,
        COALESCE(SUM(total_tokens),0)::float AS tokens, ROUND(AVG(latency_ms))::int AS "averageMs"
      FROM ai_call_log WHERE ${during('created_at')}`, bounds);
    // Never include arbitrary provider messages, prompt fragments or raw labels.
    const failures = await rows(ctx, `
      SELECT CASE
        WHEN error_code ~* '429|LIMIT|QUOTA' THEN 'rate_or_quota'
        WHEN error_code ~* 'TIMEOUT|TIMEDOUT|ABORT' THEN 'timeout'
        WHEN error_code ~* 'AUTH|401|403|KEY' THEN 'authorization'
        WHEN error_code ~* 'NETWORK|CONN|DNS|ENOTFOUND' THEN 'network'
        WHEN error_code ~* '5[0-9][0-9]|UPSTREAM' THEN 'upstream'
        WHEN error_code ~* 'INVALID|PARSE|FORMAT' THEN 'format'
        ELSE 'unclassified' END AS category,
        COUNT(*)::int AS calls, MAX(created_at) AS "lastFailedAt"
      FROM ai_call_log WHERE NOT ok AND ${during('created_at')}
      GROUP BY 1 ORDER BY calls DESC, category`, bounds);
    return { window, summary, failures, notes: '仅统计本站 AI 调用账本。重试另计，失败按最终状态统计，类别由错误码推断。无调用时失败率为空。' };
  });

const queue = read('stats', 'admin_work_queue', '汇总本站待审宠物、联邦、建设、失败生成任务及本客户端等待对话确认的修改数量。', {}, [],
  async (_, ctx) => {
    const counts = await one(ctx, `
      SELECT now() AS "asOf",
        (SELECT COUNT(*)::int FROM pet_profiles WHERE origin_pet_id IS NULL AND status='pending') AS "localPets",
        (SELECT COUNT(*)::int FROM pending_trust_requests WHERE status='pending') AS federation,
        (SELECT COUNT(*)::int FROM world_approvals WHERE world_id=$1 AND decision='pending'
          AND (expires_at IS NULL OR expires_at>now())) AS "worldApprovals",
        (SELECT COUNT(*)::int FROM world_build_missions WHERE world_id=$1 AND origin='mcp_build' AND status='draft') AS "constructionRequests",
        (SELECT COUNT(*)::int FROM world_gen3d_jobs WHERE world_id=$1 AND status='failed') AS "failedModels",
        (SELECT COUNT(*)::int FROM world_sfx_jobs WHERE status='failed') AS "failedSounds",
        (SELECT COUNT(*)::int FROM world_build_missions WHERE world_id=$1 AND status='failed') AS "failedBuilds",
        (SELECT COUNT(*)::int FROM mcp_admin_approvals WHERE token_id=$2 AND status='pending'
          AND expires_at>now()) AS "thisClientApprovals"`, [ctx.worldId, ctx.tokenId]);
    return { ...counts, notes: '仅计本地宠物，不含跨世界访客。建设委托为 MCP 草稿。失败数为当前仍标记失败的全部任务。thisClientApprovals 只统计本客户端未过期、仍在等待对话确认的修改。' };
  });

const publicRoot = path.resolve(__dirname, '../../../public');
const roots = { uploads: 'uploads', models: 'models/uploaded', geometry: 'uploaded', audio: 'audio', works: 'scenes' };
const limits = { maxEntries: 30000, maxDepth: 16, maxMs: 3500, cacheSeconds: 120 };
let cached, inFlight;

// Fixed roots only. Never traverse a link, even when a parent of a configured root is a link.
async function storageSnapshot() {
  const start = Date.now();
  const groups = Object.fromEntries([...Object.keys(roots), 'uploadedSounds'].map(key => [key, { files: 0, bytes: 0 }]));
  const missing = [];
  let inspected = 0, errors = 0, skippedLinks = 0, truncated = false;
  async function scan(directory, category, depth) {
    if (depth > limits.maxDepth) { truncated = true; return; }
    const handle = await fs.opendir(directory);
    for await (const entry of handle) {
      if (inspected >= limits.maxEntries || Date.now() - start >= limits.maxMs) { truncated = true; break; }
      inspected++;
      const filename = path.join(directory, entry.name);
      try {
        const stat = await fs.lstat(filename);
        if (stat.isSymbolicLink()) { skippedLinks++; continue; }
        if (stat.isDirectory()) {
          const sounds = category === 'uploads' && filename === path.join(publicRoot, 'uploads', 'character-templates', 'sounds');
          await scan(filename, sounds ? 'uploadedSounds' : category, depth + 1);
        } else if (stat.isFile()) {
          groups[category].files++;
          groups[category].bytes += stat.size;
        }
      } catch { errors++; }
    }
  }
  for (const [category, relative] of Object.entries(roots)) {
    let dir = publicRoot;
    try {
      for (const part of ['', ...relative.split('/')]) {
        dir = path.join(dir, part);
        const stat = await fs.lstat(dir);
        if (stat.isSymbolicLink()) { skippedLinks++; dir = null; break; }
        if (!stat.isDirectory()) { errors++; dir = null; break; }
      }
      if (dir) await scan(dir, category, 0);
    } catch (error) {
      if (error.code === 'ENOENT') missing.push(category);
      else errors++;
    }
  }
  const totals = { files: 0, bytes: 0 };
  for (const group of Object.values(groups)) {
    totals.files += group.files;
    totals.bytes += group.bytes;
  }
  return { measuredAt: new Date().toISOString(), groups, totals, limits, missing, skippedLinks, errors, truncated,
    complete: !truncated && !errors && !skippedLinks && !missing.length,
    notes: '按文件逻辑字节统计上传资源、上传模型、几何文件、内置音频、作品及单列的上传音效。跳过链接。结果不完整时仅表示已扫描部分，不代表全盘占用。' };
}
const storage = read('maintenance', 'admin_storage_usage', '汇总本站上传资源、模型、声音、作品的文件数量与字节数。最多缓存两分钟，不提供文件路径。', {}, [],
  async () => {
    if (cached && Date.now() - Date.parse(cached.measuredAt) < limits.cacheSeconds * 1000) return cached;
    if (!inFlight) inFlight = storageSnapshot().then(value => (cached = value)).finally(() => { inFlight = null; });
    return inFlight;
  });

module.exports = [subscription, usage, queue, storage];

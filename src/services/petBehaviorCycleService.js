/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * petBehaviorCycleService.js —— 宠物行为阶段轮播调度（照 weatherCycleService.js）
 *
 * 宠物在世界里不是一直随机散跑，而是全服按时间切成若干「行为阶段」循环：
 *   free（散落）→ groups（三三两两）→ gather（聚集）→ free …
 * 到点由本服务切下一段、写回 DB 并 broadcastToAll({type:'PET_BEHAVIOR_CHANGE'})，
 * 客户端以广播为准，新进世界从 GET /api/pets/world 的 behavior 拿当前阶段。
 *
 * 配置存 game_config(key='pet_behavior_cycle')：
 *   { enabled, randomOrder, roamRadius, phases:[{key,name,type,duration_min,gather_x,gather_z,groups_min,groups_max}],
 *     current_phase_key, last_switch_at }
 *
 * roam（全世界逛）：进入该阶段时把宠物坐标一次性重铺到以漫游中心为圆心、roamRadius 为半径的
 *   圆内（均匀撒开），之后就近慢逛；roamRadius 后台可调（默认 400m，clamp 20~1000m，
 *   1000 = 世界半边长上限，不越界）。远处宠物只是坐标、按 <60m 唤醒渲染，故铺开零性能成本。
 *
 * 计时口径（与天气一致）：
 *   - 后台由关→开时重置 last_switch_at，第一次切换在一个完整间隔之后；
 *   - 老配置没有锚点时只补锚点不立刻切；
 *   - 服务重启后锚点在 DB，不重置节奏。
 */

const { query } = require('../database/db');

const TICK_MS = 60 * 1000; // 轮询粒度 60s（最坏延迟 1 分钟，换来抗重启 + 零状态）

let _timer = null;
let _ticking = false;
// 旧库首次 tick 落库前，所有观察者使用同一个阶段起点。
const initialAnchor = new Date().toISOString();

const PHASE_TYPES = ['free', 'groups', 'gather', 'roam'];
const ROAM_RADIUS_DEFAULT = 400;
const ROAM_RADIUS_MIN = 20;
const ROAM_RADIUS_MAX = 1000; // 世界 ±1000m 半边长，到边即止
// 聚集容量分层：以聚集点（缺省零点）为圆心、gatherRadius 内最多 gatherMax 只，
// 超出的往外散到圈外，避免可见范围（60m）内堆成一坨
const GATHER_MAX_DEFAULT = 60;
const GATHER_MAX_MIN = 1;
const GATHER_MAX_MAX = 60;          // 与同屏渲染上限 MAX_RENDER=60 对齐
const GATHER_RADIUS_DEFAULT = 60;   // 与玩家可见/唤醒半径 60m 对齐
const GATHER_RADIUS_MIN = 10;
const GATHER_RADIUS_MAX = 60;       // 不超过可见半径，保证圈内全在唤醒范围内

/** 默认配置（后台未配过时兜底） */
function defaultConfig() {
  return {
    enabled: true,
    randomOrder: false,
    roamRadius: ROAM_RADIUS_DEFAULT,
    gatherMax: GATHER_MAX_DEFAULT,
    gatherRadius: GATHER_RADIUS_DEFAULT,
    phases: [
      { key: 'free', name: '散落', type: 'free', duration_min: 15 },
      { key: 'groups', name: '三三两两', type: 'groups', duration_min: 15, groups_min: 2, groups_max: 4 },
      { key: 'gather', name: '聚集', type: 'gather', duration_min: 10, gather_x: null, gather_z: null },
      { key: 'roam', name: '全世界逛', type: 'roam', duration_min: 15 }
    ],
    current_phase_key: 'free',
    last_switch_at: null
  };
}

/** 归一化：只保留白名单字段，补全缺失默认值，夹住非法时长 */
function normalize(cfg) {
  const base = defaultConfig();
  const c = Object.assign(base, cfg || {});
  c.enabled = c.enabled !== false;
  c.randomOrder = c.randomOrder === true;
  const rr = Number(c.roamRadius);
  c.roamRadius = Number.isFinite(rr) ? Math.min(ROAM_RADIUS_MAX, Math.max(ROAM_RADIUS_MIN, rr)) : ROAM_RADIUS_DEFAULT;
  const gm = Number(c.gatherMax);
  c.gatherMax = Number.isFinite(gm) ? Math.min(GATHER_MAX_MAX, Math.max(GATHER_MAX_MIN, Math.round(gm))) : GATHER_MAX_DEFAULT;
  const gr = Number(c.gatherRadius);
  c.gatherRadius = Number.isFinite(gr) ? Math.min(GATHER_RADIUS_MAX, Math.max(GATHER_RADIUS_MIN, gr)) : GATHER_RADIUS_DEFAULT;
  if (!Array.isArray(c.phases) || c.phases.length === 0) c.phases = base.phases;
  c.phases = c.phases
    .filter(p => p && PHASE_TYPES.includes(p.type))
    .map(p => ({
      key: String(p.key || p.type),
      name: String(p.name || p.type),
      type: p.type,
      duration_min: clampDuration(p.duration_min),
      gather_x: p.type === 'gather' && p.gather_x != null && p.gather_x !== '' && Number.isFinite(Number(p.gather_x)) ? Number(p.gather_x) : null,
      gather_z: p.type === 'gather' && p.gather_z != null && p.gather_z !== '' && Number.isFinite(Number(p.gather_z)) ? Number(p.gather_z) : null,
      groups_min: p.type === 'groups' ? clampInt(p.groups_min, 2, 10, 2) : null,
      groups_max: p.type === 'groups' ? clampInt(p.groups_max, 2, 10, 4) : null
    }));
  if (c.phases.length === 0) c.phases = base.phases;
  if (!c.phases.some(p => p.key === c.current_phase_key)) c.current_phase_key = c.phases[0].key;
  return c;
}

function clampDuration(v) {
  const n = parseInt(v, 10);
  if (!Number.isFinite(n)) return 15;
  return Math.min(120, Math.max(0, n)); // 后台验收会调到分钟级小值；0 表示"一到点就切"
}
function clampInt(v, min, max, dflt) {
  const n = parseInt(v, 10);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(max, Math.max(min, n));
}

async function loadConfig() {
  const r = await query("SELECT config_value FROM game_config WHERE config_key = 'pet_behavior_cycle'");
  if (!r.rows.length) return null;
  try {
    return JSON.parse(r.rows[0].config_value);
  } catch (e) {
    console.warn('[PetBehavior] 配置 JSON 解析失败，本轮跳过:', e.message);
    return null;
  }
}

async function persistConfig(cfg) {
  await query(
    `INSERT INTO game_config (config_key, config_value, updated_at)
     VALUES ('pet_behavior_cycle', $1, NOW())
     ON CONFLICT (config_key) DO UPDATE SET config_value = $1, updated_at = NOW()`,
    [JSON.stringify(cfg)]
  );
}

/** 读取（并惰性落库默认配置）当前生效配置。返回 normalize 后的对象。 */
async function ensureConfig() {
  let raw = await loadConfig();
  if (!raw) {
    raw = defaultConfig();
    await persistConfig(raw).catch(() => {});
  }
  return normalize(raw);
}

/** 世界出生点（聚集点缺省时用它；容错回 0,0） */
async function getSpawnPoint(runQuery = query) {
  try {
    const r = await runQuery("SELECT config_value FROM system_config WHERE config_key = 'world_spawn_point' LIMIT 1");
    if (r.rows.length) {
      const v = typeof r.rows[0].config_value === 'string' ? JSON.parse(r.rows[0].config_value) : r.rows[0].config_value;
      if (v && Number.isFinite(Number(v.x)) && Number.isFinite(Number(v.z))) {
        return { x: Number(v.x), z: Number(v.z) };
      }
    }
  } catch (_) {}
  return { x: 0, z: 0 };
}

/** 聚集点解析：阶段配了坐标用配的，否则用世界出生点 */
async function resolveGatherPoint(phase) {
  if (phase.type !== 'gather') return null;
  if (Number.isFinite(phase.gather_x) && Number.isFinite(phase.gather_z)) {
    return { x: Number(phase.gather_x), z: Number(phase.gather_z) };
  }
  return getSpawnPoint();
}

/**
 * 给 /api/pets/world 与后台用的当前阶段快照。
 * 返回 { phaseKey, phaseType, name, since, nextSwitchAt, gather, cfg }
 */
async function behaviorSnapshot(cfg) {
  const phases = cfg.phases;
  const cur = phases.find(p => p.key === cfg.current_phase_key) || phases[0];

  let since = null;
  let nextSwitchAt = null;
  if (cfg.enabled) {
    const anchor = Date.parse(cfg.last_switch_at || initialAnchor) || Date.parse(initialAnchor);
    since = new Date(anchor).toISOString();
    const durMs = clampDuration(cur.duration_min) * 60 * 1000;
    nextSwitchAt = new Date(anchor + durMs).toISOString();
  }

  let gather = null;
  if (cur.type === 'gather') gather = await resolveGatherPoint(cur);
  const roamCenter = await getSpawnPoint();

  return {
    motionVersion: 1,
    previous: cfg.enabled ? cfg.previous || null : null,
    groupsMin: cur.groups_min,
    groupsMax: cur.groups_max,
    phaseKey: cur.key,
    phaseType: cur.type,
    name: cur.name || cur.type,
    since,
    nextSwitchAt,
    gather,
    roamRadius: cfg.roamRadius,
    roamCenter,
    gatherMax: cfg.gatherMax,
    gatherRadius: cfg.gatherRadius,
    cfg: {
      enabled: cfg.enabled,
      randomOrder: cfg.randomOrder,
      roamRadius: cfg.roamRadius,
      gatherMax: cfg.gatherMax,
      gatherRadius: cfg.gatherRadius,
      phases: cfg.phases.map(p => ({ ...p }))
    }
  };
}

async function getBehaviorState() {
  return behaviorSnapshot(await ensureConfig());
}

async function saveConfig(cfg) {
  // 后台只修改参数时沿用交接点，重新启用轮换时开始新路线。
  if (cfg.enabled && !cfg.previous) {
    const prev = await loadConfig();
    if (prev?.enabled && cfg.last_switch_at === prev.last_switch_at) cfg.previous = prev.previous;
  }
  await persistConfig(cfg);
  try {
    const { cfg: settings, ...payload } = await behaviorSnapshot(cfg);
    require('../websocket/wsServer').broadcastToAll({ type: 'PET_BEHAVIOR_CHANGE', payload });
  } catch (e) {
    console.warn('[PetBehavior] 广播失败，将通过轮询同步:', e.message);
  }
}

/** 切到下一阶段（不立即广播由调用方决定；tick 里调用时广播） */
function pickNext(cfg, currentKey) {
  const idx = cfg.phases.findIndex(p => p.key === currentKey);
  let next;
  if (cfg.randomOrder && cfg.phases.length > 1) {
    const pool = cfg.phases.filter(p => p.key !== currentKey);
    next = pool[Math.floor(Math.random() * pool.length)];
  } else {
    next = cfg.phases[(idx + 1) % cfg.phases.length];
  }
  return next;
}

async function tick() {
  if (_ticking) return;
  _ticking = true;
  try {
    let cfg = await ensureConfig();
    if (!cfg.enabled) return;

    const cur = cfg.phases.find(p => p.key === cfg.current_phase_key) || cfg.phases[0];
    const durMs = clampDuration(cur.duration_min) * 60 * 1000;
    const now = Date.now();
    const anchor = Date.parse(cfg.last_switch_at || '') || 0;

    // 老配置没有锚点：只补锚点，不立刻切
    if (!anchor) {
      cfg.last_switch_at = initialAnchor;
      await persistConfig(cfg);
      console.log(`[PetBehavior] 已建立计时锚点，下次切换约在 ${new Date(now + durMs).toLocaleString()}`);
      return;
    }

    if (now - anchor < durMs) return; // 还没到点

    const next = pickNext(cfg, cur.key);
    // 只留上个阶段的运动参数，供新入场的浏览器重建交接点。
    const { previous, cfg: oldSettings, ...lastPhase } = await behaviorSnapshot(cfg);
    cfg.previous = lastPhase;
    cfg.current_phase_key = next.key;
    cfg.last_switch_at = new Date(now).toISOString();
    await saveConfig(cfg);

    console.log(`[PetBehavior] 阶段切换: ${cur.type} → ${next.type}（下次约 ${new Date(now + clampDuration(next.duration_min) * 60 * 1000).toLocaleTimeString()}）`);
  } finally {
    _ticking = false;
  }
}

function startPetBehaviorCycle() {
  if (_timer) return;
  _timer = setInterval(() => {
    tick().catch(e => console.warn('[PetBehavior] 轮询异常（不影响主服务）:', e.message));
  }, TICK_MS);
  if (typeof _timer.unref === 'function') _timer.unref();

  const first = setTimeout(() => {
    tick().catch(e => console.warn('[PetBehavior] 首次检查异常:', e.message));
  }, 20000);
  if (typeof first.unref === 'function') first.unref();

  console.log(`[PetBehavior] 宠物行为阶段轮播已启动（每 ${TICK_MS / 1000}s 检查一次）`);
}

module.exports = {
  startPetBehaviorCycle,
  getBehaviorState,
  ensureConfig,
  saveConfig,
  getSpawnPoint,
  normalize,
  ROAM_RADIUS_DEFAULT,
  ROAM_RADIUS_MIN,
  ROAM_RADIUS_MAX,
  GATHER_MAX_DEFAULT,
  GATHER_MAX_MIN,
  GATHER_MAX_MAX,
  GATHER_RADIUS_DEFAULT,
  GATHER_RADIUS_MIN,
  GATHER_RADIUS_MAX,
  tick,
  normalize,
  PHASE_TYPES
};

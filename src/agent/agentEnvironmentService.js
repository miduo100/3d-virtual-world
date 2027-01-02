'use strict';

const { query } = require('../database/db');
const { resolveSky, DEFAULT_SKY } = require('../services/skyResolver');

const WEATHER = { clear: '晴天', rain: '雨天', snow: '雪天', fog: '大雾', storm: '雷暴' };
// 与 public/js/weatherSurfaces.js 的效果目标一致。客户端会渐变，不能据此宣称某处积雪深度。
const SURFACE = { snow: '积雪', rain: '湿润', storm: '湿润' };
const CACHE_MS = 1000;
let cached, reading, expiresAt = 0;

// 与世界页 setWeather 相同的 0–100 设置值。风力没有物理单位。
function percent(value, fallback) {
  const n = Number(value ?? fallback);
  return Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : null;
}

async function readEnvironment() {
  const { rows } = await query("SELECT config_value FROM game_config WHERE config_key = 'world_weather'");
  // 全新世界尚无记录时使用 WORLD_STATE 的默认值。读取失败或损坏则不推测天气。
  const cfg = rows.length ? JSON.parse(rows[0].config_value) : { type: 'clear' };
  if (typeof cfg?.type !== 'string' || !Object.hasOwn(WEATHER, cfg.type)) return null;
  const autoCycle = cfg.auto_cycle === true;
  // 天空可能随天气联动或已改名，不能直接读保存时的 cfg.sky 快照。
  const sky = await resolveSky(cfg) || DEFAULT_SKY;
  return {
    weather: {
      type: cfg.type, label: WEATHER[cfg.type],
      intensity: percent(cfg.intensity, 50), wind: percent(cfg.wind, 20),
      autoCycle,
      cycleIntervalMinutes: autoCycle ? Math.min(120, Math.max(5, parseInt(cfg.cycle_interval, 10) || 30)) : null
    },
    sky: {
      kind: sky.kind, name: sky.name,
      // 与 SkyManager.applyFogCover 一致。天空预设名称不能当作世界时钟。
      fogCovered: cfg.type === 'fog' || cfg.type === 'storm'
    },
    surfaceEffect: SURFACE[cfg.type] || null,
    observedAt: new Date().toISOString()
  };
}

// 同一世界的并发观察合用一次读取，复用时保留真实采样时间。
async function getEnvironment() {
  if (Date.now() < expiresAt) return cached;
  if (reading) return reading;
  reading = readEnvironment().catch(() => null);
  cached = await reading;
  expiresAt = Date.now() + CACHE_MS;
  reading = null;
  return cached;
}

function formatEnvironment(env) {
  const w = env?.weather;
  if (!w || !Object.hasOwn(WEATHER, w.type)) return '【世界环境】天气未知，暂时无法读取。';
  const parts = [WEATHER[w.type]];
  if (w.type !== 'clear' && Number.isFinite(w.intensity)) parts.push('强度 ' + w.intensity + '%');
  if (Number.isFinite(w.wind)) parts.push('风力 ' + w.wind + '%');
  if (env.surfaceEffect) parts.push('地表效果 ' + env.surfaceEffect);
  if (env.sky?.name) {
    const name = JSON.stringify(env.sky.name).replace(/[\u0085\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, ' ');
    parts.push('天空预设 ' + name + (env.sky.fogCovered ? '（被雾遮蔽）' : ''));
  }
  parts.push(w.autoCycle ? '约每 ' + w.cycleIntervalMinutes + ' 分钟随机切换' : '自动切换关闭');
  parts.push('采样于 ' + env.observedAt);
  return '【世界环境】' + parts.join('，') + '。';
}

module.exports = { getEnvironment, formatEnvironment };

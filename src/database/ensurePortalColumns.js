/**
 * portals 表列懒迁移（幂等，进程内只执行一次）
 *
 * 覆盖三处历史缺口，老库升级代码后第一次建门时自动补齐，无需手工跑 SQL：
 *  1. show_in_list       —— 是否在玩家端"现有传送门列表"中显示（世界内模型渲染与传送不受影响）
 *  2. target_world_name  —— 跨服门的目标世界名称（后台列表与玩家端展示用，之前根本没落库）
 *  3. target_position    —— 放宽为可空：跨服门的「出生点模式」用 NULL 表达
 *                          （NULL = 落到目标世界自己的 world_spawn_point）
 */
const { query } = require('./db');

let ensured = false;

async function ensurePortalColumns() {
  if (ensured) return;
  try {
    await query(
      'ALTER TABLE portals ADD COLUMN IF NOT EXISTS show_in_list BOOLEAN DEFAULT TRUE'
    );
    await query(
      'ALTER TABLE portals ADD COLUMN IF NOT EXISTS target_world_name VARCHAR(100)'
    );
    await query(
      'ALTER TABLE portals ALTER COLUMN target_position DROP NOT NULL'
    );
    // Existing worlds can run add_portal_localization.sql to seed matching
    // translations. Startup never changes the user's original text or drafts.
    await query(`ALTER TABLE portals
      ADD COLUMN IF NOT EXISTS source_locale varchar(5),
      ADD COLUMN IF NOT EXISTS translations jsonb NOT NULL DEFAULT '{}'::jsonb`);
    ensured = true;
  } catch (error) {
    console.error('[portals] 列迁移失败:', error.message);
  }
}

// 兼容旧调用名（src/routes/admin.js 里用的是这个）
const ensureShowInListColumn = ensurePortalColumns;

module.exports = { ensurePortalColumns, ensureShowInListColumn };

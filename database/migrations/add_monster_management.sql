-- 怪物活动时段、重生和移动。只扩展列，保留旧怪的生死、血量、位置和原有路线。
-- 部分由 init.sql 创建的库没有 move_range / patrol_mode / patrol_path。
ALTER TABLE monsters
  ADD COLUMN IF NOT EXISTS move_range DOUBLE PRECISION DEFAULT 10,
  ADD COLUMN IF NOT EXISTS patrol_mode VARCHAR(20) DEFAULT 'random',
  ADD COLUMN IF NOT EXISTS patrol_path JSONB,
  ADD COLUMN IF NOT EXISTS motion_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS enabled BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS schedule_mode TEXT NOT NULL DEFAULT 'always' CHECK (schedule_mode IN ('always', 'window', 'daily')),
  ADD COLUMN IF NOT EXISTS starts_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS ends_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS daily_start TEXT,
  ADD COLUMN IF NOT EXISTS daily_end TEXT,
  ADD COLUMN IF NOT EXISTS round_started_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS respawn_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS kill_count INTEGER NOT NULL DEFAULT 0;

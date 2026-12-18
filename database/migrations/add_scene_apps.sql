-- ============================================================
-- AI 游戏接入（2026-12-15）：场景注册表 + 存档 + 排行榜 + 共享数据
-- 设计：一套部署内可上传多个游戏场景，同一时间只有一个「首页运行」项
--       （首页运行项存 world_config.active_scene：'genesis' 或某个 slug，默认 genesis）
-- 所有语句幂等（IF NOT EXISTS），可重复执行。
-- ============================================================

CREATE TABLE IF NOT EXISTS scene_apps (
  app_id     text PRIMARY KEY,
  slug       text UNIQUE NOT NULL,
  name       text NOT NULL,
  auth_mode  text NOT NULL DEFAULT 'guestAllowed'
             CHECK (auth_mode IN ('required', 'guestAllowed', 'none')),
  enabled    boolean NOT NULL DEFAULT true,
  entry      text NOT NULL DEFAULT 'index.html',
  meta       jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT NOW(),
  updated_at timestamptz NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS scene_saves (
  app_id     text NOT NULL,
  user_id    text NOT NULL,
  slot       text NOT NULL,
  data       jsonb NOT NULL,
  bytes      integer NOT NULL DEFAULT 0,
  version    integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT NOW(),
  PRIMARY KEY (app_id, user_id, slot)
);

CREATE TABLE IF NOT EXISTS scene_scores (
  id         bigserial PRIMARY KEY,
  app_id     text NOT NULL,
  board      text NOT NULL DEFAULT 'default',
  user_id    text NOT NULL,
  name       text,
  score      double precision NOT NULL,
  meta       jsonb NOT NULL DEFAULT '{}',
  period_day date NOT NULL DEFAULT CURRENT_DATE,
  created_at timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_scene_scores_top
  ON scene_scores (app_id, board, period_day, score DESC);

CREATE TABLE IF NOT EXISTS scene_shared (
  app_id     text NOT NULL,
  key        text NOT NULL,
  value      jsonb NOT NULL,
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT NOW(),
  PRIMARY KEY (app_id, key)
);

COMMENT ON TABLE scene_apps  IS 'AI 游戏接入：已登记的场景/游戏（slug 唯一，enabled 控制可用）';
COMMENT ON TABLE scene_saves IS 'AI 游戏接入：云存档（按 app_id + user_id + slot 隔离）';
COMMENT ON TABLE scene_scores IS 'AI 游戏接入：排行榜提交记录（period_day 供日榜聚合）';
COMMENT ON TABLE scene_shared IS 'AI 游戏接入：世界级共享数据（留言板/共享物件/幽灵）';

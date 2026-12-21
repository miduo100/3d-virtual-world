-- ============================================================
-- AI 场景适配（P2.5 管理台）2026-12-19：
--   场景体检留痕 / 进出流水 / 日聚合指标
-- 全部幂等（IF NOT EXISTS / ADD COLUMN IF NOT EXISTS），可重复执行。
-- ============================================================

-- ① 体检留痕（无头浏览器体检结果，按 slug 记历史）
CREATE TABLE IF NOT EXISTS scene_health_reports (
  id         bigserial PRIMARY KEY,
  slug       text NOT NULL,
  hard_pass  boolean NOT NULL,
  checks     jsonb NOT NULL DEFAULT '[]',   -- [{name, pass, detail, ms}]
  metrics    jsonb NOT NULL DEFAULT '{}',   -- 告知项：首屏/fps/drawcall/体积…
  created_at timestamptz NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_scene_health_slug ON scene_health_reports (slug, created_at DESC);

-- ② 进出流水（进门 → 离开；回流率 / 同场峰值在这里埋）
CREATE TABLE IF NOT EXISTS scene_arrivals (
  id                bigserial PRIMARY KEY,
  slug              text NOT NULL,
  user_id           text,
  portal_id         uuid,
  entered_at        timestamptz NOT NULL DEFAULT NOW(),
  left_at           timestamptz,
  returned_to_world boolean NOT NULL DEFAULT false,
  peak_players      int NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_scene_arrivals_slug ON scene_arrivals (slug, entered_at DESC);

-- ③ 日聚合指标（按 slug+day 汇总，供「数据」页签）
CREATE TABLE IF NOT EXISTS scene_metrics_daily (
  slug                 text NOT NULL,
  day                  date NOT NULL,
  entries              int NOT NULL DEFAULT 0,
  returns              int NOT NULL DEFAULT 0,
  multiplayer_sessions int NOT NULL DEFAULT 0,
  unique_users         int NOT NULL DEFAULT 0,
  PRIMARY KEY (slug, day)
);

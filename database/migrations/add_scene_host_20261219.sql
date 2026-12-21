-- ============================================================
-- AI 场景适配（Scene Host）2026-12-19：
--   scene_apps：manifest 快照 + 体检摘要 + 运营状态
--   portals   ：指向本地场景（portal_type='scene' + target_scene_slug）
-- 全部 ADD COLUMN IF NOT EXISTS，可重复执行；不重建、不改类型。
-- ============================================================

ALTER TABLE scene_apps ADD COLUMN IF NOT EXISTS manifest jsonb;   -- 解析后的 genesis.scene.json 快照
ALTER TABLE scene_apps ADD COLUMN IF NOT EXISTS health jsonb;     -- 最近一次体检摘要（本期只建列，体检后置）
ALTER TABLE scene_apps ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'draft'
  CHECK (status IN ('draft', 'published', 'offline'));

ALTER TABLE portals ADD COLUMN IF NOT EXISTS target_scene_slug text; -- portal_type='scene' 时指向的场景 slug

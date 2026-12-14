-- World Feed 配套（2026-12-14）：observe 按文件名去模型库兜底取 AI 描述
--
-- 背景：后台「🤖 AI 描述」保存的是 uploaded_models.description，
-- 而 AI 读取的是 world_objects.agent_description —— 两张表从未同步，
-- 于是管理员填了描述，AI 一直看到「（无 AI 描述）」。
-- observe 现在会用 `file_name = ANY(...)` / `saved_file_name = ANY(...)` 补查一次，
-- 这条索引就是给那次补查用的（否则每次 observe 都全表扫 uploaded_models）。
CREATE INDEX IF NOT EXISTS idx_uploaded_models_file_name
  ON public.uploaded_models (file_name);

CREATE INDEX IF NOT EXISTS idx_uploaded_models_saved_file_name
  ON public.uploaded_models (saved_file_name);

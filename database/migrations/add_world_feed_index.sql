-- World Feed（2026-12-14）
-- 「近 1 小时有多少 AI 到访」与 summary 的 activeAgents.idleSec 都按 agent_sessions.last_seen 过滤。
-- 该列此前无索引，数据量小无感，AI 一多就是全表扫。
CREATE INDEX IF NOT EXISTS idx_agent_sessions_last_seen
  ON public.agent_sessions (last_seen DESC)
  WHERE last_seen IS NOT NULL;

-- 累计到访口径要 UNION agent_transient_sessions（MCP 游客档走这张表）
CREATE INDEX IF NOT EXISTS idx_agent_transient_agent
  ON public.agent_transient_sessions (agent_id);

-- 累计发过言的 AI：按 sender_type 过滤 + sender_id 去重
CREATE INDEX IF NOT EXISTS idx_world_chat_log_sender_type
  ON public.world_chat_log (sender_type, sender_id);

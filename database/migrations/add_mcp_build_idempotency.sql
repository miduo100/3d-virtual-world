-- add_mcp_build_idempotency.sql
-- MCP 玩法（P5-a）幂等去重表（2026-12-16）
-- 背景：gameplay 动词走 executor.execute，但 MCP 工具层没传 planStepId，executor 幂等不生效；
--      同参数调两次 create_task 会重复建（已实测）。故在工具层加 requestId 去重。
-- 边界：只增不改；IF NOT EXISTS（幂等）；UNIQUE(world_id, request_id) 保证幂等。

CREATE TABLE IF NOT EXISTS mcp_build_idempotency (
  id         bigserial PRIMARY KEY,
  world_id   varchar(100) NOT NULL,
  request_id varchar(120) NOT NULL,
  tool       varchar(50)  NOT NULL,
  result     jsonb,
  created_at timestamptz  NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_mcp_build_idempotency_key
  ON mcp_build_idempotency (world_id, request_id);

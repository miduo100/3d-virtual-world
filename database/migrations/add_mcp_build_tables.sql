-- add_mcp_build_tables.sql
-- MCP 搭建接管（/mcp/build）P0 所需四张表（2026-12-16）
-- 边界：只增不改；全部 IF NOT EXISTS（幂等）；既有表不加列。
-- 说明见 docs/MCP-接管搭建-开发规划.md 第 4.3 / 10.1④ 节。

-- ① builder token：世界创建者 AI 的身份凭证（前缀 agt_，一世界可多把）
--    只存 sha256 哈希 + 前缀，明文只在签发时回显一次。
CREATE TABLE IF NOT EXISTS world_agent_tokens (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  world_id     varchar(100) NOT NULL,
  name         varchar(120) NOT NULL,
  role         varchar(30)  NOT NULL DEFAULT 'owner',
  scopes       text[]       NOT NULL DEFAULT '{}',
  token_hash   varchar(255) NOT NULL,
  token_prefix varchar(40)  NOT NULL,
  status       varchar(20)  NOT NULL DEFAULT 'active',
  expires_at   timestamptz,
  last_used_at timestamptz,
  usage_count  integer      NOT NULL DEFAULT 0,
  revoked_at   timestamptz,
  created_at   timestamptz  NOT NULL DEFAULT now(),
  created_by   varchar(120)
);

CREATE INDEX IF NOT EXISTS idx_world_agent_tokens_world
  ON world_agent_tokens (world_id, status);
CREATE INDEX IF NOT EXISTS idx_world_agent_tokens_prefix
  ON world_agent_tokens (token_prefix);

-- ② draft 主体：一次"暂存→发布→回滚"会话（TTL 30 分钟）
CREATE TABLE IF NOT EXISTS mcp_build_drafts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  world_id      varchar(100) NOT NULL,
  token_id      uuid,
  status        varchar(20)  NOT NULL DEFAULT 'open',
  op_count      integer      NOT NULL DEFAULT 0,
  summary       jsonb        NOT NULL DEFAULT '{}',
  created_at    timestamptz  NOT NULL DEFAULT now(),
  updated_at    timestamptz  NOT NULL DEFAULT now(),
  expires_at    timestamptz  NOT NULL,
  published_at  timestamptz,
  rolledback_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_mcp_build_drafts_world
  ON mcp_build_drafts (world_id, status, expires_at);

-- ③ draft 操作清单：多步累积，按 seq 原子生效；requestId 幂等（唯一约束）
CREATE TABLE IF NOT EXISTS mcp_build_draft_ops (
  id         bigserial PRIMARY KEY,
  draft_id   uuid NOT NULL REFERENCES mcp_build_drafts(id) ON DELETE CASCADE,
  seq        integer NOT NULL,
  tool       varchar(40)  NOT NULL,
  request_id varchar(120),
  args       jsonb NOT NULL,
  undo       jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (draft_id, request_id)
);

CREATE INDEX IF NOT EXISTS idx_mcp_build_draft_ops_draft
  ON mcp_build_draft_ops (draft_id, seq);

-- ④ 审计：所有 builder 写操作（token 只记 prefix，绝不整串）
CREATE TABLE IF NOT EXISTS mcp_build_audit (
  id           bigserial PRIMARY KEY,
  world_id     varchar(100) NOT NULL,
  token_id     uuid,
  token_prefix varchar(40),
  tool         varchar(40)  NOT NULL,
  request_id   varchar(120),
  action       varchar(20)  NOT NULL,
  summary      jsonb NOT NULL DEFAULT '{}',
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_mcp_build_audit_world
  ON mcp_build_audit (world_id, created_at);

-- 双协议入口与跨世界登录。已有世界保留原始地址，下一轮状态检查填充入口。
ALTER TABLE trusted_worlds ADD COLUMN IF NOT EXISTS entrypoints JSONB;
CREATE TABLE IF NOT EXISTS federation_arrivals (
  code_hash TEXT PRIMARY KEY,
  proof TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS federation_arrivals_exp ON federation_arrivals (expires_at);

-- 登录 JWT 仅引用本站会话，家园授权不下发前端。
CREATE TABLE IF NOT EXISTS federation_home_sessions (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  home JSONB NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS federation_home_sessions_exp ON federation_home_sessions (expires_at);

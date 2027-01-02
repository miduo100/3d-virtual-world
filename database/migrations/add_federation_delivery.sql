-- 每份掉落以来源世界内的 drop.id 为稳定投递号，重启、超时和并发重试均沿用它。
-- 待发时保留原兑换码记录，防止删池时级联删除。确认后释放引用并清除加密授权。
CREATE TABLE IF NOT EXISTS federation_reward_outbox (
  delivery_id UUID PRIMARY KEY,
  local_user_id UUID NOT NULL,
  home_world_id TEXT NOT NULL,
  home_user_id UUID NOT NULL,
  code_id UUID REFERENCES reward_codes(id) ON DELETE RESTRICT,
  grant_box BYTEA,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  delivered_at TIMESTAMPTZ,
  inventory_id UUID,
  CHECK ((delivered_at IS NULL AND inventory_id IS NULL AND code_id IS NOT NULL AND grant_box IS NOT NULL)
      OR (delivered_at IS NOT NULL AND inventory_id IS NOT NULL AND code_id IS NULL AND grant_box IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_fed_rewards_due ON federation_reward_outbox(next_attempt_at)
  WHERE delivered_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_fed_rewards_home ON federation_reward_outbox(home_world_id,home_user_id)
  WHERE delivered_at IS NULL;

-- 相同的券码文本可能独立来自不同世界，不能用字符串查找、复用其他玩家的券。
CREATE TABLE IF NOT EXISTS federation_reward_receipts (
  source_world_id TEXT NOT NULL,
  delivery_id UUID NOT NULL,
  user_id UUID NOT NULL,
  inventory_id UUID NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (source_world_id, delivery_id)
);

-- 旧站未提供可验签的发奖回执。按用户隔离保管外站券码副本，不进入本地奖池或核销流程。
CREATE TABLE IF NOT EXISTS federation_legacy_bag_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_world_id TEXT NOT NULL,
  source_world_name TEXT NOT NULL,
  source_item_id UUID NOT NULL,
  reward_name VARCHAR(200) NOT NULL,
  code VARCHAR(500) NOT NULL,
  acquired_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ,
  is_used BOOLEAN NOT NULL,
  used_at TIMESTAMPTZ,
  UNIQUE (user_id, source_world_id, source_item_id),
  UNIQUE (user_id, source_world_id, code)
);

-- 记录活动报名时选择的家园，结算或取消后删除。活动表在本迁移之后才创建。
CREATE TABLE IF NOT EXISTS federation_activity_homes (
  activity_id UUID NOT NULL,
  local_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  home_world_id TEXT NOT NULL,
  home_user_id UUID NOT NULL,
  grant_box BYTEA NOT NULL,
  PRIMARY KEY (activity_id, local_user_id)
);

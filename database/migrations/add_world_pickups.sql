-- ============================================================
-- add_world_pickups.sql —— 主世界定时定点发放拾取物（2026-12-23）
-- 济宁米多信息科技有限公司 版权所有 · 888@miduo100.com / 15660440944
--
-- 设计：
--   world_pickup_rules  发放规则：轮换奖池序列 + 地点策略 + 刷新间隔 + 每轮数量 / 限领 / 存活时长
--   world_pickups       每轮生成的具体拾取物；生成时不占码，玩家拾取时现场从奖池取一条可用码写背包
--   - 新一轮开始时上一轮未拾取的 active 置为 cleared（场上最多一轮的量）
--   - per_user_per_round / per_user_total 限领用 world_pickups 的 picked_by + round_no 计数
-- 所有语句幂等（IF NOT EXISTS），可重复执行。
-- ============================================================

CREATE TABLE IF NOT EXISTS world_pickup_rules (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name                  TEXT NOT NULL,
  pool_ids              JSONB NOT NULL DEFAULT '[]'::jsonb,           -- 有序奖池 id 数组，按顺序轮换
  rotate_index          INTEGER NOT NULL DEFAULT 0,                    -- 下一轮从 pool_ids 的第几个池开始试
  location_mode         TEXT NOT NULL DEFAULT 'fixed' CHECK (location_mode IN ('fixed','circle','rect')),
  fixed_points          JSONB NOT NULL DEFAULT '[]'::jsonb,            -- [{x,z}]
  center                JSONB,                                         -- {x,z}
  radius                DOUBLE PRECISION,
  bounds                JSONB,                                         -- {minX,maxX,minZ,maxZ}
  per_round_count       INTEGER NOT NULL DEFAULT 1 CHECK (per_round_count >= 1 AND per_round_count <= 50),
  refresh_interval_sec  INTEGER NOT NULL DEFAULT 600 CHECK (refresh_interval_sec >= 30 AND refresh_interval_sec <= 2592000),
  pickup_ttl_sec        INTEGER NOT NULL DEFAULT 600 CHECK (pickup_ttl_sec >= 10 AND pickup_ttl_sec <= 2592000),
  per_user_per_round    INTEGER NOT NULL DEFAULT 1 CHECK (per_user_per_round >= 0 AND per_user_per_round <= 100),
  per_user_total        INTEGER NOT NULL DEFAULT 0 CHECK (per_user_total >= 0 AND per_user_total <= 1000),
  enabled               BOOLEAN NOT NULL DEFAULT TRUE,
  current_round         INTEGER NOT NULL DEFAULT 0,
  next_round_at         TIMESTAMPTZ,
  last_round_at         TIMESTAMPTZ,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS world_pickups (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_id     UUID NOT NULL REFERENCES world_pickup_rules(id) ON DELETE CASCADE,
  round_no    INTEGER NOT NULL,
  slot        INTEGER NOT NULL DEFAULT 0,
  pool_id     UUID REFERENCES reward_pools(id) ON DELETE SET NULL,
  position    JSONB NOT NULL DEFAULT '{"x":0,"y":0,"z":0}'::jsonb,
  spawned_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at  TIMESTAMPTZ NOT NULL,
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','picked','expired','cleared')),
  picked_by   UUID,
  picked_at   TIMESTAMPTZ,
  code_id     UUID REFERENCES reward_codes(id) ON DELETE SET NULL,
  CONSTRAINT uq_world_pickups_round_slot UNIQUE (rule_id, round_no, slot)
);

CREATE INDEX IF NOT EXISTS idx_world_pickups_active ON world_pickups (status, expires_at);
CREATE INDEX IF NOT EXISTS idx_world_pickups_rule_round ON world_pickups (rule_id, round_no);
CREATE INDEX IF NOT EXISTS idx_world_pickups_picked_by ON world_pickups (picked_by, rule_id, status);

COMMENT ON TABLE world_pickup_rules IS '主世界定时发放规则：轮换奖池/地点策略/刷新间隔/每轮数量/限领';
COMMENT ON TABLE world_pickups      IS '主世界发放拾取物实例：生成不占码，拾取时现场认领 reward_codes 写 player_inventory';

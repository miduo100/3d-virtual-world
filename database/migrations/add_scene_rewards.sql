-- ============================================================
-- add_scene_rewards.sql —— 场景奖励（AI 作品内券类奖励 · 两段式发放 · 2026-12-21）
-- 济宁米多信息科技有限公司 版权所有 · 888@miduo100.com / 15660440944
--
-- 设计（用户拍板：外壳页点一次「领取」才入包）：
--   scene_reward_rules   管理员给每个场景配的规则：ruleKey → 奖池 / 每人次数 / 待领取有效期
--   scene_reward_claims  玩家在作品内触发后生成的「待领取」→ 外壳页点「领取」后入包
--   安全：作品（不可信）只能申请（request），不能决定发什么、发多少；claim 由外壳页用户确认后
--         服务端原子认领一张券写 player_inventory（复用 rewardService.claimCode）。
-- 所有语句幂等（IF NOT EXISTS），可重复执行。
-- ============================================================

CREATE TABLE IF NOT EXISTS scene_reward_rules (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  app_id      TEXT NOT NULL REFERENCES scene_apps(app_id) ON DELETE CASCADE,
  rule_key    TEXT NOT NULL,
  title       TEXT NOT NULL,
  desc_text   TEXT,
  pool_id     UUID NOT NULL REFERENCES reward_pools(id) ON DELETE CASCADE,
  max_claims  INTEGER NOT NULL DEFAULT 1 CHECK (max_claims >= 1 AND max_claims <= 100),
  ttl_hours   INTEGER NOT NULL DEFAULT 24 CHECK (ttl_hours >= 1 AND ttl_hours <= 8760),
  enabled     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_scene_reward_rules_key UNIQUE (app_id, rule_key),
  CONSTRAINT chk_scene_reward_rules_key CHECK (rule_key ~ '^[a-z0-9][a-z0-9_-]{0,47}$')
);

CREATE TABLE IF NOT EXISTS scene_reward_claims (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  app_id        TEXT NOT NULL REFERENCES scene_apps(app_id) ON DELETE CASCADE,
  rule_id       UUID NOT NULL REFERENCES scene_reward_rules(id) ON DELETE CASCADE,
  rule_key      TEXT NOT NULL,
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  claim_no      INTEGER NOT NULL DEFAULT 1,
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','claimed','expired','dismissed')),
  code_id       UUID REFERENCES reward_codes(id) ON DELETE SET NULL,
  inventory_id  UUID,
  expires_at    TIMESTAMPTZ NOT NULL,
  claimed_at    TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_scene_reward_claims UNIQUE (app_id, user_id, rule_key, claim_no)
);
CREATE INDEX IF NOT EXISTS idx_scene_reward_claims_pending ON scene_reward_claims (app_id, user_id, status);
CREATE INDEX IF NOT EXISTS idx_scene_reward_claims_rule ON scene_reward_claims (rule_id, user_id);

COMMENT ON TABLE scene_reward_rules  IS 'AI 作品接入：场景奖励规则（ruleKey → 奖池 / 每人次数 / 待领取有效期；作品只能传 ruleKey）';
COMMENT ON TABLE scene_reward_claims IS 'AI 作品接入：场景奖励待领取/已领取记录（pending 不锁码，claim 时才认领 reward_codes 写 player_inventory）';

-- =====================================================================
-- 公共宠物空间 · 一期 数据迁移（2026-12-26）
-- 济宁米多信息科技有限公司 版权所有
-- 只做两件事：新建 pet_profiles + custom_npcs 加 click_action 列（幂等）
-- =====================================================================

CREATE TABLE IF NOT EXISTS pet_profiles (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name              VARCHAR(20) NOT NULL,
  message           VARCHAR(60),
  status            VARCHAR(16) NOT NULL DEFAULT 'pending',   -- pending/building/ready/rejected
  reject_reason     VARCHAR(200),
  photos            JSONB NOT NULL DEFAULT '[]',              -- [{slot, full, thumb}]
  model_url         TEXT,                                     -- 空 = 照片态
  model_anims       JSONB,                                    -- {idle:'...', run:'...'}
  pos_x REAL, pos_z REAL, pos_y REAL,
  like_count        INT NOT NULL DEFAULT 0,
  pet_count         INT NOT NULL DEFAULT 0,
  origin_world_url  TEXT,                                     -- NULL=本世界原生；非空=跨世界副本
  origin_pet_id     UUID,
  origin_world_name VARCHAR(100),
  hidden            BOOLEAN NOT NULL DEFAULT false,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_by       INTEGER,
  reviewed_at       TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_pet_profiles_user   ON pet_profiles(user_id);
CREATE INDEX IF NOT EXISTS idx_pet_profiles_status ON pet_profiles(status);
CREATE INDEX IF NOT EXISTS idx_pet_profiles_world  ON pet_profiles(status, hidden, pos_x, pos_z);
CREATE UNIQUE INDEX IF NOT EXISTS uq_pets_origin ON pet_profiles(user_id, origin_world_url, origin_pet_id)
  WHERE origin_pet_id IS NOT NULL;

ALTER TABLE custom_npcs ADD COLUMN IF NOT EXISTS click_action VARCHAR(32);

-- 公开资料均为玩家主动提供，旧照片不回填、不自动送识别。
ALTER TABLE pet_profiles
  ADD COLUMN IF NOT EXISTS appearance VARCHAR(120),
  ADD COLUMN IF NOT EXISTS owner_alias VARCHAR(20),
  ADD COLUMN IF NOT EXISTS appearance_revision BIGINT NOT NULL DEFAULT 0;

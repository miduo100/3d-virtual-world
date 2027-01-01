-- 定制 NPC 工作室。兼容原 UUID 表与早期 init.sql 的 SERIAL 表。
CREATE TABLE IF NOT EXISTS custom_npcs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(100) NOT NULL
);

ALTER TABLE custom_npcs
  ADD COLUMN IF NOT EXISTS avatar_emoji VARCHAR(10) DEFAULT '🤖',
  ADD COLUMN IF NOT EXISTS description TEXT,
  ADD COLUMN IF NOT EXISTS world_name VARCHAR(100),
  ADD COLUMN IF NOT EXISTS tag VARCHAR(100),
  ADD COLUMN IF NOT EXISTS position JSONB,
  ADD COLUMN IF NOT EXISTS position_set BOOLEAN,
  ADD COLUMN IF NOT EXISTS ai_provider VARCHAR(50),
  ADD COLUMN IF NOT EXISTS ai_model VARCHAR(200),
  ADD COLUMN IF NOT EXISTS ai_endpoint TEXT,
  ADD COLUMN IF NOT EXISTS ai_key TEXT,
  ADD COLUMN IF NOT EXISTS system_prompt TEXT,
  ADD COLUMN IF NOT EXISTS shape_code TEXT,
  ADD COLUMN IF NOT EXISTS shape_desc TEXT,
  ADD COLUMN IF NOT EXISTS detect_range INTEGER DEFAULT 10,
  ADD COLUMN IF NOT EXISTS approach_range INTEGER DEFAULT 5,
  ADD COLUMN IF NOT EXISTS greeting TEXT,
  ADD COLUMN IF NOT EXISTS farewell TEXT,
  ADD COLUMN IF NOT EXISTS greet_trigger VARCHAR(20) DEFAULT 'approach',
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS roam BOOLEAN DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS face_player BOOLEAN DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS click_action VARCHAR(32),
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN IF NOT EXISTS created_by VARCHAR(100),
  ADD COLUMN IF NOT EXISTS shape_id VARCHAR(20) NOT NULL DEFAULT 'guide',
  ADD COLUMN IF NOT EXISTS appearance_type VARCHAR(12) NOT NULL DEFAULT 'model',
  ADD COLUMN IF NOT EXISTS image_url TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS status VARCHAR(16),
  ADD COLUMN IF NOT EXISTS chat_mode VARCHAR(16) NOT NULL DEFAULT 'fixed',
  ADD COLUMN IF NOT EXISTS faq JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS translations JSONB NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS fallback_reply TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS auto_ground BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS voice_enabled BOOLEAN NOT NULL DEFAULT FALSE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'custom_npcs'::regclass AND attname = 'npc_id' AND NOT attisdropped) THEN
    ALTER TABLE custom_npcs ALTER COLUMN npc_id SET DEFAULT gen_random_uuid()::text;
    UPDATE custom_npcs SET position = jsonb_build_object('x', position_x, 'y', position_y, 'z', position_z)
     WHERE position IS NULL;
  END IF;
END $$;

-- 旧表的 is_active 默认真，不能用它把未发布的半成品放到世界中。保留原宠物入口。
UPDATE custom_npcs SET
  status = CASE WHEN click_action = 'pet_upload' THEN CASE WHEN is_active THEN 'published' ELSE 'disabled' END ELSE 'draft' END,
  is_active = COALESCE(click_action = 'pet_upload' AND is_active, FALSE),
  chat_mode = CASE WHEN COALESCE(ai_endpoint, '') <> '' AND COALESCE(ai_model, '') <> '' THEN 'ai' ELSE 'fixed' END
WHERE status IS NULL;

UPDATE custom_npcs SET position_set = COALESCE(click_action = 'pet_upload' OR
  (position -> 'x') <> '0'::jsonb OR (position -> 'z') <> '0'::jsonb OR (position -> 'y') <> '0'::jsonb, FALSE)
WHERE position_set IS NULL;
UPDATE custom_npcs SET click_action = 'chat' WHERE click_action IS NULL OR click_action = '';
ALTER TABLE custom_npcs
  ALTER COLUMN position SET DEFAULT '{"x":0,"y":0,"z":0}',
  ALTER COLUMN position_set SET DEFAULT FALSE,
  ALTER COLUMN position_set SET NOT NULL,
  ALTER COLUMN click_action SET DEFAULT 'chat',
  ALTER COLUMN status SET DEFAULT 'draft',
  ALTER COLUMN status SET NOT NULL,
  ALTER COLUMN is_active SET DEFAULT FALSE;

-- 仅统计正式模型调用，不保存对话原文、玩家信息或上游错误正文。
-- 从主表继承编号类型，兼容 UUID 与早期的整型主键。
DO $$
BEGIN
  IF to_regclass('custom_npc_usage') IS NULL THEN
    CREATE TABLE custom_npc_usage AS SELECT id AS npc_id FROM custom_npcs WITH NO DATA;
    ALTER TABLE custom_npc_usage
      ADD PRIMARY KEY (npc_id),
      ADD FOREIGN KEY (npc_id) REFERENCES custom_npcs(id) ON DELETE CASCADE,
      ADD COLUMN calls BIGINT NOT NULL DEFAULT 0,
      ADD COLUMN failures BIGINT NOT NULL DEFAULT 0,
      ADD COLUMN tokens BIGINT NOT NULL DEFAULT 0,
      ADD COLUMN metered BIGINT NOT NULL DEFAULT 0,
      ADD COLUMN last_failure TEXT,
      ADD COLUMN failed_at TIMESTAMPTZ;
  END IF;
END $$;

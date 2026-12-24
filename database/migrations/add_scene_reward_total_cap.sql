-- 场景奖励规则：新增「场景总上限」total_cap（NULL=不限，正整数=该规则全场景最多发这么多份）
ALTER TABLE scene_reward_rules ADD COLUMN IF NOT EXISTS total_cap integer;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_scene_reward_rules_total_cap') THEN
    ALTER TABLE scene_reward_rules ADD CONSTRAINT chk_scene_reward_rules_total_cap CHECK (total_cap IS NULL OR total_cap >= 1);
  END IF;
END $$;

-- Run explicitly to backfill known portal pairs. Startup only ensures the two columns.
BEGIN;
ALTER TABLE portals
  ADD COLUMN IF NOT EXISTS source_locale varchar(5),
  ADD COLUMN IF NOT EXISTS translations jsonb NOT NULL DEFAULT '{}'::jsonb;

UPDATE portals
   SET source_locale = CASE WHEN (coalesce(name, '') || coalesce(description, '')) COLLATE "C" ~ '[㐀-鿿]'
                            THEN 'zh-CN' ELSE 'en-US' END
 WHERE source_locale IS NULL;

-- Match the entire original pair in each installation. No IDs, target URLs,
-- coordinates, original text or existing translations are changed.
WITH seed(zh_name, zh_description, en_name, en_description) AS (VALUES
  ('城市', '这是个大型城市场景', 'City', 'Explore a large city.'),
  ('多模型', '', 'Model Collection', ''),
  ('大学开学', '', 'University Opening Day', ''),
  ('测试', '测试', 'Test', 'Test'),
  ('测试 (返回)', '测试', 'Test (Return)', 'Test'),
  ('米多科技', '阿什顿', 'Miduo Technology', 'Ashton'),
  ('记忆空间', '勿忘国耻', 'Hall of Remembrance', 'Never forget our national humiliation.'),
  ('返回中心', '', 'Return to the Center', ''),
  ('测试场景门', 'P3 验收测试门', 'Scene Test Portal', 'P3 acceptance test portal'),
  ('雨夜街区', '雨夜街区场景', 'Rainy Night District', 'A neighborhood on a rainy night.')
)
UPDATE portals AS p
   SET translations = jsonb_build_object('en-US', jsonb_build_object(
     'name', s.en_name, 'description', s.en_description, 'locked', true))
  FROM seed AS s
 WHERE p.name = s.zh_name AND coalesce(p.description, '') = s.zh_description
   AND p.source_locale = 'zh-CN' AND p.translations = '{}'::jsonb;
COMMIT;

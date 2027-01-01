-- 只记录声音偏好。auto 只认模型声明的物种，照片及未知模型默认无声。
ALTER TABLE pet_profiles
  ADD COLUMN IF NOT EXISTS sound_profile VARCHAR(8) NOT NULL DEFAULT 'auto'
  CHECK (sound_profile IN ('auto', 'off', 'cat', 'dog'));

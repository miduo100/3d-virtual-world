-- Nearby Chat（2026-12-18）：把「附近聊天框」注册进 UI 控件管理
--
-- 前端 public/js/nearbyChat.js 建好 #nearby-chat-wrap 后会调
-- window.uiControlManager.applyControl('nearby_chat', wrap) 应用这行配置；
-- 后台「UI 控件管理」(ui_controls_editor.html) 从 /api/ui-controls/admin/list 读全表，
-- 无需改后台代码即可列出并拖拽/编辑位置。
--
-- 默认值对齐接入前的实际视觉位置：
--   桌面：底部居中（1920 宽下 42% 左 + 320px 宽 ≈ 居中），bottom 20px
--   手机竖屏(375x667)：17% 左 + 250px 宽 ≈ 居中，bottom 90px
--   手机横屏(667x375)：31% 左 + 250px 宽 ≈ 居中，bottom 90px
-- z_index 1300 沿用原 CSS 层级（高于操作指南弹窗 999，弹窗期间由 JS 主动隐藏）。

INSERT INTO public.ui_controls
  (control_id, control_name, control_type, category,
   position_x, h_align, position_y, v_align, width, height, position_type, z_index, is_visible, is_enabled,
   mobile_position_x, mobile_position_y, mobile_width, mobile_height,
   landscape_position_x, landscape_position_y, landscape_width, landscape_height,
   style_config, related_module, description)
VALUES
  ('nearby_chat', '附近聊天框', 'chat', 'general',
   '42%', 'left', '20px', 'bottom', '320px', '40px', 'fixed', 1300, true, true,
   '17%', '90px', '250px', '32px',
   '31%', '90px', '250px', '32px',
   '{}'::jsonb,
   'nearbyChat.js',
   '底部附近玩家文字聊天输入框（30m 内玩家可见，回车发送）。位置/大小可在此页调整，竖屏/横屏分别配置。')
ON CONFLICT (control_id) DO NOTHING;

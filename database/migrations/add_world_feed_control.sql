-- World Feed（2026-12-14）：把「世界动态」面板注册进 UI 控件管理
--
-- 插一行记录，后台 /admin 的「UI 控件管理」页面就会自动列出它（该页从
-- /api/admin/ui-controls/list 读全表，无需改后台代码）。
-- 前端 public/js/worldFeedPanel.js 建好 DOM 后调
-- window.uiControlManager.applyControl('world_feed_panel', el) 应用这行配置。
--
-- 位置依据（已核现有控件）：左侧 top 0~68px 被 btn_profile / btn_inventory /
-- btn_language（left 0/60/120, top 20, 48x48）占住，所以从 80px 之下起。
-- z_index 900 低于 portal_btn(1000)，即便重叠也不挡传送门。

INSERT INTO public.ui_controls
  (control_id, control_name, control_type, category,
   position_x, h_align, position_y, v_align, width, height, position_type, z_index, is_visible,
   mobile_position_x, mobile_position_y, mobile_width, mobile_height,
   landscape_position_x, landscape_position_y, landscape_width, landscape_height,
   style_config, related_module, description)
VALUES
  ('world_feed_panel', '世界动态面板', 'panel', 'general',
   '12px', 'left', '80px', 'top', '220px', '140px', 'fixed', 900, true,
   '8px', '72px', '180px', '96px',
   '8px', '68px', '200px', '100px',
   '{"maxHeight":"40vh","overflowY":"auto"}'::jsonb,
   'worldFeedPanel.js',
   '左侧世界动态字幕：最近 20 条发言与世界事件，默认半隐藏（无背景无边框），鼠标移入才显形。位置/大小可在此页调整。')
ON CONFLICT (control_id) DO NOTHING;

'use strict';

const { isDeepStrictEqual } = require('node:util');
const { object } = require('./shared');

const actions = {
  admin_save_gameplay_task: '保存玩法任务', admin_create_reward_pool: '新建奖励池',
  admin_translate: '更新译文', admin_edit_ad: '调整广告位', admin_edit_gaussian: '重命名高斯场景',
  admin_edit_control: '调整界面控件', admin_rename_work: '重命名作品', admin_library_edit: '修改资源信息',
  admin_template_bind: '修改模板绑定', admin_pet_sound: '更换宠物声音', admin_model_tags: '调整模型标签',
  admin_gaussian_visibility: '修改高斯场景可见范围', admin_parts_edit: '修改零件信息',
  admin_audio_adjust: '调整世界声音', admin_template_sound: '调整角色音效', admin_set_weather: '更改天气',
  admin_set_voice_limit: '更新附近语音人数上限', admin_set_world_rules: '修改世界规则',
  admin_set_world_settings: '修改系统设置', admin_decide_trust_request: '处理联邦信任申请',
  admin_set_trust_approval: '调整联邦人工审批', admin_set_portal_active: '调整传送门',
  admin_save_security_question: '更新安全问题', admin_maintenance_apply: '执行数据库维护'
};
const labels = {
  title:'标题', description:'说明', objectives:'任务步骤', reward:'完成奖励',
  name:'名称', active:'启用', enabled:'启用', is_active:'启用', is_enabled:'启用', is_visible:'显示',
  translation:'译文', source_locale:'原文语言', status:'状态', required:'要求人工审批', question:'问题', sortOrder:'排序',
  world_description:'世界描述', allow_guest_teleport:'允许游客传送', default_language:'默认语言', lod_enabled:'模型分级',
  seo_title:'SEO 标题', seo_keywords:'SEO 关键词', seo_description:'SEO 描述', world_type:'世界类型',
  type:'类型', intensity:'强度', wind:'风力', auto_cycle:'自动循环', cycle_interval:'循环间隔（分钟）',
  volume:'音量', muted:'静音', width:'宽度', height:'高度', position_x:'横坐标', position_y:'纵坐标',
  pvp_enabled:'玩家对战', pve_enabled:'玩家对怪物', respawn_enabled:'复活', friendly_fire:'友军伤害',
  damage_multiplier:'伤害倍率', allow_foreign_attack:'允许外来攻击', allow_skill_types:'技能类型'
};
const impacts = {
  admin_set_weather:'保存后尝试向在线玩家广播。',
  admin_set_voice_limit:'影响附近语音的接收人数上限，缓存最长 60 秒。',
  admin_set_world_rules:'影响本站的世界规则，请核对模式联动修改。',
  admin_set_portal_active:'影响玩家使用这扇传送门，目的地保持不变。',
  admin_save_security_question:'影响账号找回时可选的题目，不会更改已保存的答案。',
  admin_gaussian_visibility:'改变玩家可见的场景范围。',
  admin_maintenance_apply:'会在数据库中添加或移除记录，请逐项核对范围。'
};

// 名称与文案来自业务记录。加引号、限制长度并保留独立的结构化预览。
function short(value, limit = 70) {
  if (value == null) return '未设置';
  if (typeof value === 'boolean') return value ? '是' : '否';
  const text = JSON.stringify(value).replace(/[\u202a-\u202e\u2066-\u2069]/g,'');
  return text.length > limit ? text.slice(0, limit) + '…' : text;
}
function describe(tool, preview) {
  const { target, before, after, impact } = preview;
  if (tool === 'admin_translate_batch') {
    const edits = preview.changes.filter(item=>item.before).length;
    return { summary: `批量翻译 · 新增 ${preview.changes.length-edits} 条，修订 ${edits} 条`, risk: impact };
  }
  if (tool === 'admin_review_pets') {
    const approved = after.filter(item => item.status === 'building').length;
    return { summary: `审核待审宠物 ${after.length} 只 · 通过 ${approved} 只，拒绝 ${after.length - approved} 只`, risk: impact };
  }
  const parts = [actions[tool] || tool];
  if (tool === 'admin_translate') parts.push(short(preview.original));
  else if (target || preview.id != null) parts.push(short(target || preview.id, 140));
  if (preview.task) {
    parts.push(preview.task);
    if (preview.missing) parts.push('补齐 ' + preview.missing.length + ' 个几何体' + (preview.createSystemPlot ? '并创建系统地块' : ''));
    else parts.push('清空 ' + preview.clear + ' 个失效字段，移除 ' + preview.remove + ' 条记录');
  } else if (object(after)) {
    const fields = Object.keys(after).filter(k => !isDeepStrictEqual(before?.[k],after[k]));
    const changes = fields.slice(0,6).map(k => `${labels[k] || k} ${short(before?.[k])} → ${short(after[k])}`);
    if (fields.length > 6) changes.push(`另有 ${fields.length - 6} 项，见完整预览`);
    if (changes.length) parts.push(changes.join('，'));
  } else {
    parts.push(`${short(before)} → ${short(after)}`);
  }
  return {summary:parts.join(' · '), risk:impact || impacts[tool] || '将更新本站保存的内容，请核对操作对象和修改前后的值。'};
}

module.exports = { describe };

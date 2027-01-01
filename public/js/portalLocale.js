// Portal names remain identifiers in older editors. Resolve only at display time.
window.PortalLocale = (() => {
  'use strict';
  const locale = () => window.i18n?.getCurrentLocale?.() || 'zh-CN';
  const t = (zh, en) => locale() === 'en-US' ? en : zh;
  const scene = name => window.i18n?.content?.('scene', name) || name;
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[c]);
  const sign = name => window.i18n?.content?.('interaction', name) || name || t('广告位', 'Ad');
  const field = (portal, key = 'name') => {
    const raw = portal?.[key] || '';
    if (key === 'name' && portal?._isAdSlot) return sign(raw);
    const translated = portal?.translations?.[locale()];
    if (translated?.[key] && !translated.needs_review?.[key]) return translated[key];
    if (key === 'name' && (portal?.portalType || portal?.portal_type) === 'scene') return scene(raw);
    return raw;
  };
  const type = kind => kind === 'remote' ? t('跨服传送门', 'Cross-world portal')
    : kind === 'scene' ? t('场景入口', 'Scene entrance') : t('传送门', 'Portal');
  const system = message => UI.addChatMessage(t('系统', 'System'), message);
  const error = message => {
    if (locale() !== 'en-US') return message;
    const seconds = /传送门冷却中，请等待 (\d+) 秒/.exec(message);
    if (seconds) return 'Please wait ' + seconds[1] + 's before teleporting again.';
    const level = /等级不足，需要等级 (\d+)/.exec(message);
    if (level) return 'You must reach level ' + level[1] + ' to use this portal.';
    return /[\u3400-\u9fff]/.test(message) ? 'Portal unavailable. Check your access and try again.' : message;
  };
  return { locale, t, scene, sign, escape, field, type, system, error };
})();

// 主世界静态界面已解析完成，先加载语言包，不等 Three.js 和场景脚本。
(function (i18n) {
  'use strict';
  const toggle = document.getElementById('btn-language');
  const guide = document.getElementById('guide-language');
  const label = guide.querySelector('span');

  function updateSwitches() {
    const english = i18n.getCurrentLocale() === 'en-US';
    label.lang = english ? 'zh-CN' : 'en-US';
    label.textContent = english ? '中文' : 'English';
    toggle.title = english ? '切换到中文' : 'Switch to English';
    toggle.setAttribute('aria-label', toggle.title);
  }

  function translatePage() {
    updateSwitches();
    for (const el of document.querySelectorAll('[data-i18n]')) {
      const key = el.dataset.i18n;
      let text = i18n.t(key);
      if (el.dataset.i18nParams) {
        try { text = i18n.tp(key, JSON.parse(el.dataset.i18nParams)); }
        catch (_) { /* 参数无效时保留普通译文 */ }
      }
      if (text !== key) el.textContent = text;
    }
    for (const attr of ['placeholder', 'title']) {
      for (const el of document.querySelectorAll('[data-i18n-' + attr + ']')) {
        const key = el.getAttribute('data-i18n-' + attr);
        const text = i18n.t(key);
        if (text !== key) el.setAttribute(attr, text);
      }
    }
  }

  let switching = false;
  async function switchLanguage() {
    if (switching) return;
    const next = i18n.getCurrentLocale() === 'zh-CN' ? 'en-US' : 'zh-CN';
    switching = true;
    try {
      if (!await i18n.setLocaleLocal(next)) {
        window.UI?.showNotification?.('🌐', next === 'en-US' ? '英文语言包暂时不可用' : 'Chinese language pack unavailable');
      }
    } finally {
      switching = false;
    }
  }
  toggle.addEventListener('click', switchLanguage);
  guide.addEventListener('click', switchLanguage);
  i18n.onLocaleChange(translatePage);
  if (i18n.initialized) {
    // 网络较慢时，玩家可能在其他界面解析之前已通过加载页切换语言。
    translatePage();
    window.PlayerText.refresh();
  } else {
    updateSwitches();
    i18n.init();
  }
})(window.i18n);

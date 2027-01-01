/* Localize only labels explicitly supplied by the admin and world editor templates.
 * Never search or replace the contents of user data, code samples or form values. */
(function () {
  'use strict';
  function english() {
    return window.i18n?.getCurrentLocale?.() === 'en-US';
  }
  window.adminText = (zh, en) => english() ? en : zh;
  const escape = text => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
    .replace(/</g, '&lt;').replace(/>/g, '&gt;');
  window.adminLabel = (zh, en) => {
    const cn = escape(zh), us = escape(en);
    return '<span style="display:contents;pointer-events:none" data-admin-zh="' + cn + '" data-admin-en="' + us + '">' +
      (english() ? us : cn) + '</span>';
  };
  function sync() {
    const useEnglish = english();
    document.querySelectorAll("[data-i18n-aria-label]").forEach(el => {
      const key = el.getAttribute("data-i18n-aria-label");
      const label = window.i18n.t(key);
      if (label !== key) el.setAttribute("aria-label", label);
    });
    document.querySelectorAll('[data-admin-zh][data-admin-en]').forEach(el => {
      const {adminZh: zh, adminEn: en} = el.dataset;
      if (!el.childElementCount && (el.textContent === zh || el.textContent === en)) {
        el.textContent = useEnglish ? en : zh;
      }
    });
  }
  window.addEventListener('genesis:locale', sync);
  document.addEventListener('DOMContentLoaded', () => {
    window.i18n?.init().then(sync);
  });
})();

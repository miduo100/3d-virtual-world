// World details, filings and SEO share form behavior but save independently.
window.AdminSystemSettings = (() => {
  'use strict';
  const byId = id => document.getElementById(id);
  const t = (zh, en) => window.adminText(zh, en);
  const label = key => window.i18n.t('adminSystem.' + key);
  const cleanUrl = value => value.trim().replace(/\/+$/, '');
  const worldUrl = byId('ws-world-url');
  const title = byId('seo-title');
  const description = byId('seo-description');
  byId('cfg-local-url').textContent = location.origin;
  worldUrl.addEventListener('blur', () => { worldUrl.value = cleanUrl(worldUrl.value); });

  function preview() {
    byId('cfg-title-count').textContent = title.value.length + ' / ' + title.maxLength;
    byId('cfg-desc-count').textContent = description.value.length + ' / ' + description.maxLength;
    byId('cfg-result-url').textContent = location.host;
    byId('cfg-result-title').textContent = title.value.trim() || t('网站标题', 'Site title');
    byId('cfg-result-desc').textContent = description.value.trim() ||
      t('填写网站描述后，可在这里预览搜索摘要。', 'Enter a site description to preview your search snippet.');
  }

  function setup({ id, formId, path, feedbackId, fill, payload, saved }) {
    const form = byId(formId);
    const fieldset = form.querySelector('fieldset');
    const submit = form.querySelector('[type=submit]');
    const refresh = form.querySelector('[data-reload]');
    const mark = form.closest('.cfg-panel').querySelector('.cfg-mark');
    const feedback = byId(feedbackId);
    let busy = false, loaded = false;
    function message(text, kind = '') {
      feedback.className = 'cfg-feedback ' + kind;
      feedback.textContent = text;
    }
    function lock(value) {
      busy = value;
      form.setAttribute('aria-busy', String(busy));
      fieldset.disabled = submit.disabled = busy || !loaded;
      refresh.disabled = busy;
    }
    function changed() {
      mark.hidden = false;
      message('');
      if (id === 'seo') preview();
      if (id === 'filings') previewFilings();
    }
    form.addEventListener('input', changed);
    form.addEventListener('change', changed);

    async function request(data) {
      const headers = { Authorization: 'Bearer ' + localStorage.getItem('adminToken') };
      const options = { headers, cache: 'no-store' };
      if (data) {
        headers['Content-Type'] = 'application/json';
        options.method = 'PUT';
        options.body = JSON.stringify(data);
      }
      const response = await fetch(path, options);
      const result = await response.json();
      if (!response.ok || result.error || (data && !result.success)) {
        throw new Error(result.error || 'HTTP ' + response.status);
      }
      return result;
    }
    async function load() {
      if (busy || AdminNavigation.dirty(id)) return;
      lock(true);
      message(t('加载中…', 'Loading…'));
      try {
        const data = await request();
        fill(data);
        for (const node of fieldset.elements) node.setCustomValidity('');
        loaded = true;
        mark.hidden = true;
        message('');
        if (id === 'sys-config') window.loadLodStatus(true, data);
      } catch (err) {
        if (id === 'sys-config') {
          byId('cfg-world').open = true;
          window.loadLodStatus(true);
        }
        message(t('读取失败，请重新加载。', 'Could not load settings. Please reload. ') + err.message, 'is-error');
      } finally { lock(false); }
    }
    async function save() {
      if (busy || !loaded || !form.reportValidity()) return;
      if (id === 'sys-config' && byId('lod-settings-card').getAttribute('aria-busy') === 'true') {
        message(t('模型设置正在保存，请稍后再保存世界信息。', 'Wait for the model settings to finish saving.'), 'is-warning');
        return;
      }
      const data = payload();
      if (!data) return;
      lock(true);
      message(t('正在保存…', 'Saving…'));
      try {
        const result = await request(data);
        fill({ ...data, ...result });
        AdminNavigation.saved(id);
        mark.hidden = true;
        const warning = [result.fedSyncWarning, result.federationWarning].filter(Boolean).join(' ');
        message(label(saved) + (warning ? ' · ' + warning : ''), warning ? 'is-warning' : 'is-saved');
      } catch (err) {
        message(t('保存失败。', 'Save failed. ') + err.message, 'is-error');
      } finally { lock(false); }
    }
    form.addEventListener('submit', event => { event.preventDefault(); save(); });
    refresh.addEventListener('click', () => AdminNavigation.reload(id, load));
    return { load, save };
  }

  function validate(node, error) {
    node.setCustomValidity(error);
    node.reportValidity();
    node.addEventListener('input', () => node.setCustomValidity(''), { once: true });
  }
  const world = setup({
    id: 'sys-config', formId: 'cfg-world-form', path: '/api/config/world-settings', feedbackId: 'ws-save-msg',
    fill(data) {
      byId('ws-world-name').value = data.world_name || '';
      worldUrl.value = data.world_url || '';
      byId('ws-world-description').value = data.world_description || '';
      byId('ws-allow-guest-teleport').checked = String(data.allow_guest_teleport) === 'true';
    },
    payload() {
      const name = byId('ws-world-name');
      if (!name.value.trim()) return validate(name, t('请填写世界名称', 'Enter a world name'));
      const url = cleanUrl(worldUrl.value);
      if (!/^https?:\/\//i.test(url)) return validate(worldUrl, t('请填写完整的 HTTP 或 HTTPS 地址', 'Enter an HTTP or HTTPS URL'));
      return {
        world_name: name.value.trim(), world_url: url, world_description: byId('ws-world-description').value.trim(),
        allow_guest_teleport: byId('ws-allow-guest-teleport').checked
      };
    },
    saved: 'wsSavedMsg'
  });
  const filingFields = ['icp', 'police'].map(key => ({
    key,
    number: byId('filing-' + key + '-number'),
    url: byId('filing-' + key + '-url'),
    button: byId('filing-' + key + '-fill')
  }));
  const policeSearch = 'https://beian.mps.gov.cn/#/query/webSearch?code=';
  function validFilingUrl(value) {
    if (!/^https?:\/\/[^/]/i.test(value) || /[\s\\<>"\x00-\x1f\x7f]/.test(value)) return false;
    try {
      const url = new URL(value);
      return !!url.hostname && !url.username && !url.password;
    } catch { return false; }
  }
  function previewFilings() {
    const preview = byId('filing-preview');
    preview.replaceChildren();
    for (const { number, url } of filingFields) {
      const text = number.value.trim();
      if (!text) continue;
      const href = url.value.trim();
      const el = document.createElement(validFilingUrl(href) ? 'a' : 'span');
      el.textContent = text;
      if (el.tagName === 'A') {
        el.href = href;
        el.target = '_blank';
        el.rel = 'noopener noreferrer';
      }
      preview.append(el);
    }
    if (!preview.childElementCount) preview.textContent = t('未填备案号，首页不显示备案信息。', 'No numbers entered. The home page will hide this section.');
  }
  for (const { key, number, url, button } of filingFields) {
    const digits = () => number.value.normalize('NFKC').replace(/\D/g, '');
    button.addEventListener('click', () => {
      if (key === 'police' && digits().length !== 14) {
        number.setCustomValidity(t('请先填写包含 14 位数字的公安备案号，或手动粘贴链接。', 'Enter a public security filing number with 14 digits or paste the URL manually.'));
        number.reportValidity();
        number.setCustomValidity('');
        return;
      }
      url.value = key === 'icp' ? 'https://beian.miit.gov.cn/' : policeSearch + digits();
      url.dispatchEvent(new Event('input', { bubbles: true }));
    });
    // Keep a generated query in sync after editing the number. Leave custom URLs untouched.
    if (key === 'police') number.addEventListener('change', () => {
      if (url.value.startsWith(policeSearch) && /^\d{14}$/.test(url.value.slice(policeSearch.length))) {
        url.value = digits().length === 14 ? policeSearch + digits() : '';
      }
    });
  }
  const filings = setup({
    id: 'filings', formId: 'cfg-filings-form', path: '/api/config/filings', feedbackId: 'filing-save-msg',
    fill(data) {
      for (const { key, number, url } of filingFields) {
        number.value = data[key + '_number'] || '';
        url.value = data[key + '_url'] || '';
      }
      previewFilings();
    },
    payload() {
      const data = {};
      for (const { key, number, url } of filingFields) {
        if (/[<>\x00-\x1f\x7f]/.test(number.value)) return validate(number, t('仅填写备案号，无需 HTML 代码。', 'Enter only the filing number, without HTML.'));
        const value = number.value.trim();
        const href = value ? url.value.trim() : '';
        if (href && !validFilingUrl(href)) return validate(url, t('请填写完整的 HTTP 或 HTTPS 地址，不能包含登录信息。', 'Enter an HTTP or HTTPS URL without credentials.'));
        data[key + '_number'] = value;
        data[key + '_url'] = href;
      }
      return data;
    },
    saved: 'filingSavedMsg'
  });
  const seo = setup({
    id: 'seo', formId: 'cfg-seo-form', path: '/api/config/seo', feedbackId: 'seo-save-msg',
    fill(data) {
      title.value = data.seo_title || '';
      description.value = data.seo_description || '';
      byId('seo-keywords').value = data.seo_keywords || '';
      preview();
    },
    payload() {
      if (!title.value.trim()) return validate(title, t('请填写网站标题', 'Enter a site title'));
      return {
        seo_title: title.value.trim(), seo_description: description.value.trim(),
        seo_keywords: byId('seo-keywords').value.trim()
      };
    },
    saved: 'seoSavedMsg'
  });
  window.loadWorldSettings = world.load;
  window.saveWorldSettings = world.save;
  window.loadSEOConfig = seo.load;
  window.saveSEOConfig = seo.save;
  return {
    loadFilings: filings.load,
    refreshLabels() { preview(); previewFilings(); }
  };
})();

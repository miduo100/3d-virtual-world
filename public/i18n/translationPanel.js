// Only the static markup below uses innerHTML. Published entries are always text nodes.
window.TranslationPanel = (() => {
  'use strict';
  const kinds = {
    scene:['作品名','Works'], reward:['奖励','Rewards'], task:['任务','Tasks'],
    region:['区域','Regions'], interaction:['交互牌与广告牌','Interactions and signs'], character:['角色模板','Character templates'],
    action:['动作','Actions'], weapon:['武器','Weapons'], pet:['宠物','Pets'],
    rewardPool:['奖池与发放规则（后台）','Pools and distribution (admin)'],
    rewardDetail:['兑换说明（持有者）','Redemption details (holders)'],
    intro:['世界介绍','World introduction']
  };
  const t = (cn,en) => window.i18n.getCurrentLocale() === 'en-US' ? en : cn;
  const el = id => document.getElementById('tr-' + id);
  let panel, session, config, busy, status, editing;
  let editorVersion = 0, manualSource = false, listReady = false;
  let settingsDirty = false, siteDirty = false;
  const localeOptions = '<option value="zh-CN">中文</option><option value="en-US">English</option>';
  function checkSession() {
    if (!session || localStorage.getItem('adminToken') !== session) throw new Error('SESSION_CHANGED');
  }
  const api = async (path, method='GET', body) => {
    checkSession();
    const res = await fetch('/api/admin/translations/' + path, {
      method, headers:{Authorization:'Bearer '+session,'Content-Type':'application/json'},
      body: body ? JSON.stringify(body) : undefined, cache:'no-store'
    });
    if (res.status === 404) throw new Error('UPDATE_REQUIRED');
    const json = await res.json();
    checkSession();
    if (!res.ok) throw new Error(json.code || 'UNAVAILABLE');
    return json;
  };
  function report(cn,en,bad=false,retry=false) {
    status = [cn,en,bad,retry];
    el('notice').textContent = t(cn,en);
    el('notice').style.color = bad ? 'var(--red)' : 'var(--green)';
    el('retry').hidden = !retry && listReady;
  }
  function error(e) {
    const errors = {
      UPDATE_REQUIRED:['此服务器尚未支持翻译管理，请更新并重启服务后重试。','Translation management is unavailable. Update and restart the server, then try again.'],
      SESSION_CHANGED:['后台登录已变更，请保留草稿并刷新页面。','Your admin session changed. Copy your draft and reload the page.'],
      DAILY_LIMIT:['已达到今日翻译次数上限，可以手填译文。','Daily limit reached. You can still translate manually.'],
      INVALID_PROVIDER:['请选择已启用的对话模型。','Choose an enabled chat provider.'],
      INVALID_SETTINGS:['请检查模型、提供商和每日上限。','Check the model, provider and daily limit.'],
      TRANSLATION_DISABLED:['AI 翻译未开启。','AI translation is off.'],
      INVALID_INPUT:['请检查原文和译文内容。','Check the original text and translation.']
    };
    const pair = errors[e.message] || ['操作未完成。请检查登录状态、模型设置或网络。','Request failed. Check your sign-in, model settings or connection.'];
    report(...pair,true,busy === 'load' || e.message === 'UPDATE_REQUIRED');
  }
  // A locale change rebuilds the rows and buttons. Keep pending state outside the DOM.
  async function run(action, work) {
    if (busy) return;
    busy = action;
    updateControls();
    try {
      checkSession();
      await work();
    } catch (e) { error(e); }
    finally {
      busy = null;
      updateControls();
    }
  }
  function init() {
    session = localStorage.getItem('adminToken');
    panel = document.getElementById('page-translations');
    panel.innerHTML = `
      <style>
        #page-translations{max-width:1080px;font-size:13px}
        #page-translations p{color:var(--muted);margin:8px 0 15px;font-size:13px;line-height:1.6}
        #page-translations .tr-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:16px}
        #page-translations .tr-line{display:flex;align-items:center;flex-wrap:wrap;gap:10px 18px;margin:12px 0}
        #page-translations label input{accent-color:var(--green);vertical-align:middle;margin-right:5px}
        #page-translations option{color:var(--text);background:var(--card-bg)}
        #page-translations button:disabled{opacity:.45;cursor:default}
        #page-translations td{overflow-wrap:anywhere;max-width:360px}
        #tr-notice:not(:empty){margin-bottom:14px;padding:10px;background:var(--sidebar-bg);border-left:3px solid}
        #tr-notice{position:sticky;top:70px;z-index:4}
      </style>
      <div id="tr-notice" role="status"></div>
      <button type="button" class="btn btn-secondary" id="tr-retry" data-tr="retry" hidden></button>
      <div class="card">
        <h2 class="card-title" data-tr="siteHeader"></h2>
        <p data-tr="siteHelp"></p>
        <div class="tr-line"><div class="form-group" style="margin:0"><select id="tr-site">${localeOptions}</select></div>
        <button class="btn btn-secondary" id="tr-default" data-tr="saveSite"></button></div>
      </div>
      <form class="card" id="tr-service">
        <div class="card-header"><h2 class="card-title" data-tr="service"></h2><span class="badge badge-blue" id="tr-usage"></span></div>
        <div class="tr-line">
          <label><input type="checkbox" id="tr-enabled"><span data-tr="enable"></span></label>
          <label><input type="checkbox" id="tr-auto"><span data-tr="auto"></span></label>
        </div>
        <p data-tr="cost"></p>
        <div class="tr-grid">
          <div class="form-group"><label for="tr-provider" data-tr="provider"></label><select id="tr-provider"></select></div>
          <div class="form-group"><label for="tr-model" data-tr="model"></label><input id="tr-model" maxlength="100"></div>
          <div class="form-group"><label for="tr-limit" data-tr="limit"></label><input type="number" id="tr-limit" min="1" max="10000" required></div>
        </div>
        <button type="submit" class="btn" id="tr-save" data-tr="saveSettings"></button>
      </form>
      <div class="card">
        <h2 class="card-title" data-tr="library"></h2>
        <p data-tr="libraryHelp"></p>
        <form id="tr-editor">
          <div class="tr-grid">
            <div class="form-group"><label for="tr-kind" data-tr="kind"></label><select id="tr-kind"></select></div>
            <div class="form-group"><label for="tr-source" data-tr="source"></label><select id="tr-source">${localeOptions}</select></div>
          </div>
          <div class="tr-grid">
            <div class="form-group"><label for="tr-original" data-tr="original"></label><textarea id="tr-original" maxlength="500" required></textarea></div>
            <div class="form-group"><label for="tr-output" data-tr="output"></label><textarea id="tr-output" maxlength="1000" required></textarea></div>
          </div>
          <div class="btn-group"><button class="btn" type="submit" id="tr-publish" data-tr="publish"></button>
          <button class="btn btn-blue" type="button" id="tr-draft" data-tr="draft"></button>
          <button type="button" class="btn btn-secondary" id="tr-reset" data-tr="reset"></button></div>
        </form>
        <div class="form-group" style="margin-top:22px"><label for="tr-search" data-tr="search"></label><input id="tr-search" type="search"></div>
        <div class="table-wrap" id="tr-table"><table><thead><tr>
          <th data-tr="kind"></th><th data-tr="original"></th><th data-tr="output"></th><th data-tr="actions"></th>
        </tr></thead><tbody id="tr-list"></tbody></table></div>
      </div>`;
    for (const key of Object.keys(kinds)) el('kind').add(new Option('',key));
    el('retry').onclick = open;
    el('site').onchange = () => { siteDirty = true; };
    el('service').oninput = () => { settingsDirty = true; };
    el('enabled').onchange = updateControls;
    el('search').oninput = () => { page = 1; rows(); };
    el('reset').onclick = () => edit(null);
    el('kind').onchange = el('output').oninput = () => { editorVersion++; };
    el('source').onchange = () => { manualSource = true; editorVersion++; };
    el('original').oninput = () => {
      editorVersion++;
      const value = el('original').value.trim();
      if (!editing && !manualSource && value) el('source').value = /\p{Script=Han}/u.test(value) ? 'zh-CN' : 'en-US';
    };
    el('default').onclick = () => run('site', async () => {
      const site = el('site').value;
      if (!await i18n.setLocaleToServer(site)) throw new Error();
      config.site = site;
      siteDirty = false;
      report('站点默认语言已保存，个人选择不变。','Site default saved. Personal preferences are unchanged.');
    });
    el('service').onsubmit = e => {
      e.preventDefault();
      if (!config) return;
      return run('settings', async () => {
        const saved = await api('settings','PUT',{enabled:el('enabled').checked,auto:el('auto').checked,
          providerId:Number(el('provider').value)||null, model:el('model').value, dailyLimit:Number(el('limit').value)});
        Object.assign(config,saved);
        el('auto').checked = saved.auto;
        el('model').value = saved.model;
        settingsDirty = false;
        report('已保存翻译设置。','Translation settings saved.');
      });
    };
    el('draft').onclick = () => {
      if (busy || el('draft').disabled || !el('original').reportValidity()) return;
      const sourceLocale = el('source').value, name = el('original').value.trim(), previous = el('output').value;
      if (!name) return error(new Error('INVALID_INPUT'));
      if (previous && !confirm(t('用新草稿替换编辑框中的译文？已发布的译文暂不改变。','Replace the text in this editor with a new draft? Published text will stay unchanged.'))) return;
      const version = editorVersion;
      return run('draft', async () => {
        report('生成译稿中…','Translating…');
        try {
          const data = await api('draft','POST',{name, sourceLocale});
          if (version !== editorVersion) return report('输入已改变，已丢弃旧草稿。','Input changed. The previous draft was discarded.');
          el('output').value = data.name;
          report('请校对后发布。','Review the draft before publishing.');
        } finally { await syncUsage(); }
      });
    };
    el('editor').onsubmit = e => {
      e.preventDefault();
      if (busy || !listReady) return;
      const data = {kind:el('kind').value,original:el('original').value.trim(),sourceLocale:el('source').value,translation:el('output').value.trim()};
      if (!data.original || !data.translation) return error(new Error('INVALID_INPUT'));
      return saveEntry(data, false);
    };
  }
  const labels = {
    retry:['重新加载','Reload'],
    siteHeader:['站点默认语言','Default site language'],siteHelp:['侧栏语言只影响你的后台。新访客优先使用浏览器语言，无法匹配时使用此设置。','The sidebar controls your own console. New visitors use their browser language when supported, then this default.'],
    saveSite:['保存站点默认语言','Save site default'],service:['AI 翻译服务','AI translation service'],enable:['启用 AI 翻译','Enable AI translation'],
    auto:['保存传送门时自动补译','Fill missing translations on portal save'],
    cost:['默认关闭。开启后生成译文会将公开原文发送至所选模型，可能产生费用。按服务器日期限制每天的尝试次数，失败也计入。手工录入和玩家切换语言不调用模型。','Off by default. Generating a draft sends public text to the selected model and may incur charges. The daily cap includes failed attempts and resets at server midnight. Manual entry and language switches never call AI.'],
    provider:['已启用的对话服务','Enabled chat provider'],model:['模型名称（留空用服务默认值）','Model name (optional)'],limit:['每日请求上限','Daily request limit'],
    saveSettings:['保存翻译设置','Save settings'],library:['世界译名表','World glossary'],
    libraryHelp:['同类内容按原文精确匹配。奖池和发放规则仅后台可见，兑换说明随背包物品显示，其余译文用于公开展示。请勿填入券码或隐私信息。批量补译请打开「MCP 管理中心 → 批量翻译」。单扇门的译名和说明在「联邦与传送」编辑。','Entries match exact text within a category. Pools and rules are admin-only. Redemption details appear with the inventory item. Other translations are public. Never include codes or private information. Use MCP center → Batch translation for missing entries and Federation & Teleport for individual portals.'],
    kind:['类别','Category'],source:['原文语言','Source language'],original:['原文','Original'],output:['另一种语言','Translation'],publish:['发布译文','Publish translation'],
    draft:['生成 AI 草稿','Generate AI draft'],reset:['新建条目','New entry'],search:['搜索原文或译文','Search originals or translations'],actions:['操作','Actions']
  };
  function updateControls() {
    const blocked = !!busy || !config;
    const locked = !config || busy === 'load' || busy === 'settings';
    const enabled = el('enabled').checked;
    for (const key of ['enabled','provider','model','limit']) el(key).disabled = locked;
    el('site').disabled = !config || busy === 'load' || busy === 'site';
    el('default').disabled = el('save').disabled = blocked;
    el('retry').disabled = !!busy;
    el('auto').disabled = locked || !enabled;
    el('provider').required = enabled;
    el('draft').disabled = blocked || !enabled || !config?.enabled;
    el('publish').disabled = blocked || !listReady;
    for (const b of panel.querySelectorAll('[data-withdraw]')) b.disabled = blocked || !listReady;
    if (config) el('usage').textContent = t('今日已用 ','Today ') + config.used + ' / ' + config.dailyLimit;
  }
  async function syncUsage() {
    try { config.used = (await api('settings')).used; } catch (_) {}
  }
  function edit(item) {
    editorVersion++;
    manualSource = false;
    editing = item;
    el('kind').disabled = !!item;
    el('original').readOnly = !!item;
    el('kind').value = item?.kind || 'scene';
    el('source').value = item?.sourceLocale || 'zh-CN';
    el('original').value = item?.original || '';
    el('output').value = item?.translation || '';
    if (item) el('output').focus();
  }
  async function refreshList() {
    // A manual edit can wait longer than the world's initial page load.
    listReady = await i18n.refreshContent(8000);
    rows();
    return listReady;
  }
  function listUnavailable() {
    report('译名表暂时无法更新，草稿已保留。请重新加载后再发布或撤回。','The glossary could not be refreshed. Your draft is still here. Reload before publishing or withdrawing.',true,true);
  }
  function saveEntry(item, withdraw) {
    if (busy || !config || !listReady) return;
    const version = editorVersion;
    const expected = withdraw ? item : editing;
    const matches = x => x?.kind === item.kind && x.original === item.original;
    const clear = !withdraw || (matches(editing) && el('output').value === item.translation && el('source').value === item.sourceLocale);
    return run('entry', async () => {
      // Another administrator may have changed this row while the editor was open.
      if (!await refreshList()) return listUnavailable();
      const latest = i18n.contentEntries().find(matches);
      const changed = expected && (latest?.translation !== expected.translation ||
        latest?.sourceLocale !== expected.sourceLocale || latest?.base !== expected.base);
      if (changed && withdraw) return report('此条目已变更，请核对最新译文后重试。','This entry changed. Check the latest translation and try again.',true);
      if (changed && !confirm(t('此条目已变更，仍要用当前草稿覆盖吗？','This entry changed. Overwrite it with this draft?'))) return;
      if (!expected && latest && !confirm(t('此原文已有译文，确认替换？','This text already has a translation. Replace it?'))) return;
      if (withdraw) await api('entry','DELETE',{kind:item.kind,original:item.original});
      else await api('entry','PUT',item);
      const refreshed = await refreshList();
      if (clear && version === editorVersion) edit(null);
      if (!refreshed) {
        return report(withdraw ? '已撤回，列表未刷新，请重新加载。' : '已发布，列表未刷新，请重新加载。',
          withdraw ? 'Withdrawn. Reload to refresh the list.' : 'Published. Reload to refresh the list.',true,true);
      }
      if (withdraw) report('译文已撤回。','Translation withdrawn.');
      else report('译文已发布。重新进入世界后可见。','Published. Re-enter the world to see the translation.');
    });
  }
  let page = 1, pageSize = 20;
  function rows() {
    const q = el('search').value.trim().toLowerCase();
    const list = el('list');
    list.replaceChildren();
    // The glossary already exists in the shared locale cache. Only render the current page.
    const found = i18n.contentEntries().filter(item => kinds[item.kind] &&
      (item.original + ' ' + item.translation).toLowerCase().includes(q))
      .sort((a,b) => Number(!!a.base)-Number(!!b.base));
    page = Math.min(page, Math.ceil(found.length / pageSize) || 1);
    const start = (page-1)*pageSize;
    window.AdminPagination?.mount(el('table'), {page, pageSize, total:found.length,
      onChange(n,size) { page=n;pageSize=size;rows(); }
    });
    if (!found.length) {
      const empty = list.insertRow().insertCell();
      empty.colSpan=4;
      empty.textContent=t('暂无匹配的译名','No matching translations');
    }
    for (const item of found.slice(start,start+pageSize)) {
      const row = list.insertRow();
      for (const val of [t(...kinds[item.kind]),item.original,item.translation]) row.insertCell().textContent = val;
      const actions = row.insertCell();
      function button(caption,action) {
        const b = document.createElement('button');
        b.className = 'btn-sm btn-secondary';
        b.textContent = caption; b.onclick = action;
        actions.append(b);
        return b;
      }
      button(t('编辑','Edit'),()=>edit(item));
      if (!item.base) {
        const b = button(t('撤回','Withdraw'),()=>{
          if (busy || !confirm(t('撤回此译文，恢复内置译文或原文？','Withdraw this translation and restore the built-in text or original?'))) return;
          return saveEntry(item,true);
        });
        b.dataset.withdraw = '';
        b.disabled = !!busy || !config || !listReady;
      }
    }
  }
  function relabel() {
    if (!panel) return;
    for (const node of panel.querySelectorAll('[data-tr]')) node.textContent = t(...labels[node.dataset.tr]);
    el('site').setAttribute('aria-label',t(...labels.siteHeader));
    for (const opt of el('kind').options) opt.textContent = t(...kinds[opt.value]);
    if (el('provider').options[0]) el('provider').options[0].textContent = t('请选择','Choose a provider');
    if (status) report(...status);
    rows(); updateControls();
  }
  async function open() {
    if (!panel) init();
    relabel();
    return run('load', async () => {
      config = null;
      listReady = false;
      config = await api('settings');
      if (!siteDirty) el('site').value = config.site;
      if (!settingsDirty) {
        el('enabled').checked = config.enabled;
        el('auto').checked = config.auto;
        el('limit').value = config.dailyLimit;
        el('model').value = config.model;
        el('provider').replaceChildren(new Option('',''));
        for (const p of config.providers) el('provider').add(new Option(p.name,p.id));
        el('provider').value = config.providerId || '';
      }
      if (!await refreshList()) return listUnavailable();
      status = null;
      el('notice').textContent = '';
      el('retry').hidden = true;
      relabel();
    });
  }
  window.addEventListener('genesis:locale',relabel);
  return {open};
})();

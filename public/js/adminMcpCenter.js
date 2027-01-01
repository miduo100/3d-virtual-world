/* 本站管理员授权自己的 MCP 客户端。只在签发结果页显示新令牌。 */
(function () {
  'use strict';
  const API = '/api/admin/mcp-center';
  const t = (zh, en) => window.adminText(zh, en);
  const date = value => value ? new Date(value).toLocaleString(t('zh-CN', 'en-US'), { hour12: false }) : '—';
  const expired = item => Date.parse(item.expiresAt) <= Date.now();
  const mode = write => write ? t('对话确认后可修改', 'Confirm changes in chat') : t('只读', 'Read only');
  const copyIcon = () => icon('M9 9h11v12H9zM15 5V3H4v12h1');

  function el(tag, cls, ...items) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    for (const item of items) if (item != null) node.append(item);
    return node;
  }
  const row = (...items) => el('div', 'amc-row', ...items);
  const spread = (...items) => el('div', 'amc-row amc-spread', ...items);
  const muted = text => el('p', 'amc-muted', text);
  const badge = (text, variant = '') => el('span', 'amc-badge ' + variant, text);
  function button(label, onClick, cls) {
    const btn = el('button', cls, label);
    btn.type = 'button';
    btn.onclick = onClick;
    return btn;
  }
  function icon(path) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg'), line = document.createElementNS(ns, 'path');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    line.setAttribute('d', path);
    svg.append(line);
    return svg;
  }
  const symbol = () => icon('M12 2 3.5 5.5v6Q4 18 12 22q8-4 8.5-10.5v-6Z M8.5 11.5l2.5 2.6 4.8-5');

  async function request(path = '', body) {
    const headers = { Authorization: 'Bearer ' + (localStorage.getItem('adminToken') || '') };
    const options = { method: 'GET', headers, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout?.(45000) };
    if (body) {
      options.method = 'POST';
      headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    const response = await fetch(API + path, options);
    const data = await response.json().catch(() => null);
    if (!response.ok || data?.error || (!data && !body)) {
      throw new Error(data?.error || t('请求失败', 'Request failed') + ' (HTTP ' + response.status + ')');
    }
    return data;
  }

  function mount() {
    const actions = document.getElementById('topbarActions');
    if (!actions || window.adminMcpCenter) return;
    const label = el('span'), subtitle = el('small');
    const launch = button(el('span', '', label, subtitle), () => open());
    launch.id = 'amc-launch';
    launch.prepend(symbol());
    launch.setAttribute('aria-haspopup', 'dialog');
    actions.prepend(launch);
    const dialog = el('dialog'), title = el('h2'), meta = el('p', 'amc-muted');
    const refreshBtn = button(icon('M20.5 10a8.5 8.5 0 1 0-2 7.5 M20.5 4v6h-6'), () => refresh());
    const closeBtn = button(icon('M6 6l12 12M6 18 18 6'), close);
    const head = el('header', '', el('div', 'amc-logo', symbol()), el('div', 'amc-heading', title, meta), refreshBtn, closeBtn);
    const nav = el('nav'), notice = el('div', 'amc-notice'), content = el('div', 'amc-content');
    title.id = 'amc-title';
    dialog.id = 'amc-panel';
    dialog.setAttribute('aria-labelledby', title.id);
    notice.setAttribute('role', 'status');
    dialog.append(head, nav, notice, content);
    document.body.append(dialog);

    let page = 'connect', data, saving = false, generation = 0;
    const pages = { connect, drafts: studio, missions: studio, buildSettings: studio, tools, logs };
    const tabs = {};
    for (const key of Object.keys(pages)) {
      const tab = button('', () => { page = key; refresh(); });
      tab.dataset.page = key;
      nav.append(tab);
      tabs[key] = tab;
    }
    const endpoint = () => location.origin + data.endpoint;
    const scopeName = id => {
      if (!id || id === 'common') return t('通用工具', 'General');
      const item = data.scopes.find(s => s.id === id);
      return item ? t(item.label, item.labelEn || item.label) : id;
    };
    function localize() {
      label.textContent = title.textContent = t('MCP 管理中心', 'MCP center');
      subtitle.textContent = t('搭建与运营', 'Build & manage');
      launch.setAttribute('aria-label', title.textContent);
      nav.setAttribute('aria-label', title.textContent);
      for (const [btn, text] of [[refreshBtn, t('刷新', 'Refresh')], [closeBtn, t('关闭', 'Close')]]) {
        btn.title = text;
        btn.setAttribute('aria-label', text);
      }
      tabs.connect.textContent = t('连接与授权', 'Connections');
      tabs.drafts.textContent = t('草稿审阅', 'Drafts');
      tabs.missions.textContent = t('建筑委托', 'Building requests');
      tabs.buildSettings.textContent = t('搭建设置', 'Build settings');
      tabs.tools.textContent = t('工具目录', 'Tools');
      tabs.logs.textContent = t('审计日志', 'Audit log');
      for (const key of Object.keys(tabs)) tabs[key].setAttribute('aria-pressed', String(key === page));
      if (data) meta.textContent = [data.worldName || data.worldId, location.host, data.enabled ? t('已开启', 'Enabled') : t('已关闭', 'Disabled')].filter(Boolean).join(' · ');
    }
    function message(text = '', error = false) {
      notice.textContent = text;
      notice.classList.toggle('amc-error', error);
    }
    function clear() {
      window.adminMcpBuildTokens?.detach();
      dialog.classList.remove('amc-studio');
      for (const field of content.querySelectorAll('textarea')) field.value = '';
      content.replaceChildren();
      content.scrollTop = 0;
    }
    function open(next = 'connect') {
      if (saving || !Object.hasOwn(pages, next)) return;
      if (!dialog.open) dialog.showModal();
      page = next;
      refresh();
    }
    function close() {
      if (saving || !dialog.open) return;
      ++generation;
      clear();
      data = null;
      dialog.close();
      if (location.hash === '#mcp') history.replaceState(history.state, '', location.pathname + location.search);
    }
    function lock(value) {
      saving = value;
      content.inert = nav.inert = refreshBtn.disabled = closeBtn.disabled = value;
    }
    function studio() {
      if (!window.adminMcpBuildTokens) throw new Error(t('搭建面板未加载，请刷新页面。', 'Builder unavailable. Reload the page.'));
      dialog.classList.add('amc-studio');
      window.adminMcpBuildTokens.render(content, page, { meta, open, lock, message });
    }
    async function refresh(success) {
      if (!dialog.open || saving) return;
      const current = ++generation;
      clear();
      message();
      localize();
      content.append(muted(t('正在读取本站设置…', 'Loading site settings…')));
      try {
        const response = await request();
        if (current !== generation) return;
        data = response;
        localize();
        clear();
        pages[page]();
        message(success);
      } catch (error) {
        if (current !== generation) return;
        clear();
        meta.textContent = location.host;
        message(error.message, true);
        content.append(button(t('重新加载', 'Retry'), () => refresh()));
      }
    }
    async function change(path, body, success) {
      if (saving) return;
      lock(true);
      message(t('正在提交…', 'Submitting…'));
      let result, failure, copied;
      try {
        result = await request(path, body);
        if (path === '/tokens' && !result?.token) throw new Error(t('未收到令牌。', 'No token was returned.'));
        if (path === '/connect') {
          if (!result?.text) throw new Error(t('未收到配对说明。', 'No pairing message was returned.'));
          copied = await copy(result.text);
        }
      } catch (error) {
        failure = error.message;
      } finally {
        lock(false);
      }
      if (failure) message(failure + t(' 请刷新核对状态。', ' Refresh to check the current status.'), true);
      else if (path === '/connect') showPairing(result, copied);
      else if (path === '/tokens') showSecret(result.token);
      else await refresh(success);
    }
    async function copy(value) {
      if (!value) return false;
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(value);
          return true;
        }
        const input = el('textarea', 'amc-clipboard');
        input.value = value;
        dialog.append(input);
        input.select();
        try { return document.execCommand('copy'); }
        finally { input.value = ''; input.remove(); }
      } catch { return false; }
    }
    function copyButton(text, read) {
      return button(text, async event => {
        const btn = event.currentTarget;
        const copied = await copy(read());
        if (!btn.isConnected) return;
        if (!copied) return message(t('请手动选择并复制文本。', 'Select and copy the text manually.'), true);
        message();
        btn.textContent = t('已复制', 'Copied');
        setTimeout(() => { btn.textContent = text; }, 1400);
      });
    }

    function connect() {
      const active = data.enabled;
      const name = el('input'), days = el('input'), readOnly = el('input');
      Object.assign(name, { maxLength: 80, placeholder: t('我的 AI 助手', 'My AI assistant'), autocomplete: 'off' });
      Object.assign(days, { type: 'number', min: 1, max: 365, value: 30, required: true });
      readOnly.type = 'checkbox';
      const permissions = el('div', 'amc-scopes');
      const choices = data.scopes.map(scope => {
        const input = el('input');
        Object.assign(input, { type: 'checkbox', value: scope.id, checked: true });
        permissions.append(el('label', '', input, scopeName(scope.id)));
        return input;
      });
      const selected = () => choices.filter(c => c.checked).map(c => c.value);
      const options = el('details', 'amc-options',
        el('summary', '', t('调整权限和有效期', 'Customize access and duration')),
        el('div', 'amc-options-body',
          el('label', 'amc-readonly', readOnly, t('仅允许查询', 'Allow read-only access')),
          el('fieldset', '', el('legend', '', t('授权模块', 'Allowed modules')), permissions),
          el('div', 'amc-fields', el('label', '', t('客户端名称（选填）', 'Client name (optional)'), name),
            el('label', '', t('有效天数', 'Days valid'), days))));
      const heading = el('h3'), access = el('p', 'amc-access'), explanation = el('p', 'amc-explain');
      function describe() {
        const granted = selected(), count = granted.length;
        heading.textContent = granted.includes('build')
          ? count === 1 ? t('让 AI 帮你搭建世界', 'Build your world with AI') : t('用同一个 AI 搭建世界、管理后台', 'Build and manage your world with one AI')
          : t('在 AI 对话里管理本站', 'Manage this site in your AI chat');
        const modules = count === choices.length ? t('全部模块', 'All modules') : t(count + ' 个模块', count + ' modules');
        const duration = days.validity.valid ? t(days.value + ' 天', days.value + ' days') : t('请填写 1–365 天', 'Enter 1–365 days');
        access.textContent = [modules, mode(!readOnly.checked), duration].join('  ·  ');
        explanation.textContent = readOnly.checked
          ? t('AI 只能查询所选模块的数据，不能执行修改。', 'The AI can only read data from the selected modules.')
          : t('先在对话中预览改动。你同意后，由 AI 发出确认指令并执行。', 'Review changes in chat. Once you agree, the AI sends the command to apply them.');
      }
      options.oninput = describe;
      describe();

      function issue(path) {
        const scopes = selected();
        if (!scopes.length || !days.validity.valid) {
          options.open = true;
          if (!scopes.length) {
            choices[0]?.focus();
            return message(t('请至少选择一个模块。', 'Select at least one module.'), true);
          }
          days.reportValidity();
          return;
        }
        const client = name.value.trim() || name.placeholder + ' · ' + date(Date.now());
        change(path, { name: client, scopes, allowWrite: !readOnly.checked, expiresInDays: Number(days.value) });
      }

      const start = button(t('一键复制给 AI', 'Copy for AI'), () => issue('/connect'), 'amc-primary amc-start');
      start.prepend(copyIcon());
      const guide = el('section', 'amc-card amc-hero',
        heading,
        el('p', '', t('一键生成配对密钥，连同本站地址和工具说明一起复制。粘贴到 AI 对话框并发送即可。', 'Copy a new pairing key, site address and tool guide together. Paste the message into your AI chat and send it.')),
        explanation, access, start,
        el('p', 'amc-privacy', active
          ? t('内容含一次性配对码，仅发给你信任的 AI。', 'Includes a one-time pairing code. Send it only to an AI you trust.')
          : t('复制会开启本站 MCP 并恢复其他有效授权。一次性配对码仅发给可信 AI。', 'Copying enables this MCP and restores other valid grants. Share the one-time code only with a trusted AI.')));
      if (!window.isSecureContext) guide.append(el('p', 'amc-warn', t('远程连接请使用 HTTPS。', 'Use HTTPS for remote connections.')));
      guide.append(options);

      const toggle = button(active ? t('关闭统一连接', 'Disable MCP') : t('开启统一连接', 'Enable MCP'), () => {
        const prompt = active
          ? t('暂停本站所有搭建与运营的统一连接？重新开启后，有效授权将恢复。旧版搭建接口不受影响。', 'Pause all unified connections? Valid grants resume when enabled again. The legacy builder endpoint is separate.')
          : t('开启统一连接并恢复本站所有有效授权？', 'Enable unified connections and restore all valid grants?');
        if (confirm(prompt)) change('/settings', { enabled: !active });
      });
      const manual = button(t('生成手动配置', 'Create manual configuration'), () => issue('/tokens'));
      manual.disabled = !active;
      const settings = el('details', 'amc-options',
        el('summary', '', t('高级选项 · 手动配置客户端', 'Advanced · Configure a client manually')),
        el('div', 'amc-options-body',
          muted(t('手动配置沿用上方所选权限和有效期。配置含长期令牌，只能填入客户端设置，切勿发到对话中。', 'Uses the access settings above. The long-lived token belongs in your client settings. Never send it in chat.')),
          el('code', 'amc-url', endpoint()), row(manual, copyButton(t('复制地址', 'Copy URL'), endpoint),
            active ? null : muted(t('手动配置前请先开启统一连接。', 'Enable MCP before manual setup.')))));
      const list = el('section', 'amc-card', spread(el('h3', '', t('我的连接', 'My connections')), toggle));
      if (!data.tokens.length) list.append(muted(t('尚未配对。连接后可在这里查看最近使用时间或撤销授权。', 'No clients yet. Check usage or revoke access here after pairing.')));
      for (const token of data.tokens) {
        const stale = expired(token) || (token.pairPending && Date.parse(token.pairUntil) <= Date.now());
        const valid = !token.revokedAt && !stale;
        const legacy = token.mode !== 'chat';
        const status = token.revokedAt ? t('已撤销', 'Revoked') : stale ? t('已过期', 'Expired')
          : token.pairPending ? t('等待配对', 'Awaiting pairing') : t('有效', 'Valid');
        const revoke = button(t('撤销', 'Revoke'), () => {
          if (confirm(t('撤销此连接的授权？', 'Revoke this connection?') + '\n' + token.name + ' · ' + token.prefix))
            change('/tokens/' + encodeURIComponent(token.id) + '/revoke', {}, t('已撤销授权', 'Access revoked'));
        }, 'amc-danger');
        const modules = choices.every(c => token.scopes.includes(c.value)) ? t('全部模块', 'All modules') : token.scopes.map(scopeName).join(' / ');
        list.append(el('article', 'amc-item',
          spread(row(el('strong', '', token.name), badge(status, valid ? 'amc-ok' : ''), badge(mode(!legacy && token.allowWrite))), valid ? revoke : null),
          valid && legacy ? el('p', 'amc-warn', t('旧连接可继续查询。若要修改或搭建，请使用上方按钮重新连接。', 'Existing access is read only. Reconnect above to make changes or build.')) : null,
          valid && !legacy && !token.scopes.includes('build') ? muted(t('此连接未授权搭建。需要时，勾选「世界搭建与动作」并重新一键复制给 AI。', 'Building is not enabled for this connection. Select World building and motion and use Copy for AI again to include it.')) : null,
          el('p', '', el('code', '', token.prefix + '…'), ' · ', modules),
          muted([token.pairPending ? t('配对截止 ', 'Pair by ') + date(token.pairUntil)
            : t('最近连接 ', 'Last connected ') + (token.lastSeenAt ? date(token.lastSeenAt) : t('尚未连接', 'Never')),
            t('授权到期 ', 'Access expires ') + date(token.expiresAt)].join(' · '))));
      }
      content.append(guide, settings, list);
    }

    function showPairing(result, copied) {
      clear();
      message();
      data.enabled = true;
      localize();
      const heading = el('h3'), next = el('p');
      const field = el('textarea');
      Object.assign(field, { value: result.text, readOnly: true, spellcheck: false, autocomplete: 'off', rows: 8 });
      field.setAttribute('aria-label', t('完整配对说明', 'Full pairing message'));
      const manual = el('details', 'amc-options', el('summary', '', t('查看并手动复制', 'View and copy manually')), field);
      const retry = button('', async () => {
        if (Date.parse(result.pairUntil) <= Date.now()) {
          field.value = '';
          manual.remove();
          retry.disabled = true;
          heading.textContent = t('配对码已过期', 'Pairing code expired');
          next.textContent = t('请查看连接状态。如果尚未配对，请重新生成。', 'Check your connections. If the client is still unpaired, generate a new code.');
          return;
        }
        retry.disabled = true;
        const ok = await copy(field.value);
        retry.disabled = false;
        if (retry.isConnected) showStatus(ok);
      }, 'amc-primary amc-start');
      function showStatus(ok) {
        heading.textContent = ok ? t('已复制，现在发给 AI', 'Copied. Send it to your AI.') : t('配对说明已生成，未能自动复制', 'Your pairing message is ready. Copy failed.');
        next.textContent = ok ? t('打开可信 AI 的对话框，粘贴整段内容并发送。', 'Paste the full message into a trusted AI chat and send it.')
          : t('可以重试，或选中下方整段文字手动复制。重试会使用同一个配对码。', 'Retry or select the complete message below. Retrying uses the same code.');
        retry.textContent = ok ? t('再次复制', 'Copy again') : t('重试复制', 'Retry copy');
        manual.open = !ok;
        if (!ok) { field.focus(); field.select(); }
      }
      content.append(el('section', 'amc-card amc-hero', heading, next,
        el('p', 'amc-privacy', t('配对码仅可使用一次，有效至 ', 'One-time pairing code expires ') + date(result.pairUntil)),
        row(retry, button(t('查看连接状态', 'Check connection'), () => refresh())), manual));
      showStatus(copied);
    }

    function showSecret(token) {
      clear();
      message();
      const field = el('textarea'), config = el('textarea');
      const attr = { readOnly: true, spellcheck: false, autocomplete: 'off', dir: 'ltr' };
      Object.assign(field, attr, { value: token, rows: 2 });
      Object.assign(config, attr, { rows: 11, value: JSON.stringify({ mcpServers: {
        'genesis-admin': { type: 'http', url: endpoint(), headers: { Authorization: 'Bearer ' + token } }
      } }, null, 2) });
      const copyConfig = copyButton(t('复制完整配置', 'Copy full configuration'), () => config.value);
      copyConfig.className = 'amc-primary';
      content.append(el('section', 'amc-card amc-secret',
        el('h3', '', t('令牌已生成，请立即保存', 'Save your new token now')),
        el('p', 'amc-warn', t('令牌和完整配置只显示这一次。切换页面、刷新或关闭后将清除。请勿分享或粘贴到聊天中。', 'The token and configuration disappear when you switch tabs, refresh or close. Keep them private and out of chats.')),
        el('label', '', t('管理令牌', 'Admin token'), field),
        row(copyButton(t('复制令牌', 'Copy token'), () => field.value)),
        el('label', '', t('客户端配置 · Streamable HTTP', 'Client configuration · Streamable HTTP'), config),
        row(copyConfig, button(t('已保存，返回客户端列表', 'Saved, return to clients'), () => refresh()))));
      copyConfig.focus();
    }


    function tools() {
      const search = el('input'), list = el('section', 'amc-card');
      const filters = el('div', 'amc-row amc-filter');
      let category = 'all';
      for (const [key, title] of [['all', t('全部', 'All')], ['build', t('搭建与动作', 'Build and motion')], ['admin', t('后台管理', 'Administration')]]) {
        const option = button(title, () => {
          category = key;
          for (const btn of filters.children) btn.setAttribute('aria-pressed', String(btn === option));
          search.oninput();
        });
        option.setAttribute('aria-pressed', String(key === category));
        filters.append(option);
      }
      search.type = 'search';
      search.placeholder = t('按模块、工具名称或用途搜索', 'Search modules, tools or descriptions');
      search.setAttribute('aria-label', search.placeholder);
      search.oninput = () => {
        const query = search.value.trim().toLowerCase();
        list.replaceChildren();
        for (const tool of data.tools) {
          if (category !== 'all' && Boolean(tool.building) !== (category === 'build')) continue;
          const name = scopeName(tool.scope);
          const text = t(tool.description, tool.descriptionEn || tool.description);
          if (![tool.name, name, text, tool.scope].join(' ').toLowerCase().includes(query)) continue;
          list.append(el('article', 'amc-item',
            spread(el('code', '', tool.name), row(badge(name), badge(mode(tool.write), tool.write ? 'amc-warn' : 'amc-ok'))),
            el('p', '', text)));
        }
        if (!list.childElementCount) list.append(muted(t('未找到匹配工具。', 'No matching tools.')));
      };
      content.append(el('h3', '', t('本站工具', 'Site tools') + ' · ' + data.tools.length),
        muted(t('每个客户端只能使用已获授权的工具。', 'Each client can use only its authorized tools.')), filters, search, list);
      search.oninput();
    }
    function logs() {
      const list = el('section', 'amc-card', el('h3', '', t('最近操作', 'Recent activity')));
      if (!data.logs.length) list.append(muted(t('暂无操作记录。', 'No recent activity.')));
      const labels = {
        enabled: t('已开启', 'Enabled'), disabled: t('已关闭', 'Disabled'), connected: t('已连接', 'Connected'),
        created: t('已创建', 'Created'), revoked: t('已吊销', 'Revoked'), preview: t('预览', 'Preview'),
        pending: t('已请求对话确认', 'Requested confirmation in chat'), approved: t('已执行', 'Executed'),
        cancelled: t('已取消', 'Cancelled'), rejected: t('已拒绝', 'Rejected'),
        pairing: t('等待配对', 'Awaiting pairing'), paired: t('已配对', 'Paired'), executed: t('已执行', 'Executed'), expired: t('已过期', 'Expired'),
        processed: t('已处理', 'Processed'), submitted: t('已送审', 'Submitted for review'), CONFIRM_IN_CHAT: t('等待对话确认', 'Awaiting chat confirmation'),
        read: t('读取', 'Read'), denied: t('无权限', 'Denied'), failed: t('执行失败', 'Failed')
      };
      for (const item of data.logs) list.append(el('article', 'amc-log',
        muted(date(item.createdAt)), el('span', '', item.tokenName || t('管理员', 'Administrator')),
        el('div', '', el('code', '', item.action), item.approvalId ? muted(item.approvalId) : null),
        badge(labels[item.status] || item.status, ['denied', 'failed'].includes(item.status) ? 'amc-error' : '')));
      content.append(list);
    }

    dialog.oncancel = event => { event.preventDefault(); close(); };
    window.addEventListener('pagehide', clear);
    window.addEventListener('genesis:locale', localize);
    localize();
    window.adminMcpCenter = { open, close, refresh: () => refresh() };
    const openFromWorld = () => { if (location.hash === '#mcp' && !dialog.open) open(); };
    window.addEventListener('hashchange', openFromWorld);
    openFromWorld();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();

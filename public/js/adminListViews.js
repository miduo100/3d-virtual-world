// Shared read-only list behavior for assets, reward history, orders and configuration logs.
window.AdminListViews = (() => {
  'use strict';
  const t = (zh, en) => window.adminText(zh, en);
  const id = name => document.getElementById(name);
  const date = value => value ? new Date(value).toLocaleString(window.i18n.getCurrentLocale()) : '—';
  const instances = new Map();
  const node = (tag, text, cls) => {
    const el = document.createElement(tag);
    if (text != null) el.textContent = text;
    if (cls) el.className = cls;
    return el;
  };
  async function read(path, params, signal) {
    const url = new URL(path, location.origin);
    url.search = new URLSearchParams(params);
    const headers = {};
    if (path.startsWith('/api/admin/')) headers.Authorization = 'Bearer ' + localStorage.getItem('adminToken');
    const response = await fetch(url, { signal, headers, cache: 'no-store' });
    if (!response.ok) throw new Error(response.status === 400
      ? t('请检查起止日期', 'Check the date range') : 'HTTP ' + response.status);
    return response.json();
  }
  function describeChange(row) {
    const labels = new Map([
      ['world_name', t('世界名称', 'World name')], ['world_url', t('对外访问地址', 'World URL')],
      ['world_description', t('世界简介', 'World description')], ['allow_guest_teleport', t('游客传送', 'Guest teleportation')],
      ['lod_enabled', t('LOD 分级渲染', 'LOD rendering')], ['lod_near_dist', t('高模最远距离', 'High detail distance')],
      ['lod_mid_far_dist', t('中模最远距离', 'Medium detail distance')], ['lod_far_dist', t('低模最远距离', 'Low detail distance')],
      ['lod_mid_cap_mode', t('中模压缩方式', 'Medium detail method')], ['lod_mid_percent', t('中模保留比例', 'Medium detail percentage')],
      ['lod_mid_max_faces', t('中模面数上限', 'Medium triangle limit')], ['lod_low_target_faces', t('低模目标面数', 'Low triangle target')],
      ['seo_title', t('网站标题', 'Site title')], ['seo_description', t('网站描述', 'Site description')],
      ['seo_keywords', t('网站关键词', 'Site keywords')], ['mcp_build_enabled', t('MCP 搭建开关', 'MCP building access')],
      ['mcp_build_asset_sources', t('MCP 搭建资产来源', 'MCP asset sources')],
      ['api_key', 'API Key'], ['model', t('模型', 'Model')], ['base_url', t('接口地址', 'API URL')]
    ]);
    const key = row.config_key;
    const subject = row.provider || t('AI 服务商', 'AI provider');
    const item = labels.get(key) || key || t('配置', 'settings');
    const target = row.scope === 'provider' ? subject + (key ? ' · ' + item : '') : item;
    let text;
    switch (row.action) {
      case 'config_updated': text = t('更新了 ' + target, 'Updated ' + target); break;
      case 'deleted': text = t('删除了 ' + target, 'Deleted ' + target); break;
      case 'created': text = t('添加了 ' + subject, 'Added ' + subject); break;
      case 'enabled': text = t('启用了 ' + subject, 'Enabled ' + subject); break;
      case 'disabled': text = t('停用了 ' + subject, 'Disabled ' + subject); break;
      case 'set_default': text = t('将 ' + subject + ' 设为默认', 'Set ' + subject + ' as default'); break;
      default: text = [row.action, target].filter(Boolean).join(' · ');
    }
    const line = node('div', text, 'cfg-change');
    if (key && !text.includes(key)) line.append(node('small', key, 'cfg-hint'));
    return line;
  }
  function spec(name, key) {
    const status = t('状态', 'Status');
    const user = t('用户', 'User');
    const reward = t('奖励名称', 'Reward');
    const code = t('兑换码', 'Code');
    const pool = t('奖励池', 'Pool');
    const claimed = t('领取时间', 'Claimed');
    const operator = t('操作人', 'Operator');
    const scope = t('范围', 'Scope');
    const action = t('操作', 'Action');
    const time = t('时间', 'Time');
    const search = ['q', t('用户、奖励名或兑换码', 'User, reward or code')];
    const unknown = t('未知', 'Unknown');
    const states = {
      used: t('已使用', 'Used'), unused: t('未使用', 'Unused'),
      claimed: t('已领取', 'Claimed'), unclaimed: t('未领取', 'Unclaimed'),
      active: t('场上', 'Active'), picked: t('已领', 'Picked up'),
      expired: t('已过期', 'Expired'), cleared: t('已清空', 'Cleared'),
      pending: t('待处理', 'Pending'), completed: t('已完成', 'Completed'),
      cancelled: t('已取消', 'Cancelled'), failed: t('失败', 'Failed'), refunded: t('已退款', 'Refunded')
    };
    const statusFilter = (...keys) => ['status', t('全部状态', 'All statuses'),
      Object.fromEntries(keys.map(k => [k, states[k]]))];
    const actions = {
      config_updated: t('更新配置', 'Update configuration'), deleted: t('删除配置', 'Delete configuration'),
      created: t('新增服务商', 'Add provider'), enabled: t('启用', 'Enable'),
      disabled: t('停用', 'Disable'), set_default: t('设为默认', 'Set default')
    };
    const scopes = { provider: t('AI 服务', 'AI services'), system: t('系统参数', 'System settings') };
    switch (name) {
      case 'models': return {
        host: 'uploaded-models-content', path: '/api/uploaded-models',
        params: () => ({
          q: id('uploaded-search').value.trim(), fileType: id('uploaded-type-filter').value,
          sort: id('uploaded-sort').value
        }),
        render: data => {
          window.renderUploadedModels(data.models, data.split);
          // The older badge extension only sees the current page. Keep its row
          // markers and label the summary with the library-wide totals.
          const stats = id('agent-desc-stats');
          if (!stats) return;
          const { model_count: total, described_count: filled } = data.split || {};
          if (filled == null) {
            stats.prepend(t('本页 · ', 'This page · '));
            return;
          }
          stats.textContent = t('全库 AI 描述已填 ', 'Library AI descriptions completed ') + filled + ' / ' + total +
            (filled < total
              ? t('，尚有 ' + (total - filled) + ' 个未填，可在「编辑标签」中补充。',
                ' · ' + (total - filled) + ' missing. Use Edit tags to add a description.')
              : ' ✓');
        }
      };
      case 'geometry': return {
        host: 'geometry-buildings-list', path: '/api/admin/geometry-buildings',
        filters: [['q', t('模型名称、模板或 ID', 'Model, template or ID')]],
        headers: ['ID', t('模型名称', 'Model'), t('模板', 'Template'), t('创建时间', 'Created'), action],
        cells: b => {
          const group = node('div', null, 'btn-group');
          const place = node('button', window.i18n.t('adminAssets.place'), 'btn btn-sm btn-blue');
          const remove = node('button', window.i18n.t('adminAssets.delete'), 'btn btn-sm btn-danger');
          place.onclick = () => window.placeGeometryBuilding(b.id);
          remove.onclick = () => window.deleteGeometryBuilding(b.id);
          const inspect = node('button', t('预览', 'Preview'), 'btn btn-sm gs-inspect');
          inspect.onclick = () => window.GeometryStudio.inspect(b.id);
          group.append(inspect, place, remove);
          return [b.id, b.name, window.GeometryStudio.templateName(b.templateId), date(b.createdAt), group];
        }
      };
      case 'issued': return {
        host: 'issued-content', path: '/api/admin/issued-rewards', dateLabel: claimed,
        filters: [search, ['pool', pool], statusFilter('used', 'unused')],
        headers: [user, reward, code, pool, claimed, status],
        cells: r => [r.username || r.user_id, window.i18n.content('reward', r.reward_name), r.code, window.i18n.content('rewardPool', r.pool_name), date(r.acquired_at),
          r.is_used ? states.used : states.unused]
      };
      case 'codes': return {
        host: 'reward-detail-list', path: '/api/admin/reward-pools/' + encodeURIComponent(key) + '/codes',
        dateLabel: t('导入时间', 'Imported'),
        filters: [search, statusFilter('claimed', 'unclaimed')],
        headers: [reward, code, status, user, t('导入时间', 'Imported'), claimed],
        cells: r => [window.i18n.content('reward', r.reward_name), r.code, r.is_claimed ? states.claimed : states.unclaimed,
          r.username, date(r.created_at), date(r.claimed_at)]
      };
      case 'pickups': return {
        host: 'reward-detail-list', path: '/api/admin/pickup-rules/' + encodeURIComponent(key) + '/records',
        dateLabel: t('发放时间', 'Distributed'),
        filters: [['q', t('用户或奖励名', 'User or reward')], ['pool', pool],
          statusFilter('active', 'picked', 'expired', 'cleared')],
        headers: [t('轮次', 'Round'), status, pool, reward, user, 'X / Z', t('发放时间', 'Distributed'), claimed],
        cells: r => [r.round_no, states[r.status] || r.status, window.i18n.content('rewardPool', r.pool_name), window.i18n.content('reward', r.reward_name), r.username,
          [r.position?.x, r.position?.z].join(' / '), date(r.spawned_at), date(r.picked_at)]
      };
      case 'orders': return {
        host: 'orders-content', path: '/api/admin/orders', dateLabel: t('下单时间', 'Ordered'),
        filters: [['q', t('订单 ID 或买家', 'Order ID or buyer')],
          statusFilter('pending', 'completed', 'cancelled', 'failed', 'refunded')],
        headers: [t('订单 ID', 'Order ID'), t('买家', 'Buyer'), t('数量', 'Quantity'), t('总价', 'Total'), status, time],
        cells: r => [r.id, r.username || r.buyer_id, r.quantity, r.total_price == null ? '—' : '¥' + r.total_price,
          states[r.status] || r.status, date(r.created_at)]
      };
      case 'audit': return {
        host: 'config-audit-logs', path: '/api/admin/audit-history', dateLabel: time,
        filters: [['q', t('搜索配置键或服务商', 'Setting key or provider')],
          ['scope', t('全部范围', 'All scopes'), scopes],
          ['action', t('全部操作', 'All actions'), actions],
          ['operator', t('操作人或管理员 ID', 'Operator or admin ID')],
          ['unknown', t('全部操作人', 'All operators'), { '1': t('仅未知操作人', 'Unknown operators') }]],
        headers: [time, operator, t('变更内容', 'Change'), scope, 'IP'],
        cells: r => [date(r.changed_at), r.username || (r.changed_by == null ? unknown : '#' + r.changed_by),
          describeChange(r), scopes[r.scope] || r.scope, r.ip_address]
      };
    }
  }

  function filters(state, values = {}) {
    const view = state.view;
    if (!view.filters) return;
    const bar = node('form', null, 'search-bar');
    bar.autocomplete = 'off';
    const dates = ['issued','orders','codes','pickups'].includes(state.name) ? node('div', null, 'eco-dates') : null;
    const fields = [...view.filters];
    const advanced = state.name === 'audit' ? node('div', null, 'cfg-advanced') : null;
    const more = advanced && node('button', t('更多筛选', 'More filters'), 'cfg-btn');
    function expand(open) {
      advanced.hidden = !open;
      more.setAttribute('aria-expanded', String(open));
      more.textContent = open ? t('收起筛选', 'Fewer filters') : t('更多筛选', 'More filters');
    }
    if (advanced) {
      advanced.id = 'cfg-audit-advanced';
      more.type = 'button';
      more.setAttribute('aria-controls', advanced.id);
      more.onclick = () => expand(advanced.hidden);
      expand(['from','to','operator','unknown'].some(k => values[k]) || state.bar?.querySelector('.cfg-advanced')?.hidden === false);
    }
    if (view.dateLabel) {
      fields.push(['from', t('起始日期', 'From')], ['to', t('截止日期', 'Through')]);
    }
    for (const [name, label, options] of fields) {
      const dateField = name === 'from' || name === 'to';
      const group = dates && dateField ? dates : advanced && ['from','to','operator','unknown'].includes(name) ? advanced : bar;
      const field = node(options ? 'select' : 'input');
      field.name = name;
      field.setAttribute('aria-label', label);
      field.title = label;
      if (options) {
        field.add(new Option(label, ''));
        for (const [value, text] of Object.entries(options)) field.add(new Option(text, value));
      } else if (name === 'from' || name === 'to') {
        field.type = 'date';
        field.style.colorScheme = 'dark';
        if (!advanced) group.append(node('span', name === 'from' ? view.dateLabel : '–'));
      } else {
        field.type = 'text';
        field.placeholder = label;
        field.maxLength = 500;
      }
      field.value = values[name] || '';
      if (group === advanced && field.type === 'date') {
        const dateLabel = node('label', label);
        dateLabel.append(field);
        group.append(dateLabel);
      } else group.append(field);
    }
    if (dates) bar.append(dates);
    bar.style.alignItems = 'center';
    const submit = node('button', t('查询', 'Search'), 'btn btn-sm btn-blue');
    const reset = node('button', t('重置', 'Reset'), 'btn btn-sm');
    reset.type = 'button';
    reset.onclick = () => {
      bar.reset();
      if (bar.elements.namedItem('operator')) bar.elements.namedItem('operator').disabled = false;
      reload(state, 1);
    };
    bar.onsubmit = e => { e.preventDefault(); reload(state, 1); };
    bar.oninput = e => {
      if (e.target.type === 'text') schedule(state);
    };
    bar.onchange = e => {
      if (e.target.type !== 'text') {
        if (e.target.name === 'unknown') {
          const operator = bar.elements.namedItem('operator');
          operator.disabled = Boolean(e.target.value);
          if (operator.disabled) operator.value = '';
        }
        reload(state, 1);
      }
    };
    if (advanced) {
      submit.className = 'cfg-btn cfg-primary';
      reset.className = 'cfg-btn';
      bar.append(more, advanced);
      advanced.addEventListener('input', () => { more.classList.toggle('is-filtered', [...advanced.querySelectorAll('select,input')].some(el => el.value)); });
      more.classList.toggle('is-filtered', ['from','to','operator','unknown'].some(k => values[k]));
      bar.addEventListener('reset', () => more.classList.remove('is-filtered'));
    }
    if (values.unknown === '1') bar.elements.namedItem('operator').disabled = true;
    bar.append(submit, reset);
    if (state.bar) state.bar.replaceWith(bar);
    else state.host.before(bar);
    state.bar = bar;
  }

  function table(state, data) {
    const { host, view } = state;
    if (view.render) return view.render(data);
    if (!data.rows.length) {
      host.replaceChildren(node('div', t('暂无符合条件的记录', 'No matching records'), 'empty'));
      return;
    }
    const wrap = node('div', null, 'table-wrap ap-scroll');
    const grid = node('table');
    const header = grid.createTHead().insertRow();
    for (const text of view.headers) header.append(node('th', text));
    const body = grid.createTBody();
    for (const row of data.rows) {
      const tr = body.insertRow();
      for (const value of view.cells(row)) {
        const td = tr.insertCell();
        if (['audit','issued','orders','codes','pickups'].includes(state.name)) td.dataset.label = view.headers[td.cellIndex];
        if (state.name === 'orders' && td.cellIndex === 4) td.dataset.status = row.status;
        if (value instanceof Node) td.append(value);
        else td.textContent = value ?? '—';
        td.style.overflowWrap = 'anywhere';
      }
    }
    wrap.append(grid);
    host.replaceChildren(wrap);
  }

  function getState(name, key) {
    if (instances.has(name)) return instances.get(name);
    const view = spec(name, key);
    const host = id(view.host);
    host.classList.remove('empty', 'loading');
    host.removeAttribute('data-i18n');
    const state = { name, key, view, host, page: 1, size: 20 };
    instances.set(name, state);
    filters(state);
    return state;
  }
  function schedule(state) {
    clearTimeout(state.timer);
    state.controller?.abort();
    state.timer = setTimeout(() => reload(state, 1), 240);
  }
  async function reload(state, page = state.page, pageSize = state.size) {
    clearTimeout(state.timer);
    state.controller?.abort();
    const { signal } = state.controller = new AbortController();
    const { host, bar, view } = state;
    const fields = view.params ? view.params() : Object.fromEntries(new FormData(bar));
    const signature = JSON.stringify(fields);
    if (signature !== state.signature) page = 1;
    state.signature = signature;
    state.page = page;
    state.size = pageSize;
    if (!state.loaded) host.replaceChildren(node('div', t('加载中…', 'Loading…'), 'loading'));
    host.setAttribute('aria-busy', 'true');
    try {
      const data = await read(view.path, { ...fields, page, pageSize }, signal);
      if (signal.aborted) return;
      const last = Math.max(1, Math.ceil(data.total / data.pageSize));
      if (data.page > last) return reload(state, last, pageSize);
      state.page = data.page;
      table(state, data);
      window.AdminPagination.mount(host, { total: data.total, page: data.page, pageSize: data.pageSize,
        onChange: (n, size) => reload(state, n, size) });
      state.loaded = true;
    } catch (err) {
      if (signal.aborted) return;
      window.AdminPagination.clear(host);
      const retry = node('button', t('重试', 'Retry'), 'btn btn-sm');
      retry.onclick = () => reload(state);
      host.replaceChildren(node('span', t('加载失败 ', 'Could not load ') + err.message + ' '), retry);
    } finally {
      if (!signal.aborted) host.removeAttribute('aria-busy');
    }
  }
  function details(name, key, title) {
    const modal = node('dialog', null, 'modal-box eco-records');
    modal.style.cssText = 'margin:auto;color:var(--text);max-width:1080px';
    const head = node('div', null, 'modal-header');
    const close = node('button', t('关闭', 'Close'), 'btn btn-sm');
    close.onclick = () => modal.close();
    head.append(node('h2', title), close);
    const host = node('div');
    host.id = 'reward-detail-list';
    modal.append(head, host);
    document.body.append(modal);
    const state = getState(name, key);
    modal.onclose = () => {
      clearTimeout(state.timer);
      state.controller?.abort();
      instances.delete(name);
      modal.remove();
    };
    modal.showModal();
    return reload(state);
  }
  window.addEventListener('genesis:locale', () => {
    for (const state of instances.values()) {
      state.view = spec(state.name, state.key);
      if (state.bar) filters(state, Object.fromEntries(new FormData(state.bar)));
      if (state.host.getClientRects().length) reload(state);
    }
  });
  return {
    load: name => reload(getState(name)),
    filterModels: () => schedule(getState('models')),
    details,
    untaggedIds: async () => (await read('/api/admin/untagged-model-ids')).ids
  };
})();

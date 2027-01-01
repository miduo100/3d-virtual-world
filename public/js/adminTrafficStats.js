/**
 * 管理后台「数据统计」页前端（隔离式，独立 JS，零耦合）
 *
 * 核心语义：打开页面只读 GET 缓存、零计算；只有点「刷新统计」才 POST 聚合。
 * 风格：紧凑、无框、小字号、暗色（沿用后台 CSS 变量）。
 */
(function () {
  'use strict';

  const API = '/api/admin/traffic-insights';
  const CAT = { get human() { return adminText("真人", "People"); }, get resident() { return adminText("常驻客户端", "Persistent clients"); }, get crawler() { return adminText("爬虫·AI", "Crawlers and AI"); }, get self() { return adminText("自己人", "Internal"); } };
  const CAT_COLOR = { human: '#3fb950', resident: '#58a6ff', crawler: '#f0883e', self: '#a371f7' };

  let loadSequence = 0;
  let refreshing = false;
  let rangeChosen = false;
  let currentRange = 7;
  let cacheData = null;
  let bound = false;

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function fmtDuration(sec) {
    if (!sec || sec < 0) return '—';
    sec = Math.round(sec);
    if (sec < 60) return sec + 's';
    const m = Math.floor(sec / 60);
    if (m < 60) return m + 'm ' + (sec % 60) + 's';
    return Math.floor(m / 60) + 'h ' + (m % 60) + 'm';
  }
  function fmtTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '—';
    const bj = new Date(d.getTime() + 8 * 3600000);
    return bj.toISOString().replace('T', ' ').slice(0, 16);
  }
  function rangeLabel(days) {
    return days === 1 ? adminText("今日", "Today") : adminText("近", "Last ") + days + adminText("天", " days");
  }

  async function request(method, body, suffix = '') {
    const token = localStorage.getItem('adminToken');
    const res = await fetch(API + suffix, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: 'Bearer ' + token } : {})
      },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    if (res.status === 401 || res.status === 403) {
      localStorage.removeItem('adminToken');
      localStorage.removeItem('adminUser');
      window.location.href = '/admin_login.html';
      throw new Error(adminText("管理员权限不足或登录已过期", "Admin access required or session expired"));
    }
    if (res.status === 409) throw new Error(adminText("快照已更新，请重新打开数据统计。", "Snapshot changed. Reopen traffic stats."));
    if (res.status === 429) throw new Error(adminText("正在统计或刚刷新过，请稍后再试。", "Stats are refreshing or were just updated. Try again shortly."));
    if (!res.ok) throw new Error(adminText("读取或生成统计失败", "Could not read or generate stats"));
    return res.json();
  }

  /** 注入本页专用紧凑样式（作用域限定 #page-data-stats） */
  function ensureStyle() {
    if ($('dst-style')) return;
    const st = document.createElement('style');
    st.id = 'dst-style';
    st.textContent = `
      #page-data-stats .dst-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:14px;font-size:12px;}
      #page-data-stats .dst-toolbar select,#page-data-stats .dst-toolbar button{padding:5px 9px;font-size:12px;border:1px solid var(--border);border-radius:5px;background:rgba(0,0,0,.35);color:var(--text);cursor:pointer;}
      #page-data-stats .dst-toolbar button:hover{border-color:#58a6ff;}
      #page-data-stats .dst-toolbar button:disabled{opacity:.55;cursor:not-allowed;}
      #page-data-stats .dst-btn-primary{background:#1f6feb !important;border-color:#1f6feb !important;color:#fff !important;}
      #page-data-stats .dst-stamp{color:#8b949e;font-size:11px;margin-left:auto;}
      #page-data-stats .dst-sec{margin-bottom:16px;}
      #page-data-stats .dst-sec-title{font-size:12px;font-weight:600;color:#c9d1d9;margin:0 0 8px 0;padding-bottom:5px;border-bottom:1px solid var(--border);}
      #page-data-stats .dst-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:8px;}
      #page-data-stats .dst-kpi{background:rgba(255,255,255,.02);border:1px solid var(--border);border-radius:5px;padding:8px 10px;}
      #page-data-stats .dst-kpi .k{font-size:11px;color:#8b949e;margin-bottom:3px;}
      #page-data-stats .dst-kpi .v{font-size:18px;font-weight:600;line-height:1.2;}
      #page-data-stats .dst-kpi .s{font-size:10px;color:#8b949e;margin-top:3px;}
      #page-data-stats .dst-dot{display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:5px;vertical-align:middle;}
      #page-data-stats .dst-funnel{display:flex;align-items:stretch;gap:6px;flex-wrap:wrap;}
      #page-data-stats .dst-step{flex:1;min-width:110px;background:rgba(255,255,255,.02);border:1px solid var(--border);border-radius:5px;padding:8px 10px;}
      #page-data-stats .dst-step .k{font-size:11px;color:#8b949e;}
      #page-data-stats .dst-step .v{font-size:17px;font-weight:600;margin-top:3px;}
      #page-data-stats table.dst-tbl{width:100%;border-collapse:collapse;font-size:11px;}
      #page-data-stats table.dst-tbl th,#page-data-stats table.dst-tbl td{padding:5px 8px;border-bottom:1px solid var(--border);text-align:left;white-space:nowrap;}
      #page-data-stats table.dst-tbl th{color:#8b949e;font-weight:600;}
      #page-data-stats .dst-scroll{max-width:100%;overflow:auto;}
      #page-data-stats .dst-scroll th{position:sticky;top:0;background:var(--card,#161b22);z-index:1;}
      #page-data-stats details{margin:8px 0;}
      #page-data-stats summary{color:#79b8ff;cursor:pointer;font-size:12px;padding:4px 0;}
      #page-data-stats .dst-filters{display:flex;flex-wrap:wrap;gap:8px;margin:6px 0;}
      #page-data-stats .dst-filters input,#page-data-stats .dst-filters select{max-width:100%;font-size:12px;color:var(--text);background:var(--bg,#0d1117);border:1px solid var(--border);border-radius:5px;padding:5px 8px;}
      #page-data-stats .dst-notice{color:#e3b341;margin-top:4px;}
      #page-data-stats .dst-stamp{overflow-wrap:anywhere;}
      #page-data-stats .dst-scroll[aria-busy="true"]{opacity:.6;}
      #page-data-stats .dst-tag{display:inline-block;padding:1px 6px;border-radius:3px;font-size:10px;color:#fff;}
      #page-data-stats .dst-empty{color:#8b949e;font-size:12px;padding:14px 0;}
      #page-data-stats .dst-note{color:#8b949e;font-size:11px;margin-top:6px;overflow-wrap:anywhere;}
      #page-data-stats .dst-bars{display:flex;align-items:flex-end;gap:5px;height:108px;padding-top:6px;overflow-x:auto;}
      #page-data-stats .dst-bar-col{flex:1;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;gap:2px;font-size:9px;color:#8b949e;}
      #page-data-stats .dst-bar-pair{display:flex;align-items:flex-end;gap:2px;height:70px;width:100%;justify-content:center;}
      #page-data-stats .dst-bar{width:8px;border-radius:2px 2px 0 0;min-height:1px;}
    `;
    document.head.appendChild(st);
  }

  function setLabel(el, text) {
    if (!el) return;
    el.removeAttribute('data-i18n');
    el.textContent = text;
  }

  function renderLabels() {
    const section = (id, text) => setLabel($(id)?.closest('.dst-sec')?.querySelector('.dst-sec-title'), text);
    section('dst-composition', adminText('访问构成（按独立 IP 估算，包含机器和内部访问）', 'Traffic mix by unique IP, including bots and internal traffic'));
    section('stat-users', adminText('世界统计（快照时的总量与当日数据，访客按进入世界的会话标识去重）', 'World snapshot and daily metrics. Visitors are distinct session IDs entering the world.'));
    section('dst-funnel', adminText('访问与业务量', 'Traffic and activity'));
    section('dst-topips', adminText('IP 排行（按请求量列出前 10）', 'Top 10 IPs by request volume'));
    section('dst-trend', adminText('每日独立 IP 趋势（不含内部访问）', 'Daily unique IPs excluding internal traffic'));
    const card = (id, text) => setLabel($(id)?.closest('.stat-card')?.querySelector('.label'), text);
    card('stat-online', adminText('快照时在线', 'Online at snapshot'));
    card('stat-today', adminText('快照当日传送', 'Trips on snapshot day'));
    card('stat-visitors', adminText('快照当日访客', 'Visitors on snapshot day'));
    card('stat-avg-stay', adminText('游客平均停留', 'Avg. guest stay'));
    card('stat-guest-ratio', adminText('快照当日游客占比', 'Guest share on snapshot day'));
  }

  function renderWorldCards(d) {
    const set = (id, text) => { const el = $(id); if (el) el.textContent = text ?? '—'; };
    const w = d?.worldStats || {};
    set('stat-users', w.users);
    set('stat-characters', w.characters);
    set('stat-buildings', w.buildings);
    set('stat-portals', w.portals);
    set('stat-worlds', w.remoteWorlds);
    set('stat-teleports', w.totalTeleports);
    set('stat-today', w.todayTeleports);
    const on = w.online || {};
    set('stat-online', on.total);
    set('stat-online-sub', d ? adminText('游客 ', 'Guests ') + (on.guest ?? '—') + adminText(' · 登录 ', ' · Signed in ') + (on.user ?? '—') : '');
    const tv = w.todayVisitors || {};
    set('stat-visitors', tv.uv);
    set('stat-visitors-sub', d ? adminText('会话 ', 'Sessions ') + (tv.sessions ?? '—') : '');
    const avg = w.avgStay?.guest || {};
    set('stat-avg-stay', fmtDuration(avg.avgSec));
    const period = d?.startDate ? rangeLabel(d.rangeDays) : adminText('旧版近 7 天', 'Legacy 7 days');
    set('stat-avg-stay-sub', d ? period + adminText(' · 已结束 ≥10秒 · 中位 ', ' · Closed ≥10s · Median ') + fmtDuration(avg.medianSec) : '');
    const ratio = tv.uv ? Math.round((tv.guest_uv / tv.uv) * 100) : null;
    set('stat-guest-ratio', ratio === null ? '—' : ratio + '%');
    set('stat-guest-ratio-sub', d ? adminText('游客访客数 / 全部访客数', 'Guest visitors / all visitors') : '');
  }

  function renderComposition(d) {
    const c = d.composition || {};
    const keys = ['human', 'resident', 'crawler', 'self'];
    const total = keys.reduce((s, k) => s + (c[k] || 0), 0);
    const host = $('dst-composition');
    if (!host) return;
    host.innerHTML = keys.map(k =>
      '<div class="dst-kpi"><div class="k"><span class="dst-dot" style="background:' + CAT_COLOR[k] + '"></span>' +
      CAT[k] + (' ' + adminText("独立 IP", "unique IPs") + '</div><div class="v">') + (c[k] || 0) + '</div>' +
      '<div class="s">' + (total ? Math.round((c[k] || 0) / total * 100) + '%' : '0%') + (' ' + adminText("占比", "share") + '</div></div>')
    ).join('') +
      ('<div class="dst-kpi"><div class="k">' + adminLabel("独立 IP 合计", "Total unique IPs") + '</div><div class="v">') + total + '</div>' +
      ('<div class="s">' + adminText("覆盖", "Covers") + ' ') + (d.logDaysCovered || 0) + (' ' + adminText("天日志", " days of logs") + '</div></div>');
  }

  function table(kind, rows) {
    if (!rows.length) return '<div class="dst-empty">' + adminText('没有符合条件的记录', 'No matching records') + '</div>';
    const isIp = kind === 'ips';
    const title = kind === 'accounts' ? adminText('失败账号', 'Account') : 'IP';
    const headings = isIp ? [
      'IP', adminText('分类', 'Category'), adminText('请求数', 'Requests'),
      adminText('交互请求数', 'Interactive requests'), adminText('活跃天数', 'Active days'),
      adminText('首次访问', 'First visit'), adminText('末次访问', 'Last visit')
    ] : [title, adminText('失败次数', 'Failures')];
    const tr = rows.map(r => {
      if (!isIp) return '<tr><td>' + esc(r.username ?? r.ip) + '</td><td>' + esc(r.count) + '</td></tr>';
      const category = Object.hasOwn(CAT, r.category) ? r.category : null;
      const tag = '<span class="dst-tag" style="background:' + (CAT_COLOR[category] || '#666') + '">' + esc(CAT[category] || '—') + '</span>';
      return '<tr><td>' + esc(r.ip) + '</td><td>' + tag + '</td>' +
        [r.req, r.interaction, r.days, fmtTime(r.first), fmtTime(r.last)].map(v => '<td>' + esc(v) + '</td>').join('') + '</tr>';
    }).join('');
    return '<table class="dst-tbl"><thead><tr>' + headings.map(x => '<th>' + x + '</th>').join('') +
      '</tr></thead><tbody>' + tr + '</tbody></table>';
  }

  // 排行榜只展示头部，展开后每次仅向服务端请求当前页。旧快照保留可查范围提示。
  function addDetails(host, kind, label, d) {
    const box = document.createElement('details');
    const placeholder = kind === 'accounts' ? adminText('搜索账号', 'Search accounts') : adminText('搜索 IP', 'Search IPs');
    const select = kind === 'ips' ? '<select aria-label="' + adminText('访问分类', 'Traffic category') + '">' +
      '<option value="">' + adminText('全部分类', 'All categories') + '</option>' +
      Object.keys(CAT).map(k => '<option value="' + k + '">' + CAT[k] + '</option>').join('') + '</select>' : '';
    box.innerHTML = '<summary>' + (d.detailsAvailable ? adminText('查看全部', 'View all ') : adminText('查看旧版排行 · ', 'View legacy ranking · ')) + label + '</summary>' +
      (d.detailsAvailable ? '' : '<div class="dst-note">' + adminText('旧快照只保留 IP 前 50、异常各前 20。请刷新统计生成完整明细。', 'Only the top 50 IPs and top 20 failures per list were saved. Refresh stats to generate full details.') + '</div>') +
      '<div class="dst-filters"><input type="search" maxlength="100" placeholder="' + placeholder + '" aria-label="' + placeholder + '">' +
      select + '<button type="button" class="btn btn-sm">' + adminText('重置', 'Reset') + '</button></div>' +
      '<div class="dst-scroll" aria-live="polite"></div>';
    host.appendChild(box);
    const search = box.querySelector('input');
    const category = box.querySelector('select');
    const content = box.querySelector('.dst-scroll');
    let serial = 0, timer, pageSize = 20;
    async function load(page = 1, size = pageSize) {
      clearTimeout(timer);
      if (!box.isConnected || cacheData !== d) return;
      const seq = ++serial;
      pageSize = size;
      const params = new URLSearchParams({
        kind, generatedAt: d.generatedAt, page, pageSize, search: search.value.trim(), category: category?.value || ''
      });
      content.setAttribute('aria-busy', 'true');
      try {
        const result = await request('GET', null, '/details?' + params);
        if (seq !== serial || cacheData !== d) return;
        content.innerHTML = table(kind, result.rows);
        window.AdminPagination.mount(content, { ...result, onChange: load });
      } catch (e) {
        if (seq !== serial || cacheData !== d) return;
        window.AdminPagination.clear(content);
        content.textContent = e.message;
      } finally {
        if (seq === serial) content.removeAttribute('aria-busy');
      }
    }
    box.addEventListener('toggle', () => { if (box.open && !serial) load(); });
    search.addEventListener('input', () => {
      ++serial;
      clearTimeout(timer);
      timer = setTimeout(() => load(), 250);
    });
    search.addEventListener('keydown', e => { if (e.key === 'Enter') load(); });
    category?.addEventListener('change', () => load());
    box.querySelector('button').onclick = () => {
      search.value = '';
      if (category) category.value = '';
      load();
    };
  }

  function renderAnomalies(d) {
    const a = d.anomalies || {};
    const host = $('dst-anomalies');
    const cards = [
      [adminText('账号不存在（失败次数）', 'Account not found (attempts)'), a.failCount],
      [adminText('失败账号数', 'Distinct accounts'), a.distinctAccounts],
      [adminText('涉及 IP 数', 'Distinct IPs'), a.distinctIps]
    ];
    host.innerHTML = '<div class="dst-grid">' + cards.map(([k, v]) =>
      '<div class="dst-kpi"><div class="k">' + k + '</div><div class="v">' + esc(v ?? 0) + '</div></div>'
    ).join('') + '</div>';
    for (const [kind, label, rows] of [
      ['accounts', adminText('失败账号', 'failed accounts'), a.topAccounts],
      ['repeatedIps', adminText('重复失败 IP', 'repeat failure IPs'), a.repeatedIps]
    ]) {
      const note = document.createElement('div');
      note.className = 'dst-note';
      const entries = (rows || []).slice(0, 5).map(r => (r.username ?? r.ip) + ' × ' + r.count);
      note.textContent = label + adminText('前 5 · ', ' · Top 5 · ') + (entries.join('、') || adminText('无', 'None'));
      host.appendChild(note);
      if (entries.length) addDetails(host, kind, label, d);
    }
  }

  function renderFunnel(d) {
    const f = d.funnel || {};
    const steps = [
      [adminText('估计真人访客（独立 IP）', 'Estimated people (unique IPs)'), f.humanVisitors],
      [adminText('新增注册（账号）', 'Sign-ups (accounts)'), f.registrations],
      [adminText('用户成功登录（次）', 'User sign-ins (events)'), f.successfulLogins],
      [adminText('新建订单（笔）', 'Orders created (orders)'), f.orders]
    ];
    $('dst-funnel').innerHTML = '<div class="dst-funnel">' + steps.map(([k, v]) =>
      '<div class="dst-step"><div class="k">' + k + '</div><div class="v">' + esc(v ?? '—') + '</div></div>'
    ).join('') + '</div><div class="dst-note">' +
      adminText('访客按有日志的日期估算。注册、登录和订单各自独立计数，未跟踪同一批人。', 'Visitor estimates use dates with logs. Sign-ups, logins and orders are separate counts without cohort tracking.') + '</div>';
  }

  function renderTopIps(d) {
    const rows = d.topIps || [];
    const host = $('dst-topips');
    host.innerHTML = '<div class="dst-scroll">' + table('ips', rows.slice(0, 10)) + '</div>';
    if (rows.length) addDetails(host, 'ips', adminText('访问 IP', 'visitor IPs'), d);
  }

  function renderTrend(d) {
    const rows = d.dailyTrend || [];
    const host = $('dst-trend');
    if (!host) return;
    if (!rows.length) { host.innerHTML = ('<div class="dst-empty">' + adminLabel("暂无趋势数据", "No trend data yet") + '</div>'); return; }
    const max = Math.max(1, ...rows.map(r => Math.max(r.human || 0, r.machine || 0)));
    host.innerHTML =
      ('<div class="dst-note" style="margin-bottom:4px"><span class="dst-dot" style="background:#3fb950"></span>' + adminText("真人", "People") + '　') +
      ('<span class="dst-dot" style="background:#f0883e"></span>' + adminText("机器/常驻/爬虫", "Bots / persistent clients / crawlers") + '</div>') +
      '<div class="dst-bars">' + rows.map(r =>
        '<div class="dst-bar-col" title="' + r.day + (' ' + adminText("真人", "People") + ' ') + r.human + (' ' + adminText("/ 机器", "/ Bots") + ' ') + r.machine + '">' +
          '<div class="dst-bar-pair">' +
            '<div class="dst-bar" style="height:' + Math.max(1, Math.round((r.human || 0) / max * 68)) + 'px;background:#3fb950"></div>' +
            '<div class="dst-bar" style="height:' + Math.max(1, Math.round((r.machine || 0) / max * 68)) + 'px;background:#f0883e"></div>' +
          '</div><span>' + esc(r.day.slice(5)) + '</span>' +
        '</div>'
      ).join('') + '</div>';
  }

  function periodLabel(d) {
    const dates = d.startDate && d.endDate ? d.startDate + ' — ' + d.endDate : adminText('旧版统计', 'Legacy snapshot');
    return rangeLabel(d.rangeDays) + ' · ' + dates;
  }

  function coverage(d) {
    return adminText('访问日志 ', 'Access logs ') + (d.logDaysCovered ?? 0) + '/' + d.rangeDays +
      adminText(' 天 · 保留 ', ' days · Retention ') + (d.retentionDays || 7) + adminText(' 天', ' days');
  }

  function canExport() {
    return !!cacheData && cacheData.rangeDays === currentRange && !refreshing;
  }

  function renderStamp() {
    const d = cacheData;
    const el = $('dst-stamp');
    const hint = $('dst-range-hint');
    const notes = [];
    el.textContent = d ? periodLabel(d) + ' · ' + fmtTime(d.generatedAt) + adminText(' 北京时间快照', ' snapshot (UTC+8)') :
      adminText('尚未统计 · 请点「刷新统计」', 'No data yet · Select Refresh stats');
    if (d && d.rangeDays !== currentRange) {
      notes.push(adminText('所选范围待刷新，当前仍显示 ', 'Refresh required. Still showing ') + periodLabel(d) +
        adminText('。请点「刷新统计」或恢复原范围后再导出。', '. Refresh or reselect this range to export.'));
    }
    if (d && !d.startDate) {
      notes.push(adminText('旧快照采用原统计时段，明细仅保留排行。刷新后将按北京时间自然日计算。', 'Legacy snapshot with limited rankings. Refresh to use Beijing calendar days.'));
    }
    if ((d && d.logDaysCovered < d.rangeDays) || currentRange > (d?.retentionDays || 7)) {
      notes.push(adminText('访问构成、真人访客、IP 明细和趋势只统计有日志的日期。日志保留天数为 ', 'Traffic mix, visitor estimates, IPs and trends include only dates with logs. Retention in days · ') + (d?.retentionDays || 7));
    }
    const logDays = d?.logDays || d?.dailyTrend?.map(r => r.day) || [];
    hint.textContent = d ? coverage(d) + (logDays.length ? ' · ' + logDays.join(', ') : '') : '';
    for (const text of notes) {
      const line = document.createElement('div');
      line.className = 'dst-notice';
      line.textContent = text;
      hint.appendChild(line);
    }
    for (const id of ['dst-export-json', 'dst-export-csv', 'dst-copy']) $(id).disabled = !canExport();
  }

  function renderAll(d) {
    cacheData = (d && !d.empty) ? d : null;
    if (cacheData && !rangeChosen) {
      currentRange = cacheData.rangeDays;
      $('dst-range').value = String(currentRange);
    }
    renderLabels();
    renderStamp();
    renderWorldCards(cacheData);
    if (!cacheData) {
      ['dst-composition', 'dst-anomalies', 'dst-funnel', 'dst-topips', 'dst-trend'].forEach(id => {
        $(id).innerHTML = '<div class="dst-empty">' + adminText('尚未统计，请点「刷新统计」生成缓存快照', 'Select Refresh stats to generate a snapshot.') + '</div>';
      });
      return;
    }
    renderComposition(cacheData);
    renderAnomalies(cacheData);
    renderFunnel(cacheData);
    renderTopIps(cacheData);
    renderTrend(cacheData);
  }

  async function loadCache() {
    if (refreshing) return;
    const seq = ++loadSequence;
    try {
      const d = await request('GET');
      if (seq === loadSequence) renderAll(d);
    } catch (e) {
      if (seq !== loadSequence) return;
      renderAll(null);
      $('dst-stamp').textContent = e.message;
    }
  }

  async function refresh() {
    if (refreshing) return;
    ++loadSequence;
    refreshing = true;
    const btn = $('dst-refresh');
    btn.disabled = $('dst-range').disabled = true;
    btn.textContent = adminText('统计中…', 'Refreshing…');
    renderStamp();
    try {
      renderAll(await request('POST', { rangeDays: currentRange }));
    } catch (e) {
      alert(e.message);
    } finally {
      refreshing = false;
      btn.disabled = $('dst-range').disabled = false;
      btn.textContent = adminText('刷新统计', 'Refresh stats');
      renderStamp();
    }
  }

  function download(filename, text, mime) {
    const blob = new Blob([text], { type: mime || 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function exportName(d) {
    return adminText('数据统计_', 'Traffic_') + rangeLabel(d.rangeDays) + '_' +
      fmtTime(d.generatedAt).replace(/[: ]/g, '-');
  }

  function exportJson() {
    if (!canExport()) return;
    download(exportName(cacheData) + '.json', JSON.stringify(cacheData, null, 2));
  }

  function csvCell(value) {
    let s = String(value ?? '');
    if (/^\s*[=+@-]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  function exportCsv() {
    if (!canExport()) return;
    const d = cacheData, c = d.composition || {}, w = d.worldStats || {}, a = d.anomalies || {}, f = d.funnel || {};
    const rows = [
      [adminText('区块', 'Section'), adminText('指标', 'Metric'), adminText('数值', 'Value')],
      [adminText('快照', 'Snapshot'), adminText('北京时间', 'Beijing time'), fmtTime(d.generatedAt)],
      [adminText('快照', 'Snapshot'), adminText('时间范围', 'Range'), periodLabel(d)],
      [adminText('快照', 'Snapshot'), coverage(d), (d.logDays || d.dailyTrend?.map(r => r.day) || []).join(', ')]
    ];
    for (const key of Object.keys(CAT)) rows.push([adminText('访问构成', 'Traffic mix'), CAT[key] + adminText('独立 IP', ' unique IPs'), c[key]]);
    for (const [key, label] of [
      ['users', adminText('总用户数', 'Accounts')], ['characters', adminText('总角色数', 'Characters')],
      ['buildings', adminText('3D建筑数', '3D buildings')], ['portals', adminText('传送门数量', 'Portals')],
      ['remoteWorlds', adminText('连接的世界', 'Connected worlds')], ['totalTeleports', adminText('总传送次数', 'Total trips')],
      ['todayTeleports', adminText('快照当日传送', 'Trips on snapshot day')]
    ]) rows.push([adminText('世界统计', 'World'), label, w[key]]);
    rows.push(
      [adminText('世界统计', 'World'), adminText('快照时在线', 'Online at snapshot'), w.online?.total],
      [adminText('世界统计', 'World'), adminText('快照当日访客', 'Visitors on snapshot day'), w.todayVisitors?.uv],
      [adminText('世界统计', 'World'), adminText('游客平均停留（秒）', 'Avg guest stay (s)') + (d.startDate ? '' : adminText(' · 近7天', ' · 7 days')), w.avgStay?.guest?.avgSec],
      [adminText('登录异常', 'Login issues'), 'username_not_found', a.failCount],
      [adminText('访问与业务量', 'Activity'), adminText('估计真人访客（独立 IP）', 'Estimated people (unique IPs)'), f.humanVisitors],
      [adminText('访问与业务量', 'Activity'), adminText('注册（账号）', 'Sign-ups (accounts)'), f.registrations],
      [adminText('访问与业务量', 'Activity'), adminText('成功登录（次）', 'Sign-ins (events)'), f.successfulLogins],
      [adminText('访问与业务量', 'Activity'), adminText('订单（笔）', 'Orders created'), f.orders],
      [],
      [adminText('IP 前50', 'Top 50 IPs'), adminText('分类', 'Category'), adminText('请求数', 'Requests'), adminText('交互请求数', 'Interactive requests'), adminText('活跃天数', 'Active days'), adminText('首次访问', 'First visit'), adminText('末次访问', 'Last visit')]
    );
    for (const r of d.topIps || []) rows.push([r.ip, CAT[r.category], r.req, r.interaction, r.days, fmtTime(r.first), fmtTime(r.last)]);
    const text = rows.map(row => row.map(csvCell).join(',')).join('\r\n');
    download(exportName(d) + '.csv', '\ufeff' + text, 'text/csv;charset=utf-8');
  }

  async function copySummary() {
    if (!canExport()) return;
    const d = cacheData, c = d.composition || {}, w = d.worldStats || {}, a = d.anomalies || {}, f = d.funnel || {};
    const txt = [
      periodLabel(d) + ' · ' + fmtTime(d.generatedAt) + adminText(' 北京时间快照', ' snapshot (UTC+8)'),
      coverage(d),
      Object.keys(CAT).map(k => CAT[k] + adminText('独立 IP ', ' unique IPs ') + c[k]).join(' · '),
      adminText('用户 ', 'Accounts ') + w.users + adminText(' · 角色 ', ' · Characters ') + w.characters +
        adminText(' · 建筑 ', ' · Buildings ') + w.buildings + adminText(' · 传送门 ', ' · Portals ') + w.portals +
        adminText(' · 传送 ', ' · Trips ') + w.totalTeleports + adminText(' · 当日 ', ' · That day ') + w.todayTeleports,
      adminText('快照时在线 ', 'Online at snapshot ') + (w.online?.total ?? '—') + adminText(' · 当日访客 ', ' · Visitors that day ') + (w.todayVisitors?.uv ?? '—'),
      adminText('账号不存在 ', 'Account not found ') + a.failCount + adminText(' 次 · 涉及账号 ', ' attempts · Accounts ') + a.distinctAccounts,
      adminText('估计真人访客（独立 IP）', 'Estimated people (unique IPs) ') + f.humanVisitors +
        adminText(' · 注册（账号）', ' · Sign-ups (accounts) ') + f.registrations +
        adminText(' · 登录（次）', ' · Sign-ins (events) ') + f.successfulLogins + adminText(' · 订单（笔）', ' · Orders ') + f.orders
    ].join('\n');
    try {
      await navigator.clipboard.writeText(txt);
      alert(adminText('分析摘要已复制到剪贴板', 'Summary copied'));
    } catch (e) {
      prompt(adminText('请手动复制', 'Copy manually'), txt);
    }
  }

  function bind() {
    if (bound) return;
    const sel = $('dst-range'), btn = $('dst-refresh');
    if (!sel || !btn) return;
    bound = true;
    sel.value = String(currentRange);
    sel.addEventListener('change', () => {
      rangeChosen = true;
      currentRange = Number(sel.value) || 7;
      renderStamp();
    });
    renderLabels();
    renderStamp();
    renderWorldCards(null);
    btn.addEventListener('click', refresh);
    const eJson = $('dst-export-json'), eCsv = $('dst-export-csv'), eCopy = $('dst-copy');
    if (eJson) eJson.addEventListener('click', exportJson);
    if (eCsv) eCsv.addEventListener('click', exportCsv);
    if (eCopy) eCopy.addEventListener('click', copySummary);
  }

  /** showPage('data-stats') 调用：只读缓存 */
  window.initDataStatsPage = function () {
    ensureStyle();
    bind();
    loadCache();
  };

  // 页面加载后仅绑定事件与样式，不主动发请求（等 showPage 调用）
  document.addEventListener('DOMContentLoaded', () => { ensureStyle(); bind(); });
})();

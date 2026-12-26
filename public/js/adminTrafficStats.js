/**
 * 管理后台「数据统计」页前端（隔离式，独立 JS，零耦合）
 *
 * 核心语义：打开页面只读 GET 缓存、零计算；只有点「刷新统计」才 POST 聚合。
 * 风格：紧凑、无框、小字号、暗色（沿用后台 CSS 变量）。
 */
(function () {
  'use strict';

  const API = '/api/admin/traffic-insights';
  const CAT = { human: '真人', resident: '常驻客户端', crawler: '爬虫·AI', self: '自己人' };
  const CAT_COLOR = { human: '#3fb950', resident: '#58a6ff', crawler: '#f0883e', self: '#a371f7' };

  let lastPostAt = 0;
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
    return days === 1 ? '今日' : '近' + days + '天';
  }

  async function request(method, body) {
    const token = localStorage.getItem('adminToken');
    const res = await fetch(API, {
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
      throw new Error('管理员权限不足或登录已过期');
    }
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '请求失败');
    return data;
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
      #page-data-stats .dst-scroll{max-height:300px;overflow:auto;}
      #page-data-stats .dst-tag{display:inline-block;padding:1px 6px;border-radius:3px;font-size:10px;color:#fff;}
      #page-data-stats .dst-empty{color:#8b949e;font-size:12px;padding:14px 0;}
      #page-data-stats .dst-note{color:#8b949e;font-size:11px;margin-top:6px;}
      #page-data-stats .dst-bars{display:flex;align-items:flex-end;gap:3px;height:90px;padding-top:6px;}
      #page-data-stats .dst-bar-col{flex:1;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;gap:2px;font-size:9px;color:#8b949e;}
      #page-data-stats .dst-bar-pair{display:flex;align-items:flex-end;gap:2px;height:70px;width:100%;justify-content:center;}
      #page-data-stats .dst-bar{width:8px;border-radius:2px 2px 0 0;min-height:1px;}
    `;
    document.head.appendChild(st);
  }

  /** 用缓存值覆盖搬来的 11 张卡片（保证所见即缓存，不是控制台的实时值） */
  function renderWorldCards(d) {
    const set = (id, text) => { const el = $(id); if (el) el.textContent = text; };
    if (!d) {
      ['stat-users','stat-characters','stat-buildings','stat-portals','stat-worlds',
       'stat-teleports','stat-today','stat-online','stat-visitors','stat-avg-stay','stat-guest-ratio']
        .forEach(id => set(id, '-'));
      set('stat-online-sub', '待刷新统计');
      set('stat-visitors-sub', '仅真人 · 待刷新');
      set('stat-avg-stay-sub', '仅真人 · 待刷新');
      set('stat-guest-ratio-sub', '仅真人 · 待刷新');
      return;
    }
    const w = d.worldStats || {};
    set('stat-users', w.users != null ? w.users : '-');
    set('stat-characters', w.characters != null ? w.characters : '-');
    set('stat-buildings', w.buildings != null ? w.buildings : '-');
    set('stat-portals', w.portals != null ? w.portals : '-');
    set('stat-worlds', w.remoteWorlds != null ? w.remoteWorlds : '-');
    set('stat-teleports', w.totalTeleports != null ? w.totalTeleports : '-');
    set('stat-today', w.todayTeleports != null ? w.todayTeleports : '-');
    const on = w.online || {};
    set('stat-online', on.total != null ? on.total : '-');
    set('stat-online-sub', '游客 ' + (on.guest || 0) + ' · 用户 ' + (on.user || 0) + '（三分类待接入）');
    const tv = w.todayVisitors || {};
    set('stat-visitors', tv.uv != null ? tv.uv : '-');
    set('stat-visitors-sub', '已剔除机器 · 会话 ' + (tv.sessions || 0));
    const avg = (w.avgStay && w.avgStay.guest) || {};
    set('stat-avg-stay', fmtDuration(avg.avgSec));
    set('stat-avg-stay-sub', '已剔除机器 · 中位 ' + fmtDuration(avg.medianSec));
    const ratio = tv.uv ? Math.round((tv.guest_uv / tv.uv) * 100) : null;
    set('stat-guest-ratio', ratio === null ? '—' : ratio + '%');
    set('stat-guest-ratio-sub', '仅真人 · 已剔除机器');
  }

  function renderComposition(d) {
    const c = d.composition || {};
    const keys = ['human', 'resident', 'crawler', 'self'];
    const total = keys.reduce((s, k) => s + (c[k] || 0), 0);
    const host = $('dst-composition');
    if (!host) return;
    host.innerHTML = keys.map(k =>
      '<div class="dst-kpi"><div class="k"><span class="dst-dot" style="background:' + CAT_COLOR[k] + '"></span>' +
      CAT[k] + ' 独立 IP</div><div class="v">' + (c[k] || 0) + '</div>' +
      '<div class="s">' + (total ? Math.round((c[k] || 0) / total * 100) + '%' : '0%') + ' 占比</div></div>'
    ).join('') +
      '<div class="dst-kpi"><div class="k">独立 IP 合计</div><div class="v">' + total + '</div>' +
      '<div class="s">覆盖 ' + (d.logDaysCovered || 0) + ' 天日志</div></div>';
  }

  function renderAnomalies(d) {
    const a = d.anomalies || {};
    const acc = (a.topAccounts || []).map(x => esc(x.username) + ' ' + x.count + '次').join('、') || '无';
    const ips = (a.repeatedIps || []).map(x => esc(x.ip) + ' ' + x.count + '次').join('、') || '无';
    const host = $('dst-anomalies');
    if (!host) return;
    host.innerHTML =
      '<div class="dst-grid">' +
        '<div class="dst-kpi"><div class="k">username_not_found 失败</div><div class="v">' + (a.failCount || 0) + '</div></div>' +
        '<div class="dst-kpi"><div class="k">失败账号数</div><div class="v">' + (a.distinctAccounts || 0) + '</div></div>' +
        '<div class="dst-kpi"><div class="k">涉及 IP 数</div><div class="v">' + (a.distinctIps || 0) + '</div></div>' +
      '</div>' +
      '<div class="dst-note">失败账号：' + acc + '</div>' +
      '<div class="dst-note">重复失败 IP：' + ips + '</div>';
  }

  function renderFunnel(d) {
    const f = d.funnel || {};
    const steps = [
      ['真人访客', f.humanVisitors],
      ['注册', f.registrations],
      ['成功登录', f.successfulLogins],
      ['订单', f.orders]
    ];
    const host = $('dst-funnel');
    if (!host) return;
    host.innerHTML = '<div class="dst-funnel">' + steps.map(s =>
      '<div class="dst-step"><div class="k">' + s[0] + '</div><div class="v">' + (s[1] != null ? s[1] : '—') + '</div></div>'
    ).join('') + '</div>';
  }

  function renderTopIps(d) {
    const rows = d.topIps || [];
    const host = $('dst-topips');
    if (!host) return;
    if (!rows.length) { host.innerHTML = '<div class="dst-empty">暂无数据，点「刷新统计」生成</div>'; return; }
    host.innerHTML = '<div class="dst-scroll"><table class="dst-tbl"><thead><tr>' +
      '<th>IP</th><th>分类</th><th>请求数</th><th>交互接口</th><th>活跃天数</th><th>首次访问</th><th>末次访问</th>' +
      '</tr></thead><tbody>' + rows.map(r =>
        '<tr><td>' + esc(r.ip) + '</td>' +
        '<td><span class="dst-tag" style="background:' + (CAT_COLOR[r.category] || '#666') + '">' + (CAT[r.category] || r.category) + '</span></td>' +
        '<td>' + r.req + '</td><td>' + r.interaction + '</td><td>' + r.days + '</td>' +
        '<td>' + esc(fmtTime(r.first)) + '</td><td>' + esc(fmtTime(r.last)) + '</td></tr>'
      ).join('') + '</tbody></table></div>';
  }

  function renderTrend(d) {
    const rows = d.dailyTrend || [];
    const host = $('dst-trend');
    if (!host) return;
    if (!rows.length) { host.innerHTML = '<div class="dst-empty">暂无趋势数据</div>'; return; }
    const max = Math.max(1, ...rows.map(r => Math.max(r.human || 0, r.machine || 0)));
    host.innerHTML =
      '<div class="dst-note" style="margin-bottom:4px"><span class="dst-dot" style="background:#3fb950"></span>真人　' +
      '<span class="dst-dot" style="background:#f0883e"></span>机器/常驻/爬虫</div>' +
      '<div class="dst-bars">' + rows.map(r =>
        '<div class="dst-bar-col" title="' + r.day + ' 真人 ' + r.human + ' / 机器 ' + r.machine + '">' +
          '<div class="dst-bar-pair">' +
            '<div class="dst-bar" style="height:' + Math.max(1, Math.round((r.human || 0) / max * 68)) + 'px;background:#3fb950"></div>' +
            '<div class="dst-bar" style="height:' + Math.max(1, Math.round((r.machine || 0) / max * 68)) + 'px;background:#f0883e"></div>' +
          '</div><span>' + esc(r.day.slice(5)) + '</span>' +
        '</div>'
      ).join('') + '</div>';
  }

  function renderStamp(d) {
    const el = $('dst-stamp');
    if (!el) return;
    if (!d || d.empty) {
      el.textContent = '尚未统计 · 请点「刷新统计」';
      return;
    }
    el.textContent = '数据统计于 ' + fmtTime(d.generatedAt) + ' · 覆盖' + rangeLabel(d.rangeDays) +
      '（日志保留 ' + (d.retentionDays || 7) + ' 天）';
  }

  function renderAll(d) {
    cacheData = (d && !d.empty) ? d : null;
    renderStamp(d);
    renderWorldCards(cacheData);
    if (!cacheData) {
      ['dst-composition', 'dst-anomalies', 'dst-funnel', 'dst-topips', 'dst-trend'].forEach(id => {
        const el = $(id); if (el) el.innerHTML = '<div class="dst-empty">尚未统计，请点「刷新统计」生成缓存快照</div>';
      });
      return;
    }
    renderComposition(cacheData);
    renderAnomalies(cacheData);
    renderFunnel(cacheData);
    renderTopIps(cacheData);
    renderTrend(cacheData);
  }

  /** 打开页面：只读缓存，零计算 */
  async function loadCache() {
    try {
      const d = await request('GET');
      renderAll(d);
    } catch (e) {
      renderStamp(null);
      const el = $('dst-composition');
      if (el) el.innerHTML = '<div class="dst-empty">读取缓存失败：' + esc(e.message) + '</div>';
    }
  }

  /** 点刷新：POST 聚合；防重复点 + 1 分钟节流 */
  async function refresh() {
    const btn = $('dst-refresh');
    if (btn && btn.disabled) return;
    const now = Date.now();
    if (now - lastPostAt < 60000) {
      alert('刚统计过，请 1 分钟后再刷新');
      return;
    }
    if (btn) { btn.disabled = true; btn.textContent = '统计中…'; }
    try {
      const d = await request('POST', { rangeDays: currentRange });
      lastPostAt = Date.now();
      renderAll(d);
      if (d.throttled) alert('服务端 1 分钟内已统计过，展示的是最近一次缓存');
    } catch (e) {
      // 失败保留上次有效缓存，不清空面板
      alert('刷新失败：' + e.message + '（已保留上次统计结果）');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '刷新统计'; }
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

  function exportJson() {
    if (!cacheData) return alert('请先点「刷新统计」生成数据');
    download('数据统计_' + rangeLabel(currentRange) + '.json', JSON.stringify(cacheData, null, 2));
  }

  function exportCsv() {
    if (!cacheData) return alert('请先点「刷新统计」生成数据');
    const d = cacheData;
    const lines = [];
    lines.push('区块,指标,数值');
    const c = d.composition || {};
    ['human','resident','crawler','self'].forEach(k => lines.push('访问成色,' + CAT[k] + '独立IP,' + (c[k] || 0)));
    const w = d.worldStats || {};
    Object.entries({
      '总用户数': w.users, '总角色数': w.characters, '3D建筑数': w.buildings,
      '传送门数量': w.portals, '连接的世界': w.remoteWorlds, '总传送次数': w.totalTeleports,
      '今日传送': w.todayTeleports, '当前在线': w.online && w.online.total
    }).forEach(([k, v]) => lines.push('世界统计,' + k + ',' + (v != null ? v : '')));
    const a = d.anomalies || {};
    lines.push('登录异常,username_not_found失败,' + (a.failCount || 0));
    const f = d.funnel || {};
    lines.push('转化漏斗,真人访客,' + (f.humanVisitors || 0));
    lines.push('转化漏斗,注册,' + (f.registrations || 0));
    lines.push('转化漏斗,成功登录,' + (f.successfulLogins || 0));
    lines.push('转化漏斗,订单,' + (f.orders || 0));
    lines.push('');
    lines.push('IP,分类,请求数,交互接口数,活跃天数,首次访问,末次访问');
    (d.topIps || []).forEach(r => lines.push([
      r.ip, CAT[r.category] || r.category, r.req, r.interaction, r.days, r.first || '', r.last || ''
    ].join(',')));
    download('数据统计_' + rangeLabel(currentRange) + '.csv', '\ufeff' + lines.join('\r\n'), 'text/csv;charset=utf-8');
  }

  async function copySummary() {
    if (!cacheData) return alert('请先点「刷新统计」生成数据');
    const d = cacheData, c = d.composition || {}, w = d.worldStats || {}, a = d.anomalies || {}, f = d.funnel || {};
    const txt = [
      '【数据统计 · ' + rangeLabel(d.rangeDays) + '】统计于 ' + fmtTime(d.generatedAt),
      '访问成色（独立IP）：真人 ' + c.human + ' / 常驻 ' + c.resident + ' / 爬虫·AI ' + c.crawler + ' / 自己人 ' + c.self,
      '世界规模：用户 ' + w.users + '、角色 ' + w.characters + '、建筑 ' + w.buildings + '、传送门 ' + w.portals + '、传送 ' + w.totalTeleports + '（今日 ' + w.todayTeleports + '）',
      '在线：' + (w.online && w.online.total != null ? w.online.total : '-') + '；今日访客 ' + ((w.todayVisitors || {}).uv || 0),
      '登录异常：username_not_found ' + (a.failCount || 0) + ' 次，涉及 ' + (a.distinctAccounts || 0) + ' 个账号',
      '转化漏斗：真人访客 ' + (f.humanVisitors || 0) + ' → 注册 ' + (f.registrations || 0) + ' → 成功登录 ' + (f.successfulLogins || 0) + ' → 订单 ' + (f.orders || 0)
    ].join('\n');
    try {
      await navigator.clipboard.writeText(txt);
      alert('分析摘要已复制到剪贴板');
    } catch (e) {
      prompt('请手动复制：', txt);
    }
  }

  function bind() {
    if (bound) return;
    const sel = $('dst-range'), btn = $('dst-refresh');
    if (!sel || !btn) return;
    bound = true;
    sel.value = String(currentRange);
    sel.addEventListener('change', () => {
      currentRange = Number(sel.value) || 7;
      // 切换范围只读缓存，不触发计算；提示需点刷新才更新该范围
      const hint = $('dst-range-hint');
      if (hint) hint.textContent = currentRange === 30 ? '（日志仅保留 7 天，30 天范围需刷新后按实际覆盖展示）' : '';
    });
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

/**
 * adminGameAccess.js — 后台「AI游戏接入」页面（自注入，同 soundLibrary.js 的写法）
 *
 * 功能：
 *   1. 当前首页：创世主世界 / 某个已上传游戏 —— 可切换（PUT /api/admin/scenes/active）
 *   2. 上传游戏 zip（POST /api/admin/scenes，multipart）→ 解压到 public/scenes/<slug>/、自动插 SDK
 *   3. 已上传游戏列表：打开 / 设为首页 / 启停 / 删除、数据量（存档/榜单/共享）
 *
 * 左侧导航项在 admin.html 里（必须紧跟 navKeys 数组，位置：世界与场景下方）
 */
(function () {
  'use strict';
  var PAGE_ID = 'ai-games';
  var API = '/api/admin/scenes';
  var state = { scenes: [], active: 'genesis', loaded: false };

  function adminToken() { return localStorage.getItem('adminToken') || ''; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(1) + ' MB';
  }
  function fmtTime(t) {
    if (!t) return '-';
    try { return new Date(t).toLocaleString(); } catch (e) { return String(t); }
  }
  function authModeLabel(m) {
    return m === 'required' ? '必须登录' : (m === 'none' ? '免登录（自动游客）' : '允许游客');
  }

  async function api(path, opts) {
    opts = opts || {};
    var headers = Object.assign({ 'Accept': 'application/json' }, opts.headers || {});
    headers['Authorization'] = 'Bearer ' + adminToken();
    var init = { method: opts.method || 'GET', headers: headers };
    if (opts.body !== undefined && !(opts.body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    } else if (opts.body instanceof FormData) {
      init.body = opts.body;
    }
    var res = await fetch(path, init);
    var data = null;
    try { data = await res.json(); } catch (e) { /* ignore */ }
    if (!res.ok || (data && data.success === false)) {
      throw new Error((data && (data.error || data.message)) || ('请求失败 HTTP ' + res.status));
    }
    return data || {};
  }

  // ==================== 页面 DOM ====================

  function buildPage() {
    if (document.getElementById('page-' + PAGE_ID)) return;
    var style = document.createElement('style');
    style.textContent =
      '.ga-field{display:inline-block;vertical-align:top;margin:0 14px 10px 0}' +
      '.ga-field label{display:block;font-size:12px;color:var(--muted);margin-bottom:4px}' +
      '.ga-field input[type=text],.ga-field input:not([type]),.ga-field select{height:32px;padding:0 8px;font-size:13px;min-width:160px;border-radius:6px;border:1px solid var(--border);background:var(--bg2,#121826);color:inherit}' +
      '.ga-field input[type=file]{font-size:12px;max-width:230px}' +
      '.ga-field input[type=checkbox]{width:auto;height:auto;margin-right:4px;vertical-align:middle}' +
      '#ga-list table{width:100%;border-collapse:collapse}' +
      '#ga-list th,#ga-list td{padding:8px 10px;text-align:left;border-bottom:1px solid var(--border);vertical-align:top}' +
      '#ga-list th{font-size:12px;color:var(--muted);font-weight:500}';
    document.head.appendChild(style);

    var page = document.createElement('div');
    page.id = 'page-' + PAGE_ID;
    page.className = 'page';
    page.innerHTML =
      '<div class="card" style="margin-bottom:16px">' +
        '<div class="card-header">' +
          '<div class="card-title">🏠 当前首页</div>' +
          '<div style="font-size:12px;color:var(--muted)">访问首页 / 时运行哪个：原创世主世界，或某个已上传的游戏（同一时间只运行一个）</div>' +
        '</div>' +
        '<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">' +
          '<select id="ga-active-select" style="min-width:240px;height:34px"></select>' +
          '<button class="btn btn-sm btn-blue" id="ga-active-apply" type="button">设为首页</button>' +
          '<span id="ga-active-msg" style="font-size:12px;color:var(--muted)"></span>' +
        '</div>' +
      '</div>' +

      '<div class="card" style="margin-bottom:16px">' +
        '<div class="card-header">' +
          '<div class="card-title">📦 上传游戏（zip 压缩包）</div>' +
          '<div style="font-size:12px;color:var(--muted)">解压到 public/scenes/&lt;slug&gt;/，自动找 index.html 并插入 SDK 一行</div>' +
        '</div>' +
        '<div style="font-size:12px;line-height:1.9;color:var(--muted);background:rgba(255,255,255,.03);border:1px solid var(--border);border-radius:8px;padding:10px 12px;margin-bottom:12px">' +
          '<div style="color:#e8e6e0;font-weight:500;margin-bottom:2px">上传规范（传之前先看）</div>' +
          '✅ <b>必须是「能直接玩的静态成品」</b>：解压后双击 <code>index.html</code> 就能玩（例如 <code>npm run build</code> 产出的 <code>dist</code> 目录，或单个自包含的 index.html）。<br>' +
          '❌ <b>要先构建的源码项目别直接传</b>：带 src/、package.json，需要 <code>npm install</code> / <code>npm run build</code> 才出页面的（React / Vue / Vite 这类）——先构建出 dist 再打包；<b>纯静态源码</b>（直接带 index.html + js 的）可以直接传。<br>' +
          '📁 zip 的<b>根目录或第一层文件夹</b>里有 <code>index.html</code> 即可（外面多套一层 GitHub 那种 <code>-main/</code> 文件夹会自动剥掉）；可以带 js/css/assets 子目录，资源用<b>相对路径</b>、别用 <code>/</code> 开头；用 CDN 外链要确认对方能访问。<br>' +
          '📦 限制：单个 zip ≤ 300MB、解压后 ≤ 500MB、文件 ≤ 5000 个；<code>node_modules</code>、<code>.git</code> 别打进包里（白占文件数和体积）。<br>' +
          '🧩 不用自己引 SDK：上传时系统会自动在 <code>&lt;head&gt;</code> 里插入一行 <code>/sdk/genesis-sdk.js</code>。<br>' +
          '🔒 只收静态文件（.php/.exe/.sh 等会被拒），游戏放进沙箱 iframe 运行、拿不到登录态；传错了（像源码入口 / 带 package.json / 资源是 <code>/</code> 绝对路径）上传后会有<b>黄色提醒</b>，照提示重打即可。' +
        '</div>' +
        '<form id="ga-upload-form">' +
          '<div class="ga-field"><label>slug（小写字母/数字/连字符）</label><input id="ga-slug" type="text" required pattern="[a-z0-9][a-z0-9-]{0,30}" placeholder="例如 shooter"></div>' +
          '<div class="ga-field"><label>游戏名称</label><input id="ga-name" type="text" placeholder="例如 射击场"></div>' +
          '<div class="ga-field"><label>登录策略</label>' +
            '<select id="ga-auth-mode">' +
              '<option value="guestAllowed">允许游客（默认）</option>' +
              '<option value="required">必须登录</option>' +
              '<option value="none">免登录（自动游客）</option>' +
            '</select>' +
          '</div>' +
          '<div class="ga-field"><label>压缩包（.zip，最大 300MB）</label><input id="ga-file" type="file" accept=".zip" required></div>' +
          '<div class="ga-field"><label>&nbsp;</label>' +
            '<label style="display:inline-block;margin-right:10px"><input id="ga-overwrite" type="checkbox">同名覆盖</label>' +
            '<button class="btn btn-sm btn-blue" id="ga-upload-btn" type="submit">上传并解压</button>' +
          '</div>' +
          '<div id="ga-upload-msg" style="font-size:12px;min-height:18px;margin-top:4px;color:var(--muted)"></div>' +
        '</form>' +
      '</div>' +

      '<div class="card">' +
        '<div class="card-header">' +
          '<div class="card-title">🕹️ 已上传的游戏</div>' +
          '<button class="btn btn-sm" id="ga-refresh" type="button">🔄 刷新</button>' +
        '</div>' +
        '<div id="ga-list" style="font-size:13px">加载中...</div>' +
      '</div>';

    var anchor = document.querySelector('.page');
    (anchor ? anchor.parentElement : document.body).appendChild(page);

    document.getElementById('ga-active-apply').addEventListener('click', function () {
      var sel = document.getElementById('ga-active-select');
      setActive(sel.value);
    });
    document.getElementById('ga-refresh').addEventListener('click', function () { load(true); });
    document.getElementById('ga-upload-form').addEventListener('submit', onSubmitUpload);
    document.getElementById('ga-file').addEventListener('change', function () {
      var slugEl = document.getElementById('ga-slug');
      var nameEl = document.getElementById('ga-name');
      var f = this.files && this.files[0];
      if (!f) return;
      var base = f.name.replace(/\.zip$/i, '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 31).replace(/^-+/, '');
      if (!slugEl.value && base) slugEl.value = base;
      if (!nameEl.value) nameEl.value = f.name.replace(/\.zip$/i, '');
    });
    document.getElementById('ga-list').addEventListener('click', onListClick);
  }

  // ==================== 数据 ====================

  async function load(force) {
    if (state.loaded && !force) return;
    try {
      var data = await api(API);
      state.scenes = data.scenes || [];
      state.active = data.active || 'genesis';
      state.loaded = true;
      renderSelect();
      renderList();
    } catch (e) {
      var box = document.getElementById('ga-list');
      if (box) box.textContent = '加载失败：' + (e.message || e);
    }
  }

  function renderSelect() {
    var sel = document.getElementById('ga-active-select');
    if (!sel) return;
    var html = '<option value="genesis">创世主世界（原始 3D 世界）</option>';
    state.scenes.forEach(function (s) {
      html += '<option value="' + esc(s.slug) + '"' + (s.enabled ? '' : ' disabled') + '>' +
        esc(s.name) + '（' + esc(s.slug) + '）' + (s.enabled ? '' : ' · 已停用') + '</option>';
    });
    sel.innerHTML = html;
    sel.value = state.active;
    if (sel.value !== state.active) sel.value = 'genesis';
  }

  function renderList() {
    var box = document.getElementById('ga-list');
    if (!box) return;
    if (!state.scenes.length) {
      box.textContent = '还没有上传游戏。把 AI 生成的游戏打成 zip 上传，就能把首页换成它。';
      return;
    }
    var rows = state.scenes.map(function (s) {
      var meta = s.meta || {};
      var isActive = state.active === s.slug;
      return '<tr>' +
        '<td><b>' + esc(s.name) + '</b>' + (isActive ? ' <span style="font-size:11px;color:#5DCAA5">● 当前首页</span>' : '') +
          '<div style="font-size:11px;color:var(--muted)">' + esc(s.slug) + ' · ' + esc(s.appId) + '</div></td>' +
        '<td>' + esc(authModeLabel(s.authMode)) + '</td>' +
        '<td>' + (s.enabled ? '启用' : '<span style="color:var(--muted)">停用</span>') + '</td>' +
        '<td style="font-size:12px;color:var(--muted)">' + (meta.files || 0) + ' 文件 / ' + fmtBytes(meta.bytes || 0) +
          '<br>存档 ' + (s.savesCount || 0) + ' · 榜单 ' + (s.scoresCount || 0) + ' · 共享 ' + (s.sharedCount || 0) + '</td>' +
        '<td style="font-size:12px;color:var(--muted)">' + fmtTime(s.createdAt) + '</td>' +
        '<td style="white-space:nowrap">' +
          '<button class="btn btn-sm" data-act="open" data-slug="' + esc(s.slug) + '">打开</button> ' +
          (s.enabled ? '<button class="btn btn-sm btn-blue" data-act="active" data-slug="' + esc(s.slug) + '">设为首页</button> ' : '') +
          '<button class="btn btn-sm" data-act="toggle" data-slug="' + esc(s.slug) + '">' + (s.enabled ? '停用' : '启用') + '</button> ' +
          '<button class="btn btn-sm btn-danger" data-act="delete" data-slug="' + esc(s.slug) + '">删除</button>' +
        '</td>' +
      '</tr>';
    }).join('');
    box.innerHTML = '<div class="table-wrap"><table><thead><tr>' +
      '<th>游戏</th><th>登录策略</th><th>状态</th><th>数据</th><th>上传时间</th><th>操作</th>' +
      '</tr></thead><tbody>' + rows + '</tbody></table></div>';
  }

  function findScene(slug) {
    for (var i = 0; i < state.scenes.length; i++) if (state.scenes[i].slug === slug) return state.scenes[i];
    return null;
  }

  async function setActive(slug) {
    var msg = document.getElementById('ga-active-msg');
    var btn = document.getElementById('ga-active-apply');
    if (msg) msg.textContent = '设置中…';
    if (btn) btn.disabled = true;
    try {
      var r = await api(API + '/active', { method: 'PUT', body: { scene: slug } });
      state.active = r.active || slug;
      if (msg) {
        msg.textContent = state.active === 'genesis' ? '已切换：首页 = 创世主世界' : ('已切换：首页 = 游戏「' + ((findScene(state.active) || {}).name || state.active) + '」');
        msg.style.color = '#5DCAA5';
      }
      await load(true);
    } catch (e) {
      if (msg) { msg.textContent = '设置失败：' + (e.message || e); msg.style.color = '#f09595'; }
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function onSubmitUpload(ev) {
    ev.preventDefault();
    var msg = document.getElementById('ga-upload-msg');
    var btn = document.getElementById('ga-upload-btn');
    var fileEl = document.getElementById('ga-file');
    var file = fileEl.files && fileEl.files[0];
    if (!file) { if (msg) msg.textContent = '请先选择 zip 压缩包'; return; }
    var fd = new FormData();
    fd.append('file', file);
    fd.append('slug', document.getElementById('ga-slug').value.trim().toLowerCase());
    fd.append('name', document.getElementById('ga-name').value.trim());
    fd.append('authMode', document.getElementById('ga-auth-mode').value);
    fd.append('overwrite', document.getElementById('ga-overwrite').checked ? '1' : '0');
    if (btn) btn.disabled = true;
    if (msg) { msg.textContent = '上传并解压中，请稍候…'; msg.style.color = 'var(--muted)'; }
    try {
      var r = await api(API, { method: 'POST', body: fd });
      if (msg) {
        var _warn = (r.warnings && r.warnings.length) ? '\n⚠️ ' + r.warnings.join('；') : '';
        msg.textContent = '上传成功：' + r.scene.name + '（' + r.scene.slug + '，' + (r.files || 0) + ' 个文件，' +
          (r.sdkInjected ? '已自动插入 SDK' : 'SDK 已存在') + '）入口：/play/' + r.scene.slug + _warn;
        msg.style.whiteSpace = 'pre-line';
        msg.style.color = (r.warnings && r.warnings.length) ? '#EF9F27' : '#5DCAA5';
      }
      ev.target.reset();
      await load(true);
    } catch (e) {
      if (msg) { msg.textContent = '上传失败：' + (e.message || e); msg.style.color = '#f09595'; }
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function onListClick(ev) {
    var btn = ev.target && ev.target.closest ? ev.target.closest('button[data-act]') : null;
    if (!btn) return;
    var act = btn.getAttribute('data-act');
    var slug = btn.getAttribute('data-slug');
    var scene = findScene(slug);
    if (!scene) return;

    if (act === 'open') {
      window.open('/play/' + encodeURIComponent(slug), '_blank');
      return;
    }
    if (act === 'active') {
      setActive(slug);
      return;
    }
    if (act === 'toggle') {
      btn.disabled = true;
      try {
        await api(API + '/' + encodeURIComponent(slug), { method: 'PUT', body: { enabled: !scene.enabled } });
        await load(true);
      } catch (e) {
        alert('操作失败：' + (e.message || e));
        btn.disabled = false;
      }
      return;
    }
    if (act === 'delete') {
      var ok = window.confirm('确定删除游戏「' + scene.name + '」？\n会同时删除它的文件目录与云端数据（存档/榜单/共享数据），不可恢复。');
      if (!ok) return;
      btn.disabled = true;
      try {
        await api(API + '/' + encodeURIComponent(slug), { method: 'DELETE' });
        await load(true);
      } catch (e) {
        alert('删除失败：' + (e.message || e));
        btn.disabled = false;
      }
    }
  }

  window.GameAccess = { load: function () { load(true); } };

  function boot() {
    try { buildPage(); } catch (e) { console.error('[AI游戏接入] 初始化失败:', e); }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();

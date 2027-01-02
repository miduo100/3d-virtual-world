/**
 * adminScenesGames.js — 后台「AI 作品接入」页面（自注入，同 soundLibrary.js 的写法）
 *
 * 管理两类内容（同一套 zip 上传链路，只靠 kind 区分）：
 *   kind='game'  → 普通作品：可设为整站首页运行项（创世主世界 ↔ 整件作品二选一）
 *   kind='scene' → 场景类作品：挂在创世门上，包根多一份 genesis.scene.json（场景声明）
 *
 * 功能：
 *   1. 当前首页：创世主世界 / 某个已上传作品 —— 可切换（PUT /api/admin/scenes/active）
 *   2. 上传 zip（POST /api/admin/scenes，multipart）→ 解压到 public/scenes/<slug>/、自动插 SDK
 *      场景模式额外给「复制打包提示词」——把提示词整段发给 AI，它按标准产出合规的包
 *   3. 已上传列表：打开 / 设为首页 / 启停 / 删除、数据量（存档/榜单/共享）
 *
 * 左侧导航项在 admin.html 里（必须紧跟 navKeys 数组，位置：世界与场景下方）
 */
(function () {
  'use strict';
  var PAGE_ID = 'ai-scenes-games';
  var API = '/api/admin/scenes';
  var PROMPT_URL = '/prompts/scene-pack.txt';
  var state = { scenes: [], active: 'genesis', loaded: false, promptText: null, opsTab: 'runtime' };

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
    return m === 'required' ? adminText("必须登录", "Login required") : (m === 'none' ? adminText("免登录（自动游客）", "Auto guest") : adminText("允许游客", "Guests allowed"));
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
      throw new Error((data && (data.error || data.message)) || ((adminText("请求失败 HTTP", "Request failed HTTP") + ' ') + res.status));
    }
    return data || {};
  }

  // ==================== 上传类型 ====================
  // 2026-12-21：取消「普通作品 / 场景类作品」二选一。两者底层就是同一个东西
  //（同一个上传接口、同一个 /play/<slug>、同一套 SDK），区分只存在于两个后台下拉，
  // 而后端 setActiveScene / 绑门都不校验 kind。上传不再让人先答这道没有意义的题。
  // kind 底层固定 game（后端默认值），只为兼容老数据，不再参与任何逻辑。

  function initUploadUi() {
    var opsCard = document.getElementById('ga-ops-card');
    if (opsCard) {
      opsCard.style.display = '';
      switchOps(state.opsTab);
    }
  }

  // ==================== 打包提示词 ====================

  function loadPrompt() {
    if (state.promptText !== null) return Promise.resolve(state.promptText);
    return fetch(PROMPT_URL, { cache: 'no-store' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.text();
      })
      .then(function (t) { state.promptText = t; return t; });
  }

  function fallbackCopy(text, cb) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      if (!ok) throw new Error(adminText("execCommand 失败", "Copy command failed"));
      cb();
    } catch (e) {
      var pre = document.getElementById('ga-prompt-full');
      if (pre) { pre.style.display = 'block'; pre.textContent = text; }
      if (cb) cb();
    }
  }

  function copyPrompt() {
    var msg = document.getElementById('ga-prompt-msg');
    loadPrompt().then(function (text) {
      var done = function () {
        if (!msg) return;
        msg.textContent = adminText("已复制（", "Copied (") + text.length + (' ' + adminText("字）—— 粘贴给 AI 即可", " characters). Paste into your AI chat."));
        msg.style.color = '#5DCAA5';
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text, done); });
      } else {
        fallbackCopy(text, done);
      }
    }).catch(function (e) {
      if (!msg) return;
      msg.textContent = adminText("读取失败：", "Read failed: ") + (e.message || e) + ('（' + adminText("可点「查看全文」手动复制）", "use Show full text to copy manually）"));
      msg.style.color = '#f09595';
    });
  }

  function togglePrompt() {
    var pre = document.getElementById('ga-prompt-full');
    var btn = document.getElementById('ga-toggle-prompt');
    if (!pre) return;
    if (pre.style.display === 'none') {
      loadPrompt().then(function (text) {
        pre.textContent = text;
        pre.style.display = 'block';
        if (btn) btn.textContent = adminText("收起全文", "Collapse");
      }).catch(function (e) {
        var msg = document.getElementById('ga-prompt-msg');
        if (msg) { msg.textContent = adminText("读取失败：", "Read failed: ") + (e.message || e); msg.style.color = '#f09595'; }
      });
    } else {
      pre.style.display = 'none';
      if (btn) btn.textContent = adminText("查看全文", "Show full text");
    }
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
      '#ga-list th{font-size:12px;color:var(--muted);font-weight:500}' +
      /* 分段切换：不用 .btn（通用 .btn 是荧光绿底，会盖过选中态） */
      '.ga-seg{display:inline-flex;gap:2px;padding:3px;border:1px solid var(--border);border-radius:8px;background:rgba(0,0,0,.25)}' +
      '.ga-seg-btn{padding:5px 14px;font-size:12px;line-height:1.7;border:none;border-radius:6px;background:transparent;color:var(--muted);cursor:pointer;font-weight:500;transition:background .15s,color .15s;white-space:nowrap}' +
      '.ga-seg-btn:hover{background:rgba(255,255,255,.06);color:var(--text)}' +
      '.ga-seg-btn.on{background:var(--green-dim);color:var(--green);box-shadow:inset 0 0 0 1px rgba(0,255,0,.3)}';
    document.head.appendChild(style);

    var page = document.createElement('div');
    page.id = 'page-' + PAGE_ID;
    page.className = 'page';
    page.innerHTML =
      '<div class="card" style="margin-bottom:16px">' +
        '<div class="card-header">' +
          ('<div class="card-title">🏠 ' + adminLabel("当前首页", "Current homepage") + '</div>') +
          ('<div style="font-size:12px;color:var(--muted)">' + adminLabel("访问首页 / 时运行哪个：创世主世界，或某个已上传的", "Choose what opens at /, the main world or an uploaded") + ' <b>' + adminLabel("AI 作品", "AI work") + '</b>（' + adminLabel("同一时间只运行一个；任何作品也都能挂到创世门上）", "one homepage at a time. Any work can also be linked to a portal.）") + '</div>') +
        '</div>' +
        '<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">' +
          '<select id="ga-active-select" style="min-width:240px;height:34px"></select>' +
          ('<button class="btn btn-sm btn-blue" id="ga-active-apply" type="button">' + adminLabel("设为首页", "Set as homepage") + '</button>') +
          '<span id="ga-active-msg" style="font-size:12px;color:var(--muted)"></span>' +
        '</div>' +
      '</div>' +

      '<div class="card" style="margin-bottom:16px">' +
        '<div class="card-header">' +
          ('<div class="card-title">📦 ' + adminLabel("接入 AI 作品（zip 压缩包）", "Import AI work (.zip)") + '</div>') +
          ('<div style="font-size:12px;color:var(--muted)">' + adminLabel("不用选类型：传完后既能设为首页，也能挂到创世门上。解压到 public/scenes/<slug>/，自动找 index.html 并插入 SDK 一行", "After upload, set as the homepage or link to a portal. Files go to public/scenes/<slug>/. Genesis finds index.html and adds the SDK.") + '</div>') +
        '</div>' +

        '<div id="ga-spec" style="font-size:12px;line-height:1.9;color:var(--muted);background:rgba(255,255,255,.03);border:1px solid var(--border);border-radius:8px;padding:10px 12px;margin-bottom:12px">' +
          ('<div style="color:#e8e6e0;font-weight:500;margin-bottom:2px">' + adminLabel("上传规范（传之前先看）", "Before you upload") + '</div>') +
          ('✅ <b>' + adminLabel("必须是「能直接玩的静态成品」", "Upload a ready-to-run static build") + '</b>：' + adminLabel("解压后双击", "After extraction, open") + ' <code>index.html</code> ' + adminLabel("就能玩（例如", "to run it (e.g. the") + ' <code>npm run build</code> ' + adminLabel("产出的", "output") + ' <code>dist</code> ' + adminLabel("目录，或单个自包含的 index.html）。", "folder or a standalone index.html).") + '<br>') +
          ('❌ <b>' + adminLabel("要先构建的源码项目别直接传", "Build projects before uploading") + '</b>：' + adminLabel("带 src/、package.json，需要", "Projects with src/ and package.json that need") + ' <code>npm install</code> / <code>npm run build</code> ' + adminLabel("才出页面的（React / Vue / Vite 这类）——先构建出 dist 再打包；", "such as React, Vue or Vite must be built first. Zip the dist folder.") + '<b>' + adminLabel("纯静态源码", "Static sites") + '</b>（' + adminLabel("直接带 index.html + js 的）可以直接传。", "with index.html and JS can be uploaded directly.）") + '<br>') +
          ('📁 ' + adminLabel("zip 的", "The ZIP") + '<b>' + adminLabel("根目录或第一层文件夹", "root or first folder") + '</b>' + adminLabel("里有", "must contain") + ' <code>index.html</code> ' + adminLabel("即可（外面多套一层 GitHub 那种", ". A single wrapper folder such as") + ' <code>-main/</code> ' + adminLabel("文件夹会自动剥掉）；可以带 js/css/assets 子目录，资源用", "is removed automatically. JS, CSS and asset folders are supported. Use") + '<b>' + adminLabel("相对路径", "relative paths") + '</b>、' + adminLabel("别用", "without a leading") + ' <code>/</code> ' + adminLabel("开头；用 CDN 外链要确认对方能访问。", "and check CDN links are accessible.") + '<br>') +
          ('📄 <b>' + adminLabel("genesis.scene.json 可选", "Optional genesis.scene.json") + '</b>：' + adminLabel("放包根可声明场景权限/角色/同场等配置；不放也能跑（走默认）。", "Add it to the root for permissions, roles and multiplayer settings. Otherwise defaults apply.") + '<br>') +
          ('📦 ' + adminLabel("限制：单个 zip ≤ 200MB、解压后 ≤ 500MB、文件 ≤ 5000 个；", "Max 200 MB zipped, 500 MB extracted and 5,000 files. Exclude") + '<code>node_modules</code>、<code>.git</code> ' + adminLabel("别打进包里（白占文件数和体积）。", "to save space.") + '<br>') +
          ('🧩 ' + adminLabel("不用自己引 SDK：上传时系统会自动在", "Genesis adds the SDK automatically in") + ' <code>&lt;head&gt;</code> ' + adminLabel("里插入一行", "by inserting") + ' <code>/sdk/genesis-sdk.js</code>。<br>') +
          ('🔒 ' + adminLabel("只收静态文件（.php/.exe/.sh 等会被拒），作品放进沙箱 iframe 运行、拿不到登录态；传错了（像源码入口 / 带 package.json / 资源是", "Static files only. PHP, EXE and shell scripts are rejected. Works run in a sandboxed iframe without login credentials. If source files, package.json or") + ' <code>/</code> ' + adminLabel("绝对路径）上传后会有", "absolute paths are detected, check the") + '<b>' + adminLabel("黄色提醒", "warning") + '</b>' + adminLabel("，照提示重打即可。", "and repackage.") + '<br>') +
          '<div style="margin-top:8px;padding-top:8px;border-top:1px dashed var(--border)">' +
            ('📋 <b>' + adminLabel("不会打包？把下面这段提示词整段发给 AI", "Need help? Send the full prompt below to your AI assistant") + '</b>' + adminLabel("，它会按标准做完并交回一个能上传的 zip：", "to receive a ready-to-upload ZIP.")) +
            ('<div style="font-size:11px;color:var(--muted);margin-top:4px">' + adminLabel("「📋 复制打包提示词」＝ 从零让 AI 做一个新作品　｜　「📋 复制给 AI 的提示词」＝ 给已上传作品加 / 改奖励（在作品行的「🎁 奖励」里）", "Use Copy packaging prompt to create a work. To add or change rewards, open Rewards for an existing work and copy its AI prompt.") + '</div>') +
            '<div style="display:flex;gap:8px;margin-top:8px;align-items:center;flex-wrap:wrap">' +
              ('<button class="btn btn-sm btn-secondary" id="ga-copy-prompt" type="button">📋 ' + adminLabel("复制打包提示词", "Copy packaging prompt") + '</button>') +
              ('<button class="btn btn-sm btn-secondary" id="ga-toggle-prompt" type="button">' + adminLabel("查看全文", "Show full text") + '</button>') +
              '<span id="ga-prompt-msg" style="font-size:12px;color:var(--muted)"></span>' +
            '</div>' +
            '<pre id="ga-prompt-full" style="display:none;margin-top:8px;max-height:340px;overflow:auto;padding:10px;background:rgba(0,0,0,.3);border-radius:6px;font-family:var(--font-mono,monospace);font-size:11px;line-height:1.6;color:#cfd6e4;white-space:pre-wrap"></pre>' +
          '</div>' +
        '</div>' +

        '<form id="ga-upload-form">' +
          ('<div class="ga-field"><label>' + adminLabel("slug（小写字母/数字/连字符）", "Slug (lowercase letters, digits and hyphens)") + '</label><input id="ga-slug" type="text" required pattern="[a-z0-9][a-z0-9-]{0,30}" placeholder="' + adminText("例如 shooter", "e.g. shooter") + '"></div>') +
          ('<div class="ga-field"><label>' + adminLabel("作品名称", "Work name") + '</label><input id="ga-name" type="text" placeholder="' + adminText("例如 射击场", "e.g. Shooting range") + '"></div>') +
          ('<div class="ga-field"><label>' + adminLabel("登录策略", "Access") + '</label>') +
            '<select id="ga-auth-mode">' +
              ('<option value="guestAllowed">' + adminText("允许游客（默认）", "Guests allowed (default)") + '</option>') +
              ('<option value="required">' + adminText("必须登录", "Login required") + '</option>') +
              ('<option value="none">' + adminText("免登录（自动游客）", "Auto guest") + '</option>') +
            '</select>' +
          '</div>' +
          ('<div class="ga-field"><label>' + adminLabel("压缩包（.zip，最大 200MB）", "ZIP file (up to 200 MB)") + '</label><input id="ga-file" type="file" accept=".zip" required></div>') +
          '<div class="ga-field"><label>&nbsp;</label>' +
            ('<label style="display:inline-block;margin-right:10px"><input id="ga-overwrite" type="checkbox">' + adminLabel("同名覆盖", "Replace existing") + '</label>') +
            ('<button class="btn btn-sm btn-blue" id="ga-upload-btn" type="submit">' + adminLabel("上传并解压", "Upload and extract") + '</button>') +
          '</div>' +
          '<div id="ga-upload-msg" style="font-size:12px;min-height:18px;margin-top:4px;color:var(--muted)"></div>' +
        '</form>' +
      '</div>' +

      // —— 场景管理台（仅 AI 场景 kind 显示）——
      '<div class="card" id="ga-ops-card" style="display:none;margin-bottom:16px">' +
        '<div class="card-header">' +
          ('<div class="card-title">🔍 ' + adminLabel("场景管理台", "Scene dashboard") + '</div>') +
          ('<div style="font-size:12px;color:var(--muted)">' + adminLabel("场景看得见、管得住。运行时是", "Runtime metrics show") + '<b>' + adminLabel("实时", "live") + '</b>' + adminLabel("内存值（重启后重置）；历史流水与指标看「数据」页签。", "in-memory values that reset on restart. See Data for history.") + '</div>') +
        '</div>' +
        '<div class="ga-seg" style="margin-bottom:12px">' +
          ('<button type="button" class="ga-seg-btn on" id="ga-ops-runtime">🚪 ' + adminLabel("运行时", "Runtime") + '</button>') +
          ('<button type="button" class="ga-seg-btn" id="ga-ops-data">📈 ' + adminLabel("数据", "Data") + '</button>') +
          ('<button type="button" class="ga-seg-btn" id="ga-ops-portals">🔗 ' + adminLabel("门绑定", "Portals") + '</button>') +
        '</div>' +
        ('<div id="ga-ops-body" style="font-size:13px">' + adminLabel("加载中…", "Loading…") + '</div>') +
      '</div>' +

      // —— 场景详情抽屉 ——
      '<div id="ga-detail-mask" style="display:none;position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:3000"></div>' +
      '<div id="ga-detail" style="display:none;position:fixed;right:0;top:0;bottom:0;width:min(680px,94vw);background:var(--bg,#0f1420);border-left:1px solid var(--border);z-index:3001;overflow:auto;padding:20px 22px;box-sizing:border-box">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;position:sticky;top:0;background:var(--bg,#0f1420);padding-bottom:8px">' +
          ('<b id="ga-detail-title" style="font-size:16px">' + adminLabel("场景详情", "Scene details") + '</b>') +
          ('<button class="btn btn-sm btn-secondary" id="ga-detail-close" type="button">' + adminLabel("✕ 关闭", "✕ Close") + '</button>') +
        '</div>' +
        '<div id="ga-detail-body" style="font-size:13px"></div>' +
      '</div>' +

        '<div class="card">' +
        '<div class="card-header">' +
          ('<div class="card-title">🕹️ ' + adminLabel("已接入的 AI 作品", "Imported AI works") + '</div>') +
          ('<button class="btn btn-sm btn-secondary" id="ga-refresh" type="button">🔄 ' + adminLabel("刷新", "Refresh") + '</button>') +
        '</div>' +
        ('<div id="ga-list" style="font-size:13px">' + adminLabel("加载中...", "Loading…") + '</div>') +
      '</div>';

    var anchor = document.querySelector('.page');
    (anchor ? anchor.parentElement : document.body).appendChild(page);

    document.getElementById('ga-active-apply').addEventListener('click', function () {
      var sel = document.getElementById('ga-active-select');
      setActive(sel.value);
    });
    document.getElementById('ga-refresh').addEventListener('click', function () { load(true); });
    document.getElementById('ga-copy-prompt').addEventListener('click', copyPrompt);
    document.getElementById('ga-toggle-prompt').addEventListener('click', togglePrompt);
    document.getElementById('ga-ops-runtime').addEventListener('click', function () { switchOps('runtime'); });
    document.getElementById('ga-ops-data').addEventListener('click', function () { switchOps('data'); });
    document.getElementById('ga-ops-portals').addEventListener('click', function () { switchOps('portals'); });
    document.getElementById('ga-detail-close').addEventListener('click', closeDetail);
    document.getElementById('ga-detail-mask').addEventListener('click', closeDetail);
    initUploadUi();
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
      if (box) box.textContent = adminText("加载失败：", "Load failed: ") + (e.message || e);
    }
  }

  function renderSelect() {
    var sel = document.getElementById('ga-active-select');
    if (!sel) return;
    var html = ('<option value="genesis">' + adminText("创世主世界（原始 3D 世界）", "Genesis main world (original 3D world)") + '</option>');
    state.scenes.forEach(function (s) {
      // 2026-12-21：任何作品都能当首页（不再按 kind 过滤）
      html += '<option value="' + esc(s.slug) + '"' + (s.enabled ? '' : ' disabled') + '>' +
        esc(window.i18n?.content?.('scene', s.name) || s.name) + '（' + esc(s.slug) + '）' + (s.enabled ? '' : (' · ' + adminText("已停用", "Disabled"))) + '</option>';
    });
    sel.innerHTML = html;
    sel.value = state.active;
    if (sel.value !== state.active) sel.value = 'genesis';
  }

  function renderList() {
    var box = document.getElementById('ga-list');
    if (!box) return;
    if (!state.scenes.length) {
      box.textContent = adminText("还没有接入 AI 作品。把 AI 生成的 3D 场景或互动作品打成 zip 上传——接入后既能设为首页，也能挂到创世门上。", "No works yet. Upload a ZIP with an AI-generated 3D scene or interactive work, then set it as your homepage or link it to a portal.");
      return;
    }
    var rows = state.scenes.map(function (s) {
      var meta = s.meta || {};
      var isActive = state.active === s.slug;
      return '<tr>' +
        '<td><b>' + esc(window.i18n?.content?.('scene', s.name) || s.name) + '</b>' + (isActive ? (' <span style="font-size:11px;color:#5DCAA5">' + adminLabel("● 当前首页", "● Homepage") + '</span>') : '') +
          '<div style="font-size:11px;color:var(--muted)">' + esc(s.slug) + ' · ' + esc(s.appId) + '</div></td>' +
        '<td>' + esc(authModeLabel(s.authMode)) + '</td>' +
        '<td>' + (s.enabled ? adminText("启用", "Enable") : ('<span style="color:var(--muted)">' + adminLabel("停用", "Disable") + '</span>')) + '</td>' +
        '<td style="font-size:12px">' + (s.rewardsCount ? ('<span style="color:#5DCAA5">' + adminText("已配", "Configured") + ' ') + s.rewardsCount + (' ' + adminText("条", " rules") + '</span>') : ('<span style="color:var(--muted)">' + adminLabel("未配置", "Not configured") + '</span>')) + '</td>' +
        '<td style="font-size:12px;color:var(--muted)">' + (meta.files || 0) + (' ' + adminText("文件 /", " files /") + ' ') + fmtBytes(meta.bytes || 0) +
          ('<br>' + adminText("存档", "Saves") + ' ') + (s.savesCount || 0) + (' · ' + adminText("榜单", "Leaderboard") + ' ') + (s.scoresCount || 0) + (' · ' + adminText("共享", "Shared") + ' ') + (s.sharedCount || 0) + '</td>' +
        '<td style="font-size:12px;color:var(--muted)">' + fmtTime(s.createdAt) + '</td>' +
        '<td style="white-space:nowrap">' +
          '<button class="btn btn-sm btn-secondary" data-act="open" data-slug="' + esc(s.slug) + ('">' + adminText("打开", "Open") + '</button> ') +
          '<button class="btn btn-sm btn-secondary" data-act="detail" data-slug="' + esc(s.slug) + ('">' + adminText("详情", "Details") + '</button> ') +
          '<button class="btn btn-sm btn-secondary" data-act="rewards" data-slug="' + esc(s.slug) + ('">🎁 ' + adminText("奖励", "Rewards") + '</button> ') +
          (isActive ? '' : '<button class="btn btn-sm btn-blue" data-act="active" data-slug="' + esc(s.slug) + ('">' + adminText("设为首页", "Set as homepage") + '</button> ')) +
          '<button class="btn btn-sm btn-secondary" data-act="toggle" data-slug="' + esc(s.slug) + '">' + (s.enabled ? adminText("停用", "Disable") : adminText("启用", "Enable")) + '</button> ' +
          '<button class="btn btn-sm btn-danger" data-act="delete" data-slug="' + esc(s.slug) + ('">' + adminText("删除", "Delete") + '</button>') +
        '</td>' +
      '</tr>';
    }).join('');
    box.innerHTML = '<div class="table-wrap"><table><thead><tr>' +
      ('<th>' + adminLabel("作品", "Work") + '</th><th>' + adminLabel("登录策略", "Access") + '</th><th>' + adminLabel("状态", "Status") + '</th><th>' + adminLabel("奖励", "Rewards") + '</th><th>' + adminLabel("数据", "Data") + '</th><th>' + adminLabel("上传时间", "Uploaded") + '</th><th>' + adminLabel("操作", "Actions") + '</th>') +
      '</tr></thead><tbody>' + rows + '</tbody></table></div>';
  }

  function findScene(slug) {
    for (var i = 0; i < state.scenes.length; i++) if (state.scenes[i].slug === slug) return state.scenes[i];
    return null;
  }

  async function setActive(slug) {
    var msg = document.getElementById('ga-active-msg');
    var btn = document.getElementById('ga-active-apply');
    if (msg) msg.textContent = adminText("设置中…", "Applying…");
    if (btn) btn.disabled = true;
    try {
      var r = await api(API + '/active', { method: 'PUT', body: { scene: slug } });
      state.active = r.active || slug;
      if (msg) {
        msg.textContent = state.active === 'genesis' ? adminText("已切换：首页 = 创世主世界", "Homepage set to the main world") : (adminText("已切换：首页 = 作品「", "Homepage set to 「") + ((findScene(state.active) || {}).name || state.active) + '」');
        msg.style.color = '#5DCAA5';
      }
      await load(true);
    } catch (e) {
      if (msg) { msg.textContent = adminText("设置失败：", "Could not apply: ") + (e.message || e); msg.style.color = '#f09595'; }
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
    if (!file) { if (msg) msg.textContent = adminText("请先选择 zip 压缩包", "Choose a ZIP file first."); return; }
    var fd = new FormData();
    fd.append('file', file);
    fd.append('slug', document.getElementById('ga-slug').value.trim().toLowerCase());
    fd.append('name', document.getElementById('ga-name').value.trim());
    fd.append('authMode', document.getElementById('ga-auth-mode').value);
    fd.append('kind', 'scene'); // 2026-12-21：kind 不再让用户选；固定 scene（后端仍兼容 game 老数据，不影响任何功能）
    fd.append('overwrite', document.getElementById('ga-overwrite').checked ? '1' : '0');
    if (btn) btn.disabled = true;
    if (msg) { msg.textContent = adminText("上传并解压中，请稍候…", "Uploading and extracting…"); msg.style.color = 'var(--muted)'; }
    try {
      var r = await api(API, { method: 'POST', body: fd });
      if (msg) {
        var _warn = (r.warnings && r.warnings.length) ? '\n⚠️ ' + r.warnings.join('；') : '';
        msg.textContent = adminText("上传成功：", "Uploaded: ") + r.scene.name + '（' + r.scene.slug + '，' + (r.files || 0) + (' ' + adminText("个文件，", " files, ")) +
          (r.sdkInjected ? adminText("已自动插入 SDK", "SDK inserted") : adminText("SDK 已存在", "SDK already present")) + ('）' + adminText("入口：/play/", "Open: /play/")) + r.scene.slug + _warn +
          adminText('\n💡 想让作品发奖：点下方「已接入的 AI 作品」→ 该作品的「🎁 奖励」绑定奖池规则，玩家在外壳页点「领取」后入包。', "\n💡 Set a reward pool in Imported AI works → Rewards. Players must confirm claims in the shell.");
        msg.style.whiteSpace = 'pre-line';
        msg.style.color = (r.warnings && r.warnings.length) ? '#EF9F27' : '#5DCAA5';
      }
      ev.target.reset();
      await load(true);
    } catch (e) {
      if (msg) { msg.textContent = adminText("上传失败：", "Upload failed: ") + (e.message || e); msg.style.color = '#f09595'; }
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
    if (act === 'detail') {
      openDetail(slug);
      return;
    }
    if (act === 'rewards') {
      openRewards(slug);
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
        alert(adminText("操作失败：", "Operation failed: ") + (e.message || e));
        btn.disabled = false;
      }
      return;
    }
    if (act === 'delete') {
      var ok = window.confirm(adminText("确定删除作品「", "Delete 「") + scene.name + adminText('」？\n会同时删除它的文件目录与云端数据（存档/榜单/共享数据），不可恢复。', "」?\nThis permanently removes the files, saves, scores and shared data."));
      if (!ok) return;
      btn.disabled = true;
      try {
        await api(API + '/' + encodeURIComponent(slug), { method: 'DELETE' });
        await load(true);
      } catch (e) {
        alert(adminText("删除失败：", "Deletion failed: ") + (e.message || e));
        btn.disabled = false;
      }
    }
  }

  // ==================== 场景管理台（运行时 / 数据 / 门绑定）====================

  function switchOps(tab) {
    state.opsTab = tab;
    var ids = ['runtime', 'data', 'portals'];
    ids.forEach(function (id) {
      var b = document.getElementById('ga-ops-' + id);
      if (b) b.className = (id === tab) ? 'ga-seg-btn on' : 'ga-seg-btn';
    });
    loadOps(tab);
  }

  async function loadOps(tab) {
    var body = document.getElementById('ga-ops-body');
    if (!body) return;
    body.textContent = adminText("加载中…", "Loading…");
    try {
      if (tab === 'runtime') await renderRuntime(body);
      else if (tab === 'data') await renderData(body);
      else if (tab === 'portals') await renderPortals(body);
    } catch (e) {
      body.textContent = adminText("加载失败：", "Load failed: ") + (e.message || e);
    }
  }

  async function renderRuntime(body) {
    var r = await api(API + '/runtime');
    var rooms = r.rooms || [];
    if (!rooms.length) {
      body.innerHTML = ('<div style="color:var(--muted)">' + adminLabel("现在没有人在场景里（实时值，进程重启后重置）。", "No active visitors. Live counters reset on restart.") + '</div>');
      return;
    }
    var rows = rooms.map(function (rm) {
      var members = (rm.members || []).map(function (m) {
        return esc(m.name) + (m.isGuest ? ('（' + adminText("游客）", "guest）")) : '');
      }).join('、') || '—';
      return '<tr><td><b>' + esc(rm.slug) + '</b></td><td>' + esc(rm.roomId) + '</td><td>' + rm.count + '</td><td style="font-size:12px">' + members + '</td></tr>';
    }).join('');
    body.innerHTML = ('<div class="table-wrap"><table><thead><tr><th>' + adminLabel("场景", "Scene") + '</th><th>' + adminLabel("房间", "Room") + '</th><th>' + adminLabel("在线", "Online") + '</th><th>' + adminLabel("成员", "Members") + '</th></tr></thead><tbody>') + rows + '</tbody></table></div>' +
      ('<div style="font-size:11px;color:var(--muted);margin-top:6px">⚠️ ' + adminLabel("实时内存值：进程重启后清空；历史进出看「数据」页签。", "Live counters reset on restart. See Data for entry and exit history.") + '</div>');
  }

  async function renderData(body) {
    var arr = (await api(API + '/arrivals?limit=50')).arrivals || [];
    var mt = (await api(API + '/metrics?days=14')).metrics || [];
    var html = '';
    if (mt.length) {
      var mrows = mt.map(function (m) {
        return '<tr><td><b>' + esc(m.slug) + '</b></td><td>' + esc(String(m.day).slice(0, 10)) + '</td><td>' + m.entries + '</td><td>' + m.unique_users + '</td><td>' + m.multiplayer_sessions + '</td><td>' + m.returns + '</td></tr>';
      }).join('');
      html += ('<div style="font-weight:600;margin-bottom:6px">📈 ' + adminLabel("指标趋势（近 14 天）", "Last 14 days") + '</div>') +
        ('<div class="table-wrap"><table><thead><tr><th>' + adminLabel("场景", "Scene") + '</th><th>' + adminLabel("日期", "Date") + '</th><th>' + adminLabel("进门", "Entries") + '</th><th>' + adminLabel("独立用户", "Unique visitors") + '</th><th>' + adminLabel("同场(≥2)", "Multiplayer (2+)") + '</th><th>' + adminLabel("回流", "Returns") + '</th></tr></thead><tbody>') + mrows + '</tbody></table></div>' +
        ('<div style="font-size:11px;color:var(--muted);margin:6px 0 12px">' + adminLabel("回流=退出场景后回到主世界的次数（本轮埋点尚在完善，可能为 0）。", "Returns count exits back to the main world. Instrumentation is incomplete and this may be zero.") + '</div>');
    } else {
      html += ('<div style="color:var(--muted);margin-bottom:12px">' + adminLabel("还没有指标数据（等有人进过场景）。", "No metrics yet. Wait for a visit.") + '</div>');
    }
    if (arr.length) {
      var arows = arr.slice(0, 20).map(function (a) {
        return '<tr><td><b>' + esc(a.slug) + '</b></td><td style="font-size:12px;color:var(--muted)">' + esc(String(a.user_id || adminText("游客", "Guest")).slice(0, 12)) + '</td><td>' + fmtTime(a.entered_at) + '</td><td>' + fmtTime(a.left_at) + '</td><td>' + a.peak_players + '</td></tr>';
      }).join('');
      html += ('<div style="font-weight:600;margin-bottom:6px">🚪 ' + adminLabel("进出流水（最近 20 条）", "Recent visits (20)") + '</div>') +
        ('<div class="table-wrap"><table><thead><tr><th>' + adminLabel("场景", "Scene") + '</th><th>' + adminLabel("用户", "User") + '</th><th>' + adminLabel("进入", "Entered") + '</th><th>' + adminLabel("离开", "Left") + '</th><th>' + adminLabel("峰值", "Peak") + '</th></tr></thead><tbody>') + arows + '</tbody></table></div>';
    }
    body.innerHTML = html || ('<div style="color:var(--muted)">' + adminLabel("暂无数据。", "No data yet.") + '</div>');
  }

  async function renderPortals(body) {
    var scenes = state.scenes.slice(); // 2026-12-21：任何作品都能绑门，不再按 kind 过滤
    var rows = scenes.map(function (s) {
      return '<tr><td><b>' + esc(window.i18n?.content?.('scene', s.name) || s.name) + '</b><div style="font-size:11px;color:var(--muted)">' + esc(s.slug) + '</div></td><td>' + (s.boundPortals || 0) + (' ' + adminText("扇", " portals") + '</td></tr>');
    }).join('');
    var html = ('<div style="font-weight:600;margin-bottom:6px">' + adminLabel("每个场景绑了几扇创世门", "Portal links by scene") + '</div>');
    html += scenes.length
      ? ('<div class="table-wrap"><table><thead><tr><th>' + adminLabel("场景", "Scene") + '</th><th>' + adminLabel("绑定门数", "Linked portals") + '</th></tr></thead><tbody>') + rows + '</tbody></table></div>'
      : ('<div style="color:var(--muted)">' + adminLabel("还没有 AI 场景。", "No AI scenes yet.") + '</div>');
    html += ('<div style="font-size:11px;color:var(--muted);margin-top:8px">' + adminLabel("绑门在「联邦与传送 → 传送门」里做：新建/编辑门时类型选「AI 场景（页内进入）」，然后选任意已上传作品。", "In Federation & Teleport → Portals, create or edit a portal, choose AI scene (in-page), then select an uploaded work.") + '</div>');
    body.innerHTML = html;
  }

  // ==================== 场景详情抽屉 ====================

  function humanSummary(s) {
    var m = s.manifest || {};
    var parts = [s.name];
    if (m.aiGenerated) parts.push(adminText("AI 生成", "AI-generated"));
    parts.push(authModeLabel(s.authMode));
    if (m.network && m.network.mode === 'sdk-realtime') parts.push(adminText("支持多人", "Multiplayer"));
    var pointer = (m.input && m.input.pointer) || '';
    parts.push(pointer === 'desktop-only' ? adminText("仅桌面", "Desktop only") : (pointer === 'touch' ? adminText("仅触摸", "Touch only") : adminText("桌面/手机均可", "Desktop and mobile")));
    if (m.character && m.character.mode) parts.push(adminText("角色:", "Character:") + m.character.mode);
    return parts.join(' · ');
  }

  function openDetail(slug) {
    var mask = document.getElementById('ga-detail-mask');
    var box = document.getElementById('ga-detail');
    var body = document.getElementById('ga-detail-body');
    document.getElementById('ga-detail-title').textContent = (adminText("场景详情", "Scene details") + ' · ') + slug;
    if (body) body.textContent = adminText("加载中…", "Loading…");
    if (mask) mask.style.display = 'block';
    if (box) box.style.display = 'block';
    renderDetail(slug);
  }

  function closeDetail() {
    var mask = document.getElementById('ga-detail-mask');
    var box = document.getElementById('ga-detail');
    if (mask) mask.style.display = 'none';
    if (box) box.style.display = 'none';
  }

  async function renderDetail(slug) {
    var body = document.getElementById('ga-detail-body');
    if (!body) return;
    try {
      var d = await api(API + '/' + encodeURIComponent(slug));
      var s = d.scene;
      var m = s.manifest || {};
      var health = d.health || [];
      var files = d.files || [];
      var portals = d.portals || [];

      var cred = (m.credits || []).map(function (c) { return esc(c.name + (c.licence ? '（' + c.licence + '）' : '')); }).join('、') || adminText("未声明", "Unspecified");
      var healthHtml = health.length
        ? health.slice(0, 5).map(function (h) {
            var chk = (h.checks || []).map(function (c) { return (c.pass ? '✅' : '❌') + c.name; }).join(' ');
            return '<div style="padding:4px 0;border-bottom:1px dashed var(--border)">' +
              (h.hard_pass ? ('✅ ' + adminText("通过", "Passed")) : ('❌ ' + adminText("未过", "Failed"))) + ' · ' + fmtTime(h.created_at) + '<div style="font-size:11px;color:var(--muted)">' + esc(chk) + '</div></div>';
          }).join('')
        : ('<div style="color:var(--muted)">' + adminLabel("还没有体检记录。", "No checks yet.") + '</div>');
      var fileHtml = files.length
        ? files.slice(0, 200).map(function (f) { return '<div style="font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + esc(f.name) + ' (' + fmtBytes(f.bytes) + ')</div>'; }).join('')
        : ('<div style="color:var(--muted)">' + adminLabel("无文件", "No files") + '</div>');
      var portalHtml = portals.length
        ? portals.map(function (p) { return '<span style="margin-right:8px">🚪 ' + esc(window.PortalLocale?.field(p) || p.name) + (p.is_active ? '' : ('（' + adminText("停用）", "disabled）"))) + '</span>'; }).join('')
        : ('<span style="color:var(--muted)">' + adminLabel("未绑门", "No portal") + '</span>');

      body.innerHTML =
        '<div style="background:rgba(255,255,255,.04);border:1px solid var(--border);border-radius:8px;padding:10px 12px;margin-bottom:12px;line-height:1.8">' +
          ('<b>📝 ' + adminLabel("人话摘要", "Summary") + '</b><br>') + esc(humanSummary(s)) +
          ('<div style="font-size:12px;color:var(--muted)">' + adminText("素材署名：", "Credits: ")) + cred + (' · ' + adminText("许可：", "License: ")) + esc(m.licence || adminText("未声明", "Unspecified")) + (' · ' + adminText("体积：", "Size: ")) + fmtBytes((s.meta && s.meta.bytes) || 0) + '</div>' +
          ('<div style="font-size:12px;color:var(--muted)">' + adminText("链路：", "Route: ")) + portalHtml + (' → ' + adminText("现在", "Currently ") + ' ') + (s.onlinePlayers || 0) + (' ' + adminText("人在里面 → 退出回主世界原位", " visitors → return to original position on exit") + '</div>') +
        '</div>' +

        ('<div style="font-weight:600;margin-bottom:6px">🩺 ' + adminLabel("体检（", "Health check (") + '<button class="btn btn-sm btn-blue" id="ga-run-health" type="button">' + adminLabel("跑一次体检", "Run check") + '</button>）</div>') +
        '<div id="ga-health-list" style="margin-bottom:12px">' + healthHtml + '</div>' +

        ('<div style="font-weight:600;margin-bottom:6px">⚙️ ' + adminLabel("运营状态", "Publication status") + '</div>') +
        '<div style="margin-bottom:12px">' +
          '<select id="ga-status" style="height:32px;margin-right:8px">' +
            '<option value="draft"' + (s.status === 'draft' ? ' selected' : '') + ('>' + adminText("draft 未上架", "Draft") + '</option>') +
            '<option value="published"' + (s.status === 'published' ? ' selected' : '') + ('>' + adminText("published 已上架", "Published") + '</option>') +
            '<option value="offline"' + (s.status === 'offline' ? ' selected' : '') + ('>' + adminText("offline 已下架", "Offline") + '</option>') +
          '</select>' +
          ('<button class="btn btn-sm btn-secondary" id="ga-save-status" type="button">' + adminLabel("保存状态", "Save status") + '</button>') +
          '<span id="ga-status-msg" style="font-size:12px;color:var(--muted);margin-left:8px"></span>' +
        '</div>' +

        ('<div style="font-weight:600;margin-bottom:6px">🧩 ' + adminText("manifest（只读，", "Manifest (read-only, ")) + (m ? Object.keys(m).length + (' ' + adminText("字段", " fields")) : adminText("无", "None")) + '）</div>' +
        '<pre style="max-height:240px;overflow:auto;padding:10px;background:rgba(0,0,0,.3);border-radius:6px;font-family:var(--font-mono,monospace);font-size:11px;line-height:1.6;color:#cfd6e4;margin-bottom:12px">' + esc(JSON.stringify(m, null, 2)) + '</pre>' +

        ('<div style="font-weight:600;margin-bottom:6px">📁 ' + adminText("文件清单（", "Files (")) + files.length + (' ' + adminText("个）", " items)") + '</div>') +
        '<div style="max-height:200px;overflow:auto;margin-bottom:4px">' + fileHtml + '</div>';

      document.getElementById('ga-run-health').addEventListener('click', function () { runHealth(slug); });
      document.getElementById('ga-save-status').addEventListener('click', function () { setStatus(slug); });
    } catch (e) {
      body.textContent = adminText("加载详情失败：", "Could not open details: ") + (e.message || e);
    }
  }

  async function runHealth(slug) {
    var box = document.getElementById('ga-health-list');
    if (box) box.textContent = adminText("体检中（无头浏览器启动，约几秒）…", "Starting check in a headless browser…");
    try {
      await api(API + '/' + encodeURIComponent(slug) + '/health', { method: 'POST' });
      if (box) box.textContent = adminText("体检已启动，几秒后自动刷新…", "Check started. Refreshing shortly…");
      setTimeout(function () { renderDetail(slug); }, 5000);
    } catch (e) {
      if (box) box.textContent = adminText("体检启动失败：", "Could not start check: ") + (e.message || e);
    }
  }

  async function setStatus(slug) {
    var sel = document.getElementById('ga-status');
    var msg = document.getElementById('ga-status-msg');
    try {
      await api(API + '/' + encodeURIComponent(slug), { method: 'PUT', body: { status: sel.value } });
      if (msg) { msg.textContent = adminText("已保存", "Saved"); msg.style.color = '#5DCAA5'; }
      await load(true);
    } catch (e) {
      if (msg) { msg.textContent = adminText("失败：", "Failed: ") + (e.message || e); msg.style.color = '#f09595'; }
    }
  }

  // ==================== 奖励规则面板（作品内券类奖励 · 外壳页点「领取」才入包） ====================

  var rwState = { slug: null, sceneName: '', rules: [], pools: [], detectedRuleKeys: [], editingKey: null };

  function ensureRewardModal() {
    if (document.getElementById('ga-reward-modal')) return;
    var m = document.createElement('div');
    m.id = 'ga-reward-modal';
    m.style.cssText = 'display:none;position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:9000;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;';
    m.innerHTML =
      '<div style="background:var(--bg-card,#151b28);border:1px solid var(--border,#2a3448);border-radius:12px;padding:20px 22px;width:780px;max-width:100%;max-height:88vh;overflow-y:auto;box-shadow:0 8px 32px rgba(0,0,0,.5);">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">' +
          ('<div style="font-size:15px;font-weight:600" id="ga-rw-title">🎁 ' + adminLabel("奖励规则", "Reward rules") + '</div>') +
          ('<button type="button" class="btn btn-sm" id="ga-rw-close">' + adminLabel("✕ 关闭", "✕ Close") + '</button>') +
        '</div>' +
        '<div style="font-size:12px;line-height:1.9;color:var(--muted);background:rgba(255,255,255,.03);border:1px solid var(--border,#2a3448);border-radius:8px;padding:10px 12px;margin-bottom:12px">' +
          ('<b style="color:#e8e6e0">🎯 ' + adminLabel("给作品加地面奖励 · 按 4 步操作", "Add a ground reward in four steps") + '</b><br>') +
          ('① <b>' + adminLabel("建规则", "Create a rule") + '</b>：' + adminText("下方 ruleKey 直接从下拉选（已自动读出作品里的调用名，不必手填对齐）、填奖励名称、选奖池、每人次数、场景总上限（0=不限，填 N 则全场景最多发 N 份）→ 点「保存规则」。（还没有奖池，先去「经济 → 奖励管理」建池导码）", "Select the detected ruleKey, name, pool, per-player limit and scene limit (0 means unlimited), then save. Create a pool and import codes in Economy → Rewards first.") + '<br>') +
          ('② <b>' + adminLabel("复制提示词发 AI", "Send the AI prompt") + '</b>：' + adminText("点「📋 复制给 AI 的提示词」，整段粘给写/改这个作品的 AI，再补一句位置，例如「奖励放在喷泉右边那棵大树下，走近点击领取」。", "Copy the AI prompt and add a location, for example “Place it below the large tree to the right of the fountain.”") + '<br>') +
          ('③ <b>' + adminLabel("AI 改源码并打包", "Update and package") + '</b>：' + adminText("AI 会查作品源码里那棵树的坐标，摆好发光宝箱、写好走近点击领取，并按平台规范重新打包成 zip（index.html 在根目录、资源用相对路径、不要传源码包）。下载来的现成作品本地有源码，AI 直接改即可。", "The AI locates the object, places a glowing chest, adds interaction and packages a ZIP with index.html at its root and relative assets. Supply local source files when needed.") + '<br>') +
          ('④ <b>' + adminLabel("同名覆盖上传、验收", "Replace and verify") + '</b>：' + adminText("回到本页上传这个 zip、勾「同名覆盖」→ 进作品走到奖励点，点宝箱 → 外壳页点「领取」→ 券进背包即成功。每人独立，A 领过 B 还能领。", "Upload the ZIP with Replace existing checked. Approach the chest, click it, then confirm in the shell. Check your inventory. Each player claims separately.") + '<br>') +
          ('<span style="color:#9fe1cb">' + adminLabel("发奖原理：", "How claims work: ") + '</span>' + adminText("两段式——玩家走近宝箱按 E / 点「领取」是「申请」，再按一次 E / 点「领取」（或点外壳页顶部「领取」）才入包；无鼠标、PointerLock、手机都能完成；玩家不确认不会入包。游客不能领，每人限 N 次，待领取超过 X 小时作废。", "Press E or tap Claim near a chest to request, then repeat or confirm in the shell to receive it. Supports mobile and pointer lock. Guests cannot claim. Limits and expiry apply.")) +
        '</div>' +
        '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:-4px 0 12px">' +
          ('<button class="btn btn-sm btn-blue" id="ga-rw-copy-prompt" type="button">📋 ' + adminLabel("复制给 AI 的提示词", "Copy AI prompt") + '</button>') +
          ('<span id="ga-rw-prompt-hint" style="font-size:12px;color:var(--muted)">' + adminLabel("作品里还没接地面奖励点？复制这段提示词发给写作品的 AI，并告诉它奖励放在作品哪个位置", "Send this prompt to the AI assistant with your chosen location.") + '</span>') +
        '</div>' +
        ('<div id="ga-rw-list" style="font-size:13px;margin-bottom:14px">' + adminLabel("加载中…", "Loading…") + '</div>') +
        '<div style="border-top:1px solid var(--border,#2a3448);padding-top:12px">' +
          ('<div style="font-size:13px;font-weight:600;margin-bottom:8px" id="ga-rw-form-title">➕ ' + adminLabel("新建规则", "New rule") + '</div>') +
          ('<div class="ga-field"><label>' + adminLabel("ruleKey（作品里调用的名字，直接选）", "Select ruleKey from the work") + '</label>') +
            '<div id="ga-rw-key-wrap" style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">' +
              '<select id="ga-rw-key-select" style="min-width:180px"></select>' +
              ('<input id="ga-rw-key" type="text" placeholder="' + adminText("或手动填，例如 clear-level-1", "Or enter clear-level-1") + '" style="display:none">') +
            '</div>' +
            '<div id="ga-rw-key-hint" style="font-size:11px;color:var(--muted);margin-top:3px"></div>' +
          '</div>' +
          ('<div class="ga-field"><label>' + adminLabel("奖励名称（外壳页显示）", "Reward name in shell") + '</label><input id="ga-rw-name" type="text" placeholder="' + adminText("例如 通关奖励", "e.g. Level reward") + '"></div>') +
          ('<div class="ga-field"><label>' + adminLabel("说明（可选）", "Description (optional)") + '</label><input id="ga-rw-desc" type="text" placeholder="' + adminText("例如 冷信号第 1 关通关", "e.g. Complete level 1") + '"></div>') +
          ('<div class="ga-field"><label>' + adminLabel("奖池", "Pool") + '</label><select id="ga-rw-pool"></select></div>') +
          ('<div class="ga-field"><label>' + adminLabel("每人次数", "Per player") + '</label><input id="ga-rw-max" type="number" min="1" max="100" value="1" style="min-width:80px;width:90px"></div>') +
          ('<div class="ga-field"><label>' + adminLabel("场景总上限（0/空=不限）", "Scene limit (0 or blank for unlimited)") + '</label><input id="ga-rw-cap" type="number" min="0" max="1000000" value="0" placeholder="' + adminText("不限", "Unlimited") + '" title="' + adminText("整个场景总共最多发多少份，领满即止；0 或留空表示不限", "Total awards for this scene. Use 0 or leave empty for unlimited.") + '" style="min-width:90px;width:100px"></div>') +
          ('<div class="ga-field"><label>' + adminLabel("待领取有效期（小时）", "Claim within (hours)") + '</label><input id="ga-rw-ttl" type="number" min="1" max="8760" value="24" style="min-width:80px;width:90px"></div>') +
          '<div class="ga-field"><label>&nbsp;</label>' +
            ('<label style="display:inline-block;margin-right:10px"><input id="ga-rw-enabled" type="checkbox" checked>' + adminText("启用", "Enable") + '</label>') +
            ('<button class="btn btn-sm btn-blue" id="ga-rw-save" type="button">' + adminLabel("保存规则", "Save rule") + '</button> ') +
            ('<button class="btn btn-sm" id="ga-rw-cancel" type="button" style="display:none">' + adminLabel("取消编辑", "Cancel edit") + '</button>') +
          '</div>' +
          '<div id="ga-rw-msg" style="font-size:12px;min-height:18px;color:var(--muted)"></div>' +
        '</div>' +
      '</div>';
    document.body.appendChild(m);

    m.addEventListener('click', function (ev) { if (ev.target === m) m.style.display = 'none'; });
    document.getElementById('ga-rw-close').addEventListener('click', function () { m.style.display = 'none'; });
    document.getElementById('ga-rw-save').addEventListener('click', saveRule);
    document.getElementById('ga-rw-cancel').addEventListener('click', resetRuleForm);
    var keySel = document.getElementById('ga-rw-key-select');
    if (keySel) keySel.addEventListener('change', function () {
      var inp = document.getElementById('ga-rw-key');
      if (!inp) return;
      if (keySel.value === '__manual__') {
        inp.style.display = 'inline-block';
        inp.value = '';
        inp.focus();
      } else {
        inp.value = keySel.value || '';
        inp.style.display = 'none';
      }
    });
    document.getElementById('ga-rw-copy-prompt').addEventListener('click', copyRewardPrompt);
    document.getElementById('ga-rw-list').addEventListener('click', function (ev) {
      var b = ev.target && ev.target.closest ? ev.target.closest('button[data-rw-act]') : null;
      if (!b) return;
      var key = b.getAttribute('data-rw-key');
      if (b.getAttribute('data-rw-act') === 'edit') editRule(key);
      else if (b.getAttribute('data-rw-act') === 'delete') deleteRule(key);
    });
  }

  function rwMsg(text, color) {
    var el = document.getElementById('ga-rw-msg');
    if (!el) return;
    el.textContent = text || '';
    el.style.color = color || 'var(--muted)';
  }

  function buildRewardPrompt() {
    var firstKey = (rwState.rules[0] && rwState.rules[0].ruleKey) || '<ruleKey>';
    var lines = [];
    lines.push(adminText("我在「创世 Genesis」平台接入了一个 AI 作品（下载的现成作品源码在你本地，或已上传的作品；已引入 /sdk/genesis-sdk.js，window.Genesis 可用）。", "I imported an AI work into Genesis. Its source is local or already uploaded. /sdk/genesis-sdk.js and window.Genesis are available."));
    lines.push(adminText("请给这个作品加「地面奖励点」：在地上某个位置放一个可领取的奖励，玩家走近点击后向平台申请奖励。", "Add a ground reward that players approach and click to request from the platform."));
    lines.push('');
    lines.push(adminText("平台发奖规则（管理员已在后台配好，你只需要传 ruleKey，不要自己写奖池/券码/数量/用户）：", "Configured reward rules (pass only ruleKey, never pools, codes, counts or user IDs):"));
    if (rwState.rules.length) {
      rwState.rules.forEach(function (r) {
        lines.push('- ruleKey: ' + r.ruleKey + ' —— ' + (r.title || '') + (r.desc ? '（' + r.desc + '）' : '') + (adminText("；每人限领", ", limit per player ") + ' ') + r.maxClaims + (' ' + adminText("次", " claims")));
      });
    } else {
      lines.push(('- （' + adminText("当前作品还没有配置奖励规则：请先在后台「🎁 奖励」里新建规则，再把规则名填到下面代码的 ruleKey 处）", "No reward rules yet. Create one under Rewards first and use its ruleKey below.）")));
      lines.push(('- ruleKey: <' + adminText("填后台配的 ruleKey", "replace with the configured ruleKey") + '>'));
    }
    lines.push('');
    lines.push(adminText("【位置】如果我还指定了奖励放在作品里的哪个位置（例如「喷泉右边那棵大树下」「桥头石碑旁」），就按我说的放；如果没指定，请先问我「这个奖励要放在作品哪个位置」，等我用大白话描述后再动手，不要自己假设位置。", "Use my specified reward location. If I have not supplied one, ask where to place it and wait for my answer. Never guess."));
    lines.push(adminText("坐标不用问我：请查本作品源码里对应物体的坐标自行确定，并把所有奖励点集中写成常量，例如：", "Locate the corresponding coordinates in the source yourself. Keep all reward points in one constant, e.g."));
    lines.push('  const REWARD_POINTS = { \'' + firstKey + '\': { x: 0, y: 0, z: 0, radius: 2.5 } };');
    lines.push(adminText("这样以后一句话就能挪位置，不用满项目找坐标。", "This makes placement easy to change."));
    lines.push('');
    lines.push(adminText("接入方式（推荐直接用平台通用脚本，只查坐标、不用自己写发光标记和距离判定；别自己写登录/存档/联机/WebSocket/直接 fetch /api/...）：", "Use the platform script. Do not implement login, saves, networking or WebSockets, or call /api/ directly."));
    lines.push((adminText("1. 确认", "1. Check that") + ' <head> ' + adminText("里已有", "includes") + ' <script src="/sdk/genesis-sdk.js"></script>（' + adminText("没有就加上，必须早于其它脚本），紧跟其后加一行", "add before any other scripts if needed）. Immediately after it insert") + ' <script src="/sdk/genesis-pickup.js"></script>。'));
    lines.push(adminText("2. 作品初始化、拿到 THREE / scene / camera / 玩家位置后调一次：", "2. Once THREE, scene, camera and player position are available, call once:"));
    lines.push('   await Genesis.ready;');
    lines.push('   GenesisPickup.start({ THREE, scene, getPlayerPos: () => camera.position, points: REWARD_POINTS });');
    lines.push(('   （' + adminText("第三人称作品把 getPlayerPos 换成角色位置；通用脚本已负责发光宝箱 + 走近 radius 内显示提示 + 两段式按键/点击领取：第一次按 E/点「领取」调 Genesis.reward.request 申请，第二次按 E/点「领取」调 Genesis.reward.claim 确认入包，无鼠标/PointerLock/手机都能完成 + ALREADY_CLAIMED 隐藏标记 + 游客提示登录 + 启动时读 Genesis.context.claimedRewardKeys 隐藏已领宝箱。）", "For third person, supply the character position. The script handles glowing chests, radius prompts, E or touch to request via Genesis.reward.request and a second E or tap to confirm via Genesis.reward.claim, including pointer lock and mobile. It hides ALREADY_CLAIMED and Genesis.context.claimedRewardKeys chests and prompts guests to sign in.）")));
    lines.push(adminText("3. 只传 ruleKey 字符串，不要传奖池、数量、券码、用户 ID；不要在作品里画「确认领取 / 入包」UI，平台外壳页会自动弹出「🎁 xxx 待领取 [领取] [稍后]」，玩家点「领取」后券才进背包。", "3. Pass only ruleKey. Never pass pools, quantities, codes or user IDs. The platform shell alone handles claim confirmation and inventory UI."));
    lines.push((adminText("4. 若作品结构特殊不便引通用脚本，也可自己实现：在 REWARD_POINTS 坐标放发光标记，走近 radius 内点击/按 E 调一次 Genesis.reward.request(", "4. If the helper cannot be used, mark REWARD_POINTS, then call once on click or E in range: Genesis.reward.request(") + '\'') + firstKey + ('\'' + adminText(")，并自行处理 ALREADY_CLAIMED 隐藏标记、游客 403 提示登录；不要在页面加载时或 setInterval 里刷调用，Genesis.standalone === true 时不调用。", "). Hide ALREADY_CLAIMED chests and prompt guests to sign in on 403. Never request at startup, on a timer, or when Genesis.standalone === true.")));
    lines.push('');
    lines.push(adminText("改完按平台规范重新打包成 zip：index.html 在根目录（或第一层文件夹）、资源全用相对路径（不要以 / 开头、不要指外链 CDN）、不要打进 node_modules/.git/src/package.json、不要传需要 npm run build 的源码包。打包后自己解压双击 index.html 确认能跑，再把 zip 交回给我上传。", "Deliver a runnable ZIP with index.html at the root or first folder and relative local assets. No CDN, absolute paths, node_modules, .git, src, package.json or builds requiring npm. Extract and test index.html before delivery."));
    lines.push('');
    lines.push(adminText("最后告诉我：改了哪个文件、哪一行、宝箱放在哪个坐标、触发条件是什么。", "Report changed files, lines, chest coordinates and trigger conditions."));
    return lines.join('\n');
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).catch(function () { return fallbackCopy(text); });
    }
    return fallbackCopy(text);
  }
  function fallbackCopy(text) {
    return new Promise(function (resolve, reject) {
      try {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;left:-9999px;top:0';
        document.body.appendChild(ta);
        ta.select();
        var ok = document.execCommand('copy');
        ta.remove();
        if (ok) resolve(); else reject(new Error('copy failed'));
      } catch (e) { reject(e); }
    });
  }

  function copyRewardPrompt() {
    var btn = document.getElementById('ga-rw-copy-prompt');
    var hint = document.getElementById('ga-rw-prompt-hint');
    var text = buildRewardPrompt();
    copyText(text).then(function () {
      if (btn) { btn.textContent = ('✅ ' + adminText("已复制，去粘给写作品的 AI", "Copied. Paste into your AI chat.")); setTimeout(function () { btn.textContent = ('📋 ' + adminText("复制给 AI 的提示词", "Copy AI prompt")); }, 2500); }
      if (hint) { hint.textContent = adminText("已复制（", "Copied (") + text.length + (' ' + adminText("字）—— 粘到写这个作品的 AI 对话框里，再补一句奖励放在作品的哪个位置", " characters). Paste into the AI chat and specify a location.")); hint.style.color = '#5DCAA5'; }
    }).catch(function () {
      if (hint) { hint.textContent = adminText("复制失败：请手动复制（浏览器不允许写剪贴板）", "Clipboard unavailable. Copy manually."); hint.style.color = '#f09595'; }
      window.prompt(adminText("复制下面的提示词发给 AI：", "Copy this prompt for your AI assistant: "), text);
    });
  }

  function renderKeySelect(preselect) {
    var sel = document.getElementById('ga-rw-key-select');
    var inp = document.getElementById('ga-rw-key');
    var hint = document.getElementById('ga-rw-key-hint');
    var keys = rwState.detectedRuleKeys || [];
    if (!sel || !inp) return;
    var usedKeys = (rwState.rules || []).map(function (r) { return r.ruleKey; });
    var html = '';
    if (keys.length) {
      html += ('<option value="">' + adminText("— 选作品里检测到的 ruleKey —", "— Choose a detected ruleKey —") + '</option>');
      keys.forEach(function (k) {
        html += '<option value="' + esc(k) + '">' + esc(k) + (usedKeys.indexOf(k) >= 0 ? ('（' + adminText("已配置）", "configured）")) : '') + '</option>';
      });
      html += ('<option value="__manual__">✏️ ' + adminText("手动输入其它", "Enter another key") + '</option>');
    } else {
      html += ('<option value="__manual__">（' + adminText("作品里没检测到，请手动填）", "not detected, enter manually）") + '</option>');
    }
    sel.innerHTML = html;
    sel.disabled = false;
    sel.style.display = 'inline-block';
    var chosen = preselect && keys.indexOf(preselect) >= 0 ? preselect : '';
    if (chosen) {
      sel.value = chosen;
      inp.value = chosen;
      inp.style.display = 'none';
    } else {
      sel.value = '__manual__';
      inp.value = preselect || '';
      inp.style.display = 'inline-block';
    }
    if (hint) {
      hint.textContent = keys.length
        ? (adminText("已从作品源码自动读出", "Detected ") + ' ') + keys.length + (' ' + adminText("个调用名，选中即自动填入，无需手填对齐。", " keys. Selecting one fills the field."))
        : adminText("作品源码里没检测到奖励调用名；如需手填，请务必与作品代码里的 ruleKey 一字不差。", "No reward call detected. Enter the exact ruleKey used in the source.");
    }
  }

  function resetRuleForm() {
    rwState.editingKey = null;
    var set = function (id, v) { var el = document.getElementById(id); if (el) el.value = v; };
    var keyEl = document.getElementById('ga-rw-key');
    if (keyEl) { keyEl.disabled = false; keyEl.value = ''; }
    renderKeySelect('');
    set('ga-rw-name', ''); set('ga-rw-desc', '');
    set('ga-rw-max', '1'); set('ga-rw-cap', '0'); set('ga-rw-ttl', '24');
    var en = document.getElementById('ga-rw-enabled'); if (en) en.checked = true;
    var sel = document.getElementById('ga-rw-pool'); if (sel) sel.selectedIndex = 0;
    var ft = document.getElementById('ga-rw-form-title'); if (ft) ft.textContent = ('➕ ' + adminText("新建规则", "New rule"));
    var c = document.getElementById('ga-rw-cancel'); if (c) c.style.display = 'none';
    rwMsg('');
  }

  function renderPoolOptions(selectedId) {
    var sel = document.getElementById('ga-rw-pool');
    if (!sel) return;
    var html = '';
    (rwState.pools || []).forEach(function (p) {
      html += '<option value="' + esc(p.id) + '"' + (selectedId && String(selectedId) === String(p.id) ? ' selected' : '') + '>' +
        esc(window.i18n.content('rewardPool', p.poolName)) + ('（' + adminText("可用", "Available") + ' ') + (p.availableCodes || 0) + (' ' + adminText("/ 共", "/ total") + ' ') + (p.totalCodes || 0) + (' ' + adminText("张）", " codes）") + '</option>');
    });
    if (!html) html = ('<option value="">（' + adminText("还没有奖励池，请先到「经济 → 奖励管理」建池导码）", "Create a reward pool and import codes in Economy → Rewards first.）") + '</option>');
    sel.innerHTML = html;
  }

  function renderRewardRules() {
    var box = document.getElementById('ga-rw-list');
    if (!box) return;
    if (!rwState.rules.length) {
      box.innerHTML = ('<div style="color:var(--muted);padding:6px 0">' + adminLabel("这个作品还没有奖励规则。在下面新建一条，作品里调", "No rules yet. Add one below and call ") + ' <code>Genesis.reward.request(\'ruleKey\')</code> ' + adminText("就能触发。", "to trigger it.") + '</div>');
      return;
    }
    var rows = rwState.rules.map(function (r) {
      return '<tr>' +
        '<td><code>' + esc(r.ruleKey) + '</code></td>' +
        '<td>' + esc(window.i18n.content('reward', r.title)) + (r.desc ? '<div style="font-size:11px;color:var(--muted)">' + esc(window.i18n.content('reward', r.desc)) + '</div>' : '') + '</td>' +
        '<td>' + esc(window.i18n.content('rewardPool', r.poolName)) + ('<div style="font-size:11px;color:var(--muted)">' + adminText("可用", "Available") + ' ') + (r.availableCodes == null ? '-' : r.availableCodes) + (' ' + adminText("张", " codes") + '</div></td>') +
        '<td>' + r.maxClaims + (' ' + adminText("次", " claims") + '</td>') +
        '<td>' + (r.totalCap == null ? adminText("不限", "Unlimited") : r.totalCap + (' ' + adminText("份", " rewards"))) + '</td>' +
        '<td>' + r.ttlHours + (' ' + adminText("小时", " h") + '</td>') +
        '<td>' + (r.claimedCount || 0) + (' ' + adminText("次已领", " claimed") + '</td>') +
        '<td>' + (r.enabled ? adminText("启用", "Enable") : ('<span style="color:var(--muted)">' + adminLabel("停用", "Disable") + '</span>')) + '</td>' +
        '<td style="white-space:nowrap">' +
          '<button class="btn btn-sm" type="button" data-rw-act="edit" data-rw-key="' + esc(r.ruleKey) + ('">' + adminText("编辑", "Edit") + '</button> ') +
          '<button class="btn btn-sm btn-danger" type="button" data-rw-act="delete" data-rw-key="' + esc(r.ruleKey) + ('">' + adminText("删除", "Delete") + '</button>') +
        '</td>' +
      '</tr>';
    }).join('');
    box.innerHTML = '<div class="table-wrap"><table><thead><tr>' +
      ('<th>ruleKey</th><th>' + adminLabel("奖励名称", "Reward name") + '</th><th>' + adminLabel("奖池", "Pool") + '</th><th>' + adminLabel("每人次数", "Per player") + '</th><th>' + adminLabel("场景总上限", "Scene limit") + '</th><th>' + adminLabel("有效期", "Expiry") + '</th><th>' + adminLabel("领取", "Claims") + '</th><th>' + adminLabel("状态", "Status") + '</th><th>' + adminLabel("操作", "Actions") + '</th>') +
      '</tr></thead><tbody>' + rows + '</tbody></table></div>';
  }

  async function loadRewardRules() {
    try {
      var data = await api(API + '/' + encodeURIComponent(rwState.slug) + '/rewards');
      rwState.rules = data.rules || [];
      rwState.pools = data.pools || [];
      rwState.detectedRuleKeys = data.detectedRuleKeys || [];
      renderRewardRules();
      renderPoolOptions();
      renderKeySelect(rwState.editingKey ? null : '');
    } catch (e) {
      var box = document.getElementById('ga-rw-list');
      if (box) box.textContent = adminText("加载失败：", "Load failed: ") + (e.message || e);
    }
  }

  function openRewards(slug) {
    var scene = findScene(slug);
    ensureRewardModal();
    rwState.slug = slug;
    rwState.sceneName = (scene && scene.name) || slug;
    rwState.rules = [];
    rwState.pools = [];
    var t = document.getElementById('ga-rw-title');
    if (t) t.textContent = ('🎁 ' + adminText("奖励规则", "Reward rules") + ' · ') + (window.i18n?.content?.('scene', rwState.sceneName) || rwState.sceneName) + '（' + slug + '）';
    var box = document.getElementById('ga-rw-list');
    if (box) box.textContent = adminText("加载中…", "Loading…");
    resetRuleForm();
    document.getElementById('ga-reward-modal').style.display = 'flex';
    loadRewardRules();
  }

  function editRule(ruleKey) {
    var rule = null;
    for (var i = 0; i < rwState.rules.length; i++) if (rwState.rules[i].ruleKey === ruleKey) { rule = rwState.rules[i]; break; }
    if (!rule) return;
    rwState.editingKey = ruleKey;
    var set = function (id, v) { var el = document.getElementById(id); if (el) el.value = v; };
    var keyEl = document.getElementById('ga-rw-key');
    if (keyEl) { keyEl.value = rule.ruleKey; keyEl.disabled = true; keyEl.style.display = 'inline-block'; }
    var keySel = document.getElementById('ga-rw-key-select'); if (keySel) keySel.style.display = 'none';
    set('ga-rw-name', rule.title || '');
    set('ga-rw-desc', rule.desc || '');
    set('ga-rw-max', String(rule.maxClaims || 1));
    set('ga-rw-cap', rule.totalCap == null ? '0' : String(rule.totalCap));
    set('ga-rw-ttl', String(rule.ttlHours || 24));
    var en = document.getElementById('ga-rw-enabled'); if (en) en.checked = rule.enabled !== false;
    renderPoolOptions(rule.poolId);
    var ft = document.getElementById('ga-rw-form-title'); if (ft) ft.textContent = ('✏️ ' + adminText("编辑规则：", "Edit rule: ")) + ruleKey;
    var c = document.getElementById('ga-rw-cancel'); if (c) c.style.display = 'inline-block';
    rwMsg('');
  }

  async function saveRule() {
    var val = function (id) { var el = document.getElementById(id); return el ? el.value : ''; };
    var key = val('ga-rw-key').trim().toLowerCase();
    var body = {
      ruleKey: key,
      title: val('ga-rw-name').trim(),
      desc: val('ga-rw-desc').trim(),
      poolId: val('ga-rw-pool'),
      maxClaims: Number(val('ga-rw-max')),
      totalCap: val('ga-rw-cap').trim(),
      ttlHours: Number(val('ga-rw-ttl')),
      enabled: !!(document.getElementById('ga-rw-enabled') || {}).checked
    };
    if (!rwState.editingKey && !/^[a-z0-9][a-z0-9_-]{0,47}$/.test(key)) { rwMsg(adminText("ruleKey 只能用小写字母、数字、下划线、连字符，1-48 位，请从上方下拉选或手动填作品里的名字", "Use 1–48 lowercase letters, digits, underscores or hyphens for ruleKey. Choose a detected key or match the source exactly."), '#f09595'); return; }
    if (!body.title) { rwMsg(adminText("请填写奖励名称", "Enter a reward name."), '#f09595'); return; }
    if (!body.poolId) { rwMsg(adminText("请选择奖池（没有奖池请先去「经济 → 奖励管理」新建）", "Choose a pool or create one in Economy → Rewards."), '#f09595'); return; }
    if (!Number.isInteger(body.maxClaims) || body.maxClaims < 1 || body.maxClaims > 100) { rwMsg(adminText("每人次数必须是 1-100 的整数", "Per-player limit must be an integer from 1 to 100."), '#f09595'); return; }
    if (body.totalCap !== '' && body.totalCap !== '0' && (!Number.isInteger(Number(body.totalCap)) || Number(body.totalCap) < 1 || Number(body.totalCap) > 1000000)) { rwMsg(adminText("场景总上限必须是不超过 1000000 的正整数，或填 0/留空表示不限", "Scene limit must be an integer up to 1,000,000. Use 0 or blank for unlimited."), '#f09595'); return; }
    if (!Number.isInteger(body.ttlHours) || body.ttlHours < 1 || body.ttlHours > 8760) { rwMsg(adminText("有效期必须是 1-8760 小时", "Expiry must be 1–8760 hours."), '#f09595'); return; }

    var btn = document.getElementById('ga-rw-save');
    if (btn) btn.disabled = true;
    rwMsg(adminText("保存中…", "Saving…"));
    try {
      if (rwState.editingKey) {
        var path = API + '/' + encodeURIComponent(rwState.slug) + '/rewards/' + encodeURIComponent(rwState.editingKey);
        await api(path, { method: 'PUT', body: body });
      } else {
        await api(API + '/' + encodeURIComponent(rwState.slug) + '/rewards', { method: 'POST', body: body });
      }
      resetRuleForm();
      rwMsg(adminText("已保存。下一步：点上方「📋 复制给 AI 的提示词」发给 AI，并告诉它奖励放在作品哪个位置", "Saved. Copy the AI prompt and specify a location."), '#5DCAA5');
      await loadRewardRules();
      await load(true);
    } catch (e) {
      rwMsg(adminText("保存失败：", "Save failed: ") + (e.message || e), '#f09595');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function deleteRule(ruleKey) {
    if (!window.confirm(adminText("确定删除奖励规则「", "Delete rule 「") + ruleKey + adminText('」？\n该规则下的待领取记录会一起删除；已领进背包的券不受影响。', "」?\nPending claims will be deleted. Claimed codes remain in inventories."))) return;
    try {
      await api(API + '/' + encodeURIComponent(rwState.slug) + '/rewards/' + encodeURIComponent(ruleKey), { method: 'DELETE' });
      if (rwState.editingKey === ruleKey) resetRuleForm();
      await loadRewardRules();
      await load(true);
    } catch (e) {
      window.alert(adminText("删除失败：", "Deletion failed: ") + (e.message || e));
    }
  }

  // Update fixed labels and cached read-only rows without resetting uploads or reward edits.
  function syncLocale() {
    const el = id => document.getElementById(id);
    if (!el('ga-upload-form')) return;
    el('ga-name').placeholder = adminText('例如 射击场', 'e.g. Shooting range');
    el('ga-slug').placeholder = adminText('例如 shooter', 'e.g. shooter');
    const options = el('ga-auth-mode').options;
    options[0].textContent = adminText('允许游客（默认）', 'Guests allowed (default)');
    options[1].textContent = adminText('必须登录', 'Login required');
    options[2].textContent = adminText('免登录（自动游客）', 'Auto guest');
    if (state.loaded) {
      const previous = el('ga-active-select').value;
      renderSelect();
      el('ga-active-select').value = previous;
      renderList();
    }
    if (rwState.slug && el('ga-rw-title')) {
      const name = window.i18n?.content?.('scene', rwState.sceneName) || rwState.sceneName;
      el('ga-rw-title').textContent = '🎁 ' + adminText('奖励规则', 'Reward rules') + ' · ' + name + ' (' + rwState.slug + ')';
      el('ga-rw-name').placeholder = adminText('例如 通关奖励', 'e.g. Level reward');
      el('ga-rw-desc').placeholder = adminText('例如 冷信号第 1 关通关', 'e.g. Complete level 1');
      el('ga-rw-key').placeholder = adminText('或手动填，例如 clear-level-1', 'Or enter clear-level-1');
      el('ga-rw-cap').placeholder = adminText('不限', 'Unlimited');
      renderRewardRules();
      renderPoolOptions(el('ga-rw-pool').value);
    }
  }
  window.addEventListener('genesis:locale', syncLocale);
  window.i18n?.contentReady?.then(syncLocale);
  window.GameAccess = { load: function () { load(true); } };

  function boot() {
    try { buildPage(); } catch (e) { console.error('[AI 作品接入] 初始化失败:', e); }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();

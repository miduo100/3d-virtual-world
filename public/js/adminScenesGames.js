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
      if (!ok) throw new Error('execCommand 失败');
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
        msg.textContent = '已复制（' + text.length + ' 字）—— 粘贴给 AI 即可';
        msg.style.color = '#5DCAA5';
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text, done); });
      } else {
        fallbackCopy(text, done);
      }
    }).catch(function (e) {
      if (!msg) return;
      msg.textContent = '读取失败：' + (e.message || e) + '（可点「查看全文」手动复制）';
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
        if (btn) btn.textContent = '收起全文';
      }).catch(function (e) {
        var msg = document.getElementById('ga-prompt-msg');
        if (msg) { msg.textContent = '读取失败：' + (e.message || e); msg.style.color = '#f09595'; }
      });
    } else {
      pre.style.display = 'none';
      if (btn) btn.textContent = '查看全文';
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
          '<div class="card-title">🏠 当前首页</div>' +
          '<div style="font-size:12px;color:var(--muted)">访问首页 / 时运行哪个：创世主世界，或某个已上传的 <b>AI 作品</b>（同一时间只运行一个；任何作品也都能挂到创世门上）</div>' +
        '</div>' +
        '<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">' +
          '<select id="ga-active-select" style="min-width:240px;height:34px"></select>' +
          '<button class="btn btn-sm btn-blue" id="ga-active-apply" type="button">设为首页</button>' +
          '<span id="ga-active-msg" style="font-size:12px;color:var(--muted)"></span>' +
        '</div>' +
      '</div>' +

      '<div class="card" style="margin-bottom:16px">' +
        '<div class="card-header">' +
          '<div class="card-title">📦 接入 AI 作品（zip 压缩包）</div>' +
          '<div style="font-size:12px;color:var(--muted)">不用选类型：传完后既能设为首页，也能挂到创世门上。解压到 public/scenes/&lt;slug&gt;/，自动找 index.html 并插入 SDK 一行</div>' +
        '</div>' +

        '<div id="ga-spec" style="font-size:12px;line-height:1.9;color:var(--muted);background:rgba(255,255,255,.03);border:1px solid var(--border);border-radius:8px;padding:10px 12px;margin-bottom:12px">' +
          '<div style="color:#e8e6e0;font-weight:500;margin-bottom:2px">上传规范（传之前先看）</div>' +
          '✅ <b>必须是「能直接玩的静态成品」</b>：解压后双击 <code>index.html</code> 就能玩（例如 <code>npm run build</code> 产出的 <code>dist</code> 目录，或单个自包含的 index.html）。<br>' +
          '❌ <b>要先构建的源码项目别直接传</b>：带 src/、package.json，需要 <code>npm install</code> / <code>npm run build</code> 才出页面的（React / Vue / Vite 这类）——先构建出 dist 再打包；<b>纯静态源码</b>（直接带 index.html + js 的）可以直接传。<br>' +
          '📁 zip 的<b>根目录或第一层文件夹</b>里有 <code>index.html</code> 即可（外面多套一层 GitHub 那种 <code>-main/</code> 文件夹会自动剥掉）；可以带 js/css/assets 子目录，资源用<b>相对路径</b>、别用 <code>/</code> 开头；用 CDN 外链要确认对方能访问。<br>' +
          '📄 <b>genesis.scene.json 可选</b>：放包根可声明场景权限/角色/同场等配置；不放也能跑（走默认）。<br>' +
          '📦 限制：单个 zip ≤ 200MB、解压后 ≤ 500MB、文件 ≤ 5000 个；<code>node_modules</code>、<code>.git</code> 别打进包里（白占文件数和体积）。<br>' +
          '🧩 不用自己引 SDK：上传时系统会自动在 <code>&lt;head&gt;</code> 里插入一行 <code>/sdk/genesis-sdk.js</code>。<br>' +
          '🔒 只收静态文件（.php/.exe/.sh 等会被拒），作品放进沙箱 iframe 运行、拿不到登录态；传错了（像源码入口 / 带 package.json / 资源是 <code>/</code> 绝对路径）上传后会有<b>黄色提醒</b>，照提示重打即可。<br>' +
          '<div style="margin-top:8px;padding-top:8px;border-top:1px dashed var(--border)">' +
            '📋 <b>不会打包？把下面这段提示词整段发给 AI</b>，它会按标准做完并交回一个能上传的 zip：' +
            '<div style="font-size:11px;color:var(--muted);margin-top:4px">「📋 复制打包提示词」＝ 从零让 AI 做一个新作品　｜　「📋 复制给 AI 的提示词」＝ 给已上传作品加 / 改奖励（在作品行的「🎁 奖励」里）</div>' +
            '<div style="display:flex;gap:8px;margin-top:8px;align-items:center;flex-wrap:wrap">' +
              '<button class="btn btn-sm btn-secondary" id="ga-copy-prompt" type="button">📋 复制打包提示词</button>' +
              '<button class="btn btn-sm btn-secondary" id="ga-toggle-prompt" type="button">查看全文</button>' +
              '<span id="ga-prompt-msg" style="font-size:12px;color:var(--muted)"></span>' +
            '</div>' +
            '<pre id="ga-prompt-full" style="display:none;margin-top:8px;max-height:340px;overflow:auto;padding:10px;background:rgba(0,0,0,.3);border-radius:6px;font-family:var(--font-mono,monospace);font-size:11px;line-height:1.6;color:#cfd6e4;white-space:pre-wrap"></pre>' +
          '</div>' +
        '</div>' +

        '<form id="ga-upload-form">' +
          '<div class="ga-field"><label>slug（小写字母/数字/连字符）</label><input id="ga-slug" type="text" required pattern="[a-z0-9][a-z0-9-]{0,30}" placeholder="例如 shooter"></div>' +
          '<div class="ga-field"><label>作品名称</label><input id="ga-name" type="text" placeholder="例如 射击场"></div>' +
          '<div class="ga-field"><label>登录策略</label>' +
            '<select id="ga-auth-mode">' +
              '<option value="guestAllowed">允许游客（默认）</option>' +
              '<option value="required">必须登录</option>' +
              '<option value="none">免登录（自动游客）</option>' +
            '</select>' +
          '</div>' +
          '<div class="ga-field"><label>压缩包（.zip，最大 200MB）</label><input id="ga-file" type="file" accept=".zip" required></div>' +
          '<div class="ga-field"><label>&nbsp;</label>' +
            '<label style="display:inline-block;margin-right:10px"><input id="ga-overwrite" type="checkbox">同名覆盖</label>' +
            '<button class="btn btn-sm btn-blue" id="ga-upload-btn" type="submit">上传并解压</button>' +
          '</div>' +
          '<div id="ga-upload-msg" style="font-size:12px;min-height:18px;margin-top:4px;color:var(--muted)"></div>' +
        '</form>' +
      '</div>' +

      // —— 场景管理台（仅 AI 场景 kind 显示）——
      '<div class="card" id="ga-ops-card" style="display:none;margin-bottom:16px">' +
        '<div class="card-header">' +
          '<div class="card-title">🔍 场景管理台</div>' +
          '<div style="font-size:12px;color:var(--muted)">场景看得见、管得住。运行时是<b>实时</b>内存值（重启后重置）；历史流水与指标看「数据」页签。</div>' +
        '</div>' +
        '<div class="ga-seg" style="margin-bottom:12px">' +
          '<button type="button" class="ga-seg-btn on" id="ga-ops-runtime">🚪 运行时</button>' +
          '<button type="button" class="ga-seg-btn" id="ga-ops-data">📈 数据</button>' +
          '<button type="button" class="ga-seg-btn" id="ga-ops-portals">🔗 门绑定</button>' +
        '</div>' +
        '<div id="ga-ops-body" style="font-size:13px">加载中…</div>' +
      '</div>' +

      // —— 场景详情抽屉 ——
      '<div id="ga-detail-mask" style="display:none;position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:3000"></div>' +
      '<div id="ga-detail" style="display:none;position:fixed;right:0;top:0;bottom:0;width:min(680px,94vw);background:var(--bg,#0f1420);border-left:1px solid var(--border);z-index:3001;overflow:auto;padding:20px 22px;box-sizing:border-box">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;position:sticky;top:0;background:var(--bg,#0f1420);padding-bottom:8px">' +
          '<b id="ga-detail-title" style="font-size:16px">场景详情</b>' +
          '<button class="btn btn-sm btn-secondary" id="ga-detail-close" type="button">✕ 关闭</button>' +
        '</div>' +
        '<div id="ga-detail-body" style="font-size:13px"></div>' +
      '</div>' +

        '<div class="card">' +
        '<div class="card-header">' +
          '<div class="card-title">🕹️ 已接入的 AI 作品</div>' +
          '<button class="btn btn-sm btn-secondary" id="ga-refresh" type="button">🔄 刷新</button>' +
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
      if (box) box.textContent = '加载失败：' + (e.message || e);
    }
  }

  function renderSelect() {
    var sel = document.getElementById('ga-active-select');
    if (!sel) return;
    var html = '<option value="genesis">创世主世界（原始 3D 世界）</option>';
    state.scenes.forEach(function (s) {
      // 2026-12-21：任何作品都能当首页（不再按 kind 过滤）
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
      box.textContent = '还没有接入 AI 作品。把 AI 生成的 3D 场景或互动作品打成 zip 上传——接入后既能设为首页，也能挂到创世门上。';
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
        '<td style="font-size:12px">' + (s.rewardsCount ? '<span style="color:#5DCAA5">已配 ' + s.rewardsCount + ' 条</span>' : '<span style="color:var(--muted)">未配置</span>') + '</td>' +
        '<td style="font-size:12px;color:var(--muted)">' + (meta.files || 0) + ' 文件 / ' + fmtBytes(meta.bytes || 0) +
          '<br>存档 ' + (s.savesCount || 0) + ' · 榜单 ' + (s.scoresCount || 0) + ' · 共享 ' + (s.sharedCount || 0) + '</td>' +
        '<td style="font-size:12px;color:var(--muted)">' + fmtTime(s.createdAt) + '</td>' +
        '<td style="white-space:nowrap">' +
          '<button class="btn btn-sm btn-secondary" data-act="open" data-slug="' + esc(s.slug) + '">打开</button> ' +
          '<button class="btn btn-sm btn-secondary" data-act="detail" data-slug="' + esc(s.slug) + '">详情</button> ' +
          '<button class="btn btn-sm btn-secondary" data-act="rewards" data-slug="' + esc(s.slug) + '">🎁 奖励</button> ' +
          (isActive ? '' : '<button class="btn btn-sm btn-blue" data-act="active" data-slug="' + esc(s.slug) + '">设为首页</button> ') +
          '<button class="btn btn-sm btn-secondary" data-act="toggle" data-slug="' + esc(s.slug) + '">' + (s.enabled ? '停用' : '启用') + '</button> ' +
          '<button class="btn btn-sm btn-danger" data-act="delete" data-slug="' + esc(s.slug) + '">删除</button>' +
        '</td>' +
      '</tr>';
    }).join('');
    box.innerHTML = '<div class="table-wrap"><table><thead><tr>' +
      '<th>作品</th><th>登录策略</th><th>状态</th><th>奖励</th><th>数据</th><th>上传时间</th><th>操作</th>' +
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
        msg.textContent = state.active === 'genesis' ? '已切换：首页 = 创世主世界' : ('已切换：首页 = 作品「' + ((findScene(state.active) || {}).name || state.active) + '」');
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
    fd.append('kind', 'scene'); // 2026-12-21：kind 不再让用户选；固定 scene（后端仍兼容 game 老数据，不影响任何功能）
    fd.append('overwrite', document.getElementById('ga-overwrite').checked ? '1' : '0');
    if (btn) btn.disabled = true;
    if (msg) { msg.textContent = '上传并解压中，请稍候…'; msg.style.color = 'var(--muted)'; }
    try {
      var r = await api(API, { method: 'POST', body: fd });
      if (msg) {
        var _warn = (r.warnings && r.warnings.length) ? '\n⚠️ ' + r.warnings.join('；') : '';
        msg.textContent = '上传成功：' + r.scene.name + '（' + r.scene.slug + '，' + (r.files || 0) + ' 个文件，' +
          (r.sdkInjected ? '已自动插入 SDK' : 'SDK 已存在') + '）入口：/play/' + r.scene.slug + _warn +
          '\n💡 想让作品发奖：点下方「已接入的 AI 作品」→ 该作品的「🎁 奖励」绑定奖池规则，玩家在外壳页点「领取」后入包。';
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
        alert('操作失败：' + (e.message || e));
        btn.disabled = false;
      }
      return;
    }
    if (act === 'delete') {
      var ok = window.confirm('确定删除作品「' + scene.name + '」？\n会同时删除它的文件目录与云端数据（存档/榜单/共享数据），不可恢复。');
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
    body.textContent = '加载中…';
    try {
      if (tab === 'runtime') await renderRuntime(body);
      else if (tab === 'data') await renderData(body);
      else if (tab === 'portals') await renderPortals(body);
    } catch (e) {
      body.textContent = '加载失败：' + (e.message || e);
    }
  }

  async function renderRuntime(body) {
    var r = await api(API + '/runtime');
    var rooms = r.rooms || [];
    if (!rooms.length) {
      body.innerHTML = '<div style="color:var(--muted)">现在没有人在场景里（实时值，进程重启后重置）。</div>';
      return;
    }
    var rows = rooms.map(function (rm) {
      var members = (rm.members || []).map(function (m) {
        return esc(m.name) + (m.isGuest ? '（游客）' : '');
      }).join('、') || '—';
      return '<tr><td><b>' + esc(rm.slug) + '</b></td><td>' + esc(rm.roomId) + '</td><td>' + rm.count + '</td><td style="font-size:12px">' + members + '</td></tr>';
    }).join('');
    body.innerHTML = '<div class="table-wrap"><table><thead><tr><th>场景</th><th>房间</th><th>在线</th><th>成员</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '<div style="font-size:11px;color:var(--muted);margin-top:6px">⚠️ 实时内存值：进程重启后清空；历史进出看「数据」页签。</div>';
  }

  async function renderData(body) {
    var arr = (await api(API + '/arrivals?limit=50')).arrivals || [];
    var mt = (await api(API + '/metrics?days=14')).metrics || [];
    var html = '';
    if (mt.length) {
      var mrows = mt.map(function (m) {
        return '<tr><td><b>' + esc(m.slug) + '</b></td><td>' + esc(String(m.day).slice(0, 10)) + '</td><td>' + m.entries + '</td><td>' + m.unique_users + '</td><td>' + m.multiplayer_sessions + '</td><td>' + m.returns + '</td></tr>';
      }).join('');
      html += '<div style="font-weight:600;margin-bottom:6px">📈 指标趋势（近 14 天）</div>' +
        '<div class="table-wrap"><table><thead><tr><th>场景</th><th>日期</th><th>进门</th><th>独立用户</th><th>同场(≥2)</th><th>回流</th></tr></thead><tbody>' + mrows + '</tbody></table></div>' +
        '<div style="font-size:11px;color:var(--muted);margin:6px 0 12px">回流=退出场景后回到主世界的次数（本轮埋点尚在完善，可能为 0）。</div>';
    } else {
      html += '<div style="color:var(--muted);margin-bottom:12px">还没有指标数据（等有人进过场景）。</div>';
    }
    if (arr.length) {
      var arows = arr.slice(0, 20).map(function (a) {
        return '<tr><td><b>' + esc(a.slug) + '</b></td><td style="font-size:12px;color:var(--muted)">' + esc(String(a.user_id || '游客').slice(0, 12)) + '</td><td>' + fmtTime(a.entered_at) + '</td><td>' + fmtTime(a.left_at) + '</td><td>' + a.peak_players + '</td></tr>';
      }).join('');
      html += '<div style="font-weight:600;margin-bottom:6px">🚪 进出流水（最近 20 条）</div>' +
        '<div class="table-wrap"><table><thead><tr><th>场景</th><th>用户</th><th>进入</th><th>离开</th><th>峰值</th></tr></thead><tbody>' + arows + '</tbody></table></div>';
    }
    body.innerHTML = html || '<div style="color:var(--muted)">暂无数据。</div>';
  }

  async function renderPortals(body) {
    var scenes = state.scenes.slice(); // 2026-12-21：任何作品都能绑门，不再按 kind 过滤
    var rows = scenes.map(function (s) {
      return '<tr><td><b>' + esc(s.name) + '</b><div style="font-size:11px;color:var(--muted)">' + esc(s.slug) + '</div></td><td>' + (s.boundPortals || 0) + ' 扇</td></tr>';
    }).join('');
    var html = '<div style="font-weight:600;margin-bottom:6px">每个场景绑了几扇创世门</div>';
    html += scenes.length
      ? '<div class="table-wrap"><table><thead><tr><th>场景</th><th>绑定门数</th></tr></thead><tbody>' + rows + '</tbody></table></div>'
      : '<div style="color:var(--muted)">还没有 AI 场景。</div>';
    html += '<div style="font-size:11px;color:var(--muted);margin-top:8px">绑门在「联邦与传送 → 传送门」里做：新建/编辑门时类型选「AI 场景（页内进入）」，然后选任意已上传作品。</div>';
    body.innerHTML = html;
  }

  // ==================== 场景详情抽屉 ====================

  function humanSummary(s) {
    var m = s.manifest || {};
    var parts = [s.name];
    if (m.aiGenerated) parts.push('AI 生成');
    parts.push(authModeLabel(s.authMode));
    if (m.network && m.network.mode === 'sdk-realtime') parts.push('支持多人');
    var pointer = (m.input && m.input.pointer) || '';
    parts.push(pointer === 'desktop-only' ? '仅桌面' : (pointer === 'touch' ? '仅触摸' : '桌面/手机均可'));
    if (m.character && m.character.mode) parts.push('角色:' + m.character.mode);
    return parts.join(' · ');
  }

  function openDetail(slug) {
    var mask = document.getElementById('ga-detail-mask');
    var box = document.getElementById('ga-detail');
    var body = document.getElementById('ga-detail-body');
    document.getElementById('ga-detail-title').textContent = '场景详情 · ' + slug;
    if (body) body.textContent = '加载中…';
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

      var cred = (m.credits || []).map(function (c) { return esc(c.name + (c.licence ? '（' + c.licence + '）' : '')); }).join('、') || '未声明';
      var healthHtml = health.length
        ? health.slice(0, 5).map(function (h) {
            var chk = (h.checks || []).map(function (c) { return (c.pass ? '✅' : '❌') + c.name; }).join(' ');
            return '<div style="padding:4px 0;border-bottom:1px dashed var(--border)">' +
              (h.hard_pass ? '✅ 通过' : '❌ 未过') + ' · ' + fmtTime(h.created_at) + '<div style="font-size:11px;color:var(--muted)">' + esc(chk) + '</div></div>';
          }).join('')
        : '<div style="color:var(--muted)">还没有体检记录。</div>';
      var fileHtml = files.length
        ? files.slice(0, 200).map(function (f) { return '<div style="font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + esc(f.name) + ' (' + fmtBytes(f.bytes) + ')</div>'; }).join('')
        : '<div style="color:var(--muted)">无文件</div>';
      var portalHtml = portals.length
        ? portals.map(function (p) { return '<span style="margin-right:8px">🚪 ' + esc(p.name) + (p.is_active ? '' : '（停用）') + '</span>'; }).join('')
        : '<span style="color:var(--muted)">未绑门</span>';

      body.innerHTML =
        '<div style="background:rgba(255,255,255,.04);border:1px solid var(--border);border-radius:8px;padding:10px 12px;margin-bottom:12px;line-height:1.8">' +
          '<b>📝 人话摘要</b><br>' + esc(humanSummary(s)) +
          '<div style="font-size:12px;color:var(--muted)">素材署名：' + cred + ' · 许可：' + esc(m.licence || '未声明') + ' · 体积：' + fmtBytes((s.meta && s.meta.bytes) || 0) + '</div>' +
          '<div style="font-size:12px;color:var(--muted)">链路：' + portalHtml + ' → 现在 ' + (s.onlinePlayers || 0) + ' 人在里面 → 退出回主世界原位</div>' +
        '</div>' +

        '<div style="font-weight:600;margin-bottom:6px">🩺 体检（<button class="btn btn-sm btn-blue" id="ga-run-health" type="button">跑一次体检</button>）</div>' +
        '<div id="ga-health-list" style="margin-bottom:12px">' + healthHtml + '</div>' +

        '<div style="font-weight:600;margin-bottom:6px">⚙️ 运营状态</div>' +
        '<div style="margin-bottom:12px">' +
          '<select id="ga-status" style="height:32px;margin-right:8px">' +
            '<option value="draft"' + (s.status === 'draft' ? ' selected' : '') + '>draft 未上架</option>' +
            '<option value="published"' + (s.status === 'published' ? ' selected' : '') + '>published 已上架</option>' +
            '<option value="offline"' + (s.status === 'offline' ? ' selected' : '') + '>offline 已下架</option>' +
          '</select>' +
          '<button class="btn btn-sm btn-secondary" id="ga-save-status" type="button">保存状态</button>' +
          '<span id="ga-status-msg" style="font-size:12px;color:var(--muted);margin-left:8px"></span>' +
        '</div>' +

        '<div style="font-weight:600;margin-bottom:6px">🧩 manifest（只读，' + (m ? Object.keys(m).length + ' 字段' : '无') + '）</div>' +
        '<pre style="max-height:240px;overflow:auto;padding:10px;background:rgba(0,0,0,.3);border-radius:6px;font-family:var(--font-mono,monospace);font-size:11px;line-height:1.6;color:#cfd6e4;margin-bottom:12px">' + esc(JSON.stringify(m, null, 2)) + '</pre>' +

        '<div style="font-weight:600;margin-bottom:6px">📁 文件清单（' + files.length + ' 个）</div>' +
        '<div style="max-height:200px;overflow:auto;margin-bottom:4px">' + fileHtml + '</div>';

      document.getElementById('ga-run-health').addEventListener('click', function () { runHealth(slug); });
      document.getElementById('ga-save-status').addEventListener('click', function () { setStatus(slug); });
    } catch (e) {
      body.textContent = '加载详情失败：' + (e.message || e);
    }
  }

  async function runHealth(slug) {
    var box = document.getElementById('ga-health-list');
    if (box) box.textContent = '体检中（无头浏览器启动，约几秒）…';
    try {
      await api(API + '/' + encodeURIComponent(slug) + '/health', { method: 'POST' });
      if (box) box.textContent = '体检已启动，几秒后自动刷新…';
      setTimeout(function () { renderDetail(slug); }, 5000);
    } catch (e) {
      if (box) box.textContent = '体检启动失败：' + (e.message || e);
    }
  }

  async function setStatus(slug) {
    var sel = document.getElementById('ga-status');
    var msg = document.getElementById('ga-status-msg');
    try {
      await api(API + '/' + encodeURIComponent(slug), { method: 'PUT', body: { status: sel.value } });
      if (msg) { msg.textContent = '已保存'; msg.style.color = '#5DCAA5'; }
      await load(true);
    } catch (e) {
      if (msg) { msg.textContent = '失败：' + (e.message || e); msg.style.color = '#f09595'; }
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
          '<div style="font-size:15px;font-weight:600" id="ga-rw-title">🎁 奖励规则</div>' +
          '<button type="button" class="btn btn-sm" id="ga-rw-close">✕ 关闭</button>' +
        '</div>' +
        '<div style="font-size:12px;line-height:1.9;color:var(--muted);background:rgba(255,255,255,.03);border:1px solid var(--border,#2a3448);border-radius:8px;padding:10px 12px;margin-bottom:12px">' +
          '<b style="color:#e8e6e0">🎯 给作品加地面奖励 · 按 4 步操作</b><br>' +
          '① <b>建规则</b>：下方 ruleKey 直接从下拉选（已自动读出作品里的调用名，不必手填对齐）、填奖励名称、选奖池、每人次数、场景总上限（0=不限，填 N 则全场景最多发 N 份）→ 点「保存规则」。（还没有奖池，先去「经济 → 奖励管理」建池导码）<br>' +
          '② <b>复制提示词发 AI</b>：点「📋 复制给 AI 的提示词」，整段粘给写/改这个作品的 AI，再补一句位置，例如「奖励放在喷泉右边那棵大树下，走近点击领取」。<br>' +
          '③ <b>AI 改源码并打包</b>：AI 会查作品源码里那棵树的坐标，摆好发光宝箱、写好走近点击领取，并按平台规范重新打包成 zip（index.html 在根目录、资源用相对路径、不要传源码包）。下载来的现成作品本地有源码，AI 直接改即可。<br>' +
          '④ <b>同名覆盖上传、验收</b>：回到本页上传这个 zip、勾「同名覆盖」→ 进作品走到奖励点，点宝箱 → 外壳页点「领取」→ 券进背包即成功。每人独立，A 领过 B 还能领。<br>' +
          '<span style="color:#9fe1cb">发奖原理：</span>两段式——玩家走近宝箱按 E / 点「领取」是「申请」，再按一次 E / 点「领取」（或点外壳页顶部「领取」）才入包；无鼠标、PointerLock、手机都能完成；玩家不确认不会入包。游客不能领，每人限 N 次，待领取超过 X 小时作废。' +
        '</div>' +
        '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:-4px 0 12px">' +
          '<button class="btn btn-sm btn-blue" id="ga-rw-copy-prompt" type="button">📋 复制给 AI 的提示词</button>' +
          '<span id="ga-rw-prompt-hint" style="font-size:12px;color:var(--muted)">作品里还没接地面奖励点？复制这段提示词发给写作品的 AI，并告诉它奖励放在作品哪个位置</span>' +
        '</div>' +
        '<div id="ga-rw-list" style="font-size:13px;margin-bottom:14px">加载中…</div>' +
        '<div style="border-top:1px solid var(--border,#2a3448);padding-top:12px">' +
          '<div style="font-size:13px;font-weight:600;margin-bottom:8px" id="ga-rw-form-title">➕ 新建规则</div>' +
          '<div class="ga-field"><label>ruleKey（作品里调用的名字，直接选）</label>' +
            '<div id="ga-rw-key-wrap" style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">' +
              '<select id="ga-rw-key-select" style="min-width:180px"></select>' +
              '<input id="ga-rw-key" type="text" placeholder="或手动填，例如 clear-level-1" style="display:none">' +
            '</div>' +
            '<div id="ga-rw-key-hint" style="font-size:11px;color:var(--muted);margin-top:3px"></div>' +
          '</div>' +
          '<div class="ga-field"><label>奖励名称（外壳页显示）</label><input id="ga-rw-name" type="text" placeholder="例如 通关奖励"></div>' +
          '<div class="ga-field"><label>说明（可选）</label><input id="ga-rw-desc" type="text" placeholder="例如 冷信号第 1 关通关"></div>' +
          '<div class="ga-field"><label>奖池</label><select id="ga-rw-pool"></select></div>' +
          '<div class="ga-field"><label>每人次数</label><input id="ga-rw-max" type="number" min="1" max="100" value="1" style="min-width:80px;width:90px"></div>' +
          '<div class="ga-field"><label>场景总上限（0/空=不限）</label><input id="ga-rw-cap" type="number" min="0" max="1000000" value="0" placeholder="不限" title="整个场景总共最多发多少份，领满即止；0 或留空表示不限" style="min-width:90px;width:100px"></div>' +
          '<div class="ga-field"><label>待领取有效期（小时）</label><input id="ga-rw-ttl" type="number" min="1" max="8760" value="24" style="min-width:80px;width:90px"></div>' +
          '<div class="ga-field"><label>&nbsp;</label>' +
            '<label style="display:inline-block;margin-right:10px"><input id="ga-rw-enabled" type="checkbox" checked>启用</label>' +
            '<button class="btn btn-sm btn-blue" id="ga-rw-save" type="button">保存规则</button> ' +
            '<button class="btn btn-sm" id="ga-rw-cancel" type="button" style="display:none">取消编辑</button>' +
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
    lines.push('我在「创世 Genesis」平台接入了一个 AI 作品（下载的现成作品源码在你本地，或已上传的作品；已引入 /sdk/genesis-sdk.js，window.Genesis 可用）。');
    lines.push('请给这个作品加「地面奖励点」：在地上某个位置放一个可领取的奖励，玩家走近点击后向平台申请奖励。');
    lines.push('');
    lines.push('平台发奖规则（管理员已在后台配好，你只需要传 ruleKey，不要自己写奖池/券码/数量/用户）：');
    if (rwState.rules.length) {
      rwState.rules.forEach(function (r) {
        lines.push('- ruleKey: ' + r.ruleKey + ' —— ' + (r.title || '') + (r.desc ? '（' + r.desc + '）' : '') + '；每人限领 ' + r.maxClaims + ' 次');
      });
    } else {
      lines.push('- （当前作品还没有配置奖励规则：请先在后台「🎁 奖励」里新建规则，再把规则名填到下面代码的 ruleKey 处）');
      lines.push('- ruleKey: <填后台配的 ruleKey>');
    }
    lines.push('');
    lines.push('【位置】如果我还指定了奖励放在作品里的哪个位置（例如「喷泉右边那棵大树下」「桥头石碑旁」），就按我说的放；如果没指定，请先问我「这个奖励要放在作品哪个位置」，等我用大白话描述后再动手，不要自己假设位置。');
    lines.push('坐标不用问我：请查本作品源码里对应物体的坐标自行确定，并把所有奖励点集中写成常量，例如：');
    lines.push('  const REWARD_POINTS = { \'' + firstKey + '\': { x: 0, y: 0, z: 0, radius: 2.5 } };');
    lines.push('这样以后一句话就能挪位置，不用满项目找坐标。');
    lines.push('');
    lines.push('接入方式（推荐直接用平台通用脚本，只查坐标、不用自己写发光标记和距离判定；别自己写登录/存档/联机/WebSocket/直接 fetch /api/...）：');
    lines.push('1. 确认 <head> 里已有 <script src="/sdk/genesis-sdk.js"></script>（没有就加上，必须早于其它脚本），紧跟其后加一行 <script src="/sdk/genesis-pickup.js"></script>。');
    lines.push('2. 作品初始化、拿到 THREE / scene / camera / 玩家位置后调一次：');
    lines.push('   await Genesis.ready;');
    lines.push('   GenesisPickup.start({ THREE, scene, getPlayerPos: () => camera.position, points: REWARD_POINTS });');
    lines.push('   （第三人称作品把 getPlayerPos 换成角色位置；通用脚本已负责发光宝箱 + 走近 radius 内显示提示 + 两段式按键/点击领取：第一次按 E/点「领取」调 Genesis.reward.request 申请，第二次按 E/点「领取」调 Genesis.reward.claim 确认入包，无鼠标/PointerLock/手机都能完成 + ALREADY_CLAIMED 隐藏标记 + 游客提示登录 + 启动时读 Genesis.context.claimedRewardKeys 隐藏已领宝箱。）');
    lines.push('3. 只传 ruleKey 字符串，不要传奖池、数量、券码、用户 ID；不要在作品里画「确认领取 / 入包」UI，平台外壳页会自动弹出「🎁 xxx 待领取 [领取] [稍后]」，玩家点「领取」后券才进背包。');
    lines.push('4. 若作品结构特殊不便引通用脚本，也可自己实现：在 REWARD_POINTS 坐标放发光标记，走近 radius 内点击/按 E 调一次 Genesis.reward.request(\'' + firstKey + '\')，并自行处理 ALREADY_CLAIMED 隐藏标记、游客 403 提示登录；不要在页面加载时或 setInterval 里刷调用，Genesis.standalone === true 时不调用。');
    lines.push('');
    lines.push('改完按平台规范重新打包成 zip：index.html 在根目录（或第一层文件夹）、资源全用相对路径（不要以 / 开头、不要指外链 CDN）、不要打进 node_modules/.git/src/package.json、不要传需要 npm run build 的源码包。打包后自己解压双击 index.html 确认能跑，再把 zip 交回给我上传。');
    lines.push('');
    lines.push('最后告诉我：改了哪个文件、哪一行、宝箱放在哪个坐标、触发条件是什么。');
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
      if (btn) { btn.textContent = '✅ 已复制，去粘给写作品的 AI'; setTimeout(function () { btn.textContent = '📋 复制给 AI 的提示词'; }, 2500); }
      if (hint) { hint.textContent = '已复制（' + text.length + ' 字）—— 粘到写这个作品的 AI 对话框里，再补一句奖励放在作品的哪个位置'; hint.style.color = '#5DCAA5'; }
    }).catch(function () {
      if (hint) { hint.textContent = '复制失败：请手动复制（浏览器不允许写剪贴板）'; hint.style.color = '#f09595'; }
      window.prompt('复制下面的提示词发给 AI：', text);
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
      html += '<option value="">— 选作品里检测到的 ruleKey —</option>';
      keys.forEach(function (k) {
        html += '<option value="' + esc(k) + '">' + esc(k) + (usedKeys.indexOf(k) >= 0 ? '（已配置）' : '') + '</option>';
      });
      html += '<option value="__manual__">✏️ 手动输入其它</option>';
    } else {
      html += '<option value="__manual__">（作品里没检测到，请手动填）</option>';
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
        ? '已从作品源码自动读出 ' + keys.length + ' 个调用名，选中即自动填入，无需手填对齐。'
        : '作品源码里没检测到奖励调用名；如需手填，请务必与作品代码里的 ruleKey 一字不差。';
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
    var ft = document.getElementById('ga-rw-form-title'); if (ft) ft.textContent = '➕ 新建规则';
    var c = document.getElementById('ga-rw-cancel'); if (c) c.style.display = 'none';
    rwMsg('');
  }

  function renderPoolOptions(selectedId) {
    var sel = document.getElementById('ga-rw-pool');
    if (!sel) return;
    var html = '';
    (rwState.pools || []).forEach(function (p) {
      html += '<option value="' + esc(p.id) + '"' + (selectedId && String(selectedId) === String(p.id) ? ' selected' : '') + '>' +
        esc(p.poolName) + '（可用 ' + (p.availableCodes || 0) + ' / 共 ' + (p.totalCodes || 0) + ' 张）</option>';
    });
    if (!html) html = '<option value="">（还没有奖励池，请先到「经济 → 奖励管理」建池导码）</option>';
    sel.innerHTML = html;
  }

  function renderRewardRules() {
    var box = document.getElementById('ga-rw-list');
    if (!box) return;
    if (!rwState.rules.length) {
      box.innerHTML = '<div style="color:var(--muted);padding:6px 0">这个作品还没有奖励规则。在下面新建一条，作品里调 <code>Genesis.reward.request(\'ruleKey\')</code> 就能触发。</div>';
      return;
    }
    var rows = rwState.rules.map(function (r) {
      return '<tr>' +
        '<td><code>' + esc(r.ruleKey) + '</code></td>' +
        '<td>' + esc(r.title) + (r.desc ? '<div style="font-size:11px;color:var(--muted)">' + esc(r.desc) + '</div>' : '') + '</td>' +
        '<td>' + esc(r.poolName) + '<div style="font-size:11px;color:var(--muted)">可用 ' + (r.availableCodes == null ? '-' : r.availableCodes) + ' 张</div></td>' +
        '<td>' + r.maxClaims + ' 次</td>' +
        '<td>' + (r.totalCap == null ? '不限' : r.totalCap + ' 份') + '</td>' +
        '<td>' + r.ttlHours + ' 小时</td>' +
        '<td>' + (r.claimedCount || 0) + ' 次已领</td>' +
        '<td>' + (r.enabled ? '启用' : '<span style="color:var(--muted)">停用</span>') + '</td>' +
        '<td style="white-space:nowrap">' +
          '<button class="btn btn-sm" type="button" data-rw-act="edit" data-rw-key="' + esc(r.ruleKey) + '">编辑</button> ' +
          '<button class="btn btn-sm btn-danger" type="button" data-rw-act="delete" data-rw-key="' + esc(r.ruleKey) + '">删除</button>' +
        '</td>' +
      '</tr>';
    }).join('');
    box.innerHTML = '<div class="table-wrap"><table><thead><tr>' +
      '<th>ruleKey</th><th>奖励名称</th><th>奖池</th><th>每人次数</th><th>场景总上限</th><th>有效期</th><th>领取</th><th>状态</th><th>操作</th>' +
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
      if (box) box.textContent = '加载失败：' + (e.message || e);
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
    if (t) t.textContent = '🎁 奖励规则 · ' + rwState.sceneName + '（' + slug + '）';
    var box = document.getElementById('ga-rw-list');
    if (box) box.textContent = '加载中…';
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
    var ft = document.getElementById('ga-rw-form-title'); if (ft) ft.textContent = '✏️ 编辑规则：' + ruleKey;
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
    if (!rwState.editingKey && !/^[a-z0-9][a-z0-9_-]{0,47}$/.test(key)) { rwMsg('ruleKey 只能用小写字母、数字、下划线、连字符，1-48 位，请从上方下拉选或手动填作品里的名字', '#f09595'); return; }
    if (!body.title) { rwMsg('请填写奖励名称', '#f09595'); return; }
    if (!body.poolId) { rwMsg('请选择奖池（没有奖池请先去「经济 → 奖励管理」新建）', '#f09595'); return; }
    if (!Number.isInteger(body.maxClaims) || body.maxClaims < 1 || body.maxClaims > 100) { rwMsg('每人次数必须是 1-100 的整数', '#f09595'); return; }
    if (body.totalCap !== '' && body.totalCap !== '0' && (!Number.isInteger(Number(body.totalCap)) || Number(body.totalCap) < 1 || Number(body.totalCap) > 1000000)) { rwMsg('场景总上限必须是不超过 1000000 的正整数，或填 0/留空表示不限', '#f09595'); return; }
    if (!Number.isInteger(body.ttlHours) || body.ttlHours < 1 || body.ttlHours > 8760) { rwMsg('有效期必须是 1-8760 小时', '#f09595'); return; }

    var btn = document.getElementById('ga-rw-save');
    if (btn) btn.disabled = true;
    rwMsg('保存中…');
    try {
      if (rwState.editingKey) {
        var path = API + '/' + encodeURIComponent(rwState.slug) + '/rewards/' + encodeURIComponent(rwState.editingKey);
        await api(path, { method: 'PUT', body: body });
      } else {
        await api(API + '/' + encodeURIComponent(rwState.slug) + '/rewards', { method: 'POST', body: body });
      }
      resetRuleForm();
      rwMsg('已保存。下一步：点上方「📋 复制给 AI 的提示词」发给 AI，并告诉它奖励放在作品哪个位置', '#5DCAA5');
      await loadRewardRules();
      await load(true);
    } catch (e) {
      rwMsg('保存失败：' + (e.message || e), '#f09595');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function deleteRule(ruleKey) {
    if (!window.confirm('确定删除奖励规则「' + ruleKey + '」？\n该规则下的待领取记录会一起删除；已领进背包的券不受影响。')) return;
    try {
      await api(API + '/' + encodeURIComponent(rwState.slug) + '/rewards/' + encodeURIComponent(ruleKey), { method: 'DELETE' });
      if (rwState.editingKey === ruleKey) resetRuleForm();
      await loadRewardRules();
      await load(true);
    } catch (e) {
      window.alert('删除失败：' + (e.message || e));
    }
  }

  window.GameAccess = { load: function () { load(true); } };

  function boot() {
    try { buildPage(); } catch (e) { console.error('[AI 作品接入] 初始化失败:', e); }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();

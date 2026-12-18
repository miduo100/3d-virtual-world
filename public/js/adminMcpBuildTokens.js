/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * adminMcpBuildTokens.js — 管理后台「🔨 MCP 搭建」浮动面板（2026-12-16）
 * builder token 生成/列表/吊销 + mcp_build_enabled 开关 + 资产源（local/polyfork）。
 * 依赖：admin.html 已加载的 adminToken（localStorage）；纯旁路自注入，不改 admin.html 结构。
 * 诊断：window.adminMcpBuildTokens._diag()
 */
(function () {
  'use strict';
  if (window.adminMcpBuildTokens) return;

  const API = '/api/admin/builder-tokens';

  function el(tag, attrs, text) {
    const n = document.createElement(tag);
    if (attrs) for (const k in attrs) n.setAttribute(k, attrs[k]);
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function adminToken() { try { return localStorage.getItem('adminToken') || ''; } catch (e) { return ''; } }
  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }

  async function jreq(method, url, body) {
    const opts = { method, headers: { Authorization: 'Bearer ' + adminToken() } };
    if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    const r = await fetch(url, opts);
    let j = null; try { j = await r.json(); } catch (e) { /* ignore */ }
    if (!r.ok) throw new Error((j && (j.error || j.message)) || ('HTTP ' + r.status));
    return j || {};
  }

  function fmtTime(t) { if (!t) return '—'; const d = new Date(t); if (!isFinite(d.getTime())) return '—'; return d.toLocaleString('zh-CN', { hour12: false }); }

  function copyText(text, btn) {
    const done = () => { const old = btn.textContent; btn.textContent = '已复制'; setTimeout(() => { btn.textContent = old; }, 1200); };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, () => alert('复制失败，请手动选中复制：\n' + text));
      else alert(text);
    } catch (e) { alert(text); }
  }

  // ==================== 渲染 ====================
  function renderTokens(list, box) {
    box.innerHTML = '';
    if (!list || !list.length) { box.appendChild(el('div', { class: 'mbp-note' }, '还没有 builder token。点上面「生成 token」创建一把。')); return; }
    const table = el('table', { class: 'mbp-table' });
    const thead = el('thead');
    const hr = el('tr');
    ['名称', '角色', '前缀', '状态', 'scopes', '最后使用', '操作'].forEach((h) => hr.appendChild(el('th', null, h)));
    thead.appendChild(hr); table.appendChild(thead);
    const tb = el('tbody');
    for (const t of list) {
      const tr = el('tr');
      tr.appendChild(el('td', null, t.name));
      tr.appendChild(el('td', null, t.role));
      tr.appendChild(el('td', { class: 'mbp-mono' }, t.token_prefix));
      tr.appendChild(el('td', null, t.status === 'active' ? '✅ 有效' : '⛔ 已吊销'));
      tr.appendChild(el('td', { class: 'mbp-mono' }, (t.scopes || []).join(' ')));
      tr.appendChild(el('td', { class: 'mbp-muted' }, fmtTime(t.last_used_at)));
      const td = el('td');
      if (t.status === 'active') {
        const b = el('button', { class: 'mbp-btn mbp-danger', type: 'button' }, '吊销');
        b.addEventListener('click', () => revoke(t.id, box));
        td.appendChild(b);
      } else td.appendChild(el('span', { class: 'mbp-muted' }, '—'));
      tr.appendChild(td);
      tb.appendChild(tr);
    }
    table.appendChild(tb); box.appendChild(table);
  }

  function renderSettings(s, box) {
    const enabled = !!(s && s.mcp_build_enabled);
    const sources = (s && s.asset_sources) || [{ id: 'local', enabled: true }];
    const mode = (s && s.mode) || 'server';
    box.innerHTML = '';

    // 当前模式：本地（免 token）/ 服务器（需 token）—— 显眼标出，防止部署后忘了改 WORLD_URL
    const modeBox = el('div', { class: mode === 'local' ? 'mbp-mode-local' : 'mbp-mode-server' });
    if (mode === 'local') {
      modeBox.appendChild(el('b', null, '🟢 当前：本地模式（免 token）'));
      modeBox.appendChild(el('div', { class: 'mbp-muted' }, 'WorldURL 是 localhost，本机 AI 连 MCP 无需 token。部署到服务器后，务必把 .env 的 WORLD_URL 改成公网域名。'));
    } else {
      modeBox.appendChild(el('b', null, '🔴 当前：服务器模式（需 token）'));
      modeBox.appendChild(el('div', { class: 'mbp-muted' }, 'WorldURL 是公网地址，MCP 必须带 builder token 才能访问。'));
    }
    box.appendChild(modeBox);

    // 接入信息：告诉用户把哪个地址贴进 AI 客户端（2026-12-18）
    try {
      const ep = ((typeof location !== 'undefined' && location.origin) ? location.origin : '') + '/mcp/build';
      const ai = el('div', { class: 'mbp-ai' });
      ai.appendChild(el('div', { class: 'mbp-h' }, '接入你的 AI（MCP 客户端）'));
      const epRow = el('div', { class: 'mbp-row' });
      epRow.appendChild(el('span', { class: 'mbp-muted' }, '端点：'));
      epRow.appendChild(el('code', { class: 'mbp-mono' }, ep));
      const cpEp = el('button', { class: 'mbp-btn', type: 'button' }, '复制地址');
      cpEp.addEventListener('click', () => copyText(ep, cpEp));
      epRow.appendChild(cpEp);
      ai.appendChild(epRow);
      const snippet = mode === 'local'
        ? '{\n  "mcpServers": {\n    "genesis-build": {\n      "url": "' + ep + '"\n    }\n  }\n}'
        : '{\n  "mcpServers": {\n    "genesis-build": {\n      "url": "' + ep + '",\n      "headers": { "Authorization": "Bearer agt_你在下方生成的令牌" }\n    }\n  }\n}';
      ai.appendChild(el('pre', null, snippet));
      const cpSn = el('button', { class: 'mbp-btn', type: 'button' }, '复制配置 JSON');
      cpSn.addEventListener('click', () => copyText(snippet, cpSn));
      ai.appendChild(cpSn);
      ai.appendChild(el('div', { class: 'mbp-muted' },
        (mode === 'local'
          ? '本地模式免 token：把地址或配置贴进支持远程 MCP（Streamable HTTP）的客户端（Cursor / Cline / WorkBuddy 等）。Claude Desktop 旧版只认 stdio，可改用社区桥：npx -y mcp-remote ' + ep
          : '服务器模式必须带令牌：先在下方生成 agt_ 令牌并开启开关，再把上面的配置填进 AI 客户端（把占位符换成你的令牌）。Claude Desktop 旧版可用：npx -y mcp-remote ' + ep + ' --header "Authorization: Bearer agt_..."')
        + '。连上后 AI 会自动收到中文使用说明（48 个工具、工作流、红线）；详见 docs/MCP能做什么.md。'));
      box.appendChild(ai);
    } catch (e) { /* 接入信息只是提示，失败不影响面板 */ }

    const line1 = el('div', { class: 'mbp-row' });
    const chk = el('input', { type: 'checkbox', id: 'mbp-enabled' });
    chk.checked = enabled;
    if (mode === 'local') {
      chk.disabled = true; // 本地模式恒开，开关无意义
      line1.appendChild(chk);
      line1.appendChild(el('label', { for: 'mbp-enabled' }, 'MCP 搭建接管已自动开启（本地模式，物理隔离无需开关）'));
    } else {
      chk.addEventListener('change', () => saveSettings({ mcp_build_enabled: chk.checked }));
      line1.appendChild(chk);
      line1.appendChild(el('label', { for: 'mbp-enabled' }, '开启 MCP 搭建接管（/mcp/build，独立于 AI Agent 开关）'));
    }
    box.appendChild(line1);

    box.appendChild(el('div', { class: 'mbp-h' }, '资产源'));
    for (const src of sources) {
      const row = el('div', { class: 'mbp-row' });
      const c = el('input', { type: 'checkbox', id: 'mbp-src-' + src.id });
      c.checked = !!src.enabled;
      c.addEventListener('change', () => saveSources(sources.map((x) => x.id === src.id ? { ...x, enabled: c.checked } : x)));
      row.appendChild(c);
      const label = el('label', { for: 'mbp-src-' + src.id });
      label.appendChild(el('b', null, src.id === 'local' ? '本地库（系统内模型）' : 'Polyfork 在线（免费商用，需确认许可）'));
      row.appendChild(label);
      box.appendChild(row);
      if (src.id === 'polyfork' && src.enabled && !src.licenseAckBy) {
        box.appendChild(el('div', { class: 'mbp-warn' }, '⚠️ 已启用 Polyfork：联网搜索/导入将受许可约束（免费商用免署名，禁止再分发文件本体）。'));
      }
    }
  }

  async function saveSettings(patch) {
    try { await jreq('PUT', API + '/settings', patch); } catch (e) { alert('保存失败：' + e.message); }
  }
  async function saveSources(sources) {
    try { await jreq('PUT', API + '/settings', { asset_sources: sources }); } catch (e) { alert('保存失败：' + e.message); }
  }

  async function refresh(box) {
    try {
      const s = await jreq('GET', API + '/settings');
      renderSettings(s, box.querySelector('.mbp-settings'));
      const list = await jreq('GET', API);
      renderTokens(list.tokens, box.querySelector('.mbp-tokens'));
    } catch (e) {
      box.querySelector('.mbp-note-global').textContent = '读取失败：' + e.message;
    }
  }

  async function generate(box) {
    const name = prompt('给这把 token 起个名字（如「策凌的 WorkBuddy」）：', 'owner');
    if (!name) return;
    try {
      const r = await jreq('POST', API, { name, role: 'owner' });
      box.querySelector('.mbp-new').value = r.token;
      box.querySelector('.mbp-new').style.display = 'block';
      refresh(box);
    } catch (e) { alert('生成失败：' + e.message); }
  }

  async function revoke(id, box) {
    if (!confirm('确定吊销这把 token？吊销后立即失效。')) return;
    try { await jreq('POST', API + '/' + id + '/revoke'); refresh(box); } catch (e) { alert('吊销失败：' + e.message); }
  }

  function inject() {
    if (document.getElementById('mbp-root')) return;
    const style = el('style', { id: 'mbp-style' });
    style.textContent = [
      '#mbp-root{position:fixed;right:18px;bottom:18px;z-index:9997;font-size:13px}',
      '#mbp-root .mbp-launch{background:#8250df;color:#fff;border:0;border-radius:8px;padding:8px 12px;cursor:pointer}',
      '#mbp-root .mbp-panel{position:fixed;right:18px;bottom:64px;width:560px;max-height:72vh;overflow:auto;background:#fff;color:#222;border:1px solid #d0d7de;border-radius:10px;padding:14px}',
      '#mbp-root .mbp-h{font-weight:600;margin:10px 0 4px}',
      '#mbp-root .mbp-row{display:flex;align-items:center;gap:6px;padding:3px 0}',
      '#mbp-root .mbp-note{color:#57606a;padding:6px 0}',
      '#mbp-root .mbp-muted{color:#57606a;font-size:12px}',
      '#mbp-root .mbp-mono{font-family:monospace;font-size:12px}',
      '#mbp-root .mbp-warn{color:#9a6700;background:#fff8c5;border:1px solid #d4a72c;border-radius:6px;padding:6px;margin:4px 0}',
      '#mbp-root .mbp-mode-local{color:#1a7f37;background:#dafbe1;border:1px solid #2ea043;border-radius:6px;padding:6px 8px;margin:0 0 8px}',
      '#mbp-root .mbp-mode-server{color:#9a6700;background:#fff8c5;border:1px solid #d4a72c;border-radius:6px;padding:6px 8px;margin:0 0 8px}',
      '#mbp-root .mbp-table{width:100%;border-collapse:collapse;margin-top:6px}',
      '#mbp-root .mbp-table th,#mbp-root .mbp-table td{border:1px solid #eaeef2;padding:4px 6px;text-align:left;font-size:12px}',
      '#mbp-root .mbp-btn{background:#f6f8fa;border:1px solid #d0d7de;border-radius:6px;padding:4px 10px;cursor:pointer;margin-right:4px}',
      '#mbp-root .mbp-danger{color:#cf222e;border-color:#cf222e}',
      '#mbp-root .mbp-new{width:100%;box-sizing:border-box;font-family:monospace;font-size:11px;padding:6px;margin:6px 0;display:none;word-break:break-all}',
      '#mbp-root .mbp-ai{background:#f6f8fa;border:1px solid #d0d7de;border-radius:6px;padding:6px 8px;margin:0 0 8px}',
      '#mbp-root .mbp-ai pre{margin:4px 0;padding:6px;background:#fff;border:1px solid #d0d7de;border-radius:6px;font-size:11px;white-space:pre-wrap;word-break:break-all;font-family:monospace}',
    ].join('');
    document.head.appendChild(style);

    const root = el('div', { id: 'mbp-root' });
    const launch = el('button', { class: 'mbp-launch', type: 'button' }, '🔨 MCP 搭建');
    const panel = el('div', { class: 'mbp-panel' });
    panel.style.display = 'none';

    const head = el('div', { class: 'mbp-row' });
    head.appendChild(el('b', null, 'MCP 搭建接管（builder token）'));
    const genBtn = el('button', { class: 'mbp-btn', type: 'button' }, '＋ 生成 token');
    genBtn.addEventListener('click', () => generate(panel));
    head.appendChild(genBtn);
    panel.appendChild(head);

    const noteGlobal = el('div', { class: 'mbp-note-global mbp-note' });
    panel.appendChild(noteGlobal);

    const settingsBox = el('div', { class: 'mbp-settings' });
    panel.appendChild(settingsBox);

    const tokensBox = el('div', { class: 'mbp-tokens' });
    panel.appendChild(tokensBox);

    const newBox = el('textarea', { class: 'mbp-new', readonly: 'readonly', placeholder: '新 token 明文只显示这一次，请立即复制保存' });
    panel.appendChild(newBox);

    const close = el('button', { class: 'mbp-btn', type: 'button' }, '关闭');
    close.style.marginTop = '10px';
    close.addEventListener('click', () => { panel.style.display = 'none'; });
    panel.appendChild(close);

    launch.addEventListener('click', () => {
      if (panel.style.display === 'none') { panel.style.display = 'block'; refresh(panel); }
      else panel.style.display = 'none';
    });
    root.appendChild(launch);
    root.appendChild(panel);
    document.body.appendChild(root);

    window.adminMcpBuildTokens = {
      open: () => launch.click(),
      close: () => { panel.style.display = 'none'; },
      refresh: () => refresh(panel),
      _diag: () => ({ installed: true, panelVisible: panel.style.display !== 'none' }),
    };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', inject);
  else inject();
})();

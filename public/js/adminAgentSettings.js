/**
 * adminAgentSettings.js — 管理后台「🤖 AI Agent」+「📦 聊天归档」两个子页签逻辑（P4）
 *
 * 为什么独立成文件：admin.html 已超 1 万行属黑名单文件，禁止追加新功能代码（项目红线），
 * 故卡片逻辑放独立模块，页面只保留卡片标记与入口调用（switchSubTab 懒加载钩子）。
 *
 * 依赖页面元素：
 *   AI Agent  — agent-enabled-checkbox / agent-push-default /
 *               agent-voice-relay-checkbox / max-agents / agent-save-msg /
 *               new-agent-name / new-agent-description / new-agent-glburl /
 *               new-agent-push-tier / agent-list-content
 *   聊天归档  — chat-log-enabled-checkbox / chat-log-retention-days /
 *               chat-log-remote-enabled-checkbox / chat-log-remote-provider /
 *               chat-log-upload-hour / chat-log-s3-endpoint|bucket|prefix|access-key|secret-key /
 *               chat-archive-save-msg / archive-run-now-btn
 * 暴露全局：window.adminAgentSettings
 * API：/api/agent/v1/admin/agents（GET/POST）、/agents/:id/{disable,enable,regenerate-key}、
 *      /admin/config（GET/PUT）、/admin/archive/run-now（POST）
 */
(function () {
  'use strict';

  const API = '/api/agent/v1/admin';

  const $ = (id) => document.getElementById(id);
  const token = () => localStorage.getItem('adminToken') || '';

  async function jreq(method, url, body) {
    const opts = { method, headers: { 'Authorization': 'Bearer ' + token() } };
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    const r = await fetch(url, opts);
    let j = null;
    try { j = await r.json(); } catch (e) { /* 非 JSON 响应 */ }
    if (!r.ok) throw new Error((j && (j.error || j.message)) || ('HTTP ' + r.status));
    return j || {};
  }

  function showMsg(id, text, ok) {
    const el = $(id);
    if (!el) return;
    el.style.display = 'block';
    el.style.background = ok ? 'rgba(0,255,0,0.08)' : 'rgba(255,68,68,0.12)';
    el.style.color = ok ? 'var(--green)' : 'var(--red)';
    el.style.border = ok ? '1px solid rgba(0,255,0,0.2)' : '1px solid rgba(255,68,68,0.3)';
    el.textContent = text;
    if (ok) setTimeout(() => { el.style.display = 'none'; }, 3000);
  }

  // ==================== 推送档位白话说明 ====================
  // 面向不懂技术的管理员：不出现任何专业术语，只讲"服务器会给 AI 什么、AI 还得自己问什么"。
  const pushHints = () => ({
    eco: [
      ('<b>' + adminLabel("这一档：AI 只能收到「聊天」。", "Chat only.") + '</b>'),
      ('· ' + adminText("附近有人说话 → AI 立刻收到，跟真人一样快。", "Nearby speech reaches AI instantly.")),
      ('· ' + adminText("有人走动 →", "When someone moves,") + ' <b style="color:var(--red)">' + adminLabel("AI 完全不知道", "AI receives no updates") + '</b>' + adminText("，谁在哪、在动没动，它一概不知。", " about their position or motion.")),
      ('· ' + adminText("AI 想知道「我旁边有谁、他们在哪、在干什么」→", "To find nearby people, positions or activities,") + ' <b>' + adminLabel("必须 AI 自己开口问一次", "AI must request the data") + '</b>' + adminText("，服务器才答一次；不问就没有。", " once per update.")),
      ('· ' + adminText("周围的房子、树、传送门也一样：AI 不问，就看不到。", "Buildings, trees and portals are also sent on request only.")),
      ('<span style="color:var(--green)">' + adminLabel("适合：只想让 AI 陪人聊天，不关心谁在哪。这一档最省服务器。", "Best for chat with minimal server load.") + '</span>')
    ],
    standard: [
      ('<b>' + adminLabel("这一档：在第 1 档基础上，多给 AI「谁在动」。", "Adds movement updates to chat.") + '</b>'),
      ('· ' + adminText("有人说话 → 照样立刻收到。", "Speech still arrives instantly.")),
      ('· ' + adminText("有人走动 → 服务器", "Movement is batched by the server") + '<b>' + adminLabel("每 1 秒", "once per second") + '</b>' + adminText("把「这一秒里所有动过的人」打包发一次给 AI，一个包里可能装好几个人。", " for everyone who moved.")),
      ('· ' + adminText("所以 AI 看到的移动是", "AI sees") + '<b>' + adminLabel("「一秒跳一下」", "one step per second") + '</b>' + adminText("，不是连续流畅的。", " instead of continuous movement.")),
      ('· ' + adminText("周围的房子、树、传送门，", "Buildings, trees and portals ") + '<b>' + adminLabel("仍然要 AI 自己开口问", "must still be requested") + '</b>' + adminText("，服务器不会主动给。", " by AI.")),
      ('<span style="color:var(--green)">' + adminLabel("适合：想让 AI 知道「附近有谁、大概在往哪走」，不需要精确到每一步。", "Best for approximate positions and directions.") + '</span>')
    ],
    realtime: [
      ('<b>' + adminLabel("这一档：只要有人动一下，服务器就马上单独发一条给 AI。", "Each movement is pushed immediately.") + '</b>'),
      ('· ' + adminText("有人说话 → 照样立刻收到。", "Speech still arrives instantly.")),
      ('· ' + adminText("有人走动 → 动一次发一条。10 个人同时走动，就是 10 条。", "Ten people moving produce ten messages.")),
      ('· ' + adminText("AI 看到的移动", "AI sees") + '<b>' + adminLabel("最连贯、最跟手", "smooth movement") + '</b>' + adminText("，几乎和真人看到的同步。", " almost in sync with players.")),
      ('· <b style="color:var(--yellow)">' + adminLabel("代价：人越多，服务器要发的东西越多", "More people mean more messages") + '</b>' + adminText("，流量和性能开销是三档里最大的。", " and the highest bandwidth and processing cost.")),
      ('· ' + adminText("周围的房子、树、传送门，", "Buildings, trees and portals ") + '<b>' + adminLabel("仍然要 AI 自己开口问", "must still be requested") + '</b>。'),
      ('<span style="color:var(--green)">' + adminLabel("适合：需要 AI 紧跟真人走位，比如带路、跟随、实时讲解。", "Best for guiding, following and live commentary.") + '</span>')
    ]
  });

  const pushFooter = () =>
    '<div style="margin-top:8px;padding-top:8px;border-top:1px dashed var(--border);color:var(--muted)">' +
    (adminText("三档都", "All three tiers ") + '<b>' + adminLabel("不会", "allow") + '</b>' + adminText("限制 AI 自己开口问：不管选哪一档，「看看周围有什么」「走过去」「说句话」这些 AI 都可以主动做。", " AI to inspect surroundings, move and speak on request.")) +
    (adminText("区别只在于", "The only difference is ") + '<b>' + adminLabel("服务器愿不愿意主动喂数据", "how the server pushes updates") + '</b>' + adminText("给它。", " to AI.") + '<br>') +
    (adminText("位置流", "Position updates ") + '<b>' + adminLabel("没有单独的开关", "have no separate switch") + '</b>：' + adminText("选哪一档就决定了位置怎么推（第 1 档完全没有 / 第 2 档每秒一包 / 第 3 档动一次推一条）。", ". Tier 1 has none, tier 2 sends batches each second, tier 3 streams each move.") + '<br>') +
    (adminText("另外：以上只对", "These settings apply to AI ") + '<b>' + adminLabel("有 API Key", "with API keys") + '</b> ' + adminText("的 AI 生效；没有 Key 的游客 AI 一律", ". Guest AI receives ") + '<b>' + adminLabel("什么都不主动推", "no push updates") + '</b>' + adminText("，只能自己问。", " and must request data.")) +
    '</div>';

  function updatePushTierHint() {
    const sel = $('agent-push-default');
    const box = $('agent-push-tier-hint');
    if (!sel || !box) return;
    const hints = pushHints();
    const lines = hints[sel.value] || hints.eco;
    box.innerHTML = lines.map(l => '<div>' + l + '</div>').join('') + pushFooter();
  }

  // ==================== 接入设置（5.3 节） ====================

  function fillAgentConfig(cfg) {
    const setCb = (id, v) => { const el = $(id); if (el) el.checked = !!v; };
    const setVal = (id, v) => { const el = $(id); if (el && v !== undefined && v !== null) el.value = v; };
    setCb('agent-enabled-checkbox', cfg.agentEnabled);
    setVal('agent-push-default', cfg.pushDefault);
    setCb('agent-voice-relay-checkbox', cfg.voiceRelay);
    setVal('max-agents', cfg.maxAgents);
    updatePushTierHint();
  }

  function fillChatArchiveConfig(cfg) {
    const setCb = (id, v) => { const el = $(id); if (el) el.checked = !!v; };
    const setVal = (id, v) => { const el = $(id); if (el && v !== undefined && v !== null) el.value = v; };
    setCb('chat-log-enabled-checkbox', cfg.chatLogEnabled);
    setVal('chat-log-retention-days', cfg.chatLogRetentionDays);
    setCb('chat-log-remote-enabled-checkbox', cfg.chatLogRemoteEnabled);
    setVal('chat-log-remote-provider', cfg.chatLogRemoteProvider);
    setVal('chat-log-upload-hour', cfg.chatLogUploadHour);
    setVal('chat-log-s3-endpoint', cfg.chatLogS3Endpoint);
    setVal('chat-log-s3-bucket', cfg.chatLogS3Bucket);
    setVal('chat-log-s3-prefix', cfg.chatLogS3Prefix);
    setVal('chat-log-s3-access-key', cfg.chatLogS3AccessKey);
    setVal('chat-log-s3-secret-key', cfg.chatLogS3SecretKey);
  }

  async function loadAgentConfig() {
    try {
      const r = await jreq('GET', API + '/config');
      const cfg = r.config || {};
      fillAgentConfig(cfg);
      fillChatArchiveConfig(cfg);
    } catch (e) {
      showMsg('agent-save-msg', ('❌ ' + adminText("配置读取失败：", "Could not load settings: ")) + e.message, false);
    }
  }

  async function saveAgentConfig() {
    const maxEl = $('max-agents');
    const maxAgents = maxEl ? parseInt(maxEl.value, 10) : NaN;
    if (!Number.isFinite(maxAgents) || maxAgents < 1 || maxAgents > 500) {
      showMsg('agent-save-msg', ('❌ ' + adminText("并发上限必须是 1~500 之间的整数", "Concurrency must be an integer from 1 to 500.")), false);
      return;
    }
    const body = {
      agent_enabled: !!($('agent-enabled-checkbox') || {}).checked,
      agent_push_default: ($('agent-push-default') || {}).value,
      agent_voice_relay: !!($('agent-voice-relay-checkbox') || {}).checked,
      max_agents: String(maxAgents)
    };
    showMsg('agent-save-msg', adminText("保存中...", "Saving…"), true);
    try {
      await jreq('PUT', API + '/config', body);
      showMsg('agent-save-msg', ('✅ ' + adminText("已保存（配置 60s 缓存，玩家端 60s 内热跟进，无需重启）", "Saved. Changes take effect within 60 seconds without restart.")), true);
    } catch (e) {
      showMsg('agent-save-msg', ('❌ ' + adminText("保存失败：", "Save failed: ")) + e.message, false);
    }
  }

  // ==================== 聊天归档设置（5.5 节） ====================

  async function saveChatArchiveConfig() {
    const daysEl = $('chat-log-retention-days');
    const hourEl = $('chat-log-upload-hour');
    const days = daysEl ? parseInt(daysEl.value, 10) : NaN;
    const hour = hourEl ? parseInt(hourEl.value, 10) : NaN;
    if (!Number.isFinite(days) || days < 1 || days > 365) {
      showMsg('chat-archive-save-msg', ('❌ ' + adminText("保留天数必须是 1~365 之间的整数", "Retention must be an integer from 1 to 365.")), false);
      return;
    }
    if (!Number.isFinite(hour) || hour < 0 || hour > 23) {
      showMsg('chat-archive-save-msg', ('❌ ' + adminText("归档时刻必须是 0~23 之间的整数", "Archive hour must be an integer from 0 to 23.")), false);
      return;
    }
    const val = (id) => { const el = $(id); return el ? el.value : ''; };
    const body = {
      chat_log_enabled: !!($('chat-log-enabled-checkbox') || {}).checked,
      chat_log_retention_days: String(days),
      chat_log_remote_enabled: !!($('chat-log-remote-enabled-checkbox') || {}).checked,
      chat_log_remote_provider: val('chat-log-remote-provider'),
      chat_log_upload_hour: String(hour),
      chat_log_s3_endpoint: val('chat-log-s3-endpoint'),
      chat_log_s3_bucket: val('chat-log-s3-bucket'),
      chat_log_s3_prefix: val('chat-log-s3-prefix'),
      chat_log_s3_access_key: val('chat-log-s3-access-key'),
      chat_log_s3_secret_key: val('chat-log-s3-secret-key')
    };
    showMsg('chat-archive-save-msg', adminText("保存中...", "Saving…"), true);
    try {
      await jreq('PUT', API + '/config', body);
      showMsg('chat-archive-save-msg', ('✅ ' + adminText("已保存（密钥加密存储；未成功上传的本地数据永不删除）", "Saved. Keys are encrypted and unuploaded data stays local.")), true);
    } catch (e) {
      showMsg('chat-archive-save-msg', ('❌ ' + adminText("保存失败：", "Save failed: ")) + e.message, false);
    }
  }

  async function runArchiveNowTest() {
    const btn = $('archive-run-now-btn');
    if (btn) btn.disabled = true;
    showMsg('chat-archive-save-msg', adminText("归档中...（尊重 remote_enabled 开关，关闭时返回 skipped）", "Archiving… Skipped if remote_enabled is off."), true);
    try {
      const r = await jreq('POST', API + '/archive/run-now', {});
      const res = r.result || {};
      const text = res.skipped
        ? ('⏭️ ' + adminText("已跳过：", "Skipped: ")) + res.skipped
        : ('✅ ' + adminText("归档成功：", "Archived: ")) + (res.key || res.day || JSON.stringify(res));
      showMsg('chat-archive-save-msg', text, !res.skipped);
    } catch (e) {
      showMsg('chat-archive-save-msg', ('❌ ' + adminText("归档失败：", "Archive failed: ")) + e.message, false);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  // ==================== Agent 列表 ====================

  function esc(s) {
    return String(s === undefined || s === null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function fmtTime(v) {
    if (!v) return '—';
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString();
  }

  // 档位下拉选项（Key Agent：跟随全局默认 / 第 2 档 / 第 3 档；第 1 档是公开游客，不在此列）
  const TIER_OPTIONS = [
    { v: 'inherit', get label() { return adminText("跟随全局默认", "Use default"); } },
    { v: 'standard', get label() { return adminText("第 2 档", "Tier 2"); } },
    { v: 'realtime', get label() { return adminText("第 3 档", "Tier 3"); } }
  ];
  const TIER_LABELS = {
    get inherit() { return adminText("跟随全局默认", "Use default"); },
    get eco() { return adminText("第 1 档", "Tier 1"); },
    get standard() { return adminText("第 2 档", "Tier 2"); },
    get realtime() { return adminText("第 3 档", "Tier 3"); }
  };

  function renderAgents(agents) {
    const box = $('agent-list-content');
    if (!box) return;
    if (!agents.length) {
      box.className = '';
      box.textContent = adminText("没有符合条件的智能体", "No matching agents");
      return;
    }
    box.className = 'table-wrap';
    const rows = agents.map((a) => {
      const badge = a.status === 'active'
        ? ('<span style="color:var(--green)">' + adminLabel("● 启用", "● Enabled") + '</span>')
        : ('<span style="color:var(--red)">' + adminLabel("● 停用", "● Disabled") + '</span>');
      const keyInfo = a.lastKeyPrefix ? esc(a.lastKeyPrefix) + '…' : adminText("无", "None");
      const actions = (a.status === 'active'
        ? `<button class="btn btn-sm btn-secondary" onclick="adminAgentSettings.regenerateKey('${esc(a.id)}')">🔑 ${adminText("重发Key", "Reissue key")}</button>
           <button class="btn btn-sm btn-danger" onclick="adminAgentSettings.disableAgent('${esc(a.id)}')">⏸ ${adminText("停用", "Disable")}</button>`
        : `<button class="btn btn-sm btn-blue" onclick="adminAgentSettings.enableAgent('${esc(a.id)}')">▶ ${adminText("启用", "Enable")}</button>`)
        + ` <button class="btn btn-sm btn-danger" onclick="adminAgentSettings.deleteAgent('${esc(a.id)}')">🗑 ${adminText("删除", "Delete")}</button>`;
      // 档位内联下拉：改完立即生效（在线连接即时切换，无需重连）
      const tierSel = `<select onchange="adminAgentSettings.changeTier('${esc(a.id)}', this.value)"
          style="font-size:11px;padding:3px 5px;border:1px solid var(--border);border-radius:4px;">
          ${TIER_OPTIONS.map(o => `<option value="${o.v}"${o.v === (a.pushTier || 'inherit') ? ' selected' : ''}>${o.label}</option>`).join('')}
        </select>
        <div style="font-size:10px;color:var(--muted);margin-top:2px;">${adminText("生效：", "Active: ")}${esc(TIER_LABELS[a.effectivePushTier] || a.effectivePushTier || '—')}</div>`;
      return `<tr>
        <td>${esc(a.name)}</td>
        <td>${esc(a.description || '')}</td>
        <td>${badge}</td>
        <td>${tierSel}</td>
        <td>${a.activeKeyCount}</td>
        <td><code style="font-size:11px">${keyInfo}</code></td>
        <td>${esc(a.canTeleport ? adminText("是", "Yes") : adminText("否", "No"))}</td>
        <td style="font-size:11px;color:var(--muted)">${fmtTime(a.createdAt)}</td>
        <td style="white-space:nowrap">${actions}</td>
      </tr>`;
    }).join('');
    box.innerHTML = `<table>
      <thead><tr>
        <th>${adminLabel("名称", "Name")}</th><th>${adminLabel("描述", "Description")}</th><th>${adminLabel("状态", "Status")}</th><th>${adminLabel("推送档位", "Push tier")}</th><th>${adminLabel("有效Key", "Valid keys")}</th><th>${adminLabel("最近Key前缀", "Latest prefix")}</th>
        <th>${adminLabel("可传送", "Teleport")}</th><th>${adminLabel("创建时间", "Created")}</th><th>${adminLabel("操作", "Actions")}</th>
      </tr></thead>
      <tbody>${rows}</tbody></table>`;
  }

  let page = 1, pageSize = 20, revision = 0, timer;
  const search = $('agent-search'), filter = $('agent-filter');
  if (search) search.oninput = () => {
    ++revision;
    page = 1;
    clearTimeout(timer);
    timer = setTimeout(loadAgentsList,220);
  };
  if (filter) filter.onchange = () => { page = 1; loadAgentsList(); };
  async function loadAgentsList() {
    clearTimeout(timer);
    const current = ++revision;
    const box = $('agent-list-content');
    if (!box) return;
    box.setAttribute('aria-busy','true');
    try {
      const params = new URLSearchParams({page,pageSize,q:search.value.trim(),status:filter.value});
      const r = await jreq('GET', API + '/agents?' + params);
      if (current !== revision) return;
      page = r.page;
      renderAgents(r.agents);
      AdminPagination.mount(box,{page,pageSize,total:r.total,
        onChange(n,size){ page=n;pageSize=size;loadAgentsList(); }
      });
    } catch (e) {
      if (current !== revision) return;
      AdminPagination.clear(box);
      box.className = 'empty';
      box.textContent = adminText("加载失败，请刷新重试", "Could not load agents. Refresh to retry.");
    } finally {
      if (current === revision) box.removeAttribute('aria-busy');
    }
  }

  // 推送档位下拉联动说明（管理员切换时立刻看到这一档到底推什么）
  (function bindPushTierHint() {
    const sel = $('agent-push-default');
    if (sel && !sel.dataset.pushHintBound) {
      sel.dataset.pushHintBound = '1';
      sel.addEventListener('change', updatePushTierHint);
    }
  })();

  async function createAgent() {
    const nameEl = $('new-agent-name');
    const descEl = $('new-agent-description');
    const glbEl = $('new-agent-glburl');
    const name = nameEl ? nameEl.value.trim() : '';
    if (name.length < 2) {
      showMsg('agent-save-msg', ('❌ ' + adminText("名称至少 2 个字符", "Name must contain at least 2 characters.")), false);
      return;
    }
    const glbUrl = glbEl ? glbEl.value.trim() : '';
    const tierEl = $('new-agent-push-tier');
    const body = {
      name,
      description: descEl ? descEl.value.trim() : '',
      avatarConfig: glbUrl ? { glbUrl } : {},
      pushTier: tierEl ? tierEl.value : 'inherit'
    };
    showMsg('agent-save-msg', adminText("创建中...", "Creating…"), true);
    try {
      const r = await jreq('POST', API + '/agents', body);
      if (nameEl) nameEl.value = '';
      if (descEl) descEl.value = '';
      if (glbEl) glbEl.value = '';
      if (tierEl) tierEl.value = 'inherit';
      // 明文 Key 仅此一次返回，必须立刻展示给管理员
      const key = r.apiKey || '';
      showMsg('agent-save-msg', ('✅ ' + adminText("创建成功（Key 仅显示一次，请立即复制）：", "Created. Copy this key now, it is shown only once: ")) + key, true);
      if (key && window.prompt) window.prompt(adminText("复制此 API Key（仅此一次显示）", "Copy API key (shown once)"), key);
      await loadAgentsList();
    } catch (e) {
      showMsg('agent-save-msg', ('❌ ' + adminText("创建失败：", "Creation failed: ")) + e.message, false);
    }
  }

  async function disableAgent(id) {
    if (window.confirm && !window.confirm(adminText("停用将同时吊销该 Agent 的全部 API Key 与会话，确定继续？", "Disable and revoke all keys and sessions for this agent?"))) return;
    try {
      await jreq('POST', API + '/agents/' + encodeURIComponent(id) + '/disable', {});
      showMsg('agent-save-msg', ('✅ ' + adminText("已停用", "Disabled")), true);
      await loadAgentsList();
    } catch (e) {
      showMsg('agent-save-msg', ('❌ ' + adminText("停用失败：", "Could not disable: ")) + e.message, false);
    }
  }

  async function enableAgent(id) {
    try {
      const r = await jreq('POST', API + '/agents/' + encodeURIComponent(id) + '/enable', {});
      showMsg('agent-save-msg', '✅ ' + (r.note || adminText("已启用", "Enabled")), true);
      await loadAgentsList();
    } catch (e) {
      showMsg('agent-save-msg', ('❌ ' + adminText("启用失败：", "Could not enable: ")) + e.message, false);
    }
  }

  async function regenerateKey(id) {
    if (window.confirm && !window.confirm(adminText("重发将使该 Agent 的现有 Key 全部失效，确定继续？", "Reissue and invalidate all existing keys for this agent?"))) return;
    try {
      const r = await jreq('POST', API + '/agents/' + encodeURIComponent(id) + '/regenerate-key', {});
      const key = r.apiKey || '';
      showMsg('agent-save-msg', ('✅ ' + adminText("新 Key（仅显示一次）：", "New key (shown only once): ")) + key, true);
      if (key && window.prompt) window.prompt(adminText("复制新 API Key（仅此一次显示）", "Copy new API key (shown once)"), key);
      await loadAgentsList();
    } catch (e) {
      showMsg('agent-save-msg', ('❌ ' + adminText("重发 Key 失败：", "Reissue failed: ")) + e.message, false);
    }
  }

  async function deleteAgent(id) {
    if (window.confirm && !window.confirm((adminText("永久删除该 Agent？", "Permanently delete this agent?") + adminText('\n\n· API Key 与全部会话一并清除，不可恢复\n· 在线中的 Agent 会被立即踢出\n· 聊天记录保留（只删身份）', "\n\n· Permanently revoke all API keys and sessions.\n· Disconnect active agents immediately.\n· Preserve chat history.")))) return;
    try {
      const r = await jreq('DELETE', API + '/agents/' + encodeURIComponent(id), {});
      showMsg('agent-save-msg', ('✅ ' + adminText("已删除：", "Deleted: ")) + (r.deleted || '') + (r.kicked ? ('（' + adminText("踢出在线连接", "Connections closed: ") + ' ') + r.kicked + (' ' + adminText("个）", " total）")) : ''), true);
      await loadAgentsList();
    } catch (e) {
      showMsg('agent-save-msg', ('❌ ' + adminText("删除失败：", "Delete failed: ")) + e.message, false);
    }
  }

  async function changeTier(id, tier) {
    try {
      const r = await jreq('POST', API + '/agents/' + encodeURIComponent(id) + '/tier', { pushTier: tier });
      const note = r.applied > 0 ? ('（' + adminText("在线连接已即时切换）", "active connections updated）")) : '';
      showMsg('agent-save-msg', ('✅ ' + adminText("档位已改为「", "Tier changed to 「")) + (TIER_LABELS[r.effectivePushTier] || r.effectivePushTier) + '」' + note, true);
      await loadAgentsList();
    } catch (e) {
      showMsg('agent-save-msg', ('❌ ' + adminText("改档失败：", "Could not change tier: ")) + e.message, false);
      await loadAgentsList();  // 失败时回读真实值，避免下拉显示与实际不符
    }
  }

  window.adminAgentSettings = {
    loadAgentConfig,
    saveAgentConfig,
    loadAgentsList,
    createAgent,
    disableAgent,
    enableAgent,
    regenerateKey,
    deleteAgent,
    changeTier,
    saveChatArchiveConfig,
    runArchiveNowTest
  };
})();

/**
 * adminWorldPlan —— 后台「🧠 AI 世界大脑 → 📋 世界规划」（AI World Brain · Phase 3）
 * 济宁米多信息科技有限公司 版权所有 · 888@miduo100.com / 15660440944
 * ------------------------------------------------------------------
 * 目标 CRUD → 生成 5 阶段规划（draft）→ 人工编辑（revision+1 回 draft）→ 提交 → 批/驳。
 * ★ Phase 3 铁律：approve 之前 AI 不能改世界；执行尝试在 Phase 4 工具注册后才有意义
 *   （现在批了会明确报 TOOL_NOT_REGISTERED——这是设计内行为，不是故障）。
 * 零结构侵入：sub-tab 与容器自注入，admin.html 只加 1 行 script；暴露 window.adminWorldPlan。
 */
(function () {
  'use strict';
  const API = '/api/world-ai';
  const $ = (id) => document.getElementById(id);
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m])); }
  function msg(t, ok) {
    const el = $('awp-msg');
    if (!el) return;
    el.textContent = t;
    el.style.color = ok ? 'var(--green)' : 'var(--red)';
    setTimeout(() => { if (el.textContent === t) el.textContent = ''; }, 6000);
  }
  async function jreq(method, url, body) {
    const opt = { method, headers: {} };
    if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    const tk = localStorage.getItem('adminToken');
    opt.headers.Authorization = 'Bearer ' + (tk ? tk : '');
    const res = await fetch(url, opt);
    let j = null; try { j = await res.json(); } catch (e) { j = {}; }
    if (!res.ok || j.success === false) throw new Error((j && (j.error || j.reason || j.message)) || ('HTTP ' + res.status));
    return j;
  }
  const ST_COLORS = { draft: '#888', review: '#c80', approved: '#2a2', rejected: '#c33', executing: '#26c', paused: '#a60', completed: '#080', superseded: '#999' };

  let built = false;
  function build() {
    if (built) return;
    const page = $('page-ai-world-brain');
    if (!page) return;
    const bar = page.querySelector('div[style*="border-bottom"]');
    if (!bar) return;
    built = true;
    bar.insertAdjacentHTML('beforeend',
      ('<button class="sub-tab" id="awp-tab" onclick="switchSubTab(\'ai-world-brain\',\'awb-plan\',this)">📋 ' + adminLabel("世界规划", "World planning") + '</button>'));
    const wrap = document.createElement('div');
    wrap.id = 'ai-world-brain-sub-awb-plan';
    wrap.className = 'sub-page';
    wrap.style.display = 'none';
    wrap.innerHTML =
      ('<div class="awb-panel" style="margin-bottom:12px;"><h3>🎯 ' + adminLabel("世界目标", "World goals") + '</h3>') +
        ('<div class="awb-field"><label>' + adminLabel("目标标题", "Title") + '</label><input type="text" id="awp-gtitle" maxlength="200" style="width:100%;" placeholder="' + adminText("例如：把出生点附近做成有生活气息的小镇", "e.g. Build a lively town near spawn") + '"></div>') +
        ('<div class="awb-field"><label>' + adminLabel("愿景（长文本，AI 规划的输入）", "Vision (used by AI)") + '</label><textarea id="awp-gvision" rows="3" style="width:100%;" placeholder="' + adminText("描述你想要的世界样子……", "Describe your world…") + '"></textarea></div>') +
        ('<div class="awb-field"><label>' + adminLabel("硬性规则（每行一条，AI 不可违反）", "Hard rules (one per line)") + '</label><textarea id="awp-ghard" rows="2" style="width:100%;" placeholder="' + adminText("不能破坏管理员手建的资产&#10;新建筑必须贴地", "Protect manual assets&#10;Ground all new buildings") + '"></textarea></div>') +
        ('<div class="awb-field"><label>' + adminLabel("偏好（每行一条）", "Preferences (one per line)") + '</label><textarea id="awp-gsoft" rows="2" style="width:100%;" placeholder="' + adminText("多建社交聚集点", "Add social spaces") + '"></textarea></div>') +
        ('<label style="display:block;margin:6px 0;"><input type="checkbox" id="awp-gprimary"> ' + adminText("设为主目标（同时只一个）", "Set as the only primary goal") + '</label>') +
        ('<button id="awp-gcreate" style="background:var(--green);color:#08130c;font-weight:600;border:none;border-radius:8px;padding:7px 16px;cursor:pointer;">✔ ' + adminLabel("保存目标", "Save goal") + '</button>') +
        '<div id="awp-goals" style="margin-top:10px;"></div>' +
      '</div>' +
      ('<div class="awb-panel" style="margin-bottom:12px;"><h3>🗺️ ' + adminLabel("规划（5 阶段 · draft → review → approved）", "Five-phase plan · draft → review → approved") + '</h3>') +
        ('<div class="awb-redline">' + adminLabel("Phase 3 结束时 AI", "At the end of phase 3, AI ") + ' <b>' + adminLabel("仍不能改世界", "cannot edit the world") + '</b>：' + adminText("approve 后执行会因工具未注册明确失败（Phase 4 注册工具后生效）——这是设计内行为，不是故障。", ". Execution requires tools coming in phase 4.") + '</div>') +
        ('<div class="awb-inline" style="margin:8px 0;">' + adminLabel("用目标", "Goal") + ' <select id="awp-gsel" style="max-width:340px;"></select>') +
        (' <button id="awp-gen" style="border:none;border-radius:8px;padding:7px 14px;cursor:pointer;background:#2b6cb0;color:#fff;">✨ ' + adminLabel("生成规划", "Generate plan") + '</button></div>') +
        '<div id="awp-msg" class="awb-msg"></div>' +
        '<div id="awp-plans"></div>' +
        '<div id="awp-detail"></div>' +
      '</div>';
    page.appendChild(wrap);
    $('awp-gcreate').onclick = createGoal;
    $('awp-gen').onclick = generate;
  }

  const lines = (id) => String($(id).value || '').split('\n').map((s) => s.trim()).filter(Boolean);
  async function createGoal() {
    try {
      await jreq('POST', API + '/goals', {
        title: $('awp-gtitle').value, vision: $('awp-gvision').value,
        hardRules: lines('awp-ghard'), softPrefs: lines('awp-gsoft'), isPrimary: $('awp-gprimary').checked,
      });
      msg(adminText("目标已保存", "Goal saved"), true);
      loadGoals();
    } catch (e) { msg(adminText("保存失败：", "Save failed: ") + e.message, false); }
  }
  async function loadGoals() {
    try {
      const j = await jreq('GET', API + '/goals');
      $('awp-goals').innerHTML = (j.goals || []).map((g) =>
        '<div style="padding:6px 10px;border-left:3px solid ' + (g.is_primary ? 'var(--green)' : '#3a4a66') + ';margin:4px 0;background:rgba(255,255,255,.04);">' +
        '<b>' + esc(g.title) + '</b>' + (g.is_primary ? (' <span style="color:var(--green)">★' + adminLabel("主目标", "Primary") + '</span>') : '') +
        '<div style="color:#9ab;font-size:12px;">' + esc((g.vision || '').slice(0, 120)) + '</div>' +
        ('<div style="color:#789;font-size:11px;">' + adminText("硬规则", "Rules") + ' ') + (g.hard_rules || []).length + (' ' + adminText("条 · 偏好", " · Preferences ") + ' ') + (g.soft_prefs || []).length + (' ' + adminText("条", " items") + '</div></div>')
      ).join('') || ('<div style="color:#889;">' + adminLabel("还没有目标——先写一个。", "Add a goal first.") + '</div>');
      $('awp-gsel').innerHTML = (j.goals || []).map((g) => '<option value="' + g.id + '">' + esc(g.title) + (g.is_primary ? ' ★' : '') + '</option>').join('');
    } catch (e) { /* 静默：面板未打开时 */ }
  }
  async function generate() {
    const goalId = $('awp-gsel').value;
    if (!goalId) { msg(adminText("先选一个目标", "Select a goal."), false); return; }
    try {
      const j = await jreq('POST', API + '/plans/generate', { goalId: goalId });
      msg(adminText("已生成规划「", "Generated plan 「") + j.plan.title + '」v' + j.plan.version + '（draft，' + (j.stats ? j.stats.steps : '?') + (' ' + adminText("步）——请人工审阅", " steps). Review required.")), true);
      loadPlans();
    } catch (e) { msg(adminText("生成失败：", "Generation failed: ") + e.message, false); }
  }
  async function loadPlans() {
    try {
      const j = await jreq('GET', API + '/plans');
      $('awp-plans').innerHTML = (j.plans || []).map((p) => {
        const c = ST_COLORS[p.status] || '#888';
        return '<div style="padding:8px 10px;border-left:3px solid ' + c + ';margin:6px 0;background:rgba(255,255,255,.04);cursor:pointer;" onclick="adminWorldPlan.open(\'' + p.id + '\')">' +
          '<b>' + esc(p.title) + '</b> <span style="color:' + c + '">[' + p.status + ']</span> v' + p.version + ' rev' + p.revision +
          ' <span style="color:#9ab;font-size:12px;">' + (p.step_count || 0) + (' ' + adminText("步", " steps") + '</span>') +
          '<div style="color:#789;font-size:11px;">' + esc((p.summary || '').slice(0, 140)) + '</div></div>';
      }).join('') || ('<div style="color:#889;">' + adminLabel("还没有规划。", "No plans yet.") + '</div>');
    } catch (e) { /* 静默 */ }
  }
  async function open(id) {
    try {
      const j = await jreq('GET', API + '/plans/' + id);
      const p = j.plan;
      const byPhase = {};
      (j.steps || []).forEach((s) => { (byPhase[s.phase_no] = byPhase[s.phase_no] || []).push(s); });
      const phasesHtml = (p.phases || []).map((ph) => {
        const steps = (byPhase[ph.no] || []).map((s) => {
          const riskColor = s.risk_tier === 'high' ? '#c33' : (s.risk_tier === 'medium' ? '#c80' : '#2a2');
          const lock = s.human_risk_locked ? ' 🔒' : '';
          return '<tr><td style="padding:2px 6px;">' + s.seq + '</td>' +
            '<td style="padding:2px 6px;"><code>' + esc(s.tool_name) + '</code></td>' +
            '<td style="padding:2px 6px;color:' + riskColor + ';">' + s.risk_tier + lock + '</td>' +
            '<td style="padding:2px 6px;color:#9ab;">' + esc(s.rationale || '') + '</td>' +
            '<td style="padding:2px 6px;">' + esc(s.status) + '</td>' +
            '<td style="padding:2px 6px;"><select onchange="adminWorldPlan.setRisk(\'' + s.id + '\', this.value)">' +
              ['low', 'medium', 'high'].map((r) => '<option ' + (r === s.risk_tier ? 'selected' : '') + '>' + r + '</option>').join('') +
            '</select></td>' +
            '<td style="padding:2px 6px;"><button onclick="adminWorldPlan.delStep(\'' + s.id + '\')" style="cursor:pointer;">🗑</button></td></tr>';
        }).join('');
        return '<details ' + (ph.no === 1 ? 'open' : '') + (' style="margin:6px 0;"><summary>' + adminText("阶段", "Phase ") + ' ') + ph.no + '：' + esc(ph.title) +
          ' <span style="color:#9ab;font-size:12px;">[' + esc(ph.purpose) + ']</span>（' + (byPhase[ph.no] || []).length + (' ' + adminText("步）", " steps)") + '</summary>') +
          '<table style="width:100%;font-size:12px;border-collapse:collapse;">' +
          ('<tr style="color:#789;"><th>#</th><th>' + adminLabel("工具", "Tool") + '</th><th>' + adminLabel("风险", "Risk") + '</th><th>' + adminLabel("理由", "Reason") + '</th><th>' + adminLabel("状态", "Status") + '</th><th>' + adminLabel("改风险", "Adjust risk") + '</th><th></th></tr>') + steps + '</table>' +
          '<button onclick="adminWorldPlan.delPhase(\'' + p.id + '\',' + ph.no + (')" style="margin-top:4px;cursor:pointer;">🗑 ' + adminText("删除整个阶段", "Delete phase") + ' ') + ph.no + '</button></details>';
      }).join('');
      const canDecide = p.status === 'review';
      $('awp-detail').innerHTML =
        '<div class="awb-panel" style="margin-top:10px;"><h3>' + esc(p.title) + ' <span style="color:' + (ST_COLORS[p.status] || '#888') + '">[' + p.status + ']</span> v' + p.version + ' rev' + p.revision + '</h3>' +
        '<div style="color:#abc;margin:6px 0;">' + esc(p.summary || p.overview || '') + '</div>' +
        '<div style="margin:8px 0;">' +
          '<button onclick="adminWorldPlan.act(\'' + p.id + ('\',\'submit\')">📨 ' + adminText("提交审核", "Submit for review") + '</button> ') +
          '<button ' + (canDecide ? '' : 'disabled') + ' onclick="adminWorldPlan.act(\'' + p.id + ('\',\'approve\')" style="background:var(--green);color:#08130c;font-weight:600;">✔ ' + adminText("批准", "Approve") + '</button> ') +
          '<button ' + (canDecide ? '' : 'disabled') + ' onclick="adminWorldPlan.act(\'' + p.id + ('\',\'reject\')" style="background:#c33;color:#fff;">' + adminText("✘ 驳回", "✘ Reject") + '</button> ') +
          '<button onclick="adminWorldPlan.act(\'' + p.id + ('\',\'pause\')">⏸ ' + adminText("暂停", "Pause") + '</button> ') +
          '<button onclick="adminWorldPlan.act(\'' + p.id + ('\',\'resume\')">▶ ' + adminText("继续", "Resume") + '</button> ') +
          ('<button onclick="adminWorldPlan.reload()">' + adminLabel("↻ 刷新", "↻ Refresh") + '</button></div>') +
        '<div>' + phasesHtml + '</div></div>';
    } catch (e) { msg(adminText("加载失败：", "Load failed: ") + e.message, false); }
  }
  async function act(id, action) {
    try {
      let body = {};
      if (action === 'reject') {
        const reason = prompt(adminText("驳回原因（必填，AI 据此重规划）：", "Enter rejection reason for replanning: "));
        if (!reason || !reason.trim()) { msg(adminText("必须写驳回原因", "A reason is required."), false); return; }
        body.reason = reason;
      }
      if (action === 'approve' && !confirm(adminText("批准后 Runtime 会开始尝试执行（Phase 3 无工具，会明确报 TOOL_NOT_REGISTERED）。确认批准？", "Approve and start execution? Phase 3 returns TOOL_NOT_REGISTERED until tools are available."))) return;
      await jreq('POST', API + '/plans/' + id + '/' + action, body);
      msg(adminText("已", "Result: ") + ({ submit: adminText("提交审核", "Submit for review"), approve: adminText("批准", "Approve"), reject: adminText("驳回", "Rejected"), pause: adminText("暂停", "Pause"), resume: adminText("继续", "Resume") }[action] || action), true);
      open(id); loadPlans();
    } catch (e) { msg(adminText("操作失败：", "Operation failed: ") + e.message, false); }
  }
  async function setRisk(stepId, risk) {
    try {
      await jreq('PUT', API + '/steps/' + stepId, { risk_tier: risk });
      msg((adminText("风险等级已改为", "Risk set to ") + ' ') + risk + ('（' + adminText("人工设定🔒，AI 不得降级；规划已回 draft）", "manual lock. AI cannot lower this risk. Plan returned to draft）")), true);
    } catch (e) { msg(adminText("修改失败：", "Change failed: ") + e.message, false); }
  }
  async function delStep(stepId) {
    if (!confirm(adminText("删除这个步骤？（规划回 draft）", "Delete this step and return to draft?"))) return;
    try { await jreq('PUT', API + '/steps/' + stepId, { deleted: true }); msg(adminText("步骤已删除", "Step deleted"), true); } catch (e) { msg(adminText("删除失败：", "Delete failed: ") + e.message, false); }
  }
  async function delPhase(planId, no) {
    if (!confirm((adminText("删除阶段", "Delete phase ") + ' ') + no + (' ' + adminText("及其全部步骤？（规划回 draft）", " and all steps? The plan returns to draft.")))) return;
    try { await jreq('PUT', API + '/plans/' + planId, { removePhaseNo: no }); msg(adminText("阶段已删除", "Phase deleted"), true); open(planId); } catch (e) { msg(adminText("删除失败：", "Delete failed: ") + e.message, false); }
  }

  function start() {
    if (window.adminWorldPlan) return;
    window.adminWorldPlan = { open, act, setRisk, delStep, delPhase, reload: () => { loadGoals(); loadPlans(); } };
    let tries = 0;
    const iv = setInterval(() => {
      try { build(); } catch (e) { /* 引导链抗抛错：继续轮询 */ }
      if (built || ++tries > 100) clearInterval(iv);
    }, 500);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();

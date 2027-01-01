/**
 * adminMissionPanel —— 后台「🎯 长期使命」卡（AI World Brain · Phase 7b · §I.6）
 * 济宁米多信息科技有限公司 版权所有 · 888@miduo100.com / 15660440944
 * ------------------------------------------------------------------
 * 零结构侵入：自注入到「📋 世界规划」sub-tab（#ai-world-brain-sub-awb-plan）**置顶**，
 * admin.html 只加 1 行 script。按钮：启动/暂停/恢复/终止 · 看月报（含三选回答）· 调整方向 ·
 * 里程碑评审 · 手动补跑周计划/月报。暴露 window.adminMission。
 */
(function () {
  'use strict';
  const API = '/api/world-ai';
  const $ = (id) => document.getElementById(id);
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m])); }
  function days(iso) { return iso ? Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 86400000)) : 0; }

  async function jreq(method, url, body) {
    const opt = { method, headers: {} };
    if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    const tk = localStorage.getItem('adminToken');
    opt.headers.Authorization = 'Bearer ' + (tk ? tk : '');
    const res = await fetch(url, opt);
    let j = null; try { j = await res.json(); } catch (e) { j = {}; }
    const result = j.result?.ok === false ? j.result : j;
    if (!res.ok || j.success === false || result.ok === false) {
      const error = new Error(result.error || result.reason || result.code || ('HTTP ' + res.status));
      error.code = result.code;
      throw error;
    }
    return j;
  }

  let built = false;
  let modalBuilt = false;

  function build() {
    if (built) return;
    const wrap = $('ai-world-brain-sub-awb-plan');
    if (!wrap) return;
    built = true;
    const card = document.createElement('div');
    card.className = 'awb-panel';
    card.style.cssText = 'margin-bottom:12px;border:1px solid var(--border);border-left:4px solid var(--green);';
    card.innerHTML =
      '<h3>' + adminLabel('🎯 长期使命', '🎯 Long-term mission') + ' <span id="am-st" style="font-weight:400;font-size:12px;color:#888;"></span></h3>' +
      '<div id="am-body" style="font-size:13px;line-height:1.7;">' + adminLabel('加载中…', 'Loading…') + '</div>' +
      '<div class="awb-inline" style="margin-top:8px;">' +
        '<button id="am-start" class="am-btn">' + adminLabel('▶ 启动', '▶ Start') + '</button>' +
        '<button id="am-pause" class="am-btn">' + adminLabel('⏸ 暂停', '⏸ Pause') + '</button>' +
        '<button id="am-resume" class="am-btn">' + adminLabel('⏵ 恢复', '⏵ Resume') + '</button>' +
        '<button id="am-report" class="am-btn">' + adminLabel('📄 看月报', '📄 Monthly report') + '</button>' +
        '<button id="am-adjust" class="am-btn">' + adminLabel('🧭 调整方向', '🧭 Change direction') + '</button>' +
        '<button id="am-review" class="am-btn">' + adminLabel('🏁 里程碑评审', '🏁 Review milestone') + '</button>' +
        '<button id="am-tickw" class="am-btn">' + adminLabel('🔄 补跑周计划', '🔄 Run weekly plan') + '</button>' +
        '<button id="am-tickm" class="am-btn">' + adminLabel('🔄 补跑月报', '🔄 Run monthly report') + '</button>' +
        '<button id="am-terminate" class="am-btn" style="color:var(--red);">' + adminLabel('⏹ 终止', '⏹ End mission') + '</button>' +
      '</div>' +
      '<div id="am-msg" class="awb-msg"></div>';
    wrap.insertBefore(card, wrap.firstChild);
    const st = document.createElement('style');
    st.textContent = '.am-btn{border:1px solid var(--border);background:var(--card-bg);border-radius:8px;padding:5px 12px;cursor:pointer;font-size:12px;margin:2px 2px 2px 0;}.am-btn:hover{border-color:var(--green);}';
    document.head.appendChild(st);
    $('am-start').onclick = () => act('start');
    $('am-pause').onclick = () => act('pause');
    $('am-resume').onclick = () => act('resume');
    $('am-terminate').onclick = () => { if (confirm(adminText('终止使命？只停循环，不删除任何已建内容。', 'End this mission? Recurring work will stop. Everything built so far will remain.'))) act('terminate'); };
    $('am-report').onclick = showReport;
    $('am-adjust').onclick = adjust;
    $('am-review').onclick = review;
    $('am-tickw').onclick = () => tick('tick-weekly');
    $('am-tickm').onclick = () => tick('tick-monthly');
    if ($('page-ai-world-brain').classList.contains('active') && $('awp-tab')?.classList.contains('active')) load();
  }

  // Translate only system statuses. Mission text, plans and report contents remain as authored.
  const statuses = {
    draft: ['草稿', 'Draft'], running: ['运行中', 'Running'], paused: ['已暂停', 'Paused'],
    awaiting_review: ['待评审', 'Awaiting review'], finished: ['已完成', 'Finished'],
    terminated: ['已终止', 'Ended'], carryover: ['沿用上周', 'Carried over'],
    llm: ['AI 生成', 'AI-generated'], injected: ['手动提供', 'Manual']
  };
  const pauseReasons = {
    '人工暂停': ['人工暂停', 'Paused manually'],
    '月报方向性问题超过 30 天未回答，自动暂停（请到后台查看月报并回答）':
      ['月报问题超过 30 天未回答，已自动暂停。请查看月报并回答。', 'Paused after 30 days without a reply. Open the monthly report and answer the question.']
  };
  function status(value, labels = statuses) {
    return Object.hasOwn(labels, value) ? adminLabel(...labels[value]) : esc(value);
  }
  const errors = {
    NO_MISSION: 'There is no active mission.', PARAMS_REQUIRED: 'A world and mission statement are required.',
    PHASES_INVALID: 'Provide 1–8 phases, each with a title and goal.', ACTIVE_EXISTS: 'This world already has an active mission.',
    UNKNOWN_ACTION: 'Unknown action.', ILLEGAL_TRANSITION: 'This action is unavailable in the current mission state.',
    STATEMENT_REQUIRED: 'Enter a new mission statement.', NOT_FOUND: 'Mission not found.',
    NOT_RUNNING: 'The mission is not running.', PHASE_MISSING: 'The current phase is missing.',
    NOT_AWAITING_REVIEW: 'The mission is not awaiting review.', NO_QUESTION: 'There is no pending report question.',
    ALREADY_ANSWERED: 'This question has already been answered.', budget_exhausted: 'The monthly budget is exhausted.',
    PLAN_INVALID: 'The weekly plan is invalid.'
  };
  function failure(e, zh = '操作失败：', en = 'Action failed: ') {
    msg(zh + e.message, en + (Object.hasOwn(errors, e.code) ? errors[e.code] : e.message), false);
  }

  let messageTimer;
  function msg(zh, en, ok) {
    const el = $('am-msg');
    if (!el) return;
    el.innerHTML = adminLabel(zh, en);
    el.style.color = ok ? 'var(--green)' : 'var(--red)';
    clearTimeout(messageTimer);
    messageTimer = setTimeout(() => { el.textContent = ''; }, 6000);
  }

  // Do not rebuild the form on locale changes. Preserve the text and selection.
  function placeholders() {
    const statement = $('am-new-statement');
    const phases = $('am-new-phases');
    if (statement) statement.placeholder = adminText('例如：把这个世界经营成有烟火气的中世纪小镇，两年内日活玩家 30+',
      'Example: Build a lively medieval town with 30+ daily players within two years.');
    if (phases) phases.placeholder = adminText(
      '摸底与试点|选 1 个区域小步建设，跑通规划→审批→执行→验证闭环|区域整洁且可交互\n规模化建设|按北极星指标铺开内容，覆盖冷区激活\n活动与留存|组织周期性活动拉参与率\n评审交接|里程碑评审并沉淀经验',
      'Pilot|Plan, approve, build and test one area|The area is tidy and interactive\nExpand|Add content to quiet areas based on the main metric\nRetention|Run regular events to increase participation\nReview|Check milestones and document lessons');
  }
  window.addEventListener('genesis:locale', placeholders);

  async function load() {
    try {
      const j = await jreq('GET', API + '/long-missions');
      const m = j.active;
      const stEl = $('am-st');
      if (!m) {
        stEl.innerHTML = adminLabel('（未设定）', '(Not set)');
        $('am-body').innerHTML =
          '<div class="awb-redline">' + adminLabel('还没有长期使命。使命 = 管一两年方向的章程（阶段由它拆出）。', 'No mission yet. Set a direction for the next year or two, then divide it into phases.') + '</div>' +
          '<div class="awb-field"><label>' + adminLabel('使命文本（1~2 年不变）', 'Mission statement (for the next 1–2 years)') + '</label><textarea id="am-new-statement" rows="2" style="width:100%;"></textarea></div>' +
          '<div class="awb-field"><label>' + adminLabel('阶段拆分（可选，每行一条「标题|目标|里程碑标准(可选)」，1~8 条；留空用默认 4 阶段模板）', 'Phases (optional). Add 1–8 lines in the format Title|Goal|Milestone. The milestone is optional. Leave blank for the default four phases.') + '</label><textarea id="am-new-phases" rows="4" style="width:100%;"></textarea></div>' +
          '<button id="am-create" class="am-btn" style="background:var(--green);color:#08130c;font-weight:600;">' + adminLabel('✔ 设定使命', '✔ Create mission') + '</button>';
        placeholders();
        $('am-create').onclick = create;
        return;
      }
      const phases = m.phases || [];
      const cur = phases.find((p) => Number(p.seq) === Number(m.currentPhase)) || null;
      const doneN = phases.filter((p) => p.status === 'done').length;
      const age = days(m.startedAt);
      stEl.innerHTML = '(' + status(m.status) + (m.startedAt
        ? adminLabel(' · 已运行 ' + age + ' 天', ' · ' + age + (age === 1 ? ' day' : ' days')) : '') + ')';
      const b = j.budget || {};
      const plan = m.weeklyPlan;
      const actions = plan?.actions?.length || 0;
      function usage(key, zh, en) {
        return adminLabel(zh, en) + ' ' + esc(b.usage[key]) + '/' +
          (b.limits?.[key] ? esc(b.limits[key]) : adminLabel('不限', 'unlimited'));
      }
      $('am-body').innerHTML =
        '<div><b>' + adminLabel('使命：', 'Mission: ') + '</b>' + esc(m.statement) +
        (m.pendingStatement ? ' <span style="color:var(--green);">' +
          adminLabel('（已提交新方向，自第 ' + (m.currentPhase + 1) + ' 阶段起生效）', '(New direction starts in phase ' + (m.currentPhase + 1) + ')') + '</span>' : '') + '</div>' +
        '<div><b>' + adminLabel('阶段进度：', 'Phase: ') + '</b>' + esc(m.currentPhase) + '/' + phases.length +
          adminLabel('（已完成 ' + doneN + '）', ' (' + doneN + ' complete)') + '</div>' +
        '<div style="background:var(--border);border-radius:6px;height:8px;margin:4px 0;"><div style="width:' + (phases.length ? Math.round(doneN / phases.length * 100) : 0) + '%;height:8px;border-radius:6px;background:var(--green);"></div></div>' +
        '<div><b>' + adminLabel('本阶段目标：', 'Current goal: ') + '</b>' +
        (cur ? esc(cur.title) + ' · ' + esc(cur.goal) : adminLabel('（无）', '(None)')) +
        (m.pausedReason ? ' <span style="color:var(--red);">⏸ ' + status(m.pausedReason, pauseReasons) + '</span>' : '') + '</div>' +
        '<div><b>' + adminLabel('本周计划：', 'Weekly plan: ') + '</b>' + (plan?.title
          ? esc(plan.title) + ' (' + status(plan.source || '-') + (plan.flagged ? ' · <span style="color:var(--red);">' + adminLabel('生成失败已降级', 'Generation failed, using fallback') + '</span>' : '') +
            ' · ' + adminLabel(actions + ' 个动作', actions + (actions === 1 ? ' action' : ' actions')) + ')'
          : adminLabel('（本周尚未生成）', '(No plan yet this week)')) + '</div>' +
        '<div><b>' + adminLabel('本月预算用量：', 'Monthly usage: ') + '</b>' + (b.usage
          ? [usage('tokens', '令牌', 'Tokens'), usage('objects', '对象', 'Objects'), usage('demolitions', '拆除', 'Demolitions')].join(' · ')
          : adminLabel('（无）', '(None)')) + (b.ok === false ? ' <span style="color:var(--red);">' + adminLabel('已超限，本月不再发起新委托', 'Budget exceeded. No new assignments this month.') + '</span>' : '') + '</div>' +
        (m.status === 'awaiting_review' && m.reviewOptions
          ? '<div style="color:var(--red);">' + adminLabel('⏳ 里程碑未达标，等待采纳调整方案：', '⏳ Milestone missed. Choose a revised plan.') + '</div>' +
            m.reviewOptions.map((o, i) => '<div>· [' + (i + 1) + '] ' + esc(o) + '</div>').join('') +
            '<div class="awb-inline">' + m.reviewOptions.map((o, i) => '<button class="am-btn" onclick="adminMission.adopt(' + i + ')">' + adminLabel('采纳', 'Adopt') + ' [' + (i + 1) + ']</button>').join('') + '</div>'
          : '');
    } catch (e) {
      $('am-body').innerHTML = adminLabel('加载失败：' + e.message, 'Load failed: ' + e.message);
    }
  }

  async function create() {
    try {
      const statement = $('am-new-statement').value.trim();
      if (!statement) return msg('请填写使命文本', 'Enter a mission statement.', false);
      const body = { statement };
      // 阶段自定义（Phase 7b 遗留③）：每行「标题|目标|里程碑可选」，1~8 条；留空走后端默认模板
      const raw = ($('am-new-phases') && $('am-new-phases').value.trim()) || '';
      if (raw) {
        const lines = raw.split('\n').map((s) => s.trim()).filter(Boolean);
        if (lines.length > 8) return msg('阶段最多 8 条（当前 ' + lines.length + ' 条）', 'Enter up to 8 phases. You entered ' + lines.length + '.', false);
        const phases = [];
        for (let i = 0; i < lines.length; i++) {
          const parts = lines[i].split('|').map((s) => s.trim());
          if (parts.length < 2 || !parts[0] || !parts[1]) {
            return msg('第 ' + (i + 1) + ' 行格式不对：每行「标题|目标」（里程碑可选第 3 段）', 'Invalid line ' + (i + 1) + '. Use Title|Goal or Title|Goal|Milestone.', false);
          }
          phases.push({ title: parts[0], goal: parts[1], milestoneCheck: parts[2] || '' });
        }
        body.phases = phases;
      }
      await jreq('POST', API + '/long-missions', body);
      msg('使命已创建（草稿，' + (body.phases ? body.phases.length + ' 个自定义阶段' : '默认 4 阶段模板') + '），点「▶ 启动」开始运行',
        'Draft created with ' + (body.phases ? body.phases.length + ' custom phases' : 'the default four phases') + '. Click ▶ Start to begin.', true);
      load();
    } catch (e) { failure(e, '创建失败：', 'Creation failed: '); }
  }

  async function act(action) {
    try {
      await jreq('POST', API + '/missions/current/' + action, {});
      const done = {
        start: ['使命已启动', 'Mission started.'], pause: ['使命已暂停', 'Mission paused.'],
        resume: ['使命已恢复', 'Mission resumed.'], terminate: ['使命已终止', 'Mission ended.']
      };
      msg(...done[action], true);
      load();
    } catch (e) { failure(e); }
  }

  async function tick(kind) {
    try {
      const j = await jreq('POST', API + '/missions/' + kind, {});
      if (j.flagged || j.result?.flagged) msg('已降级处理（沿用上周/待重试）', 'Using the previous plan or waiting to retry.', false);
      else if (kind === 'tick-weekly') msg('已补跑周计划', 'Weekly plan rerun complete.', true);
      else msg('已补跑月报', 'Monthly report rerun complete.', true);
      load();
    } catch (e) { failure(e); }
  }

  async function adjust() {
    const cur = prompt(adminText('输入新的使命方向（自下一阶段起生效，当前阶段按原目标跑完）：', 'Enter a new direction. It will take effect next phase. The current goal stays in place until then.'));
    if (!cur) return;
    try {
      const j = await jreq('POST', API + '/missions/current/adjust', { statement: cur });
      msg('新方向已保存，自第 ' + j.effectiveFromPhase + ' 阶段起生效', 'New direction saved. It starts in phase ' + j.effectiveFromPhase + '.', true);
      load();
    } catch (e) { failure(e); }
  }

  async function review() {
    const passed = confirm(adminText('里程碑评审：确定=达标进入下一阶段；取消=不达标（AI 给 3 个调整方案）', 'Milestone review. Select OK to pass and advance. Select Cancel to mark it missed and request three revised plans from AI.'));
    try {
      await jreq('POST', API + '/missions/current/review', { passed });
      msg(passed ? '已进入下一阶段' : '已转待评审（见卡片中的方案）', passed ? 'Advanced to the next phase.' : 'Awaiting review. See the proposed plans on the card.', true);
      load();
    } catch (e) { failure(e); }
  }

  async function adopt(i) {
    try {
      await jreq('POST', API + '/missions/current/review-choice', { choice: i });
      msg('已采纳方案 [' + (i + 1) + ']', 'Adopted plan [' + (i + 1) + ']', true);
      load();
    } catch (e) { failure(e); }
  }

  async function showReport() {
    try {
      const j = await jreq('GET', API + '/long-missions');
      const m = j.active;
      if (!m || !m.lastReport) return msg('还没有月报（每月一次，可点「补跑月报」）', 'No monthly report yet. Select Run monthly report to generate one.', false);
      const r = m.lastReport;
      const q = r.pendingQuestion || {};
      if (!modalBuilt) {
        modalBuilt = true;
        const md = document.createElement('div');
        md.id = 'am-report-modal';
        md.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:9999;display:none;align-items:center;justify-content:center;';
        md.innerHTML = '<div style="background:var(--card-bg);color:var(--text);border-radius:12px;max-width:680px;width:92%;max-height:82vh;overflow:auto;padding:20px;border:1px solid var(--border);">' +
          '<h3 style="margin-top:0;">' + adminLabel('📄 月报', '📄 Monthly report') + ' <span id="am-rp-month"></span></h3>' +
          '<div id="am-rp-body" style="font-size:13px;line-height:1.8;"></div>' +
          '<div id="am-rp-q" style="margin-top:10px;"></div>' +
          '<div style="margin-top:12px;text-align:right;"><button class="am-btn" onclick="document.getElementById(\'am-report-modal\').style.display=\'none\'">' + adminLabel('关闭', 'Close') + '</button></div>' +
        '</div>';
        document.body.appendChild(md);
        md.addEventListener('click', (e) => { if (e.target === md) md.style.display = 'none'; });
      }
      $('am-rp-month').textContent = r.month || '';
      $('am-rp-body').innerHTML =
        '<div><b>' + adminLabel('做了什么：', 'Work completed: ') + '</b>' + esc(r.did) + '</div>' +
        '<div><b>' + adminLabel('数据对比：', 'Metrics: ') + '</b>' +
        adminLabel('本月访问 ', 'Visits this month ') + esc(r.dataCompare?.visitsThisMonth ?? '-') +
        adminLabel(' / 上月 ', ' / last month ') + esc(r.dataCompare?.visitsLastMonth ?? '-') +
        adminLabel(' · 令牌 ', ' · Tokens ') + esc(r.dataCompare?.llmTokens ?? '-') +
        adminLabel(' · 建造 ', ' · Built ') + esc(r.dataCompare?.objectsBuilt ?? '-') +
        adminLabel(' · 拆除 ', ' · Demolished ') + esc(r.dataCompare?.demolitions ?? '-') + '</div>' +
        '<div><b>' + adminLabel('承诺兑现：', 'Commitments met: ') + '</b>' + esc(r.promises) + '</div>' +
        '<div><b>' + adminLabel('下月打算：', 'Next month: ') + '</b>' + esc(r.nextMonth) + '</div>';
      $('am-rp-q').innerHTML = q.question
        ? '<div class="awb-redline"><b>' + adminLabel('需要你决定：', 'Your decision: ') + '</b>' + esc(q.question) + '</div>' +
          (q.answered
            ? '<div>' + adminLabel('已回答：', 'Answered: ') + esc(q.answered.choiceText) + (q.answered.note ? ' (' + esc(q.answered.note) + ')' : '') + '</div>'
            : '<div class="awb-inline">' +
              '<button class="am-btn" onclick="adminMission.answer(0)">A</button>' +
              '<button class="am-btn" onclick="adminMission.answer(1)">B</button>' +
              '<button class="am-btn" onclick="adminMission.answer(2)">' + adminLabel('听 AI 的', 'Follow AI advice') + '</button>' +
              '<span style="font-size:12px;color:#888;">' + adminLabel('30 天不回答会自动暂停使命', 'The mission pauses automatically after 30 days without a reply.') + '</span></div>')
        : '';
      $('am-report-modal').style.display = 'flex';
    } catch (e) { failure(e, '月报加载失败：', 'Could not load the monthly report: '); }
  }

  async function answer(choice) {
    const note = choice === 1 ? (prompt(adminText('调整方向说明（可空）：', 'Describe the new direction (optional).')) || '') : '';
    try {
      await jreq('POST', API + '/missions/current/answer', { choice, note });
      msg('已回答', 'Answer recorded.', true);
      $('am-report-modal').style.display = 'none';
      load();
    } catch (e) { failure(e); }
  }

  // 惰性构建：sub-tab 切到「世界规划」时卡片区已存在；轮询等待容器出现
  const timer = setInterval(() => {
    if (built) { clearInterval(timer); return; }
    try { build(); } catch (e) { /* 容器未就绪，下轮再试 */ }
  }, 1200);
  if (timer.unref) timer.unref();
  try { build(); } catch (e) { /* ignore */ }

  window.adminMission = { load, adopt, answer, build };
})();

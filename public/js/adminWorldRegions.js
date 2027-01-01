/**
 * adminWorldRegions —— 后台「🧠 AI 世界大脑 → 区域与建设」（Phase 3.5-2）
 * 济宁米多信息科技有限公司 版权所有 · 888@miduo100.com / 15660440944
 * ------------------------------------------------------------------
 * 一句话口径（§Phase 3.5）：画框 → 选自主度 → 下单（一句话+可选风格）→ 看预览可改 → 执行 → 不满意一键回滚。
 *
 * 设计纪律：
 *  - **零结构侵入**：sub-tab 按钮与容器全部由本文件自注入，admin.html 只加 1 行 script（§K.1 上限 3 处）；
 *  - autonomy **不预选**（§C.3⑩）：三档都不默认，必须管理员自己选；
 *  - 每个区域卡都回显「区域内已有资产（AI 不能碰这些）」，让红线在 UI 上可见（判据 P35-17）；
 *  - managed档执行必须二次确认（后端也拦，见 CONFIRM_REQUIRED）。
 *
 * API：/api/world-ai/{regions, regions/:key, regions/:key/assets, regions/:key/interactions,
 *                      regions/:key/quests, missions, missions/:id, missions/:id/{plan,run,rollback}, quests}
 * 暴露全局：window.adminWorldRegions
 */
(function () {
  'use strict';
  const API = '/api/world-ai';
  const AUTONOMIES = [
    ['managed', adminText("managed（只按我下的指令干活）", "Managed: manual requests only")],
    ['semi_autonomous', adminText("semi_autonomous（建完可自己补绿化/细节，不许拆东西）", "Semi-autonomous: add details, no removal")],
    ['autonomous', adminText("autonomous（可自己提改动提案；选它必须填授权理由）", "Autonomous: suggest changes, justification required")],
  ];

  const $ = (id) => document.getElementById(id);
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m])); }
  function msg(t, ok) {
    const el = $('awr-msg');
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
    const bad = !res.ok || j.success === false;
    if (bad) throw new Error((j && (j.error || j.reason || j.message || j.code)) || ('HTTP ' + res.status));
    return j;
  }

  let built = false;
  function build() {
    if (built) return;
    const page = $('page-ai-world-brain');
    if (!page) return;
    const bar = page.querySelector('.sub-tab') ? page.querySelector('div[style*="border-bottom"]') : null;
    if (!bar) return;   // 2a 的页面还没构建完（脚本加载顺序），下次轮询再来
    built = true;

    bar.insertAdjacentHTML('beforeend',
      ('<button class="sub-tab" id="awr-tab" onclick="switchSubTab(\'ai-world-brain\',\'awb-regions\',this)">🗺️ ' + adminLabel("区域与建设", "Regions and construction") + '</button>'));

    const wrap = document.createElement('div');
    wrap.id = 'ai-world-brain-sub-awb-regions';
    wrap.className = 'sub-page';
    wrap.style.display = 'none';
    wrap.innerHTML =
      ('<div class="awb-panel" style="margin-bottom:12px;"><h3>🆕 ' + adminLabel("新建区域（画一个矩形范围）", "Draw a new rectangular region") + '</h3>') +
        ('<div class="awb-field"><label>' + adminLabel("区域机器名 region_key（小写字母/数字/下划线，如 east_cafe_block）", "Region key (lowercase letters, digits and underscores, e.g. east_cafe_block)") + '</label>') +
          '<input type="text" id="awr-key" maxlength="60" placeholder="east_cafe_block" style="width:100%;"></div>' +
        ('<div class="awb-field"><label>' + adminLabel("区域名称", "Region name") + '</label><input type="text" id="awr-name" maxlength="120" style="width:100%;"></div>') +
        ('<div class="awb-field"><label>' + adminLabel("矩形范围（轴对齐；一期不支持多边形/旋转）", "Axis-aligned rectangle only") + '</label>') +
          '<div class="awb-inline">x <input type="number" id="awr-x" value="3000" step="1">' +
          ' z <input type="number" id="awr-z" value="3000" step="1">' +
          (' ' + adminText("宽", "Width") + ' <input type="number" id="awr-w" value="60" min="1" step="1">') +
          (' ' + adminText("深", "Depth") + ' <input type="number" id="awr-d" value="60" min="1" step="1">（' + adminText("米）", " m）") + '</div></div>') +
        ('<div class="awb-field"><label>' + adminLabel("自主度（", "Autonomy (") + '<b>' + adminLabel("不预选", "no default") + '</b>：' + adminText("每块地的松紧必须你自己决定）", "choose for each area）") + '</label>') +
          ('<select id="awr-autonomy" style="width:100%;"><option value="">' + adminText("— 请选择 —", "— Select —") + '</option>') +
          AUTONOMIES.map((a) => '<option value="' + a[0] + '">' + a[1] + '</option>').join('') + '</select></div>' +
        ('<div class="awb-field"><label>' + adminLabel("授权理由（选 autonomous 时【必填】，写清授权范围，审计用；managed/semi_autonomous 可留空）", "Authorization reason (required for autonomous mode, specify scope for audit)") + '</label>') +
          '<input type="text" id="awr-notes" maxlength="400" style="width:100%;"></div>' +
        ('<div class="awb-field"><label>' + adminLabel("网格对齐（留空=按零件自身 grid 尺寸；填 [1,0.63,1] 之类模数）", "Grid (blank for part dimensions, or use 1,0.63,1)") + '</label>') +
          ('<input type="text" id="awr-grid" placeholder="' + adminText("例如 1,0.63,1", "e.g. 1,0.63,1") + '" style="width:220px;"></div>') +
        ('<div class="awb-field"><label>' + adminLabel("预算（可留空用推荐值）", "Budget (optional)") + '</label>') +
          ('<div class="awb-inline">' + adminLabel("最多物体", "Max objects") + ' <input type="number" id="awr-maxobj" value="60" min="1">') +
          (' ' + adminText("面数上限", "Triangle limit") + ' <input type="number" id="awr-maxtris" value="40000" min="0" step="1000">') +
          (' ' + adminText("限高", "Height limit") + ' <input type="number" id="awr-maxh" value="12" min="0" step="1">（' + adminText("米）", " m）") + '</div></div>') +
        ('<button id="awr-create" style="background:var(--green);color:#08130c;font-weight:600;border:none;border-radius:8px;padding:7px 16px;cursor:pointer;">✔ ' + adminLabel("创建区域", "Create region") + '</button>') +
        '<div id="awr-msg" class="awb-msg"></div>' +
      '</div>' +
      '<div id="awr-list"></div>' +
      ('<div class="awb-panel" style="margin-top:12px;"><h3>🕹 ' + adminLabel("区域玩法（一期极简）", "Region interactions") + '</h3>') +
        ('<div class="awb-redline">' + adminText("一期仅 AI 游客（Agent）能完成采集点与引导任务；真人交互 UI 属 Phase 6，", "Only agents can collect items and complete guided tasks in this phase.")) +
        (adminText("服务端对真人一律不响应（这不是故障）。物品码本期", "Human requests are not handled yet. Item codes are ") + '<b>' + adminLabel("只登记不发放", "recorded only") + '</b>（' + adminText("Agent 没有用户行，写不进背包）。", "agents have no user inventory）.") + '</div>') +
        '<div id="awr-gameplay"></div>' +
      '</div>';
    page.appendChild(wrap);
    $('awr-create').onclick = createRegion;
  }
  async function createRegion() {
    const key = String($('awr-key').value || '').trim();
    const name = String($('awr-name').value || '').trim();
    const autonomy = $('awr-autonomy').value;
    if (!key) return msg(adminText("请先填区域机器名 region_key", "Enter a region key."));
    if (!/^[a-z0-9_]{2,60}$/.test(key)) return msg(adminText("区域机器名只能用 2~60 位【小写】字母/数字/下划线（不能用大写、中文、空格、横杠），例如 my_forest", "Use 2–60 lowercase letters, digits or underscores, e.g. my_forest."));
    if (!name) return msg(adminText("请填区域名称（显示用，可以中文）", "Enter a region name."));
    if (!autonomy) return msg(adminText("必须显式选择自主度（UI 不预选，这是刻意的）", "Select autonomy explicitly."));
    if (autonomy === 'autonomous' && !String($('awr-notes').value || '').trim()) return msg(adminText("选 autonomous（全自主）必须填「授权理由」——写清楚你授权 AI 在这块地做什么（审计追溯用，如：授权在此区域自主搭建森林景观）；若只是测试建议选 managed", "Autonomous mode requires a reason describing the authorized work. For testing, use managed mode."));
    const bx = Number($('awr-x').value), bz = Number($('awr-z').value);
    const bw = Number($('awr-w').value), bd = Number($('awr-d').value);
    if (!isFinite(bx) || !isFinite(bz)) return msg(adminText("范围起点 x/z 必须是数字", "X and Z must be numbers."));
    if (!isFinite(bw) || !isFinite(bd) || bw <= 0 || bd <= 0) return msg(adminText("宽/深必须是大于 0 的数字（区域大小，米）", "Width and depth in meters must be positive."));
    const gridRaw = String($('awr-grid').value || '').trim();
    let gridsnap = {};
    if (gridRaw) {
      const unit = gridRaw.split(',').map((x) => Number(x.trim()));
      if (unit.length < 3 || unit.some((v) => !isFinite(v) || v <= 0)) return msg(adminText("网格模数格式应为 ux,uy,uz，例如 1,0.63,1", "Use ux,uy,uz, e.g. 1,0.63,1."));
      gridsnap = { kind: 'modular', unit };
    }
    try {
      const r = await jreq('POST', API + '/regions', {
        regionKey: key, name,
        bounds: { kind: 'rect', x: bx, z: bz, width: bw, depth: bd },
        autonomy, notes: $('awr-notes').value,
        gridsnap,
        constraints: { maxObjects: Number($('awr-maxobj').value), maxTris: Number($('awr-maxtris').value), maxHeight: Number($('awr-maxh').value) },
      });
      msg(adminText("区域已创建：", "Region created: ") + r.region.region_key + ('（' + adminText("自主度", "Autonomy") + ' ') + r.region.autonomy + '）', true);
      $('awr-key').value = ''; $('awr-name').value = ''; $('awr-autonomy').value = ''; $('awr-notes').value = '';
      load();
    } catch (e) { msg(adminText("创建失败：", "Creation failed: ") + e.message); }
  }

  async function load() {
    const box = $('awr-list');
    if (!box) return;
    try {
      const r = await jreq('GET', API + '/regions');
      const regions = r.regions || [];
      renderGameplay(regions);
      if (!regions.length) { box.innerHTML = ('<div class="awb-tag">' + adminLabel("还没有区域。先在上面画一个矩形范围。", "Draw your first rectangle above.") + '</div>'); return; }
      const cards = [];
      for (const g of regions) {
        const missions = await jreq('GET', API + '/missions?regionKey=' + encodeURIComponent(g.region_key));
        cards.push(card(g, missions.missions || []));
      }
      box.innerHTML = cards.join('');
      bindCards(regions);
    } catch (e) { box.innerHTML = ('<div class="awb-tag">' + adminText("读取失败：", "Load failed: ")) + esc(e.message) + '</div>'; }
  }
  function card(g, missions) {
    const b = g.bounds || {};
    const c = g.constraints || {};
    const rows = missions.map((m) => {
      const st = m.status;
      const badge = st === 'completed' ? '<span class="awb-tag g">completed</span>'
        : st === 'failed' ? '<span class="awb-tag a">failed</span>'
          : st === 'rolled_back' ? '<span class="awb-tag">rolled_back</span>'
            : '<span class="awb-tag">' + esc(st) + '</span>';
      const stats = m.executed_stats || {};
      const tplMode = (m.constraints || {}).planMode === 'template';
      return '<div class="awb-inline" style="margin:6px 0;flex-wrap:wrap;">' +
        badge + '<b>' + esc(m.title) + '</b>' +
        (tplMode ? ('<span class="awb-tag g">' + adminLabel("模板规划", "Template planning") + '</span>') : '') +
        ('<span class="awb-tag">' + adminText("快照", "Snapshot") + ' ') + esc(m.autonomy_snapshot) + '</span>' +
        '<span class="awb-tag">' + esc(m.prompt).slice(0, 40) + '</span>' +
        (stats.objectsCreated !== undefined ? ('<span class="awb-tag">' + adminText("建了", "Built ") + ' ') + stats.objectsCreated + (' ' + adminText("件", " items") + '</span>') : '') +
        (stats.skippedByCollision ? ('<span class="awb-tag">' + adminText("换位", "Moved") + ' ') + stats.skippedByCollision + '</span>' : '') +
        // 模板路径没有"先生成方案再确认"这一步（规划与建造在一次执行里完成），故不显示该按钮
        (tplMode ? '' : '<button class="awr-btn" data-act="plan" data-region="' + esc(g.region_key) + '" data-mission="' + esc(m.id) + ('">🧭 ' + adminText("生成方案", "Generate plan") + '</button>')) +
        '<button class="awr-btn" data-act="run" data-region="' + esc(g.region_key) + '" data-mission="' + esc(m.id) + ('">▶️ ' + adminText("执行", "Run") + '</button>') +
        '<button class="awr-btn" data-act="rollback" data-region="' + esc(g.region_key) + '" data-mission="' + esc(m.id) + ('">↩️ ' + adminText("一键回滚", "Roll back") + '</button>') +
        (st === 'completed' ? '<button class="awr-btn" data-act="followup" data-region="' + esc(g.region_key) + '" data-mission="' + esc(m.id) + ('">➕ ' + adminText("再来一批", "Another batch") + '</button>') : '') +
        '<span class="awr-out" data-for="' + esc(m.id) + '"></span>' +
        '</div>';
    }).join('');
    return '<div class="awb-panel" style="margin-bottom:12px;">' +
      '<h3>🗺️ ' + esc(g.name) + ' <span class="awb-tag">' + esc(g.region_key) + '</span> ' +
      ('<span class="awb-tag a">' + adminText("自主度", "Autonomy") + ' ') + esc(g.autonomy) + '</span></h3>' +
      ('<div class="awb-field"><label>' + adminLabel("范围", "Bounds") + '</label><span class="awb-tag">x ') + num(b.x) + ' ~ ' + num2(b.x, b.width) + ' · z ' + num(b.z) + ' ~ ' + num2(b.z, b.depth) + '（' + num(b.width) + '×' + num(b.depth) + (' ' + adminText("米）", " m）") + '</span></div>') +
      ('<div class="awb-field"><label>' + adminLabel("预算", "Budget") + '</label><span class="awb-tag">' + adminText("最多", "Max ") + ' ') + num(c.maxObjects, 60) + (' ' + adminText("件 · 面数", " items · Faces ") + ' ') + num(c.maxTris, 40000) + (' · ' + adminText("限高", "Height limit") + ' ') + num(c.maxHeight, 12) + 'm</span></div>' +
      ('<div class="awb-field"><label>' + adminLabel("区域内已有资产", "Existing assets") + '</label><span class="awr-assets" data-region="') + esc(g.region_key) + ('">' + adminText("读取中…", "Loading…") + '</span></div>') +
      ('<div class="awb-field"><label>' + adminText("调整自主度（调严立即生效；执行中的委托按快照跑完）——当前：", "Adjust autonomy. Stricter rules apply immediately, running jobs finish with their snapshot. Current: ")) + esc(g.autonomy) + ('（' + adminText("下拉框改动后需点「应用」）", "select Apply after changing）") + '</label><div class="awr-inline">') +
        '<select class="awr-newauto" data-region="' + esc(g.region_key) + '">' + AUTONOMIES.map((a) => '<option value="' + a[0] + '"' + (a[0] === g.autonomy ? ' selected' : '') + '>' + a[1] + '</option>').join('') + '</select>' +
        '<button class="awr-btn" data-act="setauto" data-region="' + esc(g.region_key) + ('">' + adminText("应用", "Apply") + '</button>') +
        '<button class="awr-btn" data-act="assets" data-region="' + esc(g.region_key) + ('">' + adminText("查看人工资产", "View manual assets") + '</button>') +
        '<button class="awr-btn" data-act="del" data-region="' + esc(g.region_key) + ('">🗑 ' + adminText("删除区域", "Delete region") + '</button>') +
        '<span class="awr-out" data-for="region:' + esc(g.region_key) + '"></span>' +
      '</div></div>' +
      ('<div class="awb-field"><label>' + adminLabel("下建设委托（一句话诉求；风格/排除项可留空）", "Build request (style and exclusions optional)") + '</label>') +
        '<div class="awr-inline">' +
          '<input type="text" class="awr-prompt" data-region="' + esc(g.region_key) + ('" placeholder="' + adminText("例：盖一个有 6 张桌子的咖啡馆，带院子", "e.g. Build a six-table cafe with a courtyard") + '" style="flex:1;min-width:220px;">') +
          '<input type="text" class="awr-style" data-region="' + esc(g.region_key) + ('" placeholder="' + adminText("风格 brick_urban", "Style: brick_urban") + '" style="width:150px;">') +
          '<input type="number" class="awr-exclude" data-region="' + esc(g.region_key) + ('" placeholder="' + adminText("排除 role", "Exclude role") + '" style="width:120px;">') +
          // ★ 规划模式（M1-8 灰度开关）：legacy = 老的零件级规划；template = 让 AI 选模板/选址/朝向，
          //   坐标与件数由代码算（能出整村）。默认 legacy，不动老行为。
          // M1-11 起「模板规划」是默认（能出整村）；旧算法保留可选，随时可回滚。
          '<select class="awr-planmode" data-region="' + esc(g.region_key) + ('" title="' + adminText("规划模式", "Planner") + '">') +
            ('<option value="template" selected>' + adminText("模板规划（AI 选模板·可建村）", "Template (villages supported)") + '</option>') +
            ('<option value="legacy">' + adminText("旧算法（零件级·回滚用）", "Legacy (part level)") + '</option>') +
          '</select>' +
          '<button class="awr-btn" data-act="newmission" data-region="' + esc(g.region_key) + ('">' + adminText("＋ 新建委托", "＋ New request") + '</button>') +
        '</div></div>' +
      '<div>' + (rows || ('<div class="awb-tag">' + adminLabel("还没有委托。", "No requests yet") + '</div>')) + '</div>' +
      '</div>';
  }
  function num(v, d) { const n = Number(v); return isFinite(n) ? n : (d === undefined ? 0 : d); }
  function num2(base, w) { return num(base) + num(w); }
  function out(region, text, ok) {
    const el = document.querySelector('.awr-out[data-for="region:' + CSS.escape(region) + '"]');
    if (el) { el.textContent = text; el.style.color = ok ? 'var(--green)' : 'var(--red)'; }
  }
  function outOf(missionId, text, ok) {
    const el = document.querySelector('.awr-out[data-for="' + CSS.escape(missionId) + '"]');
    if (el) { el.textContent = text; el.style.color = ok ? 'var(--green)' : 'var(--red)'; }
  }

  async function loadAssets(regionKey) {
    const cells = document.querySelectorAll('.awr-assets[data-region="' + CSS.escape(regionKey) + '"]');
    if (!cells.length) return;
    try {
      const r = await jreq('GET', API + '/regions/' + encodeURIComponent(regionKey) + '/assets');
      const a = r.assets;
      cells.forEach((el) => {
        el.innerHTML = ('<span class="awb-tag g">' + adminText("AI 可动", "AI editable") + ' ') + a.aiCount + (' ' + adminText("件", " items") + '</span> ') +
          ('<span class="awb-tag a">' + adminText("AI 不能碰", "Protected") + ' ') + a.humanCount + (' ' + adminText("件（人工资产）", " manual items") + '</span> ') +
          '<span style="color:var(--muted);font-size:12px;">' + esc(a.notice) + '</span>';
      });
    } catch (e) {
      cells.forEach((el) => { el.textContent = adminText("读取失败：", "Load failed: ") + e.message; });
    }
  }

  function bindCards(regions) {
    regions.forEach((g) => loadAssets(g.region_key));
    document.querySelectorAll('.awr-btn').forEach((btn) => {
      btn.onclick = async () => {
        const act = btn.getAttribute('data-act');
        const region = btn.getAttribute('data-region');
        const mission = btn.getAttribute('data-mission');
        btn.disabled = true;
        try {
          if (act === 'assets') {
            const r = await jreq('GET', API + '/regions/' + encodeURIComponent(region) + '/assets');
            const names = r.assets.humanAssets.slice(0, 8).map((x) => x.name + '(' + x.type + ')').join('、');
            out(region, adminText("人工资产：", "Manual assets: ") + (names || ('（' + adminText("区域内暂无人工资产）", "no manual assets）"))), true);
          } else if (act === 'setauto') {
            const sel = document.querySelector('.awr-newauto[data-region="' + CSS.escape(region) + '"]');
            const r = await jreq('PATCH', API + '/regions/' + encodeURIComponent(region), { autonomy: sel.value });
            out(region, (adminText("已调整为", "Updated to ") + ' ') + r.region.autonomy + (adminText("，有效自主度", ", effective autonomy ") + ' ') + r.effectiveAutonomy, true);
            load();
          } else if (act === 'del') {
            if (!confirm(adminText("删除区域「", "Delete region 「") + region + adminText("」？区域内若还有 AI 产物会被拒绝（需先回滚）。", "」? Revert any AI assets first."))) return;
            const r = await jreq('DELETE', API + '/regions/' + encodeURIComponent(region));
            out(region, (adminText("已删除", "Deleted") + ' ') + r.deleted, true);
            load();
          } else if (act === 'newmission') {
            const prompt = String(document.querySelector('.awr-prompt[data-region="' + CSS.escape(region) + '"]').value || '').trim();
            if (!prompt) return out(region, adminText("请先写一句话诉求", "Describe the request first."), false);
            const style = String(document.querySelector('.awr-style[data-region="' + CSS.escape(region) + '"]').value || '').trim();
            const exclude = String(document.querySelector('.awr-exclude[data-region="' + CSS.escape(region) + '"]').value || '').trim();
            const planMode = String((document.querySelector('.awr-planmode[data-region="' + CSS.escape(region) + '"]') || {}).value || 'template');
            const constraints = {};
            if (style) constraints.style_family = style;
            if (exclude) constraints.forbid_roles = exclude.split(',').map((s) => s.trim()).filter(Boolean);
            // ★ 选哪个就写哪个（含 legacy）：界面显示与后端路径必须一致，
            //   否则「界面写着旧算法、后端却走了模板」——这种不一致最难查。
            constraints.planMode = planMode;
            if (planMode === 'template') {
              // 模板路径按 max_objects 做件数闸门；没给就沿用区域预算，避免"一单建爆"
              const mo = Number(c && c.maxObjects);
              if (mo > 0) constraints.max_objects = mo;
            }
            const r = await jreq('POST', API + '/missions', { regionKey: region, title: prompt.slice(0, 30), prompt, constraints });
            out(region, adminText("委托已建（", "Request created (") + (planMode === 'template' ? adminText("模板规划", "Template planning") : adminText("旧算法", "Legacy")) + (adminText("，快照", ", snapshot ") + ' ') + r.autonomySnapshot + '）' + (r.providerResolution && r.providerResolution.reason ? ' · ' + r.providerResolution.reason : ''), true);
            load();
          } else if (act === 'plan') {
            outOf(mission, adminText("生成中…（约 1~3 分钟，勿刷新）", "Generating… Allow 1–3 minutes without refreshing."), true);
            const r = await jreq('POST', API + '/missions/' + mission + '/plan', {});
            const blocks = (r.plan && r.plan.blocks || []);
            const parts = blocks.reduce((s, b) => s + (b.parts || []).length, 0);
            const kinds = new Set(blocks.flatMap((b) => (b.parts || []).map((p) => p.partKey))).size;
            const gap = r.plan && r.plan.intentGap ? ' ⚠' + r.plan.intentGap : '';
            outOf(mission, ('🧠 ' + adminText("我的理解：", "Interpretation: ")) + ((r.plan && r.plan.summary) || adminText("(无摘要)", "(No summary)")) + ' → ' + blocks.length + (' ' + adminText("块 /", " areas /") + ' ') + parts + (' ' + adminText("件 /", " items /") + ' ') + kinds + (' ' + adminText("种零件", " part types")) + gap + adminText("。确认无误点「执行」；不满意改诉求再点「生成方案」", ". Select Run to confirm or edit and generate again."), !gap);
          } else if (act === 'run') {
            const eff = await jreq('GET', API + '/regions/' + encodeURIComponent(region));
            const autonomy = (eff.region || {}).autonomy;
            if (autonomy === 'managed' && !confirm(adminText("当前区域自主度是 managed：这批由你手动点执行。确认开始建？", "Managed region. Start building this batch?"))) return;
            outOf(mission, adminText("执行中…", "Running…"), true);
            const r = await jreq('POST', API + '/missions/' + mission + '/run', { confirm: true, useSavedPlan: true });
            const s = r.stats || {};
            const head = (r.status === 'completed' ? ('✅ ' + adminText("完成", "Complete")) : '⚠ ' + r.status);
            const body = s.mode === 'template'
              ? ('：' + adminText("建", "Build ") + ' ') + (s.objectsCreated || 0) + (' ' + adminText("件", " items") + ' · ') + (s.buildings || 0) + (' ' + adminText("栋房 /", " buildings / ") + ' ') + (s.roads || 0) + (' ' + adminText("条路 /", " roads / ") + ' ')
                + (s.props || 0) + (' ' + adminText("组道具 · LLM", " prop groups · LLM ") + ' ') + (s.llmCalls || 0) + (' ' + adminText("轮（契约", " calls (contract ") + ' ') + ((s.template && s.template.contractTokens) || '?') + ' tokens）'
                // 失败时把原因也显示出来：只给个 INTENT_DECLINED 用户看不懂
                + (s.error ? (' · ' + adminText("失败码", "Error code ") + ' ') + s.error.code
                  + (s.error.reason ? '（' + String(s.error.reason).slice(0, 120) + '）' : '') : '')
              : ('：' + adminText("建", "Build ") + ' ') + (s.objectsCreated || 0) + (' ' + adminText("件 · 换位", " items · Moved ") + ' ') + (s.skippedByCollision || 0) + (' · ' + adminText("拒绝", "Rejected ") + ' ') + (s.denied || 0) + ' · LLM ' + (s.llmCalls || 0) + (' ' + adminText("次", " times"));
            outOf(mission, head + body, r.status === 'completed');
            load();
          } else if (act === 'followup') {
            const addendum = prompt((adminText("补充要求（AI 会读取区域内已有资产，只补差距不重复）", "Additional request. AI will avoid duplicating existing assets.") + adminText('\n例：再加 20 棵、增加几种不同的树、靠北面补一排围栏', "\ne.g. Add 20 more trees of assorted types and fence the northern edge.")));
            if (!addendum || !addendum.trim()) return;
            outOf(mission, adminText("创建补充委托…", "Creating follow-up…"), true);
            const r = await jreq('POST', API + '/missions/' + mission + '/followup', { prompt: addendum.trim() });
            const ea = (r.existingAssets || []).map((x) => x.name + '×' + x.n).join('、');
            outOf(mission, ('✅ ' + adminText("补充委托已建（已注入现有资产清单：", "Follow-up created. Existing assets: ")) + (ea || adminText("无", "None")) + ('）' + adminText("。对新委托点「生成方案」→「执行」", ". Generate and run the new plan.")), true);
            load();
          } else if (act === 'rollback') {
            if (!confirm(adminText("回滚本批 AI 产物？人工资产零影响。", "Revert this AI batch? Manual assets remain."))) return;
            const r = await jreq('POST', API + '/missions/' + mission + '/rollback', {});
            outOf(mission, (adminText("已回滚", "Reverted") + ' ') + r.rolledBack + (' ' + adminText("件", " items")), true);
            load();
          }
        } catch (e) {
          if (mission) outOf(mission, adminText("失败：", "Failed: ") + e.message, false); else out(region, adminText("失败：", "Failed: ") + e.message, false);
        } finally { btn.disabled = false; }
      };
    });
  }
  // ── 区域玩法（采集点 + 引导任务）────────────────────────────────────
  function renderGameplay(regions) {
    const box = $('awr-gameplay');
    if (!box) return;
    if (!regions.length) { box.innerHTML = ('<div class="awb-tag">' + adminLabel("先创建区域。", "Create a region first.") + '</div>'); return; }
    box.innerHTML = regions.map((g) => {
      const b = g.bounds || {};
      return '<div class="awr-inline" style="margin:6px 0;flex-wrap:wrap;">' +
        '<b>' + esc(g.region_key) + '</b>' +
        ('<span class="awb-tag">' + adminLabel("采集点坐标 x", "Collection point X") + ' <input class="awr-ix" data-region="') + esc(g.region_key) + '" value="' + num(b.x) + '" style="width:90px;"></span>' +
        '<span class="awb-tag">z <input class="awr-iz" data-region="' + esc(g.region_key) + '" value="' + num(b.z) + '" style="width:90px;"></span>' +
        '<input class="awr-ikey" data-region="' + esc(g.region_key) + ('" value="mint" placeholder="' + adminText("交互点 key", "Interaction key") + '" style="width:110px;">') +
        '<button class="awr-btn" data-act="mkinter" data-region="' + esc(g.region_key) + ('">➕ ' + adminText("添加采集点", "Add collection point") + '</button>') +
        '<button class="awr-btn" data-act="mkquest" data-region="' + esc(g.region_key) + ('">➕ ' + adminText("生成引导任务", "Create guided task") + '</button>') +
        '<span class="awr-out" data-for="region:' + esc(g.region_key) + '"></span>' +
        '</div>';
    }).join('');
    document.querySelectorAll('.awr-btn[data-act="mkinter"],.awr-btn[data-act="mkquest"]').forEach((btn) => {
      btn.onclick = async () => {
        const region = btn.getAttribute('data-region');
        btn.disabled = true;
        try {
          if (btn.getAttribute('data-act') === 'mkinter') {
            const x = Number(document.querySelector('.awr-ix[data-region="' + CSS.escape(region) + '"]').value);
            const z = Number(document.querySelector('.awr-iz[data-region="' + CSS.escape(region) + '"]').value);
            const key = String(document.querySelector('.awr-ikey[data-region="' + CSS.escape(region) + '"]').value || 'mint').trim();
            await jreq('POST', API + '/regions/' + encodeURIComponent(region) + '/interactions',
              { key, interaction_type: 'reward_grant', label: (adminText("采集点", "Collection point") + ' ') + key, position: { x, y: 0, z }, radius: 5, payload: { count: 1 } });
            out(region, adminText("采集点「", "Collection point 「") + key + adminText("」已就位（半径 5m）", "」 ready (5 m radius)"), true);
          } else {
            const r = await jreq('POST', API + '/regions/' + encodeURIComponent(region) + '/quests', { count: 3 });
            out(region, adminText("引导任务已", "Guided task ") + (r.existed ? adminText("存在（幂等）", "already exists") : adminText("创建", "created")) + '：' + r.task.title, true);
          }
        } catch (e) { out(region, adminText("失败：", "Failed: ") + e.message, false); }
        finally { btn.disabled = false; }
      };
    });
  }

  // ── 启动：等 2a 把页面与sub-tab 栏建好（脚本加载顺序不保证）─────────
  function boot() {
    // ★ build() 里任何一次抛错都不能让轮询链断掉（实测：链一断，子页永远建不出来，
    //   表现为「tab 有、容器没有」的半成品状态，很难查）。
    try {
      build();
    } catch (e) {
      console.warn('[adminWorldRegions] build 异常，将重试', e);
      built = false;
    }
    // 装 switchSubTab 补丁：点子页时自动加载本子页（与手动 load() 同一条路径）
    const orig = window.switchSubTab;
    if (typeof orig === 'function' && !window.__awrPatched) {
      window.__awrPatched = true;
      window.switchSubTab = function (page, sub, el) {
        const r = orig.apply(this, arguments);
        if (sub === 'awb-regions') {
          const w = $('ai-world-brain-sub-awb-regions');
          if (w) w.style.display = '';
          load();
        }
        return r;
      };
    }
    // ★ switchSubTab 可能比本脚本更晚出现（admin.html 内联脚本顺序不保证）——
    //   没装上补丁就继续轮询，否则子页永远不会被触发加载（3.5-2 实测踩到：列表恒为空）。
    const needMore = !built || (typeof window.switchSubTab === 'function' && !window.__awrPatched);
    if (needMore) setTimeout(boot, 200);
  }

  window.adminWorldRegions = { load, loadAssets, renderGameplay, createRegion };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
  setTimeout(boot, 1200);   // 兜底启动：脚本加载顺序异常时也能自建
})();
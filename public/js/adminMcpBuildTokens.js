/**
 * 济宁米多信息科技有限公司 版权所有
 * 管理后台 MCP 搭建。管理请求只使用现有的管理员身份，令牌明文不会存进浏览器。
 */
(function () {
  'use strict';
  if (window.adminMcpBuildTokens) return;
  const API = '/api/admin/builder-tokens', STUDIO = API + '/studio';
  const example = () => adminText("先检查附近已有建筑和空地。用本地模型设计一座临水茶庭，入口朝向主路，两侧种竹，亭子前留出 3 米宽的通道。所有摆放都放进同一个草稿，套件和组合使用 publish=false。请给我草稿编号、改动清单和可能的碰撞位置，等我审阅后再发布。不要改天空、地形或玩法。", "Inspect nearby buildings and empty land. Use local models to design a waterside tea garden facing the main road, bamboo on both sides and a 3 m walkway in front of the pavilion. Use one draft with publish=false for kits and groups. Send the draft ID, changes and possible collisions. Wait for my approval before publishing. Leave sky, terrain and gameplay unchanged.");
  const scopeNames = {
    get 'world:observe'() { return adminText("世界概况", "World overview"); }, get 'world:read'() { return adminText("读取对象与记录", "Read objects and history"); }, get 'world:build'() { return adminText("编辑草稿", "Edit drafts"); },
    get 'world:assets'() { return adminText("搜索与导入资产", "Find and import assets"); }, get 'world:view'() { return adminText("读取视角与截图", "View camera and screenshots"); },
    get 'world:publish'() { return adminText("发布与直接生效", "Publish and apply"); }, get 'world:rollback'() { return adminText("撤回草稿", "Roll back drafts"); },
  };
  const scopes = Object.keys(scopeNames);
  const stages = { get open() { return adminText("待审阅", "In review"); }, get expired() { return adminText("已过期", "Expired"); }, get published() { return adminText("已发布", "Published"); }, get rolledback() { return adminText("已撤回", "Reverted"); }, get rolled_back() { return adminText("已撤回", "Reverted"); } };
  const changes = { get create() { return adminText("新增", "Add"); }, get modify() { return adminText("修改", "Change"); }, get delete() { return adminText("删除", "Delete"); }, get context() { return adminText("周边", "Nearby"); }, get unknown() { return adminText("其他", "Other"); } };
  const toolLabels = {
    get object_place() { return adminText("摆放模型", "Place model"); }, get object_move() { return adminText("移动", "Move"); }, get object_scale() { return adminText("缩放", "Scale"); }, get object_rotate() { return adminText("旋转", "Rotate"); },
    get object_describe() { return adminText("对象描述", "Object description"); }, get object_update() { return adminText("属性调整", "Properties"); }, get object_delete() { return adminText("移除对象", "Remove object"); },
    get model_describe() { return adminText("模型描述", "Model description"); }, get portal_create() { return adminText("传送门", "Portal"); }, get npc_spawn() { return adminText("添加 NPC", "Add NPC"); },
    get group_create() { return adminText("新建编组", "Create group"); }, get group_transform() { return adminText("调整编组", "Transform group"); }, get group_clone() { return adminText("复制编组", "Duplicate group"); },
    get object_style() { return adminText("样式与音效", "Style and audio"); }, get create_interaction() { return adminText("添加调查点", "Add inspection point"); },
  };
  const paths = {
    cube: 'M12 2 2.8 7.2v9.6L12 22l9.2-5.2V7.2L12 2ZM3 7.4l9 5.2 9-5.2M12 13v9M7.5 4.6l9 5.2',
    refresh: 'M20 10a8.2 8.2 0 1 0-1.7 7M20 4v6h-6',
    close: 'M6 6l12 12M18 6 6 18',
    copy: 'M9 9h11v12H9zM15 6V3H4v12h2',
    target: 'M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0M12 1v6m0 10v6M1 12h6m10 0h6',
    arrow: 'M4 12h16m-6-6 6 6-6 6',
  };
  const icon = name => `<svg fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" width="17" height="17" viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
  const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const date = t => t && Number.isFinite(Date.parse(t)) ? new Date(t).toLocaleString(window.i18n?.getCurrentLocale?.() || 'zh-CN', { hour12: false }) : '—';
  const badge = s => `<span class="mbp-badge mbp-${esc(s)}">${esc(stages[s] || changes[s] || s)}</span>`;
  const summary = s => `${adminText("新增", "Add")} ${+s?.create || 0} · ${adminText("修改", "Change")} ${+s?.modify || 0} · ${adminText("删除", "Delete")} ${+s?.del || 0}`;
  const dataID = d => encodeURIComponent(d.id);
  const draftName = d => d.label || ((adminText("草稿", "Draft") + ' ') + String(d.id).slice(0, 8));
  const scopeLabel = key => scopeNames[key] || key;
  const $ = (box, sel) => box.querySelector(sel);
  const $$ = (box, sel) => [...box.querySelectorAll(sel)];

  async function jreq(method, url, body) {
    const opts = { method, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout?.(45000), headers: { Authorization: 'Bearer ' + (localStorage.getItem('adminToken') || '') } };
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body);
    }
    const r = await fetch(url, opts);
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || j.ok === false) throw new Error(j?.error || j?.message || ((adminText("请求失败 HTTP", "Request failed HTTP") + ' ') + r.status));
    return j;
  }

  async function copyText(value, btn) {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
    } catch (_) {
      const input = document.createElement('textarea');
      input.value = value; btn.parentElement.appendChild(input); input.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } finally { input.remove(); }
      if (!ok) { alert(adminText("复制失败，请手动选择文本。", "Copy failed. Select the text manually.")); return; }
    }
    if (btn.dataset.copied) return;
    const previous = btn.innerHTML;
    btn.dataset.copied = 'yes'; btn.textContent = adminText("已复制", "Copied");
    setTimeout(() => { btn.innerHTML = previous; delete btn.dataset.copied; }, 1300);
  }

  // The center owns the dialog, navigation and administrator session. Dispose the
  // preview (including its WebGL renderer) before switching views or closing it.
  function install() {
    const root = document.createElement('div');
    root.id = 'mbp-root';
    const main = document.createElement('div');
    main.className = 'mbp-body';
    root.append(main);
    let page = 'drafts', generation = 0, chosen, controller, busy = false, host, meta;

    function clearView() {
      ++generation;
      controller?.abort();
      controller = null;
      main.replaceChildren();
      main.scrollTop = 0;
    }
    function detach() {
      clearView();
      root.remove();
    }
    function render(container, next, center) {
      host = center;
      meta = center.meta;
      page = next;
      root.lang = adminText('zh-CN', 'en');
      container.append(root);
      return refresh();
    }

    async function runAction(method, url, body, success) {
      if (busy || !root.isConnected) return;
      busy = true;
      host.message();
      host.lock(true);
      try {
        const data = await jreq(method, url, body);
        host.message(data.message || success);
        await refresh();
      } catch (err) {
        host.message(err.message + adminText("。请刷新核对当前状态。", ". Refresh to verify status."), true);
      } finally {
        busy = false;
        host.lock(false);
      }
    }

    async function refresh() {
      if (!root.isConnected) return;
      clearView();
      const current = generation;
      main.innerHTML = '<div class="mbp-empty">' + adminLabel("正在读取…", "Loading…") + '</div>';
      try {
        if (page === 'buildSettings') {
          const [settings, tokens] = await Promise.all([jreq('GET', API + '/settings'), jreq('GET', API)]);
          if (current === generation) showSettings(settings, tokens.tokens || []);
          return;
        }
        const data = await jreq('GET', STUDIO + (page === 'missions' ? '/missions' : '/drafts?limit=30'));
        if (current !== generation) return;
        if (page === 'missions') showMissions(data.missions || []);
        else showDrafts(data.drafts || [], current);
      } catch (error) {
        if (current !== generation) return;
        main.innerHTML = '<div class="mbp-empty">' + esc(error.message) + '<button type="button">' + adminLabel("重试", "Retry") + '</button></div>';
        $(main, 'button').onclick = () => refresh();
      }
    }

    function showMissions(missions) {
      const types = { create_building: adminText("自动生成", "Automatic"), create_procedural_building: adminText("程序化建筑", "Procedural"), assemble_building: adminText("零件装配", "Assembly") };
      const states = { draft: adminText("待确认", "Pending"), running: adminText("执行中", "In progress"), completed: adminText("已完成", "Complete"), failed: adminText("执行失败", "Failed"), cancelled: adminText("已取消", "Cancelled"), pending: adminText("等待进一步审批", "Awaiting further approval") };
      const pending = missions.filter(m => m.status === 'draft').length;
      const warning = adminText("建筑委托独立于场景草稿。批准后将按方案执行，无法通过撤回草稿移除建筑。", "Building requests are independent of scene drafts. Approved builds cannot be removed by reverting a draft.");
      const cards = missions.map(m => {
        const { tool, args = {}, detail = {} } = m.plan || {};
        const type = types[tool] || tool || adminText("建筑", "Building");
        const region = m.region_key || args.regionId || adminText("未指定", "Unspecified");
        const location = 'X ' + (args.x ?? '—') + ' · Z ' + (args.z ?? '—');
        const size = detail.footprint ? detail.footprint.width + ' × ' + detail.footprint.depth + (' ' + adminText("米", " m"))
          : detail.parts != null ? detail.parts + (' ' + adminText("个部件", " parts")) : '';
        const result = m.executed_stats;
        const stage = m.status === 'completed' && result?.approvalId ? 'pending' : m.status;
        const color = { draft: 'open', completed: 'published', failed: 'delete', pending: 'modify', running: 'modify' }[stage] || 'context';
        return `<article class="mbp-slab mbp-mission">
          <div class="mbp-spread">
            <div class="mbp-row"><span class="mbp-badge mbp-${color}">${esc(states[stage] || stage)}</span><h3>${esc(m.title || type)}</h3></div>
            <small>${esc(date(m.created_at))}</small>
          </div>
          <div class="mbp-mission-facts">
            <span>${adminLabel("区域", "Region")} <b>${esc(region)}</b></span><span>${adminLabel("点位", "Location")} <b>${esc(location)}</b></span>
            <span>${adminLabel("类型", "Type")} <b>${esc(type)}</b></span>${size ? ('<span>' + adminLabel("规模", "Scale") + ' <b>') + esc(size) + '</b></span>' : ''}
          </div>
          <div class="mbp-muted">${adminLabel("委托编号", "Request ID")} <code>${esc(m.id)}</code></div>
          <details><summary>${adminLabel("方案参数与选址检查 · JSON", "Parameters and site checks · JSON")}</summary><pre>${esc(JSON.stringify(m.plan, null, 2))}</pre></details>
          ${result && Object.keys(result).length ? `<details open><summary>${adminLabel("执行结果", "Result")}</summary><pre>${esc(JSON.stringify(result, null, 2))}</pre></details>` : ''}
          ${m.status === 'draft' ? `<div class="mbp-row">
            <button type="button" data-decision="cancel" class="mbp-danger">${adminLabel("取消委托", "Cancel request")}</button>
            <button type="button" data-decision="approve" class="mbp-primary">${adminLabel("批准并执行", "Approve and execute")}</button></div>` : ''}
        </article>`;
      });
      main.innerHTML = `<div class="mbp-stack mbp-missions">
        <div class="mbp-spread"><h3>${adminText("近期建筑委托", "Recent building requests")} · ${missions.length}</h3><span class="mbp-muted">${pending} ${adminText("份待确认", " pending")}</span></div>
        <p class="mbp-alert">${warning}</p>
        ${cards.join('') || `<div class="mbp-empty">${icon('cube')}<h3>${adminLabel("暂无建筑委托", "No requests yet")}</h3>
          <p>${adminLabel("AI 向需要审核的区域提交建筑方案后，你可以在这里检查选址、查看参数并决定是否执行。", "Review site and parameters here when an AI submits plans to a moderated region.")}</p>
          <p>${adminLabel("普通模型摆放请在「草稿审阅」中查看。", "See Review drafts for regular model placements.")}</p></div>`}
      </div>`;
      $$(main, '.mbp-mission').forEach((card, i) => {
        const m = missions[i];
        $$(card, '[data-decision]').forEach(btn => {
          btn.onclick = () => {
            if (busy || m.status !== 'draft') return;
            const action = btn.dataset.decision, approve = action === 'approve';
            const args = m.plan?.args || {};
            const lines = [
              approve ? adminText("确认批准并执行建筑委托？", "Approve and execute this request?") : adminText("确认取消建筑委托？", "Cancel this request?"),
              meta.textContent, m.title, (adminText("委托编号", "Request ID") + ' ') + m.id,
              (adminText("类型", "Type") + ' ') + (types[m.plan?.tool] || m.plan?.tool),
              (adminText("区域", "Region") + ' ') + (m.region_key || args.regionId || adminText("未指定", "Unspecified")),
              (adminText("点位 X", "Location X") + ' ') + (args.x ?? '—') + ' · Z ' + (args.z ?? '—'),
              approve ? warning : adminText("取消后该方案将不再执行，需要重新提交。建筑委托独立于场景草稿。", "Cancelled plans must be resubmitted. Building requests are independent of drafts."),
            ];
            if (!confirm(lines.filter(Boolean).join('\n'))) return;
            runAction('POST', STUDIO + '/missions/' + dataID(m) + '/' + action,
              { confirm: true, plan: m.plan }, approve ? adminText("已批准建筑委托", "Request approved") : adminText("已取消建筑委托", "Request cancelled"));
          };
        });
      });
    }

    function showDrafts(drafts, current) {
      if (!drafts.length) {
        main.innerHTML = `<div class="mbp-empty">${icon('cube')}<h3>${adminLabel("暂无搭建草稿", "No drafts yet")}</h3>
          <p>${adminLabel("连接 AI 后，复制下面的要求开始第一次搭建。", "Connect AI and copy this example to start building.")}</p>
          <p class="mbp-prompt">${esc(example())}</p>
          <div class="mbp-row"><button class="mbp-copy" type="button">${adminLabel("复制示例", "Copy example")}</button><button class="mbp-primary" type="button">${adminText("连接 AI", "Connect AI")} ${icon('arrow')}</button></div></div>`;
        $(main, '.mbp-copy').onclick = e => copyText(example(), e.currentTarget);
        $(main, '.mbp-primary').onclick = () => host.open('connect');
        return;
      }
      main.innerHTML = `
        <div class="mbp-review">
          <aside class="mbp-rail">
            <div class="mbp-spread"><h3>${adminLabel("最近草稿", "Recent drafts")}</h3><span class="mbp-muted">${drafts.length} ${adminText("份", drafts.length === 1 ? "draft" : "drafts")}</span></div>
            <div class="mbp-history">${drafts.map(d => `
              <button type="button" title="${esc(d.id)}">
                <span class="mbp-spread">${badge(d.status)}<span>${Number(d.op_count) || 0} ${adminText("项", +d.op_count === 1 ? "change" : "changes")}</span></span>
                <strong>${esc(draftName(d))}</strong>
                <small>${esc(date(d.created_at))}</small>
              </button>`).join('')}</div>
          </aside>
          <section class="mbp-details" aria-label="${adminText("草稿详情", "Draft details")}"></section>
        </div>`;
      const buttons = $$(main, '.mbp-history button');
      const details = $(main, '.mbp-details');
      async function choose(d) {
        controller?.abort();
        controller = new AbortController();
        const signal = controller.signal;
        chosen = d.id;
        buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(drafts[i] === d)));
        details.innerHTML = ('<div class="mbp-empty">' + adminLabel("正在读取操作记录…", "Loading changes…") + '</div>');
        details.scrollTop = 0;
        try {
          const info = await jreq('GET', STUDIO + '/drafts/' + dataID(d));
          if (!signal.aborted && generation === current) showDetail(details, info, signal);
        } catch (e) {
          if (!signal.aborted) details.innerHTML = ('<div class="mbp-empty">' + adminText("无法读取详情，", "Could not load details, ")) + esc(e.message) + '</div>';
        }
      }
      buttons.forEach((button, i) => { button.onclick = () => choose(drafts[i]); });
      const initial = drafts.find(d => d.id === chosen) || drafts.find(d => d.status === 'open' && +d.op_count) ||
        drafts.find(d => d.status === 'published' && +d.op_count) || drafts[0];
      choose(initial);
      const selected = buttons[drafts.indexOf(initial)];
      const list = selected.parentElement;
      list.scrollTop = selected.offsetTop - list.offsetTop;
      list.scrollLeft = selected.offsetLeft - list.offsetLeft;
    }

    function showDetail(box, data, signal) {
      const { draft: d, rows = [], objects = [], revision } = data;
      const count = rows.reduce((n, r) => n + (r.warnings?.length || 0), 0);
      const actions = d.status === 'published' ? ['rollback'] : d.status === 'open' ? ['rollback', 'publish'] : [];
      const verbs = { publish: adminText("发布草稿", "Publish draft"), rollback: d.status === 'open' ? adminText("作废草稿", "Discard draft") : adminText("撤回发布", "Roll back publication") };
      const timing = d.published_at ? (adminText("发布于", "Published ") + ' ') + date(d.published_at) : d.status === 'open' ? (adminText("到期", "Expires ") + ' ') + date(d.expires_at) : (adminText("创建于", "Created ") + ' ') + date(d.created_at);
      const bySeq = new Map(), memberCounts = new Map();
      const points = objects.filter(o => o.kind !== 'context' && Number.isFinite(o.x) && Number.isFinite(o.z));
      const middle = axis => {
        const values = points.map(o => o[axis]);
        return ((Math.max(...values) + Math.min(...values)) / 2).toFixed(1);
      };
      const coordinates = points.length ? 'X ' + middle('x') + '  Z ' + middle('z') : '';
      for (const obj of objects) {
        if (obj.seq == null) continue;
        const key = String(obj.seq);
        if (!bySeq.has(key)) bySeq.set(key, obj);
        memberCounts.set(key, (memberCounts.get(key) || 0) + 1);
      }
      box.innerHTML = `
        <div class="mbp-spread mbp-detail-head">
          <div><div class="mbp-row"><h3>${esc(draftName(d))}</h3>${badge(d.status)}</div>
          <div class="mbp-muted">${esc(timing)} · ${esc(summary(data.summary || d.summary))}</div></div>
          <div class="mbp-row">${actions.map(a => `<button type="button" data-action="${a}" class="${a === 'publish' ? 'mbp-primary' : 'mbp-danger'}" ${!revision || (a === 'publish' && !rows.length) ? 'disabled' : ''}>${verbs[a]}</button>`).join('')}</div>
        </div>
        <div class="mbp-id"><code>${esc(d.id)}</code><button type="button" title="${adminText("复制草稿编号", "Copy draft ID")}" aria-label="${adminText("复制草稿编号", "Copy draft ID")}">${icon('copy')}</button>
          ${coordinates ? `<button class="mbp-coords" type="button" title="${adminText("复制中心坐标", "Copy center coordinates")}">${adminText("布局中心", "Layout center")}　${coordinates}　${icon('copy')}</button>` : ''}
        </div>
        ${objects.length ? `<div class="mbp-preview">
          <div class="mbp-canvas"></div>
          <div class="mbp-angles">${Object.entries(window.AdminMcpDraftViewer.views).map(([k,v]) => `<button type="button" data-camera="${k}" aria-pressed="${k === 'free'}">${v}</button>`).join('')}</div>
          <div class="mbp-selection" hidden></div>
          <div class="mbp-models" role="status">${adminLabel("正在准备 3D 预览…", "Preparing 3D preview…")}</div>
        </div>
        <div class="mbp-spread mbp-preview-caption"><span>${adminLabel("只读预览 · 拖动旋转，滚轮或双指缩放", "Read-only preview · Drag to rotate, scroll or pinch to zoom")}</span>
        <span class="mbp-legend">${['create', 'modify', 'delete', 'context'].map(k => badge(k)).join('')}</span></div>
        <div class="mbp-muted mbp-hint">${adminLabel("仅展示空间布局，地面为参考网格，入口和玩家视角由布局估算。色块代表未加载的模型或交互点。", "Layout only. Ground is a grid. Entrance and player views are estimates. Blocks mark unloaded models or interactions.")}</div>
        ${data.partial ? ('<div class="mbp-alert">' + adminLabel("附近对象较多，仅显示部分周边环境。", "Only some nearby objects are shown.") + '</div>') : ''}`
        : ('<div class="mbp-slab">' + adminLabel("没有可预览的空间对象，请检查下方操作。", "No spatial objects to preview. Review changes below.") + '</div>')}
        <div class="mbp-spread mbp-ops-title"><h3>${adminText("操作明细", "Changes")} · ${rows.length}</h3>
          ${count ? `<label class="mbp-alert"><input type="checkbox"> ${adminText("仅看提醒（", "Warnings only (")}${count}）</label>` : ''}</div>
        <div class="mbp-ops">${rows.map(row => {
          const obj = bySeq.get(String(row.seq)), members = memberCounts.get(String(row.seq));
          const title = members > 1 ? [obj.groupName, members + (' ' + adminText("件", " items"))].filter(Boolean).join(' · ') : obj?.name;
          return `<div class="mbp-op">
            <div class="mbp-spread"><span class="mbp-row">${badge(row.kind)}<b>${esc(row.seq)}. ${esc(toolLabels[row.tool] || row.tool)}</b>
            ${title ? '<span>' + esc(title) + '</span>' : ''}</span>
            ${obj ? `<button type="button" title="${adminText("在预览中定位对象", "Locate object in preview")}" class="mbp-locate" data-seq="${esc(row.seq)}">${icon('target')}${adminText("定位", "Locate")}</button>` : ''}</div>
            ${row.before ? '<div class="mbp-before">' + esc(row.before) + '</div>' : ''}
            ${row.before || !obj ? '<div class="mbp-after">' + esc(row.after) + '</div>' : ''}
            ${obj && members === 1 ? '<div class="mbp-muted">' + esc(['X','Y','Z'].map(k => k + ' ' + Number(obj[k.toLowerCase()]).toFixed(2)).join('　')) + '</div>' : ''}
            ${(row.warnings || []).map(w => `<div class="mbp-alert">${esc(w)}</div>`).join('')}
          </div>`;
        }).join('') || ('<p class="mbp-muted">' + adminLabel("此草稿尚无操作。", "No changes yet.") + '</p>')}</div>`;

      $(box, '.mbp-id button').onclick = e => copyText(d.id, e.currentTarget);
      if (coordinates) $(box, '.mbp-coords').onclick = e => copyText(coordinates, e.currentTarget);
      $$(box, '[data-action]').forEach(btn => {
        btn.onclick = () => {
          const action = btn.dataset.action, verb = verbs[action];
          const effect = action === 'publish' ? adminText("以上更改将写入当前世界。", "This applies the changes to the current world.") : d.status === 'open' ? adminText("作废后将无法继续编辑。", "Discarded drafts cannot be edited.") : adminText("撤回会修改当前世界，可能影响后续改动。", "Rolling back changes the current world and may affect later edits.");
          if (!confirm([verb + '？', meta.textContent, draftName(d), d.id, summary(data.summary || d.summary),
            count ? (adminText("仍有", "There are ") + ' ') + count + (' ' + adminText("条提醒。", " warnings.")) : '', effect, adminText("天空、地形、玩法和世界大脑的建筑及区域操作独立生效，不随草稿撤回。", "Sky, terrain, gameplay, World Brain buildings and regions are independent of draft rollback.")].filter(Boolean).join('\n'))) return;
          runAction('POST', STUDIO + '/drafts/' + dataID(d) + '/' + action, { revision, confirm: true }, verb + adminText("成功", "Success"));
        };
      });
      const ops = $$(box, '.mbp-op');
      if (count) $(box, '.mbp-alert input').onchange = e => {
        ops.forEach((op, i) => { op.hidden = e.target.checked && !rows[i].warnings?.length; });
      };
      if (!objects.length) return;
      const host = $(box, '.mbp-canvas'), label = $(box, '.mbp-models'), selected = $(box, '.mbp-selection');
      const cameras = $$(box, '[data-camera]');
      const notice = (text, warning) => { label.textContent = text; label.classList.toggle('mbp-alert', !!warning); };
      function mark(o) {
        selected.hidden = !o;
        selected.textContent = o ? [o.groupName, o.name || o.id, [o.x, o.y, o.z].map(v => Number(v).toFixed(1)).join(' / ')].filter(Boolean).join(' · ') : '';
        ops.forEach((op, i) => op.classList.toggle('mbp-selected', !!o && String(o.seq) === String(rows[i].seq)));
      }
      const ready = window.AdminMcpDraftViewer.mount(host, objects, {
        signal, notice, onPick: mark, fallback() {
          $(box, '.mbp-angles').hidden = true;
          $(box, '.mbp-preview-caption span').textContent = adminText("俯视位置图 · 点击色点选择对象", "Top view · Select objects by colored dots");
        },
      }).catch(() => notice(adminText("无法预览此草稿，请核对操作明细。", "Preview unavailable. Check the changes."), true));
      cameras.forEach(btn => {
        btn.onclick = async () => {
          const viewer = await ready;
          if (!viewer || signal.aborted) return;
          cameras.forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
          mark(null); viewer.setView(btn.dataset.camera);
        };
      });
      $$(box, '.mbp-locate').forEach(btn => {
        btn.onclick = async () => {
          const viewer = await ready;
          if (!viewer || signal.aborted) return;
          viewer.focus(btn.dataset.seq); mark(bySeq.get(btn.dataset.seq));
          host.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        };
      });
    }

    function showSettings(settings, list) {
      const local = settings.mode === 'local';
      const sources = [...(settings.asset_sources || [])];
      for (const id of ['local', 'polyfork']) if (!sources.some(s => s.id === id)) sources.push({ id, enabled: false });
      main.innerHTML = `<div class="mbp-stack mbp-missions">
            <section class="mbp-slab">
              <h3>${adminLabel("资产来源", "Asset source")}</h3>
              <div class="mbp-row">${sources.map(s => `<label><input type="checkbox" id="mbp-src-${esc(s.id)}" ${s.enabled ? 'checked' : ''}> ${s.id === 'local' ? adminText("本地模型库", "Local assets") : s.id === 'polyfork' ? adminText("Polyfork 在线库", "Polyfork online") : esc(s.id)}</label>`).join('')}</div>
              <p>${adminLabel("在线搜索和导入须遵守 Polyfork 授权条款，禁止再分发原始模型文件。", "Online search and import require compliance with Polyfork licensing. Do not redistribute original models.")}</p>
            </section>
        <section class="mbp-slab">
          <h3>${adminLabel("旧版搭建接口", "Legacy builder endpoint")}</h3>
          <p>${adminLabel("以下设置仅影响旧版独立搭建接口。新连接已包含搭建与动作，无需另开此接口或创建另一把密钥。", "These settings affect only the legacy builder endpoint. Unified connections already include building and motion tools without a second key.")}</p>
          <label><input id="mbp-enabled" type="checkbox" ${local || settings.mcp_build_enabled ? 'checked' : ''} ${local ? 'disabled' : ''}>
            ${local ? adminText("旧版接口在本地模式自动开启", "The legacy endpoint is always on in local mode") : adminText("启用旧版独立搭建接口", "Enable legacy builder endpoint")}</label>
          <h3>${adminLabel("旧版搭建令牌", "Legacy builder tokens")}</h3>
          <div class="mbp-token-list"></div>
        </section>
      </div>`;
      function save(input, patch) {
        const old = !input.checked;
        input.checked = old;
        runAction('PUT', API + '/settings', patch, adminText("连接设置已更新", "Connection settings updated"));
      }
      $(main, '#mbp-enabled').onchange = e => save(e.target, { mcp_build_enabled: e.target.checked });
      $$(main, '[id^="mbp-src-"]').forEach((box, idx) => {
        box.onchange = () => {
          if (box.checked && sources[idx].id === 'polyfork' &&
            !confirm(adminText("启用在线模型搜索和导入？请确认已了解并接受 Polyfork 授权条款。", "Enable online model search and import? Confirm you accept the Polyfork license."))) {
            box.checked = false; return;
          }
          save(box, { asset_sources: sources.map((s, i) => i === idx ? { ...s, enabled: box.checked } : s) });
        };
      });
      const box = $(main, '.mbp-token-list');
      box.innerHTML = list.map((t, i) => {
        const valid = t.status === 'active' && (!t.expires_at || Date.parse(t.expires_at) > Date.now());
        const state = valid ? adminText("有效", "Active") : t.status === 'active' ? adminText("已过期", "Expired") : adminText("已吊销", "Revoked");
        const permissions = Array.from(t.scopes || []);
        if (t.role === 'owner' && !permissions.includes('world:publish') &&
            scopes.filter(k => k !== 'world:publish').every(k => permissions.includes(k))) {
          permissions.push('world:publish');
        }
        return `<article class="mbp-token">
          <div class="mbp-spread"><div class="mbp-row"><b>${esc(t.name)}</b><span class="${valid ? 'mbp-ok' : 'mbp-muted'}">${state}</span></div>
            ${valid ? `<button type="button" data-index="${i}" class="mbp-danger">${adminText("吊销", "Revoke")}</button>` : ''}</div>
          <code>${esc(t.token_prefix)}… · ${esc(t.role)}</code>
          <p>${esc(permissions.map(scopeLabel).join(' · '))}</p>
          <div class="mbp-muted">${adminText("最后使用", "Last used")} ${esc(date(t.last_used_at))}<br>${adminText("有效期至", "Expires")} ${t.expires_at ? esc(date(t.expires_at)) : adminText("长期", "Permanent")}</div>
        </article>`;
      }).join('') || ('<p>' + adminLabel("尚未创建令牌。", "No tokens yet.") + '</p>');
      $$(box, '[data-index]').forEach(btn => {
        btn.onclick = () => {
          const t = list[+btn.dataset.index];
          if (!confirm(adminText("确定吊销「", "Revoke 「") + t.name + adminText("」？使用此令牌的客户端将立即失去访问权限。", "」? Clients using this token will lose access immediately."))) return;
          runAction('POST', API + '/' + dataID(t) + '/revoke', undefined, adminText("令牌已吊销", "Token revoked"));
        };
      });
    }

    // Keep old integrations pointing to the corresponding tab, never a second dialog.
    window.adminMcpBuildTokens = {
      render, detach,
      open: () => window.adminMcpCenter?.open('drafts'),
      close: () => window.adminMcpCenter?.close(),
      refresh: () => root.isConnected && window.adminMcpCenter?.refresh(),
      _diag: () => ({ installed: true, panelVisible: root.isConnected, page }),
    };
  }

  install();
})();

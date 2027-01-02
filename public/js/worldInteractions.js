/**
 * 主世界的玩法面板、任务追踪和 F 键交互。
 * 济宁米多信息科技有限公司 版权所有 · 888@miduo100.com / 15660440944
 * 只展示后台已发布的任务。位置用于指路和触发检查，进度以服务器判定为准。
 */
(function () {
  'use strict';

  const VERSION = 'tasks-2';
  const POLL_MS = 2000;
  const EVAL_MIN_GAP_MS = 1400;
  const PROMPT_RADIUS = 30;
  const state = {
    started: false, lastPollAt: 0, lastEvalAt: 0, polling: false, pollAgain: false, loaded: false,
    nearby: [], nearest: null, tasks: [], mine: [], activities: [],
    panelOpen: false, tab: 'tasks', tracked: null, lastResult: null, errors: 0,
    interacting: false, busy: false, loadError: false, revision: 0,
  };
  const tr = (zh, en) => PlayerText.locale() === 'en-US' ? en : zh;
  const homeNotice = data => data.pending
    ? tr('已存当地，等待同步到家园。', 'Saved here. Delivery to your home inventory is pending.')
    : data.sentHome ? tr('已存入家园和当地背包。', 'Saved at home and in this world.') : '';
  const taskText = value => esc(PlayerText.content('task', value));
  const step = task => task.objectives[task.objective_index];
  const active = task => task.status === 'active' && step(task);
  const rewardPending = task => task.status === 'completed' && task.reward && !task.reward_granted;
  const tracked = task => String(task.id) === state.tracked;
  const distance = (pos, obj) => Math.hypot(pos.x - obj.x, pos.z - obj.z);
  const inRange = (pos, obj) => pos && distance(pos, obj) <= obj.radius;

  let promptEl, panelEl, toastEl, fab, tracker, listEl, codeEl;
  let lastListKey = '';
  let guides = [];

  function ensureDom() {
    promptEl = document.createElement('button');
    promptEl.id = 'wi-prompt';
    promptEl.type = 'button';
    promptEl.hidden = true;
    promptEl.addEventListener('click', e => { e.stopPropagation(); doInteract(); });

    toastEl = document.createElement('div');
    toastEl.id = 'wi-toast';
    toastEl.hidden = true;
    toastEl.setAttribute('role', 'status');
    toastEl.addEventListener('click', () => { toastEl.hidden = true; });

    fab = document.createElement('button');
    fab.id = 'wi-fab';
    fab.innerHTML = '<span class="wpb-icon" aria-hidden="true">🎮 </span><span></span>';
    PlayerText.bind(fab.lastElementChild, '玩法 (T)');
    fab.setAttribute('aria-controls', 'wi-panel');
    fab.setAttribute('aria-expanded', 'false');
    fab.addEventListener('click', togglePanel);

    tracker = document.createElement('div');
    tracker.id = 'wi-tracker';
    tracker.hidden = true;
    tracker.innerHTML = '<button type="button" class="wi-target"><strong></strong><span></span></button>' +
      '<button type="button" class="wi-close">×</button>';
    tracker.firstElementChild.onclick = () => { state.tab = 'tasks'; togglePanel(); listEl.scrollTop = 0; };
    tracker.lastElementChild.onclick = () => { state.tracked = null; tracker.hidden = true; };

    // 面板结构只建一次，刷新列表或切换语言时不打断兑换码输入。
    panelEl = document.createElement('section');
    panelEl.id = 'wi-panel';
    panelEl.hidden = true;
    panelEl.setAttribute('aria-labelledby', 'wi-title');
    panelEl.innerHTML =
      '<header><h2 id="wi-title"></h2><button class="wi-close" data-action="close">×</button></header>' +
      '<nav><button data-tab="tasks"></button><button data-tab="activities"></button><button data-tab="redeem"></button></nav>' +
      '<div id="wi-list"></div>' +
      '<form id="wi-redeem" hidden><label for="wi-code"></label><input id="wi-code" autocomplete="off" spellcheck="false"><button></button></form>';
    listEl = panelEl.querySelector('#wi-list');
    codeEl = panelEl.querySelector('#wi-code');
    panelEl.addEventListener('click', panelClick);
    codeEl.addEventListener('keydown', e => e.stopPropagation());
    panelEl.querySelector('form').onsubmit = e => { e.preventDefault(); redeem(); };
    document.body.append(promptEl, toastEl, fab, tracker, panelEl);
    window.uiControlManager?.applyControl?.('wi_fab', fab);
    localize();
    window.addEventListener('resize', placePanel);
    window.visualViewport?.addEventListener('resize', placePanel);
    if (window.ResizeObserver) new ResizeObserver(placePanel).observe(panelEl);
    window.addEventListener('genesis:locale', () => {
      lastListKey = '';
      localize();
      renderPanel();
      updateGuidance(myPos());
    });
  }

  function localize() {
    panelEl.querySelector('#wi-title').textContent = tr('玩法', 'Activities');
    panelEl.querySelector('[data-tab="tasks"]').textContent = tr('任务', 'Quests');
    panelEl.querySelector('[data-tab="activities"]').textContent = tr('活动', 'Events');
    panelEl.querySelector('[data-tab="redeem"]').textContent = tr('兑换码', 'Redeem');
    panelEl.querySelector('label').textContent = tr('输入兑换码', 'Enter your code');
    codeEl.placeholder = PlayerText.t('粘贴兑换码（AI 赠送/活动奖励）');
    panelEl.querySelector('form button').textContent = PlayerText.t('兑入背包');
    panelEl.querySelector('.wi-close').title = PlayerText.t('关闭 (T)');
    tracker.lastElementChild.title = tr('停止追踪', 'Stop tracking');
    for (const button of [panelEl.querySelector('.wi-close'), tracker.lastElementChild]) {
      button.setAttribute('aria-label', button.title);
    }
    toastEl.title = tr('点击关闭', 'Click to dismiss');
  }

  // ── 工具 ─────────────────────────────────────────────────────────────
  function token() { return localStorage.getItem('token') || ''; }
  let rejectedToken = null;
  function loggedIn() {
    const current = token();
    return !!current && current !== rejectedToken && !window.GAME_STATE?.isGuest;
  }
  function myPos() {
    try {
      const p = window.player && window.player.position;
      return p ? { x: p.x, y: p.y, z: p.z } : null;
    } catch (e) { return null; }
  }

  async function api(path, method, body) {
    const opt = { method: method || 'GET', headers: { 'Content-Type': 'application/json' } };
    if (token()) opt.headers['Authorization'] = 'Bearer ' + token();
    if (body) opt.body = JSON.stringify(body);
    let r, j;
    try {
      r = await fetch(path, opt);
      j = await r.json();
    } catch {
      return { status: 0, ok: false, data: { error: tr('连接失败，请稍后重试。', 'Connection failed. Try again later.') } };
    }
    if (!r.ok && j) {
      if (j.reason) j.reason = PlayerText.message(j.reason, j.code);
      if (j.error) j.error = PlayerText.message(j.error, j.code);
    }
    return { status: r.status, ok: r.ok, data: j };
  }

  function toast(html, ms = 4200) {
    if (!toastEl) return;
    toastEl.innerHTML = html;
    toastEl.hidden = false;
    clearTimeout(toastEl._t);
    toastEl._t = setTimeout(() => { toastEl.hidden = true; }, ms);
  }

  // 读请求串行调度。任务写入成功后丢弃在途的旧快照，再读取一次。
  async function poll(force = false) {
    if (state.polling) { if (force) state.pollAgain = true; return; }
    const pos = myPos();
    if (!pos) return;
    const revision = state.revision;
    const session = token();
    state.polling = true;
    state.lastPollAt = Date.now();
    try {
      const [near, mine] = await Promise.all([
        api('/api/gameplay/nearby?x=' + pos.x + '&z=' + pos.z),
        loggedIn() ? api('/api/gameplay/tasks/mine') : null,
      ]);
      if (revision !== state.revision) return;
      if (session !== token()) { state.pollAgain = true; return; }
      if (mine && [401, 403].includes(mine.status)) rejectedToken = session;
      else if (mine && !mine.ok) throw new Error('gameplay');
      if (!near.ok) throw new Error('gameplay');
      state.nearby = (near.data.interactions || []).filter(i =>
        i.distance <= Math.min(i.radius, PROMPT_RADIUS)).sort((a,b) => a.distance - b.distance);
      state.mine = mine?.data.tasks || [];
      const taken = new Set(state.mine.map(t => String(t.id)));
      state.tasks = (near.data.tasks || []).filter(t => !taken.has(String(t.id)));
      state.activities = near.data.activities || [];
      if (!state.mine.some(t => tracked(t) && active(t))) state.tracked = null;
      state.loaded = true;
      state.loadError = false;
    } catch (e) {
      state.errors++;
      state.loadError = true;
    } finally {
      state.polling = false;
      if (state.pollAgain) { state.pollAgain = false; poll(); }
    }
    renderPanel();
    updateGuidance(myPos());
  }

  // 镜头朝前时箭头指向屏幕上方。只在前端计算两点的水平直线距离。
  function heading() {
    const cam = window.gameWorld?.camera;
    if (!cam?.getWorldDirection || !window.THREE) return null;
    const f = cam.getWorldDirection(new THREE.Vector3());
    return Math.hypot(f.x, f.z) > 0.001 ? f : null;
  }

  function bearing(pos, obj, f) {
    const m = distance(pos, obj);
    let label = '';
    if (m <= obj.radius) label = tr('已到达', 'In range');
    else if (f) {
      const x = obj.x - pos.x, z = obj.z - pos.z;
      const angle = Math.atan2(f.x * z - f.z * x, f.x * x + f.z * z);
      const i = (Math.round(angle * 4 / Math.PI) + 8) % 8;
      label = '↑↗→↘↓↙←↖'[i] + ' ' +
        tr(['前方','右前方','右侧','右后方','后方','左后方','左侧','左前方'],
           ['Ahead','Ahead right','Right','Back right','Behind','Back left','Left','Ahead left'])[i];
    }
    return (label ? label + ' · ' : '') + m.toFixed(m < 10 ? 1 : 0) + ' m';
  }

  function updateGuidance(pos) {
    if (!pos || !promptEl) return;
    const target = state.mine.find(t => active(t) && tracked(t));
    tracker.hidden = !target || state.panelOpen;
    const showGuides = state.panelOpen && state.tab === 'tasks';
    const forward = !tracker.hidden || showGuides ? heading() : null;
    if (!tracker.hidden) {
      const obj = step(target);
      setText(tracker.querySelector('strong'), (target.objective_index + 1) + '/' + target.objectives.length +
        ' · ' + PlayerText.content('task', obj.label));
      setText(tracker.querySelector('span'), bearing(pos, obj, forward) + ' · ' +
        (obj.type === 'inspect'
          ? (inRange(pos, obj) ? tr('按 F 或点查看', 'Press F or tap Inspect') : tr('靠近后查看', 'Inspect up close'))
          : tr('到达自动完成', 'Reach to complete')));
    }
    if (showGuides) {
      for (const { obj, el, button } of guides) {
        setText(el, bearing(pos, obj, forward));
        if (button) button.disabled = state.busy || !inRange(pos, obj);
      }
    }

    // 已领取任务的当前查看点优先于普通互动，多个目标重叠时优先追踪项。
    let inspect;
    for (const t of state.mine) {
      if (!active(t) || step(t).type !== 'inspect' || !inRange(pos, step(t))) continue;
      if (tracked(t)) { inspect = t; break; }
      if (!inspect || distance(pos, step(t)) < distance(pos, step(inspect))) inspect = t;
    }
    const t = state.nearest = inspect
      ? { key: 'inspect-' + inspect.id, task: inspect, label: step(inspect).label }
      : state.nearby[0] || null;
    promptEl.hidden = !t;
    if (!t) return;
    const label = t.task ? tr('查看 · ', 'Inspect · ') + PlayerText.content('task', t.label)
      : (PlayerText.content('interaction', t.label) || t.key || PlayerText.t('互动')) + ' (' + t.distance + ' m)';
    if (promptEl.dataset.label !== label) {
      promptEl.dataset.label = label;
      promptEl.innerHTML = '<b>F</b>' + esc(label);
    }
  }

  function setText(el, text) {
    if (el.textContent !== text) el.textContent = text;
  }

  // ── F 键交互（2026-10-29 由 E 统一到 F）──────────────────────────────
  async function doInteract() {
    const t = state.nearest;
    if (!t || state.interacting) return;
    if (t.task) return inspectTask(t.task.id, Number(t.task.objective_index));
    const pos = myPos() || { x: 0, z: 0 };
    if (!loggedIn()) { toast('⚠️ ' + PlayerText.t("请先登录后再互动（右上角登录）")); return; }
    let r;
    state.interacting = true;
    try {
      r = await api('/api/gameplay/interact', 'POST',
        { interactionId: t.id, interactionKey: t.key, x: pos.x, z: pos.z, regionKey: t.regionKey || undefined });
    } catch (_) {
      toast(PlayerText.t("交互请求失败，请稍后重试。"));
      return;
    } finally {
      state.interacting = false;
    }
    state.lastResult = { at: Date.now(), kind: 'interact', data: r.data };
    if (!r.ok) { toast('❌ ' + esc((r.data && (r.data.reason || r.data.error)) || PlayerText.t("交互失败"))); return; }
    const label = t.label ? PlayerText.contentHtml('interaction', t.label) : esc(t.key);
    let html = '✅ ' + PlayerText.t("与「") + label + PlayerText.t("」互动成功");
    const inspection = r.data.interaction?.type === 'inspect' && PlayerText.content('interaction', r.data.notice);
    if (inspection) {
      html = '<b>' + label + '</b><span class="wi-inspect">' + PlayerText.contentHtml('interaction', r.data.notice) + '</span>';
    }
    if (r.data.reward) {
      if (r.data.reward.deduped) html += '<br>🎁 ' + PlayerText.t("该奖励已领取过（幂等，不重复发）");
      else if (!r.data.reward.ok) html += '<br>' + tr('领取失败，请稍后重试。', 'Could not claim this reward. Try again later.');
      else if (homeNotice(r.data.reward)) html += '<br>🎁 ' + homeNotice(r.data.reward);
      else if (r.data.reward.code) html += '<br>🎁 ' + PlayerText.t("获得兑换码：") + '<b style="color:#ffd97f">' + esc(r.data.reward.code) + '</b>' + PlayerText.t("（可在玩法面板兑换进背包，或送给朋友）");
      else html += '<br>🎁 ' + PlayerText.t("已登记奖励");
    }
    const pr = r.data.quest && r.data.quest.progressed && r.data.quest.progressed.find((x) => x.done);
    if (pr) html += '<br>📜 ' + PlayerText.t("任务「") + esc(PlayerText.content('task', pr.title)) + PlayerText.t("」已完成！");
    toast(html, inspection ? Math.max(8000, inspection.length * 140) : 6000);
    poll(true);
  }

  function placePanel() {
    if (!state.panelOpen) return;
    // 玩法按钮可由后台移到任意角落。优先贴近按钮，在可见视口内翻转和限高。
    const rect = fab.getBoundingClientRect();
    const view = window.visualViewport;
    const width = view?.width || window.innerWidth;
    const height = view?.height || window.innerHeight;
    const left = view?.offsetLeft || 0, top = view?.offsetTop || 0;
    const above = rect.top - top - 8, below = top + height - rect.bottom - 8;
    const flip = above > below;
    const room = Math.max(above, below);
    const maxHeight = Math.min(630, (room < 290 ? height : room) - 16);
    panelEl.style.maxHeight = Math.max(100, maxHeight) + 'px';
    panelEl.style.width = Math.min(390, width - 20) + 'px';
    const x = rect.left < left + width / 2 ? rect.left : rect.right - panelEl.offsetWidth;
    const y = flip ? rect.top - 8 - panelEl.offsetHeight : rect.bottom + 8;
    panelEl.style.left = Math.max(left + 10, Math.min(x, left + width - panelEl.offsetWidth - 10)) + 'px';
    panelEl.style.top = Math.max(top + 8, Math.min(y, top + height - panelEl.offsetHeight - 8)) + 'px';
  }

  function togglePanel() {
    state.panelOpen = !state.panelOpen;
    panelEl.hidden = !state.panelOpen;
    fab.setAttribute('aria-expanded', String(state.panelOpen));
    if (state.panelOpen) {
      renderPanel();
      placePanel();
      if (state.tab === 'tasks' && state.mine.some(rewardPending)) {
        listEl.scrollTop = 0;
        listEl.querySelector('[data-action="reward"]')?.focus({ preventScroll: true });
      }
      poll(true);
    }
    updateGuidance(myPos());
  }

  function panelClick(e) {
    const button = e.target.closest('button');
    if (!button) return;
    const { tab, action, id, index } = button.dataset;
    if (tab) {
      state.tab = tab;
      listEl.scrollTop = 0;
    } else if (action === 'close') return togglePanel();
    else if (action === 'claim') return claim(id);
    else if (action === 'reward') return taskRequest('reward', id);
    else if (action === 'inspect') return inspectTask(id, Number(index));
    else if (action === 'join') return joinAct(id);
    else if (action === 'track') {
      state.tracked = state.tracked === id ? null : id;
      if (state.tracked) listEl.scrollTop = 0;
    } else return;
    renderPanel();
    updateGuidance(myPos());
    placePanel();
  }

  function rewardRow(t) {
    if (!t.reward) return '';
    const label = esc(PlayerText.content('reward', t.reward.label));
    const action = rewardPending(t)
      ? '<button data-action="reward" data-id="' + esc(t.id) + '">' + tr('领取奖励', 'Claim reward') + '</button>'
      : t.reward_granted ? '<strong>✓ ' + tr('已入背包', 'Claimed') + '</strong>' : '';
    return '<div class="wi-reward"><span>' + tr('完成奖励', 'Reward') + ' · ' + label + ' × 1</span>' + action + '</div>';
  }

  function taskCard(t, targets) {
    const done = t.status === 'completed', mine = done || active(t);
    const idx = Number(t.objective_index) || 0;
    const count = t.objectives.length;
    const tag = done ? tr('已完成', 'Complete') : mine
      ? tr('已完成 ', 'Progress ') + idx + '/' + count
      : tr(count + ' 步', count + (count === 1 ? ' step' : ' steps'));
    const steps = t.objectives.map((o, i) => {
      const known = i < idx || done, current = i === idx && !done;
      const inspect = o.type === 'inspect';
      const notice = known && t.state?.notices?.[i];
      let guide = '';
      if (current) {
        targets.push(o);
        guide = '<div class="wi-guide"><strong class="wi-bearing"></strong>';
        if (mine && inspect) guide += '<button disabled data-action="inspect" data-id="' + esc(t.id) +
          '" data-index="' + idx + '">' + tr('查看 (F)', 'Inspect (F)') + '</button>';
        guide += '</div>';
      }
      return '<li class="' + (known ? 'past' : current ? 'current' : '') + '">' +
        '<span class="wi-num">' + (known ? '✓' : i + 1) + '</span><div>' +
        '<strong>' + taskText(o.label) + '</strong>' +
        '<small>' + (inspect ? tr('靠近后按 F 或点击查看', 'Press F or tap Inspect nearby') :
          tr('到达自动完成', 'Reach to complete')) + '</small>' +
        '<small>X ' + esc(o.x) + '　Z ' + esc(o.z) + ' · ' + tr('半径 ', 'Radius ') + esc(o.radius) + ' m</small>' +
        guide + (notice ? '<p class="wi-note">' + taskText(notice) + '</p>' : '') + '</div></li>';
    }).join('');
    const action = done ? '' : mine
      ? '<button class="wi-secondary" data-action="track" data-id="' + esc(t.id) + '">' +
        (tracked(t) ? tr('停止追踪', 'Stop tracking') : tr('追踪任务', 'Track quest')) + '</button>'
      : '<button data-action="claim" data-id="' + esc(t.id) + '">' +
        (loggedIn() ? tr('领取并追踪', 'Accept & track') : tr('登录后领取', 'Sign in to accept')) + '</button>';
    return '<article class="wi-item' + (tracked(t) ? ' tracked' : '') + '">' +
      '<div class="wi-head"><h4>' + taskText(t.title) + '</h4><span>' + tag + '</span></div>' +
      (t.description ? '<p>' + taskText(t.description) + '</p>' : '') +
      rewardRow(t) +
      '<ol>' + steps + '</ol>' + action + '</article>';
  }

  function taskList(targets) {
    const running = state.mine.filter(active).sort((a,b) => Number(tracked(b)) - Number(tracked(a)));
    const pending = state.mine.filter(rewardPending);
    const done = state.mine.filter(t => t.status === 'completed' && !rewardPending(t));
    const group = (title, tasks) => tasks.length
      ? '<h3>' + title + ' <span>' + tasks.length + '</span></h3>' + tasks.map(t => taskCard(t, targets)).join('') : '';
    if (!running.length && !state.tasks.length && !done.length && !pending.length) {
      return '<div class="wi-empty"><strong>' + tr('暂无任务', 'No quests yet') + '</strong>' +
        tr('新任务发布后会显示在这里。', 'New quests will appear here when published.') + '</div>';
    }
    return group(tr('待领奖', 'Rewards ready'), pending) +
      group(tr('进行中', 'In progress'), running) + group(tr('可领取', 'Available'), state.tasks) +
      group(tr('已完成', 'Completed'), done);
  }

  function activityList() {
    return state.activities.map(a => '<article class="wi-item">' +
      '<div class="wi-head"><h4>' + taskText(a.title) + '</h4><span>' +
      (a.status === 'announced' ? tr('待开始', 'Upcoming') : tr('进行中', 'Live')) + '</span></div>' +
      '<p>' + taskText(a.description) + '</p>' +
      '<button data-action="join" data-id="' + esc(a.id) + '">' +
      (loggedIn() ? PlayerText.t('参加') : tr('登录后参加', 'Sign in to join')) + '</button></article>'
    ).join('') || '<div class="wi-empty">' + PlayerText.t('暂无进行中的活动') + '</div>';
  }

  function renderPanel() {
    if (!state.panelOpen) return;
    panelEl.querySelectorAll('[data-tab]').forEach(b => b.setAttribute('aria-pressed', String(state.tab === b.dataset.tab)));
    const isCode = state.tab === 'redeem';
    panelEl.querySelector('form').hidden = !isCode;
    listEl.hidden = isCode;
    if (isCode) return;
    // 距离和方向单独更新，避免轮询重置滚动、焦点或正在触摸的按钮。
    const key = JSON.stringify([state.tab, PlayerText.locale(), loggedIn(), state.loaded, state.loadError,
      state.tab === 'tasks' ? [state.mine, state.tasks, state.tracked] : state.activities]);
    if (key === lastListKey) return;
    lastListKey = key;
    const targets = [];
    let html = state.loadError
      ? '<p class="wi-error">' + tr('暂时无法刷新，正在重试…', 'Unable to refresh. Retrying…') + '</p>' : '';
    if (state.loaded) html += state.tab === 'tasks' ? taskList(targets) : activityList();
    else if (!state.loadError) html = '<div class="wi-empty">' + tr('加载中…', 'Loading…') + '</div>';
    listEl.innerHTML = html;
    guides = Array.from(listEl.querySelectorAll('.wi-bearing'), (el, i) =>
      ({ el, obj: targets[i], button: el.parentElement.querySelector('button') }));
    placePanel();
  }

  function requireLogin() {
    if (loggedIn()) return true;
    if (rejectedToken && token() === rejectedToken && window.AuthPrompt) {
      if (state.panelOpen) togglePanel();
      window.AuthPrompt.prompt().then(() => window.location.reload()).catch(() => {});
      return false;
    }
    const login = document.getElementById('guest-login-btn');
    if (login) {
      if (state.panelOpen) togglePanel();
      login.click();
    } else toast(PlayerText.t('请先登录后再试'));
    return false;
  }

  function taskError(error) {
    if (!error) return tr('操作失败，请稍后重试。', 'Please try again.');
    if (PlayerText.locale() !== 'en-US') return error;
    const messages = {
      '任务编号无效': 'Invalid quest ID.',
      '任务未发布或已下架': 'This quest is no longer available.',
      '请使用当前账号的角色': 'Use a character from the signed-in account.',
      '角色尚未连接主世界，请稍后重试': 'Waiting for your character to connect. Try again shortly.',
      '查看步骤无效': 'Invalid inspection step.',
      '请确认任务已领取、仍在发布且尚未完成': 'Check that you have accepted this quest and that it is still active.',
      '当前步骤已变化，请重新查看任务': 'The current step has changed. Check your quest again.',
      '请再靠近目标地点后查看': 'Move closer to the target to inspect it.',
      '请先完成任务，并确认任务仍在发布': 'Complete the quest first and check that it is still available.',
      '此任务没有奖励': 'This quest has no reward.',
      '奖励暂时缺货，已保留领取资格，请稍后再试': 'Out of stock. You can still claim your reward when it is restocked.',
      '奖励未入包，请稍后重新领取': 'Could not add the reward to your inventory. Please try again.',
      '任务操作失败，请稍后再试': 'Could not update this quest. Please try again.',
    };
    return Object.hasOwn(messages, error) ? messages[error] : error;
  }

  // 同一时刻只发一次领取、查看或位置评估，防止长按或双击跨过任务步骤。
  async function taskRequest(action, id, index) {
    if (state.busy || !requireLogin()) return;
    const claim = action === 'claim', reward = action === 'reward';
    const path = id == null ? 'evaluate' : encodeURIComponent(id) + '/' + action;
    const body = claim || reward ? {} : { characterId: localStorage.getItem('characterId'), index };
    state.busy = true;
    try {
      const r = await api('/api/gameplay/tasks/' + path, 'POST', body);
      if (!r.ok || !r.data.success) {
        if (action === 'evaluate') state.lastEvalAt = Date.now() + 6000;
        toast(esc(taskError(r.data.error || r.data.reason)));
        return;
      }
      const results = (r.data.results || []).filter(x => x.advanced);
      if (!claim && !reward && !results.length && !r.data.notice) return;
      state.lastResult = { at: Date.now(), kind: action, data: r.data };
      state.revision++;
      if (reward) {
        toast(r.data.deduped ? tr('这份奖励已领取。', 'You already claimed this reward.') :
          homeNotice(r.data) || tr('奖励已放入背包。', 'Reward added to your inventory.'));
        if (document.getElementById('inventory-page')?.offsetHeight) window.loadInventoryData?.();
      } else if (claim) {
        state.tracked = String(id);
        listEl.scrollTop = 0;
        toast(tr('已领取任务，收起面板即可跟随方向提示。', 'Quest accepted. Close the panel to follow the directions.'));
      } else {
        let html = results.map(x => '<b>' + taskText(x.title) + '</b> · ' +
          (x.done ? tr('任务已完成！', 'Quest complete!') :
            tr('已完成第 ' + Number(x.objectiveIndex) + ' 步', 'Step ' + Number(x.objectiveIndex) + ' complete'))).join('<br>');
        if (results.some(x => x.rewardAvailable)) {
          listEl.scrollTop = 0;
          html += '<br>' + tr('到「玩法 (T) → 任务」领取奖励。', 'Claim your reward in Activities (T) → Quests.');
        }
        if (r.data.notice) html += '<span class="wi-inspect">' + taskText(r.data.notice) + '</span>';
        else if (!toastEl.hidden && toastEl.querySelector('.wi-inspect')) html = toastEl.innerHTML + '<br>' + html;
        toast(html, r.data.notice ? 12000 : 5500);
      }
      await poll(true);
    } catch (e) {
      state.errors++;
      if (action !== 'evaluate') toast(PlayerText.t('交互请求失败，请稍后重试。'));
    } finally {
      state.busy = false;
      updateGuidance(myPos());
    }
  }

  function claim(id) { return taskRequest('claim', id); }

  function inspectTask(id, index) {
    const t = state.mine.find(t => String(t.id) === String(id));
    if (!t || !active(t) || Number(t.objective_index) !== index || step(t).type !== 'inspect') return;
    if (!inRange(myPos(), step(t))) { toast(tr('请先走近目标。', 'Move closer to the target.')); return; }
    return taskRequest('inspect', id, index);
  }

  async function joinAct(id) {
    if (!requireLogin()) return;
    const r = await api('/api/gameplay/activities/' + encodeURIComponent(id) + '/join', 'POST', {});
    toast(r.ok ? '✅ ' + PlayerText.t("已加入活动") : ('❌ ' + esc(r.data.reason || r.data.error || PlayerText.t("加入失败"))));
    poll();
  }
  async function redeem() {
    if (!requireLogin()) return;
    const code = codeEl.value.trim();
    if (!code) { toast('⚠️ ' + PlayerText.t("请先粘贴兑换码")); return; }
    const r = await api('/api/inventory/redeem', 'POST', { code });
    state.lastResult = { at: Date.now(), kind: 'redeem', data: r.data };
    if (!r.ok) { toast('❌ ' + esc(r.data.error || PlayerText.t("兑换失败"))); return; }
    toast('🎉 ' + esc(homeNotice(r.data) || PlayerText.message(r.data.message) || PlayerText.t("兑换成功")) + (r.data.item ? '<br>🎁 ' + esc(PlayerText.content('reward', r.data.item.rewardName) || '') : ''), 5200);
    if (codeEl.value.trim() === code) codeEl.value = '';
  }

  // 门优先，命中任务或普通交互后不再触发 NPC 或视频。
  function onKeyDown(e) {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing ||
        e.target?.matches?.('input,textarea,select') || e.target?.isContentEditable || e.target?.closest?.('dialog[open]')) return;
    if (e.key === 'f' || e.key === 'F') {
      if (!state.nearest || window.WorldDoors?._diag()?.nearest) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!e.repeat) doInteract();
    } else if ((e.key === 't' || e.key === 'T') && !e.repeat) togglePanel();
  }

  function loop() {
    const pos = myPos();
    if (!pos || document.hidden) return;
    const now = Date.now();
    if (now - state.lastPollAt >= POLL_MS) poll();
    updateGuidance(pos);
    if (!state.busy && now - state.lastEvalAt >= EVAL_MIN_GAP_MS &&
        state.mine.some(t => active(t) && step(t).type === 'reach_position' && inRange(pos, step(t))) &&
        loggedIn() && localStorage.getItem('characterId')) {
      state.lastEvalAt = now;
      taskRequest('evaluate');
    }
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  function start() {
    if (state.started) return;
    ensureDom();
    document.addEventListener('keydown', onKeyDown, true);
    setInterval(loop, 250);
    loop();
    state.started = true;
    try { console.log('[worldInteractions] 已启动 ' + VERSION); } catch (e) { /* ignore */ }
  }

  function waitWorld() {
    if (window.player && window.gameWorld) { start(); return; }
    setTimeout(waitWorld, 600);
  }
  waitWorld();

  // ── 诊断/测试口 ──────────────────────────────────────────────────────
  window.WorldInteractions = {
    version: VERSION,
    claim, joinAct, redeem,
    open: () => { if (!state.panelOpen) togglePanel(); },
    close: () => { if (state.panelOpen) togglePanel(); },
    _diag() {
      return {
        version: VERSION, started: state.started, panelOpen: state.panelOpen,
        nearest: state.nearest && state.nearest.key, nearbyCount: state.nearby.length,
        myTasks: state.mine.length, publicTasks: state.tasks.length,
        activities: state.activities.length, errors: state.errors, tracked: state.tracked,
        lastResult: state.lastResult, loggedIn: loggedIn(),
      };
    },
  };
})();

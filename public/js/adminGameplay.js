// 主世界的地点任务。复用后台 apiRequest 的管理员凭证和登录过期处理。
window.AdminGameplay = (() => {
  'use strict';
  const root = document.getElementById('page-gameplay');
  const t = window.adminText;
  const esc = window.escapeHtml;
  const request = async (path, method = 'GET', data) => {
    const result = await apiRequest('/admin/gameplay/' + path, {
      method, cache: 'no-store', body: data ? JSON.stringify(data) : undefined
    });
    if (!result.success) throw new Error(result.error || t('请求失败', 'Request failed'));
    return result;
  };
  const action = (id, text, style = '') => `<button type="button" data-action="${id}" class="${style}">${text}</button>`;
  const typeLabel = type => type === 'inspect' ? t('到场按 F 查看', 'Press F to inspect') : t('到达地点', 'Reach location');
  const rounded = v => Math.round(v * 100) / 100;
  const coord = v => v === '' ? '—' : String(v);
  let tasks = [], revision = 0, saving = false, visible = null, changingButton = false;
  let filter = 'all', query = '';

  function rewardSummary(reward) {
    return reward ? `<p class="gp-prize">${t('完成奖励', 'Reward')} · ${esc(window.i18n.content('reward', reward.label) || t('待填写名称', 'Name required'))} × 1</p>` : '';
  }

  function preview(task) {
    return `<div class="gp-preview">
      <h3>${esc(task.title || t('任务标题', 'Task title'))}</h3>
      ${task.description ? `<p>${esc(task.description)}</p>` : ''}
      ${rewardSummary(task.reward)}
      <ol>${task.objectives.map((step, index) => `<li>
        <span class="gp-number">${index + 1}</span>
        <div><strong>${esc(step.label || t('待设置地点', 'Location needed'))}</strong>
          <p>${typeLabel(step.type)}</p>
          <small>X ${esc(coord(step.x))} · Z ${esc(coord(step.z))} · ${t('半径', 'Radius')} ${esc(coord(step.radius))} m</small>
          ${step.type === 'inspect' && step.message ? `<blockquote>${esc(step.message)}</blockquote>` : ''}
        </div></li>`).join('')}</ol>
    </div>`;
  }

  function taskRow(task, index) {
    const live = task.status === 'published';
    const route = task.objectives.map(step => esc(step.label)).join(' → ');
    return `<article class="gp-task" data-index="${index}">
      <div>
        <div class="gp-row">
          <span class="gp-state ${live ? 'gp-live' : ''}">${live ? t('已发布', 'Published') : t('草稿', 'Draft')}</span>
          <h3>${esc(task.title)}</h3>
        </div>
        <p>${route}</p>
        ${rewardSummary(task.reward)}
      </div>
      <div class="gp-counts">
        <span>${t('接取', 'Accepted')} <b>${Number(task.claimedCount)}</b></span>
        <span>${t('完成', 'Completed')} <b>${Number(task.completedCount)}</b></span>
        ${task.reward ? `<span>${t('已发奖', 'Rewarded')} <b>${Number(task.rewardedCount)}</b></span>` : ''}
      </div>
      <div class="gp-row">
        ${action('preview', t('预览', 'Preview'))}
        ${action('copy', t('复制新建', 'Duplicate'))}
        ${live ? '' : action('edit', t('编辑', 'Edit'))}
        ${!live && !Number(task.claimedCount) ? action('delete', t('删除', 'Delete'), 'gp-danger') : ''}
        ${live ? action('unpublish', t('下架', 'Unpublish')) : action('publish', t('发布', 'Publish'), 'gp-primary')}
      </div>
    </article>`;
  }

  function drawList() {
    const keyword = query.trim().toLowerCase();
    const rows = tasks.map((task, i) => {
      if (filter !== 'all' && filter !== task.status) return '';
      const names = [task.title, ...task.objectives.map(o => o.label)];
      return names.some(s => s.toLowerCase().includes(keyword)) ? taskRow(task, i) : '';
    }).join('');
    root.querySelector('.gp-list').innerHTML = rows || (tasks.length ?
      `<div class="gp-empty">${t('没有符合条件的任务', 'No matching tasks')}</div>` :
      `<div class="gp-empty">
        <svg width="124" height="58" viewBox="0 0 124 58" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true">
          <path d="M18 42h42c16 0 16-20 0-20H47c-12 0-12-15 0-15h22M75 42h27" stroke-dasharray="4 4" opacity=".6"/>
          <circle cx="12" cy="42" r="6"/><path d="M102 42Q87 26 87 19a15 15 0 0 1 30 0q0 7-15 23Z"/><circle cx="102" cy="19" r="5"/>
        </svg>
        <h3>${t('还没有地点任务', 'No location tasks yet')}</h3>
        <p>${t('新建任务，选择地点和完成方式。可先存为草稿，预览后再发布。', 'Create a task, pick the locations and actions, then preview a draft before publishing.')}</p>
      </div>`);
  }

  // 与「UI 控件管理」共用 wi_fab 的显隐，不改样式、位置或其他按钮。
  function drawControl() {
    const box = root.querySelector('.gp-control');
    if (!box) return;
    const label = t('显示「玩法 (T)」按钮', 'Show Gameplay (T) button');
    box.innerHTML = visible == null
      ? `<small>${t('按钮状态暂不可用，可在「UI 控件管理」中检查。', 'Button status unavailable. Check UI Controls.')}</small>`
      : `<button type="button" data-action="visibility" role="switch" aria-checked="${visible}" ${changingButton ? 'disabled' : ''}>
          <span aria-hidden="true"></span>${label}</button>
         <small>${visible ? t('已显示', 'Visible') : t('已隐藏，仍可按 T 打开', 'Hidden. Press T to open.')} · ${t('修改后刷新主世界生效', 'Reload the world to see changes')}</small>`;
  }

  async function toggleControl() {
    if (changingButton || visible == null) return;
    changingButton = true;
    drawControl();
    try {
      const result = await apiRequest('/ui-controls/admin/update/wi_fab', {
        method: 'PUT', body: JSON.stringify({ is_visible: !visible })
      });
      visible = result.control.is_visible;
    } catch (error) { showToast(error.message, 'error'); }
    finally { changingButton = false; drawControl(); }
  }

  function render() {
    const published = tasks.filter(task => task.status === 'published').length;
    const hint = t('搜索标题或地点', 'Find a title or place');
    root.innerHTML = `<section class="gp-panel">
      <header class="gp-row">
        <h2>${t('地点任务', 'Location tasks')}</h2>
        <div class="gp-row">
          ${action('refresh', t('刷新', 'Refresh'))}
          ${action('example', t('用出生点示例新建', 'Use spawn example'))}
          ${action('create', t('＋ 新建任务', '+ New task'), 'gp-primary')}
        </div>
      </header>
      <p>${t('「玩法 (T)」只显示这里发布的任务。可为任务设置完成奖励，玩家完成后点击「领取奖励」即可放入背包，每个账号每项任务限领一份。',
          'Gameplay (T) only shows tasks published here. If you set a reward, players can select Claim reward after completion to add it to their inventory, once per account per task.')}</p>
      <div class="gp-row gp-control" aria-live="polite"></div>
      ${tasks.length ? `<div class="gp-row gp-toolbar">
        <div class="gp-row">
          ${action('all', t('全部', 'All') + ' ' + tasks.length)}
          ${action('published', t('已发布', 'Published') + ' ' + published)}
          ${action('draft', t('草稿', 'Drafts') + ' ' + (tasks.length - published))}
        </div>
        <input type="search" placeholder="${hint}" aria-label="${hint}">
      </div>` : ''}
      <div class="gp-list"></div>
    </section>
    ${tasks.length ? `<p class="gp-note">${t('已发布的任务需先下架才能编辑。有人接取后，步骤和奖励会锁定。如需更改，可复制新建。',
      'Unpublish before editing. Once a player accepts, steps and rewards are locked. Duplicate the task to change them.')}</p>` : ''}`;
    drawControl();
    const input = root.querySelector('input');
    if (input) {
      root.querySelector(`[data-action="${filter}"]`).setAttribute('aria-pressed', 'true');
      input.value = query;
      input.oninput = () => { query = input.value; drawList(); };
    }
    drawList();
  }

  async function load() {
    const current = ++revision;
    root.innerHTML = `<div class="loading">${t('正在加载任务…', 'Loading tasks…')}</div>`;
    try {
      const [data, control] = await Promise.all([
        request('tasks'),
        apiRequest('/ui-controls/admin/detail/wi_fab', { cache: 'no-store' }).catch(() => null)
      ]);
      if (current !== revision) return;
      if (!changingButton) visible = control?.control?.is_visible ?? null;
      tasks = data.tasks;
      render();
    } catch (err) {
      if (current !== revision) return;
      root.innerHTML = `<div class="gp-panel gp-row"><p role="alert">${esc(err.message)}</p>${action('refresh', t('重试', 'Retry'))}</div>`;
    }
  }

  async function write(path, method, body, message, dialog) {
    if (saving) return;
    saving = true;
    const target = dialog || root;
    target.setAttribute('aria-busy', 'true');
    target.inert = true;
    try {
      await request(path, method, body);
      dialog?.close();
      showToast(message);
      query = '';
      filter = 'all';
      await load();
    } catch (err) {
      if (dialog) dialog.querySelector('[role=alert]').textContent = err.message;
      else showToast(err.message, 'error');
    } finally {
      target.inert = false;
      target.removeAttribute('aria-busy');
      saving = false;
    }
  }

  // 示例只预填表单，发布仍由管理员决定。出生点随当前世界读取，不在代码里写死。
  async function example(button) {
    button.disabled = true;
    try {
      const { spawnPoint } = await apiRequest('/world/spawn-point', { cache: 'no-store' });
      const pos = spawnPoint?.position;
      if (!Number.isFinite(pos?.x) || !Number.isFinite(pos?.z)) {
        throw new Error(t('请先设置主世界出生点', 'Set the world spawn point first.'));
      }
      if (!button.isConnected || !root.classList.contains('active') || document.querySelector('.gp-dialog[open]')) return;
      openEditor({
        title: t('初来乍到', 'First steps'),
        description: t('在出生点附近查看欢迎信。', 'Read the welcome letter near the spawn point.'),
        objectives: [{ type: 'inspect', label: t('出生点的欢迎信', 'Welcome letter at spawn'),
          x: rounded(pos.x), z: rounded(pos.z), radius: 5,
          message: t('欢迎来到创世！这封信会留在已完成的任务里，随时都可以再读。', 'Welcome to Genesis! You can read this letter again in your completed quests.') }]
      });
    } catch (err) { showToast(err.message, 'error'); }
    finally { button.disabled = false; }
  }

  root.addEventListener('click', event => {
    const button = event.target.closest('[data-action]');
    if (!button || saving) return;
    const op = button.dataset.action;
    if (op === 'visibility') return toggleControl();
    if (op === 'example') return example(button);
    if (op === 'create') return openEditor();
    if (op === 'refresh') return load();
    if (['all', 'draft', 'published'].includes(op)) {
      filter = op;
      root.querySelector('[aria-pressed=true]')?.removeAttribute('aria-pressed');
      button.setAttribute('aria-pressed', 'true');
      return drawList();
    }
    const task = tasks[button.closest('.gp-task').dataset.index];
    if (op === 'preview') return openPreview(task);
    if (op === 'edit' || op === 'copy') return openEditor(task, op === 'copy');
    const path = 'tasks/' + encodeURIComponent(task.id);
    if (op === 'delete') {
      if (confirm(t(`确认永久删除草稿「${task.title}」？`, `Permanently delete the draft “${task.title}”?`))) {
        write(path, 'DELETE', null, t('已删除草稿', 'Draft deleted'));
      }
      return;
    }
    const publish = op === 'publish';
    if (!publish && !confirm(t('下架后任务将隐藏，暂停接取、推进和领奖。重新发布后可继续任务和领奖。确认下架？',
      'Unpublish this task? Progress and reward claims will pause until you publish it again.'))) return;
    write(path + '/status', 'POST', {status: publish ? 'published' : 'draft', updated_at: task.updated_at},
      publish ? t('已发布到「玩法」', 'Published to Gameplay') : t('已下架，进度已保留', 'Unpublished. Progress saved.'));
  });

  function makeDialog(title, content) {
    const dialog = document.createElement('dialog');
    dialog.className = 'gp-dialog';
    dialog.setAttribute('aria-labelledby', 'gp-heading');
    dialog.innerHTML = `<header class="gp-row"><h2 id="gp-heading">${title}</h2>${action('close', t('关闭', 'Close'))}</header>${content}`;
    dialog.onclose = () => dialog.remove();
    dialog.querySelector('[data-action=close]').onclick = () => dialog.close();
    document.body.append(dialog);
    return dialog;
  }

  function openPreview(task) {
    const dialog = makeDialog(t('任务预览', 'Task preview'), preview(task));
    dialog.showModal();
  }

  function attachSearch(step, changed) {
    const input = step.querySelector('[type=search]');
    const results = step.querySelector('.gp-results');
    let timer, pending = 0;
    function reset() {
      pending++;
      clearTimeout(timer);
      results.replaceChildren();
    }
    async function search() {
      reset();
      const current = pending;
      results.textContent = t('正在查找…', 'Searching…');
      try {
        const data = await request('places?q=' + encodeURIComponent(input.value.trim()));
        if (!step.isConnected || current !== pending) return;
        results.textContent = data.places.length ? '' : t('没有找到地点，可手动填写下方坐标。', 'No matches. Enter coordinates below.');
        for (const place of data.places) {
          const item = document.createElement('button');
          item.type = 'button';
          item.textContent = `${place.name} · X ${rounded(place.x)} · Z ${rounded(place.z)}`;
          item.onclick = () => {
            step.querySelector('[name=label]').value = place.name.slice(0, 80);
            step.querySelector('[name=label]').setCustomValidity('');
            step.querySelector('[name=x]').value = rounded(place.x);
            step.querySelector('[name=z]').value = rounded(place.z);
            input.value = '';
            reset();
            changed();
            step.querySelector('[name=label]').focus();
          };
          results.append(item);
        }
      } catch (err) {
        if (current === pending) results.textContent = err.message;
      }
    }
    step.querySelector('[data-action=find]').onclick = search;
    input.oninput = () => {
      reset();
      if (input.value.trim()) timer = setTimeout(search, 260);
    };
    input.onkeydown = event => {
      if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); search(); }
    };
  }

  async function attachRewards(form, reward, locked, changed) {
    const { rewardPool: select, rewardLabel: label } = form.elements;
    const hint = form.querySelector('.gp-stock');
    // 先保留已保存的选项。加载中或读取失败时保存其他字段也不会清空原奖励。
    if (reward) {
      select.add(new Option(t('原奖励池', 'Saved reward pool'), reward.poolId, true, true));
      label.value = reward.label;
    }
    function showLabel() {
      label.parentElement.hidden = !select.value;
      label.disabled = locked || !select.value;
    }
    showLabel();
    if (locked && !reward) return;
    hint.textContent = t('正在读取奖励池…', 'Loading reward pools…');
    try {
      const { pools } = await request('reward-pools');
      if (!form.isConnected) return;
      if (reward && pools.some(pool => pool.id === reward.poolId)) select.remove(1);
      for (const pool of pools) {
        const count = Number(pool.available_codes);
        select.add(new Option(`${window.i18n.content('rewardPool', pool.pool_name)} · ${t('可用', 'Available')} ${count}`, pool.id));
      }
      select.value = reward?.poolId || '';
      select.disabled = locked;
      function update(reset) {
        const pool = pools.find(p => p.id === select.value);
        showLabel();
        if (reset) {
          label.value = reward && select.value === reward.poolId ? reward.label : (pool?.pool_name || '').trim().slice(0, 60);
          label.setCustomValidity('');
          changed();
        }
        hint.textContent = '';
        if (select.value && !pool) hint.textContent = t('原奖励池已不存在。', 'The saved reward pool no longer exists.');
        else if (!pools.length) hint.textContent = t('暂无奖励池。', 'No reward pools yet.');
        else if (pool && !Number(pool.available_codes)) hint.textContent = t('暂无可用兑换码，请及时补充。', 'No available codes. Please restock.');
      }
      select.onchange = () => update(true);
      update(false);
    } catch {
      hint.textContent = t('暂时无法读取奖励池，请重新打开编辑器重试。', 'Reward pools unavailable. Reopen the editor to retry.');
    }
  }

  function openEditor(task, copy = false) {
    const editing = !!task?.id && !copy;
    const locked = editing && Number(task.claimedCount) > 0;
    const title = editing ? t('编辑任务', 'Edit task') : copy ? t('复制新建', 'Duplicate task') : t('新建任务', 'New task');
    const dialog = makeDialog(title, `
      <form autocomplete="off">
        <div class="gp-body">
          <div class="gp-fields">
            <label>${t('任务标题', 'Task title')}
              <input name="title" required maxlength="100" autofocus placeholder="${t('用一句话说明任务', 'Name this task')}">
            </label>
            <label>${t('任务说明（选填）', 'Description (optional)')}
              <textarea name="description" maxlength="500" rows="2" placeholder="${t('给玩家的路线提示或任务背景', 'Add directions or background for players')}"></textarea>
            </label>
            <div class="gp-reward">
              <label>${t('完成奖励（选填）', 'Completion reward (optional)')}
                <select name="rewardPool" disabled><option value="">${t('不发奖励', 'No reward')}</option></select>
              </label>
              <label hidden>${t('奖励名称（玩家可见）', 'Reward name shown to players')}
                <input name="rewardLabel" required disabled maxlength="60" placeholder="${t('例如周末优惠券', 'e.g. Weekend voucher')}">
              </label>
              <small class="gp-stock" aria-live="polite"></small>
              <small>${t('在「经济系统 → 奖励管理」建池、导入兑换码。接取任务不预留库存，缺货时玩家可在补货后再领。',
                'Create pools and import codes in Economy System → Rewards. Accepting a task does not reserve stock. Players can retry after a restock.')}</small>
            </div>
            <h3>${t('任务步骤', 'Steps')}</h3>
            <p>${locked
              ? t('已有玩家接取，只能修改标题和说明。要修改步骤或奖励，请复制新建。', 'This task has participants. Only the title and description can change. Duplicate it to edit steps or rewards.')
              : t('玩家需按顺序完成 1–5 步。可以搜索世界物体填入地点，也可手填坐标。请确保玩家能进入判定范围。',
                'Players follow 1–5 steps in order. Find a world object or enter coordinates. Choose an area players can reach.')}</p>
            <div class="gp-steps"></div>
            ${locked ? '' : action('add', t('＋ 添加步骤', '+ Add step'))}
          </div>
          <aside><h3>${t('任务预览', 'Task preview')}</h3><div class="gp-sample"></div></aside>
        </div>
        <footer>
          <span role="alert"></span>
          <div class="gp-row">
            ${action('cancel', t('取消', 'Cancel'))}
            <button type="submit" value="draft">${t('保存草稿', 'Save draft')}</button>
            <button type="submit" value="published" class="gp-primary">${t('保存并发布', 'Save & publish')}</button>
          </div>
        </footer>
      </form>`);
    const form = dialog.querySelector('form');
    const fields = form.elements;
    const steps = form.querySelector('.gp-steps');
    const add = form.querySelector('[data-action=add]');
    let dirty = false;
    fields.title.value = task?.title || '';
    if (copy) {
      const suffix = t('（副本）', ' (copy)');
      fields.title.value = task.title.slice(0, 100 - suffix.length) + suffix;
    }
    fields.description.value = task?.description || '';
    attachRewards(form, task?.reward, locked, changed);

    function readStep(step) {
      const value = name => step.querySelector(`[name="${name}"]`).value.trim();
      const number = name => value(name) === '' ? '' : Number(value(name));
      const result = {type: value('type'), label: value('label'), x: number('x'), z: number('z'), radius: number('radius')};
      if (result.type === 'inspect') result.message = value('message');
      return result;
    }
    function readTask() {
      return {
        title: fields.title.value.trim(), description: fields.description.value.trim(),
        reward: fields.rewardPool.value ? {poolId: fields.rewardPool.value, label: fields.rewardLabel.value.trim()} : null,
        objectives: locked ? task.objectives : Array.from(steps.children, readStep)
      };
    }
    function refresh() {
      const total = steps.children.length;
      if (add) add.disabled = total >= 5;
      Array.from(steps.children).forEach((step, index) => {
        step.querySelector('.gp-number').textContent = index + 1;
        if (locked) return;
        step.querySelector('[data-action=up]').disabled = index === 0;
        step.querySelector('[data-action=down]').disabled = index === total - 1;
        step.querySelector('[data-action=remove]').disabled = total === 1;
      });
      form.querySelector('.gp-sample').innerHTML = preview(readTask());
    }
    function changed() {
      dirty = true;
      form.querySelector('[role=alert]').textContent = '';
      refresh();
    }
    function addStep(obj = { type: 'reach_position', radius: 5 }) {
      const step = document.createElement('fieldset');
      step.className = 'gp-step';
      step.disabled = locked;
      const searchLabel = t('输入世界物体名称', 'Search world objects');
      step.innerHTML = `
        <div class="gp-row">
          <span class="gp-number"></span>
          <select name="type" aria-label="${t('完成方式', 'Action')}">
            <option value="reach_position">${typeLabel('reach_position')}</option>
            <option value="inspect">${typeLabel('inspect')}</option>
          </select>
          ${locked ? '' : `<div class="gp-row">
            ${action('up', t('上移', 'Up'))}
            ${action('down', t('下移', 'Down'))}
            ${action('remove', t('移除', 'Remove'), 'gp-danger')}
          </div>`}
        </div>
        ${locked ? '' : `<div class="gp-search">
          <input type="search" maxlength="80" placeholder="${searchLabel}" aria-label="${searchLabel}">
          ${action('find', t('查找地点', 'Find place'))}
        </div><div class="gp-results" aria-live="polite"></div>`}
        <label>${t('地点名称', 'Location name')}<input name="label" required maxlength="80"></label>
        <div class="gp-coords">
          <label>X<input name="x" type="number" required min="-100000" max="100000" step="any"></label>
          <label>Z<input name="z" type="number" required min="-100000" max="100000" step="any"></label>
          <label>${t('半径（米）', 'Radius (m)')}<input name="radius" type="number" required min="1" max="30" step="any"></label>
        </div>
        <label>${t('查看内容', 'Inspection text')}
          <textarea name="message" maxlength="400" rows="2" placeholder="${t('玩家在范围内按 F 查看时显示的内容', 'Shown when a player presses F within range')}"></textarea>
        </label>`;
      for (const name of ['type', 'label', 'x', 'z', 'radius', 'message']) {
        step.querySelector(`[name="${name}"]`).value = obj[name] ?? '';
      }
      const select = step.querySelector('select');
      const message = step.querySelector('textarea');
      function syncAction() {
        const inspect = select.value === 'inspect';
        message.parentElement.hidden = !inspect;
        message.required = inspect;
        message.disabled = !inspect;
      }
      syncAction();
      select.onchange = () => { syncAction(); changed(); };
      steps.append(step);
      if (locked) return;
      attachSearch(step, changed);
      step.querySelector('[data-action=up]').onclick = () => {
        steps.insertBefore(step, step.previousElementSibling);
        changed();
        select.focus();
      };
      step.querySelector('[data-action=down]').onclick = () => {
        step.nextElementSibling.after(step);
        changed();
        select.focus();
      };
      step.querySelector('[data-action=remove]').onclick = () => {
        step.remove();
        changed();
      };
    }

    if (task) task.objectives.forEach(addStep);
    else addStep();
    if (add) add.onclick = () => {
      if (steps.children.length >= 5) return;
      addStep();
      changed();
      steps.lastElementChild.querySelector('select').focus();
      steps.lastElementChild.scrollIntoView({block: 'nearest'});
    };
    form.oninput = event => {
      if (event.target.type !== 'search') {
        event.target.setCustomValidity('');
        changed();
      }
    };
    form.onsubmit = event => {
      event.preventDefault();
      if (saving) return;
      for (const input of form.querySelectorAll('[required]:enabled')) {
        if (!input.value.trim()) {
          input.setCustomValidity(t('请填写有效内容', 'Enter a value'));
          input.reportValidity();
          return;
        }
      }
      const payload = readTask();
      payload.status = event.submitter?.value || 'draft';
      if (editing) payload.updated_at = task.updated_at;
      write(editing ? 'tasks/' + encodeURIComponent(task.id) : 'tasks', editing ? 'PUT' : 'POST', payload,
        payload.status === 'published' ? t('已发布到「玩法」', 'Published to Gameplay') : t('草稿已保存', 'Draft saved'), dialog);
    };
    function cancel() {
      if (!saving && (!dirty || confirm(t('放弃尚未保存的修改？', 'Discard unsaved changes?')))) dialog.close();
    }
    dialog.oncancel = event => { event.preventDefault(); cancel(); };
    dialog.querySelector('[data-action=close]').onclick = cancel;
    form.querySelector('[data-action=cancel]').onclick = cancel;
    refresh();
    dialog.showModal();
  }

  window.addEventListener('genesis:locale', () => {
    if (root.querySelector('.gp-list')) render();
  });
  return {load};
})();

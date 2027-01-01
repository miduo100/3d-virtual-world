// 模型画质与性能。世界信息和 LOD 共用接口，分别维护草稿与保存状态。
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const panel = $('lod-settings-card');
  if (!panel) return;

  const t = (zh, en) => window.adminText(zh, en);
  const format = n => n.toLocaleString('en-US');
  const WS_API = '/api/config/world-settings';
  const API = '/api/admin/model-lod';
  const BATCH_LIMIT = 3, MAX_ROUNDS = 1000;
  const bands = [
    ['lod-near-dist', 'lod_near_dist', 5, 150, '高模最远距离（米）', 'High detail up to (m)'],
    ['lod-mid-dist', 'lod_mid_far_dist', 10, 300, '中模最远距离（米）', 'Medium detail up to (m)'],
    ['lod-far-dist', 'lod_far_dist', 50, 2000, '低模最远距离（米）', 'Low detail up to (m)']
  ];
  const faces = ['lod-mid-max-faces', 'lod_mid_max_faces', 1000, 5000000, '中模面数上限', 'Medium triangle limit'];
  const percent = ['lod-mid-percent', 'lod_mid_percent', 1, 99, '中模保留比例（%）', 'Triangles retained (%)'];
  const low = ['lod-low-target-faces', 'lod_low_target_faces', 16, 2000, '低模目标面数', 'Low triangle target'];
  const allFields = [...bands, faces, percent, low];
  const stats = [
    ['total', '模型总数', 'Total models'], ['midCount', '已有中模', 'Medium'],
    ['lowCount', '已有低模', 'Low'], ['pending', '待生成', 'Pending'],
    ['lowPolySkipped', '无需生成', 'Skipped (low poly)']
  ];
  const labels = {
    title: ['模型画质与性能', 'Model quality and performance'],
    enabled: ['启用 LOD 分级渲染', 'Enable level of detail (LOD)'],
    distance: ['分带距离', 'Distance thresholds'],
    distanceHint: ['按玩家到模型表面的距离切换', 'Measured from the player to the model surface'],
    compression: ['变体压缩标准', 'Variant compression'],
    modeHint: ['中模方式二选一，低模单独设置', 'Choose one method for medium. Set low separately.'],
    faces: ['按面数上限', 'Triangle limit'], percent: ['按压缩百分比', 'By percentage'],
    low: ['低模', 'Low detail'], save: ['保存模型设置', 'Save model settings'],
    existing: ['已有模型', 'Existing models'], refresh: ['刷新状态', 'Refresh status'],
    regen: ['按当前标准重生成', 'Rebuild to saved targets'],
    confirm: ['确认重生成', 'Confirm rebuild'], cancel: ['取消', 'Cancel'],
    confirmHint: ['将分批处理缺失或超标的中低模，每批最多 3 个模型。处理期间可以切换栏目，请勿刷新页面。', 'Rebuild missing or oversized variants in batches of up to 3 models. You can switch tabs, but keep this page open.']
  };
  let saved = null, status, dirty = false, loading = false, saving = false, running = false;
  let loadVersion = 0, syncUntil = 0;
  const label = key => `<span data-lod-label="${key}"></span>`;
  function numericField([id, , min, max, zh, en]) {
    labels[id] = [zh, en];
    return `<label class="lod-field">${label(id)}
      <input id="${id}" type="number" min="${min}" max="${max}" step="1" required aria-describedby="lod-validation">
    </label>`;
  }
  function method(value, field) {
    return `<div class="lod-method">
      <label class="lod-toggle"><input type="radio" name="lod-mid-cap-mode" value="${value}" id="lod-mode-${value}">${label(value)}</label>
      ${numericField(field)}
    </div>`;
  }
  // 静态模板只写入本模块的常量。接口返回值均通过 value 或 textContent 回填。
  panel.innerHTML = `
    <header class="lod-row">
      <h3>${label('title')}</h3>
      <label class="lod-toggle"><input type="checkbox" id="lod-enabled-checkbox">${label('enabled')}</label>
    </header>
    <div class="lod-row lod-divider"><strong>${label('distance')}</strong><small>${label('distanceHint')}</small></div>
    <div class="lod-grid lod-distances">${bands.map(numericField).join('')}</div>
    <div id="lod-band-preview" class="lod-preview" aria-live="polite"></div>
    <div class="lod-row lod-divider"><strong id="lod-mode-title">${label('compression')}</strong><small>${label('modeHint')}</small></div>
    <div class="lod-grid" id="lod-mid-cap-mode" role="group" aria-labelledby="lod-mode-title">
      ${method('faces', faces)}
      ${method('percent', percent)}
      <div class="lod-method"><strong>${label('low')}</strong>${numericField(low)}</div>
    </div>
    <div id="lod-compression-preview" class="lod-preview" aria-live="polite"></div>
    <div id="lod-validation" role="alert"></div>
    <div class="lod-row">
      <small id="lod-mode-help"></small>
      <button type="button" class="cfg-btn cfg-primary" id="lod-save-btn">${label('save')}</button>
    </div>
    <div id="lod-save-msg" role="status"></div>
    <div class="lod-row lod-divider">
      <strong>${label('existing')}</strong>
      <button type="button" class="cfg-btn cfg-ghost" id="lod-refresh-btn">${label('refresh')}</button>
    </div>
    <div id="lod-status-line" aria-live="polite"></div>
    <div class="lod-row">
      <small id="lod-regen-hint"></small>
      <button type="button" class="cfg-btn" id="lod-regen-btn" aria-expanded="false" aria-controls="lod-confirm">${label('regen')}</button>
    </div>
    <div id="lod-confirm" hidden>
      <strong id="lod-confirm-target"></strong>
      <small>${label('confirmHint')}</small>
      <div class="lod-confirm-actions">
        <button type="button" class="cfg-btn cfg-primary" id="lod-confirm-btn">${label('confirm')}</button>
        <button type="button" class="cfg-btn" id="lod-cancel-btn">${label('cancel')}</button>
      </div>
    </div>
    <div id="lod-progress" role="status"></div>`;

  async function request(method, url, body) {
    const options = {method, cache: 'no-store', headers: {Authorization: 'Bearer ' + (localStorage.getItem('adminToken') || '')}};
    if (body) {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    const response = await fetch(url, options);
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || data.success === false) throw new Error(data?.error || 'HTTP ' + response.status);
    return data;
  }

  function message(id, text, isError = false) {
    const el = $(id);
    el.textContent = text;
    el.classList.toggle('lod-error', isError);
  }

  function renderStatus() {
    const line = $('lod-status-line');
    if (!status || status.dbError) {
      const pending = loading || status === undefined;
      message('lod-status-line', pending ? t('正在读取模型统计…','Loading model counts…')
        : t('模型统计暂不可用，请刷新状态。','Model counts unavailable. Refresh to retry.'), !pending);
      return;
    }
    line.classList.remove('lod-error');
    line.replaceChildren();
    for (const [key, zh, en] of stats) {
      const text = document.createElement('span');
      const count = document.createElement('b');
      count.textContent = Number.isFinite(status[key]) ? format(status[key]) : '—';
      text.append(t(zh, en) + ' ', count);
      line.append(text);
    }
  }

  function fill(ws) {
    if (typeof ws?.lod_enabled !== 'boolean' || !['faces','percent'].includes(ws.lod_mid_cap_mode)
        || !allFields.every(([,key]) => Number.isFinite(ws[key]))) {
      throw new Error(t('未能获取完整的模型设置。','Incomplete model settings.'));
    }
    $('lod-enabled-checkbox').checked = ws.lod_enabled;
    $('lod-mode-faces').checked = ws.lod_mid_cap_mode === 'faces';
    $('lod-mode-percent').checked = ws.lod_mid_cap_mode === 'percent';
    allFields.forEach(([id,key]) => { $(id).value = ws[key]; });
    saved = ws;
    dirty = false;
  }

  // 只校验和提交选中的中模参数。未选中的参数值保留在服务端。
  function updatePanel() {
    const byPercent = $('lod-mode-percent').checked;
    const active = byPercent ? percent : faces;
    const inactive = byPercent ? faces : percent;
    const locked = !saved || saving || running;
    const values = {lod_enabled: $('lod-enabled-checkbox').checked, lod_mid_cap_mode: byPercent ? 'percent' : 'faces'};
    for (const input of panel.querySelectorAll('input')) input.disabled = locked || input.id === inactive[0];
    const errors = [];
    for (const [id,key,min,max,zh,en] of allFields) {
      const el = $(id);
      el.removeAttribute('aria-invalid');
      if (!saved || id === inactive[0]) continue;
      const n = el.valueAsNumber;
      values[key] = n;
      if (!Number.isInteger(n) || n < min || n > max) {
        el.setAttribute('aria-invalid', 'true');
        errors.push(t(zh + '须为 ' + format(min) + ' 至 ' + format(max) + ' 的整数。', en + ' must be an integer from ' + format(min) + ' to ' + format(max) + '.'));
      }
    }
    const {lod_near_dist: near, lod_mid_far_dist: mid, lod_far_dist: far} = values;
    if (saved && (near >= mid || mid >= far)) {
      $('lod-mid-dist').setAttribute('aria-invalid', 'true');
      errors.push(t('最远距离应按高模、中模、低模依次增大。','Distances must increase from high to medium to low.'));
    }
    const valid = !!saved && !errors.length;
    const changed = !!saved && ['lod_mid_cap_mode',active[1],low[1]].some(k => values[k] !== saved[k]);
    $('lod-validation').textContent = errors.join(' ');
    $('lod-save-btn').disabled = locked || !valid;
    $('lod-refresh-btn').disabled = loading || saving || running;
    $('lod-regen-btn').disabled = locked || !valid || changed || loading || !status || !!status.dbError;
    $('lod-confirm-btn').disabled = $('lod-regen-btn').disabled;
    $('lod-band-preview').textContent = !saved ? '' : !values.lod_enabled ?
      t('关闭后全部使用高模，保留分带距离设置。','When disabled, all models use high detail. Distances are retained.') :
      bands.some(([id]) => $(id).hasAttribute('aria-invalid')) ? '' :
      t(`高模 ≤ ${near} 米　→　中模 ≤ ${mid} 米　→　低模 ≤ ${far} 米　→　更远显示蓝色方块`,
        `High ≤ ${near} m → Medium ≤ ${mid} m → Low ≤ ${far} m → Blue blocks beyond`);

    $('lod-mode-help').textContent = !saved ? '' : byPercent
      ? t('百分比表示保留的面数比例，不套用面数上限。','This is the share of triangles retained, without a fixed limit.')
      : t('源模型未超过上限时，中模通常保留约 25% 的面数。','Models within the limit normally retain about 25% of triangles.');
    const cap = values.lod_mid_max_faces, pct = values.lod_mid_percent, target = values.lod_low_target_faces;
    // 与 services/modelLod.js 对普通模型的目标比例保持一致，实际生成面数可能有偏差。
    const estimate = byPercent ? 80000 * pct / 100 : (80000 > cap ? cap : 20000);
    const showExample = saved && ![active,low].some(([id]) => $(id).hasAttribute('aria-invalid'));
    $('lod-compression-preview').textContent = !showExample ? '' :
      t(`以 8 万面模型为例，中模目标约 ${format(estimate)} 面，低模目标 ${format(target)} 面。`,
        `For an 80,000-triangle model, the targets are about ${format(estimate)} at medium and ${format(target)} at low detail.`);
    $('lod-regen-hint').textContent = changed
      ? t('压缩标准有改动，请先保存再重生成。','Save the new compression targets before rebuilding.')
      : Date.now() < syncUntil
        ? t('压缩标准最多需要 60 秒同步，建议同步后再重生成。','Allow up to 60 seconds for compression changes to sync before rebuilding.')
        : t('仅处理缺失或超标的中低模。调整距离无需重生成。','Only missing or oversized variants are rebuilt. Distance changes need no rebuild.');
    if (showExample) {
      const targetText = byPercent ? t(`中模保留 ${pct}%`, `Medium retains ${pct}%`) : t(`中模上限 ${format(cap)} 面`, `Medium limit ${format(cap)}`);
      $('lod-confirm-target').textContent = targetText + t(`，低模目标 ${format(target)} 面。`, `, low target ${format(target)} triangles.`);
    }
    return {values, valid, changed};
  }

  function refreshLodLabels() {
    for (const el of panel.querySelectorAll('[data-lod-label]')) el.textContent = t(...labels[el.dataset.lodLabel]);
    renderStatus();
    updatePanel();
  }
  function confirmVisible(show) {
    $('lod-confirm').hidden = !show;
    $('lod-regen-btn').setAttribute('aria-expanded', String(show));
    if (show) $('lod-cancel-btn').focus();
  }

  async function loadLodStatus(silent, worldSettings) {
    if (saving || running) return status;
    const version = ++loadVersion;
    loading = true;
    confirmVisible(false);
    updatePanel();
    renderStatus();
    // 刷新统计和加载设置彼此独立，编辑中的草稿不被切换栏目或世界信息回显覆盖。
    const settings = async () => {
      if (dirty && saved) return;
      try {
        const ws = worldSettings || await request('GET', WS_API);
        if (version !== loadVersion || dirty) return;
        fill(ws);
        message('lod-save-msg', '');
      } catch (error) {
        if (version !== loadVersion || dirty) return;
        saved = null;
        message('lod-save-msg', t('读取模型设置失败，请刷新状态重试。','Could not load model settings. Refresh to retry.') + ' ' + error.message, true);
      }
      updatePanel();
    };
    const statsRequest = request('GET', API + '/status').catch(() => null);
    const [,data] = await Promise.all([settings(), statsRequest]);
    if (version !== loadVersion) return status;
    status = data;
    loading = false;
    renderStatus();
    updatePanel();
    if (!silent && saved && status && !status.dbError) message('lod-save-msg', t('状态已刷新。','Status refreshed.'));
    return status;
  }

  async function saveLodEnabled() {
    const {valid, values, changed} = updatePanel();
    if (saving || running || !valid) return;
    // 与世界表单互斥，避免先读取的世界信息覆盖并发保存的新值。
    if ($('cfg-world-form')?.getAttribute('aria-busy') === 'true') {
      message('lod-save-msg', t('世界信息正在更新，请稍后再保存模型设置。','World settings are updating. Save model settings when finished.'), true);
      return;
    }
    saving = true;
    panel.setAttribute('aria-busy', 'true');
    confirmVisible(false);
    updatePanel();
    message('lod-save-msg', t('保存中…','Saving…'));
    try {
      // 服务端要求完整的世界名称与地址，用最新的已保存值，避免顺带提交其他面板的草稿。
      const current = await request('GET', WS_API);
      if (!current.world_name || !current.world_url) throw new Error(t('请先保存世界名称和对外访问地址。','Save the world name and public address first.'));
      const result = await request('PUT', WS_API, {
        world_name: current.world_name, world_url: current.world_url, world_description: current.world_description || '', ...values
      });
      if (!result.success) throw new Error(t('保存失败。','Save failed.'));
      fill({...current, ...values});
      if (changed) {
        syncUntil = Date.now() + 60000;
        setTimeout(updatePanel, 60050);
      }
      message('lod-save-msg', t('模型设置已保存。','Model settings saved.') + (result.fedSyncWarning || ''), !!result.fedSyncWarning);
    } catch (error) {
      message('lod-save-msg', t('保存失败。','Save failed. ') + error.message, true);
    } finally {
      saving = false;
      panel.setAttribute('aria-busy', 'false');
      updatePanel();
    }
  }

  function runLodRegen() {
    updatePanel();
    if (!$('lod-regen-btn').disabled) confirmVisible(true);
  }
  async function rebuild() {
    if ($('lod-confirm').hidden || $('lod-confirm-btn').disabled || running) return;
    confirmVisible(false);
    running = true;
    updatePanel();
    let processed = 0, succeeded = 0, failed = 0;
    const progress = () => t(`已处理 ${processed} 个，成功 ${succeeded} 个，失败 ${failed} 个`,
      `Processed ${processed} · ${succeeded} succeeded · ${failed} failed`);
    try {
      message('lod-progress', t('正在扫描缺失或超标的中低模…','Checking missing or oversized variants…'));
      for (let round = 0; round < MAX_ROUNDS; round++) {
        const result = await request('POST', API + '/regen', {limit: BATCH_LIMIT});
        if (!Number.isInteger(result.processed)) throw new Error(t('无法读取处理结果。','Invalid batch response.'));
        processed += result.processed;
        succeeded += result.succeeded || 0;
        failed += result.failed || 0;
        const last = result.results?.[result.results.length - 1];
        message('lod-progress', progress() + (last ? ` · ${last.name} → ${last.mid || '—'}` : ''));
        if (!result.processed || result.remaining === 0) break;
        if (round + 1 === MAX_ROUNDS) throw new Error(t('达到批次上限，请再次点击继续。','Batch limit reached. Start again to continue.'));
      }
      message('lod-progress', processed ? progress() : t('本次没有可处理的模型。','No models to process.'), !!failed);
    } catch (error) {
      message('lod-progress', t('重生成中断。','Rebuild stopped. ') + progress() + ' · ' + error.message, true);
    } finally {
      status = await request('GET', API + '/status').catch(() => null);
      running = false;
      renderStatus();
      updatePanel();
    }
  }

  panel.addEventListener('input', () => {
    dirty = true;
    confirmVisible(false);
    message('lod-save-msg', '');
    updatePanel();
  });
  $('lod-save-btn').addEventListener('click', saveLodEnabled);
  $('lod-refresh-btn').addEventListener('click', () => loadLodStatus(false));
  $('lod-regen-btn').addEventListener('click', runLodRegen);
  $('lod-confirm-btn').addEventListener('click', rebuild);
  $('lod-cancel-btn').addEventListener('click', () => {
    confirmVisible(false);
    $('lod-regen-btn').focus();
  });
  window.loadLodStatus = loadLodStatus;
  window.refreshLodStatus = () => loadLodStatus(false);
  window.saveLodEnabled = saveLodEnabled;
  window.runLodRegen = runLodRegen;
  window.refreshLodLabels = refreshLodLabels;
  refreshLodLabels();
})();

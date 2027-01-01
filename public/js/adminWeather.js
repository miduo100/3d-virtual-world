/**
 * 济宁米多信息科技有限公司 版权所有
 * 天气与天空共用一份草稿，只有“立即应用并广播”写入天气配置。
 */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const panel = $('world-sub-weather');
  const types = [...panel.querySelectorAll('.weather-type-btn')];
  const name = key => types.find(b => b.dataset.type === key)?.textContent.trim() || key;
  const minutes = n => n + adminText(' 分钟', ' min');
  const sky = window.adminSky;
  const url = '/api/config/weather';
  const fields = [
    ['intensity', $('weather-intensity'), $('weather-intensity-val')],
    ['wind', $('weather-wind'), $('weather-wind-val')],
    ['cycle_interval', $('weather-cycle-interval'), $('weather-cycle-val')]
  ];
  let saved, draft, busy = false, refreshTimer;

  // sky 是按天气解析后的展示结果。sky_id 才是关闭联动时要恢复的固定天空。
  function config(data) {
    const map = {};
    for (const btn of types) {
      const key = btn.dataset.type;
      const slot = data.sky_map?.[key];
      if (data.sky_link && slot?.id && slot.id !== 'default') {
        map[key] = { id: String(slot.id), env: !!slot.env };
      }
    }
    return {
      type: data.type, intensity: data.intensity ?? 50, wind: data.wind ?? 20,
      auto_cycle: !!data.auto_cycle, cycle_interval: data.cycle_interval ?? 30,
      sky_id: String(data.sky_id ?? (data.sky_link ? null : data.sky?.id) ?? 'default'),
      sky_link: !!data.sky_link, sky_map: map
    };
  }
  const differs = (a, b) => JSON.stringify(config(a)) !== JSON.stringify(config(b));
  const invalid = () => fields.find(([key, , number]) =>
    (key !== 'cycle_interval' || draft.auto_cycle) && number.hasAttribute('aria-invalid'));
  const dirty = () => !!saved && (!!invalid() || differs(saved, draft));
  const skyLabel = c => (c.sky_link ? adminText('联动天空 ', 'Linked sky ') : adminText('天空 ', 'Sky ')) + sky.name(c);

  function stats(c) {
    const parts = [adminText('风力 ', 'Wind ') + c.wind + '%',
      c.auto_cycle ? adminText('每 ', 'Every ') + minutes(c.cycle_interval) + adminText('随机切换', '') : adminText('固定天气', 'Fixed weather')];
    if (c.type !== 'clear') parts.unshift(adminText('强度 ', 'Intensity ') + c.intensity + '%');
    return parts.join(' · ');
  }

  function renderSaved() {
    const locale = window.i18n.getCurrentLocale();
    $('weather-broadcast-status').textContent = [name(saved.type), stats(saved), skyLabel(saved)].join(' · ');
    const times = [];
    if (saved.updated_at) times.push(adminText('上次更新 ', 'Updated ') + new Date(saved.updated_at).toLocaleString(locale));
    const due = Date.parse(saved.last_switch_at) + saved.cycle_interval * 60000;
    if (saved.auto_cycle && Number.isFinite(due)) {
      times.push(due > Date.now() ? adminText('预计下次切换 ', 'Next change around ') +
        new Date(due).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }) :
        adminText('等待服务器切换', 'Waiting for the server to switch'));
    }
    $('weather-updated').textContent = times.join('  ·  ');
  }

  function renderPreview() {
    const bad = invalid();
    $('weather-state').textContent = bad
      ? adminText('请输入范围内的整数 ', 'Enter a whole number ') + bad[2].min + '–' + bad[2].max
      : dirty() ? adminText('有未应用的更改', 'Unapplied changes') : '';
    $('weather-preview-text').textContent = name(draft.type);
    $('weather-preview-sky').textContent = skyLabel(draft);
    $('weather-preview-stats').textContent = stats(draft);
    window.AdminWeatherPreview?.render($('weather-illustration'), {
      type: draft.type, intensity: draft.intensity, wind: draft.wind, sky: sky.selected(draft)
    });
  }

  function render(editingNumber) {
    for (const btn of types) btn.setAttribute('aria-pressed', btn.dataset.type === draft.type);
    $('wx-clear-note').hidden = draft.type !== 'clear';
    $('wx-intensity-label').textContent = {
      clear: adminText('降水与雾气强度', 'Precipitation & fog'),
      rain: adminText('降雨强度', 'Rain intensity'),
      snow: adminText('降雪强度', 'Snow intensity'),
      fog: adminText('雾气浓度', 'Fog density'),
      storm: adminText('雷暴强度', 'Storm intensity')
    }[draft.type];
    $('weather-auto-cycle').checked = draft.auto_cycle;
    $('weather-cycle-opts').hidden = !draft.auto_cycle;
    for (const [key, range, number] of fields) {
      range.value = draft[key];
      if (editingNumber !== number && !number.hasAttribute('aria-invalid')) number.value = range.value;
      const fill = 100 * (range.valueAsNumber - Number(range.min)) / (Number(range.max) - Number(range.min));
      range.style.setProperty('--fill', fill + '%');
      range.setAttribute('aria-valuetext', key === 'cycle_interval' ? minutes(range.value) : range.value + '%');
    }
    for (const btn of $('wx-interval-presets').children) {
      btn.textContent = minutes(btn.value);
      btn.setAttribute('aria-pressed', Number(btn.value) === draft.cycle_interval);
    }
    sky.render(draft);
    renderPreview();
  }

  function accept(data) {
    saved = data;
    draft = config(data);
    for (const [, , number] of fields) number.removeAttribute('aria-invalid');
    renderSaved();
    render();
    // 服务端每分钟检查一次。只在循环开启且页面可见时读最新结果，不覆盖本地草稿。
    clearTimeout(refreshTimer);
    if (saved.auto_cycle) {
      const due = Date.parse(data.last_switch_at) + data.cycle_interval * 60000;
      const wait = due > Date.now() ? due - Date.now() + 1000 : 30000;
      refreshTimer = setTimeout(refresh, Math.min(wait, 60000));
    }
  }

  async function read() {
    const response = await fetch(url, { cache: 'no-store' });
    const data = await response.json();
    if (!response.ok || !types.some(b => b.dataset.type === data.type)) throw new Error(data.error || 'HTTP ' + response.status);
    return data;
  }

  async function refresh() {
    if (!panel.getClientRects().length) return;
    refreshTimer = setTimeout(refresh, 30000);
    const editing = () => busy || dirty() || document.activeElement?.matches('#weather-fields :is(input, select)');
    if (document.hidden || editing()) return;
    const before = saved;
    try {
      const data = await read();
      if (before === saved && !editing()) accept(data);
    } catch (_) { /* 保留上次读取结果，下一轮重试 */ }
  }

  async function run(status, action) {
    if (busy) return;
    busy = true;
    $('weather-fields').disabled = $('weather-apply').disabled = $('weather-reload').disabled = true;
    $('weather-error').hidden = true;
    $('weather-state').textContent = status;
    try {
      await action();
    } catch (error) {
      $('weather-error').textContent = adminText('操作失败，请重试。', 'Operation failed. Please retry. ') + error.message;
      $('weather-error').hidden = false;
    } finally {
      busy = false;
      $('weather-fields').disabled = $('weather-apply').disabled = !saved;
      $('weather-reload').disabled = false;
      $('weather-state').textContent = '';
      if (saved) renderPreview();
    }
  }

  function load(reload = false) {
    if (dirty() && (!reload || !confirm(adminText('重新加载会丢弃未应用的天气和天空设置，继续吗？', 'Discard pending weather and sky changes and reload?')))) return;
    return run(adminText('加载中…', 'Loading…'), async () => {
      const [data, library] = await Promise.all([read(), sky.fetchLibrary()]);
      sky.setLibrary(library);
      accept(data);
    });
  }

  function apply() {
    for (const [key, , input] of fields) {
      if ((key !== 'cycle_interval' || draft.auto_cycle) && !input.reportValidity()) return;
    }
    if (saved.sky_link && !draft.sky_link && Object.keys(saved.sky_map || {}).length &&
        !confirm(adminText('关闭联动并应用将清除各天气的天空分配，继续吗？', 'Applying with sky linking off clears per-weather assignments. Continue?'))) return;
    return run(adminText('正在广播…', 'Broadcasting…'), async () => {
      // 自动循环或其他管理员可能已经更改天气，避免用旧预览静默覆盖。
      const latest = await read();
      if (differs(latest, saved) && !confirm(adminText(
        '服务器天气已改变。仍要用当前预览覆盖并广播吗？', 'Weather changed on the server. Overwrite it with this preview and broadcast?'))) return;
      const response = await fetch(url, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(config(draft))
      });
      const data = await response.json();
      if (!response.ok || !data.success || !data.weather) throw new Error(data.error || 'HTTP ' + response.status);
      accept(data.weather);
      showToast(adminText('天气已应用并广播 · ', 'Weather applied and broadcast · ') + name(saved.type));
    });
  }

  for (const btn of types) btn.addEventListener('click', () => {
    draft.type = btn.dataset.type;
    render();
  });
  for (const [key, range, number] of fields) {
    number.required = true;
    for (const input of [range, number]) input.addEventListener('input', () => {
      if (!input.validity.valid) {
        number.setAttribute('aria-invalid', 'true');
        renderPreview();
        return;
      }
      number.removeAttribute('aria-invalid');
      draft[key] = input.valueAsNumber;
      render(input);
    });
  }
  for (const n of [5, 15, 30, 60, 120]) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.value = n;
    btn.onclick = () => {
      $('weather-cycle-val').removeAttribute('aria-invalid');
      draft.cycle_interval = n;
      render();
    };
    $('wx-interval-presets').append(btn);
  }
  $('weather-auto-cycle').onchange = e => { draft.auto_cycle = e.target.checked; render(); };
  $('weather-reload').onclick = () => load(true);
  $('weather-apply').onclick = apply;
  sky.init({ run, render, name, current: () => draft, saved: () => saved });
  window.addEventListener('genesis:locale', () => {
    if (saved) { sky.translate(); renderSaved(); render(); }
  });
  window.loadWeatherConfig = load;
})();

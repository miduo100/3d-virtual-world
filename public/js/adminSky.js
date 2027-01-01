/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 *
 * 天空选择和联动只编辑天气草稿。素材增删、素材本身的光照属性走天空库接口。
 */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const types = [...$('weather-type-btns').children].map(button => button.dataset.type);
  const skyNames = new Map([
    ['默认天空', 'Default sky'], ['晴天', 'Clear'], ['多云', 'Cloudy'], ['阴天', 'Overcast'],
    ['黄昏', 'Dusk'], ['夜晚', 'Night'], ['星空', 'Starry sky'],
    ['晴天带太阳 2K', 'Sunny sky 2K'], ['晴天带太阳 2K 正午', 'Midday sun 2K']
  ]);
  const display = sky => adminText(sky.name, skyNames.get(sky.name) || sky.name);
  let app, skies = [];
  const get = id => skies.find(s => String(s.id) === String(id));
  const slotId = (cfg, key) => String(cfg.sky_map?.[key]?.id ?? 'default');
  const selectedId = cfg => cfg.sky_link ? slotId(cfg, cfg.type) : String(cfg.sky_id ?? cfg.sky?.id ?? 'default');
  const selected = cfg => get(selectedId(cfg));
  function name(cfg) {
    const s = selected(cfg);
    return s ? display(s) : adminText('天空不可用', 'Sky unavailable');
  }

  async function request(path, options = {}) {
    const response = await fetch('/api/sky/' + path, { cache: 'no-store', ...options });
    const result = await response.json();
    if (!response.ok || !result.success) throw new Error(result.error || 'HTTP ' + response.status);
    return result;
  }

  const make = (tag, className, text) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text) element.textContent = text;
    return element;
  };

  function metadata(s) {
    if (s.kind === 'default') return adminText('随天气变色', 'Weather tint');
    if (s.kind === 'procedural') return adminText('程序生成', 'Procedural');
    const dims = s.width && s.height ? s.width + '×' + s.height : '';
    const bytes = s.size >= 1048576 ? (s.size / 1048576).toFixed(1) + ' MB'
      : s.size ? Math.ceil(s.size / 1024) + ' KB' : '';
    return [dims, bytes].filter(Boolean).join(' · ');
  }

  function card(s) {
    const button = make('button', 'wx-sky');
    button.type = 'button';
    button.dataset.id = s.id;
    button.title = display(s);
    const tile = make('span', 'wx-thumb');
    tile.dataset.preset = s.preset || s.kind;
    if (s.kind === 'procedural') {
      tile.style.setProperty('--zenith', s.top);
      tile.style.setProperty('--horizon', s.bottom);
    } else if (s.kind === 'hdr') {
      tile.textContent = 'HDR';
    } else if (s.url) {
      const img = make('img');
      img.alt = '';
      img.onerror = () => { tile.textContent = adminText('图片不可用', 'Image unavailable'); };
      img.src = s.url;
      tile.append(img);
    }
    button.append(tile, make('strong', '', display(s)), make('small', '', metadata(s)));
    button.onclick = () => {
      const c = app.current();
      if (c.sky_link) setSlot(c.type, s.id);
      else c.sky_id = String(s.id);
      app.render();
    };
    return button;
  }

  function setSlot(key, id) {
    const map = app.current().sky_map;
    if (id === 'default') delete map[key];
    else map[key] = { id: String(id), env: map[key]?.env ?? false };
  }

  function checkbox(label, onChange) {
    const el = make('label', 'wx-check');
    const input = make('input');
    input.type = 'checkbox';
    input.onchange = () => onChange(input);
    el.append(input, label);
    return el;
  }

  function slot(key) {
    const row = make('div', 'wx-slot');
    const label = make('label', '', app.name(key));
    const picker = make('select');
    picker.dataset.skykey = key;
    picker.id = label.htmlFor = 'sky-for-' + key;
    for (const s of skies) picker.add(new Option(display(s), s.id));
    picker.onchange = () => { setSlot(key, picker.value); app.render(); };
    const env = checkbox(adminText('用作环境光照', 'Environment lighting'), input => {
      app.current().sky_map[key].env = input.checked;
      app.render();
    });
    env.firstChild.dataset.skyenv = key;
    env.firstChild.setAttribute('aria-label', app.name(key) + ' · ' + env.textContent);
    env.title = window.i18n.t('adminSky.envTip');
    row.append(label, picker, env);
    return row;
  }

  function asset(s) {
    const row = make('div', 'wx-asset');
    const env = checkbox(adminText('用作环境光照', 'Environment lighting'), input => {
      app.run(adminText('保存光照…', 'Saving lighting…'), async () => {
        try {
          const data = await request(s.id, {
            method: 'PUT', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ use_env: input.checked })
          });
          s.use_env = data.sky.use_env;
          showToast(adminText('素材光照已保存，广播后同步', 'Lighting saved. Broadcast to sync.'));
        } finally { input.checked = s.use_env; }
      });
    });
    env.firstChild.checked = !!s.use_env;
    env.firstChild.setAttribute('aria-label', display(s) + ' · ' + env.textContent);
    const del = make('button', 'wx-button wx-remove', adminText('删除', 'Delete'));
    del.type = 'button';
    del.setAttribute('aria-label', del.textContent + ' ' + display(s));
    del.onclick = () => remove(s);
    row.append(make('strong', '', display(s)), make('small', 'wx-note', metadata(s)), env, del);
    return row;
  }

  function setLibrary(list) {
    skies = list;
    $('sky-library').replaceChildren(...skies.map(card));
    $('sky-link-rows').replaceChildren(...types.map(slot));
    const custom = skies.filter(s => !s.builtin);
    $('sky-assets').hidden = !custom.length;
    $('sky-assets-list').replaceChildren(...custom.map(asset));
  }

  function render(c) {
    $('sky-link-on').checked = c.sky_link;
    $('sky-link-rows').hidden = !c.sky_link;
    $('sky-mode-hint').textContent = c.sky_link
      ? adminText('下方点选只修改「' + app.name(c.type) + '」的天空', 'Tiles below change the ' + app.name(c.type) + ' sky only')
      : adminText('所有天气共用所选天空', 'Use one sky for all weather');
    for (const btn of $('sky-library').children) btn.setAttribute('aria-pressed', btn.dataset.id === selectedId(c));
    if (c.sky_link) {
      for (const key of types) {
        const select = $('sky-for-' + key);
        const env = select.nextElementSibling.firstChild;
        select.parentElement.classList.toggle('wx-current', key === c.type);
        select.value = slotId(c, key);
        env.disabled = !select.value || select.value === 'default';
        env.checked = !!c.sky_map[key]?.env;
      }
    }
  }

  function upload(input) {
    const file = input.files[0];
    if (!file) return;
    input.value = '';
    app.run(adminText('正在上传…', 'Uploading…'), async () => {
      const body = new FormData();
      body.append('file', file);
      const data = await request('upload', { method: 'POST', body });
      setLibrary([...skies, data.sky]);
      const c = app.current();
      if (c.sky_link) setSlot(c.type, data.sky.id);
      else c.sky_id = String(data.sky.id);
      app.render();
      showToast(data.warning || adminText('天空已上传并选中，应用后生效', 'Sky uploaded and selected. Apply to use it.'));
    });
  }

  function remove(s) {
    const used = c => String(c.sky_id) === String(s.id) || types.some(k => slotId(c, k) === String(s.id));
    // 删除接口不会清理 sky_map。先解除引用，避免后续广播因已删除的天空失败。
    if (used(app.saved()) || used(app.current())) {
      showToast(adminText('该天空仍被固定天空或联动设置使用，请先更换并应用。', 'Replace this fixed or linked sky and apply before deleting it.'), 'error');
      return;
    }
    if (!confirm(adminText('确定永久删除天空文件「' + s.name + '」？', 'Permanently delete the sky file “' + s.name + '”?'))) return;
    app.run(adminText('正在删除…', 'Deleting…'), async () => {
      await request(s.id, { method: 'DELETE' });
      setLibrary(skies.filter(item => item !== s));
      app.render();
      showToast(adminText('天空已删除', 'Sky deleted'));
    });
  }

  window.adminSky = {
    init(controller) {
      app = controller;
      $('sky-add').onclick = () => $('sky-file-input').click();
      $('sky-file-input').onchange = e => upload(e.target);
      $('sky-link-on').onchange = e => { app.current().sky_link = e.target.checked; app.render(); };
    },
    fetchLibrary: async () => (await request('list')).skies,
    setLibrary, translate: () => setLibrary(skies), selected, name, render
  };
})();
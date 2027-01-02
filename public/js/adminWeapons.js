// Weapon library and draft editor. Server values go into textContent, values or
// checked properties. The library and character assembly share RoleUI's API.
window.AdminWeapons = (() => {
  'use strict';
  const { $, obj, request, select, tr } = RoleUI;
  const preview = window.AdminSaberPreview;
  const page = $('page-weapons'), modal = $('weaponModal');
  const words = key => _tchT('adminWeapons.' + key);
  const t = name => words('wpn' + name);
  const styles = {
    qingfeng: { title:['青锋', 'Azure'], blade_color:'#00eaff', hilt_color:'#26313c', particle_type:'none' },
    chiyan:   { title:['赤焰', 'Ember'], blade_color:'#ff4516', hilt_color:'#422d26', particle_type:'spark' },
    yexian:   { title:['夜弦', 'Vesper'], blade_color:'#c544ff', hilt_color:'#33263e', particle_type:'dark' }
  };
  const effects = {none:'None',spark:'Spark',fire:'Fire',frost:'Frost',lightning:'Lightning',dark:'Dark',holy:'Holy',poison:'Poison'};
  const colors = {Cyan:'#00ffff',Red:'#ff3300',Green:'#00eb80',Purple:'#a355ff',Orange:'#ff8800',Yellow:'#ffe146',White:'#ffffff',Pink:'#ff00ff'};
  const styleName = key => tr(...styles[key].title);
  function preset(key) {
    const {blade_color,hilt_color,particle_type} = styles[key];
    return {saber_style:key,blade_color,hilt_color,particle_type,blade_length:.8,glow_intensity:1.5};
  }
  const effectName = type => words('effect' + effects[type === 'ice' ? 'frost' : type]);
  const validColor = value => /^#[a-f0-9]{6}$/i.test(value);
  const icon = d => `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
  const addIcon = icon('M5 12h14M12 5v14');
  const playIcon = icon('M6 4l13 8-13 8Z');
  const trashIcon = icon('M3 6h18M6 6l1 15h10l1-15M10 10v6m4-6v6M9 6V3h6v3');
  let draft, fetchController, loaded = false, items = [];

  function appearance(w) {
    const cfg = obj(w.config);
    const fx = cfg.particle_type || w.default_effect || 'none';
    return { ...cfg, saber_style: Object.hasOwn(styles, cfg.saber_style) ? cfg.saber_style : 'qingfeng',
      blade_color:validColor(cfg.blade_color) ? cfg.blade_color : '#00ffff',
      hilt_color:validColor(cfg.hilt_color) ? cfg.hilt_color : '#222222',
      blade_length:cfg.blade_length ?? .8, glow_intensity:cfg.glow_intensity ?? .8,
      point_light_intensity:cfg.point_light_intensity ?? 1.5,
      particle_type: fx === 'ice' || Object.hasOwn(effects,fx) ? fx : 'none',
      trail_enabled:cfg.trail_enabled !== false };
  }

  function library() {
    page.innerHTML = `<header class="wp-row">
        <div><h2>${tr('武器库','Weapon library')} <small>${items.length}</small></h2>
          <p>${tr('在角色模板的「武器装配」中绑定武器。','Equip a weapon in Character templates → Weapon assembly.')}</p>
        </div>
        <button id="wp-new" class="wp-primary">${addIcon}${tr('新建武器','New weapon')}</button>
      </header>
      <div id="weapons-list"></div>
      <section class="wp-inspiration">
        <h3>${tr('从预设新建','Create from a preset')}</h3>
        <div id="wp-presets"></div>
      </section>`;
    $('wp-new').onclick = () => open();
    const list = $('weapons-list');
    if (!items.length) list.textContent = t('Empty');
    for (const w of items) {
      const cfg = appearance(w);
      const card = document.createElement('article');
      const custom = w.weapon_type === 'custom_glb' || w.glb_url;
      card.style.setProperty('--blade', cfg.blade_color);
      card.innerHTML = `
        <button class="wp-poster"><img alt=""><span>${custom ? tr('自定义模型','Custom model') : styleName(cfg.saber_style)}</span>
          <small>${t('ColSort')} ${Number(w.sort_order) || 0}</small></button>
        <div class="wp-row wp-meta">
          <div><h3></h3><p><i></i>${cfg.blade_color.toUpperCase()} <b>·</b> ${tr('刃长','Length')} ${Number(cfg.blade_length).toFixed(1)} <b>·</b> ${cfg.particle_type === 'none' ? tr('无粒子','No particles') : effectName(cfg.particle_type)}</p></div>
          <div class="wp-tools"><button class="wp-edit">${t('BtnEdit')}</button><button class="wp-trash" title="${t('BtnDelete')}" aria-label="${t('BtnDelete')}">${trashIcon}</button></div>
        </div>`;
      const displayName = PlayerText.content('weapon', w.name);
      card.querySelector('h3').textContent = displayName;
      card.querySelector('.wp-poster').setAttribute('aria-label', t('BtnEdit') + ' ' + displayName);
      card.querySelector('.wp-poster').onclick = card.querySelector('.wp-edit').onclick = () => open(w);
      card.querySelector('.wp-trash').onclick = async () => {
        if (!confirm(_tchTp('adminWeapons.wpnDeleteConfirm', { name: displayName }))) return;
        try {
          await request('/weapons/' + encodeURIComponent(w.id), 'DELETE');
          showToast(t('Deleted'));
          load();
        } catch (e) { showToast(e.message,'error'); }
      };
      list.append(card);
      if (!custom) preview.thumbnail(card.querySelector('img'),cfg);
    }
    for (const key of Object.keys(styles)) {
      const config = preset(key);
      const button = document.createElement('button');
      button.style.setProperty('--blade',config.blade_color);
      button.innerHTML = `<img alt=""><span>${styleName(key)}${addIcon}</span>`;
      button.onclick = () => open({name:styleName(key),config});
      $('wp-presets').append(button);
      preview.thumbnail(button.querySelector('img'),config);
    }
  }

  async function load() {
    fetchController?.abort();
    fetchController = new AbortController();
    const { signal } = fetchController;
    if (!loaded) page.textContent = t('Loading');
    try {
      const data = await request('/weapons', 'GET', null, signal);
      if (signal.aborted) return;
      items = _weaponsList = data.weapons || [];
      loaded = true;
      library();
    } catch (e) {
      if (signal.aborted) return;
      page.textContent = e.message;
      const retry = document.createElement('button');
      retry.textContent = tr('重新加载','Retry');
      retry.onclick = load;
      page.append(retry);
    }
  }

  function close() {
    if (!draft || draft.saving) return;
    draft.controller.abort();
    preview.close();
    modal.classList.remove('active');
    modal.replaceChildren();
    draft.opener?.focus();
    draft = null;
  }

  async function open(w = {}) {
    if (draft) return;
    const state = draft = { w, opener:document.activeElement, controller:new AbortController(),
      name:w.name || '', order:w.sort_order ?? 0, cfg:appearance(w), skills:[], initialSkills:'[]',
      custom:Boolean(w.glb_url || w.weapon_type === 'custom_glb'), tab:'shape', light:false };
    modal.classList.add('active');
    modal.innerHTML = `<div class="wp-tools"><span id="weaponModalTitle" role="status">${t('Loading')}</span>
        <button id="wp-abort">${t('CancelBtn')}</button></div>`;
    $('wp-abort').onclick = close;
    if (w.id) {
      try {
        const data = await request('/weapons/' + encodeURIComponent(w.id), 'GET', null, state.controller.signal);
        if (state !== draft) return;
        if (!data.weapon || !Array.isArray(data.weapon.skills)) throw Error(tr('武器详情不完整','Incomplete weapon data'));
        const weapon = state.w = data.weapon;
        state.custom = Boolean(weapon.glb_url || weapon.weapon_type === 'custom_glb');
        state.name = weapon.name;
        state.order = weapon.sort_order;
        state.cfg = appearance(weapon);
        state.skills = weapon.skills.map(s => ({ ...s, is_confirmed:!!s.is_confirmed }));
        state.initialSkills = JSON.stringify(state.skills);
      } catch (e) {
        if (state !== draft) return;
        close();
        showToast(e.message, 'error');
        return;
      }
    }
    state.ready = true;
    editor();
    $('weapon-name').focus({preventScroll:true});
  }

  function editor() {
    const d = draft;
    const title = d.w.id ? tr('编辑武器','Edit weapon') : tr('新建武器','New weapon');
    modal.innerHTML = `<div class="wp-shell">
      <header class="wp-row">
        <h2 id="weaponModalTitle">${title}</h2>
        <button id="wp-close" aria-label="${tr('关闭','Close')}">${icon('M5 5l14 14M19 5L5 19')}</button>
      </header>
      <div class="wp-body">
        <section class="wp-stage">
          <div class="wp-row wp-stage-head"><strong id="wp-title"></strong>
            <div class="wp-tools">
              <button id="wp-light" aria-pressed="${d.light}">${icon('M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0')}${tr('明暗','Light')}</button>
              <button id="wp-reset" title="${tr('重置视角','Reset view')}" aria-label="${tr('重置视角','Reset view')}">${icon('M4 10a8 8 0 1 1 1 7M4 4v6h6')}</button>
            </div>
          </div>
          <div id="wp-canvas"></div>
          <div class="wp-row wp-stage-foot">
            <small>${tr('拖动旋转 · 滚轮缩放','Drag to rotate · Scroll to zoom')}</small>
            <button id="wp-swing">${playIcon}${tr('试挥','Swing')}</button>
          </div>
        </section>
        <section class="wp-settings">
          <div class="wp-fields">
            <label>${t('LabelName')}<input id="weapon-name" maxlength="100" placeholder="${t('PlaceholderName')}"></label>
            <label title="${t('LabelSortOrder')}">${t('ColSort')}<input id="weapon-sort-order" type="number" min="0" step="1"></label>
          </div>
          <div class="wp-tabs">
            <button data-tab="shape">${tr('外观','Design')}</button>
            <button data-tab="effects">${tr('特效','Effects')}</button>
            <button data-tab="skills">${tr('技能','Skills')} <span id="wp-skill-count"></span></button>
          </div>
          <div id="wp-options"></div>
        </section>
      </div>
      <footer class="wp-row"><span role="status" id="wp-status"></span><div class="wp-tools">
        <button id="wp-cancel">${t('CancelBtn')}</button>
        <button id="wp-save" class="wp-primary">${tr('保存武器','Save weapon')}</button>
      </div></footer>
    </div>`;
    $('weapon-name').value = d.name;
    $('weapon-name').oninput = e => { d.name = e.target.value; caption(); };
    $('weapon-sort-order').value = d.order;
    $('weapon-sort-order').oninput = e => { d.order = Math.max(0, Math.floor(e.target.valueAsNumber || 0)); };
    $('wp-cancel').onclick = $('wp-close').onclick = close;
    $('wp-save').onclick = save;
    $('wp-light').onclick = e => { d.light = !d.light; e.currentTarget.setAttribute('aria-pressed',d.light); preview.light(d.light); };
    $('wp-reset').onclick = () => preview.reset();
    $('wp-swing').onclick = () => preview.swing();
    modal.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => { d.tab = b.dataset.tab; options(); });
    caption();
    if (!d.custom) {
      preview.open($('wp-canvas'), d.cfg);
      if (d.light) preview.light(true);
    } else {
      $('wp-canvas').textContent = tr('自定义模型请在角色装配中预览','Preview custom models in weapon assembly');
      modal.querySelectorAll('.wp-stage button').forEach(b => b.disabled = true);
    }
    options();
  }

  function caption() {
    $('wp-title').textContent = PlayerText.content('weapon', draft.name.trim()) || styleName(draft.cfg.saber_style);
  }

  function options() {
    const d = draft, panel = $('wp-options');
    modal.querySelectorAll('[data-tab]').forEach(b => b.setAttribute('aria-pressed', b.dataset.tab === d.tab));
    panel.replaceChildren();
    $('wp-skill-count').textContent = d.skills.length;
    if (d.tab === 'skills') skills(panel);
    else if (d.custom) panel.textContent = tr('已绑定自定义模型','Custom model attached');
    else if (d.tab === 'effects') effectsPanel(panel);
    else design(panel);
    panel.scrollTop = 0;
  }

  function change(values) {
    draft.cfg = {...draft.cfg, ...values};
    caption();
    preview.update(draft.cfg);
  }
  function range(panel, name, key, title, min, max) {
    const label = document.createElement('label');
    label.className = 'wp-range';
    label.htmlFor = 'weapon-' + name;
    label.innerHTML = `<span class="wp-row">${title}<output></output></span>
      <input type="range" id="weapon-${name}" step="0.1" min="${min}" max="${max}">`;
    const input = label.querySelector('input'), output = label.querySelector('output');
    input.value = draft.cfg[key];
    function show() {
      output.value = input.valueAsNumber.toFixed(1);
      input.style.setProperty('--fill', (input.valueAsNumber - min) / (max-min) * 100 + '%');
    }
    show();
    input.oninput = () => { show(); change({ [key]:input.valueAsNumber }); };
    panel.append(label);
  }

  function design(panel) {
    const cfg = draft.cfg;
    panel.innerHTML = `<div class="wp-row wp-subhead">
        <strong>${tr('剑型','Blade design')}</strong>
        <button id="wp-preset">${tr('套用推荐配色与特效','Use matching colors & effects')}</button>
      </div>
      <div id="wp-styles">${Object.keys(styles).map(k => `<button data-style="${k}" aria-pressed="${k === cfg.saber_style}">
        <img alt="">${styleName(k)}</button>`).join('')}</div>
      <label class="wp-row wp-metal">${tr('剑柄材质','Hilt finish')}<select id="wp-finish"></select></label>
      <div class="wp-pair">${['blade','hilt'].map(k => `<div>
        <label for="weapon-${k}-color">${t(k === 'blade' ? 'LabelBladeColor' : 'LabelHiltColor')}</label>
        <div class="wp-color">
          <input type="color" id="weapon-${k}-color-picker" aria-label="${t(k === 'blade' ? 'LabelBladeColor' : 'LabelHiltColor')}">
          <input id="weapon-${k}-color" maxlength="7" spellcheck="false">
        </div></div>`).join('')}</div>
      <div id="wp-palette">${Object.entries(colors).map(([name,c]) => `<button style="--swatch:${c}" data-color="${c}" title="${t('Color'+name)}" aria-label="${t('Color'+name)}"></button>`).join('')}</div>`;
    select($('wp-finish'), [
      ['',tr('随剑型','Match design')], ['silver',tr('亮银','Silver')],
      ['bronze',tr('赤铜','Bronze')], ['titanium',tr('暗钛','Dark titanium')]
    ], cfg.hilt_finish || '');
    $('wp-finish').onchange = e => change({hilt_finish:e.target.value});
    const shapes = panel.querySelectorAll('[data-style]');
    for (const btn of shapes) {
      const k = btn.dataset.style;
      preview.thumbnail(btn.querySelector('img'),preset(k));
      btn.onclick = () => {
        shapes.forEach(b => b.setAttribute('aria-pressed', b === btn));
        change({saber_style:k});
        $('wp-status').textContent = tr('已保留当前配色和特效','Kept current colors and effects');
      };
    }
    $('wp-preset').onclick = () => {
      const k = draft.cfg.saber_style;
      const {blade_color, hilt_color, particle_type} = styles[k];
      change({blade_color,hilt_color,particle_type,hilt_finish:''});
      $('wp-status').textContent = styleName(k) + ' · ' + effectName(particle_type);
      design(panel);
    };
    for (const k of ['blade','hilt']) {
      const picker = $('weapon-'+k+'-color-picker'), input = $('weapon-'+k+'-color');
      const key = k + '_color';
      picker.value = input.value = cfg[key];
      function set(value) {
        picker.value = input.value = value;
        change({[key]:value});
      }
      picker.oninput = () => set(picker.value);
      input.oninput = () => { if (validColor(input.value)) set(input.value); };
      input.onblur = () => { input.value = draft.cfg[key]; };
      if (k === 'blade') panel.querySelectorAll('[data-color]').forEach(b => b.onclick = () => set(b.dataset.color));
    }
    range(panel,'blade-length','blade_length',tr('剑刃长度','Blade length'),.3,2);
    range(panel,'glow-intensity','glow_intensity',tr('发光强度','Glow'),0,3);
  }

  function effectsPanel(panel) {
    const cfg = draft.cfg;
    panel.innerHTML = `<strong>${t('ColParticle')}</strong>
      <div id="weapon-default-effect-grid">${Object.keys(effects).map((k,i) => `
        <button data-fx="${k}" aria-pressed="${(cfg.particle_type === 'ice' ? 'frost' : cfg.particle_type) === k}">
          <i style="background:${['#738191','#ffcb76','#fc6a40','#9deaff','#ffeb71','#cf8eff','#fffadc','#76ed86'][i]}"></i>
          ${effectName(k)}</button>`).join('')}</div>
      <label class="wp-row wp-trail">${tr('挥剑拖尾','Swing trail')}
        <input type="checkbox" id="wp-trail" role="switch" ${cfg.trail_enabled ? 'checked' : ''}>
      </label>`;
    const buttons = panel.querySelectorAll('[data-fx]');
    buttons.forEach(b => b.onclick = () => {
      buttons.forEach(el => el.setAttribute('aria-pressed', b === el));
      change({particle_type:b.dataset.fx});
    });
    $('wp-trail').onchange = e => { change({trail_enabled:e.target.checked}); preview.swing(); };
    range(panel,'light-intensity','point_light_intensity',tr('环境点光强度','Point light intensity'),0,3);
  }

  function skills(panel) {
    const d = draft;
    panel.innerHTML = `<div class="wp-row wp-subhead">
      <strong>${tr('触发技能','Triggered skills')}</strong>
      <button id="wp-add">${addIcon}${tr('添加技能','Add skill')}</button></div>
      <div id="weapon-skills-container"></div>`;
    $('wp-add').onclick = () => {
      const n = d.skills.length;
      d.skills.push({skill_name:_tchTp('adminWeapons.wpnSkillDefaultName',{n:n+1}), sort_order:n,
        effect_type:'none', trigger_type:'manual', duration:3000, sound_url:'', is_confirmed:false});
      skills(panel);
      panel.lastElementChild.lastElementChild.querySelector('input').focus();
    };
    $('wp-skill-count').textContent = d.skills.length;
    if (!d.skills.length) $('weapon-skills-container').textContent = tr('还没有触发技能。','No skills yet.');
    d.skills.forEach((skill,i) => {
      const card = document.createElement('section');
      card.className = 'wp-skill';
      card.innerHTML = `<div class="wp-row">
          <strong></strong><div class="wp-tools">
          <button class="wp-play">${playIcon}${tr('试放','Test')}</button>
          <button class="wp-confirm">${skill.is_confirmed ? t('BtnEdit') : tr('确认','Confirm')}</button>
          <button class="wp-trash" aria-label="${t('BtnDelete')}">${trashIcon}</button></div>
        </div>
        <fieldset class="wp-pair">
          <label>${t('LabelSkillName')}<input name="skill_name" maxlength="100"></label>
          <label>${t('LabelSkillSort')}<input name="sort_order" type="number" min="0"></label>
          <label>${t('LabelEffectType')}<select name="effect_type"></select></label>
          <label>${t('LabelTriggerType')}<select name="trigger_type"></select></label>
          <label>${t('LabelDuration')}<input name="duration" type="number" min="0" step="100"></label>
          <label>${t('LabelSoundUrl')}<input name="sound_url" placeholder="https://…"></label>
        </fieldset>`;
      const fields = card.querySelector('fieldset');
      const fx = Object.keys(effects).map(k => [k,effectName(k)]);
      const triggers = ['Manual','Attack','Defend','Damage','Kill','Cooldown'].map(k => [k.toLowerCase(),t('Trigger'+k)]);
      for (const el of fields.elements) {
        const key = el.name;
        if (el.tagName === 'SELECT') {
          const choices = key === 'effect_type' ? fx : triggers;
          if (!choices.some(([k]) => k === skill[key])) choices.push([skill[key],skill[key]]);
          select(el,choices,skill[key]);
        }
        el.value = skill[key] ?? '';
        el.oninput = () => { skill[key] = el.type === 'number' ? Math.max(0,Math.floor(el.valueAsNumber || 0)) : el.value; };
      }
      const toggle = () => {
        fields.disabled = skill.is_confirmed;
        card.querySelector('strong').textContent = PlayerText.content('weapon', skill.skill_name) + ' ' + t(skill.is_confirmed ? 'SkillConfirmed' : 'SkillPending');
        card.querySelector('.wp-confirm').textContent = skill.is_confirmed ? t('BtnEdit') : tr('确认','Confirm');
      };
      toggle();
      card.querySelector('.wp-confirm').onclick = () => { skill.is_confirmed = !skill.is_confirmed; toggle(); };
      card.querySelector('.wp-play').disabled = d.custom;
      card.querySelector('.wp-play').onclick = () => preview.skill(skill.effect_type, skill.duration);
      card.querySelector('.wp-trash').onclick = () => {
        if (skill.is_confirmed && !confirm(t('DeleteSkillConfirm'))) return;
        d.skills.splice(i,1);
        skills(panel);
      };
      $('weapon-skills-container').append(card);
    });
  }

  async function save() {
    const d = draft;
    if (!d?.ready || d.saving) return;
    if (!d.name.trim()) {
      $('wp-status').textContent = t('RequireName');
      $('weapon-name').focus();
      return;
    }
    d.saving = true;
    $('wp-save').disabled = true;
    modal.querySelector('.wp-body').inert = true;
    $('wp-status').textContent = tr('保存中…','Saving…');
    const data = new FormData();
    data.set('name',d.name.trim());
    data.set('sort_order',d.order);
    data.set('weapon_type',d.w.weapon_type || 'builtin_lightsaber');
    if (!d.custom) {
      data.set('config',JSON.stringify(d.cfg));
      data.set('default_effect', d.cfg.particle_type);
    }
    // An omitted skills field keeps the original rows and IDs on appearance-only saves.
    const serialized = JSON.stringify(d.skills);
    if (serialized !== d.initialSkills) data.set('skills', serialized);
    try {
      const id = d.w.id;
      await request(id ? '/weapons/' + encodeURIComponent(id) : '/weapons', id ? 'PUT' : 'POST',data);
      d.saving = false;
      close();
      showToast(t(id ? 'SaveUpdated' : 'SaveCreated'));
      load();
    } catch (e) {
      d.saving = false;
      $('wp-save').disabled = false;
      modal.querySelector('.wp-body').inert = false;
      $('wp-status').textContent = e.message;
    }
  }

  function translate() {
    if (loaded) library();
    if (draft?.ready && !draft.saving) { preview.close(); editor(); }
  }
  document.addEventListener('keydown', e => {
    if (!draft) return;
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    if (e.key !== 'Tab') return;
    const controls = [...modal.querySelectorAll('input:enabled,button:enabled,select:enabled')].filter(el => el.getClientRects().length);
    if (!controls.length) return;
    const first = controls[0], last = controls[controls.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
  new MutationObserver(() => {
    if (draft && !page.classList.contains('active')) close();
  }).observe(page,{attributes:true, attributeFilter:['class']});
  return { load, translate };
})();

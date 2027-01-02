// 角色动作和音效共用的界面操作。文件名、接口消息等均通过 textContent 写入。
const RoleMedia = (() => {
  function node(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }
  function button(text, click, cls = '') {
    const el = node('button', 'rcm-btn ' + cls, text);
    el.type = 'button';
    el.onclick = click;
    return el;
  }
  function options(choices, value, change) {
    const bar = node('div', 'rcm-choices');
    for (const [key, label] of choices) {
      const item = button(label, () => change(key));
      item.setAttribute('aria-pressed', String(value === key));
      bar.append(item);
    }
    return bar;
  }
  function fileButton(title, id, accept, onSelect) {
    const label = node('label', 'rcm-file', title);
    const input = node('input');
    input.type = 'file';
    input.id = id;
    input.accept = accept;
    input.onchange = e => {
      e.stopPropagation();
      if (input.files[0]) onSelect(input.files[0]);
      input.value = '';
    };
    label.append(input);
    return label;
  }
  function row(title, caption, pending = false) {
    const container = node('div', 'rcm-row' + (pending ? ' rcm-pending' : ''));
    const info = node('div', 'rcm-info');
    const note = node('small', '', caption);
    note.title = caption;
    info.append(node('strong', '', title), note);
    const buttons = node('div', 'rcm-tools');
    container.append(info, buttons);
    return { container, info, buttons };
  }
  function text(key, fallback) {
    const full = 'adminCharacters.' + key;
    const s = _tchT(full);
    return s && s !== full ? s : fallback;
  }
  return { node, button, options, fileButton, row, text };
})();

// 动作分组定义
const ANIM_GROUPS_FLAT = [
  // 基础移动
  { key:'idle',    label:'🧍 待机',    group:'basic' },
  { key:'walk',    label:'🚶 走路',    group:'basic' },
  { key:'run',     label:'🏃 奔跑',    group:'basic' },
  { key:'jump',    label:'🦘 跳跃',    group:'basic' },
  // 战斗
  { key:'attack1',         label:'⚔️ 普攻',       group:'combat' },
  { key:'attack_stab',     label:'🗡️ 刺',         group:'combat' },
  { key:'attack_slash',    label:'⚔️ 砍',         group:'combat' },
  { key:'attack_swing',    label:'🌀 挥',         group:'combat' },
  { key:'attack_uppercut', label:'⬆️ 挑',         group:'combat' },
  { key:'hit',             label:'💢 受击',        group:'combat' },
  { key:'death',           label:'💀 死亡',        group:'combat' },
  // 其他
  { key:'draw_sword',  label:'🗡️ 拔剑',   group:'extra' },
  { key:'sheath',      label:'🔙 收剑',   group:'extra' },
  { key:'turn_left',   label:'↰ 左转',   group:'extra' },
  { key:'turn_right',  label:'↱ 右转',   group:'extra' },
  { key:'attack2',     label:'⚔️ 连击2', group:'extra' },
  { key:'attack3',     label:'⚔️ 连击3', group:'extra' },
];

// 动作 key → i18n 标签键（camelCase，如 attack_stab → animLabelAttackStab）
function animI18nKey(key) {
  return 'animLabel' + key.split('_').map(s => s.charAt(0).toUpperCase() + s.slice(1)).join('');
}

const _animClearFields = new Set();

const RoleActions = (() => {
  let group = 'basic';
  const files = new Map();
  const resolved = new Map();
  let session, lookup, saving;

  function reset() {
    session?.abort();
    session = new AbortController();
    lookup = saving = null;
    group = 'basic';
    for (const { url } of files.values()) URL.revokeObjectURL(url);
    files.clear();
    resolved.clear();
    _animClearFields.clear();
    MultiPlatformAnimLib.reset(_tmplAnimData || {});
    RoleUI.$('tmpl-sub-anims')?.replaceChildren();
  }

  // 老模板的 anim_set 作为没有直接上传文件时的后备。这里不改原有引用。
  async function resolveReferences() {
    if (lookup || !Object.values(RoleUI.obj(_tmplAnimData.anim_set)).some(Boolean)) return;
    const signal = session.signal;
    lookup = true;
    try {
      const data = await RoleUI.request('/' + encodeURIComponent(_currentTmplId) + '/anim-resolved', 'GET', null, signal);
      if (signal.aborted) return;
      for (const [key, ref] of Object.entries(data.resolved || {})) {
        if (typeof ref?.url === 'string' && ref.url) resolved.set(key, ref.url);
      }
      render();
    } catch (err) {
      if (!signal.aborted) console.warn('[角色模板] 动作库引用读取失败', err);
    }
  }
  const hasPendingFiles = () => files.size > 0 || _animClearFields.size > 0;
  const direct = key => _tmplAnimData['anim_' + key + '_url'];
  const effective = key => files.get(key)?.url || (!_animClearFields.has(key) && direct(key)) || resolved.get(key);
  const label = def => RoleMedia.text(animI18nKey(def.key), def.label);

  function changed() {
    window.RoleEditor.mark('anims', hasPendingFiles() || MultiPlatformAnimLib.changed());
    render();
  }

  function setFile(key, file, clear = false) {
    if (file && (!/\.(glb|gltf)$/i.test(file.name) || !file.size)) {
      showToast(RoleUI.tr('请选择有效的 .glb 或 .gltf 文件。','Select a non-empty .glb or .gltf file.'), 'error');
      return;
    }
    if (files.has(key)) URL.revokeObjectURL(files.get(key).url);
    files.delete(key);
    _animClearFields.delete(key);
    if (clear) _animClearFields.add(key);
    if (file) files.set(key, { file, url: URL.createObjectURL(file) });
    changed();
  }

  function playButton(url, def) {
    return RoleMedia.button(RoleUI.tr('预览','Play'), () => window.RolePreview.play(url, def.key, label(def)));
  }

  function fixButton(key, url) {
    const { tr } = RoleUI;
    return RoleMedia.button(RoleMedia.text('animFixBtn'), event => {
      const message = url.includes('/anim-library/')
        ? tr('检测到异常会立即修复共享动作文件，可能影响其他角色。继续吗？',
          'Repairs update this shared file immediately and may affect other characters. Continue?')
        : tr('检测到异常会立即修复动作文件。继续吗？',
          'Any detected issues will be repaired in the motion file immediately. Continue?');
      if (confirm(message)) window.AnimUpAxisFixer.fix(key, url, _currentTmplId, event.currentTarget);
    });
  }

  function customRow(def) {
    const { tr } = RoleUI;
    const { button, row, fileButton, text } = RoleMedia;
    const key = def.key;
    const file = files.get(key)?.file;
    const remove = _animClearFields.has(key);
    const url = effective(key);
    const caption = remove ? text('animWillDelete') : file ? tr('待上传 · ','Pending · ') + file.name
      : url ? (direct(key) ? '' : tr('动作库 · ','Library · ')) + url.split('/').pop()
      : text('animNotConfigured');
    const { container, buttons } = row(label(def), caption, !!file || remove);
    if (url && !remove) buttons.append(playButton(url, def));
    if (file || remove) {
      buttons.append(button(tr('撤销','Undo'), () => setFile(key, null)));
    } else if (direct(key)) {
      buttons.append(fixButton(key, url));
      buttons.append(button(tr('移除','Remove'), () => setFile(key, null, true), 'rcm-remove'));
    }
    buttons.append(fileButton(text(url && !remove ? 'animReplace' : 'animUpload'),
      'anim-input-' + key, '.glb,.gltf', f => setFile(key, f)));
    return container;
  }

  function renderCustom(host) {
    const { tr } = RoleUI;
    const { node, options } = RoleMedia;
    host.append(node('p', 'rcm-hint', tr('上传独立的 GLB / glTF 动作文件。导出时请与模型使用相同的坐标轴设置。','Use separate GLB / glTF motions with the same axis settings as the model.')));
    const groups = [['basic', tr('移动','Movement')], ['combat', tr('战斗','Combat')], ['extra', tr('其他','Other')]];
    const choices = groups.map(([id, name]) => {
      const defs = ANIM_GROUPS_FLAT.filter(d => d.group === id);
      const pending = defs.some(d => files.has(d.key) || _animClearFields.has(d.key));
      return [id, name + ' ' + defs.filter(d => effective(d.key)).length + '/' + defs.length + (pending ? ' •' : '')];
    });
    host.append(options(choices, group, id => { group = id; render(); }));
    const rows = node('div', 'rcm-rows');
    rows.id = 'tmpl-anim-' + group;
    for (const def of ANIM_GROUPS_FLAT) if (def.group === group) rows.append(customRow(def));
    host.append(rows);
    resolveReferences();
  }

  function renderPlatform(host) {
    const { tr } = RoleUI;
    const { node, button, row } = RoleMedia;
    const lib = MultiPlatformAnimLib;
    lib.load();
    const bar = node('div', 'rcm-toolbar');
    const picker = node('select');
    picker.id = 'mpl-platform-buttons';
    picker.setAttribute('aria-label',tr('动作平台','Animation platform'));
    const titles = { mixamo:'Mixamo', hunyuan3d:tr('混元3D','Hunyuan 3D'), makehuman:'MakeHuman', other:tr('其他','Other') };
    const current = lib.getCurrentPlatform();
    for (const key of new Set([...lib.platforms, current])) picker.add(new Option(titles[key] || key, key));
    picker.value = current;
    picker.onchange = () => lib.switchPlatform(picker.value);
    bar.append(picker, button(tr('刷新','Refresh'), lib.refresh));
    host.append(bar);
    const { message } = lib.getSaveStatus();
    if (message) {
      host.append(node('p', 'rcm-hint', message));
      return;
    }
    const rows = node('div', 'rcm-rows');
    rows.id = 'mpl-anim-preview';
    const list = lib.getRows();
    const count = list.filter(({ def, url }) => direct(def.key) !== url).length;
    const tip = tr('保存后覆盖同名动作，其余动作保留。','Saving replaces matching motions only.');
    if (!lib.changed() && count) {
      const sync = button(tr('使用新版动作（' + count + ' 项）', 'Use updated motions (' + count + ')'), lib.confirmPlatformAnims);
      sync.id = 'mpl-confirm-btn';
      host.append(sync);
    }
    host.append(node('p', 'rcm-hint', tr('可用 ' + list.length + ' 项。', list.length + ' available. ') + tip));
    for (const { def, name, url, versions, sound } of list) {
      const diff = direct(def.key) !== url;
      const suffix = versions > 1 ? tr(' · ' + versions + ' 个版本', ' · ' + versions + ' versions') : '';
      const status = (diff ? tr('未应用','Not applied') : tr('已应用','Applied')) + suffix + (sound ? ' 🔊' : '');
      const desc = name ? PlayerText.content('action', name) + ' · ' + status : status;
      const { container, buttons } = row(label(def), desc, diff && lib.changed());
      if (url) buttons.append(playButton(url, def));
      if (!diff && url) buttons.append(fixButton(def.key, url));
      rows.append(container);
    }
    host.append(rows);
  }

  function render() {
    const { tr, $ } = RoleUI;
    const host = $('tmpl-sub-anims');
    if (!host || !_currentTmplId || !_tmplAnimData) return;
    if (!session) reset();
    const lib = MultiPlatformAnimLib;
    const choices = RoleMedia.options([['platform', tr('平台动作','Library')],['custom', tr('自定义上传','Custom upload')]], lib.getMode(), lib.setMode);
    choices.id = 'mpl-platform-section';
    choices.children[0].id = 'mpl-mode-platform';
    choices.children[1].id = 'mpl-mode-custom';
    host.replaceChildren(RoleMedia.node('h3', '', tr('动作配置', 'Motions')), choices);
    if (lib.getMode() === 'platform') renderPlatform(host); else renderCustom(host);
  }

  async function save() {
    const { tr, request } = RoleUI;
    const lib = MultiPlatformAnimLib;
    if (!_currentTmplId || !session || saving) return false;
    if (!lib.changed() && !hasPendingFiles()) return true;
    const task = saving = new AbortController();
    const signal = session.signal;
    const abort = () => task.abort();
    signal.addEventListener('abort', abort, { once: true });
    const timeout = setTimeout(abort, 240000);
    try {
      let updated;
      if (lib.getMode() === 'platform') {
        updated = await lib.attachPlatformToTemplate(_currentTmplId, task.signal);
      } else {
        const form = new FormData();
        form.append('anim_mode', 'custom');
        form.append('selected_anim_platform', '');
        for (const [key, entry] of files) form.append('anim_' + key, entry.file);
        if (_animClearFields.size) form.append('clear_fields', [..._animClearFields].map(k => 'anim_' + k).join(','));
        const data = await request('/' + encodeURIComponent(_currentTmplId), 'PUT', form, task.signal);
        updated = data.template;
      }
      if (signal.aborted) return false;
      if (!updated) throw new Error(tr('保存动作失败','Could not save motions'));
      // 只合并动作字段，保留其他分区的配置与草稿。
      for (const [field, value] of Object.entries(updated)) {
        if (/^anim_\w+_url$/.test(field) || field === 'anim_mode' || field === 'selected_anim_platform') {
          _tmplAnimData[field] = value;
        }
      }
      const activeGroup = group;
      reset();
      group = activeGroup;
      render();
      return true;
    } catch (err) {
      if (!signal.aborted) showToast(task.signal.aborted ? _tchT('adminCharacters.saveTimeout') : err.message, 'error');
      return false;
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener('abort', abort);
      if (saving === task) saving = null;
    }
  }

  return { reset, changed, hasPendingFiles, render, save };
})();

function renderTmplAnimUploads() { RoleActions.render(); }
function resetTmplActions() { RoleActions.reset(); }
async function saveAnimFiles() { return RoleActions.save(); }

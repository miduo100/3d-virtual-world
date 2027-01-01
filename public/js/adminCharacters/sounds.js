// 上传的文件先保留在模板草稿里。按分区保存时再上传并绑定，失败时保留可重试的草稿。
// 动作键与中文名称（声音配置）
const ANIM_SOUND_KEYS = [
  { key: 'idle',           label: '待机' },
  { key: 'walk',           label: '走路' },
  { key: 'run',            label: '奔跑' },
  { key: 'sprint_start',   label: '主动加速' },
  { key: 'land_heavy',     label: '重落地' },
  { key: 'attack_uppercut',label: '上挑' },
  { key: 'jump',           label: '跳跃' },
  { key: 'land',           label: '落地' },
  { key: 'attack1',        label: '普攻1' },
  { key: 'attack2',        label: '普攻2' },
  { key: 'attack3',        label: '普攻3' },
  { key: 'attack_slash',   label: '斩击' },
  { key: 'attack_stab',    label: '刺击' },
  { key: 'attack_swing',   label: '挥舞' },
  { key: 'hit',            label: '受击' },
  { key: 'death',          label: '死亡' },
  { key: 'draw_sword',     label: '拔剑' },
  { key: 'sheath',         label: '收剑' },
];

const WEAPON_SOUND_KEYS = [
  { key: 'equip_hum',  label: '常态嗡嗡声（循环）' },
  { key: 'swing',      label: '挥击声' },
  { key: 'hit_impact', label: '命中声' },
  { key: 'draw',       label: '拔出声' },
  { key: 'sheath',     label: '收起声' },
];

// 声音 key → i18n 标签键（如 attack_slash → sndAnimLabelAttackSlash，equip_hum → sndWeaponLabelEquipHum）
function soundI18nKey(prefix, key) {
  return prefix + key.split('_').map(s => s.charAt(0).toUpperCase() + s.slice(1)).join('');
}

const RoleSounds = (() => {
  const groups = { anim: ANIM_SOUND_KEYS, weapon: WEAPON_SOUND_KEYS };
  let active = 'anim', session, saving = false, playing, context;
  const changes = { anim: new Map(), weapon: new Map() };
  const variants = new Map();
  const hasChanges = () => changes.anim.size + changes.weapon.size > 0;
  const saved = type => RoleUI.obj(_tmplAnimData[type + '_sounds']);
  const groupName = type => type === 'anim' ? RoleUI.tr('动作音效', 'Motion sounds') : RoleUI.tr('武器音效', 'Weapon sounds');

  function stop() {
    const source = playing;
    playing = null;
    if (!source) return;
    source.audio?.pause();
    if (source.buffer) {
      try { source.buffer.stop(); } catch { /* 可能尚未开始播放 */ }
    }
    source.button.textContent = RoleUI.tr('试听', 'Play');
  }

  function release(entry) {
    if (entry?.blob) URL.revokeObjectURL(entry.blob);
  }

  function clearGroup(type) {
    changes[type].forEach(release);
    changes[type].clear();
  }

  function reset() {
    stop();
    context?.close().catch(() => {});
    context = null;
    session?.abort();
    session = new AbortController();
    saving = false;
    for (const type of Object.keys(groups)) clearGroup(type);
    variants.clear();
    active = 'anim';
    RoleUI.$('tmpl-sub-sounds')?.replaceChildren();
  }

  // 与 SoundManager 的加载优先级一致，保存时保留其他变体、音量、循环和合成参数。
  function normalize(value) {
    if (typeof value === 'string') return { urls: value ? [value] : [] };
    const options = !Array.isArray(value) && value && typeof value === 'object' ? value : {};
    const raw = Array.isArray(value) ? value : Array.isArray(options.urls) ? options.urls : [options.url];
    return { ...options, urls: raw.filter(s => typeof s === 'string' && s) };
  }

  function replaceFile(old, variant, url) {
    if (!old || typeof old === 'string') return url || undefined;
    const { urls } = normalize(old);
    if (url) urls[variant] = url;
    else urls.splice(variant, 1);
    if (Array.isArray(old)) return urls.length ? urls : undefined;
    const value = { ...old };
    delete value.url;
    if (urls.length) value.urls = urls;
    else delete value.urls;
    if (url) delete value.muted;
    return Object.keys(value).length ? value : undefined;
  }

  function stage(type, key, entry) {
    if (saving) return;
    stop();
    release(changes[type].get(key));
    if (entry) changes[type].set(key, entry);
    else changes[type].delete(key);
    window.RoleEditor.mark('sounds', hasChanges());
    render();
  }

  function selectFile(type, key, file, variant) {
    if (!file.size || file.size > 20 * 1024 * 1024 || !/\.(mp3|ogg|wav|aac|m4a)$/i.test(file.name)) {
      showToast(RoleUI.tr('请选择不超过 20 MB 的音频文件。','Choose an audio file up to 20 MB.'), 'error');
      return;
    }
    stage(type, key, { file, variant, blob: URL.createObjectURL(file) });
  }

  async function play(button, type, key, slot, url) {
    const wasPlaying = playing?.button === button;
    stop();
    if (wasPlaying) return;
    const current = playing = { button };
    button.textContent = RoleUI.tr('停止', 'Stop');
    const end = () => {
      if (playing === current) {
        playing = null;
        button.textContent = RoleUI.tr('试听', 'Play');
      }
    };
    const volume = Math.min(1, Math.max(0, Number.isFinite(slot.volume) ? slot.volume : 0.8));
    try {
      if (url) {
        const audio = current.audio = new Audio(url);
        audio.volume = volume;
        audio.onended = end;
        await audio.play();
      } else {
        context ||= new (window.AudioContext || window.webkitAudioContext)();
        if (context.state === 'suspended') await context.resume();
        const buffer = await window.audioSynth.ensure(type, key, slot.synth);
        if (playing !== current) return;
        if (!buffer) throw new Error('No audio');
        const source = current.buffer = context.createBufferSource();
        const gain = context.createGain();
        gain.gain.value = volume;
        source.buffer = buffer;
        source.connect(gain).connect(context.destination);
        source.onended = end;
        source.start();
      }
    } catch (err) {
      if (playing === current) {
        end();
        showToast(RoleUI.tr('无法试听，请检查音频资源。','Preview unavailable. Check the sound resource.'), 'error');
      }
    }
  }

  function renderRow(type, def) {
    const { tr } = RoleUI;
    const { node, text, row, button, fileButton } = RoleMedia;
    const { key } = def;
    const name = text(soundI18nKey(type === 'anim' ? 'sndAnimLabel' : 'sndWeaponLabel', key), def.label);
    const entry = changes[type].get(key);
    const original = saved(type)[key];
    const slot = normalize(entry?.file ? replaceFile(original, entry.variant, entry.blob) : entry ? entry.value : original);
    const builtIn = window.GenesisSounds?.defaults(type, key, slot) || [];
    const files = builtIn.length ? builtIn : slot.urls;
    const id = type + '-' + key;
    const variant = Math.max(0, Math.min(variants.get(id) || 0, files.length - 1));
    const url = files[variant];
    const idle = type === 'anim' && key === 'idle';
    const synth = !(type === 'weapon' && key === 'equip_hum') && window.audioSynth?.has(type, key);
    const source = idle ? tr('待机固定静音', 'Always silent') : slot.muted ? tr('已静音', 'Muted')
      : builtIn.length ? tr('创世 · 原创音效','Genesis · Original') : url ? (entry?.blob === url ? entry.file.name : url.split('/').pop())
      : synth ? (slot.synth ? tr('合成变体','Synth variant') : tr('系统合成','System sound')) : tr('未配置','Not configured');
    const { container, info, buttons } = row(name, (entry ? tr('待保存 · ', 'Pending · ') : '') + source, !!entry);
    if (!idle && files.length > 1) {
      const select = node('select');
      select.setAttribute('aria-label', name + tr('音效变体', ' variants'));
      files.forEach((path, i) => select.add(new Option((i + 1) + ' · ' + (path === entry?.blob ? entry.file.name : path.split('/').pop()), i)));
      select.value = String(variant);
      select.onchange = e => { e.stopPropagation(); variants.set(id, Number(select.value)); render(); };
      info.append(select);
    }
    if (!idle && !slot.muted && (url || synth)) {
      const preview = button(tr('试听','Play'), () => play(preview, type, key, slot, url));
      buttons.append(preview);
    }
    if (entry) {
      buttons.append(button(tr('撤销','Undo'), () => stage(type, key, null)));
    } else if (idle) {
      if (original) buttons.append(button(tr('移除旧音效','Remove old sound'), () => stage(type, key, { value: undefined })));
    } else {
      buttons.append(fileButton(url ? tr('替换','Replace') : tr('上传','Upload'), 'rcm-file-' + id,
        '.mp3,.ogg,.wav,.aac,.m4a', file => selectFile(type, key, file, builtIn.length ? 0 : variant)));
      if (url || synth || slot.muted) buttons.append(button(slot.muted ? tr('恢复','Unmute') : tr('静音','Mute'), () => {
        const value = { ...slot };
        delete value.url;
        if (!value.urls.length) delete value.urls;
        if (slot.muted) delete value.muted;
        else value.muted = true;
        stage(type, key, { value: Object.keys(value).length ? value : undefined });
      }));
      if (slot.urls.length) buttons.append(button(tr('移除','Remove'), () =>
        stage(type, key, { value: replaceFile(original, variant, null) }), 'rcm-remove'));
    }
    return container;
  }

  function render() {
    const { $, tr } = RoleUI;
    const { node, options } = RoleMedia;
    const host = $('tmpl-sub-sounds');
    if (!host || !_currentTmplId || !_tmplAnimData) return;
    if (!session) reset();
    stop();
    const tabs = Object.keys(groups).map(type => [type, groupName(type) + (changes[type].size ? ' •' : '')]);
    const rows = node('div', 'rcm-rows');
    rows.id = 'tmpl-' + active + '-sounds-list';
    for (const def of groups[active]) rows.append(renderRow(active, def));
    const hint = tr('支持 MP3、OGG、WAV、AAC、M4A，每个文件不超过 20 MB。保存时上传。','MP3, OGG, WAV, AAC, M4A · 20 MB per file. Uploads on save.');
    host.replaceChildren(node('h3', '', tr('声音配置','Sounds')),
      options(tabs, active, type => { active = type; render(); }), node('p', 'rcm-hint', hint), rows);
  }

  async function saveGroup(type, id, signal) {
    const { request, obj } = RoleUI;
    const field = type + '_sounds';
    const staged = changes[type];
    for (const entry of staged.values()) {
      if (!entry.file || entry.uploaded) continue;
      const form = new FormData();
      form.append('sound_file', entry.file);
      const response = await request('/upload-sound', 'POST', form, signal);
      if (typeof response.url !== 'string' || !response.url) throw new Error(_tchT('adminCharacters.sndUploadFailed'));
      entry.uploaded = response.url;
    }
    // 两个入口共用音效字典。保存前重新取得未改动槽位，避免覆盖音效库新配置。
    const latest = (await request('/' + id, 'GET', null, signal)).template;
    if (!latest || signal.aborted) throw new Error(_tchT('adminCharacters.sndSaveFailed'));
    const dict = { ...obj(latest[field]) };
    for (const [key, entry] of staged) {
      if (JSON.stringify(dict[key]) !== JSON.stringify(saved(type)[key])) {
        throw new Error(RoleUI.tr('该音效已在别处修改，请重新打开模板核对。','Sound changed elsewhere. Reopen this template before saving.'));
      }
      const value = entry.file ? replaceFile(dict[key], entry.variant, entry.uploaded) : entry.value;
      if (value === undefined) delete dict[key];
      else dict[key] = value;
    }
    const data = await request('/' + id + '/' + type + '-sounds', 'PUT', { [field]: dict }, signal);
    if (signal.aborted) throw signal.reason || new Error(_tchT('adminCharacters.sndSaveFailed'));
    _tmplAnimData[field] = data[field] || dict;
    clearGroup(type);
  }

  async function save() {
    if (saving || !session || !_currentTmplId) return false;
    if (!hasChanges()) return true;
    const { signal } = session;
    const id = encodeURIComponent(_currentTmplId);
    const failures = [];
    saving = true;
    stop();
    try {
      for (const type of Object.keys(groups)) {
        if (signal.aborted) return false;
        if (!changes[type].size) continue;
        try {
          const requestSignal = AbortSignal.any && AbortSignal.timeout
            ? AbortSignal.any([signal, AbortSignal.timeout(240000)]) : signal;
          await saveGroup(type, id, requestSignal);
        } catch (err) {
          failures.push(groupName(type) + ' · ' + (err.name === 'TimeoutError' ? _tchT('adminCharacters.saveTimeout') : err.message));
        }
      }
      if (signal.aborted) return false;
      if (failures.length) {
        showToast(failures.join(' / '), 'error');
        window.RoleEditor.mark('sounds', true);
      }
      render();
      return !failures.length;
    } finally {
      if (!signal.aborted) saving = false;
    }
  }
  return { reset, stop, render, save };
})();

function resetTmplSounds() { RoleSounds.reset(); }
function renderTmplSoundConfig() { RoleSounds.render(); }
function stopTmplSound() { RoleSounds.stop(); }
async function saveTmplSounds() { return RoleSounds.save(); }

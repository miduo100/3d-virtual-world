/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 */
// 角色模板的动作来源。浏览、切换和刷新只改变草稿，保存时才关联平台。
const MultiPlatformAnimLib = (() => {
  const platforms = ['mixamo', 'hunyuan3d', 'makehuman', 'other'];
  let mode, platform, savedMode, savedPlatform, controller;
  let rows = [], loading = false, error = '', update = false;
  let loadedPlatform = null;

  function reset(template = {}) {
    controller?.abort();
    controller = null;
    savedMode = mode = template.anim_mode === 'platform' ? 'platform' : 'custom';
    savedPlatform = platform = template.selected_anim_platform || platforms[0];
    loadedPlatform = null;
    rows = [];
    loading = update = false;
    error = '';
  }

  function changed() {
    return mode !== savedMode || (mode === 'platform' && (platform !== savedPlatform || update));
  }

  function setMode(value) {
    if (mode === value || !['custom', 'platform'].includes(value)) return;
    if (value === 'platform' && RoleActions.hasPendingFiles()) {
      showToast(RoleUI.tr('请先保存或撤销自定义动作的更改。','Save or undo the custom animation changes first.'), 'warn');
      return;
    }
    mode = value;
    update = false;
    RoleActions.changed();
  }

  function switchPlatform(value) {
    if (!platforms.includes(value) || platform === value) return;
    platform = value;
    update = false;
    RoleActions.changed();
  }

  // 仅在打开平台模式时读取一次。快速切换平台或模板时忽略旧响应。
  async function load(force = false) {
    if (mode !== 'platform' || (!force && platform === loadedPlatform)) return;
    controller?.abort();
    const task = controller = new AbortController();
    loadedPlatform = platform;
    loading = true;
    rows = [];
    error = '';
    try {
      const data = await RoleUI.request('/anim-library?platform=' + encodeURIComponent(platform), 'GET', null, task.signal);
      if (controller !== task) return;
      const groups = new Map();
      for (const animation of data.animations || []) {
        const key = animation.anim_key === 'combo_2' ? 'attack2'
          : animation.anim_key === 'combo_3' ? 'attack3' : animation.anim_key;
        const def = ANIM_GROUPS_FLAT.find(a => a.key === key);
        if (!def) continue;
        // 顺序与服务端 attach-platform 相同，优先排序权重靠前的版本。
        if (!groups.has(key)) groups.set(key, { def, name: animation.name || animation.label,
          url: animation.glb_url, versions: 0, sound: !!animation.sound_url });
        groups.get(key).versions++;
      }
      rows = [...groups.values()];
    } catch (err) {
      if (controller === task) error = err.message;
    } finally {
      if (controller === task) {
        loading = false;
        if (mode === 'platform') renderTmplAnimUploads();
      }
    }
  }

  function refresh() {
    load(true);
    renderTmplAnimUploads();
  }

  function getSaveStatus() {
    const message = mode !== 'platform' ? '' : loading ? _tchT('adminCharacters.mplLoading')
      : error || (!rows.length ? _tchT('adminCharacters.mplNoAnimsWithHint') : '');
    return { canSave: !message, message };
  }

  async function attachPlatformToTemplate(id, signal) {
    const status = getSaveStatus();
    if (!status.canSave) throw new Error(status.message);
    const selected = platform;
    const data = await RoleUI.request('/anim-library/attach-platform', 'POST',
      { template_id: id, platform: selected }, signal);
    // 兼容仅返回数量的老服务。
    if (!data.template) {
      const template = { anim_mode: 'platform', selected_anim_platform: selected };
      for (const { def, url } of rows) template['anim_' + def.key + '_url'] = url;
      return template;
    }
    return data.template;
  }

  return {
    reset, changed, setMode, switchPlatform, load, refresh, attachPlatformToTemplate,
    getCurrentPlatform: () => platform, getMode: () => mode, getAnimCount: () => rows.length,
    getSaveStatus, platforms, getRows: () => rows,
    confirmPlatformAnims: () => { update = true; RoleActions.changed(); },
    cancelPlatformChoice: () => setMode('custom'),
    reRender: () => { if (document.getElementById('mpl-platform-section')) renderTmplAnimUploads(); }
  };
})();
window.MultiPlatformAnimLib = MultiPlatformAnimLib;

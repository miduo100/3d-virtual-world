/**
 * 济宁米多信息科技有限公司 版权所有
 * 如需获取软件授权请联系：888@miduo100.com / 15660440944
 */
/**
 * UI控件管理模块
 * 用于管理后台的UI控件配置页面
 */

// ===== UI控件编辑器 i18n 辅助函数 =====
function ucT(key, fallback) {
  if (window.i18n && window.i18n.initialized) {
    const full = 'adminUIControls.' + key;
    const text = window.i18n.t(full);
    return text !== full ? text : (typeof fallback === 'string' ? fallback : key);
  }
  return typeof fallback === 'string' ? fallback : key;
}
function ucTp(key, params, fallback) {
  if (window.i18n && window.i18n.initialized) {
    const full = 'adminUIControls.' + key;
    const text = window.i18n.tp(full, params);
    return text !== full ? text : (typeof fallback === 'string' ? fallback : key);
  }
  let text = typeof fallback === 'string' ? fallback : key;
  if (params) {
    Object.keys(params).forEach(function(p) { text = String(text).split('{{' + p + '}}').join(params[p]); });
  }
  return text;
}
// 控件名称翻译（方案A）：英文语言下按 control_id 查 i18n 映射表，查不到回退数据库原名
function ucControlName(control) {
  if (!control || !control.control_name) return '';
  if (window.i18n && window.i18n.initialized && window.i18n.getCurrentLocale() === 'en-US') {
    const full = 'adminUIControls.controlNames.' + control.control_id;
    const text = window.i18n.t(full);
    const fallback = {world_feed_panel:'World feed',btn_language:'Language',wi_fab:'Activities'};
    return text !== full ? text : (fallback[control.control_id] || control.control_name);
  }
  return control.control_name;
}
function applyUITranslations() {
  if (!window.i18n || !window.i18n.initialized) return;
  // 静态 [data-i18n] 元素（key 为完整路径，如 adminUIControls.ucTitle）
  document.querySelectorAll('[data-i18n]').forEach(function(el) {
    const key = el.getAttribute('data-i18n');
    if (!key) return;
    const text = window.i18n.t(key);
    if (el.tagName === 'TITLE') {
      document.title = text;
    } else if (text !== key) {
      el.textContent = text;
    }
  });
  // 同步语言下拉框
  const sel = document.getElementById('uiLangSelect');
  if (sel) sel.value = window.i18n.getCurrentLocale();
}

const AdminUIControls = {
  controls: [],
  currentControl: null,
  previewMode: 'desktop', // 'desktop' | 'mobile' | 'vr'
  // 预览屏的缩放比：预览屏按真实逻辑分辨率（1920×1080 / 375×667）渲染，
  // 再用 transform:scale 缩到预览框里。拖拽/改尺寸时要按这个比例换算鼠标位移。
  previewScale: 1,
  mobileOrientation: 'portrait', // 'portrait' | 'landscape'（手机模式下的子方向）
  isDragging: false,
  isResizing: false,
  gesture: null,

  hasUnsavedChanges: false,
  originalControls: null, // 用于存储原始数据以检测更改

  // 控件类型选项
  controlTypes: [
    { value: 'button', get label() { return ucT('ucTypeButton', '按钮'); }, icon: '🔘', color: 'rgba(0, 255, 0, 0.3)', borderColor: '#00ff00' },
    { value: 'panel', get label() { return ucT('ucTypePanel', '面板'); }, icon: '📋', color: 'rgba(0, 100, 255, 0.3)', borderColor: '#0066ff' },
    { value: 'joystick', get label() { return ucT('ucTypeJoystick', '摇杆'); }, icon: '🕹️', color: 'rgba(255, 255, 0, 0.3)', borderColor: '#ffff00' },
    { value: 'minimap', get label() { return ucT('ucTypeMinimap', '小地图'); }, icon: '🗺️', color: 'rgba(255, 0, 255, 0.3)', borderColor: '#ff00ff' },
    { value: 'healthbar', get label() { return ucT('ucTypeHealthbar', '血条'); }, icon: '❤️', color: 'rgba(255, 0, 0, 0.3)', borderColor: '#ff0000' },
    { value: 'chat', get label() { return ucT('ucTypeChat', '聊天框'); }, icon: '💬', color: 'rgba(0, 255, 255, 0.3)', borderColor: '#00ffff' },
    { value: 'other', get label() { return ucT('ucTypeOther', '其他'); }, icon: '📦', color: 'rgba(128, 128, 128, 0.3)', borderColor: '#808080' }
  ],

  // 控件ID到描述的映射
  controlDescriptions: {
    'btn_profile': ucT('ucDescBtnProfile', '个人资料按钮'),
    'btn_inventory': ucT('ucDescBtnInventory', '物品管理按钮'),
    'skill_voice_btn': ucT('ucDescSkillVoiceBtn', '语音按钮'),
    'skill_hud': ucT('ucDescSkillHud', '技能栏面板'),
    'mobile_joystick': ucT('ucDescMobileJoystick', '移动摇杆'),
    'mobile_jump_btn': ucT('ucDescMobileJumpBtn', '跳跃按钮'),
    'mobile_sprint_btn': ucT('ucDescMobileSprintBtn', '冲刺按钮'),
    'mobile_camera_toggle_btn': ucT('ucDescMobileCameraToggleBtn', '视角切换按钮'),
    'mobile_turn_left_btn': ucT('ucDescMobileTurnLeftBtn', '左转按钮（按住向左转向）'),
    'mobile_turn_right_btn': ucT('ucDescMobileTurnRightBtn', '右转按钮（按住向右转向）'),
    'health_bar': ucT('ucDescHealthBar', '血条'),
    'minimap': ucT('ucDescMinimap', '小地图'),
    'portal_btn': ucT('ucDescPortalBtn', '世界传送门按钮'),
    'performance_monitor': ucT('ucDescPerformanceMonitor', '性能监控面板'),
    'debug_panel': ucT('ucDescDebugPanel', '坐标调试面板'),
    'nearby_chat': ucT('ucDescNearbyChat', '附近聊天框（30m 内玩家可见）')
  },

  // 分类选项
  categories: [
    { value: 'mobile', get label() { return ucT('ucCatMobile', '移动端专用'); } },
    { value: 'desktop', get label() { return ucT('ucCatDesktop', '桌面端专用'); } },
    { value: 'general', get label() { return ucT('ucCatGeneral', '通用'); } },
    { value: 'vr', get label() { return ucT('ucCatVR', 'VR端专用'); } }
  ],

  /**
   * 获取当前平台应该显示的控件
   * 桌面端: desktop + general
   * 移动端: mobile + general
   * VR端: vr + general
   */
  getFilteredControls() {
    return this.controls.filter(control => {
      if (this.previewMode === 'mobile') {
        // 移动端：显示mobile和general
        return control.category === 'mobile' || control.category === 'general';
      } else if (this.previewMode === 'desktop') {
        // 桌面端：显示desktop和general
        return control.category === 'desktop' || control.category === 'general';
      } else if (this.previewMode === 'vr') {
        // VR端：显示vr和general
        return control.category === 'vr' || control.category === 'general';
      }
      return true;
    });
  },

  /**
   * 初始化
   */
  init() {
    this.loadControls();
    this.setupEventListeners();
    this.setupGlobalEventListeners();
    this.setupBeforeUnloadListener();
  },

  /**
   * 设置页面离开前监听
   */
  setupBeforeUnloadListener() {
    window.addEventListener('beforeunload', (e) => {
      if (this.hasUnsavedChanges) {
        e.preventDefault();
        e.returnValue = ucT('ucUnsavedLeave', '有未保存的更改，确定要离开吗？');
        return e.returnValue;
      }
    });
  },

  /**
   * 设置事件监听（兼容admin.html和独立页面）
   */
  setupEventListeners() {
    if (!this._resizeBound) {
      this._resizeBound = true;
      window.addEventListener('resize', () => this.fitCanvas?.());
    }

    // 平台切换按钮组（新版三选一）
    const platformBtnGroup = document.getElementById('platformBtnGroup');
    if (platformBtnGroup) {
      platformBtnGroup.querySelectorAll('.platform-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const newMode = btn.dataset.mode;
          if (newMode === this.previewMode) return;

          this.switchPlatform(newMode);
        });
      });
    }

    // 兼容旧版 checkbox（如果存在）
    const platformToggle = document.getElementById('platformToggle') || document.getElementById('ui-platform-toggle');
    platformToggle?.addEventListener('change', (e) => {
      const newMode = e.target.checked ? 'mobile' : 'desktop';
      this.switchPlatform(newMode);
    });

    // 添加控件按钮（兼容旧版和新版ID）
    const addBtn = document.getElementById('addControlBtn') || document.getElementById('ui-add-control-btn');
    addBtn?.addEventListener('click', () => {
      this.showAddModal();
    });

    // 批量保存按钮（兼容旧版和新版ID）
    const batchSaveBtn = document.getElementById('batchSaveBtn') || document.getElementById('ui-batch-save-btn');
    batchSaveBtn?.addEventListener('click', () => {
      this.batchSave();
    });

    // 刷新按钮（独立页面专用）
    document.getElementById('refreshBtn')?.addEventListener('click', () => {
      this.loadControls();
    });

    // 手机模式下横竖屏切换（位于顶部工具栏，独立于预览框）
    const orientationBtnGroup = document.getElementById('orientationBtnGroup');
    if (orientationBtnGroup) {
      orientationBtnGroup.querySelectorAll('.platform-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const orientation = btn.dataset.orientation;
          if (orientation === this.mobileOrientation) return;
          orientationBtnGroup.querySelectorAll('.platform-btn').forEach(b => {
            b.classList.toggle('active', b === btn);
            b.setAttribute('aria-pressed', String(b === btn));
          });
          this.mobileOrientation = orientation;
          this.renderPreview();
          this.renderEditor();
        });
      });
    }
  },

  /**
   * 切换平台模式
   */
  switchPlatform(newMode) {
    // 检查当前选中的控件在新平台是否可见
    if (this.currentControl) {
      const isVisibleInNewMode =
        (newMode === 'mobile' && (this.currentControl.category === 'mobile' || this.currentControl.category === 'general')) ||
        (newMode === 'desktop' && (this.currentControl.category === 'desktop' || this.currentControl.category === 'general')) ||
        (newMode === 'vr' && (this.currentControl.category === 'vr' || this.currentControl.category === 'general'));

      if (!isVisibleInNewMode) {
        this.currentControl = null;
      }
    }

    this.previewMode = newMode;
    document.getElementById('platformBtnGroup')?.querySelectorAll('.platform-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.mode === newMode);
      b.setAttribute('aria-pressed', String(b.dataset.mode === newMode));
    });

    // 仅手机模式显示横竖屏切换按钮组，并同步高亮状态
    const orientationBtnGroup = document.getElementById('orientationBtnGroup');
    if (orientationBtnGroup) {
      orientationBtnGroup.style.display = (newMode === 'mobile') ? 'flex' : 'none';
      if (newMode === 'mobile') {
        orientationBtnGroup.querySelectorAll('.platform-btn').forEach(b => {
          b.classList.toggle('active', b.dataset.orientation === this.mobileOrientation);
          b.setAttribute('aria-pressed', String(b.dataset.orientation === this.mobileOrientation));
        });
      }
    }

    this.renderControlsList();
    this.renderEditor();
    this.renderPreview();
  },

  /**
   * 设置全局事件监听（拖拽、调整大小）
   */
  setupGlobalEventListeners() {
    document.addEventListener('pointermove', e => {
      if (this.gesture?.pointerId === e.pointerId) this.moveGesture(e);
    });
    document.addEventListener('pointerup', e => {
      if (this.gesture?.pointerId === e.pointerId) this.endGesture(true);
    });
    const cancel = e => {
      if (this.gesture?.pointerId === e.pointerId) this.endGesture(false);
    };
    document.addEventListener('pointercancel', cancel);
    document.addEventListener('lostpointercapture', cancel);
    window.addEventListener('blur', () => this.endGesture(false));
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') this.endGesture(false);
    });
  },

  /**
   * 显示加载状态
   */
  showLoading() {
    const overlay = document.getElementById('loadingOverlay');
    if (overlay) overlay.style.display = 'flex';
  },

  /**
   * 隐藏加载状态
   */
  hideLoading() {
    const overlay = document.getElementById('loadingOverlay');
    if (overlay) overlay.style.display = 'none';
  },

  /**
   * 加载控件列表
   */
  async loadControls() {
    if (this.busy) return;
    if (this.hasUnsavedChanges && !confirm(this.editorText(
      '刷新会放弃所有未保存的修改。确定刷新吗？',
      'Refresh and discard all unsaved changes?'
    ))) return;

    this.busy = true;
    this.showLoading();
    try {
      const response = await fetch('/api/ui-controls/admin/list', {
        headers: { 'Authorization': `Bearer ${localStorage.getItem('adminToken')}` }
      });
      const data = await response.json();
      if (!data.success) throw new Error(data.error);
      const id = this.currentControl?.control_id;
      const firstLoad = !this.originalControls;
      this.controls = data.controls;
      this.originalControls = new Map(structuredClone(this.controls).map(c => [c.control_id, c]));
      const available = this.getFilteredControls();
      this.currentControl = available.find(c => c.control_id === id) || null;
      if (firstLoad && !this.currentControl) {
        this.currentControl = available.find(c => c.is_visible && window.UIButtonTheme?.supported(c)) || null;
      }
      this.dirtyIds = new Set();
      this.hasUnsavedChanges = false;
      this.renderControlsList();
      this.renderEditor();
      this.renderPreview();
    } catch (error) {
      console.error('加载控件列表失败:', error);
      this.showError(this.editorText('加载控件列表失败，请检查网络或登录状态', 'Could not load controls. Check your connection and sign-in.'));
    } finally {
      this.busy = false;
      this.hideLoading();
      this.showUnsavedIndicator();
    }
  },

  editorText(zh, en) {
    return window.i18n?.getCurrentLocale?.() === 'en-US' ? en : zh;
  },

  // 只比较和提交编辑器实际支持的字段，保留未设置的移动端继承值。
  changedFields(control, baseline = this.originalControls?.get(control.control_id)) {
    const fields = {};
    if (!baseline) return fields;
    for (const key of Object.keys(control)) {
      if (!/^(?:(?:mobile_|landscape_)?(?:position_[xy]|width|height)|control_name|control_type|category|related_module|description|position_type|[hv]_align|z_index|is_visible|style_config)$/.test(key)) continue;
      const value = control[key];
      if (key === 'style_config') {
        // JSONB 的键顺序可能随往返变化，比较内容而非序列化顺序。
        const sorted = (_, v) => v && typeof v === 'object' && !Array.isArray(v)
          ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v;
        if (JSON.stringify(UIButtonTheme.config(control), sorted) === JSON.stringify(UIButtonTheme.config(baseline), sorted)) continue;
      }
      if (value != null && value !== baseline[key] && JSON.stringify(value) !== JSON.stringify(baseline[key])) {
        fields[key] = value;
      }
    }
    return fields;
  },

  isDirty(id) {
    return this.dirtyIds?.has(id) || false;
  },

  markUnsaved(refreshList = false) {
    const dirty = new Set();
    for (const control of this.controls) {
      if (Object.keys(this.changedFields(control)).length) dirty.add(control.control_id);
    }
    const changed = dirty.size !== this.dirtyIds?.size || [...dirty].some(id => !this.isDirty(id));
    this.dirtyIds = dirty;
    this.hasUnsavedChanges = dirty.size > 0;
    this.showUnsavedIndicator();
    if (changed || refreshList) this.renderControlsList();
  },

  showUnsavedIndicator() {
    const count = this.dirtyIds?.size || 0;
    const batch = document.getElementById('batchSaveBtn') || document.getElementById('ui-batch-save-btn');
    if (batch) batch.disabled = !!this.busy || !count;
    const counter = document.getElementById('ui-dirty-count');
    if (counter) counter.textContent = String(count);
    for (const id of ['ui-save-btn', 'ui-discard-btn']) {
      const button = document.getElementById(id);
      if (button) button.disabled = !!this.busy || !this.isDirty(this.currentControl?.control_id);
    }
  },

  discardCurrentControl() {
    const control = this.currentControl;
    if (!control || this.busy || !this.isDirty(control.control_id)) return;
    const restored = structuredClone(this.originalControls.get(control.control_id));
    this.controls[this.controls.indexOf(control)] = restored;
    this.currentControl = restored;
    this.markUnsaved(true);
    this.renderEditor();
    this.updatePreview();
  },

  /**
   * 渲染控件列表 - 根据当前平台筛选
   */
  renderControlsList() {
    UIControlsStudio.list(this, document.getElementById('controlsList'));
  },

  getFieldPrefix() {
    if (this.previewMode === 'mobile') {
      return this.mobileOrientation === 'landscape' ? 'landscape_' : 'mobile_';
    }
    return '';
  },

  /**
   * 获取当前编辑模式下的位置/尺寸值
   */
  getFieldValue(control, field) {
    const prefix = this.getFieldPrefix();
    if (!prefix) return control[field];
    // 与 /config 保持一致：横屏 → 竖屏 → 桌面。预览或选中时不写入继承值。
    return control[prefix + field] || control['mobile_' + field] || control[field];
  },

  /**
   * 设置当前编辑模式下的位置/尺寸值
   */
  setFieldValue(control, field, value) {
    const prefix = this.getFieldPrefix();
    if (prefix) {
      control[prefix + field] = value;
    } else {
      control[field] = value;
    }
  },

  /**
   * 选择控件
   */
  selectControl(controlId) {
    this.currentControl = this.controls.find(c => c.control_id === controlId) || null;

    // 更新左侧列表选中状态
    this.renderControlsList();

    // 更新右侧编辑器
    this.renderEditor();

    // 更新预览区域的选中状态（不重新创建元素）
    const screen = document.getElementById('ui-preview-screen');
    if (screen) {
      // 移除所有控件的选中状态
      screen.querySelectorAll('.ui-preview-control').forEach(el => {
        el.classList.remove('selected');
        // 移除调整大小手柄
        const handle = el.querySelector('.resize-handle');
        if (handle) handle.remove();
      });

      // 给当前选中的控件添加选中状态
      if (this.currentControl && UIControlsStudio.state.mode === 'edit') {
        const selectedEl = [...screen.children].find(el => el.dataset.controlId === this.currentControl.control_id);
        if (selectedEl) {
          selectedEl.classList.add('selected');
          this.addResizeHandles(selectedEl);
        }
      }
    }
  },

  /**
   * 渲染编辑器
   */
  renderEditor() {
    UIControlsStudio.editor(this, document.getElementById('editorPanel'));
  },

  isValidCSSValue(value) {
    if (!value || typeof value !== 'string') return false;
    const trimmed = value.trim();
    if (trimmed === 'auto') return true;
    if (trimmed === '0') return true;
    // 匹配: 数字 + 可选小数 + 单位(px, %, em, rem, vh, vw)
    return /^-?\d+(\.\d+)?(px|%|em|rem|vh|vw)$/.test(trimmed);
  },

  /**
   * 钳制 z-index 到 [0, 9999]
   * 编辑器 input 声明了 min/max，但原生校验只作用于表单提交，
   * JS 赋值路径会绕过，这里显式兜底，避免越界值写进数据库。
   */
  clampZIndex(value) {
    const n = parseInt(value, 10);
    if (Number.isNaN(n)) return 1000;
    return Math.min(Math.max(n, 0), 9999);
  },

  updatePreviewFromEditor(input) {
    const control = this.currentControl;
    if (!control) return;
    const field = name => document.getElementById('ui-edit-' + name);
    const edited = node => node && (!input || input === node);
    const settings = {
      name: 'control_name', type: 'control_type', category: 'category',
      module: 'related_module', description: 'description', 'position-type': 'position_type',
      'z-index': 'z_index', visible: 'is_visible'
    };
    let updateList = false;
    for (const [id, key] of Object.entries(settings)) {
      const node = field(id);
      if (!edited(node)) continue;
      const value = id === 'visible' ? node.checked : id === 'z-index' ? this.clampZIndex(node.value) : node.value;
      if ((control[key] ?? '') === value) continue;
      control[key] = value;
      if (['name', 'type', 'category', 'visible'].includes(id)) updateList = true;
    }

    // 先以当前预览中的实际尺寸换算边距，再修改对齐方向。
    for (const axis of ['h', 'v']) {
      const node = field(axis + '-align');
      if (!edited(node)) continue;
      const key = axis + '_align';
      const before = control[key] || (axis === 'h' ? 'left' : 'top');
      if (before === node.value) continue;
      const x = axis === 'h';
      const pos = x ? 'position_x' : 'position_y';
      const converted = this.convertPositionValue(this.getFieldValue(control, pos), x);
      this.setFieldValue(control, pos, converted);
      const posNode = field(x ? 'pos-x' : 'pos-y');
      if (posNode) {
        posNode.value = converted;
        posNode.removeAttribute('aria-invalid');
      }
      control[key] = node.value;
      this.updatePositionLabels();
    }

    const layout = { 'pos-x': 'position_x', 'pos-y': 'position_y', width: 'width', height: 'height' };
    for (const [id, key] of Object.entries(layout)) {
      const node = field(id);
      if (!edited(node)) continue;
      const value = node.value.trim();
      const dimension = id === 'width' || id === 'height';
      let valid = this.isValidCSSValue(value) && !(dimension && value.startsWith('-'));
      if (dimension && control.control_id === 'performance_monitor') {
        const mobile = this.previewMode === 'mobile';
        const min = id === 'width' ? (mobile ? 150 : 200) : (mobile ? 100 : 120);
        const max = id === 'width' ? (mobile ? 300 : 400) : (mobile ? 200 : 250);
        valid = valid && value.endsWith('px') && parseFloat(value) >= min && parseFloat(value) <= max;
        node.title = min + 'px – ' + max + 'px';
      }
      node.setAttribute?.('aria-invalid', String(!valid));
      if (valid && value !== this.getFieldValue(control, key)) this.setFieldValue(control, key, value);
    }
    this.markUnsaved(updateList);
    this.updatePreview();
  },

  formatDistance(px, original, total) {
    if (String(original).endsWith('%') && total) return Number((px / total * 100).toFixed(5)) + '%';
    return Number(px.toFixed(3)) + 'px';
  },

  convertPositionValue(value, horizontal) {
    const screen = document.getElementById('ui-preview-screen');
    if (!screen) return value;
    const selected = screen.querySelector('.ui-preview-control.selected') ||
      Array.from(screen.querySelectorAll('.ui-preview-control')).find(el => el.dataset.controlId === this.currentControl.control_id);
    const total = horizontal ? screen.clientWidth : screen.clientHeight;
    const dim = horizontal ? 'width' : 'height';
    const fromCSS = (v, fallback) => {
      if (String(v).endsWith('%')) return parseFloat(v) * total / 100;
      return parseFloat(v) || (v === 'auto' ? fallback : 0);
    };
    const size = selected ? parseFloat(getComputedStyle(selected)[dim]) :
      fromCSS(this.getFieldValue(this.currentControl, dim), 0);
    const align = horizontal ? this.currentControl.h_align || 'left' : this.currentControl.v_align || 'top';
    const distance = selected ? parseFloat(getComputedStyle(selected)[align]) : NaN;
    const offset = Number.isFinite(distance) ? distance : fromCSS(value, 20);
    return this.formatDistance(total - size - offset, value, total);
  },

  /** 根据对齐方式动态更新位置标签 */
  updatePositionLabels() {
    const hAlignSelect = document.getElementById('ui-edit-h-align');
    const vAlignSelect = document.getElementById('ui-edit-v-align');
    const hAlign = hAlignSelect?.value || 'left';
    const vAlign = vAlignSelect?.value || 'top';
    const xLabel = document.getElementById('ui-edit-pos-x-label');
    const yLabel = document.getElementById('ui-edit-pos-y-label');

    if (xLabel) {
      xLabel.textContent = hAlign === 'right' ? ucT('ucEditPosXRight', '距右边缘 (right)') : ucT('ucEditPosXLeft', '距左边缘 (left)');
    }
    if (yLabel) {
      yLabel.textContent = vAlign === 'bottom' ? ucT('ucEditPosYBottom', '距底边缘 (bottom)') : ucT('ucEditPosYTop', '距顶边缘 (top)');
    }
  },

  /**
   * 渲染预览区域
   */
  renderPreview() {
    UIControlsStudio.canvas(this, document.getElementById('previewContainer'));
  },

  fitCanvas() {
    UIControlsStudio.fit(this);
  },

  updatePreview() {
    const screen = document.getElementById('ui-preview-screen');
    if (!screen) return;

    // 如果正在拖拽或调整大小，不重新渲染
    if (this.isDragging || this.isResizing) return;

    // 清除旧的预览控件（保留标签）
    const existingControls = screen.querySelectorAll('.ui-preview-control');
    existingControls.forEach(el => el.remove());

    // 获取筛选后的可见控件
    const filteredControls = this.getFilteredControls().filter(c => c.is_visible);

    // 渲染筛选后的控件
    filteredControls.forEach(control => {
      const el = this.createPreviewElement(control);
      if (el) screen.appendChild(el);
    });
    UIControlsStudio.drawPads(this);
  },

  /**
   * 创建预览元素 - 优化版本，更接近实际UI
   */
  createPreviewElement(control) {
    const isMobile = this.previewMode === 'mobile';
    const el = document.createElement('div');
    el.className = 'ui-preview-control';
    el.dataset.controlId = control.control_id;

    // 获取位置配置（使用字段前缀支持竖屏/横屏）
    let posX = this.getFieldValue(control, 'position_x');
    let posY = this.getFieldValue(control, 'position_y');
    let width = this.getFieldValue(control, 'width');
    let height = this.getFieldValue(control, 'height');

    // 为性能监控面板提供默认尺寸后备，防止数据库中尺寸异常
    if (control.control_id === 'performance_monitor') {
      const minW = isMobile ? '150px' : '200px';
      const minH = isMobile ? '100px' : '120px';
      const maxW = isMobile ? '300px' : '400px';
      const maxH = isMobile ? '200px' : '250px';
      const numW = parseFloat(width);
      const numH = parseFloat(height);
      // 尺寸为空、过小或过大时，使用合理默认值兜底
      if (!numW || numW < parseFloat(minW) || numW > parseFloat(maxW)) {
        console.warn('[AdminUIControls] performance_monitor 宽度异常:', width, '→ 使用默认值:', minW);
        width = minW;
      }
      if (!numH || numH < parseFloat(minH) || numH > parseFloat(maxH)) {
        console.warn('[AdminUIControls] performance_monitor 高度异常:', height, '→ 使用默认值:', minH);
        height = minH;
      }
    }

    // 获取控件类型样式
    const typeInfo = this.controlTypes.find(t => t.value === control.control_type) || this.controlTypes[6];

    // 根据控件类型渲染不同的预览样式
    const isSelected = UIControlsStudio.state.mode === 'edit' && this.currentControl?.control_id === control.control_id;

    // 基础样式
    let baseStyles = `
      position: absolute;
      z-index: ${control.z_index};
      cursor: move;
      user-select: none;
      box-sizing: border-box;
    `;

    // 坐标调试面板：使用共用预览渲染，保证与真实世界结构一致（宽高自适应）
    if (control.control_id === 'debug_panel' && window.DebugPanelPreview) {
      if (!width) width = '240px';
      if (!height) height = '34px';
      el.innerHTML = window.DebugPanelPreview.getHTML(control, isSelected);
      const copy = el.querySelector('.debug-copy-btn');
      copy.textContent = this.editorText('复制', 'Copy');
      copy.tabIndex = -1;
      copy.disabled = true;
      el.querySelector('.debug-label').textContent = this.editorText('坐标', 'XYZ');
    } else
    // 根据控件类型应用特定的样式
    switch (control.control_type) {
      case 'joystick':
        el.innerHTML = '<div class="g-dpad"><canvas></canvas></div>';
        break;
      case 'button':
        el.appendChild(UIControlsStudio.buttonFace(control));
        break;
      case 'healthbar':
        el.innerHTML = this.getHealthBarHTML(control, typeInfo, isSelected);
        break;
      case 'minimap':
        el.innerHTML = this.getMinimapHTML(control, typeInfo, isSelected);
        break;
      case 'panel':
        el.innerHTML = this.getPanelHTML(control, typeInfo, isSelected);
        break;
      case 'chat':
        el.innerHTML = this.getChatHTML(control, typeInfo, isSelected);
        break;
      default:
        el.innerHTML = this.getDefaultHTML(control, typeInfo, isSelected);
    }

    // 获取对齐方式
    const hAlign = control.h_align || 'left';
    const vAlign = control.v_align || 'top';

    // 设置位置和大小
    const styles = this.calculatePositionStyles(posX, posY, width, height, hAlign, vAlign);
    el.style.cssText = baseStyles + styles;

    if (UIControlsStudio.state.mode === 'try') {
      el.style.cursor = 'pointer';
      UIControlsStudio.tryButton(el, control);
      return el;
    }

    // 如果是选中状态，添加选中样式和调整大小手柄
    if (isSelected) {
      el.classList.add('selected');
      this.addResizeHandles(el);
    }

    el.title = ucControlName(control) + ' · ' + control.control_id;
    el.addEventListener('pointerdown', (e) => this.handleMouseDown(e, control, el));

    return el;
  },

  /**
   * 计算位置样式
   */
  calculatePositionStyles(posX, posY, width, height, hAlign, vAlign) {
    let styles = '';

    // 水平位置和对齐
    if (hAlign === 'right') {
      styles += `right: ${posX === 'auto' ? '20px' : posX}; left: auto;`;
    } else {
      styles += `left: ${posX === 'auto' ? '20px' : posX}; right: auto;`;
    }

    // 垂直位置和对齐
    if (vAlign === 'bottom') {
      styles += `bottom: ${posY === 'auto' ? '20px' : posY}; top: auto;`;
    } else {
      styles += `top: ${posY === 'auto' ? '20px' : posY}; bottom: auto;`;
    }

    // 大小
    if (width) styles += `width: ${width};`;
    if (height) styles += `height: ${height};`;

    return styles;
  },

  // 非按钮控件的示意预览

  getHealthBarHTML(control, typeInfo, isSelected) {
    return `
      <div class="preview-healthbar ${isSelected ? 'selected' : ''}" style="
        width: 100%;
        height: 100%;
        background: rgba(0, 0, 0, 0.7);
        border: ${isSelected ? '3px solid #00ff00' : '2px solid #00ff00'};
        position: relative;
        box-shadow: ${isSelected ? '0 0 20px rgba(0,255,0,0.8)' : 'none'};
      ">
        <div style="
          width: 75%;
          height: 100%;
          background: linear-gradient(90deg, #00ff00, #ffff00);
        "></div>
        <div style="
          position: absolute;
          top: 50%;
          left: 50%;
          transform: translate(-50%, -50%);
          font-size: 12px;
          color: #fff;
          font-weight: bold;
          text-shadow: 1px 1px 2px rgba(0,0,0,0.8);
        ">HP: 75/100</div>
        <div style="
          position: absolute;
          bottom: -25px;
          left: 50%;
          transform: translateX(-50%);
          font-size: 11px;
          color: #00ff00;
          white-space: nowrap;
          background: rgba(0,0,0,0.8);
          padding: 2px 6px;
          border-radius: 4px;
        ">${ucControlName(control)}</div>
      </div>
    `;
  },

  /**
   * 小地图HTML
   */
  getMinimapHTML(control, typeInfo, isSelected) {
    return `
      <div class="preview-minimap ${isSelected ? 'selected' : ''}" style="
        width: 100%;
        height: 100%;
        background: rgba(0, 0, 0, 0.8);
        border: ${isSelected ? '3px solid #00ff00' : '2px solid #00ff00'};
        position: relative;
        overflow: hidden;
        box-shadow: ${isSelected ? '0 0 20px rgba(0,255,0,0.8)' : 'none'};
      ">
        <!-- 地图网格 -->
        <div style="
          position: absolute;
          top: 0;
          left: 0;
          right: 0;
          bottom: 0;
          background-image: 
            linear-gradient(rgba(0,255,0,0.1) 1px, transparent 1px),
            linear-gradient(90deg, rgba(0,255,0,0.1) 1px, transparent 1px);
          background-size: 20px 20px;
        "></div>
        <!-- 玩家位置 -->
        <div style="
          position: absolute;
          top: 50%;
          left: 50%;
          transform: translate(-50%, -50%);
          width: 8px;
          height: 8px;
          background: #00ff00;
          border-radius: 50%;
          box-shadow: 0 0 10px #00ff00;
        "></div>
        <div style="
          position: absolute;
          bottom: 5px;
          left: 50%;
          transform: translateX(-50%);
          font-size: 10px;
          color: #00ff00;
          background: rgba(0,0,0,0.8);
          padding: 2px 6px;
          border-radius: 4px;
        ">${ucControlName(control)}</div>
      </div>
    `;
  },

  /**
   * 面板HTML（技能栏等）
   */
  getPanelHTML(control, typeInfo, isSelected) {
    if (control.control_id === 'world_feed_panel') {
      return '<div class="u-feed">' + this.editorText('世界动态 · 预览', 'World feed · Preview') + '</div>';
    }
    // 技能栏特殊处理
    if (control.control_id === 'skill_hud') {
      return `
        <div class="preview-skillhud ${isSelected ? 'selected' : ''}" style="
          width: 100%;
          height: 100%;
          display: flex;
          flex-direction: row;
          gap: 8px;
          align-items: flex-end;
          position: relative;
        ">
          ${[1,2,3,4,5].map(i => `
            <div style="
              width: 58px;
              height: 58px;
              border: ${isSelected ? '3px solid #00ff00' : '2px solid rgba(0,255,0,0.5)'};
              background: rgba(0,0,0,0.75);
              border-radius: 10px;
              display: flex;
              align-items: center;
              justify-content: center;
              font-size: 20px;
            ">${['⚔️','🛡️','🏹','⚡','💊'][i-1]}</div>
          `).join('')}
          <div style="
            position: absolute;
            bottom: -25px;
            left: 50%;
            transform: translateX(-50%);
            font-size: 11px;
            color: #00ff00;
            white-space: nowrap;
            background: rgba(0,0,0,0.8);
            padding: 2px 6px;
            border-radius: 4px;
          ">${ucControlName(control)}</div>
        </div>
      `;
    }

    // 性能监控面板特殊处理
    if (control.control_id === 'performance_monitor') {
      return this.getPerformanceMonitorHTML(control, typeInfo, isSelected);
    }

    // 默认面板
    return `
      <div class="preview-panel ${isSelected ? 'selected' : ''}" style="
        width: 100%;
        height: 100%;
        background: ${typeInfo.color};
        border: ${isSelected ? '3px solid #00ff00' : '2px solid ' + typeInfo.borderColor};
        border-radius: 8px;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        position: relative;
        box-shadow: ${isSelected ? '0 0 20px rgba(0,255,0,0.8)' : 'none'};
      ">
        <span style="font-size: 24px;">${typeInfo.icon}</span>
        <div style="
          position: absolute;
          bottom: -25px;
          left: 50%;
          transform: translateX(-50%);
          font-size: 11px;
          color: #00ff00;
          white-space: nowrap;
          background: rgba(0,0,0,0.8);
          padding: 2px 6px;
          border-radius: 4px;
        ">${ucControlName(control)}</div>
      </div>
    `;
  },

  /**
   * 性能监控面板HTML
   */
  getPerformanceMonitorHTML(control, typeInfo, isSelected) {
    return `
      <div class="preview-performance-monitor ${isSelected ? 'selected' : ''}" style="
        width: 100%;
        height: 100%;
        background: rgba(0, 0, 0, 0.85);
        border: ${isSelected ? '3px solid #00ff00' : '2px solid #00ff00'};
        border-radius: 8px;
        display: flex;
        flex-direction: column;
        padding: 10px;
        position: relative;
        box-shadow: ${isSelected ? '0 0 20px rgba(0,255,0,0.8)' : '0 0 10px rgba(0,255,0,0.3)'};
        font-family: 'Courier New', monospace;
        font-size: 11px;
        color: #00ff00;
        overflow: hidden;
      ">
        <div style="font-weight: bold; margin-bottom: 6px; border-bottom: 1px solid rgba(0,255,0,0.3); padding-bottom: 4px;">
          📊 性能监控
        </div>
        <div style="display: flex; justify-content: space-between; margin-bottom: 3px;">
          <span>FPS:</span>
          <span style="color: #ffff00;">60</span>
        </div>
        <div style="display: flex; justify-content: space-between; margin-bottom: 3px;">
          <span>内存:</span>
          <span style="color: #00ffff;">45.2MB</span>
        </div>
        <div style="display: flex; justify-content: space-between; margin-bottom: 3px;">
          <span>对象:</span>
          <span style="color: #ff8800;">12/45</span>
        </div>
        <div style="
          position: absolute;
          bottom: -25px;
          left: 50%;
          transform: translateX(-50%);
          font-size: 11px;
          color: #00ff00;
          white-space: nowrap;
          background: rgba(0,0,0,0.8);
          padding: 2px 6px;
          border-radius: 4px;
        ">${ucControlName(control)}</div>
      </div>
    `;
  },

  /**
   * 聊天框HTML（附近聊天框等：胶囊条 + 输入提示 + 发送按钮）
   */
  getChatHTML(control, typeInfo, isSelected) {
    return `
      <div class="preview-chat ${isSelected ? 'selected' : ''}" style="
        width: 100%;
        height: 100%;
        box-sizing: border-box;
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 0 10px;
        background: rgba(0, 0, 0, 0.55);
        border: ${isSelected ? '3px solid #00ff00' : '1px solid rgba(0, 200, 255, 0.4)'};
        border-radius: 22px;
        position: relative;
        overflow: visible;
        box-shadow: ${isSelected ? '0 0 20px rgba(0,255,0,0.8)' : 'none'};
        color: #fff;
        font-size: 11px;
      ">
        <span style="flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: rgba(255,255,255,0.75);">${this.editorText('与附近的玩家聊天…', 'Chat with nearby players…')}</span>
        <span style="flex: none; background: rgba(0, 200, 255, 0.25); color: #66ddff; border-radius: 12px; padding: 2px 9px; font-size: 10px; white-space: nowrap;">${this.editorText('发送', 'Send')}</span>
        <div style="
          position: absolute;
          bottom: -25px;
          left: 50%;
          transform: translateX(-50%);
          font-size: 11px;
          color: #00ff00;
          white-space: nowrap;
          background: rgba(0,0,0,0.8);
          padding: 2px 6px;
          border-radius: 4px;
        ">${ucControlName(control)}</div>
      </div>
    `;
  },

  /**
   * 默认HTML
   */
  getDefaultHTML(control, typeInfo, isSelected) {
    return `
      <div class="preview-default ${isSelected ? 'selected' : ''}" style="
        width: 100%;
        height: 100%;
        background: ${typeInfo.color};
        border: ${isSelected ? '3px solid #00ff00' : '2px solid ' + typeInfo.borderColor};
        border-radius: 8px;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        position: relative;
        box-shadow: ${isSelected ? '0 0 20px rgba(0,255,0,0.8)' : 'none'};
      ">
        <span style="font-size: 24px;">${typeInfo.icon}</span>
        <span style="font-size: 10px; margin-top: 4px;">${ucControlName(control)}</span>
      </div>
    `;
  },

  /**
   * 添加调整大小手柄
   */
  addResizeHandles(el) {
    const handle = document.createElement('div');
    handle.className = 'resize-handle';
    handle.title = this.editorText('拖动调整大小', 'Drag to resize');

    el.appendChild(handle);
  },

  /**
   * 处理鼠标按下事件
   */
  handleMouseDown(e, control, el) {
    if (e.button !== 0 || e.isPrimary === false || this.gesture) return;
    e.stopPropagation();
    e.preventDefault();
    const resizing = e.target.classList.contains('resize-handle');
    if (this.currentControl !== control) this.selectControl(control.control_id);
    const screen = el.offsetParent;
    if (!screen) return;
    const horizontal = control.h_align || 'left';
    const vertical = control.v_align || 'top';
    const css = getComputedStyle(el);
    // 只记录起点。经过移动阈值后才修改样式，单击、长按都不转换坐标。
    this.gesture = {
      pointerId: e.pointerId, el, control, resizing, horizontal, vertical,
      screenWidth: screen.clientWidth, screenHeight: screen.clientHeight,
      width: parseFloat(css.width) || el.offsetWidth, height: parseFloat(css.height) || el.offsetHeight,
      startX: e.clientX, startY: e.clientY,
      x: parseFloat(css[horizontal]) || 0, y: parseFloat(css[vertical]) || 0,
      prefix: this.getFieldPrefix(), scale: this.previewScale || 1,
      originalStyle: el.style.cssText
    };
    el.setPointerCapture?.(e.pointerId);
  },

  moveGesture(e) {
    const g = this.gesture;
    const dx = e.clientX - g.startX;
    const dy = e.clientY - g.startY;
    if (!g.changes && Math.hypot(dx, dy) < 3) return;
    this.isResizing = g.resizing;
    this.isDragging = !g.resizing;
    g.el.style.zIndex = '10000';
    g.el.style.cursor = g.resizing ? 'nwse-resize' : 'grabbing';
    g.changes = {};
    const performancePanel = g.control.control_id === 'performance_monitor';
    const mobile = this.previewMode === 'mobile';
    const axis = (delta, distance, size, total, align, pos, dim, min, max) => {
      const key = g.resizing ? dim : pos;
      const start = g.resizing ? size : distance;
      const sign = !g.resizing && (align === 'right' || align === 'bottom') ? -1 : 1;
      const limit = g.resizing ? Math.min(total - distance, max) : total - size;
      const px = Math.max(g.resizing ? min : 0, Math.min(limit, start + sign * delta / g.scale));
      const original = this.getFieldValue(g.control, key);
      if (delta && Math.abs(px - start) > 0.001) {
        g.changes[key] = this.formatDistance(px, original, total);
      }
      // 没有移动的轴保留继承值，不引入横竖屏的冗余覆盖。
      g.el.style[g.resizing ? dim : align] = g.changes[key] || (original === 'auto' && !g.resizing ? '20px' : original);
    };
    axis(dx, g.x, g.width, g.screenWidth, g.horizontal, 'position_x', 'width',
      performancePanel ? (mobile ? 150 : 200) : 30, performancePanel ? (mobile ? 300 : 400) : Infinity);
    axis(dy, g.y, g.height, g.screenHeight, g.vertical, 'position_y', 'height',
      performancePanel ? (mobile ? 100 : 120) : 30, performancePanel ? (mobile ? 200 : 250) : Infinity);
  },

  endGesture(commit) {
    const g = this.gesture;
    if (!g) return;
    this.gesture = null;
    this.isDragging = this.isResizing = false;
    if (g.el.hasPointerCapture?.(g.pointerId)) g.el.releasePointerCapture(g.pointerId);
    if (!g.changes) return;
    g.el.style.cssText = g.originalStyle;
    if (!commit || !g.el.isConnected || this.currentControl !== g.control || g.prefix !== this.getFieldPrefix()) return;
    const inputs = { position_x: 'pos-x', position_y: 'pos-y', width: 'width', height: 'height' };
    for (const [key, value] of Object.entries(g.changes)) {
      this.setFieldValue(g.control, key, value);
      const node = document.getElementById('ui-edit-' + inputs[key]);
      if (node) {
        node.value = value;
        node.removeAttribute('aria-invalid');
      }
    }
    this.markUnsaved();
    this.updatePreview();
  },

  /**
   * 保存当前控件
   */
  async saveCurrentControl() {
    if (this.currentControl) await this.saveChanges([this.currentControl], false);
  },

  async batchSave() {
    await this.saveChanges(this.controls, true);
  },

  async saveChanges(controls, batch) {
    if (this.busy) return;
    const invalid = document.querySelector?.('#u-layout input[aria-invalid=true]');
    if (invalid) {
      if (document.getElementById('u-layout')?.hidden) document.querySelector('.u-tabs [data-action=layout]')?.click();
      invalid.focus();
      this.showError(this.editorText('请先检查标红的位置或尺寸。', 'Check the highlighted position or size before saving.'));
      return;
    }
    const changes = [];
    const submitted = new Map();
    for (const control of controls) {
      const patch = this.changedFields(control);
      if (!Object.keys(patch).length) continue;
      changes.push({ control_id: control.control_id, ...patch });
      submitted.set(control.control_id, structuredClone(control));
    }
    if (!changes.length) return;

    this.busy = true;
    this.showUnsavedIndicator();
    const path = batch ? 'batch-update' : 'update/' + encodeURIComponent(changes[0].control_id);
    const failure = this.editorText('保存失败', 'Save failed');
    try {
      const response = await fetch('/api/ui-controls/admin/' + path, {
        method: batch ? 'POST' : 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${localStorage.getItem('adminToken')}`
        },
        body: JSON.stringify(batch ? { controls: changes } : changes[0])
      });
      const data = await response.json();
      if (!data.success) throw new Error(data.error || failure);

      // 仅确认服务器返回的各项。请求途中继续编辑的字段仍为草稿。
      const rows = batch ? data.controls : [data.control];
      for (const row of rows) {
        const id = row?.control_id;
        const sent = submitted.get(id);
        const control = this.controls.find(c => c.control_id === id);
        if (!sent || !control) continue;
        const laterChanges = this.changedFields(control, sent);
        this.originalControls.set(id, structuredClone({ ...sent, ...row }));
        Object.assign(control, row, laterChanges);
        submitted.delete(id);
      }
      this.markUnsaved(true);
      if (this.currentControl && !this.isDirty(this.currentControl.control_id)) this.renderEditor();
      this.updatePreview();
      if (submitted.size) {
        this.showError(this.editorText(`还有 ${submitted.size} 个控件未保存，请重试。`, `${submitted.size} controls not saved. Please retry.`));
      } else {
        this.showSuccess(this.editorText(`已保存 ${changes.length} 个控件`, `Saved ${changes.length} control(s)`));
      }
    } catch (error) {
      console.error(failure, error);
      this.showError(error.message ? failure + ' · ' + error.message : failure);
    } finally {
      this.busy = false;
      this.showUnsavedIndicator();
    }
  },

  /**
   * 重置当前控件
   */
  async resetCurrentControl() {
    const control = this.currentControl;
    if (!control || this.busy) return;
    const name = ucControlName(control);
    if (!confirm(this.editorText(
      `将立即重置「${name}」在桌面、VR 和手机横竖屏的位置、尺寸与对齐。保留外观及其他控件草稿。继续吗？`,
      `Immediately reset position, size and alignment for “${name}” on all platforms? Appearance and other drafts will be preserved.`
    ))) return;

    const id = control.control_id;
    const submitted = structuredClone(control);
    this.busy = true;
    this.showUnsavedIndicator();
    try {
      const response = await fetch('/api/ui-controls/admin/reset/' + encodeURIComponent(id), {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${localStorage.getItem('adminToken')}` }
      });
      const data = await response.json();
      if (!data.success) throw new Error(data.error);
      // 重置接口只处理布局，保留当前控件尚未保存的外观、显隐与基本设置。
      const retained = this.changedFields(submitted);
      for (const key of Object.keys(retained)) {
        if (/^(?:(?:mobile_|landscape_)?(?:position_[xy]|width|height)|[hv]_align)$/.test(key)) delete retained[key];
      }
      const laterChanges = this.changedFields(control, submitted);
      this.originalControls.set(id, structuredClone(data.control));
      Object.assign(control, data.control, retained, laterChanges);
      this.markUnsaved(true);
      if (this.currentControl === control) this.renderEditor();
      this.updatePreview();
      this.showSuccess(this.editorText('已重置当前控件布局', 'Control layout reset'));
    } catch (error) {
      this.showError(ucT('ucResetFail', '重置失败') + ' · ' + error.message);
    } finally {
      this.busy = false;
      this.showUnsavedIndicator();
    }
  },

  /**
   * 删除控件
   */
  async deleteControl() {
    if (!this.currentControl || this.busy) return;
    const id = this.currentControl.control_id;

    if (!confirm(ucTp('ucDeleteConfirm', { name: ucControlName(this.currentControl) }, '确定要删除控件 "' + ucControlName(this.currentControl) + '" 吗？此操作不可恢复。'))) {
      return;
    }

    this.busy = true;
    this.showUnsavedIndicator();
    try {
      const response = await fetch('/api/ui-controls/admin/delete/' + encodeURIComponent(id), {
        method: 'DELETE',
        headers: {
          'Authorization': `Bearer ${localStorage.getItem('adminToken')}`
        }
      });

      const data = await response.json();

      if (data.success) {
        this.showSuccess(ucT('ucDeleteSuccess', '控件已删除'));
        this.controls = this.controls.filter(c => c.control_id !== id);
        this.originalControls.delete(id);
        if (this.currentControl?.control_id === id) this.currentControl = null;
        this.markUnsaved(true);
        this.renderEditor();
        this.updatePreview();
      } else {
        this.showError(ucT('ucDeleteFail', '删除失败') + ': ' + data.error);
      }
    } catch (error) {
      console.error('删除控件失败:', error);
      this.showError(ucT('ucDeleteFail', '删除失败'));
    } finally {
      this.busy = false;
      this.showUnsavedIndicator();
    }
  },

  /**
   * 显示添加控件模态框
   */
  showAddModal() {
    const modal = document.createElement('div');
    modal.className = 'ui-modal';
    modal.innerHTML = `
      <div class="ui-modal-content">
        <div class="ui-modal-header">
          <h3>${ucT('ucAddTitle', '添加新控件')}</h3>
          <button class="ui-modal-close" onclick="this.closest('.ui-modal').remove()">&times;</button>
        </div>
        <div class="ui-modal-body">
          <div class="ui-form-row">
            <label>${ucT('ucAddIdLabel', '控件ID (唯一标识)')}</label>
            <input type="text" id="ui-new-control-id" placeholder="${ucT('ucAddIdPlaceholder', '例如: my_custom_button')}">
          </div>
          <div class="ui-form-row">
            <label>${ucT('ucEditName', '控件名称')}</label>
            <input type="text" id="ui-new-control-name" placeholder="${ucT('ucAddNamePlaceholder', '例如: 我的自定义按钮')}">
          </div>
          <div class="ui-form-row">
            <label>${ucT('ucEditType', '控件类型')}</label>
            <select id="ui-new-control-type">
              ${this.controlTypes.map(t => `<option value="${t.value}">${t.icon} ${t.label}</option>`).join('')}
            </select>
          </div>
          <div class="ui-form-row">
            <label>${ucT('ucEditCategory', '分类')}</label>
            <select id="ui-new-control-category">
              ${this.categories.map(c => `<option value="${c.value}">${c.label}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="ui-modal-footer">
          <button class="btn" onclick="AdminUIControls.createNewControl()">${ucT('ucAddCreate', '创建')}</button>
          <button class="btn btn-secondary" onclick="this.closest('.ui-modal').remove()">${ucT('ucAddCancel', '取消')}</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
  },

  /**
   * 创建新控件
   */
  async createNewControl() {
    if (this.busy) return;
    const controlId = document.getElementById('ui-new-control-id')?.value?.trim();
    const controlName = document.getElementById('ui-new-control-name')?.value?.trim();
    const controlType = document.getElementById('ui-new-control-type')?.value;
    const category = document.getElementById('ui-new-control-category')?.value;

    if (!controlId || !controlName) {
      this.showError(ucT('ucErrNeedIdName', '请填写控件ID和名称'));
      return;
    }

    // 验证ID格式
    if (!/^[a-z0-9_]+$/.test(controlId)) {
      this.showError(ucT('ucErrIdFormat', '控件ID只能包含小写字母、数字和下划线'));
      return;
    }

    // 验证ID长度
    if (controlId.length < 3 || controlId.length > 50) {
      this.showError(ucT('ucErrIdLength', '控件ID长度必须在3-50个字符之间'));
      return;
    }

    // 验证名称长度
    if (controlName.length < 1 || controlName.length > 100) {
      this.showError(ucT('ucErrNameLength', '控件名称长度必须在1-100个字符之间'));
      return;
    }

    this.busy = true;
    this.showUnsavedIndicator();
    try {
      const response = await fetch('/api/ui-controls/admin/create', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${localStorage.getItem('adminToken')}`
        },
        body: JSON.stringify({
          control_id: controlId,
          control_name: controlName,
          control_type: controlType,
          category: category,
          position_x: '20px',
          position_y: '20px',
          width: '100px',
          height: '50px'
        })
      });

      const data = await response.json();

      if (data.success) {
        this.showSuccess(this.editorText('控件创建成功', 'Control created'));
        document.querySelector('.ui-modal')?.remove();
        this.controls.push(data.control);
        this.originalControls.set(controlId, structuredClone(data.control));
        if (category !== 'general' && category !== this.previewMode) this.switchPlatform(category);
        this.selectControl(controlId);
        this.updatePreview();
      } else {
        this.showError('创建失败: ' + data.error);
      }
    } catch (error) {
      console.error('创建控件失败:', error);
      this.showError('创建失败');
    } finally {
      this.busy = false;
      this.showUnsavedIndicator();
    }
  },

  /**
   * 显示成功消息
   */
  showSuccess(message) {
    this.showNotification(message, 'success');
  },

  /**
   * 显示错误消息
   */
  showError(message) {
    this.showNotification(message, 'error');
  },

  /**
   * 显示通知
   */
  showNotification(message, type = 'info') {
    const notification = document.createElement('div');
    notification.className = `ui-notification ${type}`;
    notification.textContent = message;
    notification.style.cssText = `
      position: fixed;
      top: 80px;
      right: 20px;
      padding: 12px 20px;
      border-radius: 6px;
      color: white;
      font-weight: 500;
      z-index: 10000;
      animation: slideIn 0.3s ease;
      background: ${type === 'success' ? '#00aa00' : type === 'error' ? '#aa0000' : '#0066aa'};
    `;

    document.body.appendChild(notification);

    setTimeout(() => {
      notification.style.animation = 'uiSlideOut 0.3s ease';
      setTimeout(() => notification.remove(), 300);
    }, 3000);
  }
};

// 导出到全局
window.AdminUIControls = AdminUIControls;
